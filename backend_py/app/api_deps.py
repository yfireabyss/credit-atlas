"""API 公共依赖：响应构造、请求体读取、身份识别与管理员鉴权。

路由模块（backend_py/app/routers/*.py）与 api.py 都从这里取同一套辅助函数，
避免每个路由文件各写一份 _require_admin / _err。
"""
from __future__ import annotations

from typing import Any

from fastapi import Request
from fastapi.responses import JSONResponse

from .config import settings

CORS_HEADERS = [
    "authorization", "content-type", "accept", "x-api-key", "anthropic-version",
    "x-requested-with", "cache-control",
]
CORS_METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"]


def _set_cors(response, request):
    from . import api_deps as _ad
    origin = _cors_origin(request)
    if origin:
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Access-Control-Allow-Credentials"] = "true"
        response.headers["Vary"] = "Origin"
        response.headers["Access-Control-Allow-Headers"] = ", ".join(CORS_HEADERS)
        response.headers["Access-Control-Allow-Methods"] = ", ".join(CORS_METHODS)
    return response

try:
    from . import security as _security
except ImportError:  # pragma: no cover
    _security = None


def _json(data: Any, status: int = 200, headers: dict[str, str] | None = None) -> JSONResponse:
    return JSONResponse(status_code=status, content=data, headers=headers)


def _err(message: str, status: int = 400, headers: dict[str, str] | None = None) -> JSONResponse:
    return _json({"error": str(message)}, status, headers)


def _not_implemented(name: str) -> JSONResponse:
    return _err(f"{name} 模块尚未实现（501）", 501)


def _client_ip(request: Request) -> str:
    return str(request.headers.get("x-forwarded-for", "").split(",")[0].strip()
               or request.client.host if request.client else "")


async def _body(request: Request) -> dict:
    try:
        data = await request.json()
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _allowed_origins() -> list[str]:
    out: list[str] = []
    for origin in list(settings.cors_origins or []) + [settings.frontend_origin or ""]:
        value = str(origin).strip().rstrip("/")
        if value and value not in out:
            out.append(value)
    return out


def _cors_origin(request: Request) -> str | None:
    origin = str(request.headers.get("origin") or "").rstrip("/")
    allowed = _allowed_origins()
    if "*" in allowed:
        return origin or "*"
    return origin if origin in allowed else None


def _service(name: str) -> Any:
    if _security is None:
        return None
    return getattr(_security, name, None)


def _auth_svc() -> Any:
    return getattr(_security, "AuthService", None)() if _security else None


def _identify(request: Request) -> dict | None:
    fn = _service("identify")
    if fn is None:
        return None
    try:
        return fn(request, request.query_params.get("token"))
    except Exception:
        return None


def _role_of(identity: dict | None) -> str:
    if not identity:
        return ""
    return str(identity.get("role") or (identity.get("user") or {}).get("role") or "user").lower()


def _is_admin(identity: dict | None) -> bool:
    return _role_of(identity) in ("admin", "superadmin")


def _require_auth(request: Request) -> tuple[dict | None, JSONResponse | None]:
    ident = _identify(request)
    if not ident:
        return None, _err("未授权：请登录或提供 API Key", 401)
    return ident, None


def _require_admin(request: Request) -> tuple[dict | None, JSONResponse | None]:
    ident, err = _require_auth(request)
    if err:
        return None, err
    if not _is_admin(ident):
        return ident, _err("需要管理员权限", 403)
    return ident, None




def _public_key(key: dict) -> dict:
    return {k: v for k, v in key.items() if k not in ("hash", "secret")}


def _issue_login(request: Request, user: str, password: str, totp: str | None = None,
                 remember: Any = False) -> JSONResponse:
    fn = _service("login_user")
    if fn is None:
        return _not_implemented("login_user")
    try:
        result = fn(user, password, ip=_client_ip(request),
                    user_agent=str(request.headers.get("user-agent") or "")[:300], totp=totp)
    except PermissionError as exc:
        return _err(str(exc), 401)
    except Exception as exc:
        return _err(str(exc), 400)
    cookie_fn = _service("refresh_cookie_header")
    clear_fn = _service("clear_refresh_cookie_header")
    headers: dict[str, str] = {}
    if cookie_fn:
        ttl = 30 * 86400 if remember else 7 * 86400
        headers["Set-Cookie"] = cookie_fn(result.get("refresh_token") or "", settings, max_age=ttl)
    out = {k: v for k, v in result.items() if k not in ("refresh_token", "session")}
    sess = dict(result.get("session") or {})
    sess.pop("refresh_token", None)
    sess.pop("cookie", None)
    out["session"] = sess
    return _json(out, 200, headers)


