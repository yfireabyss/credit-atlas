"""账号授权登录（Python 版）：WorkBuddy 授权链接轮询 / Trae PKCE 授权码模式。

- WorkBuddy：POST {billing}/v2/plugin/auth/state 取 state 与 authUrl，浏览器登录后
  轮询 GET {billing}/v2/plugin/auth/token?state=... 换取 accessToken/refreshToken，
  再读 /v2/plugin/account 取账号资料。
- Trae：生成 PKCE（code_verifier / S256 code_challenge），构造 traecli 授权链接
  （auth_from=traecli、auth_type=code、auth_callback_url=http://127.0.0.1:1/authorize）。
  用户在浏览器登录后页面会展示 10 分钟有效的授权码；提交授权码后，后台用 code_verifier
  向 /cloudide/api/v3/trae/oauth/ExchangeToken 换取 Token/RefreshToken，
  再调 /cloudide/api/v3/trae/GetUserInfo 取账号身份。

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

WB_CN_BASE = "https://www.codebuddy.cn"
WB_GLOBAL_BASE = "https://www.workbuddy.ai"
WB_API_PREFIX = "/v2/plugin"
TRAE_CLIENT_ID = "ono9krqynydwx5"
TRAE_HOST = "https://api.trae.cn"
TRAE_APP_VERSION = "1.107.1"
TRAE_PLUGIN_VERSION = "2.3.110868"
TRAE_CALLBACK_URL = "http://127.0.0.1:1/authorize"
TRAE_EXCHANGE_PATH = "/cloudide/api/v3/trae/oauth/ExchangeToken"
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


# ================= WorkBuddy =================


async def start_workbuddy_login(region: str = "cn") -> dict[str, Any]:
    """开始 WorkBuddy 授权：申请 state 并返回授权链接。"""
    base = WB_GLOBAL_BASE if region == "global" else WB_CN_BASE
    try:
        status, doc = await _request_json(
            "POST", f"{base}{WB_API_PREFIX}/auth/state?platform=workbuddy",
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            json={},
        )
    except Exception as exc:
        return {"ok": False, "error": f"无法连接 WorkBuddy 授权服务：{str(exc)[:120]}"}
    if not isinstance(doc, dict):
        return {"ok": False, "error": f"WorkBuddy 授权服务返回非 JSON（HTTP {status}）"}
    data = doc.get("data") if isinstance(doc.get("data"), dict) else {}
    state = _first_str(data, ["state", "State"])
    if not state:
        return {"ok": False, "error": f"WorkBuddy 授权服务未返回 state（HTTP {status} {_first_str(doc, ['msg', 'message'])}）"}
    auth_url = _first_str(data, ["authUrl", "auth_url", "url", "Url"]) or (
        f"{base}/login?platform=workbuddy&state={state}")
    login_id = _new_login_id("wb")
    _SESSIONS[login_id] = {
        "platform": "WorkBuddy", "loginId": login_id, "base": base, "state": state,
        "region": region, "authUrl": auth_url, "createdAtMs": _now_ms(),
        "expiresAtMs": _now_ms() + LOGIN_TTL_MS, "done": False, "error": "", "account": None,
    }
    return {
        "ok": True, "loginId": login_id, "platform": "WorkBuddy", "authUrl": auth_url,
        "expiresInSec": LOGIN_TTL_MS // 1000,
        "instruction": "请在浏览器打开授权链接并登录 WorkBuddy 账号，完成后点击「我已完成授权」。",
    }


async def _poll_workbuddy(session: dict[str, Any]) -> dict[str, Any]:
    try:
        status, doc = await _request_json(
            "GET", f"{session['base']}{WB_API_PREFIX}/auth/token?state={session['state']}",
            headers={"Accept": "application/json"},
        )
    except Exception:
        return {"done": False}
    if not isinstance(doc, dict):
        return {"done": False}
    code = doc.get("code") if isinstance(doc.get("code"), int) else -1
    if code not in (0, 200):
        return {"done": False, "pendingMessage": "等待浏览器完成授权…"}
    data = doc.get("data") if isinstance(doc.get("data"), dict) else {}
    access_token = _first_str(data, ["accessToken", "access_token", "AccessToken"])
    if not access_token:
        return {"done": False}
    refresh_token = _first_str(data, ["refreshToken", "refresh_token", "RefreshToken"])
    domain = _first_str(data, ["domain", "Domain"]) or session["base"].split("//", 1)[-1]
    expires_at_ms = _expiry_ms(data, ["expiresAt", "expires_at"], ["expiresIn", "expires_in"])
    jwt = _jwt_claims(access_token)
    profile: dict[str, Any] = {}
    for path in (f"{WB_API_PREFIX}/account", f"{WB_API_PREFIX}/login/account"):
        try:
            _st, j = await _request_json(
                "GET", f"{session['base']}{path}",
                headers={"Authorization": f"Bearer {access_token}", "Accept": "application/json", "X-Domain": domain},
                timeout=20.0,
            )
            p = j.get("data") if isinstance(j, dict) and isinstance(j.get("data"), dict) else {}
            if _first_str(p, ["uid", "Uid", "userId", "UserID"]):
                profile = p
                break
        except Exception:
            continue
    uid = (_first_str(profile, ["uid", "Uid", "userId", "UserID"])
           or _first_str(jwt, ["sub", "Sub"]) or _first_str(jwt, ["uid", "Uid"]))
    if not uid:
        return {"done": True, "error": "登录成功但无法识别账号身份（资料接口与令牌均未返回 uid），请重试或改用桌面端登录。"}
    nickname = (_first_str(profile, ["nickname", "NickName"])
                or _first_str(jwt, ["nickname", "NickName", "preferred_username", "preferredUsername"]) or uid)
    return {"done": True, "account": {
        "accessToken": access_token, "refreshToken": refresh_token, "expiresAtMs": expires_at_ms,
        "domain": domain, "uid": uid, "nickname": nickname,
    }}


# ================= Trae =================


async def start_trae_login() -> dict[str, Any]:
    """生成 PKCE 与 Trae 授权链接（traecli 授权码模式）。"""
    code_verifier = _b64url(secrets.token_bytes(48))
    code_challenge = _b64url(hashlib.sha256(code_verifier.encode("ascii")).digest())
    login_id = _new_login_id("trae")
    trace_id = str(uuid.uuid4())
    machine_id = hashlib.sha256(f"credit-atlas-login:{login_id}".encode()).hexdigest()[:32]
    params = {
        "login_version": "1", "auth_from": "traecli", "login_channel": "native_ide",
        "plugin_version": TRAE_PLUGIN_VERSION, "auth_type": "code", "client_id": TRAE_CLIENT_ID,
        "redirect": "0", "login_trace_id": trace_id, "auth_callback_url": TRAE_CALLBACK_URL,
        "machine_id": machine_id, "device_id": "0", "x_device_id": "0", "x_machine_id": machine_id,
        "x_device_type": "linux", "x_app_version": TRAE_APP_VERSION, "x_app_type": "stable",
        "code_challenge": code_challenge, "code_challenge_method": "S256",
        "doubao_passport": "1", "loginScope": "toc",
    }
    auth_url = "https://www.trae.cn/authorization?" + "&".join(
        f"{k}={httpx.QueryParams({k: v})[k]}" for k, v in params.items())
    _SESSIONS[login_id] = {
        "platform": "Trae", "loginId": login_id, "codeVerifier": code_verifier,
        "codeChallenge": code_challenge, "traceId": trace_id, "machineId": machine_id,
        "deviceId": "0", "authUrl": auth_url, "authCode": "", "state": login_id,
        "createdAtMs": _now_ms(), "expiresAtMs": _now_ms() + LOGIN_TTL_MS,
        "done": False, "error": "", "account": None,
    }
    return {
        "ok": True, "loginId": login_id, "platform": "Trae", "authUrl": auth_url,
        "expiresInSec": LOGIN_TTL_MS // 1000, "authMode": "code",
        "instruction": "打开授权链接并登录 Trae 账号，页面会显示 10 分钟有效的授权码；复制授权码粘贴到下方输入框，再点击「我已完成授权」。",
    }


def submit_login_code(login_id: str, code: str) -> dict[str, Any]:
    """提交用户在 Trae 授权页复制到的授权码。"""
    session = _SESSIONS.get(login_id)
    if not session:
        return {"ok": False, "error": "登录会话不存在或已过期，请重新生成授权链接。"}
    if session["platform"] != "Trae":
        return {"ok": False, "error": "该平台无需填写授权码，请直接点击「我已完成授权」。"}
    if session.get("done"):
        return {"ok": False, "error": session.get("error") or "该会话已结束，请重新生成授权链接。"}
    value = str(code or "").strip()
    if not value:
        return {"ok": False, "error": "请粘贴授权码后再提交。"}
    if len(value) < 8 or len(value) > 4096:
        return {"ok": False, "error": "授权码格式不正确，请确认复制的是 Trae 授权页显示的完整授权码。"}
    session["authCode"] = value
    return {"ok": True}


async def _poll_trae(session: dict[str, Any]) -> dict[str, Any]:
    if not session.get("authCode"):
        return {"done": False, "pendingMessage": "请先在浏览器完成授权，并把页面显示的授权码粘贴到输入框，再点「我已完成授权」。"}
    body = {
        "ClientID": TRAE_CLIENT_ID, "ClientSecret": "-", "AuthCode": session["authCode"],
        "CodeVerifier": session["codeVerifier"],
        "DeviceInfo": {"DeviceID": session.get("deviceId") or "0", "MachineID": session["machineId"],
                       "PlatformCode": "TRAE_CLI", "DeviceType": "PC", "ClientVersion": TRAE_APP_VERSION},
        "IDEVersion": TRAE_APP_VERSION,
    }
    try:
        status, doc = await _request_json("POST", f"{TRAE_HOST}{TRAE_EXCHANGE_PATH}",
                                          headers={"Content-Type": "application/json", "Accept": "application/json"},
                                          json=body)
    except Exception as exc:
        return {"done": True, "error": f"Trae 换取令牌请求失败：{str(exc)[:120]}"}
    if not isinstance(doc, dict):
        return {"done": True, "error": f"Trae 换取令牌返回非 JSON（HTTP {status}）"}
    result = doc.get("Result") or doc.get("data") or {}
    token = _first_str(result, ["Token", "token", "AccessToken", "access_token"])
    if not token:
        err = (doc.get("ResponseMetadata") or {}).get("Error") or {}
        raw = err.get("Message") or doc.get("message") or "未返回 Token"
        code = f"（错误码 {err.get('Code')}）" if err.get("Code") else ""
        hint = ""
        if str(err.get("Code")) == "10101" or "无效参数" in str(raw):
            hint = "：授权码可能已过期、已使用过，或与本次授权链接不是同一个会话；请重新生成授权链接并在 10 分钟内完成。"
        elif str(err.get("Code")) == "20405":
            hint = "：平台要求设备证明（DeviceProof），请确认使用官方客户端或稍后重试。"
        return {"done": True, "error": f"Trae 换取令牌失败{code}{raw}{hint}"}
    refresh_token = _first_str(result, ["RefreshToken", "refreshToken"])
    expires_at_ms = _expiry_ms(result, ["TokenExpireAt", "ExpireAt", "expiresAt"], ["ExpiresIn", "expiresIn"]) or (_now_ms() + 86400000)
    info: dict[str, Any] = {}
    try:
        _st, j = await _request_json(
            "POST", f"{TRAE_HOST}/cloudide/api/v3/trae/GetUserInfo",
            headers={"Content-Type": "application/json", "Accept": "application/json",
                     "Authorization": f"Cloud-IDE-JWT {token}", "x-cloudide-token": token},
            json={"ReqSource": "IDE", "IDEVersion": TRAE_APP_VERSION, "GetUIDFusionInfo": True},
            timeout=20.0,
        )
        if isinstance(j, dict):
            info = j.get("Result") or j.get("data") or {}
    except Exception:
        info = {}
    jwt = _jwt_claims(token)
    account_id = (_first_str(info, ["UserID", "UserId", "user_id", "Uid", "uid"])
                  or _first_str(jwt.get("data") if isinstance(jwt.get("data"), dict) else {}, ["id"])
                  or _first_str(jwt, ["sub"]) or f"trae_{int(time.time()):x}")
    account_name = (_first_str(info, ["ScreenName", "Nickname", "nickname", "UserName"])
                    or _first_str(jwt, ["nickname"]) or f"Trae-{account_id[-4:]}")
    return {"done": True, "account": {
        "accessToken": token, "refreshToken": refresh_token, "expiresAtMs": expires_at_ms,
        "userId": account_id, "accountName": account_name, "host": TRAE_HOST,
    }}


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
        result = await (_poll_workbuddy(session) if session["platform"] == "WorkBuddy" else _poll_trae(session))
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
            "authMode": "code" if session["platform"] == "Trae" else "poll",
            "codeSubmitted": bool(session.get("authCode"))}


def accept_trae_callback(code: str, state: str = "", login_id: str = "") -> dict[str, Any]:
    """处理 Trae 授权回调（浏览器带 code/state 跳回）。"""
    value = str(code or "").strip()
    if not value:
        return {"ok": False, "error": "缺少授权码 code"}
    target = str(login_id or state or "").strip()
    if target not in _SESSIONS:
        for sid, s in _SESSIONS.items():
            if s["platform"] == "Trae" and (s.get("traceId") == target or s.get("state") == target):
                target = sid
                break
    session = _SESSIONS.get(target)
    if not session:
        return {"ok": False, "error": "找不到与该回调匹配的登录会话（可能已过期），请重新生成授权链接。"}
    if session["platform"] != "Trae":
        return {"ok": False, "error": "该回调只用于 Trae 登录。"}
    submitted = submit_login_code(target, value)
    if not submitted.get("ok"):
        return submitted
    return {"ok": True, "loginId": target, "state": target}


def reset_sessions() -> None:
    """测试用：清空会话表。"""
    _SESSIONS.clear()
