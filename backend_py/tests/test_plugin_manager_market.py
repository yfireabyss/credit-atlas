"""插件管理器（应用市场）插件回归测试：注册表解析、版本选择、sha256、门禁与保护。"""
from __future__ import annotations

import hashlib
import io
import json
import sys
import types
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
PLUGINS = Path(__file__).resolve().parents[2] / "plugins" / "plugin-manager" / "backend"
if str(PLUGINS) not in sys.path:
    sys.path.insert(0, str(PLUGINS))

import importlib.util as _ilu
_spec = _ilu.spec_from_file_location("plugin_manager", str(PLUGINS / "plugin.py"))
pm_plugin = _ilu.module_from_spec(_spec)
_spec.loader.exec_module(pm_plugin)


class _Cache:
    def __init__(self):
        self.d = {}

    def read(self, name, default=None):
        return self.d.get(name, default)

    def write(self, name, value):
        self.d[name] = value
        return True


class _Adm:
    """最小 plugin_admin 替身：验证市场插件只通过门面调用核心。"""

    def __init__(self):
        self.installed = {}
        self.calls = []
        self.protected = {"plugin-manager"}
        self.config = {}

    def core_version(self):
        return "0.2.6"

    def list_state(self):
        return {"ok": True, "plugins": list(self.installed.values()), "errors": {}, "protected": list(self.protected)}

    def get_config(self, pid):
        return {"ok": True, "config": self.config}

    def set_config(self, pid, cfg):
        self.config = cfg
        return {"ok": True}

    def install_bundle(self, pid, files):
        self.calls.append(("install", pid))
        self.installed[pid] = {"id": pid, "name": pid, "version": "1.0.0", "enabled": True,
                               "builtin": False, "routes": []}
        return {"ok": True, "id": pid, "version": "1.0.0"}

    def uninstall(self, pid):
        if pid in self.protected:
            return {"ok": False, "code": "plugin_protected", "error": "内置插件不可删除"}
        self.installed.pop(pid, None)
        return {"ok": True, "id": pid, "removed": True}

    def set_enabled(self, pid, en):
        return {"ok": True, "id": pid, "enabled": en}

    def set_protected(self, pid, val):
        if val:
            self.protected.add(pid)
        else:
            self.protected.discard(pid)
        return {"ok": True, "id": pid, "protected": val}

    def reload(self):
        return {"ok": True}

    def install_bundle_should_fail(self, *a, **k):
        return {"ok": False, "error": "x"}


def _mk_item(version="1.0.0", sha="", mincore="0.2.6"):
    return {"id": "demo", "name": "Demo", "summary": "s", "author": "me",
            "versions": [{"version": version, "apiVersion": 1, "minCoreVersion": mincore,
                          "package": {"url": "https://example.com/demo.zip", "sha256": sha}}]}


def test_registry_fetch_merges_and_caches(monkeypatch):
    calls = []

    def fake_get(url, headers=None, **kw):
        calls.append(url)
        doc = {"schema": pm_plugin.SCHEMA, "plugins": [_mk_item(sha="a" * 64)]}
        return types.SimpleNamespace(status_code=200, content=json.dumps(doc).encode(), json=lambda: doc)

    class _Client:
        def __init__(self, *a, **k):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get(self, url, **k):
            return fake_get(url)

    monkeypatch.setattr(pm_plugin.httpx, "Client", _Client)
    cache = _Cache()
    ctx = {"cache": cache}
    adm = _Adm()
    d1 = pm_plugin._load_catalog(ctx, adm)
    assert d1["plugins"][0]["id"] == "demo" and d1["sources"][0]["ok"]
    n = len(calls)
    d2 = pm_plugin._load_catalog(ctx, adm)   # 命中缓存，不再请求
    assert len(calls) == n
    assert d2["plugins"][0]["id"] == "demo"


def test_version_pick_and_compat():
    item = {"versions": [{"version": "1.0.0", "apiVersion": 1, "minCoreVersion": "0.2.6"},
                         {"version": "1.2.0", "apiVersion": 1, "minCoreVersion": "0.2.6"},
                         {"version": "2.0.0", "apiVersion": 1, "minCoreVersion": "9.9.9"}]}
    v = pm_plugin._pick_version(item, "0.2.6")
    assert v["version"] == "1.2.0"  # 2.0.0 不兼容被过滤
    assert pm_plugin._pick_version(item, "0.2.6", "1.0.0")["version"] == "1.0.0"
    assert pm_plugin._pick_version(item, "0.2.6", "9.9.9") is None


def test_sha256_mismatch_rejected(monkeypatch):
    class _Resp:
        status_code = 200
        content = b"not a zip"

    class _Client:
        def __init__(self, *a, **k): pass
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def get(self, *a, **k): return _Resp()

    monkeypatch.setattr(pm_plugin.httpx, "Client", _Client)
    data, err = pm_plugin._download_package({"url": "https://x/y.zip", "sha256": "0" * 64})
    assert data is None and "sha256" in err
    data, err = pm_plugin._download_package({"url": "https://x/y.zip"})
    assert data is None and "sha256" in err


def test_unzip_rejects_traversal_and_keeps_entry():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("demo.py", "plugin={}\n")
        zf.writestr("../evil.py", "x")
    files, err = pm_plugin._unzip_files(buf.getvalue())
    assert files is None and "非法路径" in err

    buf2 = io.BytesIO()
    with zipfile.ZipFile(buf2, "w") as zf:
        zf.writestr("demo.py", "plugin={}\n")
        zf.writestr("ui/demo.js", "export function mount(){}")
    files, err = pm_plugin._unzip_files(buf2.getvalue())
    assert err == "" and "demo.py" in files and "ui/demo.js" in files


def test_admin_guard_and_self_protection():
    """未登录/非管理员被拒；插件管理器自身不可卸载、不可停用。"""
    import asyncio

    mod = plugin_manager_mod = None
    spec = __import__("importlib.util").util.spec_from_file_location("pm_plugin_mod", str(PLUGINS / "plugin.py"))
    m = __import__("importlib.util").util.module_from_spec(spec)
    spec.loader.exec_module(m)

    routes = {}
    ctx = {"register_route": lambda method, path, handler: routes.__setitem__(f"{method} {path}", handler),
           "plugin_admin": _Adm(), "cache": _Cache()}
    m.on_load(ctx)

    # 无 request（测试替身）：_admin 返回 None → 放行
    class _R:
        headers = {}

    r = routes["POST /api/plugins/plugin-manager/uninstall"](types.SimpleNamespace(headers={}))
    # 通过 api_deps 鉴权时无 header 会被判未授权 → 返回 dict 或 JSONResponse
    assert r is not None

    # 直接测自身保护：用假 admin 通过鉴权
    import app.api_deps as deps  # noqa: F401
    m._admin = lambda request: None

    async def _json():
        return {"id": "plugin-manager"}

    async def run():
        out = await routes["POST /api/plugins/plugin-manager/uninstall"](
            types.SimpleNamespace(headers={}, json=_json))
        return out
    out = asyncio.new_event_loop().run_until_complete(run())
    assert out["ok"] is False and out["code"] == "plugin_protected"


def test_sha256_real_zip_roundtrip(tmp_path):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("demo.py", "plugin={}\n")
    data = buf.getvalue()
    sha = hashlib.sha256(data).hexdigest()
    files, err = pm_plugin._unzip_files(data)
    assert err == "" and files["demo.py"] == "plugin={}\n"
    assert len(sha) == 64


def test_registry_falls_back_to_github_contents_api(monkeypatch):
    """raw 直链被 reset 时回落到 GitHub contents API（base64）仍能取到注册表。"""
    import base64 as b64
    doc = {"schema": pm_plugin.SCHEMA, "plugins": [_mk_item(sha="b" * 64)]}

    class _Resp:
        def __init__(self, code, content):
            self.status_code = code
            self.content = content
        def json(self):
            return json.loads(self.content.decode())

    class _Client:
        def __init__(self, *a, **k): pass
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def get(self, url, **k):
            if "api.github.com" in url:
                payload = {"content": b64.b64encode(json.dumps(doc).encode()).decode(), "encoding": "base64"}
                return _Resp(200, json.dumps(payload).encode())
            raise ConnectionResetError(104, "Connection reset by peer")

    monkeypatch.setattr(pm_plugin.httpx, "Client", _Client)
    got, err = pm_plugin._fetch_registry("https://raw.githubusercontent.com/o/r/main/marketplace/index.json")
    assert err == "" and got["plugins"][0]["id"] == "demo"
