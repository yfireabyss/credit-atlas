"""DATA_DIR 归档目录（archive/）路径解析：把散落在 data/ 根目录的分析产物、主机快照、旧版遗留统一归类。

目录结构（见 docs/ARCHITECTURE.md「数据归属」）：

    DATA_DIR/archive/
    ├── analysis/          离线分析产物（不参与运行时主链路）
    │   ├── efficiency.json       analyze_efficiency.py 输出
    │   ├── lot-baseline.json     MiniMax 额度包基线（verify_minimax / rebuild_minimax）
    │   ├── lot-snapshot.json     MiniMax 额度包快照（同上）
    │   └── session-map.json      build_session_map.py 输出
    ├── hosts/             各主机快照（fetch_hosts.sh 每小时 SSH 抓取）
    │   ├── tokens/<host>.json
    │   └── sessions/<host>.json
    ├── legacy/            旧 Node 版遗留 / 不再写入的只读文件
    │   ├── audit.log            旧审计日志（/api/platform/audit 仍读）
    │   ├── hot-reload.json      旧热重载状态（/api/hot-reload/status 仍读）
    │   ├── usage.sqlite         旧账单 sqlite（0 字节，已停写）
    │   ├── task-plugins/        旧目录（空）
    │   └── plugin-errors.log    旧插件错误日志（兜底路径，正常写 logs/）
    └── reference/         运行时读取的静态参照数据
        └── phone-map.json       账号→手机号映射（accounts._load_phone_map 等读）

兼容：读方用 resolve(name) 先找归档位置、再回退旧的 DATA_DIR 根路径，迁移前后都能读到。
"""
from __future__ import annotations

import os
from pathlib import Path

from .config import settings


def archive_dir() -> Path:
    return Path(settings.data_dir) / "archive"


def analysis_dir() -> Path:
    return archive_dir() / "analysis"


def hosts_dir() -> Path:
    return archive_dir() / "hosts"


def legacy_dir() -> Path:
    return archive_dir() / "legacy"


def reference_dir() -> Path:
    return archive_dir() / "reference"


# 逻辑名 → 归档子目录的名称（函数）+ 旧位置（data/ 根）
_SECTION: dict[str, str] = {
    "efficiency.json": "analysis",
    "lot-baseline.json": "analysis",
    "lot-snapshot.json": "analysis",
    "session-map.json": "analysis",
    "audit.log": "legacy",
    "hot-reload.json": "legacy",
    "usage.sqlite": "legacy",
    "plugin-errors.log": "legacy",
    "phone-map.json": "reference",
}


def _section_dir(section: str) -> Path:
    return archive_dir() / section


def archive_path(name: str) -> Path:
    """归档后的新位置（不保证文件已存在）。"""
    return _section_dir(_SECTION.get(name, "")) / name


def legacy_path(name: str) -> Path:
    """旧位置（data/ 根目录），迁移前/回退读。"""
    return Path(settings.data_dir) / name


def resolve(name: str) -> Path:
    """读方用：归档位置存在就用它，否则回退旧位置（迁移兼容）。"""
    new = archive_path(name)
    if new.exists():
        return new
    old = legacy_path(name)
    if old.exists():
        return old
    return new


def resolve_read(name: str) -> str:
    """同 resolve，返回字符串路径（open()/json.load() 直接用）。"""
    return str(resolve(name))


def tokens_dir() -> Path:
    return hosts_dir() / "tokens"


def sessions_dir() -> Path:
    return hosts_dir() / "sessions"


def hosts_file(kind: str, label: str) -> Path:
    """fetch_hosts.sh 落盘用：kind=tokens|sessions。"""
    base = tokens_dir() if kind == "tokens" else sessions_dir()
    return base / f"{label}.json"


# 旧位置（迁移兼容读：fetch 脚本也会写旧目录时的兜底）
def legacy_hosts_file(kind: str, label: str) -> Path:
    base = Path(settings.data_dir) / ("tokens" if kind == "tokens" else "sessions")
    return base / f"{label}.json"


def exists_any(name: str) -> bool:
    return archive_path(name).exists() or legacy_path(name).exists()


def list_legacy_leftovers() -> list[str]:
    """扫描 DATA_DIR 根目录是否还有未归档的旧文件（审计/自检用）。"""
    left = []
    root = Path(settings.data_dir)
    for name in _SECTION:
        if (root / name).exists():
            left.append(name)
    for d in ("tokens", "sessions", "task-plugins"):
        if (root / d).exists():
            left.append(d + "/")
    return left


def migrate() -> dict:
    """把 DATA_DIR 根目录的旧文件搬进 archive/ 对应子目录（幂等；已存在归档则不覆盖）。"""
    import shutil

    moved, skipped = [], []
    root = Path(settings.data_dir)
    for name in _SECTION:
        new = archive_path(name)
        old = legacy_path(name)
        if not old.exists():
            continue
        new.parent.mkdir(parents=True, exist_ok=True)
        if new.exists():
            skipped.append({"from": str(old), "to": str(new), "why": "archive 已存在"})
            continue
        try:
            shutil.move(str(old), str(new))
            moved.append({"from": str(old), "to": str(new)})
        except Exception as exc:
            skipped.append({"from": str(old), "to": str(new), "why": str(exc)[:120]})
    # 目录：tokens / sessions / task-plugins
    for d in ("tokens", "sessions"):
        src = root / d
        dst = hosts_dir() / d
        if src.is_dir() and not dst.exists():
            dst.parent.mkdir(parents=True, exist_ok=True)
            try:
                shutil.move(str(src), str(dst))
                moved.append({"from": str(src), "to": str(dst)})
            except Exception as exc:
                skipped.append({"from": str(src), "to": str(dst), "why": str(exc)[:120]})
    src = root / "task-plugins"
    dst = legacy_dir() / "task-plugins"
    if src.is_dir() and not dst.exists():
        dst.parent.mkdir(parents=True, exist_ok=True)
        try:
            shutil.move(str(src), str(dst))
            moved.append({"from": str(src), "to": str(dst)})
        except Exception as exc:
            skipped.append({"from": str(src), "to": str(dst), "why": str(exc)[:120]})
    return {"ok": True, "moved": moved, "skipped": skipped, "leftover": list_legacy_leftovers()}
