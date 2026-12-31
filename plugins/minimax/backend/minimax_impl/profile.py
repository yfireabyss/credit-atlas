"""MiniMax 账号资料（只读）：把 token 换成可展示的账号名（手机号）。

官方只读接口::

    GET https://agent.minimax.cn/v1/api/user/info?device_platform=web&biz_id=3
    Authorization: Bearer <access_token>

实测返回（2026-12-29）::

    {"data":{"userInfo":{"name":"MiniMax318390","userID":"GqLZQqAv5xmK",
                         "phone":"13800138003","vipInfo":{...}}}}

⚠️ 必须带 ``?device_platform=web&biz_id=3``：不带这两个参数时上游返回
``statusInfo.code=1200019``（“服务端开小差了”），不是 401 —— 很容易被误判成
“token 有效”，实际根本没拿到资料。
"""
from __future__ import annotations

import httpx
import urllib.parse
from . import identity

_req = identity.profile_request("")
USERINFO_PATH = _req["path"] + "?" + urllib.parse.urlencode(_req["params"])

AGENT_HOST_CN = "https://agent.minimax.cn"
AGENT_HOST_GLOBAL = "https://agent.minimax.io"


def agent_host(site: str = "cn") -> str:
    return AGENT_HOST_GLOBAL if str(site or "cn").lower() == "global" else AGENT_HOST_CN


def _first(source: dict, keys: list[str]) -> str:
    if not isinstance(source, dict):
        return ""
    for key in keys:
        value = source.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


async def fetch_user_info(token: str, site: str = "cn") -> dict:
    """用 access_token 换取账号资料，返回 {ok, phone, name, userId, error}。"""
    token = str(token or "").strip()
    if not token:
        return {"ok": False, "phone": "", "name": "", "userId": "", "error": "缺少 accessToken"}
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.get(
                f"{agent_host(site)}{USERINFO_PATH}",
                headers=identity.profile_headers(token),
            )
    except Exception as exc:
        return {"ok": False, "phone": "", "name": "", "userId": "", "error": f"资料查询失败：{str(exc)[:120]}"}
    if resp.status_code in (401, 403):
        return {"ok": False, "phone": "", "name": "", "userId": "", "error": f"鉴权失败 HTTP {resp.status_code}"}
    if resp.status_code != 200:
        return {"ok": False, "phone": "", "name": "", "userId": "", "error": f"资料查询失败 HTTP {resp.status_code}"}
    try:
        data = resp.json()
    except Exception:
        data = {}
    info = {}
    if isinstance(data, dict):
        payload = data.get("data")
        if isinstance(payload, dict):
            candidate = payload.get("userInfo")
            if isinstance(candidate, dict):
                info = candidate
        if not info:
            info = payload if isinstance(payload, dict) else data
    phone = _first(info, ["phone", "mobile", "phoneNumber", "phone_number"])
    name = _first(info, ["name", "nickname", "userName", "user_name"])
    user_id = _first(info, ["userID", "userId", "user_id", "realUserID", "id"])
    if not phone and not name:
        return {"ok": False, "phone": "", "name": "", "userId": "",
                "error": "账号资料为空（上游未返回手机号）"}
    return {"ok": True, "phone": phone, "name": name, "userId": user_id, "error": ""}


def display_name(phone: str, name: str = "", user_id: str = "") -> str:
    """账号展示名优先级：手机号 > 昵称 > userID > 兜底。"""
    for candidate in (phone, name, user_id):
        if candidate and str(candidate).strip():
            return str(candidate).strip()
    return "MiniMax"
