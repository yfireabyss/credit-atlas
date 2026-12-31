"""账号授权登录流程路由（浏览器授权/设备码）。"""
from __future__ import annotations

from fastapi import APIRouter, Request, Response
from ..api_deps import _require_admin, _body, _err, _json
from ..platform_state import get_platform, save_platform, update_platform
from .. import provider_hub
from ..accounts import find_account as _find_account
from .. import account_login as _account_login
from ..account_login import _persist_login_account, _probe_saved_account, _plugin_login_poll
from .. import account_probe as _account_probe
from ..checkins import checkin_after_grant
from ..accounts import grant_account_keys as _grant_account_keys

router = APIRouter()

_SENSITIVE_KEYS = ("refreshToken", "refresh_token", "accessToken", "access_token", "cookie", "cookies")


def _sanitize_login_result(result: dict) -> dict:
    """授权轮询响应脱敏：refreshToken/accessToken 已由插件加密入库，绝不返回给客户端。"""
    if not isinstance(result, dict):
        return result
    out = dict(result)
    acc = out.get("account")
    if isinstance(acc, dict):
        out["account"] = {k: v for k, v in acc.items() if k not in _SENSITIVE_KEYS}
    persisted = out.get("persisted")
    if isinstance(persisted, dict):
        out["persisted"] = {k: v for k, v in persisted.items() if k not in _SENSITIVE_KEYS}
    return out


def _fill_device_identity(platform: str, acct: dict) -> None:
    """授权/重新授权成功后，按平台插件的 device_identity hook 给账号行补设备身份。

    设备码机制因上游而异（WB: 本机盐+uid 派生；Trae: 桌面 storage/CLI 身份），
    核心不感知；没有 hook 或已有 device 时不改。
    """
    hook = provider_hub.get(platform) or {}
    fn = hook.get("device_identity")
    if not callable(fn):
        return
    data = get_platform()
    target = None
    tries = [str(acct.get("id") or "")]
    try:
        tries += list(_grant_account_keys(acct, platform) or [])
    except Exception:
        pass
    for hit in tries:
        if hit and (target := _find_account(data, hit)) is not None:
            break
    if target is None or target.get("device"):
        return
    try:
        ident = fn(target) or {}
    except Exception:
        return
    if not isinstance(ident, dict) or not ident.get("machineId"):
        return
    row_id = str(target.get("id") or target.get("accountId") or "")

    def _apply(d: dict) -> None:
        row = _find_account(d, row_id)
        if row is not None and not row.get("device"):
            row["device"] = {"mode": "derived", "machineId": ident.get("machineId"),
                             "sessionId": ident.get("sessionId") or "",
                             "sessionMode": "stable", "sessionSeed": "", "generation": 0}

    try:
        update_platform(_apply)
    except Exception:
        pass


@router.post("/api/platform/account-login/start")
@router.post("/v1/api/platform/account-login/start")
async def api_account_login_start(request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    platform = str(body.get("platform") or "").strip()
    hook = provider_hub.get(platform)
    if hook and callable(hook.get("login_start")):
        # 「手机号 + 密码」类平台（DeepSeek web 端）需要把表单参数带进插件钩子；
        # 其他平台仍按原来的「只传 region」契约调用，不受影响。
        phone = str(body.get("phone") or "").strip()
        password = str(body.get("password") or "")
        if phone or password:
            return await hook["login_start"]({
                "region": str(body.get("region") or "cn"),
                "phone": phone,
                "password": password,
                "code": str(body.get("code") or ""),
            })
        return await hook["login_start"](str(body.get("region") or "cn"))
    return {"ok": False, "error": f"平台 {platform or '(空)'} 暂不支持授权登录", "platform": platform}


@router.get("/api/platform/account-login/{login_id}")
@router.get("/v1/api/platform/account-login/{login_id}")
async def api_account_login_get(login_id: str, request: Request):
    _, err = _require_admin(request)
    if err: return err
    info = _account_login.get_login(login_id)
    if not info:
        for _plat, hook in provider_hub.all().items():
            fn = hook.get("login_get")
            if not callable(fn):
                continue
            try:
                hit = fn(login_id)
            except Exception:
                continue
            if isinstance(hit, dict) and hit.get("loginId"):
                info = hit
                break
    if not info:
        return {"ok": False, "loginId": login_id, "error": "登录会话不存在或已过期"}
    return {"ok": True, **info}


@router.post("/api/platform/account-login/{login_id}/poll")
@router.post("/v1/api/platform/account-login/{login_id}/poll")
async def api_account_login_poll(login_id: str, request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    if body.get("code"):
        sub = _account_login.submit_login_code(login_id, str(body.get("code")))
        if not sub.get("ok"):
            return {"state": "error", "error": sub.get("error") or "授权码提交失败"}
    result = await _account_login.poll_login(login_id)
    from_plugin = False
    if result.get("state") == "error" and "不存在" in str(result.get("error") or ""):
        plugin_result = await _plugin_login_poll(login_id)
        if plugin_result is not None:
            result = plugin_result
            from_plugin = True
    if result.get("state") == "done" and result.get("account"):
        acc = result["account"]
        if not from_plugin and not isinstance(result.get("persisted"), dict):
            info = _account_login.get_login(login_id) or {}
            platform = str(info.get("platform") or "")
            try:
                saved = _persist_login_account(platform, acc)
                result["account"] = {**acc, **saved}
            except Exception as exc:
                return {"state": "error", "error": f"授权成功但保存账号失败：{str(exc)[:120]}"}
        elif isinstance(result.get("persisted"), dict):
            # 插件自己已经落库（MiniMax 的设备码流程就是这样）：把插件返回的真实账号行 id
            # 并回账号体。**核心不再落一次库**——重复落库会多出一条同账号的重复行
            # （MiniMax 曾出现过「授权后多出一条 MiniMax- 占位账号」）。
            # 否则下面的立即探测按旧 id 定位不到行，账号会停在「待检测」，
            # 直到下一轮后台巡检（默认 10 分钟）才自愈。
            result["account"] = {**acc, **result["persisted"]}
    if result.get("state") == "done" and result.get("account"):
        acct = result["account"]
        platform = str(acct.get("platform") or "")
        if not platform:
            info = _account_login.get_login(login_id) or {}
            platform = str(info.get("platform") or "")
        try:
            _fill_device_identity(platform, acct)
        except Exception:
            pass
        # 授权后的立即探活 / 立即签到：各有一个开关。
        # 为什么需要：授权完成的同一秒内，探活与签到会先后两次打同一个 billing 端点
        # （checkin 链路第一步就是再查一遍签到状态），随后真正的对话请求接上，
        # 在上游看来是一段「刚登录就连打」的序列。需要纯净对照（新号登录后先不发任何
        # 请求，直接对话）时，把这两项关掉即可。
        try:
            _st = get_platform().get("settings") or {}
        except Exception:
            _st = {}
        # 重新授权 = 新令牌 = 新机会：清掉该账号此前由**对话通道**写下的失效记录，
        # 让它重新参与轮换。若新令牌也立刻被拒，chat 路径会再写一条新的 chat 来源记录。
        try:
            from .. import availability as _av
            _av.clear_chat_auth_on_reauth(acct)
        except Exception:
            pass
        if _st.get("probeAfterGrantEnabled") is not False:
            try:
                probed = await _probe_saved_account(platform, acct)
            except Exception:
                probed = {}
            if probed:
                result["account"] = {**acct, **probed}
        # 授权（新增或重新授权）成功后立即签到一次。
        # 插件返回体可能只有 uid/nickname（WorkBuddy）或 userId/accountName（Trae）：
        # 先按这些字段定位刚落库的账号行，再执行签到，否则会静默跳过。
        if _st.get("checkinAfterGrantEnabled") is not False:
            try:
                hits = _grant_account_keys(acct, platform)
                ck = await checkin_after_grant(hits[0] if hits else "", platform)
                if ck:
                    result["checkin"] = {"ok": bool(ck.get("ok")), "results": ck.get("results") or []}
            except Exception:
                pass
    return _sanitize_login_result(result)


@router.post("/api/platform/account-login/{login_id}/cancel")
@router.post("/v1/api/platform/account-login/{login_id}/cancel")
async def api_account_login_cancel(login_id: str, request: Request):
    _, err = _require_admin(request)
    if err: return err
    return _account_login.cancel_login(login_id)


@router.post("/api/platform/account-login/{login_id}/code")
@router.post("/v1/api/platform/account-login/{login_id}/code")
async def api_account_login_code(login_id: str, request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    return _account_login.submit_login_code(login_id, str(body.get("code") or ""))
