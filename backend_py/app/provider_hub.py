"""供应商插件挂接点：核心只定义通用接口，平台协议（转发/登录/签到/探测/费率/免费窗口/搜索）由插件注册。"""
from __future__ import annotations
import asyncio
from typing import Any

_HOOKS: dict[str, dict[str, Any]] = {}


def register(platform: str, hooks: dict[str, Any]) -> None:
    key = str(platform or "").strip().lower()
    if key and isinstance(hooks, dict):
        cur = _HOOKS.setdefault(key, {})
        cur.update(hooks)
        cur.setdefault("platform", platform)


def get(platform: str) -> dict[str, Any] | None:
    key = str(platform or "").strip().lower()
    hit = _HOOKS.get(key)
    if hit is not None or not key:
        return hit
    # 别名：账号记录里 platform 可能是插件的显示名（如「DeepSeek web端」），而注册键是 id（deepseek-web）
    for hook in _HOOKS.values():
        if str(hook.get("platform") or "").strip().lower() == key:
            return hook
    return None


def all() -> dict[str, dict[str, Any]]:
    return dict(_HOOKS)


def clear() -> None:
    _HOOKS.clear()


def tag_of(platform: str, default: str | None = None) -> str | None:
    h = get(platform)
    if h and h.get("tag"):
        return str(h["tag"])
    return default


async def tick_loop() -> None:
    """后台通用调度：每分钟调用一次各供应商插件注册的 tick（如免费配额窗口重激活）。"""
    try:
        await asyncio.sleep(20)
    except asyncio.CancelledError:
        return
    while True:
        for hook in list(_HOOKS.values()):
            fn = hook.get("tick")
            if callable(fn):
                try:
                    r = fn()
                    if hasattr(r, "__await__"):
                        await r
                except Exception:
                    pass
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            return
