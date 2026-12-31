"""Trae 每日签到（由 Trae 供应商插件提供）。

所有请求头/设备身份统一由 trae_impl/identity.py 提供，本模块只做签到业务流程。
"""
from __future__ import annotations
import json

import httpx

from ._core import core
from . import identity as _identity

TRAE_IDE_VERSION = "0.1.52"
TRAE_UA = "VSCode 1.107.1 (TRAE SOLO CN)"
TRAE_MARKET_CLIENT = "VSCode 1.107.1"
TRAE_IDE_VERSION = _identity.TRAE_IDE_VERSION
TRAE_UA = _identity.TRAE_UA
TRAE_MARKET_CLIENT = _identity.TRAE_MARKET_CLIENT


def _seeded_stream(seed: str, salt: str, nbytes: int) -> bytes:
    return _identity._seeded_stream(seed, salt, nbytes)


def trae_account_id(credential) -> str:
    """DSH 原生 traeAccountId：sha256(edition\0<userId>)[:24]。"""
    from .identity import trae_account_id as _impl
    return _impl(credential)


def derive_checkin_device_id(user_id: str, credential: dict | None = None) -> str:
    """签到设备号：16 位十进制数字（DSH 原生 checkinDeviceIdOf 同式）。

    种子 = `trae-checkin\0<安装 deviceId>\0<账号id>`；安装 deviceId 走
    identity.resolve_trae_identity() 的唯一链路（桌面 storage → CLI 身份）。
    """
    from .identity import checkin_device_id as _impl
    return _impl(user_id, credential)


def derive_market_user_id(user_id: str) -> str:
    from .identity import derive_market_user_id as _impl
    return _impl(user_id)


def derive_session_id(user_id: str) -> str:
    from .identity import derive_session_id as _impl
    return _impl(user_id)


def build_checkin_headers(user_id: str, access_token: str, credential: dict | None = None) -> dict:
    from .identity import checkin_headers
    return checkin_headers(user_id, access_token, credential)


async def _post(client: httpx.AsyncClient, url: str, headers: dict, timeout: float = 30.0) -> httpx.Response:
    return await client.post(url, headers=headers, content=b"{}", timeout=timeout)


def _code_of(j) -> int:
    try:
        return int(j.get("code", -1)) if isinstance(j, dict) else -1
    except Exception:
        return -1


async def checkin_trae(account: dict) -> dict:
    try:
        pool = json.load(open(f"{core('config').settings.cred_dir}/.trae-auth.cn.json", encoding="utf-8"))
    except Exception:
        raise RuntimeError("找不到 Trae 账号凭据")
    credential = next((c for c in (pool.get("credentials") or [])
                       if str(c.get("userId")) == str(account.get("accountId"))), None)
    if not credential:
        raise RuntimeError("找不到 Trae 账号凭据")
    base = str(credential.get("host") or "https://api.trae.cn").rstrip("/")
    user_id = str(credential.get("userId") or "")
    headers = build_checkin_headers(user_id, str(credential.get("accessToken") or ""), credential)

    def _json(resp: httpx.Response):
        try:
            return resp.json()
        except Exception:
            return None

    async with httpx.AsyncClient() as client:
        before = await _post(client, f"{base}/trae/api/v2/ug/checkin_credits/status", headers)
        bj = _json(before)
        bcode = _code_of(bj)
        if not before.is_success:
            return {"ok": False, "status": "failed", "code": bcode, "message": f"状态查询失败 HTTP {before.status_code}"}
        # 业务错误码优先：HTTP 200 + code 1001/4014 是凭据失效，不能当成「活动未启用」
        if bcode not in (-1, 0):
            msg = str((bj or {}).get("message") or "")
            if bcode in (1001, 4014):
                return {"ok": False, "status": "invalid", "code": bcode, "message": f"凭据失效（code {bcode}），请重新登录"}
            return {"ok": False, "status": "failed", "code": bcode, "message": f"状态查询失败 code={bcode} {msg}"[:240]}
        if isinstance(bj, dict) and bj.get("checked_in") is True:
            return {"ok": True, "status": "already", "credit": float(bj.get("credits") or 0), "message": "今天已领取"}
        if isinstance(bj, dict) and bj.get("enable") is False:
            return {"ok": False, "status": "failed", "message": "当前账号签到活动未启用"}

        claim = await _post(client, f"{base}/trae/api/v2/ug/checkin_credits/claim", headers)
        cj = _json(claim)
        code = _code_of(cj)
        if not claim.is_success or code != 0:
            msg = str((cj or {}).get("message") or f"领取失败 code={code}")
            suffix = ""
            if code == 9074:
                suffix = "；设备级限流，稍后重试"
            elif code == 9095:
                suffix = "；该设备今日已有领取记录"
            elif code in (1001, 4014):
                suffix = "；凭据失效，请重新登录"
            return {"ok": False, "status": "failed", "code": code, "message": (msg + suffix)[:240]}

        after = await _post(client, f"{base}/trae/api/v2/ug/checkin_credits/status", headers)
        aj = _json(after)
        if _code_of(aj) not in (-1, 0) or not isinstance(aj, dict) or aj.get("checked_in") is not True:
            return {"ok": False, "status": "failed", "message": "领取接口已返回，但状态尚未确认到账"}
        return {"ok": True, "status": "claimed", "credit": float(aj.get("credits") or 0), "message": "签到已确认"}
