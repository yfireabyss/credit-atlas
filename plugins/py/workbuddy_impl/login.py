"""WorkBuddy 授权登录（授权链接轮询 + 凭据 vault 落盘），由供应商插件对外提供。"""
from __future__ import annotations
import hashlib, json, os, time
from typing import Any

from ._core import core

WB_CN_BASE = "https://www.codebuddy.cn"
#: 授权链路的 UA：与官方桌面客户端同一形状（计费/对话路径也用它）。
AUTH_UA = "WorkBuddy/5.11.6 WorkBuddy/5.11.6 CLI/2.63.2"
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
            # 授权请求也要自称官方 WorkBuddy 客户端：httpx 默认发 `User-Agent: python-httpx/x.y.z`，
            # 那是「一个脚本客户端」的信号，且与我们在计费/对话路径上的自称矛盾
            # （同一枚 token 两条路径两种身份）。官方桌面版 UA 见 headers.APP_VERSION 一族。
            headers={"Content-Type": "application/json", "Accept": "application/json",
                     "User-Agent": AUTH_UA, "Accept-Language": "zh-CN"},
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
    login_id = al._new_login_id("wb")
    al._SESSIONS[login_id] = {
        "platform": "WorkBuddy", "loginId": login_id, "base": base, "state": state,
        "region": region, "authUrl": auth_url, "createdAtMs": al._now_ms(),
        "expiresAtMs": al._now_ms() + al.LOGIN_TTL_MS, "done": False, "error": "", "account": None,
    }
    return {
        "ok": True, "loginId": login_id, "platform": "WorkBuddy", "authUrl": auth_url,
        "expiresInSec": al.LOGIN_TTL_MS // 1000,
        "instruction": "请在浏览器打开授权链接并登录 WorkBuddy 账号，完成后点击「我已完成授权」。",
    }


async def poll_workbuddy(session: dict[str, Any]) -> dict[str, Any]:
    """轮询 WorkBuddy 授权状态；done=True 时返回 account。"""
    al = core("account_login")
    try:
        status, doc = await al._request_json(
            "GET", f"{session['base']}{WB_API_PREFIX}/auth/token?state={session['state']}",
            headers={"Accept": "application/json", "User-Agent": AUTH_UA, "Accept-Language": "zh-CN"},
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
    domain = al._first_str(data, ["domain", "Domain"]) or session["base"].split("//", 1)[-1]
    expires_at_ms = al._expiry_ms(data, ["expiresAt", "expires_at"], ["expiresIn", "expires_in"])
    jwt = al._jwt_claims(access_token)
    profile: dict[str, Any] = {}
    for path in (f"{WB_API_PREFIX}/account", f"{WB_API_PREFIX}/login/account"):
        try:
            _st, j = await al._request_json(
                "GET", f"{session['base']}{path}",
                headers={"Authorization": f"Bearer {access_token}", "Accept": "application/json",
                         "X-Domain": domain, "User-Agent": AUTH_UA, "Accept-Language": "zh-CN"},
                timeout=20.0,
            )
            p = j.get("data") if isinstance(j, dict) and isinstance(j.get("data"), dict) else {}
            if al._first_str(p, ["uid", "Uid", "userId", "UserID"]):
                profile = p
                break
        except Exception as exc:
            _log_error("workbuddy_login_profile_fetch_failed", exc, path=path)
            continue
    uid = (al._first_str(profile, ["uid", "Uid", "userId", "UserID"])
           or al._first_str(jwt, ["sub", "Sub"]) or al._first_str(jwt, ["uid", "Uid"]))
    if not uid:
        return {"done": True, "error": "登录成功但无法识别账号身份（资料接口与令牌均未返回 uid），请重试或改用桌面端登录。"}
    nickname = (al._first_str(profile, ["nickname", "NickName"])
                or al._first_str(jwt, ["nickname", "NickName", "preferred_username", "preferredUsername"]) or uid)
    return {"done": True, "account": {
        "accessToken": access_token, "refreshToken": refresh_token, "expiresAtMs": expires_at_ms,
        "domain": domain, "uid": uid, "nickname": nickname,
    }}


def persist_account(acc: dict) -> dict:
    """授权成功后把 WorkBuddy 账号写入 vault 凭据文件与 platform.json。

    同一账号重新授权时：复用该账号已有账号行的 id 与 vault 文件名（覆盖写回），
    不再另写 `{uid}.json` 追加一个新账号行；若发现历史遗留重复行则顺手合并。
    """
    ps = core("platform_state")
    settings = core("config").settings
    accounts = core("accounts")
    now = int(time.time() * 1000)
    uid = str(acc.get("uid") or acc.get("accountId") or "")
    nickname = str(acc.get("nickname") or acc.get("account") or uid)
    exp_ms = int(acc.get("expiresAtMs") or 0)
    exp_sec = int(exp_ms / 1000) if exp_ms > 10 ** 12 else exp_ms

    def _same(a):
        return (str(a.get("accountId") or "") == uid) or (bool(nickname) and str(a.get("account") or "") == nickname)

    data_now = ps.get_platform()
    rows = [a for a in accounts.accounts_for_platform(data_now, "WorkBuddy") if isinstance(a, dict) and _same(a)]
    # 选文件名：优先沿用已有账号行绑定的 vault 文件（覆盖原文件），否则用 uid.json
    fname = f"{uid}.json"
    if rows:
        old_file = str(rows[0].get("file") or "")
        base = os.path.basename(old_file)
        if old_file.startswith("workbuddy-vault/cn/") and base.endswith(".json"):
            fname = base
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
    doc = {"version": 1, "accountId": uid, "refreshedAtMs": now,
           "auth": {"accessToken": access_tok,
                    "refreshToken": "" if stored else refresh_tok,
                    "expiresAt": exp_sec, "domain": domain},
           "account": {"uid": uid, "nickname": nickname}}
    # 重授权时保留已采集的设备身份（deviceIdentity）：它是官方客户端/采集端写进来的
    # 真值，不是随授权刷新能重新生成的东西；丢了就等于这个账号变成「陌生人」。
    _vault_file = os.path.join(vdir, fname)
    if os.path.isfile(_vault_file):
        try:
            _old = json.load(open(_vault_file, encoding="utf-8"))
            if isinstance(_old.get("deviceIdentity"), dict) and _old["deviceIdentity"]:
                doc["deviceIdentity"] = _old["deviceIdentity"]
        except Exception as exc:
            _log_error("workbuddy_login_keep_device_identity_failed", exc, uid=uid)
    with open(_vault_file, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False)
    file_rel = f"workbuddy-vault/cn/{fname}"
    aid = hashlib.sha256(f"WorkBuddy:{uid}/{nickname}/{file_rel}".encode()).hexdigest()
    entry = {"id": aid, "platform": "WorkBuddy", "account": nickname, "accountId": uid, "file": file_rel,
             "present": True, "enabled": True, "healthy": True, "status": "active",
             "refreshable": True, "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
             "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
             "checkin": {"enabled": True, "intervalMs": 0, "lastRunAt": None, "lastStatus": "never", "lastError": ""}}
    if exp_ms:
        entry["expiresAtMs"] = exp_ms

    kept: dict = {}

    def _mut(data):
        # 账号查找走核心 accounts 模块（ARCHITECTURE 第五节：不得内联遍历 accounts）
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
