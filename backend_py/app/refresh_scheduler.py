"""自动续期与模型冻结恢复调度（核心）：按 expiration window 决定待续账号并调用插件 refresh 钩子。"""
from __future__ import annotations

import asyncio
import time

from .platform_state import get_platform, save_platform
from . import provider_hub


def _refresh_window_ms(expires_at_ms: int, obtained_at_ms: int) -> int:
    """续期窗口：总有效期 > 12h 则到期前 12h 续；<= 12h 则按寿命的 25% 续（下限 30 分钟）。

    ⚠️ 为什么短寿命账号不再是「到期前 1h」：
    MiniMax 的 access token 只活 12 小时（上游 expires_in=43200），而它的
    refresh token 是**一次性轮换**的（旧值刷新后立即作废）。窗口压到 1 小时时，
    一次网络抖动或一次错过调度就意味着这枚 refresh token 永远换不出新令牌，
    账号只能重新授权（上游返回 invalid_grant）。按寿命的 25% 给余量，
    每次续期都发生在 access 失效之前，链不会断。

    长寿命账号（WorkBuddy 28 天等）保持「到期前 12h」的用户口径不变。
    """
    lifetime = int(expires_at_ms or 0) - int(obtained_at_ms or 0)
    if lifetime <= 0:
        return 12 * 3600 * 1000
    if lifetime > 12 * 3600 * 1000:
        return 12 * 3600 * 1000
    return max(30 * 60 * 1000, int(lifetime * 0.25))


def _refresh_settings() -> dict:
    st = get_platform().get("settings") or {}
    try:
        ahead = int(st.get("refreshAheadMs") or 12 * 3600 * 1000)
    except Exception:
        ahead = 12 * 3600 * 1000
    try:
        interval = int(st.get("refreshIntervalMs") or 60000)
    except Exception:
        interval = 60000
    return {"enabled": st.get("refreshEnabled") is not False,
            "aheadMs": max(60000, min(ahead, 365 * 86400000)),
            "intervalMs": max(1000, interval),
            "ack": st.get("refreshOwnerAcknowledged") is not False}


_REFRESH_DUE_LOCK: asyncio.Lock | None = None


async def refresh_due_accounts(force: bool = False, ahead_ms: int | None = None,
                               only_accounts: set | None = None) -> dict:
    """对所有可续期账号调用插件 refresh 钩子（同一个平台一次调用，由插件按自身到期时间筛选）。

    - force=False：只刷新已进入「到期前 aheadMs」窗口的账号
    - force=True：无论是否临期都刷新（手动「立即续期」用）
    - only_accounts：调用方限定只刷这些账号（单账号「立即续期」用；不传=按 force/窗口裁定）
    返回各平台结果汇总，写回 refreshState 供控制台展示。
    """
    global _REFRESH_DUE_LOCK
    if _REFRESH_DUE_LOCK is None:
        _REFRESH_DUE_LOCK = asyncio.Lock()
    if _REFRESH_DUE_LOCK.locked():
        return {"ok": True, "skipped": True, "reason": "已有续期轮次在运行，跳过并发刷新"}
    # 跨进程互斥（uvicorn 多 worker）：MiniMax 等 refresh_token 一次性轮换，两个进程同时拿
    # 同一枚去换 → 一个成功、另一个 invalid_grant，会把整条刷新链打断。
    import os as _os
    lock_fd = None
    try:
        from .platform_state import platform_path
        lock_path = _os.path.join(_os.path.dirname(platform_path()) or ".", ".refresh.lock")
        lock_fd = _os.open(lock_path, _os.O_CREAT | _os.O_RDWR, 0o644)
        try:
            import fcntl as _fcntl
            _fcntl.flock(lock_fd, _fcntl.LOCK_EX | _fcntl.LOCK_NB)
        except Exception:
            _os.close(lock_fd)
            return {"ok": True, "skipped": True, "reason": "其它进程正在续期，跳过并发刷新"}
    except Exception:
        lock_fd = None
    async with _REFRESH_DUE_LOCK:
        try:
            return await _refresh_due_accounts_impl(force=force, ahead_ms=ahead_ms, only_accounts=only_accounts)
        finally:
            if lock_fd is not None:
                try:
                    import fcntl as _fcntl
                    _fcntl.flock(lock_fd, _fcntl.LOCK_UN)
                except Exception:
                    pass
                try:
                    _os.close(lock_fd)
                except Exception:
                    pass


def _due_account_ids(data: dict, force: bool, only_accounts: set | None = None,
                     ahead_ms: int | None = None) -> dict[str, set[str]]:
    """核心统一裁定「哪些账号该续期」，返回 {platform_key: {account_id/account_name}}。

    规则：
    - 总有效期 > 12h：到期前 12h 才续
    - 总有效期 <= 12h：到期前 1h 才续
    - force=True：忽略窗口，全部可续账号都刷新
    - 缺到期时间但有 refreshable=True：不主动刷（避免无依据的高频刷新）
    """
    now_ms = int(time.time() * 1000)
    only = {str(x) for x in (only_accounts or []) if x} if only_accounts is not None else None
    due: dict[str, set[str]] = {}
    for acc in data.get("accounts") or []:
        if not isinstance(acc, dict) or acc.get("enabled") is False or acc.get("present") is False:
            continue
        if acc.get("refreshable") is False or acc.get("refreshRevoked") is True:
            continue
        # manualOnly：这个账号被标记为「只允许人工操作」——后台任何自动动作都不碰它
        if acc.get("manualOnly") is True:
            continue
        plat = str(acc.get("platform") or "").strip().lower()
        ids = due.setdefault(plat, set())
        keys = {str(acc.get("accountId") or ""), str(acc.get("id") or ""), str(acc.get("account") or "")}
        keys.discard("")
        if only is not None and not (keys & only):
            continue
        if force:
            ids.update(keys)
            continue
        exp = int(acc.get("expiresAtMs") or 0)
        ref_exp = int(acc.get("refreshExpiresAtMs") or 0)
        if exp <= 0 and ref_exp <= 0:
            continue
        ahead = int(ahead_ms) if ahead_ms and int(ahead_ms) > 0 else 0
        # 凭据总有效期：优先取显式 obtainedAtMs；否则按缓存的 lifetimeMs 或 vault 的 refreshedAtMs 推断。
        obtained = int(acc.get("obtainedAtMs") or 0)
        if not obtained and acc.get("refreshedAtMs"):
            try:
                from datetime import datetime as _dt
                obtained = int(_dt.fromisoformat(str(acc["refreshedAtMs"]).replace("Z", "+00:00")).timestamp() * 1000)
            except Exception:
                obtained = 0
        if obtained > 0 and exp > obtained:
            window = _refresh_window_ms(exp, obtained)
        elif int(acc.get("lifetimeMs") or 0) > 0:
            window = _refresh_window_ms(exp, exp - int(acc["lifetimeMs"]))
        else:
            window = 12 * 3600 * 1000
        if ahead:
            window = min(window, ahead)
        due_now = bool(exp > 0 and (exp - now_ms) <= window)
        # refreshToken 自身到期（MiniMax 一次性轮换）：必须在它失效前换出新令牌，否则旧值
        # 作废、账号只能重新授权。提前量按 **refreshToken 寿命的 25%**（与 access 窗口同一
        # 口径）：12h 寿命 → 剩 3h 时续，即每约 9 小时换一枚新令牌，链始终轮换得动。
        if not due_now and ref_exp > 0:
            ref_obtained = obtained or int(acc.get("refreshedAtMs") or 0)
            if ref_obtained > 0 and ref_exp > ref_obtained:
                rw = _refresh_window_ms(ref_exp, ref_obtained)
            else:
                rw = 12 * 3600 * 1000
            rw = max(60_000, min(rw, ahead or 12 * 3600 * 1000, 12 * 3600 * 1000))
            due_now = (ref_exp - now_ms) <= rw
        if due_now:
            ids.update(keys)
    return due


async def _refresh_due_accounts_impl(force: bool = False, ahead_ms: int | None = None,
                                    only_accounts: set | None = None) -> dict:
    """核心裁定到期窗口 → 把待续账号白名单交给插件做协议级令牌交换。"""
    data = get_platform()
    due = _due_account_ids(data, force=force, only_accounts=only_accounts, ahead_ms=ahead_ms)
    outcomes: dict[str, dict] = {}
    for pid, hook in provider_hub.all().items():
        fn = hook.get("refresh")
        if not callable(fn):
            continue
        plat_label = str(hook.get("platform") or pid)
        # 兼容 hook 注册键与账号 platform 显示名不同
        keys = set(due.get(pid, set()))
        for k, v in due.items():
            if str(hook.get("platform") or "").lower() == k.lower() or str(hook.get("tag") or "").lower() == k.lower():
                keys.update(v)
        if not keys and (not force or only_accounts is not None):
            continue
        try:
            try:
                res = fn(force=force, ahead_ms=ahead_ms, account_ids=sorted(keys) if keys else None)
            except TypeError:
                res = fn(force=force, ahead_ms=ahead_ms) if ahead_ms is not None else fn()
            if hasattr(res, "__await__"):
                res = await res
        except Exception as exc:
            res = {"ok": False, "error": str(exc)[:200]}
        rows = res if isinstance(res, list) else ((res or {}).get("results") if isinstance(res, dict) else [])
        rows = rows if isinstance(rows, list) else []
        _sync_revoked_accounts(str(hook.get("platform") or pid), rows)
        outcomes[str(pid)] = {"ok": any(bool(r.get("ok")) for r in rows) if rows else False,
                             "total": len(rows),
                             "refreshed": sum(1 for r in rows if r.get("ok")),
                             "failed": sum(1 for r in rows if not r.get("ok")),
                             "due": sorted(keys),
                             "results": rows}
    at = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
    summary = {"lastRunAt": at, "force": bool(force), "aheadMs": ahead_ms,
               "platforms": {k: {kk: vv for kk, vv in v.items() if kk != "results"} for k, v in outcomes.items()}}
    try:
        data = get_platform()
        data["refreshState"] = {**summary, "details": outcomes}
        save_platform(data)
    except Exception:
        pass
    return {"ok": any(v.get("ok") for v in outcomes.values()), **summary, "details": outcomes}


def _sync_revoked_accounts(platform: str, rows: list) -> None:
    """把本轮被上游明确判 revoked（12153 / revoked）的账号写回 platform.json 账号行。

    只在该账号本轮没有任何成功结果时才标记，避免同一账号重复 vault 文档（一成一败）时误伤。
    """
    ok_labels = {str(r.get("account") or "") for r in rows if r.get("ok") is True}
    revoked_labels = set()
    for r in rows:
        if r.get("ok") is True:
            continue
        err = str(r.get("error") or "")
        if r.get("code") == 12153 or "revoked" in err.lower():
            label = str(r.get("account") or "")
            if label and label not in ok_labels:
                revoked_labels.add(label)
    if not revoked_labels:
        return
    try:
        data = get_platform()
        changed = False
        for acc in data.get("accounts") or []:
            if not isinstance(acc, dict):
                continue
            if str(acc.get("platform") or "").lower() != str(platform or "").lower():
                continue
            if str(acc.get("account") or "") not in revoked_labels:
                continue
            if acc.get("refreshRevoked") is True and acc.get("refreshable") is False:
                continue
            acc["refreshRevoked"] = True
            acc["refreshable"] = False
            changed = True
        if changed:
            save_platform(data)
    except Exception:
        pass


async def _refresh_scheduler_loop():
    """后台自动续期：按 refreshIntervalMs 检查，进入到期前 refreshAheadMs 窗口即续期。"""
    try:
        await asyncio.sleep(10)
    except asyncio.CancelledError:
        return
    while True:
        try:
            conf = _refresh_settings()
            if conf["enabled"] and conf["ack"]:
                await refresh_due_accounts(force=False, ahead_ms=conf["aheadMs"])
        except Exception as exc:
            try:
                from . import error_log as _el
                _el.error("refresh_scheduler_tick_failed", exc, component="refresh", origin="core")
            except Exception:
                pass
        # 过期条目自动清理：只在「已确认上游吊销且超过 30 天」或「refreshToken 过期超 90 天」时才删，
        # 仍在有效期内的行一律不动（先写后删，不会把刚换的新 refreshToken 误删）。
        try:
            from . import token_store as _ts
            res = _ts.cleanup_expired()
            if res.get("deleted"):
                try:
                    from . import error_log as _el
                    _el.error("token_store_cleanup_expired", str(res)[:200],
                              component="refresh", origin="core")
                except Exception:
                    pass
        except Exception:
            pass
        try:
            await asyncio.sleep(max(1.0, _refresh_settings()["intervalMs"] / 1000.0))
        except asyncio.CancelledError:
            return
