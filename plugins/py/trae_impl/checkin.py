"""Trae 每日签到（由 Trae 供应商插件提供）。"""
from __future__ import annotations
import json
import httpx

from ._core import core


async def _post(client: httpx.AsyncClient, url: str, headers: dict, timeout: float = 30.0) -> httpx.Response:
    return await client.post(url, headers=headers, content=b"{}", timeout=timeout)


async def checkin_trae(account: dict) -> dict:
    try:
        pool = json.load(open(f"{core('config').settings.cred_dir}/.trae-auth.cn.json", encoding="utf-8"))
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


