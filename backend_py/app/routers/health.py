"""健康检查与根路径、/v1 兼容别名路由。"""
from __future__ import annotations

import inspect

from fastapi import APIRouter, Request
from fastapi.responses import RedirectResponse

from ..api_deps import _json, _err
from ..config import settings
from ..db import db
from .. import plugin_runtime
from .. import version as _version

router = APIRouter()


@router.get("/health")
async def health():
    ok = True
    db_ok = False
    try:
        db_ok = bool(db.health())
    except Exception:
        pass
    try:
        errs = plugin_runtime.PLUGIN_RESULT.get("errors") or {}
        summary = plugin_runtime.PLUGIN_RESULT.get("summary") or {}
        return {"ok": ok, "db": db_ok, "lastPoll": plugin_runtime.HOT_RELOAD_STATE.get("lastPoll"),
                "errors": len(errs),
                "pluginErrors": sorted(errs.keys()),
                "pluginSummary": summary,
                # 版本唯一来源：VERSION 文件 / 构建注入。部署脚本据此核对线上版本与文件指纹。
                "version": _version.version(),
                "build": _version.build_id(),
                "commit": _version.commit(),
                "buildTime": _version.build_time(),
                "manifestFiles": _version.file_count(),
                "platform": {"version": _version.version(), "plugins": len(plugin_runtime.PLUGIN_RESULT.get("manifests") or [])}}
    except Exception:
        return {"ok": True}


@router.get("/")
async def root():
    if settings.frontend_origin:
        return RedirectResponse(settings.frontend_origin, status_code=302)
    return _json({"ok": True, "service": "credit-atlas", **_version.info()})


@router.get("/v1/health")
async def v1_health():
    return await health()


@router.get("/v1")
async def v1_root():
    return await root()


def _iter_routes(app):
    """展开 FastAPI 的 _IncludedRouter（新版本 include_router 不再直接拷贝路由对象）。"""
    seen = []
    stack = list(getattr(app, "routes", []) or [])
    while stack:
        r = stack.pop(0)
        sub = getattr(r, "original_router", None)
        if sub is not None and hasattr(sub, "routes") and sub not in seen:
            seen.append(sub)
            stack = list(getattr(sub, "routes", []) or []) + stack
            continue
        yield r


@router.api_route("/v1/{rest:path}", methods=["GET", "POST", "PATCH", "PUT", "DELETE"])
async def v1_alias(rest: str, request: Request):
    """把 /v1/api/* 映射到 /api/*，避免重复注册全部管理接口。"""
    if rest.startswith("api/"):
        path = "/" + rest
        for route in _iter_routes(request.app):
            if getattr(route, "path", None) == path and request.method in (getattr(route, "methods", None) or set()):
                ep = route.endpoint
                try:
                    arity = len(inspect.signature(ep).parameters)
                except Exception:
                    arity = 1
                res = ep() if arity == 0 else ep(request)
                if hasattr(res, "__await__"):
                    res = await res
                return res
    return _err("not found", 404)
