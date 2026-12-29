"""插件管理器：参考 DSH Cordis 的 manifest 驱动、目录热加载与配置校验。

- 只读内置目录：settings.plugin_dir（宿主 ./plugins）
- 运行期安装目录：settings.user_plugin_dir（宿主 ./data/plugins）
- 启停状态持久化：data/plugin-manager.json（原子写 0600）
- 插件配置持久化：data/plugin-configs.json（原子写 0600，逐插件 schema 校验）
- 默认 UI slots：overview.top / topbar.actions / sidebar.plugins
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import logging
import os
import re
import secrets
import sys
import time
import traceback
from pathlib import Path
from typing import Any

from .config import settings

ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
DEFAULT_SLOTS = (
    {"name": "overview.top", "description": "运行总览页顶部扩展区"},
    {"name": "topbar.actions", "description": "顶部操作栏扩展区"},
    {"name": "sidebar.plugins", "description": "侧栏「插件」分组下的扩展入口"},
)


def _atomic_write(path: Path, text: str, mode: int = 0o600) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp-{os.getpid()}-{secrets.token_hex(4)}")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _safe_json(path: Path, fallback: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return fallback


def _normalize_handler(handler: Any) -> Any:
    """统一路由 handler 契约为 FastAPI 风格单参数 `(request)`。"""
    import inspect
    if not callable(handler):
        return handler
    try:
        arity = len(inspect.signature(handler).parameters)
    except (TypeError, ValueError):
        return handler
    if arity == 0:
        return lambda request, _h=handler: _h()
    if arity == 1:
        return handler

    async def _async_body(request: Any, _h=handler):
        body = {}
        if hasattr(request, "json"):
            try:
                body = await request.json()
            except Exception:
                body = {}
        return await _h(request, body)

    def _sync_body(request: Any, _h=handler):
        body = {}
        if hasattr(request, "json"):
            try:
                body = request.json()
            except Exception:
                body = {}
            if hasattr(body, "__await__"):
                import asyncio
                try:
                    asyncio.get_running_loop()
                except RuntimeError:
                    body = asyncio.run(body)
                else:
                    return _async_body(request, _h)
        return _h(request, body)

    return _async_body if inspect.iscoroutinefunction(handler) else _sync_body


class PluginConfigStore:
    """基于 JSON Schema 子集的插件配置校验与持久化（data/plugin-configs.json，0600）。"""

    def __init__(self, file: str | Path | None = None):
        self.file = Path(file) if file is not None else Path(settings.data_dir) / "plugin-configs.json"

    def read_all(self) -> dict[str, dict]:
        data = _safe_json(self.file, {})
        return dict(data) if isinstance(data, dict) else {}

    def get(self, plugin_id: str, schema: dict | None = None) -> dict:
        all_cfg = self.read_all()
        cfg = all_cfg.get(str(plugin_id))
        if not isinstance(cfg, dict):
            cfg = {}
        if schema:
            cfg = self.apply_defaults(schema, cfg)
        return cfg

    @staticmethod
    def apply_defaults(schema: dict, config: dict) -> dict:
        out = dict(config or {})
        props = schema.get("properties") or {}
        if isinstance(props, dict):
            for key, spec in props.items():
                if key not in out and isinstance(spec, dict) and "default" in spec:
                    out[key] = spec["default"]
        return out

    def validate_config(self, schema: dict | None, config: dict | None) -> tuple[bool, str]:
        """支持 type / required / enum / minimum / maximum / minLength / maxLength / default / additionalProperties。"""
        if schema is None:
            return True, ""
        if not isinstance(schema, dict):
            return False, "configSchema 必须是对象"
        cfg = config if isinstance(config, dict) else {}
        properties = schema.get("properties") or {}
        if not isinstance(properties, dict):
            return False, "configSchema.properties 必须是对象"
        required = schema.get("required") or []
        if isinstance(required, str):
            required = [required]
        for key in required:
            if key not in cfg or cfg[key] is None:
                return False, f"缺少必填配置项: {key}"

        allow_extra = schema.get("additionalProperties", True)
        for key, value in cfg.items():
            if key not in properties:
                if allow_extra is False:
                    return False, f"不允许的配置项: {key}"
                if isinstance(allow_extra, dict):
                    ok, err = self.validate_config(allow_extra, {"__value__": value})
                    if not ok:
                        return False, f"{key}: {err}"
                continue
            spec = properties[key] or {}
            if not isinstance(spec, dict):
                continue
            ok, err = self._validate_value(key, value, spec)
            if not ok:
                return False, err
        return True, ""

    @classmethod
    def _validate_value(cls, key: str, value: Any, spec: dict) -> tuple[bool, str]:
        expected = spec.get("type")
        type_map = {
            "string": str, "integer": int, "number": (int, float),
            "boolean": bool, "object": dict, "array": list, "null": type(None),
        }
        if expected:
            types = expected if isinstance(expected, list) else [expected]
            matched = False
            for t in types:
                py = type_map.get(t)
                if py is None:
                    continue
                if t == "integer" and isinstance(value, bool):
                    continue
                if t == "number" and isinstance(value, bool):
                    continue
                if isinstance(value, py):
                    matched = True
                    break
            if not matched:
                return False, f"{key} 类型应为 {expected}"
        if "enum" in spec:
            allowed = spec["enum"]
            if isinstance(allowed, list) and value not in allowed:
                return False, f"{key} 必须属于 {allowed}"
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            if "minimum" in spec and value < spec["minimum"]:
                return False, f"{key} 不能小于 {spec['minimum']}"
            if "maximum" in spec and value > spec["maximum"]:
                return False, f"{key} 不能大于 {spec['maximum']}"
        if isinstance(value, str):
            if "minLength" in spec and len(value) < spec["minLength"]:
                return False, f"{key} 长度不能小于 {spec['minLength']}"
            if "maxLength" in spec and len(value) > spec["maxLength"]:
                return False, f"{key} 长度不能大于 {spec['maxLength']}"
            if "pattern" in spec:
                try:
                    if not re.search(spec["pattern"], value):
                        return False, f"{key} 不匹配正则 {spec['pattern']}"
                except re.error:
                    pass
        if isinstance(value, list):
            if "minItems" in spec and len(value) < spec["minItems"]:
                return False, f"{key} 元素数不能小于 {spec['minItems']}"
            if "maxItems" in spec and len(value) > spec["maxItems"]:
                return False, f"{key} 元素数不能大于 {spec['maxItems']}"
            item_schema = spec.get("items")
            if isinstance(item_schema, dict):
                for idx, item in enumerate(value):
                    ok, err = cls._validate_value(f"{key}[{idx}]", item, item_schema)
                    if not ok:
                        return False, err
        if isinstance(value, dict) and isinstance(spec.get("properties"), dict):
            ok, err = PluginConfigStore().validate_config(spec, value)
            if not ok:
                return False, f"{key}.{err}"
        return True, ""

    def set(self, plugin_id: str, schema: dict | None, config: dict | None) -> dict:
        """校验并保存指定插件配置；返回 {ok, config, error?}。"""
        merged = self.apply_defaults(schema or {}, config or {})
        ok, err = self.validate_config(schema, merged)
        if not ok:
            return {"ok": False, "error": err}
        all_cfg = self.read_all()
        all_cfg[str(plugin_id)] = merged
        _atomic_write(self.file, json.dumps(all_cfg, ensure_ascii=False, indent=2))
        return {"ok": True, "config": merged}

    def delete(self, plugin_id: str) -> bool:
        all_cfg = self.read_all()
        if str(plugin_id) not in all_cfg:
            return False
        del all_cfg[str(plugin_id)]
        _atomic_write(self.file, json.dumps(all_cfg, ensure_ascii=False, indent=2))
        return True


class PluginManager:
    """内置只读插件 + 运行期安装插件 + 启停状态持久化 + 目录热加载。"""

    def __init__(
        self,
        builtin_dir: str | Path | None = None,
        user_dir: str | Path | None = None,
        state_file: str | Path | None = None,
        config_store: PluginConfigStore | None = None,
        app_services: dict | None = None,
        logger: Any = None,
        slots: list[dict] | None = None,
    ):
        self.builtin_dir = Path(builtin_dir if builtin_dir is not None else settings.plugin_dir)
        self.user_dir = Path(user_dir if user_dir is not None else settings.user_plugin_dir)
        self.state_file = Path(state_file if state_file is not None else Path(settings.data_dir) / "plugin-manager.json")
        self.config_store = config_store if config_store is not None else PluginConfigStore()
        self.app_services = app_services if app_services is not None else {}
        self.logger = logger or logging.getLogger("credit_atlas.plugins")
        self.slots = list(slots) if slots is not None else [dict(s) for s in DEFAULT_SLOTS]
        self.routes: dict[str, Any] = {}
        self.manifests: list[dict] = []
        self.errors: dict[str, str] = {}
        self._file_hashes: dict[str, str] = {}

    # ---------- 状态持久化 ----------
    def load_state(self) -> dict:
        st = _safe_json(self.state_file, {})
        return st if isinstance(st, dict) else {}

    def save_state(self, state: dict) -> None:
        _atomic_write(self.state_file, json.dumps(state, ensure_ascii=False, indent=2))

    def is_disabled(self, plugin_id: str) -> bool:
        st = self.load_state()
        disabled = st.get("disabled") or []
        return str(plugin_id) in set(disabled)

    def set_enabled(self, plugin_id: str, enabled: bool) -> dict:
        pid = str(plugin_id or "").strip()
        if not ID_RE.fullmatch(pid):
            return {"ok": False, "error": "插件 ID 非法"}
        st = self.load_state()
        disabled = set(st.get("disabled") or [])
        if enabled:
            disabled.discard(pid)
        else:
            disabled.add(pid)
        st["disabled"] = sorted(disabled)
        st["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z"
        self.save_state(st)
        return {"ok": True, "id": pid, "enabled": bool(enabled)}

    # ---------- 文件发现 ----------
    def list_files(self) -> list[dict]:
        found: dict[str, dict] = {}
        for directory in (self.builtin_dir, self.user_dir):
            try:
                names = sorted(n for n in os.listdir(directory) if n.endswith(".py") and not n.startswith("."))
            except OSError:
                continue
            for name in names:
                pid = name[:-3]
                if not ID_RE.fullmatch(pid):
                    continue
                file = directory / name
                # 用户安装目录优先覆盖同名内置插件
                found[pid] = {"id": pid, "file": file, "builtin": directory == self.builtin_dir}
        return [found[k] for k in sorted(found)]

    def ui_module_path(self, plugin_id: str) -> str | None:
        pid = str(plugin_id or "")
        if not ID_RE.fullmatch(pid):
            return None
        candidates = [self.user_dir / "ui", self.builtin_dir / "ui"]
        # 内置 Python 插件位于 plugins/py/，前端 UI 模块与旧版共用 plugins/ui/
        try:
            candidates.append(self.builtin_dir.parent / "ui")
        except Exception:
            pass
        for directory in candidates:
            path = directory / f"{pid}.js"
            if path.is_file() and path.stat().st_size > 0:
                return str(path)
        return None

    @staticmethod
    def _snapshot(files: list[dict]) -> dict[str, str]:
        out: dict[str, str] = {}
        for item in files:
            path = item["file"]
            try:
                stat = path.stat()
                out[item["id"]] = f"{stat.st_size}:{int(stat.st_mtime * 1000)}"
            except OSError:
                out[item["id"]] = "missing"
        return out

    def needs_reload(self) -> bool:
        """目录热加载检测：文件清单、大小与 mtime 变化即返回 True。"""
        return self._snapshot(self.list_files()) != self._file_hashes

    # ---------- 安装 / 卸载 ----------
    def install(self, plugin_id: str, code: str, ui_code: str | None = None) -> dict:
        pid = str(plugin_id or "").strip()
        if not ID_RE.fullmatch(pid):
            return {"ok": False, "error": "插件 ID 只允许字母/数字/下划线/连字符，1-64 位"}
        if not isinstance(code, str) or not code.strip():
            return {"ok": False, "error": "缺少插件代码 code"}
        target = self.user_dir / f"{pid}.py"
        _atomic_write(target, code.rstrip() + "\n")
        if isinstance(ui_code, str) and ui_code.strip():
            _atomic_write(self.user_dir / "ui" / f"{pid}.js", ui_code.rstrip() + "\n")
        st = self.load_state()
        disabled = set(st.get("disabled") or [])
        disabled.discard(pid)
        st["disabled"] = sorted(disabled)
        st["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z"
        self.save_state(st)
        self._file_hashes = self._snapshot(self.list_files())
        return {"ok": True, "id": pid, "file": str(target), "hasUi": bool(ui_code)}

    def find_plugin_file(self, plugin_id: str) -> dict | None:
        """按插件 ID 找源文件：精确匹配文件名，兼容连字符/下划线写法（如 hello-ui ↔ hello_ui.py）。"""
        pid = str(plugin_id or "").strip()
        if not ID_RE.fullmatch(pid):
            return None
        files = {f["id"]: f for f in self.list_files()}
        if pid in files:
            return files[pid]
        norm = pid.replace("-", "_").lower()
        for fid, f in files.items():
            if fid.replace("-", "_").lower() == norm:
                return f
        return None

    def update(self, plugin_id: str, code: str | None = None, ui_code: str | None = None) -> dict:
        """更新已安装插件（用户目录）的后端代码 / UI 模块；内置插件只读，需先安装同 ID 覆盖副本。"""
        pid = str(plugin_id or "").strip()
        if not ID_RE.fullmatch(pid):
            return {"ok": False, "error": "插件 ID 非法"}
        item = self.find_plugin_file(pid)
        if item is None:
            return {"ok": False, "error": "插件不存在"}
        if item.get("builtin"):
            return {"ok": False, "builtin": True,
                    "error": "内置插件只读，不能直接修改；请通过「安装」同 ID 插件到用户目录进行覆盖"}
        if code is None and ui_code is None:
            return {"ok": False, "error": "缺少要更新的内容：code 或 uiCode"}
        target = self.user_dir / f"{pid}.py"
        if code is not None:
            if not isinstance(code, str) or not code.strip():
                return {"ok": False, "error": "插件代码 code 不能为空"}
            _atomic_write(target, code.rstrip() + "\n")
        if ui_code is not None:
            ui_path = self.user_dir / "ui" / f"{pid}.js"
            if isinstance(ui_code, str) and ui_code.strip():
                _atomic_write(ui_path, ui_code.rstrip() + "\n")
            else:
                try:
                    ui_path.unlink(missing_ok=True)
                except OSError:
                    pass
        self._file_hashes = self._snapshot(self.list_files())
        return {"ok": True, "id": pid, "file": str(target),
                "hasUi": bool(self.ui_module_path(pid))}

    def uninstall(self, plugin_id: str) -> dict:
        pid = str(plugin_id or "").strip()
        if not ID_RE.fullmatch(pid):
            return {"ok": False, "error": "插件 ID 非法"}
        removed = False
        for path in (self.user_dir / f"{pid}.py", self.user_dir / "ui" / f"{pid}.js"):
            try:
                if path.is_file():
                    path.unlink()
                    removed = True
            except OSError:
                pass
        if not removed:
            # 内置插件不可删除，只能停用
            return self.set_enabled(pid, False) | {"disabledInstead": True}
        self.config_store.delete(pid)
        self.set_enabled(pid, True)
        self._file_hashes = self._snapshot(self.list_files())
        return {"ok": True, "id": pid, "removed": True}

    # ---------- 加载 ----------
    def _load_module(self, item: dict):
        path = item["file"]
        unique = f"credit_atlas_plugin_{item['id']}_{hashlib.sha256(str(path).encode()).hexdigest()[:12]}"
        spec = importlib.util.spec_from_file_location(unique, str(path))
        if spec is None or spec.loader is None:
            raise ImportError(f"无法创建模块 spec: {path}")
        mod = importlib.util.module_from_spec(spec)
        sys.modules[unique] = mod
        try:
            spec.loader.exec_module(mod)
        except Exception:
            sys.modules.pop(unique, None)
            raise
        return mod

    def load(self, app_services: dict | None = None, logger: Any = None,
             force: bool = False) -> dict[str, Any]:
        """加载所有已启用插件，原子替换路由表；返回 {routes, manifests, errors, slots}。"""
        services = dict(self.app_services)
        if app_services:
            services.update(app_services)
        log = logger or self.logger
        files = self.list_files()
        snapshot = self._snapshot(files)
        if not force and not self.needs_reload() and self.manifests:
            return {"routes": dict(self.routes), "manifests": list(self.manifests),
                    "errors": dict(self.errors), "slots": list(self.slots)}

        disabled = set(self.load_state().get("disabled") or [])
        next_routes: dict[str, Any] = {}
        next_manifests: list[dict] = []
        errors: dict[str, str] = {}
        hub = services.get("provider_hub")
        if hub is not None and callable(getattr(hub, "clear", None)):
            try:
                hub.clear()
            except Exception:
                pass

        for item in files:
            pid = item["id"]
            if pid in disabled:
                continue
            try:
                mod = self._load_module(item)
                pl = getattr(mod, "plugin", None)
                if pl is None:
                    default = getattr(mod, "default", None)
                    if isinstance(default, dict):
                        pl = default
                    elif callable(getattr(mod, "apply", None)):
                        pl = {
                            "id": pid,
                            "apply": getattr(mod, "apply"),
                            "inject": getattr(mod, "inject", []),
                            "configSchema": getattr(mod, "Config", getattr(mod, "configSchema", None)),
                        }
                    else:
                        continue
                if not isinstance(pl, dict):
                    raise TypeError("plugin 必须是字典")
                plugin_id = str(pl.get("id") or pid).strip()
                if not ID_RE.fullmatch(plugin_id):
                    raise ValueError(f"插件 ID 非法: {plugin_id}")
                api_version = pl.get("apiVersion", 1)
                if int(api_version) != 1:
                    raise ValueError(f"apiVersion 仅支持 1，收到 {api_version}")

                schema = pl.get("configSchema") or pl.get("Config")
                config = self.config_store.get(plugin_id, schema if isinstance(schema, dict) else None)
                if isinstance(schema, dict):
                    validated = self.config_store.set(plugin_id, schema, config)
                    if not validated.get("ok"):
                        raise ValueError(f"Config 校验失败: {validated['error']}")
                    config = validated["config"]

                registered: list[str] = []

                def register_route(method: str, path: str, handler: Any, _pid: str = plugin_id, _out: list = registered):
                    m = str(method or "GET").upper()
                    p = str(path or "")
                    if not p.startswith("/"):
                        p = "/" + p
                    key = f"{m} {p}"
                    next_routes[key] = _normalize_handler(handler)
                    _out.append(key)
                    return key

                ctx = {
                    "registerRoute": register_route,
                    "register_route": register_route,
                    "register_provider": (lambda pid, hooks, _h=hub: (_h.register(pid, hooks) if _h is not None else None)),
                    "provider_hub": hub,
                    "logger": log,
                    "config": config,
                    "app_services": services,
                    # Cordis 风格别名，便于插件访问核心服务
                    "db": services.get("db"),
                    "auth": services.get("auth"),
                    "store": services.get("store"),
                    "cache": services.get("cache"),
                    "rbac": services.get("rbac"),
                    "platform": services.get("platform"),
                    "effect": lambda fn: fn,
                    "on": lambda event, fn: fn,
                }
                apply_fn = pl.get("apply")
                on_load = pl.get("onLoad") or pl.get("on_load")
                result = None
                if callable(apply_fn):
                    result = apply_fn(ctx, config)
                elif callable(on_load):
                    result = on_load(ctx)
                if result is not None and hasattr(result, "__await__"):
                    import asyncio
                    try:
                        asyncio.get_running_loop()
                    except RuntimeError:
                        asyncio.run(result)
                    else:
                        # 已在事件循环中：提交为后台任务，不阻塞主流程
                        asyncio.get_running_loop().create_task(result)

                ui = pl.get("ui")
                if ui is None and self.ui_module_path(plugin_id):
                    ui = {"id": plugin_id, "module": f"/api/ui/plugins/{plugin_id}/module"}
                manifest = {
                    "id": plugin_id,
                    "name": pl.get("name") or pl.get("meta", {}).get("name") or plugin_id,
                    "version": pl.get("version") or "1.0.0",
                    "apiVersion": 1,
                    "description": pl.get("description") or pl.get("meta", {}).get("description") or "",
                    "capabilities": list(pl.get("capabilities") or []),
                    "ui": ui,
                    "color": pl.get("color") or "",
                    "glyph": pl.get("glyph") or "",
                    "providerName": pl.get("providerName") or "",
                    "tag": pl.get("tag") or "",
                    "configSchema": schema,
                    "config": config,
                    "slots": list(pl.get("slots") or []),
                    "routes": registered,
                    "builtin": bool(item.get("builtin")),
                    "enabled": True,
                    "inject": list(pl.get("inject") or []),
                    "uiModulePath": self.ui_module_path(plugin_id),
                }
                next_manifests.append(manifest)
            except Exception as exc:
                msg = str(exc).strip()[:300] or exc.__class__.__name__
                errors[pid] = msg
                try:
                    log.error("[plugins] load failed %s: %s", pid, msg)
                except Exception:
                    pass

        # 原子替换运行态
        self.routes = next_routes
        self.manifests = next_manifests
        self.errors = errors
        self._file_hashes = snapshot
        return {"routes": dict(next_routes), "manifests": list(next_manifests),
                "errors": dict(errors), "slots": list(self.slots)}

    def slots_for(self, slot_name: str) -> list[dict]:
        """返回注册到指定 slot 的 UI 模块清单。"""
        out = []
        for manifest in self.manifests:
            if slot_name in (manifest.get("slots") or []) or (manifest.get("ui") or {}).get("slot") == slot_name:
                out.append({"id": manifest["id"], "ui": manifest.get("ui")})
        return out


def cors_allowed_origins(settings_obj: Any = None) -> list[str]:
    cfg = settings_obj or settings
    out: list[str] = []
    for origin in list(getattr(cfg, "cors_origins", []) or []) + [getattr(cfg, "frontend_origin", "") or ""]:
        value = str(origin).strip().rstrip("/")
        if value and value not in out:
            out.append(value)
    return out


__all__ = [
    "PluginConfigStore", "PluginManager", "DEFAULT_SLOTS", "cors_allowed_origins",
]
