"""MiniMax 统一请求身份服务（所有出站请求的 headers / query / 签名唯一来源）。

对齐 DSH 原生插件 dsh-minimax-connect@0.2.0：
- 普通账号接口：Authorization: Bearer <token> + accept/content-type；
- 签到（cn 区）：必须使用 buildSignedSigninRequest 的签名请求，origin
  https://agent.minimaxi.com，query 含 device_platform/biz_id/app_id/.../timezone_id，
  headers 增加 yy / x-timestamp / x-signature；
- 其他模块不得自行拼身份头，只能调用本模块。
"""
from __future__ import annotations

import hashlib
import platform
import time
import urllib.parse

SIGNIN_SIGN_ORIGIN = "https://agent.minimaxi.com"
SIGNIN_SIGN_APP_VERSION = "0.8.5"
TIMEZONE_ID = "Asia/Shanghai"
MINIMAX_CODE_UA = "MiniMaxCode"


def json_headers(token: str = "", *, accept: str = "application/json", content_type: bool = True) -> dict:
    h = {"accept": accept}
    if content_type:
        h["content-type"] = "application/json"
    if token:
        h["authorization"] = f"Bearer {token}"
    return h


def profile_headers(token: str) -> dict:
    return json_headers(token, content_type=False)


def probe_headers(token: str) -> dict:
    return json_headers(token)


def collect_headers(token: str, *, content_type: bool = False) -> dict:
    return json_headers(token, content_type=content_type)


def media_headers(token: str) -> dict:
    return json_headers(token)


def websocket_headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def oauth_headers() -> dict:
    """OAuth 设备码/刷新请求的统一身份头（form 请求，不带 Bearer）。"""
    return {"Accept": "application/json"}


def profile_request(token: str) -> dict:
    """user/info 的请求路径与 query、头统一由身份服务给出。"""
    return {
        "path": "/v1/api/user/info",
        "params": {"device_platform": "web", "biz_id": "3"},
        "headers": profile_headers(token),
    }


def relay_headers(site_global: bool, auth_mode: str, token: str, anthropic_version: str) -> dict:
    """中转推理端点的身份头（minimax.py::_headers 的唯一实现）。"""
    h = {"content-type": "application/json", "accept": "application/json"}
    tok = str(token or "")
    oauth = tok.startswith("mmoat_") or str(auth_mode or "apikey").lower() == "oauth"
    if oauth:
        h["authorization"] = f"Bearer {tok}"
    else:
        h["x-api-key"] = tok
        h["anthropic-version"] = anthropic_version
    if site_global:
        h["X-Forwarded-For"] = "8.8.8.8"
    return h


def _md5(v: str) -> str:
    return hashlib.md5(v.encode("utf-8")).hexdigest()


def _encode_uri_component(s: str) -> str:
    return urllib.parse.quote(s, safe="-_.!~*'()")


def _js_os_name() -> str:
    p = (platform.system() or "").lower()
    if p == "darwin":
        return "darwin"
    if p == "windows":
        return "win32"
    return p or "linux"


def signin_signed_request(pathname: str, body: str | None, token: str, real_user_id: str,
                          now_ms: int | None = None) -> dict:
    """DSH 原生 buildSignedSigninRequest 的逐字节同式实现。

    返回 {"url": 不含 query 的 origin+path, "params": 有序 query dict,
          "query": URLSearchParams 字符串, "headers": {...}}。
    """
    now = int(now_ms if now_ms is not None else time.time() * 1000)
    try:
        offset = int(time.localtime(now / 1000).tm_gmtoff)
    except Exception:
        offset = 0
    params = {
        "device_platform": "web",
        "biz_id": "3",
        "app_id": "3001",
        "version_code": "22201",
        "is_desktop": "1",
        "desktop_version": SIGNIN_SIGN_APP_VERSION,
        "unix": str(now),
        "timezone_offset": str(offset),
        "sys_language": "zh",
        "lang": "zh",
        "device_id": "0",
        "os_name": _js_os_name(),
        "browser_name": "mcode",
        "user_id": str(real_user_id or ""),
        "client": "mcode",
        "timezone_id": TIMEZONE_ID,
    }
    query = urllib.parse.urlencode(params)
    path_with_search = f"{pathname}?{query}"
    second = now // 1000
    yy_body = body if body is not None else "{}"
    signature_body = body if body is not None else ""
    return {
        "url": SIGNIN_SIGN_ORIGIN + pathname,
        "params": params,
        "query": query,
        "headers": {
            "Accept": "application/json",
            "Content-Type": "application/json",
            "User-Agent": MINIMAX_CODE_UA,
            "Authorization": f"Bearer {token}",
            "yy": _md5(f"{_encode_uri_component(path_with_search)}_{yy_body}{_md5(str(now))}ooui"),
            "x-timestamp": str(second),
            "x-signature": _md5(f"{second}I*7Cf%WZ#S&%1RlZJ&C2{signature_body}"),
        },
    }
