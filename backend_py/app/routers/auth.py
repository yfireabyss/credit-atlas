"""认证路由：登录、刷新、登出、认证设置、我的账户。"""
from __future__ import annotations

from fastapi import APIRouter, Request

from ..api_deps import (
    _body, _err, _json, _not_implemented, _service,
    _require_auth, _require_admin, _issue_login, _identify, _is_admin, _public_key, _role_of,
)
from ..config import settings
from ..db import db
from ..platform_state import get_auth_settings, save_auth_settings, get_platform, get_users

router = APIRouter()


@router.post("/api/login")
@router.post("/v1/api/login")
async def api_login(request: Request):
    body = await _body(request)
    user = str(body.get("user") or body.get("u") or body.get("username") or "").strip()
    password = str(body.get("pass") or body.get("p") or body.get("password") or "")
    if not user or not password:
        return _err("用户名或密码错误", 401)
    return _issue_login(request, user, password, totp=body.get("totp"), remember=body.get("remember"))


@router.post("/api/auth/refresh")
@router.post("/v1/api/auth/refresh")
async def api_auth_refresh(request: Request):
    fn = _service("refresh_session")
    if fn is None:
        return _not_implemented("refresh_session")
    raw = request.cookies.get("ct_refresh") or _service("extract_cookie_token")(request.headers.get("cookie"))
    try:
        result = fn(raw)
    except PermissionError as exc:
        return _err(str(exc), 401)
    except Exception as exc:
        return _err(str(exc), 400)
    cookie_fn = _service("refresh_cookie_header")
    headers = {"Set-Cookie": cookie_fn(result.get("refresh_token") or "", settings)} if cookie_fn else {}
    out = {k: v for k, v in result.items() if k not in ("refresh_token", "access_token")}
    out["token"] = result.get("token") or result.get("access_token")
    out["access_token"] = out["token"]
    out["session"] = {k: v for k, v in (result.get("session") or {}).items()
                      if k not in ("refresh_token", "cookie")}
    return _json(out, 200, headers)


@router.post("/api/auth/logout")
@router.post("/v1/api/auth/logout")
async def api_auth_logout(request: Request):
    ident = _identify(request)
    fn = _service("logout")
    if fn is None:
        return _not_implemented("logout")
    result = fn(ident.get("sid") if ident else None)
    clear_fn = _service("clear_refresh_cookie_header")
    headers = {"Set-Cookie": clear_fn()} if clear_fn else {}
    return _json(result, 200, headers)


@router.get("/api/auth/settings")
@router.get("/v1/api/auth/settings")
async def api_auth_settings_get():
    return get_auth_settings()


@router.patch("/api/auth/settings")
@router.patch("/v1/api/auth/settings")
async def api_auth_settings_patch(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    current = get_auth_settings()
    current.update({k: v for k, v in body.items() if k in ("registrationEnabled", "welcomeCredits", "allowRegistration")})
    save_auth_settings(current)
    return {"ok": True, "authSettings": current}


@router.get("/api/me")
@router.get("/v1/api/me")
async def api_me(request: Request):
    ident, err = _require_auth(request)
    if err:
        return err
    owner = ident.get("username") or _role_of(ident)
    admin = _is_admin(ident)
    try:
        where = "" if admin else " WHERE owner = %s"
        args = () if admin else (owner,)
        usage = db.one("SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens),0) AS inputTokens, "
                       "COALESCE(SUM(output_tokens),0) AS outputTokens, COALESCE(SUM(credit),0) AS credit "
                       "FROM requests" + where, args) or {}
    except Exception:
        usage = {}
    try:
        recent = db.query("SELECT id, provider, model, status, latency_ms AS latencyMs, "
                          "input_tokens AS inputTokens, output_tokens AS outputTokens, created_at AS createdAt "
                          "FROM requests" + where + " ORDER BY id DESC LIMIT 20", args)
    except Exception:
        recent = []
    keys = [_public_key(k) for k in get_platform().get("virtualKeys", [])
            if admin or k.get("owner") == owner]
    me = dict(ident.get("user") or {"name": owner, "role": _role_of(ident)})
    me.setdefault("name", owner)
    if admin:
        users = get_users()
        vals = list(users.values()) if isinstance(users, dict) else users
        me["credits"] = sum(float(u.get("credits") or 0) for u in vals if isinstance(u, dict))
        me["totalCredits"] = sum(float(u.get("totalCredits") or 0) for u in vals if isinstance(u, dict))
        me["usedCredits"] = sum(float(u.get("usedCredits") or 0) for u in vals if isinstance(u, dict))
    return {"user": me, "usage": usage, "keys": keys, "recent": recent,
            "authSettings": get_auth_settings()}


