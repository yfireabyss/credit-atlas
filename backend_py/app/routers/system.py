"""系统信息与更新检测路由：版本号、构建信息、最新 Release、变更说明。

控制台「系统设置 → 版本与更新」直接读这几个接口：
- `GET /api/system/version`：当前版本、提交、构建时间、源码指纹文件数；
- `GET /api/system/update/check`：对比发布仓库最新 Release，返回是否有更新与变更说明；
- `GET /api/system/changelog`：仓库内 CHANGELOG 的最近若干条。

本路由只做「查询」，不做「安装」：更新动作由运维脚本 `scripts/update.sh` 执行，
避免把「能改磁盘代码」的能力暴露到 HTTP 面。
"""
from __future__ import annotations

from fastapi import APIRouter, Request

from ..api_deps import _require_admin, _require_auth
from .. import update_check
from .. import version as _version

router = APIRouter()


@router.get("/api/system/version")
@router.get("/v1/api/system/version")
async def api_system_version(request: Request):
    """当前版本信息：登录即可读（控制台页脚与设置页用）。"""
    _, err = _require_auth(request)
    if err:
        return err
    return _version.info()


@router.get("/api/system/update/check")
@router.get("/v1/api/system/update/check")
async def api_system_update_check(request: Request):
    """检测更新：管理员可用；`?force=1` 跳过缓存立即查询。"""
    _, err = _require_admin(request)
    if err:
        return err
    force = str(request.query_params.get("force") or "") in ("1", "true", "yes")
    return update_check.check(force=force)


@router.get("/api/system/changelog")
@router.get("/v1/api/system/changelog")
async def api_system_changelog(request: Request):
    """仓库内变更记录摘要（最近 30 条标题）。"""
    _, err = _require_auth(request)
    if err:
        return err
    return {"items": update_check.changelog_excerpt(limit=30)}
