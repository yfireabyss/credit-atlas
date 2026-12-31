"""MiniMax 每日签到（由 MiniMax 供应商插件提供）。

官方接口（platform.minimax.cn/docs「签到」相关条目；实测 2026-12-29）：

- 状态：``GET https://agent.minimax.cn/minimax-cloud/api/v1/signin/status?timezone_id=<IANA>``
- 领取：``POST https://agent.minimax.cn/minimax-cloud/api/v1/signin/claim?timezone_id=<IANA>``（body ``{}``）

⚠️ 三个必须记住的点（来自官方/参考实现实测）：

1. **``timezone_id`` 是 query 参数且必填**：放请求头无效、不带报
   ``base_resp.status_code = 1406010011 invalid timezone_id``
   —— 而且**这种错误也是 HTTP 200**，判据只能是 ``base_resp.status_code``。
2. **幂等判据是响应体的 ``claim_result``**（``1``=本次真领取、``2``=已领过），
   不是 HTTP 状态码（重复领取同样 200）。缺失/越界一律判失败，**绝不虚报成功**。
3. **``points`` 是总数，``bonus_points`` 已含在内，不得相加**。

状态字段（status 接口 ``data.days[]``）：``2``=今日可领、``3``=今日已领、``1``=未到；
``is_today`` 标出今天对应哪一天。
"""
from __future__ import annotations

import time

import httpx

from . import pool
from . import identity

SIGNIN_STATUS = "/minimax-cloud/api/v1/signin/status"
SIGNIN_CLAIM = "/minimax-cloud/api/v1/signin/claim"
AGENT_HOST_CN = "https://agent.minimax.cn"
AGENT_HOST_GLOBAL = "https://agent.minimax.io"
TIMEZONE_ID = "Asia/Shanghai"

_REAL_USER_ID_CACHE: dict[str, str] = {}


def _agent_host(global_site: bool = False) -> str:
    return AGENT_HOST_GLOBAL if global_site else AGENT_HOST_CN


def _base_resp_error(data: dict) -> str:
    """业务错误在 base_resp.status_code（HTTP 200 也可能是错误）。"""
    br = data.get("base_resp") if isinstance(data, dict) else None
    if not isinstance(br, dict):
        return ""
    try:
        code = int(br.get("status_code") or 0)
    except Exception:
        code = 0
    if code == 0:
        return ""
    return f"{br.get('status_msg') or '业务错误'}（code={code}）"


async def _real_user_id(client: httpx.AsyncClient, token: str) -> str:
    """DSH 原生 fetchSigninRealUserId：签名请求 GET /v1/api/user/info 取 realUserID。"""
    if token in _REAL_USER_ID_CACHE:
        return _REAL_USER_ID_CACHE[token]
    try:
        req = identity.signin_signed_request("/v1/api/user/info", None, token, "")
        resp = await client.get(req["url"], params=req["params"], headers=req["headers"])
        data = resp.json()
        payload = data.get("data") if isinstance(data, dict) else {}
        info = (payload.get("userInfo") or payload.get("user_info")
                or data.get("userInfo") or {}) if isinstance(data, dict) else {}
        uid = ""
        if isinstance(info, dict):
            uid = str(info.get("realUserID") or info.get("real_user_id") or "")
    except Exception:
        uid = ""
    _REAL_USER_ID_CACHE[token] = uid
    return uid


async def _fetch_status(client: httpx.AsyncClient, token: str, host: str) -> tuple[int, dict]:
    real_user_id = await _real_user_id(client, token)
    req = identity.signin_signed_request(SIGNIN_STATUS, None, token, real_user_id)
    resp = await client.get(req["url"], params=req["params"], headers=req["headers"])
    try:
        data = resp.json()
    except Exception:
        data = {}
    return resp.status_code, data if isinstance(data, dict) else {}


async def _claim(client: httpx.AsyncClient, token: str, host: str) -> tuple[int, dict]:
    real_user_id = await _real_user_id(client, token)
    req = identity.signin_signed_request(SIGNIN_CLAIM, "{}", token, real_user_id)
    resp = await client.post(req["url"], params=req["params"], headers=req["headers"], content=b"{}")
    try:
        data = resp.json()
    except Exception:
        data = {}
    return resp.status_code, data if isinstance(data, dict) else {}


async def checkin_minimax(account: dict) -> dict:
    """领一次；返回 {ok, status, credit, message}。status: claimed/already/failed/error。"""
    account_id = str(account.get("accountId") or "")
    label = str(account.get("account") or "")
    token = pool.access_token(account_id, label)
    if not token:
        return {"ok": False, "status": "failed", "message": "找不到 MiniMax 账号凭据"}
    host = _agent_host(False)

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            code, status_data = await _fetch_status(client, token, host)
            if code in (401, 403):
                return {"ok": False, "status": "failed", "message": f"鉴权失败 HTTP {code}"}
            if code != 200:
                return {"ok": False, "status": "failed", "message": f"状态查询失败 HTTP {code}"}
            err = _base_resp_error(status_data)
            if err:
                return {"ok": False, "status": "failed", "message": f"状态查询失败：{err}"}

            payload = status_data.get("data") if isinstance(status_data.get("data"), dict) else status_data
            days = payload.get("days") if isinstance(payload, dict) else None
            today = next((d for d in (days or []) if isinstance(d, dict) and d.get("is_today")), None)
            if today is None:
                return {"ok": False, "status": "failed", "message": "签到状态未返回今日条目"}
            try:
                day_status = int(today.get("status") or 0)
            except Exception:
                day_status = 0
            if day_status == 3:
                return {"ok": True, "status": "already", "credit": float(today.get("points") or 0),
                        "message": "今天已领取"}
            if day_status != 2:
                return {"ok": False, "status": "failed",
                        "message": f"今天不可领取 status={day_status}"}

            claim_code, claim_data = await _claim(client, token, host)
            if claim_code in (401, 403):
                return {"ok": False, "status": "failed", "message": f"鉴权失败 HTTP {claim_code}"}
            if claim_code != 200:
                return {"ok": False, "status": "failed", "message": f"领取失败 HTTP {claim_code}"}
            err = _base_resp_error(claim_data)
            if err:
                return {"ok": False, "status": "failed", "message": f"领取失败：{err}"}

            data = claim_data.get("data") if isinstance(claim_data.get("data"), dict) else claim_data
            try:
                claim_result = int(data.get("claim_result"))
            except Exception:
                return {"ok": False, "status": "failed",
                        "message": f"签到响应缺少有效的 claim_result（实际值：{data.get('claim_result')}）"}
            if claim_result == 2:
                return {"ok": True, "status": "already", "credit": 0.0,
                        "message": "今日已签到（服务端判定为重复领取）"}
            if claim_result != 1:
                return {"ok": False, "status": "failed",
                        "message": f"领取结果未知 claim_result={claim_result}"}

            # points 是总数（已含 bonus_points），不得相加
            try:
                gained = float(data.get("points") or data.get("bonus_points") or 0)
            except Exception:
                gained = 0.0
            return {"ok": True, "status": "claimed", "credit": gained,
                    "message": f"签到成功 +{gained:g} 积分（时区 {TIMEZONE_ID}）"}
    except Exception as exc:
        return {"ok": False, "status": "error", "message": f"签到请求失败：{str(exc)[:160]}"}


async def signin_status(token: str) -> dict:
    """只读查询今日签到状态（控制台/自检用）。"""
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            code, data = await _fetch_status(client, token, _agent_host(False))
    except Exception as exc:
        return {"ok": False, "error": f"状态查询失败：{str(exc)[:120]}"}
    if code != 200:
        return {"ok": False, "error": f"状态查询失败 HTTP {code}"}
    err = _base_resp_error(data)
    if err:
        return {"ok": False, "error": err}
    payload = data.get("data") if isinstance(data.get("data"), dict) else {}
    today = next((d for d in (payload.get("days") or []) if isinstance(d, dict) and d.get("is_today")), {})
    return {"ok": True, "status": today.get("status"), "points": today.get("points"),
            "dayNo": today.get("day_no"), "checkedAt": int(time.time() * 1000)}
