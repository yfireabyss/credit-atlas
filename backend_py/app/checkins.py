"""自动签到与错峰调度（WorkBuddy / Trae）。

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
from .platform_state import get_platform, save_platform
from . import workbuddy_direct

CHECKIN_PLATFORMS = {"WorkBuddy", "Trae"}
_CN = ZoneInfo("Asia/Shanghai")
_LOCK = asyncio.Lock()


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{datetime.now(timezone.utc).microsecond // 1000:03d}Z"


def _today_cn(ts: datetime | None = None) -> str:
    return (ts or datetime.now(timezone.utc)).astimezone(_CN).strftime("%Y-%m-%d")


async def _post(client: httpx.AsyncClient, url: str, headers: dict, timeout: float = 30.0) -> httpx.Response:
    return await client.post(url, headers=headers, content=b"{}", timeout=timeout)


async def checkin_workbuddy(account: dict) -> dict:
    found = workbuddy_direct.read_vault_document(settings.cred_dir, account.get("accountId") or "")
    if not found:
        raise RuntimeError("找不到 WorkBuddy 账号凭据")
    doc = found["doc"]
    domain = str((doc.get("auth") or {}).get("domain") or "")
    base = "https://www.workbuddy.ai" if ".workbuddy.ai" in domain else "https://www.codebuddy.cn"
    uid = str((doc.get("account") or {}).get("uid") or "")
    auth = doc.get("auth") or {}
    headers = {
        "Authorization": f"Bearer {auth.get('accessToken') or ''}",
        "Accept": "application/json",
        "Content-Type": "application/json",
        "User-Agent": "WorkBuddy",
        "X-Requested-With": "XMLHttpRequest",
        "X-CodeBuddy-Request": "1",
        "Origin": base,
        "Referer": base + "/",
    }
    if uid:
        headers["X-User-Id"] = uid
    if domain:
        headers["X-Domain"] = domain
    dev = account.get("device") or {}
    if dev.get("machineId"):
        headers["X-Machine-ID"] = str(dev["machineId"])
    if dev.get("sessionId"):
        headers["X-Session-ID"] = str(dev["sessionId"])
    async with httpx.AsyncClient() as client:
        st = await _post(client, f"{base}/v2/billing/meter/checkin-activity-status", headers)
        try: sj = st.json()
        except Exception: sj = None
        if not st.is_success or not isinstance(sj, dict) or sj.get("code") != 0:
            return {"ok": False, "status": "failed", "message": f"状态查询失败 HTTP {st.status_code} code={(sj or {}).get('code', 'unknown') if isinstance(sj, dict) else 'unknown'}"}
        data = sj.get("data") or {}
        if data.get("today_checked_in") is True:
            return {"ok": True, "status": "already", "credit": float(data.get("today_credit") or 0), "message": "今天已领取"}
        if data.get("active") is False:
            return {"ok": False, "status": "failed", "message": "当前账号签到活动未启用"}
        claimed = await _post(client, f"{base}/v2/billing/meter/daily-checkin", headers)
        try: cj = claimed.json()
        except Exception: cj = None
        if not claimed.is_success or not isinstance(cj, dict) or cj.get("code") != 0:
            return {"ok": False, "status": "failed", "message": f"领取失败 HTTP {claimed.status_code} code={(cj or {}).get('code', 'unknown') if isinstance(cj, dict) else 'unknown'}"}
        after = await _post(client, f"{base}/v2/billing/meter/checkin-activity-status", headers)
        try: aj = after.json()
        except Exception: aj = None
        if not isinstance(aj, dict) or (aj.get("data") or {}).get("today_checked_in") is not True:
            return {"ok": False, "status": "failed", "message": "领取接口已返回，但状态尚未确认到账"}
        return {"ok": True, "status": "claimed", "credit": float((cj.get("data") or {}).get("credit") or 0),
                "streakDays": int((cj.get("data") or {}).get("streak_days") or 0), "message": "签到已确认"}


async def checkin_trae(account: dict) -> dict:
    try:
        pool = json.load(open(f"{settings.cred_dir}/.trae-auth.cn.json", encoding="utf-8"))
    except Exception:
        raise RuntimeError("找不到 Trae 账号凭据")
    credential = next((c for c in (pool.get("credentials") or [])
                       if str(c.get("userId")) == str(account.get("accountId"))), None)
    if not credential:
        raise RuntimeError("找不到 Trae 账号凭据")
    base = str(credential.get("host") or "https://api.trae.cn")
    dev = account.get("device") or {}
    device_id = str(dev.get("sessionId") or dev.get("machineId") or "")
    headers = {
        "Authorization": f"Cloud-IDE-JWT {credential.get('accessToken') or ''}",
        "Content-Type": "application/json",
        "User-Agent": "Mozilla/5.0",
        "Origin": "https://www.trae.cn",
        "Referer": "https://www.trae.cn/",
    }
    if device_id:
        headers["x-device-id"] = device_id

    def _msg(resp: httpx.Response):
        try: return resp.json()
        except Exception: return None

    async with httpx.AsyncClient() as client:
        before = await _post(client, f"{base}/trae/api/v2/ug/checkin_credits/status", headers)
        bj = _msg(before)
        if not before.is_success:
            return {"ok": False, "status": "failed", "message": f"状态查询失败 HTTP {before.status_code}"}
        if isinstance(bj, dict) and bj.get("checked_in") is True:
            return {"ok": True, "status": "already", "credit": float(bj.get("credits") or 0), "message": "今天已领取"}
        if isinstance(bj, dict) and bj.get("enable") is False:
            return {"ok": False, "status": "failed", "message": "当前账号签到活动未启用"}
        claim = await _post(client, f"{base}/trae/api/v2/ug/checkin_credits/claim", headers)
        cj = _msg(claim)
        code = (cj or {}).get("code", -1) if isinstance(cj, dict) else -1
        try: code = int(code)
        except Exception: code = -1
        if not claim.is_success or code != 0:
            suffix = "；请稍后重试，勿高频重复领取" if code == 9074 else ("；该设备今日已有领取记录" if code == 9095 else "")
            msg = ((cj or {}).get("message") if isinstance(cj, dict) else None) or f"领取失败 code={code}"
            return {"ok": False, "status": "failed", "code": code, "message": (msg + suffix)[:240]}
        after = await _post(client, f"{base}/trae/api/v2/ug/checkin_credits/status", headers)
        aj = _msg(after)
        if not isinstance(aj, dict) or aj.get("checked_in") is not True:
            return {"ok": False, "status": "failed", "message": "领取接口已返回，但状态尚未确认到账"}
        return {"ok": True, "status": "claimed", "credit": float(aj.get("credits") or 0), "message": "签到已确认"}


async def checkin_account(account: dict) -> dict:
    platform = str(account.get("platform") or "")
    if platform == "WorkBuddy":
        return await checkin_workbuddy(account)
    if platform == "Trae":
        return await checkin_trae(account)
    return {"ok": False, "status": "unsupported", "message": "平台不支持签到"}


async def run_checkins(account_id: str | None = None) -> dict:
    """执行签到；account_id 为空时对所有可签账号执行（后台自动调度每次只调用一个账号）。"""
    async with _LOCK:
        data = get_platform()
        accounts = data.get("accounts") or []
        explicit = account_id is not None and account_id != ""
        matched = []
        for a in accounts:
            if a.get("present") is False or a.get("enabled") is False or (a.get("checkin") or {}).get("enabled") is False:
                continue
            if explicit and str(a.get("id")) != str(account_id) and str(a.get("accountId")) != str(account_id):
                continue
            if not explicit and str(a.get("platform")) not in CHECKIN_PLATFORMS:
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
            ck = dict(acc.get("checkin") or {})
            ck.update({"lastRunAt": finished, "lastStatus": r.get("status"), "lastError": "" if ok else str(r.get("message") or "")})
            acc["checkin"] = ck
            item = {"id": f"chk_{uuid.uuid4().hex[:24]}", "accountId": acc.get("id"), "platform": acc.get("platform"),
                    "ok": ok, "status": r.get("status"), "message": str(r.get("message") or "")[:300],
                    "account": acc.get("account") or acc.get("accountId"), "startedAt": started, "finishedAt": finished}
            if r.get("credit") is not None:
                item["credit"] = r.get("credit")
            history = data.setdefault("checkins", [])
            history.append(item)
            data["checkins"] = history[-2000:]
            results.append(item)
        data["accounts"] = accounts
        save_platform(data)
        return {"ok": True, "results": results}


def _pending_accounts(data: dict, now_ms: int, gap_ms: int) -> list[dict]:
    today = _today_cn()
    pending = []
    for acc in data.get("accounts") or []:
        if acc.get("present") is False or acc.get("enabled") is False:
            continue
        ck = acc.get("checkin") or {}
        if ck.get("enabled") is False:
            continue
        if str(acc.get("platform")) not in CHECKIN_PLATFORMS:
            continue
        last_status = str(ck.get("lastStatus") or "")
        last_at = 0
        try:
            if ck.get("lastRunAt"):
                dt = datetime.fromisoformat(str(ck["lastRunAt"]).replace("Z", "+00:00"))
                last_at = int(dt.timestamp() * 1000)
        except Exception:
            last_at = 0
        if last_at and _today_cn(datetime.fromtimestamp(last_at / 1000, timezone.utc)) == today and last_status in ("claimed", "already"):
            continue
        if last_at and now_ms - last_at < gap_ms:
            continue
        pending.append(acc)
    # 优先没有记录/更久没跑的账号，保证多账号按时间错峰被逐一签到
    pending.sort(key=lambda a: str((a.get("checkin") or {}).get("lastRunAt") or ""))
    return pending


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
        except Exception:
            pass
        try:
            data = get_platform()
            st = data.get("settings") or {}
            gap = max(1000, int(st.get("checkinAccountGapMs") or st.get("checkinIntervalMs") or 300000))
            await asyncio.sleep(gap / 1000.0)
        except asyncio.CancelledError:
            return
