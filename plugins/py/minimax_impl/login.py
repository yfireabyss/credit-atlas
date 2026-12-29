"""MiniMax 设备码授权（OAuth 2.0 Device Authorization + PKCE S256）与账号落库。

官方端点（MiniMax Code 账号体系）：

- ``POST https://account.minimax.cn/oauth2/device/code``
  form: client_id=mcode-public, scope=agent.default, audience=agent-backend,
  code_challenge=S256(code_verifier), code_challenge_method=S256
- ``POST https://account.minimax.cn/oauth2/token``
  form: grant_type=urn:ietf:params:oauth:grant-type:device_code,
  device_code, client_id, code_verifier

⚠️ 轮询语义有两态都要认：HTTP 200 + ``status:"pending"`` 与
HTTP 4xx + ``error:"authorization_pending"``；只认其中一种会把「还没点授权」
误判成「拿到 token 了」。
⚠️ access_token 不是 JWT（``mmoat_`` 前缀、60 字符、0 个点），
过期时间只能用响应里的 ``expires_in`` 自算。

授权成功后必须把凭据写回 ``.minimax-code-pool.json`` 并同步 platform.json，
否则控制台里的账号仍然是旧的过期凭据 —— 这正是「浏览器已授权、控制台仍显示
账号异常」的根因。
"""
from __future__ import annotations

import base64
import hashlib
import os
import secrets
import time

import httpx

from . import pool
from ._core import core

CLIENT_ID = "mcode-public"
SCOPE = "agent.default"
AUDIENCE = "agent-backend"
DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"

ACCOUNT_HOST_CN = "https://account.minimax.cn"
ACCOUNT_HOST_GLOBAL = "https://account.minimax.io"

_SESSIONS: dict[str, dict] = {}


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def account_host(site: str = "cn") -> str:
    return ACCOUNT_HOST_GLOBAL if str(site or "cn").lower() == "global" else ACCOUNT_HOST_CN


async def start_login(site: str = "cn") -> dict:
    """申请设备码，返回授权页链接与用户码。"""
    verifier = _b64url(secrets.token_bytes(48))
    challenge = _b64url(hashlib.sha256(verifier.encode("ascii")).digest())
    form = {
        "client_id": CLIENT_ID,
        "scope": SCOPE,
        "audience": AUDIENCE,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(f"{account_host(site)}/oauth2/device/code", data=form)
    except Exception as exc:
        return {"ok": False, "error": f"设备码申请失败：{str(exc)[:120]}"}
    if resp.status_code != 200:
        return {"ok": False, "error": f"设备码申请失败 HTTP {resp.status_code}：{resp.text[:160]}"}
    try:
        data = resp.json()
    except Exception:
        data = {}
    device_code = str(data.get("device_code") or "")
    user_code = str(data.get("user_code") or "")
    verification = str(data.get("verification_uri") or data.get("verification_url") or "")
    if not device_code or not user_code or not verification:
        return {"ok": False, "error": "设备码响应缺少必要字段"}
    interval = int(data.get("interval") or 5)
    login_id = "mm_" + secrets.token_hex(12)
    _SESSIONS[login_id] = {
        "deviceCode": device_code,
        "codeVerifier": verifier,
        "intervalSec": interval,
        "nextPollMs": int(time.time() * 1000) + interval * 1000,
        "expiresAtMs": int(time.time() * 1000) + int(data.get("expires_in") or 600) * 1000,
        "userCode": user_code,
        "authUrl": str(data.get("verification_uri_complete") or verification),
    }
    return {
        "ok": True,
        "loginId": login_id,
        "platform": "MiniMax",
        "userCode": user_code,
        "authUrl": str(data.get("verification_uri_complete") or verification),
        "expiresInSec": int(data.get("expires_in") or 600),
        "instruction": f"请在浏览器打开 MiniMax 授权页并输入用户码 {user_code}，完成后回到这里点「我已完成授权」。",
    }


def get_session_info(login_id: str) -> dict | None:
    """授权会话摘要（控制台「刷新状态」用；会话不属于本插件时返回 None）。"""
    session = _SESSIONS.get(login_id)
    if not session:
        return None
    return {
        "loginId": login_id,
        "platform": "MiniMax",
        "userCode": session.get("userCode") or "",
        "authUrl": session.get("authUrl") or "",
        "expiresAtMs": session.get("expiresAtMs"),
    }


async def poll_login(login_id: str, site: str = "cn") -> dict:
    """轮询一次授权状态；成功时把凭据写回凭据池与 platform.json。"""
    session = _SESSIONS.get(login_id)
    if not session:
        return {"state": "error", "error": "授权会话不存在或已过期，请重新发起"}
    now = int(time.time() * 1000)
    if now > session["expiresAtMs"]:
        _SESSIONS.pop(login_id, None)
        return {"state": "error", "error": "授权会话已过期，请重新发起"}
    if now < session["nextPollMs"]:
        return {"state": "pending", "pendingMessage": "等待 MiniMax 授权…"}

    form = {
        "grant_type": DEVICE_GRANT,
        "device_code": session["deviceCode"],
        "client_id": CLIENT_ID,
        "code_verifier": session["codeVerifier"],
    }
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(f"{account_host(site)}/oauth2/token", data=form)
    except Exception as exc:
        return {"state": "pending", "pendingMessage": f"网络抖动，稍后重试：{str(exc)[:80]}"}
    try:
        data = resp.json()
    except Exception:
        data = {}

    status = str(data.get("status") or "")
    err = str(data.get("error") or "")
    if status == "pending" or err == "authorization_pending":
        return {"state": "pending", "pendingMessage": "等待 MiniMax 授权…"}
    if status == "slow_down" or err == "slow_down":
        session["intervalSec"] += 5
        session["nextPollMs"] = int(time.time() * 1000) + session["intervalSec"] * 1000
        return {"state": "pending", "pendingMessage": "MiniMax 要求放慢轮询，继续等待…"}
    if status in ("denied", "access_denied") or err == "access_denied":
        _SESSIONS.pop(login_id, None)
        return {"state": "error", "error": "用户拒绝了 MiniMax 授权"}
    if resp.status_code != 200 or not data.get("access_token"):
        _SESSIONS.pop(login_id, None)
        return {"state": "error",
                "error": str(data.get("error_description") or data.get("error")
                             or f"token 交换失败 HTTP {resp.status_code}")[:200]}

    _SESSIONS.pop(login_id, None)
    expires_in = int(data.get("expires_in") or 0)
    account = {
        "platform": "MiniMax",
        "account": str(data.get("nickname") or data.get("account") or data.get("user_id") or "MiniMax"),
        "accountId": str(data.get("user_id") or data.get("sub") or ""),
        "accessToken": str(data.get("access_token")),
        "refreshToken": str(data.get("refresh_token") or ""),
        "expiresAtMs": int(time.time() * 1000) + expires_in * 1000 if expires_in else None,
    }
    persisted = persist_account(account)
    return {"state": "done", "account": account, "persisted": persisted}


def persist_account(acc: dict) -> dict:
    """把授权得到的账号写入凭据池与 platform.json（platform.json 记录不含明文 token）。"""
    ps = core("platform_state")
    data = ps.get_platform()
    accounts = data.setdefault("accounts", [])
    now = int(time.time() * 1000)

    label = str(acc.get("account") or acc.get("label") or acc.get("accountId") or "").strip()
    account_id = str(acc.get("accountId") or acc.get("id") or "").strip()
    credential = {
        "accessToken": acc.get("accessToken"),
        "refreshToken": acc.get("refreshToken") or "",
        "expiresAtMs": acc.get("expiresAtMs"),
        "obtainedAtMs": now,
    }
    entry = pool.upsert({"id": account_id, "label": label}, credential)
    pool_id = str(entry.get("id") or account_id)

    file_rel = pool.POOL_NAME
    aid = hashlib.sha256(f"MiniMax:{pool_id}/{label}/{file_rel}".encode()).hexdigest()
    record = {
        "id": aid,
        "platform": "MiniMax",
        "account": label,
        "accountId": pool_id,
        "file": file_rel,
        "present": True,
        "enabled": True,
        "healthy": True,
        "status": "active",
        "expiresAtMs": credential.get("expiresAtMs"),
        "refreshable": bool(credential.get("refreshToken")),
        "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
        "checkin": {"enabled": True, "intervalMs": 0, "lastRunAt": None,
                    "lastStatus": "never", "lastError": ""},
    }
    existing = next((a for a in accounts
                     if isinstance(a, dict) and str(a.get("platform")) == "MiniMax"
                     and (str(a.get("id")) == aid or (account_id and str(a.get("accountId")) == pool_id))),
                    None)
    if existing:
        existing.update({k: v for k, v in record.items() if k != "createdAt"})
    else:
        record["createdAt"] = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
        accounts.append(record)
    ps.save_platform(data)
    return {"platform": "MiniMax", "account": label, "accountId": pool_id, "id": aid}


def save_credential(account: str, account_id: str, token: str, body: dict | None = None, aid: str = "") -> dict:
    """手动导入 accessToken（控制台「添加账号」入口）。"""
    info = dict(body or {})
    credential = {
        "accessToken": token,
        "refreshToken": str(info.get("refreshToken") or ""),
        "expiresAtMs": info.get("expiresAtMs"),
        "obtainedAtMs": int(time.time() * 1000),
    }
    entry = pool.upsert({"id": account_id, "label": account}, credential)
    pool_id = str(entry.get("id") or account_id)
    ps = core("platform_state")
    data = ps.get_platform()
    accounts = data.setdefault("accounts", [])
    row_id = hashlib.sha256(f"MiniMax:{pool_id}/{account}/{pool.POOL_NAME}".encode()).hexdigest()
    record = {
        "id": row_id,
        "platform": "MiniMax",
        "account": account or pool_id,
        "accountId": pool_id,
        "file": pool.POOL_NAME,
        "present": True,
        "enabled": True,
        "healthy": True,
        "status": "active",
        "expiresAtMs": credential.get("expiresAtMs"),
        "refreshable": bool(credential.get("refreshToken")),
        "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
        "checkin": {"enabled": True, "intervalMs": 0, "lastRunAt": None,
                    "lastStatus": "never", "lastError": ""},
    }
    existing = next((a for a in accounts
                     if isinstance(a, dict) and str(a.get("platform")) == "MiniMax"
                     and (str(a.get("id")) == row_id or str(a.get("accountId")) == pool_id)),
                    None)
    if existing:
        existing.update({k: v for k, v in record.items() if k != "createdAt"})
    else:
        accounts.append(record)
    ps.save_platform(data)
    return {"ok": True, "account": record["account"], "accountId": pool_id, "id": row_id}


def read_pool_accounts() -> list[dict]:
    """凭据池快照（脱敏），供控制台「凭证与设备」与插件状态页展示。"""
    rows = []
    for a in pool.accounts():
        cred = a.get("credential") or {}
        token = str(cred.get("accessToken") or "")
        rows.append({
            "id": a.get("id"),
            "label": a.get("label"),
            "expiresAtMs": cred.get("expiresAtMs"),
            "refreshable": bool(cred.get("refreshToken")),
            "masked": (f"{token[:6]}…{token[-4:]}(len={len(token)})" if len(token) > 12 else ("****" if token else "")),
        })
    return rows


_ = os  # 保留 os 引用（路径拼接在 pool 中统一处理）
