"""Trae 每日签到（由 Trae 供应商插件提供）。

签到（`checkin_credits/claim`）与对话是**两套不同的请求头**：
- 对话走 SOLO/agent-v3 的加密协议头（icube-ai / stable_cn）；
- 签到必须带完整客户端头（VSCode 1.107.1 (TRAE SOLO CN) + Market/Device/Session 等），
  其中 X-Device-Id 是**基于 user_id 确定性派生的 15 位数字**，不是凭据里 32 位 hex 的 device id。
  带错/不带 X-Device-Id 的领取会被上游以 HTTP 200 + code 9004（参数错误）拒绝；
  账号本身未签到却会拿到 9074（设备级限流）。
本模块按 user_id 稳定派生 设备号 / 市场用户 id / 会话 id，并发送完整客户端头。
"""
from __future__ import annotations
import hashlib
import json
import struct
import uuid

import httpx

from ._core import core

TRAE_IDE_VERSION = "0.1.52"
TRAE_UA = "VSCode 1.107.1 (TRAE SOLO CN)"
TRAE_MARKET_CLIENT = "VSCode 1.107.1"


def _seeded_stream(seed: str, salt: str, nbytes: int) -> bytes:
    """确定性伪随机流：SHA256(utf8(salt:seed) ++ counterBE32)，与参考实现同算法。"""
    prefix = f"{salt}:{seed}".encode()
    out = bytearray()
    counter = 0
    while len(out) < nbytes:
        out += hashlib.sha256(prefix + struct.pack(">I", counter)).digest()
        counter += 1
    return bytes(out[:nbytes])


def trae_account_id(credential) -> str:
    """DSH 原生 traeAccountId：sha256(edition\0<userId>)[:24]。"""
    edition = str((credential or {}).get("edition") or "cn")
    fusion = (credential or {}).get("uidFusionInfo") if isinstance((credential or {}).get("uidFusionInfo"), dict) else {}
    uid = str((fusion or {}).get("newUid") or (fusion or {}).get("businessUid")
              or (credential or {}).get("userId") or (credential or {}).get("accountName") or "unknown")
    return hashlib.sha256(f"{edition}\0{uid}".encode("utf-8")).hexdigest()[:24]


def derive_checkin_device_id(user_id: str, credential: dict | None = None) -> str:
    """签到设备号：16 位十进制数字（DSH 原生 checkinDeviceIdOf 同式）。

    种子 = `trae-checkin\0<安装 deviceId>\0<账号id>`；安装 deviceId 走
    identity.resolve_trae_identity() 的唯一链路（桌面 storage → CLI 身份）。
    """
    from .identity import resolve_trae_identity, device_id_of, checkin_device_id_of
    ident = resolve_trae_identity(str((credential or {}).get("edition") or "cn"))
    account_id = trae_account_id(credential) if credential else str(user_id)
    return checkin_device_id_of(device_id_of(ident), account_id)


def derive_market_user_id(user_id: str) -> str:
    raw = bytearray(_seeded_stream(str(user_id), "market", 16))
    raw[6] = (raw[6] & 0x0F) | 0x40
    raw[8] = (raw[8] & 0x3F) | 0x80
    h = raw.hex()
    return f"{h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:32]}"


def derive_session_id(user_id: str) -> str:
    return _seeded_stream(str(user_id), "sess", 32).hex()


def build_checkin_headers(user_id: str, access_token: str, credential: dict | None = None) -> dict:
    trace = uuid.uuid4().hex
    return {
        "Content-Type": "application/json",
        "Accept": "*/*",
        "Accept-Language": "zh-CN",
        "User-Agent": TRAE_UA,
        "Authorization": f"Cloud-IDE-JWT {access_token}",
        "X-Market-Client-Id": TRAE_MARKET_CLIENT,
        "X-Market-User-Id": derive_market_user_id(user_id),
        "X-User-Region": "CN",
        "X-Device-Id": derive_checkin_device_id(user_id, credential),
        "X-Lgw-Req-Sdk-Type": "3",
        "Package-Type": "stable_cn",
        "X-Lscbd-Aid": "787976",
        "X-Lscbd-Platform": "windows",
        "App-Version": TRAE_IDE_VERSION,
        "X-Tt-Trace-Id": f"00-{trace}-01",
        "Vscode-Sessionid": derive_session_id(user_id),
        "X-Request-Id": str(uuid.uuid4()),
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "no-cors",
        "Sec-Fetch-Site": "none",
    }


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
