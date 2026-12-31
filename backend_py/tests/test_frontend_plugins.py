"""前端静态化与 Python 插件契约测试。"""

import importlib.util
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FRONTEND = ROOT / "frontend"
PLUGINS_PY = ROOT / "plugins"

HARDCODED_IP = re.compile(r"172\.19\.|192\.168\.(?:188\.11|1\.5)")


def test_console_html_exists_and_same_origin():
    html_file = FRONTEND / "index.html"
    assert html_file.is_file() and html_file.stat().st_size > 1000
    assert (FRONTEND / "js" / "app.js").stat().st_size > 10000
    html = html_file.read_text(encoding="utf-8") + (FRONTEND / "js" / "app.js").read_text(encoding="utf-8")
    # boot 为 JSON 对象，同源 apiBase 为空字符串（等价于 apiBase:""）
    assert ('apiBase:""' in html) or ('"apiBase":""' in html)
    assert 'window.__ATLAS_BOOT__={"adminUser":"管理员","apiBase":""}' in html
    assert not HARDCODED_IP.search(html)


def test_frontend_files_no_hardcoded_ip():
    for name in ("Dockerfile", "server.py", "console.html"):
        text = (FRONTEND / name).read_text(encoding="utf-8")
        assert not HARDCODED_IP.search(text), name
    dockerfile = (FRONTEND / "Dockerfile").read_text(encoding="utf-8")
    assert "FROM python:3.12-slim" in dockerfile
    assert 'CMD ["python", "server.py"]' in dockerfile


def _load_plugin(path: Path):
    spec = importlib.util.spec_from_file_location(f"pyplugin_{path.stem}", path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _plugin_files():
    return sorted(p for p in PLUGINS_PY.glob("*/backend/plugin.py"))


def test_python_plugins_import_and_contract():
    files = _plugin_files()
    assert len(files) == 14
    ids = set()
    for path in files:
        mod = _load_plugin(path)
        p = getattr(mod, "plugin", None)
        assert isinstance(p, dict), path.name
        assert p.get("apiVersion") == 1, path.name
        assert p.get("id"), path.name
        assert p.get("id") not in ids, f"重复 id: {p['id']}"
        ids.add(p["id"])
        assert isinstance(p.get("version"), str) and p["version"], path.name
        assert isinstance(p.get("capabilities"), list) and p["capabilities"], path.name
        assert isinstance(p.get("description"), str) and p["description"], path.name
        assert callable(p.get("on_load")) or callable(p.get("apply")), path.name
    assert ids == {
        "framework-status", "provider-registry", "monitor", "analytics",
        "user-management", "relay", "hello-ui", "workbuddy", "trae",
        "minimax", "availability", "account-rotation", "plugin-manager",
        "account-hub",
    }


def test_python_plugins_on_load_registers_expected_route():
    class FakeCtx:
        def __init__(self):
            self.routes = {}
            self.db = None
            self.logger = None
            self.config = {}

        def register_route(self, method, path, handler):
            self.routes[(method.upper(), path)] = handler

    for path in _plugin_files():
        mod = _load_plugin(path)
        ctx = FakeCtx()
        lifecycle = mod.plugin.get("on_load") or mod.plugin.get("apply")
        lifecycle(ctx)
        expected = ("GET", f"/api/plugins/{mod.plugin['id']}")
        assert expected in ctx.routes, f"{path.name} 未注册 {expected}"
        result = ctx.routes[expected]({"method": "GET", "path": expected[1]})
        assert isinstance(result, dict), path.name
        assert result.get("ok") is True, path.name
        assert result.get("plugin") == mod.plugin["id"], path.name


def test_reauthorize_requires_typed_confirmation():
    """重新授权必须先二次确认：输入「确认」二字并点击确定按钮后才继续。"""
    html = (FRONTEND / "index.html").read_text(encoding="utf-8") + (FRONTEND / "js" / "app.js").read_text(encoding="utf-8")
    assert "function confirmReauthorizeTyping" in html
    # 入口在 openReauthorizeModal 中先调用确认，未确认直接返回
    idx = html.index("async function openReauthorizeModal")
    assert "confirmReauthorizeTyping()" in html[idx:idx + 400]
    # 确认弹窗：按钮初始 disabled，只有输入恰为「确认」才启用
    assert "id=\"reauth-confirm-submit\"" in html
    assert "okBtn.disabled=(inp.value.trim()!=='确认')" in html
    assert "if(inp.value.trim()!=='确认')" in html
