"""自动签到与错峰调度（核心提供错峰/历史/开关框架；具体平台签到由供应商插件注册 checkin 钩子）。

- 每个 checkinAccountGapMs（未设置时用 checkinIntervalMs，默认 5 分钟）只签一个待签账号，
  实现同一供应商多账号自动错开时间，避免同时请求触发平台限流。
- 签到状态写入 platform.json 的 account.checkin 与 checkins 历史，兼容既有数据结构。
"""
from __future__ import annotations
import asyncio, json, time, uuid
from datetime import datetime, timezone, timedelta
from zoneinfo import ZoneInfo
import httpx
from .config import settings
from .platform_state import get_platform, save_platform, update_platform
from . import provider_hub

CHECKIN_PLATFORMS: set[str] = set()


def _checkin_platforms() -> set[str]:
    out = set(CHECKIN_PLATFORMS)
    for hook in provider_hub.all().values():
        if hook.get("checkin") and hook.get("platform"):
            out.add(str(hook["platform"]))
    return out
_CN = ZoneInfo("Asia/Shanghai")
_LOCK = asyncio.Lock()
#: 单账号每日自动签到失败上限：偶发网络错误不该让同一个账号整天重复失败
_FAIL_DAILY_CAP = 3


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{datetime.now(timezone.utc).microsecond // 1000:03d}Z"


def _today_cn(ts: datetime | None = None) -> str:
    return (ts or datetime.now(timezone.utc)).astimezone(_CN).strftime("%Y-%m-%d")


async def _post(client: httpx.AsyncClient, url: str, headers: dict, timeout: float = 30.0) -> httpx.Response:
    return await client.post(url, headers=headers, content=b"{}", timeout=timeout)


async def checkin_account(account: dict) -> dict:
    platform = str(account.get("platform") or "")
    hook = provider_hub.get(platform)
    if hook and hook.get("checkin"):
        return await hook["checkin"](account)
    return {"ok": False, "status": "unsupported", "message": "平台不支持签到"}


async def run_checkins(account_id: str | None = None, force: bool = False) -> dict:
    """执行签到；account_id 为空时对所有可签账号执行（后台自动调度每次只调用一个账号）。

    force=True 时无视「今日已签到」跳过规则（显式重跑）。
    """
    async with _LOCK:
        data = get_platform()
        accounts = data.get("accounts") or []
        explicit = account_id is not None and account_id != ""
        # 今日已成功的账号（platform|id / platform|accountId / platform|account 任一命中即算）。
        # 判据取当天签到记录里 ok=True 的那几条，而不是 account.checkin.lastStatus：
        # lastStatus 只反映最后一次请求，一个账号「failed→claimed→failed」之后它会
        # 变回 failed，调度器就会再签一次；MiniMax 这类平台当天重复 claim 仍返回真领取，
        # 同一份积分会被反复领走。
        done_today: set[str] = set()
        if not force:
            today = _today_cn()
            for c in data.get("checkins") or []:
                if not isinstance(c, dict) or c.get("ok") is not True:
                    continue
                try:
                    dt = datetime.fromisoformat(
                        str(c.get("finishedAt") or c.get("startedAt") or "").replace("Z", "+00:00"))
                except Exception:
                    continue
                if _today_cn(dt) != today:
                    continue
                for field in ("accountId", "account"):
                    val = str(c.get(field) or "")
                    if val:
                        done_today.add(f"{c.get('platform') or ''}|{val}")
        matched = []
        skipped = []
        for a in accounts:
            if a.get("present") is False or a.get("enabled") is False or (a.get("checkin") or {}).get("enabled") is False:
                continue
            if explicit and str(a.get("id")) != str(account_id) and str(a.get("accountId")) != str(account_id):
                continue
            if not explicit and str(a.get("platform")) not in _checkin_platforms():
                continue
            if not explicit and not force:
                pf = str(a.get("platform") or "")
                if any(f"{pf}|{val}" in done_today for val in
                       (str(a.get("id") or ""), str(a.get("accountId") or ""), str(a.get("account") or "")) if val):
                    skipped.append({"accountId": a.get("id"), "platform": a.get("platform"),
                                    "reason": "今日已签到"})
                    continue
            matched.append(a)
        if explicit and not matched:
            return {"ok": False, "results": [], "error": "账号不存在"}
        results = []
        for acc in matched:
            started = _now_iso()
            try:
                r = await checkin_account(acc)
            except Exception as exc:
                r = {"ok": False, "status": "error", "message": str(exc)[:300]}
            finished = _now_iso()
            if r.get("status") == "unsupported":
                results.append({"accountId": acc.get("id"), "platform": acc.get("platform"), **r})
                continue
            ok = r.get("ok") is True
            item = {"id": f"chk_{uuid.uuid4().hex[:24]}", "accountId": acc.get("id"), "platform": acc.get("platform"),
                    "ok": ok, "status": r.get("status"), "message": str(r.get("message") or "")[:300],
                    "account": acc.get("account") or acc.get("accountId"), "startedAt": started, "finishedAt": finished}
            if r.get("credit") is not None:
                item["credit"] = r.get("credit")
            results.append(item)
        # 签到期间有 await（每个账号的签到请求），不能拿旧快照整份覆盖 platform.json：
        # 只把本次签到的结果按账号单独改到最新数据上（一次原子读改写）。

        def _apply(d):
            by_id = {str(a.get("id") or a.get("accountId") or ""): a for a in (d.get("accounts") or [])}
            hist = d.setdefault("checkins", [])
            for item in results:
                a = by_id.get(str(item.get("accountId") or ""))
                if a is not None:
                    ck = dict(a.get("checkin") or {})
                    ck.update({"lastRunAt": item.get("finishedAt"), "lastStatus": item.get("status"),
                               "lastError": "" if item.get("ok") else str(item.get("message") or "")})
                    a["checkin"] = ck
                hist.append(item)
            d["checkins"] = hist[-2000:]

        update_platform(_apply)
        return {"ok": True, "results": results, "skipped": skipped}


def _pending_accounts(data: dict, now_ms: int, gap_ms: int) -> list[dict]:
    today = _today_cn()
    pending = []
    # 当日失败次数按账号累计。自动签到每轮只命中一个账号，若不设上限，
    # 一个必然失败的账号会每 gap_ms 被重试一次，一天刷出近 300 条 failed。
    fails_today: dict[str, int] = {}
    for c in data.get("checkins") or []:
        if not isinstance(c, dict) or c.get("ok") is True:
            continue
        key = str(c.get("accountId") or "")
        if not key:
            continue
        try:
            dt = datetime.fromisoformat(
                str(c.get("finishedAt") or c.get("startedAt") or "").replace("Z", "+00:00"))
        except Exception:
            continue
        if _today_cn(dt) == today:
            fails_today[key] = fails_today.get(key, 0) + 1
    # 今日已签到成功的账号：id 集合。判据同样取当天 ok=True 的签到记录，
    # 不看 account.checkin.lastStatus —— 它只反映最后一次请求，
    # 「claimed → failed」之后就会把已领过积分的账号重新放回待签队列，
    # MiniMax 这类当天重复 claim 仍发积分的平台会被反复领。
    done_today: set[str] = set()
    for c in data.get("checkins") or []:
        if not isinstance(c, dict) or c.get("ok") is not True:
            continue
        try:
            dt = datetime.fromisoformat(
                str(c.get("finishedAt") or c.get("startedAt") or "").replace("Z", "+00:00"))
        except Exception:
            continue
        if _today_cn(dt) == today:
            val = str(c.get("accountId") or "")
            if val:
                done_today.add(val)
    for acc in data.get("accounts") or []:
        if acc.get("present") is False or acc.get("enabled") is False:
            continue
        ck = acc.get("checkin") or {}
        if ck.get("enabled") is False:
            continue
        if str(acc.get("platform")) not in _checkin_platforms():
            continue
        # 探测已判失效（401 / 已过期）的账号不参与自动签到：命中它就是一次
        # 注定失败的请求。手动签到走 run_checkins 的显式分支，不经过这里。
        if acc.get("healthy") is False or str(acc.get("status") or "").lower() in ("invalid", "expired"):
            continue
        # manualOnly：标记为「只允许人工操作」的账号不参与自动签到
        if acc.get("manualOnly") is True:
            continue
        if fails_today.get(str(acc.get("id") or ""), 0) >= _FAIL_DAILY_CAP:
            continue
        if str(acc.get("id") or "") in done_today:
            continue
        last_status = str(ck.get("lastStatus") or "")
        last_at = 0
        try:
            if ck.get("lastRunAt"):
                dt = datetime.fromisoformat(str(ck["lastRunAt"]).replace("Z", "+00:00"))
                last_at = int(dt.timestamp() * 1000)
        except Exception:
            last_at = 0
        if last_at and now_ms - last_at < gap_ms:
            continue
        pending.append(acc)
    # 优先没有记录/更久没跑的账号，保证多账号按时间错峰被逐一签到
    pending.sort(key=lambda a: str((a.get("checkin") or {}).get("lastRunAt") or ""))
    return pending


async def checkin_after_grant(account_id: str, platform: str = "") -> dict | None:
    """新增账号 / 重新授权成功后由核心立即执行一次签到。

    签到失败不影响账号落库（调用方用 try 包住）：这里只返回结果，不抛异常。
    签到的账号是刚写入 platform.json 的那条记录（按 id 或 accountId 定位）。
    """
    try:
        data = get_platform()
        from . import accounts as _accounts
        target = None
        want = str(account_id or "")
        if want:
            target = _accounts.find_account(data, want)
        if target is None and platform:
            # 兜底：刚授权时只有 accountId 没拿全，取该平台最近更新的账号
            cands = [a for a in (data.get("accounts") or [])
                     if str(a.get("platform") or "").lower() == str(platform).lower()]
            if len(cands) == 1:
                target = cands[0]
        if target is None:
            return None
        hook = provider_hub.get(str(target.get("platform") or ""))
        if not hook or not hook.get("checkin"):
            return None
        return await run_checkins(str(target.get("id")))
    except Exception:
        return None


async def automatic_checkin_tick() -> dict | None:
    """后台单轮：每轮只签一个待签账号（调用间隔由调度循环控制）。"""
    data = get_platform()
    settings_map = data.get("settings") or {}
    if settings_map.get("checkinEnabled") is False:
        return None
    gap_ms = max(1000, int(settings_map.get("checkinAccountGapMs") or settings_map.get("checkinIntervalMs") or 300000))
    pending = _pending_accounts(data, int(time.time() * 1000), gap_ms)
    if not pending:
        return None
    target = pending[0]
    result = await run_checkins(str(target.get("id")))
    return result


async def checkin_scheduler_loop():
    try:
        await asyncio.sleep(3)
    except asyncio.CancelledError:
        return
    while True:
        try:
            await automatic_checkin_tick()
        except Exception as exc:
            try:
                from . import error_log as _el
                _el.error("checkin_scheduler_tick_failed", exc, component="checkins", origin="core")
            except Exception:
                pass
        try:
            data = get_platform()
            st = data.get("settings") or {}
            gap = max(1000, int(st.get("checkinAccountGapMs") or st.get("checkinIntervalMs") or 300000))
            await asyncio.sleep(gap / 1000.0)
        except asyncio.CancelledError:
            return
