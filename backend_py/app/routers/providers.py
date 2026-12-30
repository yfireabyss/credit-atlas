"""供应商列表/自定义供应商 CRUD。"""
from __future__ import annotations

import re

from fastapi import APIRouter, Request
from ..api_deps import _require_admin, _body, _err
from ..platform_state import get_platform, save_platform
from .. import provider_hub
from ..provider_state import _provider_list, _read_provider_state, _write_provider_state

router = APIRouter()


@router.get("/api/platform/providers")
@router.get("/v1/api/platform/providers")
async def api_platform_providers(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    return {"providers": _provider_list()}


@router.post("/api/platform/providers")
@router.post("/v1/api/platform/providers")
async def api_platform_provider_create(request: Request):
    """新增自定义供应商（只登记凭据池，供手动导入 accessToken）。"""
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    pid = re.sub(r"[^a-z0-9_-]", "", str(body.get("id") or "").strip().lower())
    name = str(body.get("name") or "").strip()
    if not pid or not name:
        return _err("供应商 id 与 name 必填（id 只允许小写字母/数字/-/_）", 400)
    if any(p["id"].lower() == pid for p in _provider_list()):
        return _err(f"供应商 {pid} 已存在", 409)
    state = _read_provider_state()
    state["custom"] = list(state.get("custom") or []) + [{
        "id": pid, "name": name, "color": str(body.get("color") or "#8fb4ff")[:16],
        "glyph": str(body.get("glyph") or name[:2])[:4], "note": str(body.get("note") or "")[:200],
    }]
    _write_provider_state(state)
    plugin = next((p for p in _provider_list() if p["id"] == pid), None)
    return {"ok": True, "provider": plugin, "id": pid}


@router.patch("/api/platform/providers/{provider_id}")
@router.patch("/v1/api/platform/providers/{provider_id}")
async def api_platform_provider_patch(provider_id: str, request: Request):
    """启用/停用供应商（内置供应商只可停用，不可删除）。"""
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    target = next((p for p in _provider_list() if p["id"].lower() == str(provider_id).lower()), None)
    if not target:
        return _err("供应商不存在", 404)
    state = _read_provider_state()
    disabled = {str(x).lower() for x in state.get("disabled") or []}
    enabled = bool(body.get("enabled", True))
    if enabled:
        disabled.discard(target["id"].lower())
    else:
        disabled.add(target["id"].lower())
    state["disabled"] = sorted(disabled)
    _write_provider_state(state)
    target["enabled"] = enabled
    return {"ok": True, "provider": target, "id": target["id"], "enabled": enabled}


@router.delete("/api/platform/providers/{provider_id}")
@router.delete("/v1/api/platform/providers/{provider_id}")
async def api_platform_provider_delete(provider_id: str, request: Request):
    """删除自定义供应商（内置仅可停用）。"""
    _, err = _require_admin(request)
    if err:
        return err
    target = next((p for p in _provider_list() if p["id"].lower() == str(provider_id).lower()), None)
    if not target:
        return _err("供应商不存在", 404)
    if target.get("builtin"):
        return _err("内置供应商不支持删除，请停用", 400)
    state = _read_provider_state()
    state["custom"] = [c for c in (state.get("custom") or []) if str(c.get("id") or "").lower() != target["id"].lower()]
    state["disabled"] = [d for d in (state.get("disabled") or []) if str(d).lower() != target["id"].lower()]
    _write_provider_state(state)
    return {"ok": True, "id": target["id"]}

