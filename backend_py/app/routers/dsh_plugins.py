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
async def api_dsh_config(plugin_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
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


@router.api_route("/api/plugins/{plugin_id}/{subpath:path}", methods=["GET", "POST"],
                  include_in_schema=False)
@router.api_route("/v1/api/plugins/{plugin_id}/{subpath:path}", methods=["GET", "POST"],
                  include_in_schema=False)
async def api_dsh_plugin_data(plugin_id: str, subpath: str, request: Request):
    """DSH 插件 client.js 的 /plugins/<id>/* 数据请求桥：反代到 DSH webserver。"""
    _, err = _require_auth(request)
    if err:
        return err
    return await _proxy_dsh_plugin_api(plugin_id, subpath, request)


@router.api_route("/plugins/{plugin_id}/{subpath:path}", methods=["GET", "POST"],
                  include_in_schema=False)
async def dsh_plugin_api(plugin_id: str, subpath: str, request: Request):
    """同源兼容 DSH 插件 client.js 的绝对路径 /plugins/<id>/*。"""
    _, err = _require_auth(request)
    if err:
        return err
    return await _proxy_dsh_plugin_api(plugin_id, subpath, request)


async def _proxy_dsh_plugin_api(plugin_id: str, subpath: str, request: Request):
    import httpx
    from ..api_deps import _body
    info = _db.bridge_info()
    origin = info.get("webOrigin") or ""
    if not origin or info["bridgeMode"] == "off":
        return _err("DSH Web 桥接未启用（需配置 DSH_WEB_ORIGIN 与 DSH_PROFILE_DIR）", 503)
    if not _db.ID_RE.fullmatch(plugin_id) or ".." in subpath.split("/"):
        return _err("非法插件路径", 400)
    url = origin.rstrip("/") + f"/plugins/{plugin_id}/{subpath}"
    if request.url.query:
        url += "?" + request.url.query
    hdrs = {k: v for k, v in request.headers.items()
            if k.lower() in ("accept", "content-type", "cookie", "x-dsh-region", "x-dsh-panel")}
    web_auth = info.get("webAuth") or ""
    if web_auth:
        import base64
        token = web_auth if web_auth.startswith("Basic ") else "Basic " + base64.b64encode(web_auth.encode("utf-8")).decode("ascii")
        hdrs["Authorization"] = token
    else:
        auth = request.headers.get("authorization", "")
        if auth:
            hdrs["Authorization"] = auth
    body = await _body(request) if request.method not in ("GET", "HEAD") else None
    proxy = os.getenv("DSH_WEB_PROXY", "").strip() or None
    try:
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=False, proxy=proxy) as client:
            r = await client.request(request.method, url, headers=hdrs, json=body if isinstance(body, (dict, list)) else None,
                                     content=None if isinstance(body, (dict, list)) else (str(body).encode("utf-8") if body is not None else None))
        return Response(content=r.content, status_code=r.status_code,
                        media_type=r.headers.get("content-type", "application/json"),
                        headers={"cache-control": "no-store"})
    except Exception as exc:
        return _err(f"DSH 插件接口不可用: {str(exc)[:160]}", 502)
