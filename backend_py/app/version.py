"""服务版本信息（核心）：版本号、构建提交、构建时间与源码指纹。

版本号唯一来源是仓库根的 `VERSION` 文件。镜像构建时由 Dockerfile 通过
`APP_VERSION` / `APP_COMMIT` / `APP_BUILD_TIME` 注入，未注入时回退读 VERSION 文件，
保证「容器里跑的是什么版本」始终可查。

`/health` 与 `/api/system/version` 都从这里取值；更新脚本据此判断线上版本，
源码指纹（deploy/manifest.json）据此判断文件是否属于同一批，杜绝部分文件部署。
"""
from __future__ import annotations

import json
import os
import time

_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# 上游发布仓库：自动检测更新从这里取最新 Release。fork / 自建请改环境变量 UPDATE_REPO。
DEFAULT_REPO = "yfireabyss/credit-atlas"

_STARTED_AT = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _read_version_file() -> str:
    for path in (os.path.join(_ROOT, "VERSION"), "/app/VERSION"):
        try:
            with open(path, encoding="utf-8") as f:
                text = f.read().strip()
            if text:
                return text.splitlines()[0].strip()
        except Exception:
            continue
    return ""


def version() -> str:
    """当前服务版本号（不含 v 前缀）。"""
    return (os.getenv("APP_VERSION") or "").strip().lstrip("v") or _read_version_file() or "0.0.0"


def commit() -> str:
    """构建时的提交编号。

    版本号只在发版时变化，日常改动以提交编号指代，因此这里要尽量取到真实提交：
    1) 环境变量 APP_COMMIT（compose 注入）
    2) 部署目录写下的 COMMIT 文件（镜像根 /app/COMMIT、release-src 挂载 /app/release-src/COMMIT）
    3) 仓库根的 COMMIT 文件（开发态）
    都取不到时返回空串。
    """
    env = (os.getenv("APP_COMMIT") or "").strip()
    if env:
        return env[:40]
    for path in ("/app/COMMIT", "/app/release-src/COMMIT", os.path.join(_ROOT, "COMMIT")):
        try:
            with open(path, encoding="utf-8") as f:
                text = f.read().strip()
        except Exception:
            continue
        if text:
            return text.splitlines()[0].strip()[:40]
    return ""


def build_id() -> str:
    """开发版标识：发布版本 + 提交码，形如 ``0.2.6.5805fd5``。

    规约：版本号只在发版时更新；未发布的改动不改版本号，用这个标识区分。
    提交号未知时退化为纯版本号。
    """
    ver = version()
    sha = commit()
    if not sha:
        return ver
    return f"{ver}.{sha[:7]}"


def build_time() -> str:
    """镜像构建时间（UTC ISO8601）；未注入时返回空串。"""
    return (os.getenv("APP_BUILD_TIME") or "").strip()


def repo() -> str:
    """发布仓库 slug（owner/name）。"""
    return (os.getenv("UPDATE_REPO") or DEFAULT_REPO).strip().strip("/")


def manifest_path() -> str:
    """源码指纹清单路径：环境变量 > 镜像内 /app/manifest.json > 仓库 deploy/manifest.json。"""
    env = (os.getenv("SOURCE_MANIFEST") or "").strip()
    if env:
        return env
    if os.path.isfile("/app/manifest.json"):
        return "/app/manifest.json"
    return os.path.join(_ROOT, "deploy", "manifest.json")


def manifest() -> dict:
    """读取源码指纹清单；缺失或损坏时返回空结构。"""
    try:
        with open(manifest_path(), encoding="utf-8") as f:
            doc = json.load(f)
        if isinstance(doc, dict):
            return doc
    except Exception:
        pass
    return {}


def file_count() -> int:
    """清单里记录的文件数（0 表示未生成清单）。"""
    files = manifest().get("files")
    return len(files) if isinstance(files, dict) else 0


def info() -> dict:
    """对外统一的版本信息结构。"""
    return {
        "name": "Credit Atlas",
        "version": version(),
        "build": build_id(),
        "commit": commit(),
        "buildTime": build_time(),
        "repo": repo(),
        "files": file_count(),
        "manifestVersion": str(manifest().get("version") or ""),
        "startedAt": _STARTED_AT,
    }
