"""DSH 模型供应插件管理路由：桥接本机 DSH profile 与前端资产/API。"""
from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.responses import Response
import os

from ..api_deps import _require_admin, _require_auth, _body, _err, _json
from .. import dsh_bundle as _db

router = APIRouter()


def _safe_result(fn, *args, **kwargs):
    try:
        return _json(fn(*args, **kwargs), 200)
    except _db.DshBridgeError as exc:
        return _err(str(exc), exc.status)
    except Exception as exc:
        return _err(f"DSH 插件操作失败: {str(exc)[:200]}", 500)


@router.get("/api/dsh-plugins/status")
@router.get("/v1/api/dsh-plugins/status")
async def api_dsh_status(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    return _safe_result(_db.status)


@router.get("/api/dsh-plugins/catalog")
@router.get("/v1/api/dsh-plugins/catalog")
async def api_dsh_catalog(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    return _safe_result(_db.catalog)


@router.post("/api/dsh-plugins/install")
@router.post("/v1/api/dsh-plugins/install")
async def api_dsh_install(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    pid = str(body.get("id") or "").strip()
    if not pid:
        return _err("缺少插件 id", 400)
    return _safe_result(_db.install, pid, str(body.get("source") or ""),
                        str(body.get("ref") or ""), str(body.get("sha256") or ""))


@router.get("/api/dsh-plugins/{plugin_id}/detail")
@router.get("/v1/api/dsh-plugins/{plugin_id}/detail")
async def api_dsh_detail(plugin_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    return _safe_result(_db.detail, plugin_id)


@router.post("/api/dsh-plugins/{plugin_id}/enable")
@router.post("/v1/api/dsh-plugins/{plugin_id}/disable")
@router.post("/v1/api/dsh-plugins/{plugin_id}/update")
@router.post("/v1/api/dsh-plugins/{plugin_id}/reload")
@router.post("/v1/api/dsh-plugins/{plugin_id}/enable")
async def api_dsh_action(plugin_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    act = request.url.path.rsplit("/", 1)[-1]
    if act == "enable":
        return _safe_result(_db.enable, plugin_id)
    if act == "disable":
        return _safe_result(_db.disable, plugin_id)
    if act == "update":
        body = await _body(request)
        return _safe_result(_db.update, plugin_id, str(body.get("source") or ""), str(body.get("ref") or ""))
    return _safe_result(_db.status)


@router.put("/api/dsh-plugins/{plugin_id}/config")
@router.put("/v1/api/dsh-plugins/{plugin_id}/config")
@router.get("/api/dsh-plugins/{plugin_id}/config")
@router.get("/v1/api/dsh-plugins/{plugin_id}/config")
async def api_dsh_config(plugin_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    if request.method == "GET":
        try:
            d = _db.detail(plugin_id)
            cfg = (d.get("patchRow") or {}).get("config") or {}
            return _json({"ok": True, "id": plugin_id, "config": cfg})
        except _db.DshBridgeError as exc:
            return _err(str(exc), exc.status)
        except Exception as exc:
            return _err(str(exc)[:200], 500)
    body = await _body(request)
    cfg = body.get("config")
    if not isinstance(cfg, dict):
        return _err("config 必须是对象", 400)
    return _safe_result(_db.set_config, plugin_id, cfg)


@router.delete("/api/dsh-plugins/{plugin_id}")
@router.delete("/v1/api/dsh-plugins/{plugin_id}")
async def api_dsh_uninstall(plugin_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    return _safe_result(_db.uninstall, plugin_id)


@router.get("/api/dsh-plugins/{plugin_id}/client")
@router.get("/v1/api/dsh-plugins/{plugin_id}/client")
async def api_dsh_client_asset(plugin_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    try:
        data, mime = _db.client_asset(plugin_id)
        return Response(content=data, media_type=mime, headers={"cache-control": "no-store"})
    except _db.DshBridgeError as exc:
        return _err(str(exc), exc.status)
    except Exception as exc:
        return _err(str(exc)[:200], 500)


