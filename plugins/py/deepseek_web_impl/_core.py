"""核心模块导入兼容：容器内为 app.<name>；仓库源码目录下回退把 backend_py 加入 sys.path。"""
from __future__ import annotations
import importlib
import sys

try:
    import app as _app_pkg  # noqa: F401
except Exception:
    from pathlib import Path
    _root = Path(__file__).resolve().parents[3]
    _bp = str(_root / "backend_py")
    if _bp not in sys.path:
        sys.path.insert(0, _bp)


def core(name: str):
    return importlib.import_module(f"app.{name}")
