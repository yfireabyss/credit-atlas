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
TRAE_DEVICE_NAME = "fireabyss-pc"
TRAE_OS_INFO = "linux"
TRAE_OS_VERSION = "Ubuntu 26.04.1 LTS"


def _gen_device_key() -> tuple[str, str]:
    """生成 EC P-256 设备密钥对（PKCS#8 私钥 / SPKI 公钥 PEM）。

    ⚠️ 新契约（实测 2026-12-30）：ExchangeToken 的 DeviceInfo 必须带 DevicePublicKey（客户端
    exchangeTokenByAuthCode 的真实请求体，见本机 Trae CN 客户端日志 main.log 第 307 行）。
    服务端把这个公钥与账号绑定：续期要用同一把私钥签 DeviceProof，所以私钥必须随凭据落盘。
    """
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    key = ec.generate_private_key(ec.SECP256R1())
    priv = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                             serialization.NoEncryption()).decode()
    pub = key.public_key().public_bytes(serialization.Encoding.PEM,
                                        serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    return priv, pub


def _device_info(session: dict) -> dict:
    """按客户端 exchangeTokenByAuthCode 的 DeviceInfo 字段逐项组装。"""
    return {
        "DeviceID": str(session.get("deviceId") or "0"),
        "MachineID": str(session.get("machineId") or ""),
        "PlatformCode": "IDE_PC",
        "DeviceType": "PC",
        "DeviceName": TRAE_DEVICE_NAME,
        "DeviceModel": "",
        "ClientVersion": str(session.get("appVersion") or TRAE_APP_VERSION),
        "DevicePublicKey": str(session.get("devicePublicKey") or ""),
        "DeviceBrand": "",
        "DeviceCPU": "",
        "OSInfo": TRAE_OS_INFO,
        "OSVersion": TRAE_OS_VERSION,
    }


def _log_error(event: str, exc: BaseException | str | None = None, **context) -> None:
    """统一错误日志（PLUGIN_SPEC 第 10 节）：插件异常不得静默 pass。"""
    try:
        core("error_log").error(event, exc, component="trae", plugin_id="trae",
                                origin="plugin", **context)
    except Exception:
        pass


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
    # 客户端口径：machine_id 是 64 位 hex、device_id 是 15 位十进制数字（16 位会被风控拒）。
    machine_id = secrets.token_hex(32)
    device_id = str(secrets.randbelow(9 * 10 ** 14) + 10 ** 14)
    try:
        device_priv, device_pub = _gen_device_key()
    except Exception:  # 无 cryptography 时退化为不带公钥（老流程）
        device_priv, device_pub = "", ""
    params = {
        "login_version": "1", "auth_from": "trae", "login_channel": "native_ide",
        "plugin_version": TRAE_PLUGIN_VERSION, "auth_type": "code", "client_id": TRAE_CLIENT_ID,
        "redirect": "0", "login_trace_id": trace_id, "auth_callback_url": TRAE_CALLBACK_URL,
        "machine_id": machine_id, "device_id": device_id, "x_device_id": device_id, "x_machine_id": machine_id,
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
        "deviceId": device_id, "devicePublicKey": device_pub, "devicePrivateKey": device_priv,
        "authUrl": auth_url, "authCode": "", "state": login_id,
        "authMode": "code",
        "createdAtMs": al._now_ms(), "expiresAtMs": al._now_ms() + al.LOGIN_TTL_MS,
        "done": False, "error": "", "account": None,
    }
    return {
        "ok": True, "loginId": login_id, "platform": "Trae", "authUrl": auth_url,
        "expiresInSec": al.LOGIN_TTL_MS // 1000, "authMode": "code",
        "instruction": ("打开授权链接并登录 Trae 账号。授权成功后如果浏览器跳到 http://127.0.0.1:1/authorize?... 打不开，是正常的——"
                        "把地址栏里那整条链接（或页面显示的授权码）复制粘贴到下方输入框，再点击「我已完成授权」。"),
    }


def _extract_auth_code(raw: str) -> dict[str, Any]:
    """从用户粘贴的内容里取 AuthCode。支持四种形态：

    1. 裸授权码：`bKDSuvyO-...`
    2. 手机/浏览器授权后停留的整条回调地址：
       `http://127.0.0.1:1/authorize?isRedirect=true&scope=trae&authCodeInfo={"AuthCode":"..."}&loginTraceID=...`
       （页面打不开是正常的：127.0.0.1:1 没人监听，但地址栏里已经有授权码）
    3. query 串：`authCodeInfo={...}&loginTraceID=...` 或 `AuthCode=...`
    4. JSON：`{"AuthCode":"...","ExpireAt":...}`

    返回 {"code": str, "traceId": str, "host": str, "expireAt": int}；取不到时 code 为空串。
    """
    from urllib.parse import parse_qs, unquote, urlsplit
    text = str(raw or "").strip()
    if not text:
        return {"code": "", "traceId": "", "host": "", "expireAt": 0}
    out: dict[str, Any] = {"code": "", "traceId": "", "host": "", "expireAt": 0}

    def _from_json(obj: Any) -> None:
        if not isinstance(obj, dict):
            return
        for k in ("AuthCode", "authCode", "auth_code", "code"):
            v = obj.get(k)
            if isinstance(v, str) and v.strip():
                out["code"] = v.strip()
                break
        for k in ("ExpireAt", "expireAt"):
            if isinstance(obj.get(k), (int, float)) and obj.get(k):
                out["expireAt"] = int(obj[k])
        for k in ("LoginTraceID", "loginTraceID", "login_trace_id", "traceId"):
            v = obj.get(k)
            if isinstance(v, str) and v.strip():
                out["traceId"] = v.strip()
        for k in ("host", "Host"):
            v = obj.get(k)
            if isinstance(v, str) and v.startswith("http"):
                out["host"] = v.strip()
        # authCodeInfo 可能是字符串化 JSON（嵌套）
        for k in ("authCodeInfo", "authCodeInfoStr"):
            v = obj.get(k)
            if isinstance(v, str) and v.strip().startswith("{"):
                try:
                    _from_json(json.loads(v))
                except Exception as exc:
                    _log_error("trae_auth_code_info_parse_failed", exc)

    # 4) 纯 JSON
    if text.startswith("{"):
        try:
            _from_json(json.loads(text))
            if out["code"]:
                return out
        except Exception as exc:
            _log_error("trae_auth_code_json_parse_failed", exc)

    # 2/3) URL 或 query 串：统一解析成 query 字典
    q: dict[str, list[str]] = {}
    if "?" in text or text.lower().startswith("http"):
        try:
            q = parse_qs(urlsplit(text if "?" in text else "http://x/?" + text).query, keep_blank_values=True)
        except Exception:
            q = {}
    if not q and "=" in text and " " not in text:
        try:
            q = parse_qs(text, keep_blank_values=True)
        except Exception:
            q = {}
    if q:
        for name in ("authCodeInfo", "authCodeInfoStr"):
            vals = q.get(name) or []
            for v in vals:
                s = unquote(v)
                try:
                    _from_json(json.loads(s))
                except Exception as exc:
                    _log_error("trae_auth_code_query_json_parse_failed", exc)
                if out["code"]:
                    break
        for name in ("AuthCode", "authCode", "auth_code", "code"):
            if not out["code"] and (q.get(name) or []):
                out["code"] = str(q[name][0]).strip()
        for name in ("loginTraceID", "login_trace_id", "loginTraceId", "state"):
            if not out["traceId"] and (q.get(name) or []):
                out["traceId"] = str(q[name][0]).strip()
        for name in ("host",):
            if not out["host"] and (q.get(name) or []):
                out["host"] = str(q[name][0]).strip()
    if out["code"]:
        return out

    # 1) 裸授权码
    out["code"] = text
    return out


def submit_code(session: dict[str, Any], code: str) -> dict[str, Any]:
    """提交 Trae 授权码。可粘贴：授权码、整条回调地址、query 串或 JSON。

    ⚠️ 手机端授权完成后浏览器会跳到 http://127.0.0.1:1/authorize?isRedirect=true&authCodeInfo={...}，
    页面打不开（127.0.0.1:1 没有服务）是正常现象——地址栏里已经带着 AuthCode，整条复制过来即可。
    """
    if session.get("done"):
        return {"ok": False, "error": session.get("error") or "该会话已结束，请重新生成授权链接。"}
    raw = str(code or "").strip()
    if not raw:
        return {"ok": False, "error": "请粘贴授权码或授权完成后的整条回调链接后再提交。"}
    parsed = _extract_auth_code(raw)
    value = str(parsed.get("code") or "").strip()
    if not value:
        return {"ok": False, "error": "没有从粘贴内容里解析出授权码（应含 authCodeInfo.AuthCode）。"}
    # 回调里带了 loginTraceID：与本次登录会话的 traceId 对不上就提示，不静默绑定
    trace = str(parsed.get("traceId") or "")
    mine = str(session.get("traceId") or "")
    if trace and mine and trace != mine:
        return {"ok": False, "error": "这条授权链接/授权码不属于当前这次登录（loginTraceID 不匹配），请重新生成授权链接再授权。"}
    if len(value) < 8 or len(value) > 4096:
        return {"ok": False, "error": "授权码格式不正确，请确认复制的是 Trae 授权页显示的完整授权码。"}
    session["authCode"] = value
    if parsed.get("host"):
        session["exchangeHost"] = str(parsed["host"]).rstrip("/")
    if parsed.get("expireAt"):
        session["authExpireAt"] = int(parsed["expireAt"])
    return {"ok": True}


async def poll_trae(session: dict[str, Any]) -> dict[str, Any]:
    al = core("account_login")
    if not session.get("authCode"):
        return {"done": False, "pendingMessage": "请先在浏览器完成授权，并把页面显示的授权码粘贴到输入框，再点「我已完成授权」。"}
    # 与客户端 exchangeTokenByAuthCode 的真实请求体一致（无 ClientSecret；DeviceInfo 带 DevicePublicKey）
    body = {
        "ClientID": TRAE_CLIENT_ID, "AuthCode": session["authCode"],
        "CodeVerifier": session["codeVerifier"],
        "DeviceInfo": _device_info(session),
        "IDEVersion": TRAE_APP_VERSION,
    }
    base_host = str(session.get("exchangeHost") or TRAE_HOST).rstrip("/")
    try:
        status, doc = await al._request_json("POST", f"{base_host}{TRAE_EXCHANGE_PATH}",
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
        "devicePrivateKey": session.get("devicePrivateKey") or "",
        "devicePublicKey": session.get("devicePublicKey") or "",
        "deviceId": session.get("deviceId") or "",
        "machineId": session.get("machineId") or "",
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
    uid = str(acc.get("userId") or acc.get("accountId") or "")
    name = str(acc.get("accountName") or acc.get("account") or uid)
    pool_path = os.path.join(settings.cred_dir, ".trae-auth.cn.json")
    try:
        pool = json.load(open(pool_path, encoding="utf-8"))
    except Exception:
        pool = {"version": 1, "credentials": []}
    creds = pool.setdefault("credentials", [])
    dev = {k: acc.get(k) for k in ("devicePrivateKey", "devicePublicKey", "deviceId", "machineId") if acc.get(k)}
    for c in creds:
        if str(c.get("userId")) == uid:
            c.update({"accessToken": acc.get("accessToken"), "refreshToken": acc.get("refreshToken") or "",
                      "accountName": name, "host": acc.get("host") or "https://api.trae.cn",
                      "expiresAtMs": acc.get("expiresAtMs")})
            c.update(dev)   # 设备私钥必须随凭据保存，否则续期签不出 DeviceProof（20405）
            break
    else:
        creds.append({"accessToken": acc.get("accessToken"), "refreshToken": acc.get("refreshToken") or "",
                      "userId": uid, "accountName": name, "host": acc.get("host") or "https://api.trae.cn",
                      "expiresAtMs": acc.get("expiresAtMs"), "edition": "cn", "source": "login", **dev})
    os.makedirs(settings.cred_dir, exist_ok=True)
    json.dump(pool, open(pool_path, "w", encoding="utf-8"), ensure_ascii=False)
    file_rel = ".trae-auth.cn.json"
    aid = hashlib.sha256(f"Trae:{uid}/{name}/{file_rel}".encode()).hexdigest()
    entry = {"id": aid, "platform": "Trae", "account": name, "accountId": uid, "file": file_rel,
             "present": True, "enabled": True, "healthy": True, "status": "active",
             "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
             "checkin": {"enabled": True, "intervalMs": 0, "lastRunAt": None, "lastStatus": "never", "lastError": ""}}
    def _mut(data):
        accounts = data.setdefault("accounts", [])
        existing = next((a for a in accounts if str(a.get("id")) == aid), None)
        if existing:
            existing.update({k: v for k, v in entry.items() if k != "createdAt"})
        else:
            accounts.append(entry)
        return True

    ps.update_platform(_mut)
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
