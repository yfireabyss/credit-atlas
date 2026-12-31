"""插件管理、UI 插件模块与热重载路由。"""
from __future__ import annotations

from fastapi import APIRouter, Request
import os
import re
import json
from pathlib import Path

from ..api_deps import _require_admin, _require_auth, _body, _err, _json, _not_implemented
from ..config import settings
from fastapi.responses import PlainTextResponse
from .. import plugin_runtime

router = APIRouter()


def _plugin_manifest(plugin_id: str) -> dict | None:
    result = plugin_runtime.PLUGIN_RESULT
    for m in (result.get("manifests") or []):
        if m.get("id") == plugin_id:
            return m
    return None


def _plugin_source_files(plugin_id: str) -> dict:
    """读取插件源码（用户安装目录优先，其次内置目录）与 UI 模块路径。"""
    out = {"code": "", "uiCode": "", "file": "", "builtin": False, "installed": False, "hasUi": False}
    if plugin_runtime.PLUGIN_MANAGER is None:
        return out
    item = plugin_runtime.PLUGIN_MANAGER.find_plugin_file(plugin_id)
    if item:
        out["file"] = str(item["file"])
        out["builtin"] = bool(item.get("builtin"))
        out["installed"] = not bool(item.get("builtin"))
        try:
            out["code"] = Path(item["file"]).read_text(encoding="utf-8")
        except Exception:
            out["code"] = ""
    ui_path = plugin_runtime.PLUGIN_MANAGER.ui_module_path(plugin_id)
    if ui_path:
        out["hasUi"] = True
        try:
            out["uiCode"] = Path(ui_path).read_text(encoding="utf-8")
        except Exception:
            out["uiCode"] = ""
    return out


@router.get("/api/plugins")
@router.get("/v1/api/plugins")
async def api_plugins_list(request: Request):
    _, err = _require_auth(request)
    if err:
        return err
    result = plugin_runtime.reload_plugins(force=False) if plugin_runtime.PLUGIN_MANAGER else plugin_runtime.PLUGIN_RESULT
    return {"routes": sorted((result.get("routes") or {}).keys()),
            "plugins": result.get("manifests") or [],
            "errors": result.get("errors") or {},
            "errorDetails": result.get("errorDetails") or {},
            "quarantined": result.get("quarantined") or {},
            "summary": result.get("summary") or {},
            "slots": result.get("slots") or []}


@router.get("/api/ui/plugins")
@router.get("/v1/api/ui/plugins")
async def api_ui_plugins(request: Request):
    _, err = _require_auth(request)
    if err:
        return err
    result = plugin_runtime.reload_plugins(force=False) if plugin_runtime.PLUGIN_MANAGER else plugin_runtime.PLUGIN_RESULT
    return {"plugins": [{"id": m["id"], **(m.get("ui") or {})}
                        for m in (result.get("manifests") or []) if m.get("enabled", True) and (m.get("ui") or {}).get("module")]}


@router.get("/api/ui/plugins/{plugin_id}/module")
@router.get("/v1/api/ui/plugins/{plugin_id}/module")
async def api_ui_plugin_module(plugin_id: str):
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", plugin_id):
        return _err("插件 ID 非法", 400)
    path = plugin_runtime.PLUGIN_MANAGER.ui_module_path(plugin_id) if plugin_runtime.PLUGIN_MANAGER else None
    if not path:
        src = plugin_runtime.find_ui_module(plugin_id)
        if not src:
            return _err("UI 插件模块不存在", 404)
    else:
        try:
            src = Path(path).read_text(encoding="utf-8")
        except Exception:
            return _err("UI 插件模块不存在", 404)
    return PlainTextResponse(src, media_type="text/javascript; charset=utf-8", headers={"cache-control": "no-store"})


@router.post("/api/plugins")
@router.post("/v1/api/plugins")
async def api_plugins_install(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    if plugin_runtime.PLUGIN_MANAGER is None:
        return _not_implemented("plugin_manager")
    body = await _body(request)
    pid = str(body.get("id") or "").strip()
    code = str(body.get("code") or "")
    if not pid or not code:
        return _err("缺少插件 id 或 code", 400)
    result = plugin_runtime.PLUGIN_MANAGER.install(pid, code, body.get("ui_code") or body.get("uiCode"))
    if result.get("ok"):
        plugin_runtime.reload_plugins(force=True)
        plugin_runtime.register_plugin_routes(request.app)
    return _json(result, 200 if result.get("ok") else 400)


@router.get("/api/plugins/{plugin_id}/detail")
@router.get("/v1/api/plugins/{plugin_id}/detail")
async def api_plugin_detail(plugin_id: str, request: Request):
    """读取单个插件：清单 + 配置 + 源码（用户安装或内置），供前端编辑/查看。"""
    _, err = _require_admin(request)
    if err:
        return err
    if plugin_runtime.PLUGIN_MANAGER is None:
        return _not_implemented("plugin_manager")
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", plugin_id):
        return _err("插件 ID 非法", 400)
    plugin_runtime.reload_plugins(force=False)
    manifest = _plugin_manifest(plugin_id)
    src = _plugin_source_files(plugin_id)
    if manifest is None and not src["file"]:
        return _err("插件不存在", 404)
    schema = (manifest or {}).get("configSchema")
    cfg = plugin_runtime.PLUGIN_MANAGER.config_store.get(plugin_id, schema if isinstance(schema, dict) else None)
    return {"ok": True, "id": plugin_id, "plugin": manifest or {},
            "enabled": not plugin_runtime.PLUGIN_MANAGER.is_disabled(plugin_id),
            "config": cfg, "configSchema": schema,
            "code": src["code"], "uiCode": src["uiCode"], "hasUi": src["hasUi"],
            "installed": src["installed"], "builtin": src["builtin"], "file": src["file"]}


@router.get("/api/plugins/{plugin_id}/config")
@router.get("/v1/api/plugins/{plugin_id}/config")
async def api_plugin_config_get(plugin_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    if plugin_runtime.PLUGIN_MANAGER is None:
        return _not_implemented("plugin_manager")
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", plugin_id):
        return _err("插件 ID 非法", 400)
    plugin_runtime.reload_plugins(force=False)
    manifest = _plugin_manifest(plugin_id)
    if manifest is None:
        return _err("插件不存在", 404)
    schema = manifest.get("configSchema")
    cfg = plugin_runtime.PLUGIN_MANAGER.config_store.get(plugin_id, schema if isinstance(schema, dict) else None)
    return {"ok": True, "id": plugin_id, "config": cfg, "configSchema": schema}


@router.put("/api/plugins/{plugin_id}")
@router.put("/v1/api/plugins/{plugin_id}")
@router.patch("/api/plugins/{plugin_id}")
@router.patch("/v1/api/plugins/{plugin_id}")
async def api_plugin_update(plugin_id: str, request: Request):
    """更新已安装插件的代码/UI 代码（内置只读插件返回 400，可先用同 ID 安装覆盖副本）。"""
    _, err = _require_admin(request)
    if err:
        return err
    if plugin_runtime.PLUGIN_MANAGER is None:
        return _not_implemented("plugin_manager")
    body = await _body(request)
    code = body.get("code") if "code" in body else None
    ui_code = body.get("uiCode") if "uiCode" in body else (body.get("ui_code") if "ui_code" in body else None)
    if code is None and ui_code is None:
        return _err("缺少要更新的内容：code 或 uiCode", 400)
    result = plugin_runtime.PLUGIN_MANAGER.update(plugin_id, code, ui_code)
    if result.get("ok"):
        plugin_runtime.reload_plugins(force=True)
        plugin_runtime.register_plugin_routes(request.app)
    return _json(result, 200 if result.get("ok") else 400)


@router.post("/api/plugins/{plugin_id}/enable")
@router.post("/v1/api/plugins/{plugin_id}/enable")
@router.post("/api/plugins/{plugin_id}/disable")
@router.post("/v1/api/plugins/{plugin_id}/disable")
async def api_plugin_enable(plugin_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    if plugin_runtime.PLUGIN_MANAGER is None:
        return _not_implemented("plugin_manager")
    enabled = request.url.path.rsplit("/", 1)[-1] == "enable"
    result = plugin_runtime.PLUGIN_MANAGER.set_enabled(plugin_id, enabled)
    if result.get("ok"):
        plugin_runtime.reload_plugins(force=True)
        plugin_runtime.register_plugin_routes(request.app)
    return _json(result, 200 if result.get("ok") else 400)


@router.put("/api/plugins/{plugin_id}/config")
@router.put("/v1/api/plugins/{plugin_id}/config")
async def api_plugin_config(plugin_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    if plugin_runtime.PLUGIN_MANAGER is None:
        return _not_implemented("plugin_manager")
    body = await _body(request)
    plugin_runtime.reload_plugins(force=False)
    manifest = _plugin_manifest(plugin_id)
    schema = (manifest or {}).get("configSchema") if manifest else None
    result = plugin_runtime.PLUGIN_MANAGER.config_store.set(plugin_id, schema if isinstance(schema, dict) else None,
                                             body.get("config") or {})
    if result.get("ok"):
        plugin_runtime.reload_plugins(force=True)
        plugin_runtime.register_plugin_routes(request.app)
    return _json(result, 200 if result.get("ok") else 400)


@router.delete("/api/plugins/{plugin_id}")
@router.delete("/v1/api/plugins/{plugin_id}")
async def api_plugin_uninstall(plugin_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    if plugin_runtime.PLUGIN_MANAGER is None:
        return _not_implemented("plugin_manager")
    result = plugin_runtime.PLUGIN_MANAGER.uninstall(plugin_id)
    if result.get("code") == "plugin_protected":
        return _json(result, 409)
    if result.get("ok"):
        plugin_runtime.reload_plugins(force=True)
        plugin_runtime.register_plugin_routes(request.app)
    return _json(result, 200 if result.get("ok") else 400)


@router.get("/api/hot-reload/status")
@router.get("/v1/api/hot-reload/status")
async def api_hot_reload_status(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    state = dict(plugin_runtime.HOT_RELOAD_STATE)
    try:
        from .. import data_paths
        p = str(data_paths.resolve("hot-reload.json"))
        if os.path.exists(p):
            state.update(json.loads(Path(p).read_text(encoding="utf-8")))
    except Exception:
        pass
    state.update({"enabled": plugin_runtime.HOT_RELOAD_STATE["enabled"], "mode": "local",
                  "sourceDir": os.getenv("HOT_RELOAD_SOURCE_DIR", ""),
                  "watchFiles": ["lib/console.js", "lib/i18n.js"],
                  "intervalMs": settings.hot_reload_interval_ms})
    return state


@router.post("/api/hot-reload/apply")
@router.post("/v1/api/hot-reload/apply")
async def api_hot_reload_apply(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    result = plugin_runtime.reload_plugins(force=not body.get("dryRun"))
    return {"ok": True, "dryRun": bool(body.get("dryRun")),
            "plugins": len(result.get("manifests") or []), "errors": result.get("errors") or {},
            "errorDetails": result.get("errorDetails") or {},
            "quarantined": result.get("quarantined") or {},
            "summary": result.get("summary") or {},
            "intervalMs": settings.hot_reload_interval_ms}

