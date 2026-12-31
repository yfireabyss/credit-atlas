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
    # 别名：账号记录里 platform 可能是插件的显示名，而注册键是插件 id
    for hook in _HOOKS.values():
        if str(hook.get("platform") or "").strip().lower() == key:
            return hook
    return None


def all() -> dict[str, dict[str, Any]]:
    return dict(_HOOKS)


def get_model_probe(platform: str):
    """取供应商的「模型级只读探测」钩子：probe_model(acc, model_id) -> dict。

    约定返回 {"ok": bool, "error": str, "reason": str}：
    - ok=True  → 该账号在该模型上已恢复（核心清除模型级不可用记录）
    - ok=False → 仍不可用（reason 用于归类：rate_limit/auth/balance/...）
    钩子缺失时核心只做「到期清理」，不发任何请求。
    """
    hook = get(platform)
    if not hook:
        return None
    fn = hook.get("probe_model")
    return fn if callable(fn) else None

def unregister(platform: str) -> bool:
    """注销一个平台的钩子（插件卸载/停用时由核心调用）。返回是否真的删了。"""
    key = str(platform or "").strip().lower()
    if key and key in _HOOKS:
        _HOOKS.pop(key)
        return True
    return False


def clear() -> None:
    _HOOKS.clear()


def tag_of(platform: str, default: str | None = None) -> str | None:
    h = get(platform)
    if h and h.get("tag"):
        return str(h["tag"])
    return default


def display_name(platform: str) -> str:
    """平台键 → 展示名：优先供应商插件注册名，其次插件清单里的 name，最后原样返回。"""
    key = str(platform or "")
    hook = get(key)
    if hook and hook.get("platform"):
        return str(hook["platform"])
    try:
        from . import plugin_runtime
        for m in (plugin_runtime.PLUGIN_RESULT.get("manifests") or []):
            if str(m.get("id")) == key and m.get("name"):
                return str(m["name"])
    except Exception:
        pass
    return key


async def tick_loop() -> None:
    """后台通用调度：每分钟调用一次各供应商插件注册的 tick（如免费配额窗口重激活）。

    ⚠️ 插件的 tick **可能真发上游请求**（如 WorkBuddy 的 `free_quota_tick`：免费窗口到点时
    发一次最小对话请求重新计时）。因此这里必须有显式总闸：`providerTickEnabled=false`
    时整个循环不再调用任何 tick —— 「紧急停掉一切自动出站」不能只关别处的开关。
    """
    try:
        await asyncio.sleep(20)
    except asyncio.CancelledError:
        return
    while True:
        try:
            from . import platform_state as _ps
            st = _ps.get_platform().get("settings") or {}
            if st.get("providerTickEnabled") is False:
                try:
                    await asyncio.sleep(60)
                    continue
                except asyncio.CancelledError:
                    return
        except Exception:
            pass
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
