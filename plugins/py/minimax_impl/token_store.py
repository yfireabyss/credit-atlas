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


def put_refresh(uid: str, refresh: str, *, expires_at_ms: int = 0,
                refresh_expires_at_ms: int = 0, refreshed_at_ms: int = 0) -> bool:
    """写 refreshToken 密文。expires_at_ms = accessToken 到期；refresh_expires_at_ms = refreshToken 自身到期。"""
    if not uid or not refresh or not enabled():
        return False
    s = _store()
    try:
        return bool(s.put_refresh(PLATFORM, uid, refresh, expires_at_ms=expires_at_ms,
                                  refresh_expires_at_ms=refresh_expires_at_ms,
                                  refreshed_at_ms=refreshed_at_ms)) if s else False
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


def get_refresh(uid: str) -> str:
    """从加密库取 refreshToken 明文（**仅进程内**，禁止落盘）。"""
    if not uid or not enabled():
        return ""
    try:
        from app import _token_crypto as _crypto
        return _crypto.get_refresh(PLATFORM, uid)
    except Exception:
        return ""


def hydrate(uid: str, cred: dict) -> dict:
    """把库里的 refreshToken 解密补进内存凭据（仅进程内）；库里有值优先。"""
    if not isinstance(cred, dict) or not uid or not enabled():
        return cred
    rt = get_refresh(uid)
    if rt:
        cred["refreshToken"] = rt
    tok = load(uid)
    if tok:
        if tok.get("refreshRevoked"):
            cred["refreshRevoked"] = True
        else:
            cred.pop("refreshRevoked", None)
    return cred
