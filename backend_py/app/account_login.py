"""账号授权登录通用会话框架：核心只维护内存会话（10 分钟过期）与通用 HTTP/令牌解析辅助；
具体平台（WorkBuddy 授权链接轮询、Trae PKCE 授权码等）由供应商插件注册
login_start / login_poll / login_submit_code / login_callback / persist_account 钩子提供。

会话只存在于本进程内存，10 分钟过期；不在日志或接口中输出明文 token。
"""
from __future__ import annotations

import base64
import hashlib
import json
import secrets
import time
import uuid
from typing import Any

import httpx

from . import provider_hub

LOGIN_TTL_MS = 10 * 60 * 1000

# loginId → 会话状态（仅内存）
_SESSIONS: dict[str, dict[str, Any]] = {}


def _now_ms() -> int:
    return int(time.time() * 1000)


def _new_login_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(12)}"


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _first_str(source: Any, keys: list[str]) -> str:
    if not isinstance(source, dict):
        return ""
    for key in keys:
        value = source.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
        if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0:
            return str(int(value) if float(value).is_integer() else value)
    return ""


def _expiry_ms(source: Any, absolute_keys: list[str], ttl_keys: list[str]) -> int:
    if not isinstance(source, dict):
        return 0
    for key in absolute_keys:
        v = source.get(key)
        if isinstance(v, bool):
            continue
        if isinstance(v, (int, float)) and v > 0:
            return int(v * 1000) if v < 1e12 else int(v)
        if isinstance(v, str) and v.strip():
            try:
                n = float(v)
            except ValueError:
                continue
            if n > 0:
                return int(n * 1000) if n < 1e12 else int(n)
    for key in ttl_keys:
        v = source.get(key)
        if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0:
            return _now_ms() + int(v * 1000)
    return 0


def _jwt_claims(token: str) -> dict[str, Any]:
    """解析 JWT（不验签，仅读取展示用身份声明）。"""
    try:
        parts = str(token or "").split(".")
        if len(parts) < 2:
            return {}
        pad = "=" * (-len(parts[1]) % 4)
        body = json.loads(base64.urlsafe_b64decode(parts[1] + pad).decode("utf-8"))
        return body if isinstance(body, dict) else {}
    except Exception:
        return {}


async def _request_json(method: str, url: str, **kwargs: Any) -> tuple[int, Any]:
    """统一 HTTP 调用出口（单元测试可 monkeypatch）。"""
    timeout = kwargs.pop("timeout", 30.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        resp = await client.request(method, url, **kwargs)
        status = resp.status_code
        try:
            doc = resp.json()
        except Exception:
            doc = None
        return status, doc


# ================= 通用会话接口 =================


def submit_login_code(login_id: str, code: str) -> dict[str, Any]:
    """提交授权码：分发给会话所属平台插件的 login_submit_code 钩子（如 Trae 授权码模式）。"""
    session = _SESSIONS.get(login_id)
    if not session:
        return {"ok": False, "error": "登录会话不存在或已过期，请重新生成授权链接。"}
    hook = provider_hub.get(session.get("platform")) or {}
    fn = hook.get("login_submit_code")
    if callable(fn):
        return fn(session, code)
    return {"ok": False, "error": "该平台无需填写授权码，请直接点击「我已完成授权」。"}


# ================= 通用会话接口 =================


def _cleanup_expired() -> None:
    now = _now_ms()
    for session in _SESSIONS.values():
        if session["expiresAtMs"] <= now and not session.get("done"):
            session["done"] = True
            session["error"] = "授权会话已过期，请重新发起。"


async def poll_login(login_id: str) -> dict[str, Any]:
    """轮询一次登录会话状态。返回 {state: pending|done|error, account?, error?, pendingMessage?}。"""
    session = _SESSIONS.get(login_id)
    if not session:
        return {"state": "error", "error": "登录会话不存在或已过期，请重新发起。"}
    if session.get("done"):
        if session.get("error"):
            return {"state": "error", "error": session["error"]}
        return {"state": "done", "account": session.get("account")}
    if session["expiresAtMs"] <= _now_ms():
        session["done"] = True
        session["error"] = "授权会话已过期，请重新发起。"
        return {"state": "error", "error": session["error"]}
    try:
        hook = provider_hub.get(session["platform"]) or {}
        fn = hook.get("login_poll")
        if not callable(fn):
            raise RuntimeError(f"平台 {session['platform']} 未注册授权登录适配器")
        result = await fn(session)
    except Exception as exc:
        return {"state": "pending", "pendingMessage": f"检查授权状态时出错，稍后重试：{str(exc)[:80]}"}
    if not result.get("done"):
        return {"state": "pending", "pendingMessage": result.get("pendingMessage") or "等待浏览器完成授权…"}
    if result.get("error"):
        session["done"] = True
        session["error"] = result["error"]
        return {"state": "error", "error": result["error"]}
    session["done"] = True
    session["account"] = result["account"]
    return {"state": "done", "account": result["account"]}


def cancel_login(login_id: str) -> dict[str, Any]:
    session = _SESSIONS.get(login_id)
    if not session:
        return {"ok": False, "error": "登录会话不存在"}
    session["done"] = True
    _SESSIONS.pop(login_id, None)
    return {"ok": True}


def get_login(login_id: str) -> dict[str, Any] | None:
    session = _SESSIONS.get(login_id)
    if not session:
        return None
    return {"loginId": login_id, "platform": session["platform"], "authUrl": session["authUrl"],
            "expiresAtMs": session["expiresAtMs"], "done": bool(session.get("done")),
            "error": session.get("error") or "",
            "authMode": session.get("authMode") or "poll",
            "codeSubmitted": bool(session.get("authCode"))}


def reset_sessions() -> None:
    """测试用：清空会话表。"""
    _SESSIONS.clear()
