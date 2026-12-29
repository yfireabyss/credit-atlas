"""反代类平台（DeepSeek web端）的会话保活调度（核心持有）。

背景：WorkBuddy / Trae / MiniMax 是 OAuth 类供应商，凭据带 refresh token，到期前用
refresh 钩子换新即可。DeepSeek web 这类「网页反代」平台没有 refresh token，它的
登录态（userToken）只有在每次请求时才会被平台刷新一次有效期；长期不调用就会过期。

所以核心提供「保活」（keepalive）机制：
- 核心从 `provider_hub` 找注册了 `keepalive` 钩子的平台；
- 对长期（超过 keepaliveIntervalMs）没有调用过的账号，按 `keepaliveIntervalMs` 节拍
  调一次该钩子，让它对平台发一个轻量只读请求（相当于「用一次」），从而顺带续期；
- 插件只提供一个只读的 `keepalive(account) -> {ok, status, error}` 协议函数，不做调度、
  不做定时器（PLUGIN_SPEC 8.2）。

状态写到 platform.json 的 `account.keepalive`（lastRunAt / lastStatus / lastError），
也兼容从 `account.lastUsedAt` 判断最近是否被真正调用过。
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone

from .platform_state import get_platform, save_platform
from . import provider_hub

_LOCK = asyncio.Lock()


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + \
        f"{datetime.now(timezone.utc).microsecond // 1000:03d}Z"


def keepalive_platforms() -> set[str]:
    out: set[str] = set()
    for hook in provider_hub.all().values():
        if callable(hook.get("keepalive")) and hook.get("platform"):
            out.add(str(hook["platform"]).lower())
    return out


def _enabled_settings() -> dict:
    from .platform_state import get_settings
    st = get_settings()
    try:
        interval = int(st.get("keepaliveIntervalMs") or 6 * 3600 * 1000)
    except Exception:
        interval = 6 * 3600 * 1000
    try:
        idle = int(st.get("keepaliveIdleMs") or interval)
    except Exception:
        idle = interval
    return {"enabled": st.get("keepaliveEnabled") is not False,
            "intervalMs": max(60000, interval), "idleMs": max(60000, idle)}


# 进程内「最近一次真实调用」时间（秒）；仅内存，不逐请求写盘
_LAST_USED: dict[str, float] = {}


def account_idle_ms(acc: dict) -> int:
    """距上次「有效活动」的毫秒数（真实调用 / lastUsedAt / keepalive.lastRunAt 取最新）。"""
    now = datetime.now(timezone.utc).timestamp() * 1000
    best = 0.0
    for key in ("id", "accountId"):
        v = _LAST_USED.get(str(acc.get(key) or ""))
        if v:
            best = max(best, v * 1000)
    v = acc.get("lastUsedAt")
    if v:
        try:
            best = max(best, _ts_ms(v))
        except Exception:
            pass
    ka = acc.get("keepalive") or {}
    if ka.get("lastRunAt"):
        try:
            best = max(best, _ts_ms(ka["lastRunAt"]))
        except Exception:
            pass
    if not best:
        return int(now)  # 从没记录过 → 视为长期未使用
    return int(max(0, now - best))


def _ts_ms(v) -> float:
    if isinstance(v, (int, float)):
        return float(v) if v > 1e12 else float(v) * 1000
    s = str(v).strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    return datetime.fromisoformat(s).timestamp() * 1000


def note_activity(acc: dict | str) -> None:
    """真实转发成功后的活动标记：只写进程内内存，不逐请求写盘（避免高频 IO）。

    保活调度把内存时间与 account.keepalive.lastRunAt 一起比较，长期无请求才补一次保活。
    """
    try:
        if isinstance(acc, dict):
            for k in ("id", "accountId"):
                v = str(acc.get(k) or "")
                if v:
                    _LAST_USED[v] = datetime.now(timezone.utc).timestamp()
        elif acc:
            _LAST_USED[str(acc)] = datetime.now(timezone.utc).timestamp()
    except Exception:
        pass


async def run_keepalive(account_id: str | None = None, force: bool = False) -> dict:
    """对长期未用且注册了 keepalive 钩子的账号执行一次保活。"""
    async with _LOCK:
        from .platform_state import update_platform
        cfg = _enabled_settings()
        data = get_platform()
        accounts = data.get("accounts") or []
        plat_set = keepalive_platforms()
        results: list[dict] = []
        for acc in accounts:
            if acc.get("present") is False or acc.get("enabled") is False:
                continue
            plat = str(acc.get("platform") or "").lower()
            if plat not in plat_set:
                continue
            if account_id and str(acc.get("id")) != str(account_id) and str(acc.get("accountId")) != str(account_id):
                continue
            if not force and account_idle_ms(acc) < cfg["idleMs"]:
                continue
            hook = provider_hub.get(str(acc.get("platform") or ""))
            fn = hook.get("keepalive") if hook else None
            if not callable(fn):
                continue
            started = _now_iso()
            try:
                r = await fn(acc)
            except Exception as exc:
                r = {"ok": False, "status": "error", "error": str(exc)[:200]}
            ok = bool(r.get("ok"))
            aid = str(acc.get("id") or acc.get("accountId") or "")
            stamp = _now_iso()
            # 关键：await 期间其它模块可能已改写 platform.json，不能拿旧快照整份覆盖。
            # 每个账号单独做一次「读最新 → 只改自己那一行 → 写回」的原子更新。
            def _mut(d, _aid=aid, _ok=ok, _status=(r.get("status") or "error"),
                     _err=(r.get("error") or ""), _stamp=stamp):
                for a in d.get("accounts") or []:
                    if str(a.get("id")) == _aid or str(a.get("accountId")) == _aid:
                        ka = dict(a.get("keepalive") or {})
                        ka.update({"lastRunAt": _stamp,
                                   "lastStatus": "active" if _ok else _status,
                                   "lastError": "" if _ok else str(_err)[:300]})
                        a["keepalive"] = ka
                        break
            if aid:
                update_platform(_mut)
            results.append({"accountId": acc.get("id"), "platform": acc.get("platform"),
                            "account": acc.get("account"), "ok": ok,
                            "status": "active" if ok else (r.get("status") or "error"),
                            "error": "" if ok else str(r.get("error") or "")[:300],
                            "startedAt": started, "finishedAt": _now_iso()})
        return {"ok": True, "checked": len(results), "results": results}


async def keepalive_scheduler_loop() -> None:
    """核心后台调度：每 keepaliveIntervalMs 检查一轮，仅对长期未用账号保活。"""
    try:
        await asyncio.sleep(15)
    except asyncio.CancelledError:
        return
    while True:
        try:
            cfg = _enabled_settings()
            from .platform_state import get_settings
            if cfg["enabled"] and get_settings().get("keepaliveOwnerAcknowledged") is not False:
                await run_keepalive()
        except Exception as exc:
            try:
                from . import error_log as _el
                _el.error("keepalive_scheduler_tick_failed", exc, component="keepalive", origin="core")
            except Exception:
                pass
        try:
            cfg = _enabled_settings()
            await asyncio.sleep(max(1.0, cfg["intervalMs"] / 1000.0))
        except asyncio.CancelledError:
            return
