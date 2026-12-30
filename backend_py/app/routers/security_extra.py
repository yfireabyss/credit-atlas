"""安全扩展路由：TOTP 双因素、OAuth PKCE 辅助、Passkey 挑战。"""
from __future__ import annotations

import time

from fastapi import APIRouter, Request

from ..api_deps import _require_admin, _body, _err
from .. import security as _security
from ..db import db
from ..config import settings

router = APIRouter()


# ---------- TOTP 双因素认证 ----------
_TOTP_PENDING: dict[str, str] = {}


@router.post("/api/security/totp/setup")
@router.post("/v1/api/security/totp/setup")
async def api_security_totp_setup(request: Request):
    ident, err = _require_admin(request)
    if err: return err
    user = str(ident.get("username") or "")
    secret = _security.generate_totp_secret()
    _TOTP_PENDING[user] = secret
    return {"ok": True, "secret": secret, "uri": _security.totp_uri(user, secret),
            "code": _security.totp_generate(secret)}


@router.post("/api/security/totp/enable")
@router.post("/v1/api/security/totp/enable")
async def api_security_totp_enable(request: Request):
    ident, err = _require_admin(request)
    if err: return err
    user = str(ident.get("username") or "")
    body = await _body(request)
    code = str(body.get("code") or "").strip()
    secret = _TOTP_PENDING.get(user) or (_security.AuthService().get_mfa(user) or {}).get("totp_secret")
    if not secret: return _err("请先生成 TOTP 密钥", 400)
    if not _security.totp_verify(secret, code): return _err("验证码不正确", 400)
    try:
        db.execute("INSERT INTO auth_mfa (username, totp_secret, totp_enabled) VALUES (%s, %s, 1) "
                   "ON DUPLICATE KEY UPDATE totp_secret=VALUES(totp_secret), totp_enabled=1", (user, secret))
    except Exception as exc:
        return _err(f"保存 TOTP 失败：{str(exc)[:100]}", 500)
    _TOTP_PENDING.pop(user, None)
    return {"ok": True, "totpEnabled": True}


@router.post("/api/security/totp/disable")
async def api_security_totp_disable(request: Request):
    ident, err = _require_admin(request)
    if err: return err
    user = str(ident.get("username") or "")
    try:
        db.execute("UPDATE auth_mfa SET totp_enabled=0 WHERE username=%s", (user,))
    except Exception:
        pass
    return {"ok": True, "totpEnabled": False}


# ---------- OAuth PKCE 辅助 / Passkey 挑战 ----------
_OAUTH_STATES: dict[str, dict] = {}
_PASSKEY_CHALLENGES: dict[str, str] = {}


@router.post("/api/security/oauth/start")
@router.post("/v1/api/security/oauth/start")
async def api_security_oauth_start(request: Request):
    ident, err = _require_admin(request)
    if err: return err
    import base64, hashlib, secrets as _secrets
    state = _secrets.token_urlsafe(24)
    verifier = _secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    _OAUTH_STATES[state] = {"codeVerifier": verifier, "at": int(time.time())}
    body = await _body(request)
    provider = str(body.get("provider") or "credit-atlas")
    return {"ok": True, "state": state, "codeVerifier": verifier, "codeChallenge": challenge,
            "codeChallengeMethod": "S256", "provider": provider,
            "authorizeUrl": f"{settings.public_base_url}/api/auth/oauth/callback?state={state}"}


@router.post("/api/security/passkey/challenge")
@router.post("/v1/api/security/passkey/challenge")
async def api_security_passkey_challenge(request: Request):
    ident, err = _require_admin(request)
    if err: return err
    import secrets as _secrets, base64
    user = str(ident.get("username") or "")
    challenge = base64.urlsafe_b64encode(_secrets.token_bytes(32)).decode().rstrip("=")
    _PASSKEY_CHALLENGES[user] = challenge
    return {"ok": True, "challenge": challenge, "rp": {"name": "Credit Atlas"},
            "user": {"id": user, "name": user}, "timeout": 60000}
