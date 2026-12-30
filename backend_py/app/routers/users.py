"""用户账号 CRUD 与注册路由。"""
from __future__ import annotations

from fastapi import APIRouter, Request
import time
import secrets as _secrets

from ..api_deps import _require_admin, _body, _err, _role_of, _identify, _require_auth
from ..platform_state import get_users, save_users, users_public, get_auth_settings, save_auth_settings

router = APIRouter()


@router.get("/api/users")
@router.get("/v1/api/users")
async def api_users(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = users_public()
    if _role_of(_identify(request)) != "superadmin":
        data = [u for u in data if u.get("role") != "superadmin"]
    return {"data": data, "authSettings": get_auth_settings(), "actorRole": _role_of(_identify(request))}


@router.post("/api/users")
@router.post("/v1/api/users")
async def api_users_create(request: Request):
    ident, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    name = str(body.get("name") or body.get("user") or "").strip()
    password = str(body.get("pass") or body.get("password") or "")
    role = str(body.get("role") or "user")
    if not name: return _err("用户名必填", 400)
    if len(password) < 8 or len(password) > 128: return _err("密码长度需为 8-128 位", 400)
    if role not in ("user", "admin"): return _err("角色只能是 user 或 admin", 400)
    if _role_of(ident) != "superadmin" and role == "admin": pass
    users = get_users()
    if name in users: return _err("用户名已存在", 400)
    import secrets as _secrets
    salt = _secrets.token_hex(16)
    credits = 0.0
    try: credits = float(body.get("credits") or 0)
    except Exception: credits = 0.0
    users[name] = {"salt": salt, "hash": _hash_pw(password, salt), "pbkdf2Iterations": 600000,
                   "role": role, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                   "disabled": False, "credits": credits, "totalCredits": credits, "usedCredits": 0,
                   "allowWebLogin": bool(body.get("allowWebLogin", role != "superadmin"))}
    save_users(users)
    return {"ok": True, "user": users_public_name(name)}


@router.patch("/api/users/{name}")
@router.patch("/v1/api/users/{name}")
async def api_users_patch(name: str, request: Request):
    ident, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    users = get_users()
    if name not in users:
        return _err("用户不存在", 404)
    actor = _role_of(ident)
    target_role = str(users[name].get("role") or "user")
    if target_role == "superadmin" and actor != "superadmin":
        return _err("只有超级管理员可以修改超级管理员", 403)
    if "pass" in body and body.get("pass"):
        pw = str(body["pass"])
        if len(pw) < 8: return _err("密码长度需为 8-128 位", 400)
        salt = __import__("secrets").token_hex(16)
        users[name]["salt"] = salt
        users[name]["hash"] = _hash_pw(pw, salt)
        users[name]["pbkdf2Iterations"] = 600000
    if "role" in body and body.get("role"):
        new_role = str(body["role"])
        if new_role not in ("superadmin", "admin", "user"): return _err("角色非法", 400)
        if new_role == "superadmin" and actor != "superadmin": return _err("只有超级管理员可以授予超级管理员", 403)
        users[name]["role"] = new_role
    if "allowWebLogin" in body: users[name]["allowWebLogin"] = bool(body["allowWebLogin"])
    if "disabled" in body: users[name]["disabled"] = bool(body["disabled"])
    if body.get("addCredits") not in (None, ""):
        try: delta = float(body["addCredits"])
        except Exception: return _err("积分必须是数字", 400)
        users[name]["credits"] = float(users[name].get("credits") or 0) + delta
        if delta > 0: users[name]["totalCredits"] = float(users[name].get("totalCredits") or 0) + delta
    save_users(users)
    return {"ok": True, "user": users_public_name(name)}


@router.delete("/api/users/{name}")
@router.delete("/v1/api/users/{name}")
async def api_users_delete(name: str, request: Request):
    ident, err = _require_admin(request)
    if err: return err
    users = get_users()
    if name not in users: return _err("用户不存在", 404)
    actor_name = str(ident.get("username") or "")
    if name == actor_name: return _err("不能删除当前登录账号", 400)
    if str(users[name].get("role")) == "superadmin" and _role_of(ident) != "superadmin":
        return _err("只有超级管理员可以删除超级管理员", 403)
    remaining_admins = [k for k, v in users.items() if k != name and str(v.get("role")) == "superadmin"]
    if str(users[name].get("role")) == "superadmin" and not remaining_admins:
        return _err("至少保留一个超级管理员", 400)
    users.pop(name, None)
    save_users(users)
    return {"ok": True, "deleted": name}


@router.post("/api/users/{name}/credits")
async def _unused_users_credits():
    return _err("not used", 404)


def _hash_pw(pw: str, salt: str) -> str:
    import hashlib
    return hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"), salt.encode("utf-8"), 600000, dklen=32).hex()


def users_public_name(name: str) -> dict:
    u = get_users().get(name) or {}
    role = u.get("role", "user")
    return {"user": name, "name": name, "role": role, "disabled": bool(u.get("disabled")),
            "allowWebLogin": u.get("allowWebLogin", role != "superadmin"),
            "credits": float(u.get("credits") or 0), "totalCredits": float(u.get("totalCredits") or 0),
            "usedCredits": float(u.get("usedCredits") or 0), "createdAt": u.get("createdAt"),
            "lastLoginAt": u.get("lastLoginAt")}

