"""插件管理器：参考插件化 manifest 驱动、目录热加载与配置校验。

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
import threading
import time
import traceback
from pathlib import Path
from typing import Any

from .config import settings

ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")

# 系统必需、永远不可删除的插件（硬保底）：即使 plugin-manager.json 被清空或被篡改，
# 也无法卸载/停用这些插件，避免「把插件市场管理工具自己删掉」导致插件体系失联。
# 核心插件（不可卸载）：插件管理器自身 + 账号中枢（各平台账号统一入口）
ALWAYS_PROTECTED = {"plugin-manager", "account-hub"}

# 插件包允许的文件后缀（zip 安装时逐文件校验）
PACKAGE_ALLOWED_SUFFIXES = (".py", ".js", ".json", ".md", ".txt")
PACKAGE_MAX_BYTES = 5 * 1024 * 1024          # zip 本体上限
PACKAGE_MAX_FILES = 200                       # 文件数上限
PACKAGE_MAX_UNZIPPED = 20 * 1024 * 1024       # 解压后总大小上限


def _plugin_cache_store(plugin_id: str):
    """插件专属缓存（DATA_DIR/cache/plugins/<plugin_id>/），插件写不到别人目录。"""
    try:
        from .cache_store import plugin_cache
        return plugin_cache(plugin_id)
    except Exception:
        return None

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


def _atomic_write_bytes(path: Path, data: bytes, mode: int = 0o600) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp-{os.getpid()}-{secrets.token_hex(4)}")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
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
        self.error_details: dict[str, dict] = {}
        self.quarantined: dict[str, dict] = {}
        self.startup_report: dict[str, Any] = {}
        self._file_hashes: dict[str, str] = {}
        # 插件写操作（安装/更新/卸载/启停/保护标注）互斥，避免并发写坏状态文件
        self._lock = threading.RLock()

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

    # ---------- 内置插件保护（不可删除） ----------
    @staticmethod
    def _norm_pid(pid: Any) -> str:
        """插件 id 归一化：下划线/连字符写法等价（plugin_manager == plugin-manager）。"""
        return str(pid or "").strip().replace("_", "-").lower()

    def protected_ids(self) -> set[str]:
        """当前受保护（内置、不可删除）的插件集合：state.protected ∪ ALWAYS_PROTECTED。"""
        st = self.load_state()
        listed = st.get("protected") if isinstance(st.get("protected"), list) else []
        out = {str(x) for x in listed if isinstance(x, str) and x.strip()}
        out |= set(ALWAYS_PROTECTED)
        return out

    def is_protected(self, plugin_id: str) -> bool:
        want = self._norm_pid(plugin_id)
        return any(self._norm_pid(x) == want for x in self.protected_ids())

    def set_protected(self, plugin_id: str, protected: bool = True) -> dict:
        """标注/取消「内置插件（不可删除）」。由插件市场管理工具调用；ALWAYS_PROTECTED 永不可取消。"""
        pid = str(plugin_id or "").strip()
        if not ID_RE.fullmatch(pid):
            return {"ok": False, "error": "插件 ID 非法"}
        with self._lock:
            st = self.load_state()
            cur = set(self.protected_ids())
            if protected:
                cur.add(pid)
            else:
                if self._norm_pid(pid) in {self._norm_pid(x) for x in ALWAYS_PROTECTED}:
                    return {"ok": False, "code": "plugin_protected",
                            "error": "系统必需插件（插件市场管理工具）不可取消保护"}
                cur.discard(pid)
            st["protected"] = sorted({x for x in cur
                                     if self._norm_pid(x) not in {self._norm_pid(a) for a in ALWAYS_PROTECTED}})
            st["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z"
            self.save_state(st)
        return {"ok": True, "id": pid, "protected": bool(protected)}

    def set_enabled(self, plugin_id: str, enabled: bool) -> dict:
        pid = str(plugin_id or "").strip()
        if not ID_RE.fullmatch(pid):
            return {"ok": False, "error": "插件 ID 非法"}
        if not enabled and any(self._norm_pid(pid) == self._norm_pid(x) for x in ALWAYS_PROTECTED):
            return {"ok": False, "code": "plugin_protected",
                    "error": "系统必需插件（插件市场管理工具）不可停用"}
        st = self.load_state()
        disabled = set(st.get("disabled") or [])
        if enabled:
            disabled.discard(pid)
        else:
            disabled.add(pid)
        st["disabled"] = sorted(disabled)
        if enabled and isinstance(st.get("quarantined"), dict):
            norm = pid.replace("_", "-").lower()
            for k in list(st["quarantined"].keys()):
                if k == pid or str(k).replace("_", "-").lower() == norm:
                    st["quarantined"].pop(k, None)
        st["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z"
        self.save_state(st)
        return {"ok": True, "id": pid, "enabled": bool(enabled)}

    # ---------- 文件发现 ----------
    def _bundle_dirs(self) -> list[Path]:
        """插件根目录 plugins/（每个插件独立目录，内含 backend/ 与 ui/）。"""
        base = Path(self.builtin_dir).resolve()
        root = base.parent.parent if base.name == "backend" else base
        return [root] if root.is_dir() else []

    def list_files(self) -> list[dict]:
        found: dict[str, dict] = {}
        for root in self._bundle_dirs():
            try:
                names = sorted(n for n in os.listdir(root)
                               if (root / n / "backend" / "plugin.py").is_file())
            except OSError:
                continue
            for pid in names:
                if not ID_RE.fullmatch(pid):
                    continue
                found[pid] = {"id": pid, "file": root / pid / "backend" / "plugin.py",
                              "bundleDir": root / pid, "builtin": True}
        # 兼容扁平 *.py（用户热安装目录、以及测试夹具目录）；排除一体化入口 plugin.py
        for directory in (self.builtin_dir, self.user_dir):
            try:
                names = sorted(n for n in os.listdir(directory)
                               if n.endswith(".py") and n not in ("__init__.py", "plugin.py")
                               and not n.startswith("."))
            except OSError:
                continue
            for name in names:
                pid = name[:-3]
                if ID_RE.fullmatch(pid):
                    found[pid] = {"id": pid, "file": directory / name,
                                  "builtin": directory == self.builtin_dir}
        return [found[k] for k in sorted(found)]

    def ui_module_path(self, plugin_id: str) -> str | None:
        pid = str(plugin_id or "")
        if not ID_RE.fullmatch(pid):
            return None
        for root in self._bundle_dirs():
            p = root / pid / "ui" / "ui.js"
            if p.is_file() and p.stat().st_size > 0:
                return str(p)
        for d in (self.user_dir / "ui", self.builtin_dir / "ui"):
            p = d / f"{pid}.js"
            if p.is_file() and p.stat().st_size > 0:
                return str(p)
        return None

    @staticmethod
    def _file_sig(path: Path) -> str:
        try:
            st = path.stat()
            return f"{st.st_size}:{int(st.st_mtime * 1000)}"
        except OSError:
            return "missing"

    def _extra_files(self, item: dict) -> list[Path]:
        """插件附属文件：<stem>_impl/** 与 ui/<id>.js（都必须进热加载指纹）。

        旧实现只算入口 .py 一个文件的大小/mtime，导致「只改了 impl/ 子模块」时指纹不变、
        热加载不触发；这里一并纳入。
        """
        out: list[Path] = []
        entry = Path(item["file"])
        stem = entry.stem
        impl_dir = entry.parent / f"{stem}_impl"
        if impl_dir.is_dir():
            try:
                for p in sorted(impl_dir.rglob("*")):
                    if p.is_file() and "__pycache__" not in p.parts:
                        out.append(p)
            except OSError:
                pass
        pid = str(item.get("id") or stem)
        names = {stem, pid, stem.replace("_", "-"), pid.replace("_", "-"),
                 stem.replace("-", "_"), pid.replace("-", "_")}
        for d in (self.user_dir / "ui", entry.parent / "ui", self.builtin_dir.parent / "ui"):
            for n in names:
                p = d / f"{n}.js"
                try:
                    if p.is_file():
                        out.append(p)
                except OSError:
                    pass
        bdir = item.get("bundleDir")
        if bdir:
            for n in ("ui/ui.js", "manifest.json"):
                p = Path(bdir) / n
                if p.is_file():
                    out.append(p)
            impl = Path(bdir) / "backend" / f"{stem}_impl"
            if impl.is_dir():
                try:
                    for p in sorted(impl.rglob("*")):
                        if p.is_file() and "__pycache__" not in p.parts:
                            out.append(p)
                except OSError:
                    pass
        return out

    def _snapshot(self, files: list[dict]) -> dict[str, str]:
        out: dict[str, str] = {}
        for item in files:
            parts = [self._file_sig(Path(item["file"]))]
            for p in self._extra_files(item):
                parts.append(f"{p.name}:{self._file_sig(p)}")
            out[item["id"]] = "|".join(parts)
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
        if isinstance(st.get("quarantined"), dict):
            st["quarantined"].pop(pid, None)
        st["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z"
        self.save_state(st)
        self._file_hashes = self._snapshot(self.list_files())
        return {"ok": True, "id": pid, "file": str(target), "hasUi": bool(ui_code)}

    # ---------- 多文件插件包（入口 .py + <stem>_impl/ + ui/<id>.js） ----------
    def tracked_files(self, plugin_id: str) -> list[Path]:
        """该插件在用户安装目录里的全部文件（入口、impl 目录、ui 模块），用于备份/清理。"""
        pid = str(plugin_id or "").strip()
        out: list[Path] = []
        if not ID_RE.fullmatch(pid):
            return out
        stems = {pid, pid.replace("-", "_")}
        for stem in stems:
            p = self.user_dir / f"{stem}.py"
            if p.is_file():
                out.append(p)
            impl = self.user_dir / f"{stem}_impl"
            if impl.is_dir():
                try:
                    out.extend(x for x in impl.rglob("*") if x.is_file() and "__pycache__" not in x.parts)
                except OSError:
                    pass
        for n in stems:
            p = self.user_dir / "ui" / f"{n}.js"
            if p.is_file():
                out.append(p)
        return out

    def backup_plugin(self, plugin_id: str) -> dict:
        """把该插件在用户装目录的现有文件读成内存快照（键=相对 user_dir 的 posix 路径）。"""
        snap: dict[str, bytes] = {}
        for p in self.tracked_files(plugin_id):
            try:
                snap[p.relative_to(self.user_dir).as_posix()] = p.read_bytes()
            except OSError:
                pass
        return snap

    def restore_plugin(self, plugin_id: str, snap: dict[str, bytes]) -> None:
        """回滚：删掉该插件现有用户文件，再把快照原样写回。"""
        for p in self.tracked_files(plugin_id):
            try:
                p.unlink()
            except OSError:
                pass
        for rel, data in (snap or {}).items():
            _atomic_write_bytes(self.user_dir / rel, data)
        self._file_hashes = self._snapshot(self.list_files())

    @staticmethod
    def validate_package_files(files: Any) -> tuple[dict[str, bytes] | None, str]:
        """校验插件包的文件表：相对路径、无穿越、后缀白名单、有入口、尺寸/数量上限。"""
        if not isinstance(files, dict) or not files:
            return None, "插件包为空"
        if len(files) > PACKAGE_MAX_FILES:
            return None, f"插件包文件数超过上限 {PACKAGE_MAX_FILES}"
        out: dict[str, bytes] = {}
        total = 0
        for raw_name, content in files.items():
            raw = str(raw_name or "").replace("\\", "/")
            if not raw or raw.startswith("/") or ".." in raw.split("/"):
                return None, f"非法路径：{raw_name!r}"
            name = raw[2:] if raw.startswith("./") else raw
            if not name:
                return None, f"非法路径：{raw_name!r}"
            if any(part in ("", ".", "__pycache__") for part in name.split("/")):
                continue
            low = name.lower()
            if not low.endswith(PACKAGE_ALLOWED_SUFFIXES):
                return None, f"不允许的文件类型：{name}"
            data = content.encode("utf-8") if isinstance(content, str) else bytes(content)
            total += len(data)
            if total > PACKAGE_MAX_UNZIPPED:
                return None, "插件包解压后体积超过上限"
            out[name] = data
        if not out:
            return None, "插件包里没有可用文件"
        if not any(n.count("/") == 0 and n.endswith(".py") for n in out):
            return None, "插件包缺少入口 .py 文件"
        return out, ""

    def install_package(self, plugin_id: str, files: dict[str, bytes]) -> dict:
        """安装/覆盖多文件插件包（写用户目录）；返回 {ok, id, files, backedUp} 。"""
        pid = str(plugin_id or "").strip()
        if not ID_RE.fullmatch(pid):
            return {"ok": False, "error": "插件 ID 只允许字母/数字/下划线/连字符，1-64 位"}
        checked, err = self.validate_package_files(files)
        if checked is None:
            return {"ok": False, "error": err}
        # 入口文件名必须是 <id>.py 或 <id 下划线化>.py，避免装错包
        top = sorted(n for n in checked if n.count("/") == 0 and n.endswith(".py"))
        ok_names = sorted({f"{pid}.py", f"{pid.replace('-', '_')}.py"})
        if not any(n in ok_names for n in top):
            return {"ok": False, "error": "插件包入口文件名必须是 " + " 或 ".join(ok_names)}
        with self._lock:
            backup = self.backup_plugin(pid)
            for name, data in checked.items():
                _atomic_write_bytes(self.user_dir / name, data)
            st = self.load_state()
            disabled = set(st.get("disabled") or [])
            disabled.discard(pid)
            st["disabled"] = sorted(disabled)
            if isinstance(st.get("quarantined"), dict):
                st["quarantined"].pop(pid, None)
            st["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z"
            self.save_state(st)
            self._file_hashes = self._snapshot(self.list_files())
            self._clear_quarantine(pid)
        return {"ok": True, "id": pid, "files": sorted(checked), "backedUp": len(backup)}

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
        self._clear_quarantine(pid)
        return {"ok": True, "id": pid, "file": str(target),
                "hasUi": bool(self.ui_module_path(pid))}

    def _cascade_cleanup(self, pid: str) -> dict:
        """卸载插件时的平台级联清理；失败不阻断卸载本身。"""
        try:
            from . import platform_lifecycle
            from . import provider_hub as _hub
            from .plugin_runtime import PLUGIN_RESULT
            pname = ""
            for m in (PLUGIN_RESULT.get("manifests") or []):
                if str(m.get("id") or "").lower() == pid.lower():
                    pname = str(m.get("providerName") or "")
                    break
            hook = _hub.get(pid) or (_hub.get(pname) if pname else None) or {}
            cred_fn = hook.get("cleanup_credentials") if isinstance(hook, dict) else None
            return platform_lifecycle.on_plugin_uninstalled(pid, pname or None, cred_fn)
        except Exception as exc:
            return {"error": str(exc)[:200]}

    def uninstall(self, plugin_id: str) -> dict:
        pid = str(plugin_id or "").strip()
        if not ID_RE.fullmatch(pid):
            return {"ok": False, "error": "插件 ID 非法"}
        # 内置（受保护）插件不可删除：这是核心级强制，不依赖 UI / 调用方自觉
        if self.is_protected(pid):
            return {"ok": False, "code": "plugin_protected",
                    "error": "内置插件不可删除（插件管理器保护的必需插件）"}
        with self._lock:
            # 平台级联清理：插件自带 cleanup_credentials 钩子先执行（私有凭据收尾），
            # 核心兜底清 platform.json 公共状态（账号/模型绑定/不可用/签到/钩子）。
            self._last_lifecycle = self._cascade_cleanup(pid)
            removed = False
            for path in self.tracked_files(pid):
                try:
                    path.unlink()
                    removed = True
                except OSError:
                    pass
            # 清理空的 impl 目录
            for stem in {pid, pid.replace("-", "_")}:
                d = self.user_dir / f"{stem}_impl"
                try:
                    if d.is_dir() and not any(d.iterdir()):
                        d.rmdir()
                except OSError:
                    pass
            if not removed:
                # 内置目录插件不可删除，只能停用
                if self._norm_pid(pid) in {self._norm_pid(x) for x in ALWAYS_PROTECTED}:
                    return {"ok": False, "code": "plugin_protected",
                            "error": "系统必需插件不可删除"}
                return self.set_enabled(pid, False) | {"disabledInstead": True}
            self.config_store.delete(pid)
            self.set_enabled(pid, True)
            self._file_hashes = self._snapshot(self.list_files())
            return {"ok": True, "id": pid, "removed": True}

    # ---------- 启动校验 / 失败隔离 / 错误日志 ----------
    def _write_error_log(self, record: dict) -> None:
        """统一日志目录：logs/plugins/<plugin_id>/load-errors.log 与 errors.log。"""
        try:
            from . import error_log as _el
            pid = str(record.get("pluginId") or record.get("id") or "unknown")
            _el.plugin_load_error(pid, str(record.get("stage") or "unknown"),
                                  str(record.get("error") or ""),
                                  component="plugin_manager", origin="plugin_load",
                                  file=record.get("file") or "",
                                  fingerprint=record.get("fingerprint") or "",
                                  traceback=record.get("traceback") or "")
        except Exception as exc:
            # 最后兜底：统一目录仍写不进去时，写 DATA_DIR/plugin-errors.log 并输出 stdout
            try:
                from . import data_paths as _dp
                path = _dp.archive_path("plugin-errors.log")
                path.parent.mkdir(parents=True, exist_ok=True)
                with open(path, "a", encoding="utf-8") as fh:
                    fh.write(json.dumps(record, ensure_ascii=False) + "\n")
            except Exception:
                pass
            print(f"[plugin-errors] fallback: {exc}", flush=True)

    def _clear_quarantine(self, plugin_id: str) -> None:
        st = self.load_state()
        q = st.get("quarantined")
        if not isinstance(q, dict):
            return
        norm = str(plugin_id).replace("_", "-").lower()
        hit = [k for k in q if k == plugin_id or str(k).replace("_", "-").lower() == norm]
        if hit:
            for k in hit:
                q.pop(k, None)
            st["quarantined"] = q
            self.save_state(st)

    def get_quarantine(self) -> dict:
        st = self.load_state()
        q = st.get("quarantined")
        return q if isinstance(q, dict) else {}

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
        """加载所有已启用插件：逐插件启动校验，失败记录日志并隔离（不中断其它插件与系统启动）。"""
        services = dict(self.app_services)
        if app_services:
            services.update(app_services)
        log = logger or self.logger
        # 一体化插件目录加入 sys.path：plugin.py 内的 `from <stem>_impl import ...` 可解析
        for bdir in self._bundle_dirs():
            for pid in os.listdir(bdir):
                d = bdir / pid / "backend"
                if d.is_dir() and str(d) not in sys.path:
                    sys.path.insert(0, str(d))
        files = self.list_files()
        snapshot = self._snapshot(files)
        if not force and not self.needs_reload() and self.manifests:
            return {"routes": dict(self.routes), "manifests": list(self.manifests),
                    "errors": dict(self.errors), "errorDetails": dict(self.error_details),
                    "quarantined": dict(self.quarantined), "summary": dict(self.startup_report),
                    "slots": list(self.slots)}

        state = self.load_state()
        disabled = set(state.get("disabled") or [])
        prev_q = state.get("quarantined") if isinstance(state.get("quarantined"), dict) else {}
        next_routes: dict[str, Any] = {}
        next_manifests: list[dict] = []
        errors: dict[str, str] = {}
        details: dict[str, dict] = {}
        quarantined: dict[str, dict] = {}
        loaded_ids: set[str] = set()
        stats = {"loaded": 0, "failed": 0, "disabled": 0, "quarantined": 0}
        hub = services.get("provider_hub")
        if hub is not None and callable(getattr(hub, "clear", None)):
            try:
                hub.clear()
            except Exception:
                pass
        try:
            from . import rotation_hub as _rotation_hub
            _rotation_hub.clear()
        except Exception:
            pass

        def _fail(pid: str, stage: str, exc: BaseException, item: dict, plugin_id: str = "") -> None:
            msg = str(exc).strip()[:300] or exc.__class__.__name__
            tb = traceback.format_exc()[:4000]
            rec = {"id": pid, "pluginId": plugin_id or pid, "stage": stage, "error": msg,
                   "traceback": tb, "file": str(item.get("file") or ""),
                   "fingerprint": snapshot.get(pid), "at": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())}
            errors[pid] = f"{stage}: {msg}"
            details[pid] = rec
            quarantined[pid] = rec
            stats["failed"] += 1
            self._write_error_log(rec)
            try:
                log.error("[plugins] FAILED id=%s stage=%s error=%s", pid, stage, msg)
            except Exception:
                pass
            try:
                print(f"[plugins] FAILED id={pid} stage={stage} error={msg}", flush=True)
            except Exception:
                pass

        for item in files:
            pid = item["id"]
            if pid in disabled:
                stats["disabled"] += 1
                continue
            fp = snapshot.get(pid)
            oldq = prev_q.get(pid) if isinstance(prev_q.get(pid), dict) else None
            if oldq and oldq.get("fingerprint") == fp:
                # 上次启动失败且文件未变：直接隔离跳过，但错误仍然可见（接口/日志）
                quarantined[pid] = oldq
                errors[pid] = f"quarantined({oldq.get('stage')}): {oldq.get('error')}"
                details[pid] = {**oldq, "quarantined": True, "file": str(item["file"])}
                stats["quarantined"] += 1
                try:
                    log.warning("[plugins] SKIP quarantined id=%s stage=%s error=%s", pid, oldq.get("stage"), oldq.get("error"))
                except Exception:
                    pass
                continue
            staged_routes: dict[str, Any] = {}
            staged_providers: dict[str, tuple[str, dict]] = {}
            registered: list[str] = []
            stage = "read"
            plugin_id = ""
            try:
                path = item["file"]
                try:
                    src = path.read_text(encoding="utf-8")
                except Exception as exc:
                    raise RuntimeError(f"读取失败: {exc}") from exc
                stage = "syntax"
                try:
                    compile(src, str(path), "exec")
                except SyntaxError as exc:
                    raise ValueError(f"语法错误 line {exc.lineno}: {exc.msg}") from exc
                stage = "import"
                mod = self._load_module(item)
                stage = "manifest"
                pl = getattr(mod, "plugin", None)
                if pl is None:
                    default = getattr(mod, "default", None)
                    if isinstance(default, dict):
                        pl = default
                    elif callable(getattr(mod, "apply", None)):
                        pl = {
                            "id": pid, "apply": getattr(mod, "apply"),
                            "inject": getattr(mod, "inject", []),
                            "configSchema": getattr(mod, "Config", getattr(mod, "configSchema", None)),
                        }
                    else:
                        raise ValueError("缺少 plugin 清单或 apply 入口")
                if not isinstance(pl, dict):
                    raise TypeError("plugin 必须是字典")
                plugin_id = str(pl.get("id") or pid).strip()
                if not ID_RE.fullmatch(plugin_id):
                    raise ValueError(f"插件 ID 非法: {plugin_id}")
                if pid in disabled or plugin_id in disabled:
                    stats["disabled"] += 1
                    continue
                if plugin_id in loaded_ids:
                    raise ValueError(f"插件 ID 重复: {plugin_id}")
                api_version = pl.get("apiVersion", 1)
                try:
                    api_int = int(api_version)
                except Exception as exc:
                    raise ValueError(f"apiVersion 非法: {api_version}") from exc
                if api_int != 1:
                    raise ValueError(f"apiVersion 仅支持 1，收到 {api_version}")
                caps = pl.get("capabilities")
                if caps is not None and not isinstance(caps, list):
                    raise ValueError("capabilities 必须是数组")
                ui_pl = pl.get("ui")
                if isinstance(ui_pl, dict) and not ui_pl.get("module") and not ui_pl:
                    ui_pl = None  # 空 dict（如 {"region": False} 形态之外的无键声明）→ 走自动发现
                if ui_pl is not None and not isinstance(ui_pl, dict):
                    raise ValueError("ui 必须是对象")
                schema = pl.get("configSchema") or pl.get("Config")
                if schema is not None and not isinstance(schema, dict):
                    raise ValueError("configSchema 必须是对象")
                apply_fn = pl.get("apply")
                on_load = pl.get("onLoad") or pl.get("on_load")
                init_fn = apply_fn if callable(apply_fn) else (on_load if callable(on_load) else None)
                if init_fn is None:
                    raise ValueError("缺少可调用的 on_load / onLoad / apply")
                stage = "config"
                config = self.config_store.get(plugin_id, schema if isinstance(schema, dict) else None)
                if isinstance(schema, dict):
                    validated = self.config_store.set(plugin_id, schema, config)
                    if not validated.get("ok"):
                        raise ValueError(f"Config 校验失败: {validated['error']}")
                    config = validated["config"]

                def register_route(method: str, rpath: str, handler: Any):
                    m = str(method or "GET").upper()
                    if m not in ("GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"):
                        raise ValueError(f"不支持的 HTTP 方法: {method}")
                    p = str(rpath or "")
                    if not p:
                        raise ValueError("路由路径为空")
                    if not p.startswith("/"):
                        p = "/" + p
                    if not callable(handler):
                        raise ValueError(f"路由处理器不可调用: {m} {p}")
                    key = f"{m} {p}"
                    if key in staged_routes or key in next_routes:
                        raise ValueError(f"路由冲突: {key}")
                    staged_routes[key] = _normalize_handler(handler)
                    registered.append(key)
                    return key

                def register_provider(platform: str, hooks: dict[str, Any], _sp=staged_providers):
                    pkey = str(platform or "").strip().lower()
                    if not pkey:
                        raise ValueError("provider platform 不能为空")
                    if not isinstance(hooks, dict):
                        raise ValueError("provider hooks 必须是字典")
                    if pkey in _sp or (hub is not None and hasattr(hub, "get") and hub.get(pkey)):
                        raise ValueError(f"供应商钩子冲突: {pkey}")
                    _sp[pkey] = (str(platform).strip(), hooks)

                ctx = {
                    "registerRoute": register_route,
                    "register_route": register_route,
                    "register_provider": register_provider,
                    "plugin_admin": services.get("plugin_admin"),
                    "plugin_manager": services.get("plugin_manager"),
                    "provider_hub": hub,
                    "logger": log,
                    "config": config,
                    "app_services": services,
                    "db": services.get("db"),
                    "auth": services.get("auth"),
                    "store": services.get("store"),
                    "cache": _plugin_cache_store(plugin_id),
                    "rbac": services.get("rbac"),
                    "platform": services.get("platform"),
                    "effect": lambda fn: fn,
                    "on": lambda event, fn: fn,
                }
                stage = "on_load"
                result = apply_fn(ctx, config) if callable(apply_fn) else init_fn(ctx)
                if result is not None and hasattr(result, "__await__"):
                    try:
                        result.close()
                    except Exception:
                        pass
                    raise ValueError("on_load/apply 返回了 awaitable；启动校验要求同步初始化（异步任务请在插件内自行 create_task 并捕获异常）")
                # 成功后才提交：路由、provider 钩子、manifest 一起生效；失败则全部丢弃
                for k, v in staged_routes.items():
                    if k in next_routes:
                        raise ValueError(f"路由冲突: {k}")
                next_routes.update(staged_routes)
                if hub is not None and hasattr(hub, "register"):
                    for _pkey, (orig_platform, hooks) in staged_providers.items():
                        hub.register(orig_platform, hooks)
                loaded_ids.add(plugin_id)
                ui = ui_pl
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
                    "models": list(pl.get("models") or []) if isinstance(pl.get("models"), list) else [],
                    "configSchema": schema,
                    "config": config,
                    "slots": list(pl.get("slots") or []),
                    "routes": registered,
                    "builtin": bool(item.get("builtin")),
                    "protected": self.is_protected(plugin_id),
                    "enabled": True,
                    "inject": list(pl.get("inject") or []),
                    "uiModulePath": self.ui_module_path(plugin_id),
                }
                next_manifests.append(manifest)
                stats["loaded"] += 1
                try:
                    log.info("[plugins] loaded id=%s version=%s routes=%d", plugin_id, manifest["version"], len(registered))
                except Exception:
                    pass
            except BaseException as exc:
                _fail(pid, stage, exc, item, plugin_id)
                continue

        # 持久化隔离表：只保留当前失败的；文件改动/成功加载/卸载后自动解除
        if quarantined != prev_q:
            try:
                st = self.load_state()
                st["quarantined"] = quarantined
                st["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z"
                self.save_state(st)
            except Exception:
                pass
        self.routes = next_routes
        self.manifests = next_manifests
        self.errors = errors
        self.error_details = details
        self.quarantined = quarantined
        self.startup_report = {"at": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
                               **stats, "total": len(files)}
        self._file_hashes = snapshot
        try:
            log.info("[plugins] load summary: loaded=%s failed=%s quarantined=%s disabled=%s total=%s",
                     stats["loaded"], stats["failed"], stats["quarantined"], stats["disabled"], len(files))
        except Exception:
            pass
        try:
            print(f"[plugins] summary loaded={stats['loaded']} failed={stats['failed']} "
                  f"quarantined={stats['quarantined']} disabled={stats['disabled']} total={len(files)}", flush=True)
        except Exception:
            pass
        return {"routes": dict(next_routes), "manifests": list(next_manifests),
                "errors": dict(errors), "errorDetails": dict(details),
                "quarantined": dict(quarantined), "summary": dict(self.startup_report),
                "slots": list(self.slots)}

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
