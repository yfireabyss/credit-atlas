"""Trae 供应商插件（Python 契约 v1）。

- 全部 Trae 平台能力由本插件提供：授权登录（PKCE 授权码）、签到、账号探测、费率刷新、
  协议级转发 attempt（核心 gateway 通用引擎负责并发/轮换/流式）；
- 凭据：data/credentials/.trae-auth.cn.json（由本插件 trae_impl/direct.py 读取）；
- 路由：GET /api/plugins/trae、GET /api/plugins/trae/accounts、GET /api/platform/trae/callback。
"""
from __future__ import annotations
import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)


def _get(ctx, key, default=None):
    if isinstance(ctx, dict):
        return ctx.get(key, default)
    return getattr(ctx, key, default)


def _platform_module():
    """取核心 platform_state（走插件白名单内的 _core.core，不直接 import app.*）。"""
    from trae_impl._core import core
    return core("platform_state")


def _admin_guard(auth, request):
    if auth is None or not hasattr(request, "headers"):
        return None
    try:
        ident = auth.identify(request)
    except Exception:
        ident = None
    if not ident:
        return {"ok": False, "error": "未授权：请登录或提供 API Key"}
    role = str(ident.get("role") or (ident.get("user") or {}).get("role") or "user").lower()
    if role not in ("admin", "superadmin"):
        return {"ok": False, "error": "需要管理员权限"}
    return None


def on_load(ctx):
    import importlib
    from trae_impl import (relay as relay_mod, login as login_mod, checkin as checkin_mod,
                           probe as probe_mod, rates as rates_mod, collect as collect_mod,
                           refresh as refresh_mod)
    # 插件热重载时 Python 会复用 sys.modules 里已缓存的子模块，直接 import 会拿到旧代码；
    # 这里按依赖顺序强制 reload（同 minimax.py 的做法），保证热重载真的作用到 trae_impl/*。
    import trae_impl.direct as _direct
    importlib.reload(_direct)          # 最底层：协议与加解密，其余模块都引用它
    relay_mod = importlib.reload(relay_mod)
    login_mod = importlib.reload(login_mod)
    checkin_mod = importlib.reload(checkin_mod)
    probe_mod = importlib.reload(probe_mod)
    rates_mod = importlib.reload(rates_mod)
    collect_mod = importlib.reload(collect_mod)
    refresh_mod = importlib.reload(refresh_mod)
    register_route = _get(ctx, "register_route")
    auth = _get(ctx, "auth") or _get(ctx, "security")
    try:
        ps = _platform_module()
    except Exception:
        ps = None

    def _data():
        try:
            return ps.get_platform() if ps is not None else {}
        except Exception:
            return {}

    def _accounts(data):
        from trae_impl._core import core as _core_fn
        return _core_fn("accounts").accounts_for_platform(data, "Trae")

    def status(request):
        try:
            return _status_impl(request)
        except Exception as exc:
            from trae_impl._core import core as _core
            _core("error_log").error("plugin_handler_failed", exc, component="trae", plugin_id="trae",
                                     origin="plugin", path=request.url.path)
            raise

    def _status_impl(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        data = _data()
        accounts = _accounts(data)
        enabled = [a for a in accounts if a.get("enabled", True) is not False and a.get("present", True) is not False]
        healthy = [a for a in enabled if a.get("healthy") or a.get("status") == "active"]
        return {"ok": True, "plugin": "trae", "platform": "trae", "name": "Trae",
                "accounts": {"total": len(accounts), "enabled": len(enabled), "healthy": len(healthy)}}

    def accounts_view(request):
        try:
            return _accounts_view_impl(request)
        except Exception as exc:
            from trae_impl._core import core as _core
            _core("error_log").error("plugin_handler_failed", exc, component="trae", plugin_id="trae",
                                     origin="plugin", path=getattr(getattr(request, "url", None), "path", ""))
            raise

    def _accounts_view_impl(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        data = _data()
        rows = []
        for a in _accounts(data):
            ck = a.get("checkin") or {}
            rows.append({"id": a.get("id"), "account": a.get("account"), "accountId": a.get("accountId"),
                         "enabled": a.get("enabled", True) is not False, "status": a.get("status") or "",
                         "healthy": bool(a.get("healthy")), "priority": a.get("priority"),
                         "present": a.get("present", True) is not False,
                         "checkin": {"lastRunAt": ck.get("lastRunAt"), "lastStatus": ck.get("lastStatus")},
                         "expiresAtMs": a.get("expiresAtMs")})
        return {"ok": True, "plugin": "trae", "platform": "trae", "accounts": rows, "total": len(rows)}

    def trae_callback(request):
        qp = getattr(request, "query_params", {}) or {}
        res = login_mod.accept_callback_query(dict(qp))
        ok = bool(res.get("ok"))
        msg = "授权成功，可关闭本页面，回到后台查看账号状态。" if ok else ("授权失败：" + str(res.get("error") or "未知错误"))
        html = ("<!doctype html><html><head><meta charset='utf-8'><title>Trae 授权</title></head>"
                "<body style='font-family:sans-serif;padding:48px'><h2>" + msg + "</h2></body></html>")
        try:
            from fastapi.responses import HTMLResponse
            return HTMLResponse(html, status_code=200 if ok else 400)
        except Exception:
            return {"ok": ok, **({"error": res.get("error")} if not ok else {"message": msg})}

    if callable(register_route):
        register_route("GET", "/api/plugins/trae", status)
        register_route("GET", "/api/plugins/trae/accounts", accounts_view)
        register_route("GET", "/api/platform/trae/callback", trae_callback)
        register_route("GET", "/v1/api/platform/trae/callback", trae_callback)

    def _trae_device_identity(acc):
        """Trae 设备身份：唯一链路 = identity.resolve_trae_identity()。

        与 DSH 原生 Trae 插件一致：桌面 storage.json（telemetry.machineId /
        iCubeAuthInfo://icube-dc:<id>）→ 没有则 CLI 身份（argv.json crash-reporter-id）。
        sessionId = 每账号签到设备号（16 位数字，DSH checkinDeviceIdOf 同式）。
        """
        try:
            uid = str((acc or {}).get("accountId") or (acc or {}).get("userId") or "")
            if not uid:
                return {}
            from trae_impl.identity import resolve_trae_identity, device_id_of, machine_id_of
            ident = resolve_trae_identity("cn")
            mid = machine_id_of(ident)
            if not mid:
                return {}
            return {"machineId": mid,
                    "sessionId": checkin_mod.derive_checkin_device_id(uid, {"userId": uid})}
        except Exception:
            return {}

    hooks = {
        "platform": "Trae",
        "device_identity": _trae_device_identity,
        "tag": "trae",
        "prepare_account": relay_mod.prepare_account,
        "stream_attempt": relay_mod.stream_attempt,
        "complete_attempt": relay_mod.complete_attempt,
        "login_start": login_mod.start_trae_login,
        "login_poll": login_mod.poll_trae,
        "login_submit_code": login_mod.submit_code,
        "login_callback": login_mod.accept_callback,
        "persist_account": login_mod.persist_account,
        "save_credential": login_mod.save_credential,
        "identity_keys": login_mod.identity_keys,
        "checkin": checkin_mod.checkin_trae,
        "probe": probe_mod.probe_trae,
        "probe_model": probe_mod.probe_trae_model,
        "refresh": refresh_mod.refresh_trae,
        "fetch_rates": rates_mod.fetch_trae_rates,
        "collect_usage": collect_mod.collect_usage,
        "collect_balances": collect_mod.collect_balances,
    }
    reg = _get(ctx, "register_provider")
    hub = _get(ctx, "provider_hub")
    try:
        if callable(reg):
            reg("trae", hooks)
        elif hub is not None and hasattr(hub, "register"):
            hub.register("trae", hooks)
    except Exception as exc:
        try:
            from trae_impl._core import core as _core
            _core("error_log").error("provider_register_failed", exc, component="trae",
                                     plugin_id="trae", origin="plugin")
        except Exception:
            pass
    return status


plugin = {
    "id": "trae",
    "name": "Trae 供应商插件",
    "providerName": "Trae",
    "version": "1.0.0",
    "color": "#3ddba8",
    "glyph": "TR",
    "tag": "trae",
    "apiVersion": 1,
    "description": "Trae 平台供应商：授权登录、凭据池、签到、探测、费率刷新与协议级转发 attempt。",
    "capabilities": ["provider", "credentials", "collectUsage", "collectBalances",
                     "checkin", "refresh", "login", "relay"],
    "ui": {"region": False, "authCode": True,
           "authCodeLabel": "Trae 授权码（授权码，或授权完成后的整条回调链接）：", "manualToken": True,
           "loginHint": "在授权页登录后点「登录并打开 TRAE」，浏览器会跳到打不开的 http://127.0.0.1:1/authorize 地址（正常现象）；把地址栏里整条链接复制粘贴到下方输入框，再点「我已完成授权」，后台自动换取令牌（10 分钟内有效）。"},
    "on_load": on_load,
}
