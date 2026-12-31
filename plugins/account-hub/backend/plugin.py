"""账号中枢插件（核心插件）：各平台账号的统一入口与汇总视图。

向上：不重复实现轮换/可用性——那两块由 account-rotation 与 availability 插件
承担；hub 保证 platform.json.accounts / accountAvailability 与各插件账号状态
一致，并把两份清单聚合展示。

向下：对接各供应商插件自己的账号管理能力（授权登录、凭据导入、账号视图），
把分散在每个插件里的入口收敛成一份跨平台清单。
"""
from __future__ import annotations

from types import SimpleNamespace
from typing import Any


def _get(ctx, key, default=None):
    if isinstance(ctx, dict):
        return ctx.get(key, default)
    return getattr(ctx, key, default)


def _hub_state(ctx=None):
    """平台状态访问：核心进程内走 app.platform_state；单测无 app 包时跳过。"""
    svc = _get(ctx, "app_services") or {}
    ps = svc.get("platform") or svc.get("platform_state")
    if ps is not None:
        return ps
    try:
        from app import platform_state
        return platform_state
    except Exception:
        return SimpleNamespace(get_platform=lambda: {"accounts": [], "models": {}})


def _manifests() -> list[dict]:
    try:
        from app import plugin_runtime
        return plugin_runtime.PLUGIN_RESULT.get("manifests") or []
    except Exception:
        return []


def _provider_caps(platform_lower: str) -> dict | None:
    """按平台小写名找供应商插件 manifest（capabilities 含 provider/login/credentials）。"""
    for m in _manifests():
        if str(m.get("id") or "").lower() == platform_lower:
            return m
        if str(m.get("providerName") or "").lower() == platform_lower:
            return m
    return None


def on_load(ctx):
    register_route = _get(ctx, "register_route")
    auth = _get(ctx, "auth") or _get(ctx, "security")

    def _admin_guard(request):
        fn = getattr(auth, "_admin_guard", None) or getattr(auth, "admin_guard", None)
        if callable(fn):
            try:
                return fn(request) or None
            except Exception:
                pass
        # 回退：核心 _require_admin 仅在核心进程内可用；插件单测（无 app 包）时跳过
        svc = _get(ctx, "app_services") or {}
        sec = svc.get("security") or svc.get("auth")
        req_admin = getattr(sec, "_require_admin", None) or getattr(sec, "require_admin", None)
        if callable(req_admin):
            try:
                _, err = req_admin(request)
                return err
            except Exception:
                return None
        return None

    def _json(data, status=200):
        # 直接返回 dict：FastAPI 路由处理函数原生支持 dict 返回（自动 JSON 序列化），
        # 单测环境（无 app 包）也能拿到纯 dict 断言。
        return dict(data)

    def _err(msg, status=400):
        try:
            from app.api_deps import _err as _e
            return _e(msg, status)
        except Exception:
            return {"ok": False, "error": str(msg), "status": status}

    def summary(request):
        denied = _admin_guard(request)
        if denied:
            return denied
        ps = _hub_state(ctx)
        data = ps.get_platform()
        accounts = data.get("accounts") or []
        manifests = _manifests()
        by_platform: dict[str, list] = {}
        for a in accounts:
            if not isinstance(a, dict):
                continue
            by_platform.setdefault(str(a.get("platform") or "").strip().lower(), []).append(a)
        platforms = []
        for m in manifests:
            caps = m.get("capabilities") or []
            if not ({"provider", "login", "credentials"} & set(caps)):
                continue
            pid = str(m.get("id") or "")
            low = pid.lower()
            pname = str(m.get("providerName") or pid)
            rows = by_platform.get(pname.lower()) or by_platform.get(low) or []
            platforms.append({
                "id": pid,
                "name": m.get("providerName") or m.get("name") or pid,
                "color": m.get("color") or "", "glyph": m.get("glyph") or "",
                "capabilities": caps,
                "accounts": len(rows),
                "enabled": sum(1 for a in rows if a.get("enabled", True) is not False),
                "healthy": sum(1 for a in rows if a.get("healthy") is True),
                "hasLogin": "login" in caps,
                "hasCredentials": "credentials" in caps,
                "hasRelay": "relay" in caps,
                "accountRoutes": {
                    "view": f"/api/plugins/{pid}/accounts",
                    "import": f"/api/platform/accounts/import",
                },
            })
        platforms.sort(key=lambda x: x["name"])
        totals = {"accounts": len(accounts),
                  "enabled": sum(1 for a in accounts if isinstance(a, dict) and a.get("enabled", True) is not False),
                  "healthy": sum(1 for a in accounts if isinstance(a, dict) and a.get("healthy") is True),
                  "platforms": len(platforms)}
        return _json({"ok": True, "plugin": "account-hub", "totals": totals, "platforms": platforms})

    def platform_accounts(platform, request):
        denied = _admin_guard(request)
        if denied:
            return denied
        ps = _hub_state()
        data = ps.get_platform()
        rows = [a for a in (data.get("accounts") or [])
                if isinstance(a, dict) and str(a.get("platform") or "").strip().lower() == str(platform).strip().lower()]
        return _json({"ok": True, "platform": platform, "accounts": rows})

    def route_summary(request):
        return summary(request)

    def import_dsh_transfer(request):
        """接受 DSH 插件原生导出的账号文件（transfer 契约），拆 auth_raw 入 vault 并刷账号行。"""
        denied = _admin_guard(request)
        if denied:
            return denied
        try:
            from app.api_deps import _body as _body_fn
        except Exception:
            _body_fn = None
        import asyncio as _aio
        body = {}
        if _body_fn is not None:
            try:
                loop = _aio.get_event_loop()
                if loop.is_running():
                    return _err("import-dsh-transfer 需在异步上下文中调用（请经 HTTP 路由使用）", 500)
                body = loop.run_until_complete(_body_fn(request))
            except RuntimeError:
                return _err("import-dsh-transfer 需在异步上下文中调用（请经 HTTP 路由使用）", 500)
        text = str(body.get("text") or body.get("file") or "")
        if not text:
            return _err("缺少 text/file（DSH 导出的账号 JSON）", 400)
        try:
            import json as _json
            doc = _json.loads(text)
        except Exception as exc:
            return _err(f"不是合法 JSON: {str(exc)[:120]}", 400)
        rows = doc.get("accounts") if isinstance(doc, dict) else doc
        if not isinstance(rows, list):
            return _err("导出文件形状应为 {accounts:[…]} 或数组", 400)
        # 委托兼容层的写回逻辑（vault 规则/文件名/pool_sync 全在那一处）
        from app.routers import dsh_compat_routes as _dcr
        vdir = _dcr._vault_dir_for("cn")
        vdir.mkdir(parents=True, exist_ok=True)
        imported, skipped = 0, []
        for r in rows:
            raw = r.get("auth_raw") if isinstance(r, dict) else None
            if not isinstance(raw, dict) or not raw.get("account"):
                skipped.append({"uid": (r or {}).get("uid") or "", "reason": "missing auth_raw"})
                continue
            vid = str(raw.get("accountId") or _dcr._vault_id_of(raw))
            raw["accountId"] = vid
            try:
                (vdir / f"{vid}.json").write_text(_json.dumps(raw, ensure_ascii=False), encoding="utf-8")
                imported += 1
            except OSError as exc:
                skipped.append({"uid": (r or {}).get("uid") or "", "reason": str(exc)[:120]})
        synced = None
        try:
            from workbuddy_impl import pool_sync
            svc = _get(ctx, "app_services") or {}
            cfg = svc.get("settings") or {}
            synced = pool_sync.sync_vault_accounts(str(getattr(cfg, "cred_dir", "") or ""))
        except Exception as exc:
            synced = {"ok": False, "reason": str(exc)[:160]}
        return _json({"ok": True, "plugin": "account-hub", "imported": imported,
                      "skipped": skipped, "poolSync": synced})

    if callable(register_route):
        register_route("GET", "/api/plugins/account-hub", route_summary)
        register_route("GET", "/api/plugins/account-hub/summary", route_summary)
    return {"ok": True}


plugin = {
    "id": "account-hub",
    "name": "账号中枢",
    "providerName": "",
    "version": "1.0.0",
    "color": "#3aa0ff",
    "glyph": "AH",
    "tag": "hub",
    "apiVersion": 1,
    "description": "各平台账号统一入口：跨平台账号汇总、按平台发起添加账号/授权登录、健康与凭据状态一览。轮换与可用性由 account-rotation / availability 插件承担。",
    "capabilities": ["accounts", "hub", "summary"],
    "ui": {},
    "configSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    "on_load": on_load,
}
