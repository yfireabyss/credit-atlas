"""启动插件校验：失败报错、日志落盘、隔离跳过、修复后自动恢复；失败插件不污染路由与 provider hub。"""
from __future__ import annotations
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import plugin_manager as pm


class _Hub:
    def __init__(self):
        self.hooks = {}

    def clear(self):
        self.hooks.clear()

    def register(self, platform, hooks):
        self.hooks[platform] = hooks

    def get(self, platform):
        return self.hooks.get(platform)


def _mgr(tmp_path, monkeypatch):
    data = tmp_path / "data"; data.mkdir()
    plugins = tmp_path / "plugins"; plugins.mkdir()
    user = tmp_path / "user_plugins"; user.mkdir()
    monkeypatch.setattr(pm.settings, "data_dir", str(data))
    mgr = pm.PluginManager(
        builtin_dir=plugins, user_dir=user, state_file=data / "plugin-manager.json",
        config_store=pm.PluginConfigStore(data / "plugin-configs.json"),
    )
    return mgr, plugins, data


def test_bad_plugin_isolated_logged_and_quarantined(tmp_path, monkeypatch):
    mgr, plugins, data = _mgr(tmp_path, monkeypatch)
    (plugins / "good.py").write_text('''
def on_load(ctx):
    ctx["register_route"]("GET", "/api/plugins/good", lambda request: {"ok": True})
plugin = {"id": "good", "name": "Good", "apiVersion": 1, "description": "d", "capabilities": ["status"], "on_load": on_load}
''', encoding="utf-8")
    (plugins / "syntax_bad.py").write_text("def on_load(ctx):\n  pass\nplugin = {\n", encoding="utf-8")
    (plugins / "partial.py").write_text('''
def on_load(ctx):
    ctx["register_route"]("GET", "/api/plugins/partial", lambda request: {"ok": True})
    raise RuntimeError("on_load boom")
plugin = {"id": "partial", "name": "Partial", "apiVersion": 1, "description": "d", "capabilities": ["status"], "on_load": on_load}
''', encoding="utf-8")
    (plugins / "badver.py").write_text('''
plugin = {"id": "badver", "name": "BadVer", "apiVersion": 9, "description": "d", "capabilities": ["status"], "on_load": lambda ctx: None}
''', encoding="utf-8")
    hub = _Hub()
    res = mgr.load(app_services={"provider_hub": hub}, force=True)
    assert [m["id"] for m in res["manifests"]] == ["good"]
    assert "GET /api/plugins/good" in res["routes"]
    # 失败插件半注册的路由必须回滚
    assert "GET /api/plugins/partial" not in res["routes"]
    assert set(res["errors"]) == {"syntax_bad", "partial", "badver"}
    assert res["errorDetails"]["syntax_bad"]["stage"] == "syntax"
    assert res["errorDetails"]["partial"]["stage"] == "on_load"
    assert "boom" in res["errorDetails"]["partial"]["traceback"]
    assert res["errorDetails"]["badver"]["stage"] == "manifest"
    # 错误日志统一落 DATA_DIR/logs/plugins/<id>/load-errors.log（JSONL）
    all_lines = []
    for pid in ("syntax_bad", "partial", "badver"):
        p = data / "logs" / "plugins" / pid / "load-errors.log"
        assert p.exists()
        all_lines.extend(p.read_text(encoding="utf-8").strip().splitlines())
    assert len(all_lines) == 3 and all(json.loads(x).get("stage") for x in all_lines)
    # 隔离表持久化
    st = json.loads((data / "plugin-manager.json").read_text(encoding="utf-8"))
    assert set(st.get("quarantined", {})) == {"syntax_bad", "partial", "badver"}

    # 再次加载（文件未变）：失败插件被直接跳过且保持错误可见，good 仍正常
    res2 = mgr.load(app_services={"provider_hub": hub}, force=True)
    assert [m["id"] for m in res2["manifests"]] == ["good"]
    assert res2["summary"]["quarantined"] == 3 and res2["summary"]["failed"] == 0

    # 修复源码后（文件指纹变化）自动解除隔离并加载
    (plugins / "partial.py").write_text('''
def on_load(ctx):
    ctx["register_route"]("GET", "/api/plugins/partial", lambda request: {"ok": True})
plugin = {"id": "partial", "name": "Partial", "apiVersion": 1, "description": "d", "capabilities": ["status"], "on_load": on_load}
''', encoding="utf-8")
    res3 = mgr.load(app_services={"provider_hub": hub}, force=True)
    assert "partial" in [m["id"] for m in res3["manifests"]]
    assert "GET /api/plugins/partial" in res3["routes"]
    assert "partial" not in res3["errors"]


def test_provider_registration_rolls_back_on_failure(tmp_path, monkeypatch):
    mgr, plugins, data = _mgr(tmp_path, monkeypatch)
    (plugins / "bad_provider.py").write_text('''
def on_load(ctx):
    ctx["register_provider"]("bad", {"platform": "Bad"})
    raise RuntimeError("after provider")
plugin = {"id": "bad_provider", "name": "Bad Provider", "apiVersion": 1, "description": "d", "capabilities": ["provider"], "on_load": on_load}
''', encoding="utf-8")
    hub = _Hub()
    res = mgr.load(app_services={"provider_hub": hub}, force=True)
    assert "bad_provider" in res["errors"]
    assert hub.hooks == {}


def test_route_conflict_rejects_later_plugin(tmp_path, monkeypatch):
    mgr, plugins, data = _mgr(tmp_path, monkeypatch)
    code = '''
def on_load(ctx):
    ctx["register_route"]("GET", "/api/plugins/dup", lambda request: {"who": "%s"})
plugin = {"id": "%s", "name": "Dup", "apiVersion": 1, "description": "d", "capabilities": ["status"], "on_load": on_load}
'''
    (plugins / "a_plugin.py").write_text(code % ("a", "a_plugin"), encoding="utf-8")
    (plugins / "b_plugin.py").write_text(code % ("b", "b_plugin"), encoding="utf-8")
    res = mgr.load(force=True)
    assert "GET /api/plugins/dup" in res["routes"]
    assert "b_plugin" in res["errors"] and "路由冲突" in res["errors"]["b_plugin"]
    assert res["routes"]["GET /api/plugins/dup"](None) == {"who": "a"}
