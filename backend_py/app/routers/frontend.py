"""3100 单端口前端托管：静态页面/资源由后端直接提供，不再需要 18080。"""
from __future__ import annotations

from pathlib import Path
import os

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, Response

router = APIRouter()

_ROOT = Path(__file__).resolve().parents[2]
_FRONTEND_DIRS = [Path(os.getenv("FRONTEND_DIR", "")), _ROOT / "frontend", Path("/app/frontend"), Path("/app")]


def _find_asset(name: str) -> Path | None:
    for base in _FRONTEND_DIRS:
        if not base or not base.is_dir():
            continue
        p = (base / name).resolve()
        allowed = (base / "vendor").resolve() if name.startswith("vendor/") else base.resolve()
        if p.is_file() and p.parent == allowed:
            return p
    return None


@router.get("/")
async def console_index():
    p = _find_asset("console.html")
    if p:
        return FileResponse(p, media_type="text/html; charset=utf-8", headers={"cache-control": "no-store"})
    return {"ok": True, "service": "credit-atlas", "frontend": "missing"}


@router.get("/console.html")
@router.get("/dsh-client-shim.js")
async def console_static(request: Request):
    name = request.url.path.lstrip("/")
    p = _find_asset(name)
    if not p:
        return Response(status_code=404)
    ctype = "application/javascript; charset=utf-8" if name.endswith(".js") else "text/html; charset=utf-8"
    return FileResponse(p, media_type=ctype, headers={"cache-control": "no-store"})


@router.get("/vendor/{asset}")
async def console_vendor(asset: str):
    if "/" in asset or ".." in asset or not asset.endswith(".js"):
        return Response(status_code=400)
    p = _find_asset("vendor/" + asset)
    if not p:
        return Response(status_code=404)
    return FileResponse(p, media_type="application/javascript; charset=utf-8", headers={"cache-control": "no-store"})
