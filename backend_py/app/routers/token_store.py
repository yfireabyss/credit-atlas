"""平台令牌写入的专用内部接口（只写不读，永不返回令牌）。

两个接口：
- POST /api/internal/tokens/token   写入/更新 accessToken + refreshToken
- POST /api/internal/tokens/expiry  只更新到期时间

请求体必须带 platform（Trae / MiniMax / WorkBuddy）与 accountId。
鉴权：请求头 `X-Internal-Token` 必须等于环境变量 `TOKEN_INTERNAL_TOKEN`
（兼容旧名 `WB_INTERNAL_TOKEN`；未配置时接口关闭），或携带管理员登录态。
任何响应都不包含令牌明文。
"""
from __future__ import annotations

import hmac
import os

from fastapi import APIRouter, Request

from ..api_deps import _body, _err, _json, _require_admin
from .. import token_store as store

router = APIRouter()


def _internal_token_ok(request: Request) -> bool:
    expected = str(os.getenv("TOKEN_INTERNAL_TOKEN") or os.getenv("WB_INTERNAL_TOKEN") or "").strip()
    if not expected:
        return False
    got = str(request.headers.get("x-internal-token") or "").strip()
    return bool(got) and hmac.compare_digest(got, expected)


def _authorized(request: Request) -> bool:
    if _internal_token_ok(request):
        return True
    ident, err = _require_admin(request)
    return bool(ident) and err is None


@router.post("/api/internal/tokens/token")
async def api_token_write(request: Request):
    if not _authorized(request):
        return _err("未授权：需要内部令牌或管理员登录", 403)
    body = await _body(request)
    platform = str(body.get("platform") or "").strip()
    uid = str(body.get("accountId") or "").strip()
    if not platform or not uid:
        return _err("platform / accountId 必填", 400)
    access = str(body.get("accessToken") or "")
    refresh = str(body.get("refreshToken") or "")
    if not access and not refresh:
        return _err("accessToken / refreshToken 至少提供一个", 400)
    ok = store.put_tokens(
        platform,
        uid,
        access,
        refresh,
        expires_at_ms=int(body.get("expiresAtMs") or 0),
        refresh_expires_at_ms=int(body.get("refreshExpiresAtMs") or 0),
        refreshed_at_ms=int(body.get("refreshedAtMs") or 0),
        domain=str(body.get("domain") or ""),
        nickname=str(body.get("nickname") or ""),
    )
    if not ok:
        return _err("令牌存储不可用（数据库或密钥未就绪）", 503)
    return _json({"ok": True, "platform": platform, "accountId": uid})


@router.post("/api/internal/tokens/expiry")
async def api_token_expiry(request: Request):
    if not _authorized(request):
        return _err("未授权：需要内部令牌或管理员登录", 403)
    body = await _body(request)
    platform = str(body.get("platform") or "").strip()
    uid = str(body.get("accountId") or "").strip()
    if not platform or not uid:
        return _err("platform / accountId 必填", 400)
    ok = store.update_expiry(
        platform,
        uid,
        expires_at_ms=int(body.get("expiresAtMs") or 0),
        refresh_expires_at_ms=int(body.get("refreshExpiresAtMs") or 0),
        refreshed_at_ms=int(body.get("refreshedAtMs") or 0),
    )
    if not ok:
        return _err("令牌存储不可用（数据库或密钥未就绪）", 503)
    return _json({"ok": True, "platform": platform, "accountId": uid})
