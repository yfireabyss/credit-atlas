"""DATA_DIR 归档路径解析（core.data_paths 的插件侧轻量封装）。"""
from __future__ import annotations

from ._core import core

_mod = core("data_paths")


def resolve_read(name: str) -> str:
    return _mod.resolve_read(name)


def resolve(name: str):
    return _mod.resolve(name)
