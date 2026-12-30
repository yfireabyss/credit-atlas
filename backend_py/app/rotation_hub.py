"""账号轮换扩展点（核心）：策略轮换由插件注册，核心只保留兜底选号。

插件在 on_load 里调用 ``register(plugin_id, hooks)`` 注册：
- ``order_accounts(accounts, data, entry) -> list[dict]``：按策略给候选账号排序；
- ``record_rotation(acc, ok, error)``：记录一次选号结果（计数、阈值冷却等）。

插件未注册、被停用或抛错时，网关自动回退到 ``rotation_fallback.order_accounts``
（同模型下积分最多的账号优先）。
"""
from __future__ import annotations

from typing import Any, Callable

_ENGINES: dict[str, dict[str, Any]] = {}


def register(plugin_id: str, hooks: dict[str, Any]) -> None:
    """注册轮换引擎；同一 plugin_id 重复注册时覆盖（支持热重载）。"""
    pid = str(plugin_id or "").strip()
    if not pid:
        raise ValueError("plugin_id 不能为空")
    if not isinstance(hooks, dict):
        raise TypeError("轮换引擎 hooks 必须是字典")
    for name in ("order_accounts", "record_rotation"):
        fn = hooks.get(name)
        if fn is not None and not callable(fn):
            raise TypeError(f"轮换引擎 hooks.{name} 必须可调用")
    _ENGINES[pid] = dict(hooks)


def clear() -> None:
    """插件重载前清空（由 PluginManager 调用，与 provider_hub.clear 同步）。"""
    _ENGINES.clear()


def get(plugin_id: str | None = None) -> dict[str, Any] | None:
    if plugin_id is not None:
        return _ENGINES.get(str(plugin_id))
    return next(iter(_ENGINES.values()), None)


def plugins() -> list[str]:
    return list(_ENGINES.keys())


def _fn(name: str) -> Callable[..., Any] | None:
    for hooks in list(_ENGINES.values()):
        fn = hooks.get(name)
        if callable(fn):
            return fn
    return None


def order_accounts(accounts: list[dict], data: dict | None = None, entry: dict | None = None):
    """交给已注册的轮换插件排序；没有插件时返回 None（调用方走核心兜底）。"""
    fn = _fn("order_accounts")
    if fn is None:
        return None
    return fn(accounts, data, entry)


def record_rotation(acc: dict, ok: bool, error: str = "") -> bool:
    """把一次选号结果交给轮换插件记录；没有插件时返回 False（核心兜底不做计数）。"""
    fn = _fn("record_rotation")
    if fn is None:
        return False
    fn(acc, ok, error)
    return True


def resolve_policy(data: dict | None = None, entry: dict | None = None) -> dict | None:
    fn = _fn("resolve_rotation_policy")
    if fn is None:
        return None
    return fn(data, entry)
