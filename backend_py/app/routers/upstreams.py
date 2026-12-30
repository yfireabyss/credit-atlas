"""上游配置与本地 外部聚合网关路由。"""
from __future__ import annotations

from fastapi import APIRouter, Request, Response
import uuid
import time

from ..api_deps import _require_admin, _body, _err
from ..platform_state import get_platform, save_platform
from ..local_gateway import _local_gateway_config, _public_upstream_item, _discover_local_gateway_models

router = APIRouter()


@router.get("/api/platform/upstreams")
@router.get("/v1/api/platform/upstreams")
async def api_platform_upstreams(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    ups = []
    for u in get_platform().get("upstreams") or []:
        ups.append({k: v for k, v in u.items() if k not in ("apiKeyEncrypted", "apiKey")} | {"hasApiKey": bool(u.get("apiKeyEncrypted") or u.get("apiKey"))})
    return {"data": ups, "upstreams": ups}


@router.post("/api/platform/upstreams")
@router.post("/v1/api/platform/upstreams")
async def api_platform_upstream_create(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    ups = data.setdefault("upstreams", [])
    import uuid
    uid = "up_" + uuid.uuid4().hex[:24]
    item = {"id": uid, "name": str(body.get("name") or "自定义上游"), "type": body.get("type") or "openai",
            "baseUrl": str(body.get("baseUrl") or ""), "apiKey": str(body.get("apiKey") or ""),
            "enabled": body.get("enabled", True), "priority": int(body.get("priority") or 50), "weight": int(body.get("weight") or 1),
            "status": "unknown", "models": body.get("models") or []}
    ups.append(item)
    save_platform(data)
    return {"ok": True, "upstream": {k: v for k, v in item.items() if k != "apiKey"}}


@router.patch("/api/platform/upstreams/{upstream_id}")
@router.patch("/v1/api/platform/upstreams/{upstream_id}")
async def api_platform_upstream_patch(upstream_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    for u in data.get("upstreams") or []:
        if str(u.get("id")) == upstream_id:
            u.update(body)
            save_platform(data)
            return {"ok": True, "upstream": {k: v for k, v in u.items() if k != "apiKey"}}
    return _err("上游不存在", 404)


@router.delete("/api/platform/upstreams/{upstream_id}")
@router.delete("/v1/api/platform/upstreams/{upstream_id}")
async def api_platform_upstream_delete(upstream_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform()
    before = len(data.get("upstreams") or [])
    data["upstreams"] = [u for u in (data.get("upstreams") or []) if str(u.get("id")) != upstream_id]
    save_platform(data)
    return {"ok": len(data["upstreams"]) < before}


@router.post("/api/platform/upstreams/{upstream_id}/test")
@router.post("/v1/api/platform/upstreams/{upstream_id}/test")
async def api_platform_upstream_test(upstream_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    for u in get_platform().get("upstreams") or []:
        if str(u.get("id")) == upstream_id:
            return {"ok": True, "success": True, "message": f"上游 {u.get('name')} 已配置：{u.get('baseUrl')}"}
    return _err("上游不存在", 404)


@router.get("/api/platform/model-gateway/local")
@router.get("/v1/api/platform/model-gateway/local")
async def api_model_gateway_local(request: Request):
    _, err = _require_admin(request)
    if err: return err
    cfg = _local_gateway_config()
    discovered = await _discover_local_gateway_models()
    data = get_platform()
    upstream = next((u for u in (data.get("upstreams") or [])
                     if u.get("type") == "external-gateway" or (cfg["url"] and u.get("baseUrl") == cfg["url"] + "/v1")), None)
    return {"ok": True, "configured": cfg["configured"], "url": cfg["url"],
            "discoverOk": bool(discovered.get("ok")), "error": discovered.get("error") or "",
            "models": discovered.get("models") or [], "upstream": _public_upstream_item(upstream) if upstream else None}


@router.post("/api/platform/model-gateway/local")
@router.post("/v1/api/platform/model-gateway/local")
async def api_model_gateway_local_sync(request: Request):
    _, err = _require_admin(request)
    if err: return err
    cfg = _local_gateway_config()
    if not cfg["configured"]:
        return _err("未配置 EXTERNAL_GATEWAY_URL / EXTERNAL_GATEWAY_KEY", 400)
    discovered = await _discover_local_gateway_models()
    if not discovered.get("ok"):
        return _err(str(discovered.get("error") or "外部网关模型发现失败")[:200], 400)
    models = discovered.get("models") or []
    data = get_platform()
    ups = data.setdefault("upstreams", [])
    import uuid
    at = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
    upstream = next((u for u in ups if u.get("type") == "external-gateway" or u.get("baseUrl") == cfg["url"] + "/v1"), None)
    if upstream is None:
        upstream = {"id": "up_" + uuid.uuid4().hex[:24], "name": "外部模型聚合网关", "type": "external-gateway",
                    "provider": "external-gateway", "baseUrl": cfg["url"] + "/v1", "apiKey": cfg["key"],
                    "enabled": True, "priority": 50, "weight": 1, "models": models, "status": "healthy",
                    "lastCheckedAt": at, "latencyMs": None, "lastError": "", "createdAt": at, "updatedAt": at}
        ups.append(upstream)
    else:
        upstream.update({"name": upstream.get("name") or "外部模型聚合网关", "type": "external-gateway",
                         "baseUrl": cfg["url"] + "/v1", "apiKey": cfg["key"], "models": models,
                         "enabled": True, "status": "healthy", "lastCheckedAt": at, "lastError": "", "updatedAt": at})
    save_platform(data)
    return {"ok": True, "upstream": _public_upstream_item(upstream), "models": models}

