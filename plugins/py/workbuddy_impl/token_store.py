"""WorkBuddy 令牌加密存储的插件侧封装（同进程调用，绝不暴露给 HTTP）。

开关：settings.wb_token_store_enabled（环境变量 WB_TOKEN_STORE=1）。关闭时一切
回退到 vault 明文文件，保证旧部署与单测行为不变。
"""
from __future__ import annotations

from ._core import core


def _settings():
    try:
        return core("config").settings
    except Exception:
        return None


def enabled() -> bool:
    st = _settings()
    return bool(getattr(st, "wb_token_store_enabled", False))


def _store():
    try:
        return core("wb_token_store")
    except Exception:
        return None


def load(uid: str) -> dict | None:
    if not uid or not enabled():
        return None
    s = _store()
    try:
        return s.load_tokens(uid) if s else None
    except Exception:
        return None


def put(uid: str, access: str, refresh: str, *, expires_at_ms: int = 0,
        refresh_expires_at_ms: int = 0, refreshed_at_ms: int = 0,
        domain: str = "", nickname: str = "") -> bool:
    if not uid or not enabled():
        return False
    s = _store()
    try:
        return bool(s.put_tokens(uid, access, refresh, expires_at_ms=expires_at_ms,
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
        return bool(s.update_expiry(uid, expires_at_ms=expires_at_ms,
                                    refresh_expires_at_ms=refresh_expires_at_ms,
                                    refreshed_at_ms=refreshed_at_ms)) if s else False
    except Exception:
        return False


def mark_revoked(uid: str, revoked_at: str = "") -> bool:
    if not uid or not enabled():
        return False
    s = _store()
    try:
        return bool(s.mark_revoked(uid, revoked_at)) if s else False
    except Exception:
        return False


def hydrate(uid: str, auth: dict) -> dict:
    """把库里的密文令牌解出来补进 auth（仅在进程内使用）。

    库里有记录时优先用库里的；库里没有则保持文件里的原值。
    """
    if not isinstance(auth, dict) or not uid or not enabled():
        return auth
    tok = load(uid)
    if not tok:
        return auth
    if tok.get("accessToken"):
        auth["accessToken"] = tok["accessToken"]
    if tok.get("refreshToken"):
        auth["refreshToken"] = tok["refreshToken"]
    exp_ms = int(tok.get("expiresAtMs") or 0)
    if exp_ms:
        auth["expiresAt"] = exp_ms // 1000 if exp_ms > 10 ** 12 else exp_ms
    if tok.get("refreshRevoked"):
        auth["refreshRevoked"] = True
    if tok.get("refreshRevokedAt"):
        auth["refreshRevokedAt"] = tok["refreshRevokedAt"]
    return auth
