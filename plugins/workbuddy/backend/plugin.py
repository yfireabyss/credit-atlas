"""WorkBuddy 供应商插件（Python 契约 v1）。

- 供应商声明（capabilities 含 provider）：进入 /api/platform/providers 的供应商清单；
- 状态路由 GET /api/plugins/workbuddy：插件清单测试要求，只读、不输出任何凭据明文；
- 账号摘要 GET /api/plugins/workbuddy/accounts：账号池脱敏快照（不含 token / masked）；
- 凭据：data/credentials/workbuddy-vault/cn/*.json（由本插件 workbuddy_impl/direct.py 读取）；
- 供应商实现：workbuddy_impl/*（转发/登录/签到/探测/费率/免费窗口/搜索）通过 ctx.register_provider 注册到核心 provider_hub；
- 直连测试路由：POST /api/platform/workbuddy/direct/test 由本插件注册。
"""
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
    from workbuddy_impl._core import core
    return core("platform_state")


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
    import importlib
    from workbuddy_impl import (relay as relay_mod, login as login_mod, credential as credential_mod,
                                checkin as checkin_mod, probe as probe_mod, rates as rates_mod,
                                search as search_mod, free_quota as free_quota_mod, collect as collect_mod,
                                refresh as refresh_mod, direct_test)
    from workbuddy_impl import growth as growth_mod, direct as direct_mod, busy as busy_mod, media as media_mod
    from workbuddy_impl import pool_sync as pool_sync_mod
    from workbuddy_impl import tokens as tokens_mod
    from workbuddy_impl import token_store as token_store_mod
    # 热重载时 sys.modules 会缓存子模块，必须对**所有**被改过的子模块强制 reload，
    # 否则线上跑的还是旧代码（本项目曾因漏 reload login_mod 导致 persist_account 修复不生效）。
    # 顺序：先底层协议模块，再依赖它的模块（同 trae/minimax 做法）。
    token_store_mod = importlib.reload(token_store_mod)
    direct_mod = importlib.reload(direct_mod)
    login_mod = importlib.reload(login_mod)
    relay_mod = importlib.reload(relay_mod)
    credential_mod = importlib.reload(credential_mod)
    checkin_mod = importlib.reload(checkin_mod)
    probe_mod = importlib.reload(probe_mod)
    rates_mod = importlib.reload(rates_mod)
    search_mod = importlib.reload(search_mod)
    free_quota_mod = importlib.reload(free_quota_mod)
    collect_mod = importlib.reload(collect_mod)
    refresh_mod = importlib.reload(refresh_mod)
    growth_mod = importlib.reload(growth_mod)
    busy_mod = importlib.reload(busy_mod)
    media_mod = importlib.reload(media_mod)
    pool_sync_mod = importlib.reload(pool_sync_mod)
    tokens_mod = importlib.reload(tokens_mod)
    register_route = _get(ctx, "register_route")
    auth = _get(ctx, "auth") or _get(ctx, "security")
    def _log_error(event, exc=None, **context):
        try:
            from workbuddy_impl._core import core as _core
            _core("error_log").error(event, exc, component="workbuddy", plugin_id="workbuddy",
                                     origin="plugin", **context)
        except Exception:
            pass

    ps = None
    try:
        ps = _platform_module()
    except Exception as exc:
        _log_error("workbuddy_platform_module_failed", exc)
        ps = None

    def _data():
        try:
            return ps.get_platform() if ps is not None else {}
        except Exception as exc:
            _log_error("workbuddy_platform_read_failed", exc)
            return {}

    def _wb_accounts(data):
        from workbuddy_impl._core import core as _core_fn
        return _core_fn("accounts").accounts_for_platform(data, "WorkBuddy")

    def _wb_models(data):
        models = data.get("models") or {}
        entries = models.get("entries", []) if isinstance(models, dict) else (models if isinstance(models, list) else [])
        return [e for e in entries if isinstance(e, dict)
                and "workbuddy" in (e.get("bindings") or {})]

    def status(request):
        try:
            return _status_impl(request)
        except Exception as exc:
            from workbuddy_impl._core import core as _core
            _core("error_log").error("plugin_handler_failed", exc, component="workbuddy", plugin_id="workbuddy",
                                     origin="plugin", path=request.url.path)
            raise

    def _status_impl(request):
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
        try:
            return _accounts_view_impl(request)
        except Exception as exc:
            from workbuddy_impl._core import core as _core
            _core("error_log").error("plugin_handler_failed", exc, component="workbuddy", plugin_id="workbuddy",
                                     origin="plugin", path=getattr(request, "url", ""))
            raise

    def _accounts_view_impl(request):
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

    async def direct_test_route(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        try:
            body = await request.json()
        except Exception:
            body = None
        return await direct_test.direct_test(body or {})

    def _doc_for(account_id: str):
        """按账号记录 id / accountId(uid) 解析 vault 凭据文档；找不到返回 None。"""
        aid = str(account_id or "").strip()
        if not aid:
            return None
        from workbuddy_impl._core import core as _core_fn
        acc = _core_fn("accounts").find_account(_data(), aid)
        uid = str((acc or {}).get("accountId") or aid)
        try:
            settings = _core_cfg().settings
        except Exception:
            settings = None
        found = direct_mod.read_vault_document(getattr(settings, "cred_dir", ""), uid)
        return found["doc"] if found else None

    def _core_cfg():
        try:
            from workbuddy_impl._core import core as _core_fn
            return _core_fn("config")
        except Exception as exc:
            _log_error("workbuddy_config_module_failed", exc)
            return None

    async def growth_summary_route(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        q = getattr(request, "query_params", None) or {}
        account_id = str(q.get("accountId") or q.get("id") or "")
        if not account_id:
            wb = _wb_accounts(_data())
            accs = [a for a in wb if a.get("healthy") or a.get("status") == "active"]
            if accs:
                account_id = str(accs[0].get("id"))
        doc = _doc_for(account_id)
        if doc is None:
            return {"ok": False, "error": "找不到 WorkBuddy 账号凭据", "accountId": account_id}
        out = await growth_mod.growth_summary(doc)
        out["accountId"] = account_id
        return out

    async def growth_action_route(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        body = await _maybe_json(request)
        account_id = str(body.get("accountId") or "")
        doc = _doc_for(account_id)
        if doc is None:
            return {"ok": False, "error": "找不到 WorkBuddy 账号凭据", "accountId": account_id}
        action = str(body.get("action") or "")
        if action == "accept":
            return await growth_mod.accept_tasks(doc, body.get("taskCodes") or body.get("task_codes") or [])
        if action == "claim":
            return await growth_mod.claim_task(doc, str(body.get("taskCode") or body.get("task_code") or ""))
        if action == "redeem":
            return await growth_mod.redeem_tier(doc, str(body.get("tier") or ""))
        if action == "lottery":
            return await growth_mod.lottery_draw(doc)
        if action == "travel":
            return await growth_mod.travel_action(doc, str(body.get("op") or "depart"))
        if action == "heatmap":
            return await growth_mod.heatmap(doc)
        return {"ok": False, "error": f"未知 action: {action}"}

    async def growth_travel_status_route(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        q = getattr(request, "query_params", None) or {}
        account_id = str(q.get("accountId") or q.get("id") or "")
        doc = _doc_for(account_id)
        if doc is None:
            return {"ok": False, "error": "找不到 WorkBuddy 账号凭据", "accountId": account_id}
        return await growth_mod.travel_status(doc)

    async def busy_route(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        body = await _maybe_json(request)
        doc = _doc_for(str(body.get("accountId") or ""))
        if doc is None:
            return {"ok": False, "error": "找不到 WorkBuddy 账号凭据"}
        return await busy_mod.busy_levels(doc, body.get("models") or [])

    async def media_route(request):
        """图片/视频生成：action=image|edit|video-submit|video-poll。会消耗账号积分。"""
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        body = await _maybe_json(request)
        doc = _doc_for(str(body.get("accountId") or ""))
        if doc is None:
            return {"ok": False, "error": "找不到 WorkBuddy 账号凭据"}
        action = str(body.get("action") or "")
        if action == "image":
            return await media_mod.generate_image(doc, str(body.get("model") or ""), str(body.get("prompt") or ""),
                                                  body.get("size"), body.get("n"))
        if action == "edit":
            return await media_mod.edit_image(doc, str(body.get("model") or ""), str(body.get("prompt") or ""),
                                              body.get("images") or [], body.get("size"), body.get("n"))
        if action == "video-submit":
            return await media_mod.submit_video(doc, media_mod.build_video_body(
                str(body.get("prompt") or ""), str(body.get("model") or ""), int(body.get("seconds") or 5),
                str(body.get("resolution") or "768P"), body.get("aspectRatio"),
                body.get("image"), body.get("lastImage"), str(body.get("negativePrompt") or ""),
                body.get("enableAudio", True) is not False))
        if action == "video-poll":
            return await media_mod.poll_video(doc, str(body.get("taskId") or ""))
        return {"ok": False, "error": f"未知 action: {action}"}

    async def _maybe_json(request):
        try:
            j = await request.json()
            return j if isinstance(j, dict) else {}
        except Exception:
            return {}

    if callable(register_route):
        register_route("GET", "/api/plugins/workbuddy", status)
        register_route("GET", "/api/plugins/workbuddy/accounts", accounts_view)
        register_route("GET", "/api/plugins/workbuddy/growth", growth_summary_route)
        register_route("POST", "/api/plugins/workbuddy/growth", growth_action_route)
        register_route("GET", "/api/plugins/workbuddy/growth/travel", growth_travel_status_route)
        register_route("POST", "/api/plugins/workbuddy/busy", busy_route)
        register_route("POST", "/api/plugins/workbuddy/media", media_route)
        register_route("POST", "/api/platform/workbuddy/direct/test", direct_test_route)
        register_route("POST", "/v1/api/platform/workbuddy/direct/test", direct_test_route)

    # WB 设备身份（插件自有机制）：每台机器一个盐（.workbuddy-device.json），
    # 每个账号按 uid 派生出独立的 machine/session 设备码。核心不感知这套机制，
    # 只在需要账号行设备码时调用本 hook。
    def _wb_device_identity(acc):
        try:
            from workbuddy_impl import headers as _hd
            settings = _core_cfg().settings
            salt = _hd.ensure_salt(getattr(settings, "cred_dir", "") or "",
                                   getattr(settings, "data_dir", "") or "")
            uid = str((acc or {}).get("accountId") or "")
            if not salt or not uid:
                return {}
            return _hd.device_identity_pair(uid, salt)
        except Exception as exc:
            _log_error("workbuddy_device_identity_failed", exc)
            return {}

    # 把 WorkBuddy 平台能力注册到核心 provider_hub：核心只保留通用调度/调度循环
    hooks = {
        "platform": "WorkBuddy",
        "tag": "wb",
        "prepare_account": relay_mod.prepare_account,
        "stream_attempt": relay_mod.stream_attempt,
        "complete_attempt": relay_mod.complete_attempt,
        "on_success": relay_mod.on_success,
        "on_rate_limit": relay_mod.on_rate_limit,
        "login_start": login_mod.start_workbuddy_login,
        "login_poll": login_mod.poll_workbuddy,
        "persist_account": login_mod.persist_account,
        "save_device_identity": direct_mod.save_device_identity,
        "device_identity": _wb_device_identity,
        "save_credential": credential_mod.save_manual_credential,
        "cleanup_credentials": credential_mod.cleanup_vault_credentials,
        "identity_keys": lambda acc: [str((acc.get("device") or {}).get("sourceMachineId") or ""), str((acc.get("device") or {}).get("machineId") or "")],
        "checkin": checkin_mod.checkin_workbuddy,
        "probe": probe_mod.probe_workbuddy,
        "probe_model": probe_mod.probe_workbuddy_model,
        "refresh": refresh_mod.refresh_workbuddy,
        "fetch_rates": rates_mod.fetch_workbuddy_rates,
        "collect_usage": collect_mod.collect_usage,
        "collect_balances": collect_mod.collect_balances,
        "search": search_mod.search_workbuddy,
        "search_status": search_mod.search_status,
        "free_quota_tick": free_quota_mod.free_quota_tick,
        "tick": free_quota_mod.free_quota_tick,
        "count_tokens": tokens_mod.count_tokens,
        "direct_test": direct_test.direct_test,
    }
    # vault → 账号池同步：容器内凭据来自宿主 DSH vault，网关要挑得到账号行
    try:
        _svc = _get(ctx, "app_services") or {}
        _cfg = _svc.get("settings") or _get(ctx, "settings") or {}
        _cred_dir = str(getattr(_cfg, "cred_dir", "") or "")
        if _cred_dir:
            _sync = pool_sync_mod.sync_vault_accounts(_cred_dir)
            if not _sync.get("ok"):
                _log_error("workbuddy_vault_account_sync_failed", _sync.get("reason") or "")
    except Exception as exc:
        _log_error("workbuddy_vault_account_sync_failed", exc)

    reg = _get(ctx, "register_provider")
    hub = _get(ctx, "provider_hub")
    try:
        if callable(reg):
            reg("workbuddy", hooks)
        elif hub is not None and hasattr(hub, "register"):
            hub.register("workbuddy", hooks)
    except Exception as exc:
        try:
            from workbuddy_impl._core import core as _core
            _core("error_log").error("provider_register_failed", exc, component="workbuddy",
                                     plugin_id="workbuddy", origin="plugin")
        except Exception:
            pass
    return status


plugin = {
    "id": "workbuddy",
    "name": "WorkBuddy 供应商插件",
    "providerName": "WorkBuddy",
    "version": "1.1.0",
    "color": "#6ea8ff",
    "glyph": "WB",
    "tag": "wb",
    "apiVersion": 1,
    "description": "WorkBuddy 平台供应商：账号池、凭据 vault、授权登录、签到、免费配额窗口与直连转发。",
    "capabilities": ["provider", "credentials", "collectUsage", "collectBalances",
                     "checkin", "refresh", "login", "relay", "media"],
    # 模型目录：与宿主 DSH 的 dsh-connect-workbuddy 5.40.3 目录同源（regions.*.lastCatalog）。
    # 中转站据此把 workbuddy binding 写进 platform.json，/v1/models 与网关路由才有模型可用。
    "models": [
            {
                    "id": "fast-model",
                    "name": "快速",
                    "modelId": "fast-model",
                    "contextWindow": 300000,
                    "maxTokens": 48000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.15
            },
            {
                    "id": "balanced-model",
                    "name": "均衡",
                    "modelId": "balanced-model",
                    "contextWindow": 300000,
                    "maxTokens": 48000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.5
            },
            {
                    "id": "deep-model",
                    "name": "极致",
                    "modelId": "deep-model",
                    "contextWindow": 300000,
                    "maxTokens": 48000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 1.0
            },
            {
                    "id": "hy4std",
                    "name": "Hy4",
                    "modelId": "hy4std",
                    "contextWindow": 960000,
                    "maxTokens": 64000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.29
            },
            {
                    "id": "hy4.1-flash",
                    "name": "Hy4.1 flash",
                    "modelId": "hy4.1-flash",
                    "contextWindow": 960000,
                    "maxTokens": 64000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.0
            },
            {
                    "id": "hy4.1-flash-paid",
                    "name": "Hy4.1 flash",
                    "modelId": "hy4.1-flash-paid",
                    "contextWindow": 960000,
                    "maxTokens": 64000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.03
            },
            {
                    "id": "deepseek-v4.1-flash",
                    "name": "DeepSeek-V4.1-Flash",
                    "modelId": "deepseek-v4.1-flash",
                    "contextWindow": 1000000,
                    "maxTokens": 128000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.0
            },
            {
                    "id": "deepseek-v4.1-flash-paid",
                    "name": "Deepseek-V4.1-Flash",
                    "modelId": "deepseek-v4.1-flash-paid",
                    "contextWindow": 1000000,
                    "maxTokens": 393216,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.11
            },
            {
                    "id": "glm-5.3-flash",
                    "name": "GLM-5.3-Flash",
                    "modelId": "glm-5.3-flash",
                    "contextWindow": 1000000,
                    "maxTokens": 131072,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.0
            },
            {
                    "id": "glm-5.3-flash-paid",
                    "name": "GLM-5.3-Flash",
                    "modelId": "glm-5.3-flash-paid",
                    "contextWindow": 1000000,
                    "maxTokens": 131072,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.08
            },
            {
                    "id": "kimi-k3.2-flash",
                    "name": "Kimi-K3.2-Flash",
                    "modelId": "kimi-k3.2-flash",
                    "contextWindow": 1000000,
                    "maxTokens": 128000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.1
            },
            {
                    "id": "minimax-m4",
                    "name": "MiniMax-M4",
                    "modelId": "minimax-m4",
                    "contextWindow": 1000000,
                    "maxTokens": 128000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.35
            },
            {
                    "id": "qwen4-max",
                    "name": "Qwen4-Max",
                    "modelId": "qwen4-max",
                    "contextWindow": 1000000,
                    "maxTokens": 128000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.53
            },
            {
                    "id": "minimax-m4-highspeed",
                    "name": "MiniMax-M4-Highspeed",
                    "modelId": "minimax-m4-highspeed",
                    "contextWindow": 1000000,
                    "maxTokens": 128000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.7
            },
            {
                    "id": "glm-5.4",
                    "name": "GLM-5.4",
                    "modelId": "glm-5.4",
                    "contextWindow": 1000000,
                    "maxTokens": 32768,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.69
            },
            {
                    "id": "glm-5.3",
                    "name": "GLM-5.3",
                    "modelId": "glm-5.3",
                    "contextWindow": 1000000,
                    "maxTokens": 64000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.69
            },
            {
                    "id": "minimax-m3.1-flash",
                    "name": "MiniMax-M3.1-Flash",
                    "modelId": "minimax-m3.1-flash",
                    "contextWindow": 1000000,
                    "maxTokens": 128000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.08
            },
            {
                    "id": "kimi-k3.1-pro",
                    "name": "Kimi-K3.1-Pro",
                    "modelId": "kimi-k3.1-pro",
                    "contextWindow": 1000000,
                    "maxTokens": 32000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.97
            },
            {
                    "id": "kimi-k3-1",
                    "name": "Kimi-K3",
                    "modelId": "kimi-k3-1",
                    "contextWindow": 1000000,
                    "maxTokens": 32000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 1.62
            },
            {
                    "id": "kimi-k2.8-preview",
                    "name": "Kimi-K2.8-Preview",
                    "modelId": "kimi-k2.8-preview",
                    "contextWindow": 1000000,
                    "maxTokens": 64000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.77
            },
            {
                    "id": "deepseek-v4-pro",
                    "name": "DeepSeek-V4-Pro",
                    "modelId": "deepseek-v4-pro",
                    "contextWindow": 1000000,
                    "maxTokens": 128000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.51
            },
            {
                    "id": "step-5",
                    "name": "Step-5",
                    "modelId": "step-5",
                    "contextWindow": 1000000,
                    "maxTokens": 64000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.33
            },
            {
                    "id": "mimo-v2.6-pro",
                    "name": "Xiaomi MiMo-V2.6-Pro",
                    "modelId": "mimo-v2.6-pro",
                    "contextWindow": 1000000,
                    "maxTokens": 128000,
                    "input": [
                            "text",
                            "image"
                    ],
                    "output": [
                            "text"
                    ],
                    "tools": True,
                    "creditMultiplier": 0.13
            }
    ],
    "ui": {"region": True, "regionLabel": "WorkBuddy 区域", "authCode": False,
           "manualToken": True,
           "loginHint": "WorkBuddy 授权登录：中国大陆版（cn）用 WorkBuddy App 扫码确认；国际版（global）在网页完成登录。轮询到令牌后自动写入账号池，无需授权码。"},
    "configSchema": {
        "type": "object",
        "properties": {"region": {"type": "string", "enum": ["cn", "global"], "default": "cn"}},
        "additionalProperties": False,
    },
    "on_load": on_load,
}
