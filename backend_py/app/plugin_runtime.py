"""插件运行时状态与热重载（核心）。

- PLUGIN_MANAGER / PLUGIN_RESULT / HOT_RELOAD_STATE 由本模块持有；
  api.py 只 import 这些名字（PLUGIN_RESULT 始终是同一个 dict 对象，原地更新）。
- reload_plugins()：重新加载插件、同步模型、重挂插件路由。
- register_plugin_routes(application)：先摘掉上一次的插件路由再挂新的。
- dispatch_plugin_route(request, handler) / find_ui_module(plugin_id)。
"""
from __future__ import annotations

import inspect
import json
import os
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request

from .api_deps import _body, _err, _identify, CORS_METHODS
from .config import settings
from .db import db
from . import provider_hub

try:
    from . import security as _security
except ImportError:  # pragma: no cover
    _security = None

PLUGIN_MANAGER: Any = None
PLUGIN_RESULT: dict[str, Any] = {"routes": {}, "manifests": [], "errors": {}, "errorDetails": {}, "quarantined": {}, "summary": {}, "slots": []}
HOT_RELOAD_STATE: dict[str, Any] = {"enabled": True, "intervalMs": settings.hot_reload_interval_ms, "mode": "local"}
# FastAPI 应用实例（热重载时用来替换插件路由表）
APP: Any = None


async def dispatch_plugin_route(request: Request, handler: Any) -> Any:
    body = await _body(request) if request.method not in ("GET", "HEAD", "OPTIONS") else {}
    ctx = {"request": request, "req": request, "url": request.url, "body": body,
           "query": dict(request.query_params), "params": dict(request.path_params),
           "identity": _identify(request)}
    try:
        if callable(handler):
            arity = len(inspect.signature(handler).parameters)
            if arity == 0:
                result = handler()
            elif arity == 1:
                result = handler(request)
            else:
                result = handler(ctx, body)
        else:
            result = handler
        if hasattr(result, "__await__"):
            result = await result
        return result
    except Exception as exc:
        return _err(f"插件执行失败: {exc}", 500)


def find_ui_module(plugin_id: str) -> str | None:
    for base in (settings.user_plugin_dir, settings.plugin_dir, str(Path(settings.plugin_dir).parent)):
        for sub in ("ui", "../ui", "."):
            p = Path(base) / sub / f"{plugin_id}.js"
            try:
                if p.is_file() and p.stat().st_size > 0:
                    return p.read_text(encoding="utf-8")
            except Exception:
                continue
    return None


def make_plugin_endpoint(handler: Any):
    async def endpoint(request: Request) -> Any:
        return await dispatch_plugin_route(request, handler)
    return endpoint


def register_plugin_routes(application: FastAPI) -> None:
    """注册（或热更新）插件路由：必须先摘掉上一次挂载的插件路由再挂新的。"""
    routes = PLUGIN_RESULT.get("routes") or {}
    kept = []
    for r in list(application.router.routes):
        endpoint = getattr(r, "endpoint", None)
        if getattr(endpoint, "_credit_atlas_plugin_route", False):
            continue
        kept.append(r)
    application.router.routes = kept
    for key, handler in routes.items():
        try:
            parts = str(key).split(" ", 1)
            if len(parts) != 2:
                raise ValueError("路由键格式应为 METHOD /path")
            method, path = parts[0].upper(), parts[1]
            if method not in CORS_METHODS:
                continue
            endpoint = make_plugin_endpoint(handler)
            setattr(endpoint, "_credit_atlas_plugin_route", True)
            application.add_api_route(path, endpoint, methods=[method], include_in_schema=False)
        except Exception as exc:
            msg = f"route {key}: {str(exc)[:180]}"
            PLUGIN_RESULT.setdefault("errors", {})[str(key)] = msg
            try:
                from . import error_log as _el
                pid = str(key).split(" ", 1)[-1].strip("/").split("/")[0]
                _el.error("plugin_route_register_failed", exc, component="api", plugin_id=pid,
                          origin="plugin_load", route=key)
            except Exception:
                pass
            try:
                print(f"[plugins] ROUTE FAILED {msg}", flush=True)
            except Exception:
                pass


def reload_plugins(force: bool = True, app: Any = None) -> dict[str, Any]:
    global PLUGIN_MANAGER
    app = app if app is not None else APP
    if PLUGIN_MANAGER is None:
        return PLUGIN_RESULT
    try:
        from . import plugin_admin as _plugin_admin
        services_admin = _plugin_admin
    except Exception:
        services_admin = None
    services = {"db": db, "settings": settings, "auth": _security, "security": _security,
                "provider_hub": provider_hub, "plugin_admin": services_admin}
    try:
        from . import store as _store
        services["store"] = _store
    except ImportError:
        pass
    try:
        new_result = PLUGIN_MANAGER.load(app_services=services, force=force)
    except TypeError:
        new_result = PLUGIN_MANAGER.load()
    # 原地更新，保证 api.PLUGIN_RESULT 等外部别名指向同一个 dict 对象
    PLUGIN_RESULT.clear()
    PLUGIN_RESULT.update(new_result)
    try:
        from . import model_sync as _model_sync
        _model_sync.sync_plugin_models(PLUGIN_RESULT)
    except Exception:
        pass
    if app is not None:
        try:
            register_plugin_routes(app)
        except Exception:
            pass
    return PLUGIN_RESULT
