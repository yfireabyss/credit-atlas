"""WorkBuddy 授权登录（授权链接轮询 + 凭据 vault 落盘），由供应商插件对外提供。"""
from __future__ import annotations
import hashlib, json, os, time
from typing import Any

from ._core import core
from . import headers as _headers

#: CN 授权基址（DSH 插件 CN_BILLING_BASE；插件身份，不用官方桌面端域名）
WB_CN_BASE = "https://www.codebuddy.cn"
#: 授权链路的 UA（DSH CLIENT_UA，插件身份）
AUTH_UA = _headers.CLIENT_UA
WB_GLOBAL_BASE = "https://www.workbuddy.ai"
WB_API_PREFIX = "/v2/plugin"


def _log_error(event: str, exc: BaseException | str | None = None, **context) -> None:
    """统一错误日志（PLUGIN_SPEC 第 10 节）：插件异常不得静默 pass。"""
    try:
        core("error_log").error(event, exc, component="workbuddy", plugin_id="workbuddy",
                                origin="plugin", **context)
    except Exception:
        pass


async def start_workbuddy_login(region: Any = "cn") -> dict[str, Any]:
    """开始 WorkBuddy 授权：申请 state 并返回授权链接；region 也可传账号 dict 以按其域名选 global/cn。"""
    al = core("account_login")
    if isinstance(region, dict):
        region = "global" if ".workbuddy.ai" in str(region.get("domain") or "") else "cn"
    region = str(region or "cn")
    base = WB_GLOBAL_BASE if region == "global" else WB_CN_BASE
    try:
        status, doc = await al._request_json(
            "POST", f"{base}{WB_API_PREFIX}/auth/state?platform=workbuddy",
            # DSH oauthStart 同款：POST {} + Content-Type/Accept（+ 插件 UA）
            headers=_headers.auth_state_headers(json_body=True),
            json={},
        )
    except Exception as exc:
        return {"ok": False, "error": f"无法连接 WorkBuddy 授权服务：{str(exc)[:120]}"}
    if not isinstance(doc, dict):
        return {"ok": False, "error": f"WorkBuddy 授权服务返回非 JSON（HTTP {status}）"}
    data = doc.get("data") if isinstance(doc.get("data"), dict) else {}
    state = al._first_str(data, ["state", "State"])
    if not state:
        return {"ok": False, "error": f"WorkBuddy 授权服务未返回 state（HTTP {status} {al._first_str(doc, ['msg', 'message'])}）"}
    auth_url = al._first_str(data, ["authUrl", "auth_url", "url", "Url"]) or (
        f"{base}/login?platform=workbuddy&state={state}")
    # DSH oauthStart 同款：loginId = wbo_<32位随机hex>，会话 600 秒有效、绑定 region+base。
    login_id = "wbo_" + hashlib.sha256(os.urandom(16)).hexdigest()[:32]
    al._SESSIONS[login_id] = {
        "platform": "WorkBuddy", "loginId": login_id, "base": base, "state": state,
        "region": region, "authUrl": auth_url, "createdAtMs": al._now_ms(),
        "expiresAtMs": al._now_ms() + 600_000, "done": False, "error": "", "account": None,
    }
    return {
        "ok": True, "loginId": login_id, "platform": "WorkBuddy", "authUrl": auth_url,
        "verificationUri": auth_url, "expiresInSec": 600,
        "instruction": "请在浏览器打开授权链接并登录 WorkBuddy 账号，完成后点击「我已完成授权」。",
    }


async def poll_workbuddy(session: dict[str, Any]) -> dict[str, Any]:
    """轮询 WorkBuddy 授权状态；done=True 时返回与 DSH 同字段的 account。"""
    al = core("account_login")
    try:
        status, doc = await al._request_json(
            "GET", f"{session['base']}{WB_API_PREFIX}/auth/token?state={session['state']}",
            headers=_headers.auth_state_headers(),
        )
    except Exception:
        return {"done": False}
    if not isinstance(doc, dict):
        return {"done": False}
    code = doc.get("code") if isinstance(doc.get("code"), int) else -1
    if code not in (0, 200):
        return {"done": False, "pendingMessage": "等待浏览器完成授权…"}
    data = doc.get("data") if isinstance(doc.get("data"), dict) else {}
    access_token = al._first_str(data, ["accessToken", "access_token", "AccessToken"])
    if not access_token:
        return {"done": False}
    refresh_token = al._first_str(data, ["refreshToken", "refresh_token", "RefreshToken"])
    domain = al._first_str(data, ["domain", "Domain"])
    # 绝对时间（s/ms）或相对 TTL（秒）都接受；与 DSH expiryMs 同容忍。
    expires_at_ms = al._expiry_ms(data, ["expiresAt", "expires_at"], ["expiresIn", "expires_in"])
    refresh_expires_at_ms = _expiry_ms_optional(data, ["refreshExpiresAt", "refresh_expires_at"], ["refreshExpiresIn", "refresh_expires_in"])
    jwt = al._jwt_claims(access_token)
    profile: dict[str, Any] = {}
    headers = {"Authorization": f"Bearer {access_token}", "Accept": "application/json"}
    if domain:
        headers["X-Domain"] = domain
    for path in (f"{WB_API_PREFIX}/account", f"{WB_API_PREFIX}/login/account"):
        try:
            _st, j = await al._request_json("GET", f"{session['base']}{path}", headers=headers, timeout=20.0)
            p = j.get("data") if isinstance(j, dict) and isinstance(j.get("data"), dict) else {}
            if al._first_str(p, ["uid", "Uid", "userId", "UserID"]):
                profile = p
                break
        except Exception as exc:
            _log_error("workbuddy_login_profile_fetch_failed", exc, path=path)
            continue
    uid = (al._first_str(profile, ["uid", "Uid", "userId", "UserID"])
           or al._first_str(jwt, ["sub", "Sub"]))
    if not uid:
        return {"done": True, "error": "无法识别这个账号：上游没有返回账号资料，登录令牌里也没有可用的身份信息。请稍后重新登录。"}
    nickname = _first_opt(profile, ["nickname", "NickName", "ScreenName"]) or _first_opt(jwt, ["nickname"]) or _first_opt(jwt, ["preferred_username", "preferredUsername"])
    uin = _first_opt(profile, ["uin", "Uin"]) or _first_opt(jwt, ["uin", "Uin"])
    enterprise_id = _first_opt(profile, ["enterpriseId", "EnterpriseId"])
    if not domain:
        domain = al._first_str(profile, ["domain", "Domain"])
    if not domain:
        domain = session["base"].split("//", 1)[-1]
    account: dict[str, Any] = {
        "accessToken": access_token, "refreshToken": refresh_token,
        "expiresAtMs": expires_at_ms, "domain": domain, "uid": uid,
    }
    if refresh_expires_at_ms is not None:
        account["refreshExpiresAtMs"] = refresh_expires_at_ms
    if nickname is not None:
        account["nickname"] = nickname
    if uin is not None:
        account["uin"] = uin
    if enterprise_id is not None:
        account["enterpriseId"] = enterprise_id
    return {"done": True, "account": account}


def _first_opt(source: dict, keys: list[str]) -> str | None:
    """DSH optionalString：非空字符串（或有限数字转串）才返回，否则 None。"""
    for k in keys:
        v = source.get(k) if isinstance(source, dict) else None
        if isinstance(v, str) and v.strip():
            return v.strip()
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            return str(v)
    return None


def _expiry_ms_optional(source: dict, absolute_keys: list[str], ttl_keys: list[str]) -> int | None:
    """与 DSH expiryMs 同容忍：绝对(s/ms)或相对秒；没有则 None。"""
    for k in absolute_keys:
        v = source.get(k) if isinstance(source, dict) else None
        if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0:
            return int(v if v > 0xE8D4A51000 else v * 1000)
        if isinstance(v, str) and v.strip():
            try:
                n = float(v)
                if n > 0:
                    return int(n if n > 0xE8D4A51000 else n * 1000)
            except ValueError:
                pass
    for k in ttl_keys:
        v = source.get(k) if isinstance(source, dict) else None
        if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0:
            return int(v * 1000)
        if isinstance(v, str) and v.strip():
            try:
                n = float(v)
                if n > 0:
                    return int(n * 1000)
            except ValueError:
                pass
    return None


def workbuddy_account_id(acc: dict) -> str:
    """DSH `workbuddyAccountId` 同式：sha256("workbuddy\0" + (uin ?? uid ?? nickname))[:24]。"""
    stable = str(acc.get("uin") or acc.get("uid") or acc.get("accountId") or acc.get("nickname") or "unknown")
    return hashlib.sha256(f"workbuddy\0{stable}".encode("utf-8")).hexdigest()[:24]


def persist_account(acc: dict) -> dict:
    """授权成功后把 WorkBuddy 账号写入 vault 凭据文件与 platform.json。

    vault 文档格式对齐 DSH：文件名/accountId = sha256("workbuddy\0" + uin)[:24]，
    auth 段含 expiresAt/refreshExpiresAt/lastRefreshTime（秒），account 段含 uin/uid/nickname。
    同一账号重新授权时复用已有账号行的 id（覆盖写回），不追加新账号行。
    """
    ps = core("platform_state")
    settings = core("config").settings
    accounts = core("accounts")
    now = int(time.time() * 1000)
    uid = str(acc.get("uid") or acc.get("accountId") or "")
    nickname = str(acc.get("nickname") or acc.get("account") or uid)
    uin = str(acc.get("uin") or "")
    enterprise_id = str(acc.get("enterpriseId") or "")
    exp_ms = int(acc.get("expiresAtMs") or 0)
    exp_sec = int(exp_ms / 1000) if exp_ms > 10 ** 12 else exp_ms
    refresh_exp_ms = acc.get("refreshExpiresAtMs")
    refresh_exp_sec = (int(int(refresh_exp_ms) / 1000) if int(refresh_exp_ms) > 10 ** 12 else int(refresh_exp_ms)) if refresh_exp_ms else 0
    last_refresh_sec = int(now / 1000)

    def _same(a):
        return (str(a.get("accountId") or "") == uid) or (bool(nickname) and str(a.get("account") or "") == nickname)

    data_now = ps.get_platform()
    rows = [a for a in accounts.accounts_for_platform(data_now, "WorkBuddy") if isinstance(a, dict) and _same(a)]
    # DSH 同款文件名：sha256("workbuddy\0" + (uin ?? uid ?? nickname))[:24]。
    # 重授权时若旧行绑的是旧口径文件名（uid 或早期哈希），本次写回规范名并让账号行改指新文件。
    vault_id = workbuddy_account_id({"uin": uin, "uid": uid, "nickname": nickname})
    fname = f"{vault_id}.json"
    old_fname = ""
    if rows:
        old_file = str(rows[0].get("file") or "")
        base = os.path.basename(old_file)
        if old_file.startswith("workbuddy-vault/cn/") and base.endswith(".json") and base != fname:
            old_fname = base
    vdir = os.path.join(settings.cred_dir, "workbuddy-vault/cn")
    os.makedirs(vdir, exist_ok=True)
    access_tok = str(acc.get("accessToken") or "")
    refresh_tok = str(acc.get("refreshToken") or "")
    domain = acc.get("domain") or "www.codebuddy.cn"
    # refreshToken 落加密库（密文），accessToken 留在 vault 文件明文供中转直读
    stored = False
    try:
        from . import token_store as _ts
        if _ts.enabled() and uid and refresh_tok:
            stored = _ts.put(uid, "", refresh_tok, expires_at_ms=exp_ms,
                             refreshed_at_ms=now, domain=str(domain), nickname=nickname)
    except Exception as exc:
        _log_error("workbuddy_login_store_write_failed", exc, uid=uid)
    auth_doc: dict = {
        "accessToken": access_tok,
        "refreshToken": "" if stored else refresh_tok,
        "expiresAt": exp_sec,
        "domain": domain,
    }
    if refresh_exp_sec:
        auth_doc["refreshExpiresAt"] = refresh_exp_sec
        auth_doc["lastRefreshTime"] = last_refresh_sec
    elif rows:
        # 重授权时若上游没给 refreshExpiresAt，保留旧值
        try:
            _old_f = os.path.join(vdir, fname)
            if os.path.isfile(_old_f):
                _old_a = (json.load(open(_old_f, encoding="utf-8")).get("auth") or {})
                for k in ("refreshExpiresAt", "lastRefreshTime"):
                    if _old_a.get(k):
                        auth_doc[k] = _old_a[k]
        except Exception:
            pass
    account_doc: dict = {"uid": uid, "nickname": nickname}
    if uin:
        account_doc["uin"] = uin
    if enterprise_id:
        account_doc["enterpriseId"] = enterprise_id
    doc = {"version": 1, "accountId": vault_id, "refreshedAtMs": now,
           "auth": auth_doc, "account": account_doc}
    _vault_file = os.path.join(vdir, fname)
    for cand in ([_vault_file] + ([os.path.join(vdir, old_fname)] if old_fname else [])):
        if not os.path.isfile(cand):
            continue
        try:
            _old = json.load(open(cand, encoding="utf-8"))
            if isinstance(_old.get("deviceIdentity"), dict) and _old["deviceIdentity"]:
                doc["deviceIdentity"] = _old["deviceIdentity"]
                break
        except Exception as exc:
            _log_error("workbuddy_login_keep_device_identity_failed", exc, uid=uid)
    with open(_vault_file, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False)
    if old_fname:
        # 迁移后清掉旧文件，避免同一账号两份 vault 文档（read_vault_document 会挑错）
        try:
            os.remove(os.path.join(vdir, old_fname))
        except OSError:
            pass
    file_rel = f"workbuddy-vault/cn/{fname}"
    aid = hashlib.sha256(f"WorkBuddy:{uid}/{nickname}/{file_rel}".encode()).hexdigest()
    entry = {"id": aid, "platform": "WorkBuddy", "account": nickname, "accountId": uid, "file": file_rel,
             "present": True, "enabled": True, "healthy": True, "status": "active",
             "refreshable": True, "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
             "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
             "checkin": {"enabled": True, "intervalMs": 0, "lastRunAt": None, "lastStatus": "never", "lastError": ""}}
    if exp_ms:
        entry["expiresAtMs"] = exp_ms
    if uin:
        entry["uin"] = uin
    if enterprise_id:
        entry["enterpriseId"] = enterprise_id

    kept: dict = {}

    def _mut(data):
        matched = [a for a in accounts.accounts_for_platform(data, "WorkBuddy") if isinstance(a, dict) and _same(a)]
        if matched:
            keeper = matched[0]
            for loser in matched[1:]:
                for k, v in loser.items():
                    if k not in keeper or keeper.get(k) in (None, "", False):
                        keeper[k] = v
            if matched[1:]:
                drop = {str(x.get("id") or "") for x in matched[1:]}
                data["accounts"] = [a for a in (data.get("accounts") or []) if str(a.get("id") or "") not in drop]
            upd = {k: v for k, v in entry.items() if k != "createdAt"}
            upd["id"] = keeper.get("id") or aid
            upd["file"] = file_rel
            keeper.update(upd)
            for k in ("refreshRevoked", "refreshRevokedAt", "lastError", "lastProbeError", "invalidReason"):
                keeper.pop(k, None)
            kept["id"] = str(keeper.get("id") or aid)
            kept["file"] = str(keeper.get("file") or file_rel)
            return True
        data.setdefault("accounts", []).append(entry)
        kept["id"] = str(aid)
        kept["file"] = str(file_rel)
        return True

    ps.update_platform(_mut)
    final_id = kept.get("id") or str(aid)
    return {"platform": "WorkBuddy", "account": nickname, "accountId": uid,
            "id": final_id, "file": kept.get("file") or str(file_rel),
            "reused": bool(final_id) and final_id != str(aid)}
