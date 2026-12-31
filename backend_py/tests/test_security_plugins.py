"""Python 后端安全与插件管理模块回归测试（全部使用 tmp_path 隔离环境变量）。"""
from __future__ import annotations

import hashlib
import importlib
import json
import os
import sys
import types
from pathlib import Path

import jwt
import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


@pytest.fixture
def isolated(monkeypatch, tmp_path):
    """隔离 DATA_DIR / PLUGIN_DIR / USER_PLUGIN_DIR / USERS_FILE 等环境变量并重载模块。"""
    data_dir = tmp_path / "data"
    plugin_dir = tmp_path / "plugins"
    user_plugin_dir = tmp_path / "data" / "plugins"
    data_dir.mkdir(parents=True, exist_ok=True)
    plugin_dir.mkdir(parents=True, exist_ok=True)
    user_plugin_dir.mkdir(parents=True, exist_ok=True)

    monkeypatch.setenv("DATA_DIR", str(data_dir))
    monkeypatch.setenv("PLUGIN_DIR", str(plugin_dir))
    monkeypatch.setenv("USER_PLUGIN_DIR", str(user_plugin_dir))
    monkeypatch.setenv("USERS_FILE", str(data_dir / "users.json"))
    monkeypatch.setenv("KEYS_FILE", str(data_dir / "apikeys.json"))
    monkeypatch.setenv("AUTH_SETTINGS_FILE", str(data_dir / "auth-settings.json"))
    monkeypatch.setenv("SESSIONS_FILE", str(data_dir / "sessions.json"))
    monkeypatch.setenv("JWT_SECRET", "test-secret-for-credit-atlas")
    monkeypatch.setenv("FRONTEND_ORIGIN", "https://console.example.com")
    monkeypatch.setenv("ADMIN_USER", "operator")
    monkeypatch.setenv("ADMIN_PASS", "seed-password-123456")
    monkeypatch.delenv("CORS_ORIGINS", raising=False)

    for name in ("app.config", "app.db", "app.security", "app.plugin_manager"):
        sys.modules.pop(name, None)
    config = importlib.import_module("app.config")
    db_mod = importlib.import_module("app.db")
    security = importlib.import_module("app.security")
    plugin_manager = importlib.import_module("app.plugin_manager")

    class FakeDB:
        """无 MySQL 时抛异常，让代码走 JSON 回退路径。"""
        def one(self, *a, **kw):
            raise RuntimeError("MySQL unavailable in test")

        def query(self, *a, **kw):
            raise RuntimeError("MySQL unavailable in test")

        def execute(self, *a, **kw):
            raise RuntimeError("MySQL unavailable in test")

    svc = security.AuthService(settings_obj=config.settings, database=FakeDB())
    yield {
        "root": tmp_path, "data_dir": data_dir, "plugin_dir": plugin_dir,
        "user_plugin_dir": user_plugin_dir, "config": config, "db": db_mod,
        "security": security, "plugin_manager": plugin_manager, "auth": svc,
    }
    for name in ("app.config", "app.db", "app.security", "app.plugin_manager"):
        sys.modules.pop(name, None)


# ---------- 密码哈希 ----------
def test_password_hash_pbkdf2_format_and_verify(isolated):
    sec = isolated["security"]
    stored = sec.hash_password("correct-horse-battery")
    assert stored.startswith("pbkdf2$")
    salt, digest = stored.split("$")[1:]
    assert len(salt) == 32
    assert digest == hashlib.pbkdf2_hmac(
        "sha256", b"correct-horse-battery", salt.encode(), 120000, dklen=32
    ).hex()
    assert sec.verify_password("correct-horse-battery", stored) is True
    assert sec.verify_password("wrong-password", stored) is False
    assert sec.verify_password("correct-horse-battery", None) is False


def test_node_users_json_compatibility_and_no_overwrite(isolated):
    """直接兼容 Node 版 {username:{salt,hash,pbkdf2Iterations}}，绝不覆盖已有文件。"""
    sec = isolated["security"]
    users_file = isolated["data_dir"] / "users.json"
    salt = "a" * 32
    iterations = 600000
    node_hash = hashlib.pbkdf2_hmac("sha256", b"node-password-99", salt.encode(), iterations, dklen=32).hex()
    node_users = {
        "operator": {
            "salt": salt, "hash": node_hash, "pbkdf2Iterations": iterations,
            "role": "superadmin", "createdAt": "2026-12-29T00:00:00.000Z",
            "disabled": False, "credits": 0, "totalCredits": 0, "usedCredits": 0,
            "allowWebLogin": True,
        }
    }
    users_file.write_text(json.dumps(node_users, ensure_ascii=False, indent=2), encoding="utf-8")
    before = users_file.read_text(encoding="utf-8")

    assert sec.check_password("operator", "node-password-99") is True
    assert sec.check_password("operator", "wrong") is False
    assert sec.read_users()["operator"]["role"] == "superadmin"
    assert sec.seed_user("another", "other-password", role="user")["operator"]["hash"] == node_hash
    assert users_file.read_text(encoding="utf-8") == before  # 已存在用户不覆盖
    assert sec.get_user("operator", include_secret=False)["salt"] is None if False else "salt" not in sec.get_user("operator", include_secret=False)

    result = isolated["auth"].login_user("operator", "node-password-99", ip="127.0.0.1", user_agent="pytest")
    assert result["role"] == "superadmin"
    assert result["token_type"] == "Bearer"
    assert result["token"] == result["access_token"]
    assert result["expiresAt"] > 0
    assert sec.decode_access_token(result["token"])["sub"] == "operator"
    assert users_file.read_text(encoding="utf-8") == before


def test_seed_admin_when_users_file_missing(isolated):
    sec = isolated["security"]
    users_file = isolated["data_dir"] / "users.json"
    assert not users_file.exists()
    users = sec.read_users()
    assert "operator" in users
    assert users["operator"]["role"] == "superadmin"
    assert users["operator"]["allowWebLogin"] is True
    assert users["operator"]["pbkdf2Iterations"] == 120000
    payload = json.loads(users_file.read_text(encoding="utf-8"))
    assert isinstance(payload, dict) and "operator" in payload
    assert oct(users_file.stat().st_mode & 0o777) == "0o600"
    assert sec.check_password("operator", "seed-password-123456") is True


# ---------- TOTP ----------
def test_totp_rfc6238_vector_and_verify(isolated):
    """RFC6238 测试密钥 ASCII "12345678901234567890" 在 t=59s 的 SHA1 码为 287082。"""
    sec = isolated["security"]
    secret = sec.base32_decode.__self__ if False else None
    import base64
    secret_b32 = base64.b32encode(b"12345678901234567890").decode("ascii")
    assert sec.totp_generate(secret_b32, step=30, now_ms=59000) == "287082"
    assert sec.totp_generate(secret_b32, step=30, now_ms=1111111109000) == "081804"
    generated = sec.totp_generate(secret_b32)
    assert sec.totp_verify(secret_b32, generated) is True
    assert sec.totp_verify(secret_b32, "000000") is False
    assert sec.totp_verify(secret_b32, "12345") is False
    assert sec.totp_verify(secret_b32, sec.totp_generate(secret_b32, counter_offset=-1)) is True
    assert "otpauth://totp/" in sec.totp_uri("operator", secret_b32)
    assert len(sec.generate_totp_secret()) == 32


# ---------- JWT / Refresh / RBAC / CORS ----------
def test_jwt_refresh_rotation_logout_and_identify(isolated):
    sec = isolated["security"]
    svc = isolated["auth"]
    login = svc.login_user("operator", "seed-password-123456", ip="10.0.0.1", user_agent="pytest")
    claims = jwt.decode(login["token"], isolated["config"].settings.jwt_secret, algorithms=["HS256"])
    assert claims["exp"] - claims["iat"] == 900

    req = types.SimpleNamespace(headers={"authorization": f"Bearer {login['token']}"}, query_params={})
    ident = sec.identify(req)
    assert ident["username"] == "operator" and ident["role"] == "superadmin"
    assert ident["sid"] == claims["sid"]
    assert sec.identify(types.SimpleNamespace(headers={}, query_params={})) is None
    assert sec.cors_headers("https://console.example.com", isolated["config"].settings)["Access-Control-Allow-Origin"] == "https://console.example.com"
    assert sec.cors_headers("https://evil.example", isolated["config"].settings).get("Access-Control-Allow-Origin") is None
    assert "SameSite=Lax" in login["session"]["cookie"]
    assert "HttpOnly" in login["session"]["cookie"]

    refreshed = svc.refresh_session(f"ct_refresh={login['refresh_token']}; other=1")
    assert refreshed["token"] != login["token"]
    assert refreshed["session"]["sid"] != login["session"]["sid"]
    with pytest.raises(PermissionError):
        svc.refresh_session(login["refresh_token"])  # 单次轮换，旧令牌立即失效
    assert sec.identify(req) is None  # 旧 sid 已撤销

    svc.logout(refreshed["session"]["sid"])
    req2 = types.SimpleNamespace(headers={"authorization": f"Bearer {refreshed['token']}"}, query_params={})
    assert sec.identify(req2) is None


def test_rbac_policies(isolated):
    rbac = isolated["security"].Rbac()
    assert rbac.allow("superadmin", "rbac", "delete") is True
    assert rbac.allow("admin", "users", "read") is True
    assert rbac.allow("admin", "rbac", "write") is False
    assert rbac.allow("admin", "settings", "write") is True
    assert rbac.allow("user", "me", "read") is True
    assert rbac.allow("user", "me", "write") is False
    assert rbac.allow("user", "me", "read", owner="alice", actor="bob") is False
    assert rbac.allow("user", "me", "read", owner="alice", actor="alice") is True


# ---------- Config Schema 校验 ----------
def test_plugin_config_store_validation_and_atomic_persistence(isolated):
    pm = isolated["plugin_manager"]
    store = pm.PluginConfigStore(isolated["data_dir"] / "plugin-configs.json")
    schema = {
        "type": "object",
        "required": ["endpoint", "retries"],
        "properties": {
            "endpoint": {"type": "string", "minLength": 4, "maxLength": 64},
            "retries": {"type": "integer", "minimum": 0, "maximum": 10, "default": 3},
            "mode": {"type": "string", "enum": ["fast", "safe"], "default": "safe"},
            "enabled": {"type": "boolean", "default": True},
        },
        "additionalProperties": False,
    }
    ok, err = store.validate_config(schema, {"endpoint": "http://api", "retries": 2})
    assert ok is True and err == ""
    for bad in (
        {"retries": 2},                                       # 缺必填
        {"endpoint": "abc", "retries": 2},                    # minLength
        {"endpoint": "http://api", "retries": -1},            # minimum
        {"endpoint": "http://api", "retries": 11},            # maximum
        {"endpoint": "http://api", "retries": "2"},           # type
        {"endpoint": "http://api", "retries": 2, "mode": "x"},# enum
        {"endpoint": "http://api", "retries": 2, "extra": 1}, # additionalProperties
    ):
        ok, err = store.validate_config(schema, bad)
        assert ok is False and err
    assert store.set("demo", schema, {"endpoint": "http://api", "retries": 2})["ok"] is True
    assert store.get("demo", schema) == {"endpoint": "http://api", "retries": 2, "mode": "safe", "enabled": True}
    cfg_file = isolated["data_dir"] / "plugin-configs.json"
    assert oct(cfg_file.stat().st_mode & 0o777) == "0o600"
    assert json.loads(cfg_file.read_text(encoding="utf-8"))["demo"]["endpoint"] == "http://api"
    assert store.delete("demo") is True


# ---------- 插件安装/启停/卸载/状态持久化 ----------
PLUGIN_CODE = '''
plugin = {
    "id": "demo",
    "name": "Demo Plugin",
    "version": "1.2.3",
    "apiVersion": 1,
    "capabilities": ["demo"],
    "description": "pytest 插件",
    "slots": ["overview.top"],
    "ui": {"id": "demo", "title": "Demo", "module": "/api/ui/plugins/demo/module"},
    "configSchema": {"properties": {"greeting": {"type": "string", "default": "hi"}}},
    "onLoad": lambda ctx: ctx["registerRoute"]("GET", "/api/plugins/demo", lambda: ctx["config"]),
}
'''
UI_CODE = "export function mount(root, ctx) { root.textContent = 'demo'; }\n"


def test_plugin_lifecycle_and_state_persistence(isolated):
    pm_cls = isolated["plugin_manager"].PluginManager
    mgr = pm_cls(
        builtin_dir=isolated["plugin_dir"], user_dir=isolated["user_plugin_dir"],
        state_file=isolated["data_dir"] / "plugin-manager.json",
        config_store=pm_cls.__init__.__defaults__ and isolated["plugin_manager"].PluginConfigStore(
            isolated["data_dir"] / "plugin-configs.json"
        ),
    )
    assert [s["name"] for s in mgr.slots] == ["overview.top", "topbar.actions", "sidebar.plugins"]
    assert mgr.install("demo", PLUGIN_CODE, UI_CODE)["ok"] is True
    assert (isolated["user_plugin_dir"] / "demo.py").is_file()
    assert oct((isolated["user_plugin_dir"] / "demo.py").stat().st_mode & 0o777) == "0o600"
    assert mgr.ui_module_path("demo") == str(isolated["user_plugin_dir"] / "ui" / "demo.js")

    result = mgr.load(force=True)
    assert result["errors"] == {}
    assert "GET /api/plugins/demo" in result["routes"]
    demo = next(m for m in result["manifests"] if m["id"] == "demo")
    assert demo["version"] == "1.2.3" and demo["apiVersion"] == 1
    assert demo["config"] == {"greeting": "hi"}
    assert result["routes"]["GET /api/plugins/demo"](types.SimpleNamespace(url="/api/plugins/demo")) == {"greeting": "hi"}
    assert mgr.slots_for("overview.top")[0]["id"] == "demo"
    assert mgr.needs_reload() is False

    # 启停状态持久化
    assert mgr.set_enabled("demo", False)["ok"] is True
    state_file = isolated["data_dir"] / "plugin-manager.json"
    assert "demo" in json.loads(state_file.read_text(encoding="utf-8"))["disabled"]
    assert mgr.load(force=True)["routes"] == {}
    assert mgr.is_disabled("demo") is True
    assert mgr.set_enabled("demo", True)["ok"] is True
    assert "GET /api/plugins/demo" in mgr.load(force=True)["routes"]

    # 卸载删除安装文件并清除配置
    assert mgr.uninstall("demo")["removed"] is True
    assert not (isolated["user_plugin_dir"] / "demo.py").exists()
    assert not (isolated["user_plugin_dir"] / "ui" / "demo.js").exists()
    assert mgr.load(force=True)["routes"] == {}
    assert mgr.config_store.get("demo") == {}


def test_builtin_plugin_disable_and_error_isolation(isolated):
    pm = isolated["plugin_manager"]
    (isolated["plugin_dir"] / "builtin.py").write_text(PLUGIN_CODE.replace('"id": "demo"', '"id": "builtin"'), encoding="utf-8")
    (isolated["plugin_dir"] / "broken.py").write_text("raise RuntimeError('boom')\n", encoding="utf-8")
    mgr = pm.PluginManager(builtin_dir=isolated["plugin_dir"], user_dir=isolated["user_plugin_dir"])
    result = mgr.load(force=True)
    assert any(m["id"] == "builtin" and m["builtin"] for m in result["manifests"])
    assert "boom" in result["errors"]["broken"]
    assert mgr.uninstall("builtin")["disabledInstead"] is True
    assert mgr.is_disabled("builtin") is True
    assert (isolated["plugin_dir"] / "builtin.py").exists()
    assert not any(m["id"] == "builtin" for m in mgr.load(force=True)["manifests"])


def test_snake_case_plugin_contract_and_single_arg_handler(isolated):
    """兼容 plugins/py 的 on_load(ctx) + ctx.register_route(method, path, handler(request))。"""
    pm = isolated["plugin_manager"]
    snake_code = '''
def on_load(ctx):
    register = ctx["register_route"]
    def handler(request):
        return {"ok": True, "path": getattr(request, "url", ""), "config": ctx["config"]}
    register("GET", "/api/plugins/snake", handler)

plugin = {
    "id": "snake",
    "name": "Snake Plugin",
    "apiVersion": 1,
    "configSchema": {"properties": {"msg": {"type": "string", "default": "ok"}}},
    "on_load": on_load,
}
'''
    (isolated["plugin_dir"] / "snake.py").write_text(snake_code, encoding="utf-8")
    mgr = pm.PluginManager(builtin_dir=isolated["plugin_dir"], user_dir=isolated["user_plugin_dir"])
    result = mgr.load(force=True)
    assert result["errors"] == {}
    assert "GET /api/plugins/snake" in result["routes"]
    assert result["routes"]["GET /api/plugins/snake"](types.SimpleNamespace(url="/api/plugins/snake")) == {
        "ok": True, "path": "/api/plugins/snake", "config": {"msg": "ok"}
    }


def test_shipped_python_plugins_load_cleanly(isolated):
    """仓库自带 plugins/py/*.py 全部可加载，且路由 handler 均为单参数 (request)。"""
    import inspect
    pm = isolated["plugin_manager"]
    shipped = Path(__file__).resolve().parents[2] / "plugins"
    mgr = pm.PluginManager(builtin_dir=shipped / "hello-ui" / "backend", user_dir=isolated["user_plugin_dir"])
    mgr._bundle_dirs = lambda: [shipped]
    result = mgr.load(force=True)
    assert result["errors"] == {}, result["errors"]
    assert len(result["manifests"]) >= 7
    assert "GET /api/plugins/hello-ui" in result["routes"]
    for key, handler in result["routes"].items():
        assert len(inspect.signature(handler).parameters) == 1, key


def test_plugin_update_in_place_and_builtin_readonly(isolated):
    pm = isolated["plugin_manager"]
    mgr = pm.PluginManager(
        builtin_dir=isolated["plugin_dir"], user_dir=isolated["user_plugin_dir"],
        state_file=isolated["data_dir"] / "plugin-manager.json",
        config_store=pm.PluginConfigStore(isolated["data_dir"] / "plugin-configs.json"),
    )
    # 内置插件直接改源码应拒绝（只读）
    (isolated["plugin_dir"] / "builtin_demo.py").write_text(
        PLUGIN_CODE.replace('"id": "demo"', '"id": "builtin_demo"').replace('/api/plugins/demo', '/api/plugins/builtin_demo'), encoding="utf-8")
    denied = mgr.update("builtin_demo", code="# changed\n")
    assert denied["ok"] is False and denied.get("builtin") is True
    assert mgr.update("not-exist", code="x")["ok"] is False

    # 用户安装的插件可原地更新代码与 UI
    assert mgr.install("demo", PLUGIN_CODE, UI_CODE)["ok"] is True
    updated = mgr.update("demo", code=PLUGIN_CODE.replace("1.2.3", "2.0.0"), ui_code="// new ui\n")
    assert updated["ok"] is True
    res = mgr.load(force=True)
    demo = next(m for m in res["manifests"] if m["id"] == "demo")
    assert demo["version"] == "2.0.0"
    ui_text = (isolated["user_plugin_dir"] / "ui" / "demo.js").read_text(encoding="utf-8")
    assert "// new ui" in ui_text
    # 空 uiCode 删除 UI 模块文件
    assert mgr.update("demo", ui_code="")["ok"] is True
    assert not (isolated["user_plugin_dir"] / "ui" / "demo.js").exists()
