"""WorkBuddy 供应商插件（plugins/workbuddy/backend/plugin.py）契约与路由单测。"""
from __future__ import annotations

import importlib.util
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PLUGIN = ROOT / "plugins" / "workbuddy" / "backend" / "plugin.py"


def _load():
    spec = importlib.util.spec_from_file_location("wb_plugin_under_test", PLUGIN)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class _Routes(dict):
    def register_route(self, method, path, handler):
        self[(method.upper(), path)] = handler
        return f"{method} {path}"


class _Req:
    """带 headers 的最小请求对象：触发管理员守卫分支。"""
    def __init__(self, headers=None):
        self.headers = headers or {}


def test_workbuddy_plugin_manifest():
    mod = _load()
    p = mod.plugin
    assert p["id"] == "workbuddy"
    assert p["apiVersion"] == 1
    assert "provider" in p["capabilities"]
    assert "login" in p["capabilities"] and "checkin" in p["capabilities"]
    assert p["ui"]["region"] is True and p["ui"]["authCode"] is False
    assert callable(p["on_load"])


def test_workbuddy_status_route_and_safe_accounts_view():
    mod = _load()
    routes = _Routes()
    mod.on_load({"register_route": routes.register_route, "auth": None, "config": {}})
    assert ("GET", "/api/plugins/workbuddy") in routes
    assert ("GET", "/api/plugins/workbuddy/accounts") in routes

    out = routes[("GET", "/api/plugins/workbuddy")]({"method": "GET"})
    assert out["ok"] is True and out["plugin"] == "workbuddy"
    assert set(out["accounts"]) >= {"total", "enabled", "healthy"}

    acc = routes[("GET", "/api/plugins/workbuddy/accounts")]({"method": "GET"})
    assert acc["ok"] is True and acc["plugin"] == "workbuddy"
    for row in acc["accounts"]:
        assert "accessToken" not in row and "masked" not in row and "refreshToken" not in row


def test_workbuddy_routes_require_admin_for_real_requests():
    mod = _load()

    class _Auth:
        def __init__(self, ident):
            self._ident = ident

        def identify(self, request, query_token=None):
            return self._ident

    routes = _Routes()
    mod.on_load({"register_route": routes.register_route, "auth": _Auth(None), "config": {}})
    denied = routes[("GET", "/api/plugins/workbuddy")](_Req())
    assert denied["ok"] is False and "未授权" in denied["error"]

    routes = _Routes()
    mod.on_load({"register_route": routes.register_route,
                 "auth": _Auth({"username": "u", "role": "user"}), "config": {}})
    denied = routes[("GET", "/api/plugins/workbuddy")](_Req())
    assert denied["ok"] is False and "管理员" in denied["error"]

    routes = _Routes()
    mod.on_load({"register_route": routes.register_route,
                 "auth": _Auth({"username": "admin", "role": "superadmin"}), "config": {}})
    ok = routes[("GET", "/api/plugins/workbuddy")](_Req())
    assert ok["ok"] is True and ok["plugin"] == "workbuddy"
