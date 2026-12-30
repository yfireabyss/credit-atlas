"""WorkBuddy 每日签到（由供应商插件提供）。"""
from __future__ import annotations
import httpx

from ._core import core
from . import direct


async def _post(client: httpx.AsyncClient, url: str, headers: dict, timeout: float = 30.0) -> httpx.Response:
    return await client.post(url, headers=headers, content=b"{}", timeout=timeout)


async def checkin_workbuddy(account: dict) -> dict:
    settings = core("config").settings
    found = direct.read_vault_document(settings.cred_dir, account.get("accountId") or "")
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
