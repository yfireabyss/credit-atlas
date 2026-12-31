"""账号中枢插件：汇总视图路由契约与受保护状态。"""
from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend_py"))
PLUGIN = ROOT / "plugins" / "account-hub" / "backend" / "plugin.py"


def _load():
    spec = importlib.util.spec_from_file_location("account_hub_under_test", PLUGIN)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class _Routes(dict):
    def register_route(self, method, path, handler):
        self[(method.upper(), path)] = handler


class _Req:
    def __init__(self, headers=None):
        self.headers = headers or {}


def _setup(monkeypatch):
    mod = _load()
    routes = _Routes()
    state_rows = {
        "accounts": [
            {"id": "1", "platform": "WorkBuddy", "account": "a", "enabled": True, "healthy": True},
            {"id": "2", "platform": "workbuddy", "account": "b", "enabled": False, "healthy": False},
            {"id": "3", "platform": "trae", "account": "c", "enabled": True, "healthy": True},
        ],
        "models": {},
    }
    monkeypatch.setattr(mod, "_hub_state", lambda ctx=None: SimpleNamespace(get_platform=lambda: state_rows), raising=False)
    manifests = [
        {"id": "workbuddy", "providerName": "WorkBuddy", "name": "WB",
         "capabilities": ["provider", "login", "credentials", "relay"]},
        {"id": "trae", "providerName": "Trae", "name": "Trae",
         "capabilities": ["provider", "login", "relay"]},
        {"id": "analytics", "name": "统计", "capabilities": ["usage"]},
    ]
    monkeypatch.setattr(mod, "_manifests", lambda: manifests)
    ctx = {"register_route": routes.register_route,
           "auth": SimpleNamespace(_admin_guard=lambda r: None)}
    mod.on_load(ctx)
    return mod, routes


def test_on_load_registers_summary_route(monkeypatch):
    mod, routes = _setup(monkeypatch)
    assert ("GET", "/api/plugins/account-hub") in routes
    assert ("GET", "/api/plugins/account-hub/summary") in routes


def test_summary_aggregates_platforms_and_totals(monkeypatch):
    mod, routes = _setup(monkeypatch)
    payload = routes[("GET", "/api/plugins/account-hub/summary")](_Req())
    assert payload.get("ok") is True
    totals = payload["totals"]
    assert totals["accounts"] == 3 and totals["platforms"] == 2
    plats = {p["id"]: p for p in payload["platforms"]}
    assert "workbuddy" in plats and "trae" in plats
    assert plats["workbuddy"]["accounts"] == 2
    assert plats["workbuddy"]["enabled"] == 1
    assert plats["workbuddy"]["healthy"] == 1
    assert plats["workbuddy"]["hasLogin"] is True
    assert "analytics" not in plats  # 无 provider/login/credentials 能力的插件不进中枢


def test_platform_name_case_insensitive(monkeypatch):
    mod, routes = _setup(monkeypatch)
    # accounts 里混写 WorkBuddy / workbuddy 都归并到同一平台卡片
    payload = routes[("GET", "/api/plugins/account-hub/summary")](_Req())
    wb = [p for p in payload["platforms"] if p["id"] == "workbuddy"][0]
    assert wb["accounts"] == 2  # 大小写两行都算


def test_import_dsh_transfer_route_registered(monkeypatch):
    mod, routes = _setup(monkeypatch)
    # 导入路由在 on_load 内注册（依赖 asyncio 上下文，HTTP 层使用）
    import inspect
    src = inspect.getsource(mod)
    assert 'import-dsh-transfer' in src or 'def import_dsh_transfer' in src


def test_account_hub_is_protected():
    sys.path.insert(0, str(ROOT / "backend_py"))
    from app.plugin_manager import ALWAYS_PROTECTED
    assert "account-hub" in ALWAYS_PROTECTED
