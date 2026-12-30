"""统一缓存目录：DATA_DIR/cache/（核心与插件共用根，按归属分子目录）。

约定（见 docs/PLUGIN_SPEC.md 第 10 节、docs/ARCHITECTURE.md「数据归属」）：

    DATA_DIR/cache/
    ├── core/                  # 核心自己的落盘缓存
    │   └── <name>.json
    └── plugins/<plugin_id>/   # 插件专属缓存，插件只能写自己这一层
        └── <name>.json

- 插件通过 ctx.cache（见 plugin_manager ctx）拿到绑定到自己的 CacheStore，
  无需知道根目录，也写不到别的插件目录。
- 进程内临时缓存（如网关 _AFFINITY、keepalive _LAST_USED）属于「内存态」，
  不落盘、不进本目录；需要跨重启保留的才落这里。
- 所有写入原子（tmp + os.replace），读写异常返回默认值、不抛。
"""
from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path

from .config import settings

_LOCK = threading.Lock()


def cache_root() -> Path:
    return Path(settings.data_dir) / "cache"


def core_cache_dir() -> Path:
    return cache_root() / "core"


def _safe(plugin_id: str) -> str:
    return "".join(ch for ch in str(plugin_id or "unknown") if ch.isalnum() or ch in "-_.")[:80] or "unknown"


def plugin_cache_dir(plugin_id: str) -> Path:
    return cache_root() / "plugins" / _safe(plugin_id)


class CacheStore:
    """简单的目录内 JSON 缓存：一个 name 对应一个文件。

    API：
      read(name, default=None) -> Any
      write(name, value) -> bool
      delete(name) -> bool
      path(name) -> Path
      dir() -> Path        # 本 store 的目录（核心 core/ 或 plugins/<id>/）
    """

    def __init__(self, directory: Path):
        self._dir = Path(directory)

    def dir(self) -> Path:
        return self._dir

    def path(self, name: str) -> Path:
        safe = "".join(ch for ch in str(name or "data") if ch.isalnum() or ch in "-_.")[:120] or "data"
        return self._dir / f"{safe}.json"

    def read(self, name: str, default=None):
        path = self.path(name)
        try:
            if not path.exists():
                return default
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return default

    def write(self, name: str, value) -> bool:
        path = self.path(name)
        try:
            self._dir.mkdir(parents=True, exist_ok=True)
            with _LOCK:
                tmp = f"{path}.tmp-{os.getpid()}"
                with open(tmp, "w", encoding="utf-8") as fh:
                    json.dump(value, fh, ensure_ascii=False)
                os.replace(tmp, path)
            return True
        except Exception:
            return False

    def delete(self, name: str) -> bool:
        try:
            p = self.path(name)
            if p.exists():
                p.unlink()
                return True
        except Exception:
            pass
        return False


def core_cache() -> CacheStore:
    """核心模块用的 CacheStore（DATA_DIR/cache/core/）。"""
    return CacheStore(core_cache_dir())


def plugin_cache(plugin_id: str) -> CacheStore:
    """插件专属 CacheStore（DATA_DIR/cache/plugins/<plugin_id>/）。"""
    return CacheStore(plugin_cache_dir(plugin_id))


def clear_all() -> int:
    """清空整个 cache 目录（管理接口用），返回删除的文件数。"""
    import shutil
    removed = 0
    root = cache_root()
    try:
        if root.is_dir():
            for p in root.rglob("*"):
                if p.is_file():
                    removed += 1
        shutil.rmtree(root, ignore_errors=True)
    except Exception:
        pass
    return removed
