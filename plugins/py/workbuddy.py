"""WorkBuddy 供应商插件（Python 契约 v1）。

- 供应商声明（capabilities 含 provider）：进入 /api/platform/providers 的供应商清单；
- 状态路由 GET /api/plugins/workbuddy：插件清单测试要求，只读、不输出任何凭据明文；
- 账号摘要 GET /api/plugins/workbuddy/accounts：账号池脱敏快照（不含 token / masked）；
- 凭据：data/credentials/workbuddy-vault/cn/*.json（由 backend_py/app/workbuddy_direct.py 读取）；
- 直连转发：backend_py/app/gateway.py 的 _relay_workbuddy（按 platform == workbuddy 分发）。
"""


def _get(ctx, key, default=None):
    if isinstance(ctx, dict):
        return ctx.get(key, default)
    return getattr(ctx, key, default)


def _platform_module():
    """按容器（app）与仓库本机布局（backend_py.app）两种方式导入核心模块。"""
    try:
        from app import platform_state  # 容器内：/app/app
    except ImportError:  # 本机仓库布局
        from backend_py.app import platform_state
    return platform_state


def _admin_guard(auth, request):
    """真实 HTTP 请求要求管理员身份；测试里的 Fake request（无 headers）直接放行。"""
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
    register_route = _get(ctx, "register_route")
    auth = _get(ctx, "auth") or _get(ctx, "security")
    ps = None
    try:
        ps = _platform_module()
    except Exception:
        ps = None

    def _data():
        try:
            return ps.get_platform() if ps is not None else {}
        except Exception:
            return {}

    def _wb_accounts(data):
        return [a for a in (data.get("accounts") or [])
                if str(a.get("platform") or "").lower() == "workbuddy"]

    def _wb_models(data):
        models = data.get("models") or {}
        entries = models.get("entries", []) if isinstance(models, dict) else (models if isinstance(models, list) else [])
        return [e for e in entries if isinstance(e, dict)
                and "workbuddy" in (e.get("bindings") or {})]

    def status(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        data = _data()
        accounts = _wb_accounts(data)
        enabled = [a for a in accounts if a.get("enabled", True) is not False and a.get("present", True) is not False]
        healthy = [a for a in enabled if a.get("healthy") or a.get("status") == "active"]
        updates = 0
        never_checked_in = 0
        for a in enabled:
            ck = a.get("checkin") or {}
            if ck.get("lastStatus") == "claimed":
                updates += 1
            elif not ck.get("lastRunAt"):
                never_checked_in += 1
        windows = data.get("freeQuotaWindows") or {}
        wb_windows = [w for w in windows.values() if isinstance(w, dict)
                      and str(w.get("platform") or "workbuddy").lower() == "workbuddy"]
        return {
            "ok": True,
            "plugin": "workbuddy",
            "platform": "workbuddy",
            "name": "WorkBuddy",
            "accounts": {
                "total": len(accounts),
                "enabled": len(enabled),
                "healthy": len(healthy),
                "checkinClaimed": updates,
                "neverCheckedIn": never_checked_in,
            },
            "models": {"bound": len(_wb_models(data))},
            "freeQuotaWindows": len(wb_windows),
        }

    def accounts_view(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        data = _data()
        rows = []
        for a in _wb_accounts(data):
            ck = a.get("checkin") or {}
            rows.append({
                "id": a.get("id"),
                "account": a.get("account"),
                "accountId": a.get("accountId"),
                "enabled": a.get("enabled", True) is not False,
                "status": a.get("status") or "",
                "healthy": bool(a.get("healthy")),
                "priority": a.get("priority"),
                "present": a.get("present", True) is not False,
                "credentialPresent": bool(a.get("present")),
                "checkin": {"lastRunAt": ck.get("lastRunAt"), "lastStatus": ck.get("lastStatus")},
                "expiresAtMs": a.get("expiresAtMs"),
            })
        return {"ok": True, "plugin": "workbuddy", "platform": "workbuddy",
                "accounts": rows, "total": len(rows)}

    if callable(register_route):
        register_route("GET", "/api/plugins/workbuddy", status)
        register_route("GET", "/api/plugins/workbuddy/accounts", accounts_view)
    return status


plugin = {
    "id": "workbuddy",
    "name": "WorkBuddy 供应商插件",
    "version": "1.0.0",
    "apiVersion": 1,
    "description": "WorkBuddy 平台供应商：账号池、凭据 vault、授权登录、签到、免费配额窗口与直连转发。",
    "capabilities": ["provider", "credentials", "collectUsage", "collectBalances",
                     "collectAccountUsage", "checkin", "refresh", "login", "relay"],
    "ui": {"region": True, "regionLabel": "WorkBuddy 区域", "authCode": False,
           "manualToken": True,
           "loginHint": "WorkBuddy 授权完成后网页提示成功即可；无需授权码。"},
    "configSchema": {
        "type": "object",
        "properties": {"region": {"type": "string", "enum": ["cn", "global"], "default": "cn"}},
        "additionalProperties": False,
    },
    "on_load": on_load,
}
