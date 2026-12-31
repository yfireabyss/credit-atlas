"""WorkBuddy 令牌加密存储的插件侧封装（同进程调用，绝不暴露给 HTTP）。

开关：settings.token_store_enabled（环境变量 TOKEN_STORE=1，兼容旧名 WB_TOKEN_STORE）。
关闭时一切回退到 vault 明文文件，保证旧部署与单测行为不变。
"""
from __future__ import annotations

from ._core import core

PLATFORM = "WorkBuddy"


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


def put(uid: str, access: str, refresh: str, *, expires_at_ms: int = 0,
        refresh_expires_at_ms: int = 0, refreshed_at_ms: int = 0,
        domain: str = "", nickname: str = "") -> bool:
    if not uid or not enabled():
        return False
    s = _store()
    try:
        return bool(s.put_tokens(PLATFORM, uid, access, refresh, expires_at_ms=expires_at_ms,
                                 refresh_expires_at_ms=refresh_expires_at_ms,
                                 refreshed_at_ms=refreshed_at_ms,
                                 domain=domain, nickname=nickname)) if s else False
    except Exception:
        return False


def update_expiry(uid: str, *, expires_at_ms: int = 0, refresh_expires_at_ms: int = 0,
                  refreshed_at_ms: int = 0) -> bool:
    if not uid or not enabled():
        return False
    s = _store()
    try:
        return bool(s.update_expiry(PLATFORM, uid, expires_at_ms=expires_at_ms,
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


def hydrate(uid: str, auth: dict) -> dict:
    """把库里的密文令牌解出来补进 auth（仅在进程内使用）。

    库里有记录时优先用库里的；库里没有则保持文件里的原值。
    """
    if not isinstance(auth, dict) or not uid or not enabled():
        return auth
    rt = get_refresh(uid)
    if rt:
        auth["refreshToken"] = rt
    tok = load(uid)
    if tok:
        # 只有 refreshToken 走加密库；accessToken 留在 vault 文件里供中转直读
        if tok.get("refreshRevoked"):
            auth["refreshRevoked"] = True
            if tok.get("refreshRevokedAt"):
                auth["refreshRevokedAt"] = tok["refreshRevokedAt"]
        else:
            # 库里已恢复正常（重新授权/续期成功）时，清掉文件里的陈旧吊销标记
            auth.pop("refreshRevoked", None)
            auth.pop("refreshRevokedAt", None)
    return auth
