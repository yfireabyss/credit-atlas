"""Trae 授权登录（PKCE 授权码模式）、凭据落盘与手动导入（由 Trae 供应商插件提供）。"""
from __future__ import annotations
import hashlib, json, os, secrets, time, uuid
from typing import Any

from ._core import core

TRAE_CLIENT_ID = "ono9krqynydwx5"
TRAE_HOST = "https://api.trae.cn"
TRAE_APP_VERSION = "1.107.1"
TRAE_PLUGIN_VERSION = "2.3.110868"
TRAE_CALLBACK_URL = "http://127.0.0.1:1/authorize"
TRAE_EXCHANGE_PATH = "/trae/api/v3/oauth/ExchangeToken"


async def start_trae_login(_region: Any = None) -> dict[str, Any]:
    """生成 PKCE 与 Trae 授权链接（授权码模式）。

⚠️ auth_from 必须是 `trae`（IDE 消费版产品线），不能用 `traecli`：
   授权页代码里 `auth_from=traecli` 走 CLI 专用组件（`moduleIdBase: trae.cli.auth.`、
   `loginPlatform: traecli`、`platformCode: TRAE_CLI`），而 TRAE CLI 目前只面向企业版/旗舰版，
   个人账号在授权页会被拦（「当前登录方式异常/账户异常」），但同一个账号用网页/App 登录完全正常。
   实测：客户端自己发出的授权链接 auth_from=trae（2026-12-04 客户端日志）。
"""
    al = core("account_login")
    code_verifier = al._b64url(secrets.token_bytes(48))
    code_challenge = al._b64url(hashlib.sha256(code_verifier.encode("ascii")).digest())
    login_id = al._new_login_id("trae")
    trace_id = str(uuid.uuid4())
    machine_id = hashlib.sha256(f"credit-atlas-login:{login_id}".encode()).hexdigest()[:32]
    params = {
        "login_version": "1", "auth_from": "trae", "login_channel": "native_ide",
        "plugin_version": TRAE_PLUGIN_VERSION, "auth_type": "code", "client_id": TRAE_CLIENT_ID,
        "redirect": "0", "login_trace_id": trace_id, "auth_callback_url": TRAE_CALLBACK_URL,
        "machine_id": machine_id, "device_id": "0", "x_device_id": "0", "x_machine_id": machine_id,
        "x_device_type": "linux", "x_app_version": TRAE_APP_VERSION, "x_app_type": "stable",
        "code_challenge": code_challenge, "code_challenge_method": "S256",
        "doubao_passport": "1", "loginScope": "toc",
    }
    import httpx
    auth_url = "https://www.trae.cn/authorization?" + "&".join(
        f"{k}={httpx.QueryParams({k: v})[k]}" for k, v in params.items())
    al._SESSIONS[login_id] = {
        "platform": "Trae", "loginId": login_id, "codeVerifier": code_verifier,
        "codeChallenge": code_challenge, "traceId": trace_id, "machineId": machine_id,
        "deviceId": "0", "authUrl": auth_url, "authCode": "", "state": login_id,
        "authMode": "code",
        "createdAtMs": al._now_ms(), "expiresAtMs": al._now_ms() + al.LOGIN_TTL_MS,
        "done": False, "error": "", "account": None,
    }
    return {
        "ok": True, "loginId": login_id, "platform": "Trae", "authUrl": auth_url,
        "expiresInSec": al.LOGIN_TTL_MS // 1000, "authMode": "code",
        "instruction": "打开授权链接并登录 Trae 账号，页面会显示 10 分钟有效的授权码；复制授权码粘贴到下方输入框，再点击「我已完成授权」。",
    }


def submit_code(session: dict[str, Any], code: str) -> dict[str, Any]:
    """提交 Trae 授权页复制到的授权码。"""
    if session.get("done"):
        return {"ok": False, "error": session.get("error") or "该会话已结束，请重新生成授权链接。"}
    value = str(code or "").strip()
    if not value:
        return {"ok": False, "error": "请粘贴授权码后再提交。"}
    if len(value) < 8 or len(value) > 4096:
        return {"ok": False, "error": "授权码格式不正确，请确认复制的是 Trae 授权页显示的完整授权码。"}
    session["authCode"] = value
    return {"ok": True}


async def poll_trae(session: dict[str, Any]) -> dict[str, Any]:
    al = core("account_login")
    if not session.get("authCode"):
        return {"done": False, "pendingMessage": "请先在浏览器完成授权，并把页面显示的授权码粘贴到输入框，再点「我已完成授权」。"}
    body = {
        "ClientID": TRAE_CLIENT_ID, "ClientSecret": "-", "AuthCode": session["authCode"],
        "CodeVerifier": session["codeVerifier"],
        "DeviceInfo": {"DeviceID": session.get("deviceId") or "0", "MachineID": session["machineId"],
                       "PlatformCode": "IDE_PC", "DeviceType": "PC", "ClientVersion": TRAE_APP_VERSION},
        "IDEVersion": TRAE_APP_VERSION,
    }
    try:
        status, doc = await al._request_json("POST", f"{TRAE_HOST}{TRAE_EXCHANGE_PATH}",
                                             headers={"Content-Type": "application/json", "Accept": "application/json"},
                                             json=body)
    except Exception as exc:
        return {"done": True, "error": f"Trae 换取令牌请求失败：{str(exc)[:120]}"}
    if not isinstance(doc, dict):
        return {"done": True, "error": f"Trae 换取令牌返回非 JSON（HTTP {status}）"}
    result = doc.get("Result") or doc.get("data") or {}
    token = al._first_str(result, ["Token", "token", "AccessToken", "access_token"])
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
    refresh_token = al._first_str(result, ["RefreshToken", "refreshToken"])
    expires_at_ms = al._expiry_ms(result, ["TokenExpireAt", "ExpireAt", "expiresAt"], ["ExpiresIn", "expiresIn"]) or (al._now_ms() + 86400000)
    info: dict[str, Any] = {}
    try:
        _st, j = await al._request_json(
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
    jwt = al._jwt_claims(token)
    if isinstance(jwt.get("data"), dict):
        jwt_data = jwt["data"]
    else:
        jwt_data = {}
    account_id = (al._first_str(info, ["UserID", "UserId", "user_id", "Uid", "uid"])
                  or al._first_str(jwt_data, ["id"])
                  or al._first_str(jwt, ["sub"]) or f"trae_{int(time.time()):x}")
    account_name = (al._first_str(info, ["ScreenName", "Nickname", "nickname", "UserName"])
                    or al._first_str(jwt, ["nickname"]) or f"Trae-{account_id[-4:]}")
    return {"done": True, "account": {
        "accessToken": token, "refreshToken": refresh_token, "expiresAtMs": expires_at_ms,
        "userId": account_id, "accountName": account_name, "host": TRAE_HOST,
    }}


def accept_callback(code: str, state: str = "", login_id: str = "") -> dict[str, Any]:
    """处理 Trae 授权回调（浏览器带 code/state 跳回）。"""
    al = core("account_login")
    value = str(code or "").strip()
    if not value:
        return {"ok": False, "error": "缺少授权码 code"}
    target = str(login_id or state or "").strip()
    if target not in al._SESSIONS:
        for sid, s in al._SESSIONS.items():
            if s.get("platform") == "Trae" and (s.get("traceId") == target or s.get("state") == target):
                target = sid
                break
    session = al._SESSIONS.get(target)
    if not session:
        return {"ok": False, "error": "找不到与该回调匹配的登录会话（可能已过期），请重新生成授权链接。"}
    if session.get("platform") != "Trae":
        return {"ok": False, "error": "该回调只用于 Trae 登录。"}
    submitted = submit_code(session, value)
    if not submitted.get("ok"):
        return submitted
    return {"ok": True, "loginId": target, "state": target}


def persist_account(acc: dict) -> dict:
    """Trae 授权成功后写入 .trae-auth.cn.json 与 platform.json。"""
    import hashlib
    ps = core("platform_state")
    settings = core("config").settings
    data = ps.get_platform()
    accounts = data.setdefault("accounts", [])
    uid = str(acc.get("userId") or acc.get("accountId") or "")
    name = str(acc.get("accountName") or acc.get("account") or uid)
    pool_path = os.path.join(settings.cred_dir, ".trae-auth.cn.json")
    try:
        pool = json.load(open(pool_path, encoding="utf-8"))
    except Exception:
        pool = {"version": 1, "credentials": []}
    creds = pool.setdefault("credentials", [])
    for c in creds:
        if str(c.get("userId")) == uid:
            c.update({"accessToken": acc.get("accessToken"), "refreshToken": acc.get("refreshToken") or "",
                      "accountName": name, "host": acc.get("host") or "https://api.trae.cn",
                      "expiresAtMs": acc.get("expiresAtMs")})
            break
    else:
        creds.append({"accessToken": acc.get("accessToken"), "refreshToken": acc.get("refreshToken") or "",
                      "userId": uid, "accountName": name, "host": acc.get("host") or "https://api.trae.cn",
                      "expiresAtMs": acc.get("expiresAtMs"), "edition": "cn", "source": "login"})
    os.makedirs(settings.cred_dir, exist_ok=True)
    json.dump(pool, open(pool_path, "w", encoding="utf-8"), ensure_ascii=False)
    file_rel = ".trae-auth.cn.json"
    aid = hashlib.sha256(f"Trae:{uid}/{name}/{file_rel}".encode()).hexdigest()
    entry = {"id": aid, "platform": "Trae", "account": name, "accountId": uid, "file": file_rel,
             "present": True, "enabled": True, "healthy": True, "status": "active",
             "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
             "checkin": {"enabled": True, "intervalMs": 0, "lastRunAt": None, "lastStatus": "never", "lastError": ""}}
    existing = next((a for a in accounts if str(a.get("id")) == aid), None)
    if existing:
        existing.update({k: v for k, v in entry.items() if k != "createdAt"})
    else:
        accounts.append(entry)
    ps.save_platform(data)
    return {"platform": "Trae", "account": name, "accountId": uid, "id": aid}


def save_credential(account: str, account_id: str, token: str, body: dict | None = None, aid: str = "") -> dict:
    """手动导入 Trae accessToken。"""
    settings = core("config").settings
    pool_path = os.path.join(settings.cred_dir, ".trae-auth.cn.json")
    try:
        pool = json.load(open(pool_path, encoding="utf-8"))
    except Exception:
        pool = {"credentials": []}
    creds = pool.setdefault("credentials", [])
    for c in creds:
        if str(c.get("userId")) == account_id:
            c["accessToken"] = token
            break
    else:
        creds.append({"userId": account_id, "accessToken": token, "host": "https://api.trae.cn"})
    os.makedirs(settings.cred_dir, exist_ok=True)
    json.dump(pool, open(pool_path, "w", encoding="utf-8"), ensure_ascii=False)
    return {"ok": True}
