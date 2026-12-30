"""MiniMax refreshToken 加密存储的插件侧封装（同进程调用，绝不暴露给 HTTP）。

开关：settings.token_store_enabled（环境变量 TOKEN_STORE=1，兼容旧名 WB_TOKEN_STORE）。
关闭时一律回退到凭据池明文，保证旧部署与单测行为不变。
"""
from __future__ import annotations

from ._core import core

PLATFORM = "MiniMax"


def _settings():
    try:
        return core("config").settings
    except Exception:
        return None


def enabled() -> bool:
    st = _settings()
    return bool(getattr(st, "token_store_enabled", False))


def _store():
    try:
        return core("token_store")
    except Exception:
        return None


def load(uid: str) -> dict | None:
    if not uid or not enabled():
        return None
    s = _store()
    try:
        return s.load_tokens(PLATFORM, uid) if s else None
    except Exception:
        return None


def put_refresh(uid: str, refresh: str, *, expires_at_ms: int = 0) -> bool:
    if not uid or not refresh or not enabled():
        return False
    s = _store()
    try:
        return bool(s.put_refresh(PLATFORM, uid, refresh, expires_at_ms=expires_at_ms)) if s else False
    except Exception:
        return False


def mark_revoked(uid: str, revoked_at: str = "") -> bool:
    if not uid or not enabled():
        return False
    s = _store()
    try:
        return bool(s.mark_revoked(PLATFORM, uid, revoked_at)) if s else False
    except Exception:
        return False


def hydrate(uid: str, cred: dict) -> dict:
    """把库里的 refreshToken 解密补进内存凭据（仅进程内）；库里有值优先。"""
    if not isinstance(cred, dict) or not uid or not enabled():
        return cred
    tok = load(uid)
    if not tok:
        return cred
    if tok.get("refreshToken"):
        cred["refreshToken"] = tok["refreshToken"]
    if tok.get("refreshRevoked"):
        cred["refreshRevoked"] = True
    return cred
