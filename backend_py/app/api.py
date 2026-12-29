"""Credit Atlas Python 后端 API：FastAPI 应用，根路径与 /v1 双前缀兼容现有控制台。

- 认证：Authorization Bearer JWT（security.AuthService）+ HttpOnly ct_refresh Cookie 单次轮换；
- 数据：复用 /app/data/platform.json、users.json 与既有 MySQL credit_mcp 表；
- 插件：plugin_manager 在 lifespan 加载，routes 以 "METHOD /path" 为键动态挂载；
- 网关：/models、/chat/completions、/responses、/messages、/search 与 /v1/* 使用虚拟 Key 鉴权。
"""
from __future__ import annotations

import asyncio
import inspect
import json
import os
import re
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse, PlainTextResponse, RedirectResponse, StreamingResponse

from .config import settings
from .db import db
from .gateway import RelayError, relay_chat, auto_library, _auto_candidates as _auto_candidates_fn, _load_catalog
from .platform_state import (
    find_virtual_key,
    get_auth_settings,
    get_platform,
    get_users,
    save_auth_settings,
    save_platform,
    users_public,
)
from .store import balances, credits_detail, dashboard, expiring, monitor_snapshot, usage_query
from . import checkins as _checkins

try:
    from . import security as _security
except ImportError:  # pragma: no cover - 安全模块尚未就绪时明确降级
    _security = None

try:
    from .plugin_manager import PluginManager, PluginConfigStore
except ImportError:  # pragma: no cover - 插件模块尚未就绪时明确降级
    PluginManager = None
    PluginConfigStore = None

CORS_HEADERS = [
    "authorization", "content-type", "accept", "x-api-key", "anthropic-version",
    "x-requested-with", "cache-control",
]
CORS_METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"]
PUBLIC_PLUGIN_ROUTES = {
    "framework-status", "provider-registry", "monitor", "analytics",
    "user-management", "relay", "hotcheck-test", "hello-ui",
}
RELAY_ROOT_PATHS = (
    "/models", "/chat/completions", "/responses", "/messages",
    "/messages/count_tokens", "/search", "/web_search",
    "/audio/speech", "/audio/transcriptions",
)
PLUGIN_MANAGER: Any = None
PLUGIN_RESULT: dict[str, Any] = {"routes": {}, "manifests": [], "errors": {}, "slots": []}
HOT_RELOAD_STATE: dict[str, Any] = {"enabled": True, "intervalMs": settings.hot_reload_interval_ms, "mode": "local"}
CHECKIN_TASK: asyncio.Task | None = None


# ---------- 基础工具 ----------
def _json(data: Any, status: int = 200, headers: dict[str, str] | None = None) -> JSONResponse:
    return JSONResponse(status_code=status, content=data, headers=headers)


def _err(message: str, status: int = 400, headers: dict[str, str] | None = None) -> JSONResponse:
    return _json({"error": str(message)}, status, headers)


def _not_implemented(name: str) -> JSONResponse:
    return _err(f"{name} 模块尚未实现（501）", 501)


def _client_ip(request: Request) -> str:
    return str(request.headers.get("x-forwarded-for", "").split(",")[0].strip()
               or request.client.host if request.client else "")


async def _body(request: Request) -> dict:
    try:
        data = await request.json()
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _allowed_origins() -> list[str]:
    out: list[str] = []
    for origin in list(settings.cors_origins or []) + [settings.frontend_origin or ""]:
        value = str(origin).strip().rstrip("/")
        if value and value not in out:
            out.append(value)
    return out


def _cors_origin(request: Request) -> str | None:
    origin = str(request.headers.get("origin") or "").rstrip("/")
    allowed = _allowed_origins()
    if "*" in allowed:
        return origin or "*"
    return origin if origin in allowed else None


def _service(name: str) -> Any:
    if _security is None:
        return None
    return getattr(_security, name, None)


def _auth_svc() -> Any:
    return getattr(_security, "AuthService", None)() if _security else None


def _identify(request: Request) -> dict | None:
    fn = _service("identify")
    if fn is None:
        return None
    try:
        return fn(request, request.query_params.get("token"))
    except Exception:
        return None


def _role_of(identity: dict | None) -> str:
    if not identity:
        return ""
    return str(identity.get("role") or (identity.get("user") or {}).get("role") or "user").lower()


def _is_admin(identity: dict | None) -> bool:
    return _role_of(identity) in ("admin", "superadmin")


def _require_auth(request: Request) -> tuple[dict | None, JSONResponse | None]:
    ident = _identify(request)
    if not ident:
        return None, _err("未授权：请登录或提供 API Key", 401)
    return ident, None


def _require_admin(request: Request) -> tuple[dict | None, JSONResponse | None]:
    ident, err = _require_auth(request)
    if err:
        return None, err
    if not _is_admin(ident):
        return ident, _err("需要管理员权限", 403)
    return ident, None


def _issue_login(request: Request, user: str, password: str, totp: str | None = None,
                 remember: Any = False) -> JSONResponse:
    fn = _service("login_user")
    if fn is None:
        return _not_implemented("login_user")
    try:
        result = fn(user, password, ip=_client_ip(request),
                    user_agent=str(request.headers.get("user-agent") or "")[:300], totp=totp)
    except PermissionError as exc:
        return _err(str(exc), 401)
    except Exception as exc:
        return _err(str(exc), 400)
    cookie_fn = _service("refresh_cookie_header")
    clear_fn = _service("clear_refresh_cookie_header")
    headers: dict[str, str] = {}
    if cookie_fn:
        ttl = 30 * 86400 if remember else 7 * 86400
        headers["Set-Cookie"] = cookie_fn(result.get("refresh_token") or "", settings, max_age=ttl)
    out = {k: v for k, v in result.items() if k not in ("refresh_token", "session")}
    sess = dict(result.get("session") or {})
    sess.pop("refresh_token", None)
    sess.pop("cookie", None)
    out["session"] = sess
    return _json(out, 200, headers)


def _set_cors(response: Response, request: Request) -> Response:
    origin = _cors_origin(request)
    if origin:
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Access-Control-Allow-Credentials"] = "true"
        response.headers["Vary"] = "Origin"
        response.headers["Access-Control-Allow-Headers"] = ", ".join(CORS_HEADERS)
        response.headers["Access-Control-Allow-Methods"] = ", ".join(CORS_METHODS)
    return response


async def _dispatch_plugin_route(request: Request, handler: Any) -> Any:
    body = await _body(request) if request.method not in ("GET", "HEAD", "OPTIONS") else {}
    ctx = {"request": request, "req": request, "url": request.url, "body": body,
           "query": dict(request.query_params), "params": dict(request.path_params),
           "identity": _identify(request)}
    try:
        if callable(handler):
            arity = len(inspect.signature(handler).parameters)
            if arity == 0:
                result = handler()
            elif arity == 1:
                result = handler(request)
            else:
                result = handler(ctx, body)
        else:
            result = handler
        if hasattr(result, "__await__"):
            result = await result
        return result
    except Exception as exc:
        return _err(f"插件执行失败: {exc}", 500)


def _find_ui_module(plugin_id: str) -> str | None:
    for base in (settings.user_plugin_dir, settings.plugin_dir, str(Path(settings.plugin_dir).parent)):
        for sub in ("ui", "../ui", "."):
            p = Path(base) / sub / f"{plugin_id}.js"
            try:
                if p.is_file() and p.stat().st_size > 0:
                    return p.read_text(encoding="utf-8")
            except Exception:
                continue
    return None


def _public_key(key: dict) -> dict:
    return {k: v for k, v in key.items() if k not in ("hash", "secret")}


def _platform_models() -> list[dict]:
    data = get_platform()
    models = data.get("models") or {}
    if isinstance(models, dict):
        return list(models.get("entries") or [])
    if isinstance(models, list):
        return models
    return []


# ---------- 生命周期与插件挂载 ----------
def _reload_plugins(force: bool = True) -> dict[str, Any]:
    global PLUGIN_RESULT
    if PLUGIN_MANAGER is None:
        return PLUGIN_RESULT
    services = {"db": db, "settings": settings, "auth": _security, "security": _security}
    try:
        from . import store as _store
        services["store"] = _store
    except ImportError:
        pass
    try:
        PLUGIN_RESULT = PLUGIN_MANAGER.load(app_services=services, force=force)
    except TypeError:
        PLUGIN_RESULT = PLUGIN_MANAGER.load()
    return PLUGIN_RESULT


def _register_plugin_routes(application: FastAPI) -> None:
    routes = PLUGIN_RESULT.get("routes") or {}
    for key, handler in routes.items():
        parts = str(key).split(" ", 1)
        if len(parts) != 2:
            continue
        method, path = parts[0].upper(), parts[1]
        if method not in CORS_METHODS:
            continue
        application.add_api_route(path, _make_plugin_endpoint(handler),
                                  methods=[method], include_in_schema=False)


def _make_plugin_endpoint(handler: Any):
    async def endpoint(request: Request) -> Any:
        return await _dispatch_plugin_route(request, handler)
    return endpoint


@asynccontextmanager
async def lifespan(application: FastAPI):
    global PLUGIN_MANAGER, CHECKIN_TASK
    if PluginManager is not None:
        try:
            PLUGIN_MANAGER = PluginManager(
                builtin_dir=settings.plugin_dir,
                user_dir=settings.user_plugin_dir,
                state_file=os.path.join(settings.data_dir, "plugin-manager.json"),
                config_store=PluginConfigStore() if PluginConfigStore else None,
            )
            _reload_plugins(force=True)
            _register_plugin_routes(application)
        except Exception as exc:
            PLUGIN_RESULT["errors"]["plugin_manager"] = str(exc)
    try:
        CHECKIN_TASK = asyncio.create_task(_checkins.checkin_scheduler_loop())
    except Exception:
        CHECKIN_TASK = None
    yield
    if CHECKIN_TASK is not None:
        CHECKIN_TASK.cancel()
        try:
            await CHECKIN_TASK
        except Exception:
            pass
    try:
        db.close()
    except Exception:
        pass


app = FastAPI(title="Credit Atlas API", version="2.0.0", docs_url=None, redoc_url=None, lifespan=lifespan)


@app.middleware("http")
async def cors_and_error_middleware(request: Request, call_next):
    if request.method == "OPTIONS":
        return _set_cors(Response(status_code=204), request)
    try:
        response = await call_next(request)
    except RelayError as exc:
        response = _json({"error": {"message": exc.message, "type": "invalid_request_error", "code": exc.code}}, exc.status)
    except Exception as exc:
        response = _err(str(exc), 500)
    return _set_cors(response, request)


# ---------- 健康检查与根路径 ----------
@app.get("/health")
async def health():
    ok = True
    db_ok = False
    try:
        db_ok = bool(db.health())
    except Exception:
        pass
    try:
        return {"ok": ok, "db": db_ok, "lastPoll": HOT_RELOAD_STATE.get("lastPoll"),
                "errors": len(PLUGIN_RESULT.get("errors") or {}),
                "platform": {"version": "2.0-py", "plugins": len(PLUGIN_RESULT.get("manifests") or [])}}
    except Exception:
        return {"ok": True}


@app.get("/")
async def root():
    if settings.frontend_origin:
        return RedirectResponse(settings.frontend_origin, status_code=302)
    return _json({"ok": True, "service": "credit-atlas", "version": "2.0-py"})


# ---------- 认证 ----------
@app.post("/api/login")
@app.post("/v1/api/login")
async def api_login(request: Request):
    body = await _body(request)
    user = str(body.get("user") or body.get("u") or body.get("username") or "").strip()
    password = str(body.get("pass") or body.get("p") or body.get("password") or "")
    if not user or not password:
        return _err("用户名或密码错误", 401)
    return _issue_login(request, user, password, totp=body.get("totp"), remember=body.get("remember"))


@app.post("/api/auth/refresh")
@app.post("/v1/api/auth/refresh")
async def api_auth_refresh(request: Request):
    fn = _service("refresh_session")
    if fn is None:
        return _not_implemented("refresh_session")
    raw = request.cookies.get("ct_refresh") or _service("extract_cookie_token")(request.headers.get("cookie"))
    try:
        result = fn(raw)
    except PermissionError as exc:
        return _err(str(exc), 401)
    except Exception as exc:
        return _err(str(exc), 400)
    cookie_fn = _service("refresh_cookie_header")
    headers = {"Set-Cookie": cookie_fn(result.get("refresh_token") or "", settings)} if cookie_fn else {}
    out = {k: v for k, v in result.items() if k not in ("refresh_token", "access_token")}
    out["token"] = result.get("token") or result.get("access_token")
    out["access_token"] = out["token"]
    out["session"] = {k: v for k, v in (result.get("session") or {}).items()
                      if k not in ("refresh_token", "cookie")}
    return _json(out, 200, headers)


@app.post("/api/auth/logout")
@app.post("/v1/api/auth/logout")
async def api_auth_logout(request: Request):
    ident = _identify(request)
    fn = _service("logout")
    if fn is None:
        return _not_implemented("logout")
    result = fn(ident.get("sid") if ident else None)
    clear_fn = _service("clear_refresh_cookie_header")
    headers = {"Set-Cookie": clear_fn()} if clear_fn else {}
    return _json(result, 200, headers)


@app.get("/api/auth/settings")
@app.get("/v1/api/auth/settings")
async def api_auth_settings_get():
    return get_auth_settings()


@app.patch("/api/auth/settings")
@app.patch("/v1/api/auth/settings")
async def api_auth_settings_patch(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    current = get_auth_settings()
    current.update({k: v for k, v in body.items() if k in ("registrationEnabled", "welcomeCredits", "allowRegistration")})
    save_auth_settings(current)
    return {"ok": True, "authSettings": current}


@app.get("/api/me")
@app.get("/v1/api/me")
async def api_me(request: Request):
    ident, err = _require_auth(request)
    if err:
        return err
    owner = ident.get("username") or _role_of(ident)
    admin = _is_admin(ident)
    try:
        where = "" if admin else " WHERE owner = %s"
        args = () if admin else (owner,)
        usage = db.one("SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens),0) AS inputTokens, "
                       "COALESCE(SUM(output_tokens),0) AS outputTokens, COALESCE(SUM(credit),0) AS credit "
                       "FROM requests" + where, args) or {}
    except Exception:
        usage = {}
    try:
        recent = db.query("SELECT id, provider, model, status, latency_ms AS latencyMs, "
                          "input_tokens AS inputTokens, output_tokens AS outputTokens, created_at AS createdAt "
                          "FROM requests" + where + " ORDER BY id DESC LIMIT 20", args)
    except Exception:
        recent = []
    keys = [_public_key(k) for k in get_platform().get("virtualKeys", [])
            if admin or k.get("owner") == owner]
    me = dict(ident.get("user") or {"name": owner, "role": _role_of(ident)})
    me.setdefault("name", owner)
    if admin:
        users = get_users()
        vals = list(users.values()) if isinstance(users, dict) else users
        me["credits"] = sum(float(u.get("credits") or 0) for u in vals if isinstance(u, dict))
        me["totalCredits"] = sum(float(u.get("totalCredits") or 0) for u in vals if isinstance(u, dict))
        me["usedCredits"] = sum(float(u.get("usedCredits") or 0) for u in vals if isinstance(u, dict))
    return {"user": me, "usage": usage, "keys": keys, "recent": recent,
            "authSettings": get_auth_settings()}


# ---------- 用户与插件 ----------
@app.get("/api/users")
@app.get("/v1/api/users")
async def api_users(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = users_public()
    if _role_of(_identify(request)) != "superadmin":
        data = [u for u in data if u.get("role") != "superadmin"]
    return {"data": data, "authSettings": get_auth_settings(), "actorRole": _role_of(_identify(request))}


@app.post("/api/users")
@app.post("/v1/api/users")
async def api_users_create(request: Request):
    return _not_implemented("users.create")


@app.get("/api/plugins")
@app.get("/v1/api/plugins")
async def api_plugins_list(request: Request):
    _, err = _require_auth(request)
    if err:
        return err
    result = _reload_plugins(force=False) if PLUGIN_MANAGER else PLUGIN_RESULT
    return {"routes": sorted((result.get("routes") or {}).keys()),
            "plugins": result.get("manifests") or [],
            "errors": result.get("errors") or {},
            "slots": result.get("slots") or []}


@app.get("/api/ui/plugins")
@app.get("/v1/api/ui/plugins")
async def api_ui_plugins(request: Request):
    _, err = _require_auth(request)
    if err:
        return err
    result = _reload_plugins(force=False) if PLUGIN_MANAGER else PLUGIN_RESULT
    return {"plugins": [{"id": m["id"], **(m.get("ui") or {})}
                        for m in (result.get("manifests") or []) if m.get("enabled", True) and (m.get("ui") or {}).get("module")]}


@app.get("/api/ui/plugins/{plugin_id}/module")
@app.get("/v1/api/ui/plugins/{plugin_id}/module")
async def api_ui_plugin_module(plugin_id: str):
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", plugin_id):
        return _err("插件 ID 非法", 400)
    path = PLUGIN_MANAGER.ui_module_path(plugin_id) if PLUGIN_MANAGER else None
    if not path:
        src = _find_ui_module(plugin_id)
        if not src:
            return _err("UI 插件模块不存在", 404)
    else:
        try:
            src = Path(path).read_text(encoding="utf-8")
        except Exception:
            return _err("UI 插件模块不存在", 404)
    return PlainTextResponse(src, media_type="text/javascript; charset=utf-8", headers={"cache-control": "no-store"})


@app.post("/api/plugins")
@app.post("/v1/api/plugins")
async def api_plugins_install(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    if PLUGIN_MANAGER is None:
        return _not_implemented("plugin_manager")
    body = await _body(request)
    pid = str(body.get("id") or "").strip()
    code = str(body.get("code") or "")
    if not pid or not code:
        return _err("缺少插件 id 或 code", 400)
    result = PLUGIN_MANAGER.install(pid, code, body.get("ui_code") or body.get("uiCode"))
    if result.get("ok"):
        _reload_plugins(force=True)
        _register_plugin_routes(app)
    return _json(result, 200 if result.get("ok") else 400)


@app.post("/api/plugins/{plugin_id}/enable")
@app.post("/v1/api/plugins/{plugin_id}/enable")
@app.post("/api/plugins/{plugin_id}/disable")
@app.post("/v1/api/plugins/{plugin_id}/disable")
async def api_plugin_enable(plugin_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    if PLUGIN_MANAGER is None:
        return _not_implemented("plugin_manager")
    enabled = request.url.path.rsplit("/", 1)[-1] == "enable"
    result = PLUGIN_MANAGER.set_enabled(plugin_id, enabled)
    if result.get("ok"):
        _reload_plugins(force=True)
        _register_plugin_routes(app)
    return _json(result, 200 if result.get("ok") else 400)


@app.put("/api/plugins/{plugin_id}/config")
@app.put("/v1/api/plugins/{plugin_id}/config")
async def api_plugin_config(plugin_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    if PLUGIN_MANAGER is None:
        return _not_implemented("plugin_manager")
    body = await _body(request)
    result = PLUGIN_MANAGER.config_store.set(plugin_id, None, body.get("config") or {})
    if result.get("ok"):
        _reload_plugins(force=True)
        _register_plugin_routes(app)
    return _json(result, 200 if result.get("ok") else 400)


@app.delete("/api/plugins/{plugin_id}")
@app.delete("/v1/api/plugins/{plugin_id}")
async def api_plugin_uninstall(plugin_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    if PLUGIN_MANAGER is None:
        return _not_implemented("plugin_manager")
    result = PLUGIN_MANAGER.uninstall(plugin_id)
    if result.get("ok"):
        _reload_plugins(force=True)
        _register_plugin_routes(app)
    return _json(result, 200 if result.get("ok") else 400)


@app.get("/api/hot-reload/status")
@app.get("/v1/api/hot-reload/status")
async def api_hot_reload_status(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    state = dict(HOT_RELOAD_STATE)
    try:
        p = os.path.join(settings.data_dir, "hot-reload.json")
        if os.path.exists(p):
            state.update(json.loads(Path(p).read_text(encoding="utf-8")))
    except Exception:
        pass
    state.update({"enabled": HOT_RELOAD_STATE["enabled"], "mode": "local",
                  "sourceDir": os.getenv("HOT_RELOAD_SOURCE_DIR", ""),
                  "watchFiles": ["lib/console.js", "lib/i18n.js"],
                  "intervalMs": settings.hot_reload_interval_ms})
    return state


@app.post("/api/hot-reload/apply")
@app.post("/v1/api/hot-reload/apply")
async def api_hot_reload_apply(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    result = _reload_plugins(force=not body.get("dryRun"))
    return {"ok": True, "dryRun": bool(body.get("dryRun")),
            "plugins": len(result.get("manifests") or []), "errors": result.get("errors") or {},
            "intervalMs": settings.hot_reload_interval_ms}


# ---------- 平台数据（直接复用 platform.json） ----------
@app.get("/api/platform/providers")
@app.get("/v1/api/platform/providers")
async def api_platform_providers(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    plugins = (PLUGIN_RESULT.get("manifests") or []) if PLUGIN_MANAGER else []
    data = get_platform()
    providers = []
    for p in (data.get("providers") or []):
        providers.append({"id": p.get("id"), "name": p.get("name") or p.get("id"),
                          "enabled": p.get("enabled", True), "builtin": bool(p.get("builtin")),
                          "capabilities": p.get("capabilities") or [], "ui": p.get("ui")})
    for m in plugins:
        if "provider" in (m.get("capabilities") or []):
            providers.append({"id": m["id"], "name": m.get("name") or m["id"],
                              "enabled": True, "builtin": m.get("builtin", False),
                              "capabilities": m.get("capabilities") or [], "ui": m.get("ui")})
    if not providers:
        providers = [{"id": "workbuddy", "name": "WorkBuddy", "enabled": True, "builtin": True, "capabilities": []},
                     {"id": "trae", "name": "Trae", "enabled": True, "builtin": True, "capabilities": []}]
    return {"providers": providers}


@app.get("/api/platform/accounts")
@app.get("/v1/api/platform/accounts")
async def api_platform_accounts(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform()
    accounts = data.get("accounts") or []
    keys = [_public_key(k) for k in (data.get("virtualKeys") or [])]
    return {"accounts": accounts, "keys": keys,
            "onlineAccountCount": sum(1 for a in accounts if a.get("connected") or a.get("enabled", True)),
            "totalAccountCount": len(accounts), "totalKeyCount": len(keys),
            "activeKeyCount": sum(1 for k in keys if k.get("enabled", True) and not k.get("revokedAt"))}


@app.post("/api/platform/checkins/run")
@app.post("/v1/api/platform/checkins/run")
async def api_platform_checkins_run(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    account_id = body.get("accountId") or body.get("id")
    result = await _checkins.run_checkins(str(account_id) if account_id else None)
    return result


@app.get("/api/platform/checkins")
@app.get("/v1/api/platform/checkins")
async def api_platform_checkins(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    q = request.query_params
    limit = min(2000, max(1, int(q.get("limit") or 1000)))
    account_id = q.get("accountId") or ""
    rows = [c for c in (get_platform().get("checkins") or []) if not account_id or str(c.get("accountId")) == account_id]
    rows = sorted(rows, key=lambda x: str(x.get("startedAt") or ""), reverse=True)[:limit]
    return {"data": rows}


AUTO_MODE_META = [
    ("auto-free", "免费优先", "按用户自定义模型库顺序尝试，默认优先 0 倍率免费模型"),
    ("auto-speed", "速度优先", "按用户自定义模型库顺序尝试，默认优先低费率 Flash 模型"),
    ("auto-performance", "性能优先", "按用户自定义模型库顺序尝试，默认优先高倍率模型"),
]


@app.get("/api/platform/auto-modes")
@app.get("/v1/api/platform/auto-modes")
async def api_platform_auto_modes(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform()
    settings_map = data.get("settings") or {}
    library = auto_library(data)
    modes = []
    for mid, name, desc in AUTO_MODE_META:
        setting_key = {"auto-free": "autoModeFreeEnabled", "auto-speed": "autoModeSpeedEnabled", "auto-performance": "autoModePerformanceEnabled"}[mid]
        enabled = settings_map.get("autoModesEnabled", True) is not False and settings_map.get(setting_key, True) is not False
        cands = []
        for ent in _auto_candidates_fn(mid):
            cands.append({"id": f"{ent['id']}-{'wb' if ent.get('platform') == 'workbuddy' else ent.get('platform')}",
                          "catalogId": ent.get("id"), "platform": ent.get("platform")})
        modes.append({"id": mid, "mode": mid.split("-", 1)[1], "name": name, "description": desc, "enabled": enabled,
                      "library": library.get(mid, []), "candidates": [c["id"] for c in cands][:8],
                      "candidateDetails": cands, "candidateCount": len(cands)})
    return {"modes": modes, "library": library,
            "settings": {"autoModesEnabled": settings_map.get("autoModesEnabled", True) is not False,
                         "autoModeMaxAttempts": int(settings_map.get("autoModeMaxAttempts") or 8)}}


@app.put("/api/platform/auto-modes/library")
@app.put("/v1/api/platform/auto-modes/library")
async def api_platform_auto_modes_library(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    current = dict(auto_library(data))
    for mid in ("auto-free", "auto-speed", "auto-performance"):
        vals = body.get(mid)
        if isinstance(vals, str):
            vals = [x.strip() for x in vals.replace("\n", ",").split(",") if x.strip()]
        if isinstance(vals, list):
            cleaned, seen = [], set()
            for v in vals:
                v = str(v).strip()
                if v and v not in seen:
                    seen.add(v)
                    cleaned.append(v)
            current[mid] = cleaned
    data["autoModeLibrary"] = current
    save_platform(data)
    return {"ok": True, "library": current}


@app.get("/api/platform/auto-modes/available")
@app.get("/v1/api/platform/auto-modes/available")
async def api_platform_auto_modes_available(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    items = []
    for e in _platform_models():
        if not e.get("exposed"):
            continue
        for p, b in (e.get("bindings") or {}).items():
            if not isinstance(b, dict) or b.get("enabled", True) is False:
                continue
            tag = "wb" if p == "workbuddy" else ("trae" if p == "trae" else str(p))
            rate = b.get("creditMultiplier")
            items.append({"id": f"{e.get('id')}-{tag}", "catalogId": e.get("id"), "name": e.get("name") or e.get("id"),
                          "platform": p, "rate": float(rate) if isinstance(rate, (int, float)) else None})
    return {"models": items}


@app.get("/api/platform/settings")
@app.get("/v1/api/platform/settings")
async def api_platform_settings_get(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    return get_platform().get("settings") or {}


@app.patch("/api/platform/settings")
@app.patch("/v1/api/platform/settings")
async def api_platform_settings_patch(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    from .platform_state import get_platform as _gp, save_platform
    data = _gp()
    body = await _body(request)
    data.setdefault("settings", {}).update(body)
    save_platform(data)
    return {"ok": True, "settings": data["settings"]}


@app.get("/api/platform/models")
@app.get("/v1/api/platform/models")
async def api_platform_models(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    return {"models": _platform_models(), "upstreams": get_platform().get("upstreams") or []}


@app.get("/api/platform/overview")
@app.get("/v1/api/platform/overview")
async def api_platform_overview(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform()
    return {"settings": data.get("settings") or {},
            "accounts": data.get("accounts") or [],
            "upstreams": data.get("upstreams") or [],
            "virtualKeys": [_public_key(k) for k in (data.get("virtualKeys") or [])],
            "recentCheckins": (data.get("checkins") or [])[:20],
            "syncErrors": data.get("syncErrors") or []}


# ---------- 统计、余额与监控 ----------
@app.get("/api/dashboard")
@app.get("/v1/api/dashboard")
async def api_dashboard(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    try:
        return dashboard()
    except Exception as exc:
        return {"date": datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d"),
                "total": 0, "calls": 0, "yesterday": {"total": 0, "calls": 0},
                "byPlatform": [], "byHour": [], "byModel": [], "byAccount": [],
                "trend": [], "accountCount": 0, "error": str(exc)}


@app.get("/api/query")
@app.get("/v1/api/query")
async def api_query(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    q = request.query_params
    try:
        data = usage_query(group=q.get("group", "day"), limit=int(q.get("limit") or 5000),
                           platform=q.get("platform") or "", from_ts=q.get("from") or "",
                           to_ts=q.get("to") or "")
        return {"data": data}
    except Exception:
        return {"data": []}


@app.get("/api/balances")
@app.get("/v1/api/balances")
async def api_balances(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    try:
        return {"data": balances()}
    except Exception:
        return {"data": []}


@app.get("/api/credits/detail")
@app.get("/v1/api/credits/detail")
async def api_credits_detail(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    q = request.query_params
    try:
        return credits_detail(limit=int(q.get("limit") or 500), platform=q.get("platform") or "",
                              month=q.get("month") or "", account_id=q.get("accountId") or "")
    except Exception:
        return {"rows": [], "total": 0, "totalCredit": 0}


@app.get("/api/expiring")
@app.get("/v1/api/expiring")
async def api_expiring(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    try:
        return {"data": expiring(int(request.query_params.get("days") or 30))}
    except Exception:
        return {"data": []}


@app.get("/api/monitor/stream")
@app.get("/v1/api/monitor/stream")
async def api_monitor_stream(request: Request):
    _, err = _require_admin(request)
    if err:
        return err

    async def events():
        try:
            while True:
                try:
                    snap = monitor_snapshot()
                except Exception:
                    snap = {"ts": int(time.time() * 1000), "recent": []}
                yield f"data: {json.dumps(snap, ensure_ascii=False, default=str)}\n\n"
                await asyncio.sleep(1.5)
        except asyncio.CancelledError:
            return

    return StreamingResponse(events(), media_type="text/event-stream; charset=utf-8",
                             headers={"cache-control": "no-cache, no-transform",
                                      "connection": "keep-alive", "x-accel-buffering": "no"})


# ---------- 模型网关（虚拟 Key 鉴权） ----------
def _relay_identity(request: Request) -> dict:
    auth = request.headers.get("authorization", "") or request.headers.get("x-api-key", "")
    key = auth[7:].strip() if auth.lower().startswith("bearer ") else auth.strip()
    vkey = find_virtual_key(key)
    if not vkey:
        raise RelayError(401, "虚拟 Key 无效或已冻结", "invalid_api_key")
    return vkey


@app.get("/models")
@app.get("/v1/models")
async def relay_models(request: Request):
    _relay_identity(request)
    data = get_platform()
    settings = data.get("settings") or {}
    items: list[dict] = []
    if settings.get("autoModesEnabled", True) is not False:
        for mid, mname in (("auto-free", "免费优先"), ("auto-speed", "速度优先"), ("auto-performance", "性能优先")):
            items.append({"id": mid, "object": "model", "created": 1700000000, "owned_by": "Credit Atlas", "name": mname, "auto": True})
    for e in _platform_models():
        if not e.get("exposed"):
            continue
        bindings = e.get("bindings") or {}
        for p in bindings:
            if not isinstance(bindings.get(p), dict) or bindings[p].get("enabled", True) is False:
                continue
            tag = "wb" if p == "workbuddy" else ("trae" if p == "trae" else str(p))
            items.append({"id": f"{e.get('id')}-{tag}", "object": "model", "created": 1700000000,
                          "owned_by": "Credit Atlas", "name": f"[{tag}] {e.get('name') or e.get('id')}"})
    return {"object": "list", "data": items}


@app.post("/chat/completions")
@app.post("/v1/chat/completions")
@app.post("/responses")
@app.post("/v1/responses")
@app.post("/messages")
@app.post("/v1/messages")
@app.post("/messages/count_tokens")
@app.post("/v1/messages/count_tokens")
@app.post("/search")
@app.post("/v1/search")
@app.get("/search")
@app.get("/v1/search")
@app.post("/web_search")
@app.post("/v1/web_search")
@app.get("/web_search")
@app.get("/v1/web_search")
@app.post("/audio/speech")
@app.post("/v1/audio/speech")
@app.post("/audio/transcriptions")
@app.post("/v1/audio/transcriptions")
async def relay_dispatch(request: Request):
    return await relay_chat(request, request.url.path)


# ---------- /v1 兼容别名 ----------
@app.get("/v1/health")
async def v1_health():
    return await health()


@app.get("/v1")
async def v1_root():
    return await root()


@app.api_route("/v1/{rest:path}", methods=["GET", "POST", "PATCH", "PUT", "DELETE"])
async def v1_alias(rest: str, request: Request):
    """把 /v1/api/* 映射到 /api/*，避免重复注册全部管理接口。"""
    if rest.startswith("api/"):
        path = "/" + rest
        for route in app.routes:
            if getattr(route, "path", None) == path and request.method in (getattr(route, "methods", None) or set()):
                return await route.endpoint(request)
    return _err("not found", 404)
