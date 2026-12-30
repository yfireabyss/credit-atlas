"""虚拟 Key 管理与网关请求记录路由。"""
from __future__ import annotations

from fastapi import APIRouter, Request, Response
import uuid
from datetime import datetime, timezone

from ..api_deps import _require_admin, _body, _err, _public_key
from ..platform_state import get_platform, save_platform
from ..db import db

router = APIRouter()


def _vk(data, key_id):
    return next((k for k in (data.get("virtualKeys") or []) if str(k.get("id")) == str(key_id)), None)


@router.get("/api/platform/virtual-keys")
@router.get("/v1/api/platform/virtual-keys")
async def api_virtual_keys_list(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    return {"data": [_public_key(k) for k in (get_platform().get("virtualKeys") or [])]}


@router.post("/api/platform/virtual-keys")
@router.post("/v1/api/platform/virtual-keys")
async def api_virtual_keys_create(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    import hashlib, uuid
    secret = "cp_" + uuid.uuid4().hex + uuid.uuid4().hex[:8]
    key = {"id": "key_" + uuid.uuid4().hex[:24], "name": str(body.get("name") or "新密钥"), "prefix": secret[:11],
           "hash": hashlib.sha256(secret.encode()).hexdigest(), "scopes": body.get("scopes") or ["relay"],
           "enabled": True, "revokedAt": None, "rateLimit": int(body.get("rateLimit") or 0),
           "budgetTokens": int(body.get("budgetTokens") or 0), "usedTokens": 0, "owner": body.get("owner") or "",
           "createdAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")}
    data.setdefault("virtualKeys", []).append(key)
    save_platform(data)
    return {"ok": True, "key": _public_key(key) | {"secret": secret, "plain": secret}}


@router.delete("/api/platform/virtual-keys/{key_id}")
@router.delete("/v1/api/platform/virtual-keys/{key_id}")
async def api_virtual_keys_revoke(key_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform(); k = _vk(data, key_id)
    if not k: return _err("密钥不存在", 404)
    k["enabled"] = False; k["revokedAt"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    save_platform(data)
    return {"ok": True, "key": _public_key(k)}


@router.post("/api/platform/virtual-keys/{key_id}/restore")
@router.post("/v1/api/platform/virtual-keys/{key_id}/restore")
async def api_virtual_keys_restore(key_id: str, request: Request):
    _, err = _require_admin(request)
    if err: return err
    data = get_platform(); k = _vk(data, key_id)
    if not k: return _err("密钥不存在", 404)
    k["enabled"] = True; k["revokedAt"] = None
    save_platform(data)
    return {"ok": True, "key": _public_key(k)}


@router.delete("/api/platform/virtual-keys/{key_id}/permanent")
@router.delete("/v1/api/platform/virtual-keys/{key_id}/permanent")
async def api_virtual_keys_purge(key_id: str, request: Request):
    _, err = _require_admin(request)
    if err: return err
    data = get_platform(); before = len(data.get("virtualKeys") or [])
    data["virtualKeys"] = [k for k in (data.get("virtualKeys") or []) if str(k.get("id")) != key_id]
    save_platform(data)
    return {"ok": len(data["virtualKeys"]) < before}


@router.get("/api/platform/gateway/requests")
@router.get("/v1/api/platform/gateway/requests")
async def api_gateway_requests(request: Request):
    _, err = _require_admin(request)
    if err: return err
    q = request.query_params
    limit = min(500, max(1, int(q.get("limit") or 50)))
    rows = db.query("SELECT id, key_id, provider, model, status, latency_ms, input_tokens, output_tokens, owner, error, created_at FROM requests ORDER BY id DESC LIMIT %s", (limit,))
    return {"data": rows, "requests": rows}

