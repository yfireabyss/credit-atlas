"""平台生命周期级联清理：供应商插件卸载/停用时，把该平台在核心公共状态里的
数据一并清掉（账号行 / 模型绑定 / 不可用记录 / 签到记录 / provider 钩子）。

设计边界：
- 核心只清 platform.json 这类**公共状态**；插件私有凭据文件（vault/pool）
  由插件自己的 `cleanup_credentials` 钩子处理——核心不知道也不该知道各插件
  的凭据路径。
- 插件 `on_uninstall(platform)` 钩子先执行（插件自己可能还要收尾），随后核心
  兜底清理（即使钩子缺失也保证公共状态不留孤儿）。
"""
from __future__ import annotations

from .platform_state import get_platform, update_platform
from . import provider_hub


def _norm(platform: str) -> str:
    return str(platform or "").strip().lower()


def _plugin_platform_names(plugin_id: str, provider_name: str | None) -> set[str]:
    names = {_norm(plugin_id)}
    if provider_name:
        names.add(_norm(provider_name))
    return names


def cleanup_platform_state(platforms: set[str]) -> dict:
    """从公共状态里清掉 platforms（小写集合）的所有记录。幂等。"""
    removed = {"bindings": 0, "entries": 0, "accounts": 0,
               "availability": 0, "checkins": 0, "hooks": 0}

    def mutate(d: dict) -> dict:
        # 1) 模型绑定：删除孤儿平台 binding；binding 清空的 entry 整条移除
        models = d.get("models")
        entries = models.get("entries") if isinstance(models, dict) else models
        if isinstance(entries, list):
            kept = []
            for e in entries:
                if not isinstance(e, dict):
                    kept.append(e)
                    continue
                bindings = e.get("bindings") or {}
                for p in list(bindings):
                    if _norm(p) in platforms:
                        bindings.pop(p)
                        removed["bindings"] += 1
                if bindings:
                    kept.append(e)
                else:
                    removed["entries"] += 1
            if isinstance(models, dict):
                models["entries"] = kept
            else:
                d["models"] = kept
        # 2) 账号行
        accs = d.get("accounts")
        if isinstance(accs, list):
            new = [a for a in accs
                   if not (isinstance(a, dict) and _norm(a.get("platform")) in platforms)]
            removed["accounts"] += len(accs) - len(new)
            d["accounts"] = new
        # 3) 不可用记录
        aa = d.get("accountAvailability")
        if isinstance(aa, dict):
            drop = [k for k, v in aa.items()
                    if isinstance(v, dict) and _norm(v.get("platform")) in platforms]
            for k in drop:
                aa.pop(k)
                removed["availability"] += 1
        # 4) 签到记录
        cks = d.get("checkins")
        if isinstance(cks, list):
            new = [c for c in cks
                   if not (isinstance(c, dict) and _norm(c.get("platform")) in platforms)]
            removed["checkins"] += len(cks) - len(new)
            d["checkins"] = new
        return d

    update_platform(mutate)

    # 5) provider 钩子注销
    for p in sorted(platforms):
        if provider_hub.unregister(p):
            removed["hooks"] += 1
    return removed


def on_plugin_uninstalled(plugin_id: str, provider_name: str | None = None,
                          cleanup_credentials=None) -> dict:
    """插件卸载/停用后的统一入口。

    cleanup_credentials: 插件可选提供的凭据清理回调（无参调用，异常吞掉并记录返回值）。
    返回 {"platforms": [...], "removed": {...}, "credentials": ...}。
    """
    platforms = _plugin_platform_names(plugin_id, provider_name)
    creds: dict | str | None = None
    if callable(cleanup_credentials):
        try:
            creds = cleanup_credentials()
        except Exception as exc:
            creds = f"error: {str(exc)[:200]}"
    removed = cleanup_platform_state(platforms)
    return {"platforms": sorted(platforms), "removed": removed, "credentials": creds}
