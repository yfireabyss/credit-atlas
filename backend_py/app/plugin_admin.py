"""插件管理门面（核心提供给插件的有界管理能力）。

给「插件管理器（应用市场）」插件用的最小接口：读状态、安装/更新/卸载/启停、配置、
保护标注。所有写操作都走核心 PluginManager 的校验与持久化，并在写入后用一次
``plugin_runtime.reload_plugins(force=True)`` 校验加载结果；该插件加载报错则自动回滚。

约束：
- 不把 PluginManager 实例本体暴露出去（插件只能调这里的函数）；
- 卸载受保护插件（内置/系统必需）一律拒绝（核心强制，与调用方无关）；
- 任何异常都转成 ``{"ok": False, "error": ...}``，不抛到插件路由。
"""
from __future__ import annotations

import time
from typing import Any


def _pm():
    from . import plugin_runtime as _pr
    return _pr.PLUGIN_MANAGER


def _reload() -> dict:
    from . import plugin_runtime as _pr
    try:
        return _pr.reload_plugins(force=True)
    except Exception:
        return {}


def _id_in_errors(result: dict, pid: str) -> str:
    errs = (result or {}).get("errors") or {}
    if pid in errs:
        return str(errs[pid])
    # 兼容 连字符<->下划线 的键
    norm = pid.replace("_", "-").lower()
    for k, v in errs.items():
        if str(k).replace("_", "-").lower() == norm:
            return str(v)
    return ""


def list_state() -> dict:
    """当前插件状态的安全子集（等同 /api/plugins 的核心信息）。"""
    from . import plugin_runtime as _pr
    pm = _pm()
    if pm is None:
        return {"ok": False, "error": "plugin_manager 未初始化"}
    res = _pr.PLUGIN_RESULT
    return {
        "ok": True,
        "plugins": res.get("manifests") or [],
        "errors": res.get("errors") or {},
        "errorDetails": res.get("errorDetails") or {},
        "quarantined": res.get("quarantined") or {},
        "summary": res.get("summary") or {},
        "protected": sorted(pm.protected_ids()),
    }


def protected_ids() -> list[str]:
    pm = _pm()
    return sorted(pm.protected_ids()) if pm is not None else []


def set_protected(plugin_id: str, protected: bool = True) -> dict:
    pm = _pm()
    if pm is None:
        return {"ok": False, "error": "plugin_manager 未初始化"}
    try:
        return pm.set_protected(plugin_id, bool(protected))
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:200]}


def install_bundle(plugin_id: str, files: dict[str, Any]) -> dict:
    """安装（或覆盖）多文件插件包；加载失败自动回滚到安装前状态。"""
    pm = _pm()
    if pm is None:
        return {"ok": False, "error": "plugin_manager 未初始化"}
    pid = str(plugin_id or "").strip()
    try:
        before = pm.backup_plugin(pid)
        res = pm.install_package(pid, files)
        if not res.get("ok"):
            return res
        result = _reload()
        err = _id_in_errors(result, pid)
        if err:
            pm.restore_plugin(pid, before)
            _reload()
            return {"ok": False, "id": pid, "rolledBack": True,
                    "error": f"插件加载失败，已回滚：{err[:300]}"}
        # 校验 manifest.id 与请求的 id 一致（允许下划线/连字符写法差异）
        manifest = next((m for m in (result.get("manifests") or [])
                         if str(m.get("id")) == pid or
                         str(m.get("id")).replace("_", "-").lower() == pid.replace("_", "-").lower()), None)
        if manifest is None:
            pm.restore_plugin(pid, before)
            _reload()
            return {"ok": False, "id": pid, "rolledBack": True,
                    "error": "插件加载后未出现在已加载清单中（manifest.id 不匹配或未启用），已回滚"}
        return {"ok": True, "id": pid, "version": manifest.get("version"),
                "manifestId": manifest.get("id"), "hasUi": bool(pm.ui_module_path(manifest.get("id") or pid))}
    except Exception as exc:
        try:
            pm.restore_plugin(pid, before)
            _reload()
        except Exception:
            pass
        return {"ok": False, "error": str(exc)[:300], "rolledBack": True}


def update_bundle(plugin_id: str, files: dict[str, Any]) -> dict:
    return install_bundle(plugin_id, files)


def uninstall(plugin_id: str) -> dict:
    pm = _pm()
    if pm is None:
        return {"ok": False, "error": "plugin_manager 未初始化"}
    pid = str(plugin_id or "").strip()
    if pm.is_protected(pid):
        return {"ok": False, "code": "plugin_protected", "error": "内置插件不可删除"}
    try:
        res = pm.uninstall(pid)
        if res.get("ok"):
            _reload()
        return res
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:300]}


def set_enabled(plugin_id: str, enabled: bool) -> dict:
    pm = _pm()
    if pm is None:
        return {"ok": False, "error": "plugin_manager 未初始化"}
    try:
        res = pm.set_enabled(plugin_id, bool(enabled))
        if res.get("ok"):
            _reload()
        return res
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:300]}


def reload() -> dict:
    result = _reload()
    return {"ok": True, "plugins": len(result.get("manifests") or []),
            "errors": result.get("errors") or {}}


def get_config(plugin_id: str) -> dict:
    pm = _pm()
    if pm is None:
        return {"ok": False, "error": "plugin_manager 未初始化"}
    manifest = next((m for m in (_pm_result_manifests() or []) if m.get("id") == plugin_id), None)
    schema = (manifest or {}).get("configSchema")
    cfg = pm.config_store.get(plugin_id, schema if isinstance(schema, dict) else None)
    return {"ok": True, "id": plugin_id, "config": cfg, "configSchema": schema}


def _pm_result_manifests() -> list[dict]:
    from . import plugin_runtime as _pr
    return _pr.PLUGIN_RESULT.get("manifests") or []


def set_config(plugin_id: str, config: dict) -> dict:
    pm = _pm()
    if pm is None:
        return {"ok": False, "error": "plugin_manager 未初始化"}
    manifest = next((m for m in (_pm_result_manifests() or []) if m.get("id") == plugin_id), None)
    schema = (manifest or {}).get("configSchema")
    res = pm.config_store.set(plugin_id, schema if isinstance(schema, dict) else None, config or {})
    if res.get("ok"):
        _reload()
    return res


def core_version() -> str:
    """当前服务发布版本号（VERSION）。"""
    try:
        from . import version as _v
        return str(_v.version() or "")
    except Exception:
        return ""


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
