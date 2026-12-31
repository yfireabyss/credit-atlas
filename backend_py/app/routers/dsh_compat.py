"""DSH 自定义模型 API 配置导出路由（只读）。"""
from __future__ import annotations

from fastapi import APIRouter, Request

from ..api_deps import _require_admin, _err
from ..dsh_compat import dsh_provider_patch

router = APIRouter()


@router.get("/api/platform/dsh/patch")
@router.get("/v1/api/platform/dsh/patch")
async def api_dsh_patch(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    try:
        return dsh_provider_patch()
    except Exception as exc:
        return _err(f"生成 DSH 配置失败: {exc}", 500)
