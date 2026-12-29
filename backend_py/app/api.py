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
from .gateway import RelayError, relay_chat, auto_library, _auto_candidates as _auto_candidates_fn, _load_catalog, _platform_tag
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
from . import provider_hub
from . import account_login as _account_login
from . import rate_refresh as _rate_refresh
from . import account_probe as _account_probe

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
PLUGIN_RESULT: dict[str, Any] = {"routes": {}, "manifests": [], "errors": {}, "errorDetails": {}, "quarantined": {}, "summary": {}, "slots": []}
# FastAPI 应用实例（热重载时用来替换插件路由表）
_APP: Any = None
HOT_RELOAD_STATE: dict[str, Any] = {"enabled": True, "intervalMs": settings.hot_reload_interval_ms, "mode": "local"}
CHECKIN_TASK: asyncio.Task | None = None
PROVIDER_TASK: asyncio.Task | None = None
POLL_TASK: asyncio.Task | None = None
REFRESH_TASK: asyncio.Task | None = None
FREE_QUOTA_TASK: asyncio.Task | None = None
RATE_REFRESH_TASK: asyncio.Task | None = None
MODEL_PROBE_TASK: asyncio.Task | None = None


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
    services = {"db": db, "settings": settings, "auth": _security, "security": _security, "provider_hub": provider_hub}
    try:
        from . import store as _store
        services["store"] = _store
    except ImportError:
        pass
    try:
        PLUGIN_RESULT = PLUGIN_MANAGER.load(app_services=services, force=force)
    except TypeError:
        PLUGIN_RESULT = PLUGIN_MANAGER.load()
    # 插件声明了 models 时自动补全模型目录中的平台绑定（安装新供应商插件即自动出现模型）
    try:
        from . import model_sync as _model_sync
        _model_sync.sync_plugin_models(PLUGIN_RESULT)
    except Exception:
        pass
    # 热重载：路由表与 handler 一并替换（否则插件改动要重启容器才生效）
    if _APP is not None:
        try:
            _register_plugin_routes(_APP)
        except Exception:
            pass
    return PLUGIN_RESULT


def _register_plugin_routes(application: FastAPI) -> None:
    """注册（或热更新）插件路由。

    ⚠️ 热重载必须先摘掉上一次挂载的插件路由再挂新的：
    FastAPI 的路由表在启动后不会自动替换，只追加的话，
    插件文件改了以后线上仍跑着旧 handler（表现为「改了没生效」）。
    """
    routes = PLUGIN_RESULT.get("routes") or {}
    kept = []
    for r in list(application.router.routes):
        endpoint = getattr(r, "endpoint", None)
        if getattr(endpoint, "_credit_atlas_plugin_route", False):
            continue
        kept.append(r)
    application.router.routes = kept
    for key, handler in routes.items():
        try:
            parts = str(key).split(" ", 1)
            if len(parts) != 2:
                raise ValueError("路由键格式应为 METHOD /path")
            method, path = parts[0].upper(), parts[1]
            if method not in CORS_METHODS:
                continue
            endpoint = _make_plugin_endpoint(handler)
            setattr(endpoint, "_credit_atlas_plugin_route", True)
            application.add_api_route(path, endpoint, methods=[method], include_in_schema=False)
        except Exception as exc:
            msg = f"route {key}: {str(exc)[:180]}"
            PLUGIN_RESULT.setdefault("errors", {})[str(key)] = msg
            try:
                from . import error_log as _el
                pid = str(key).split(" ", 1)[-1].strip("/").split("/")[0]
                _el.error("plugin_route_register_failed", exc, component="api", plugin_id=pid,
                          origin="plugin_load", route=key)
            except Exception:
                pass
            try:
                print(f"[plugins] ROUTE FAILED {msg}", flush=True)
            except Exception:
                pass

def _make_plugin_endpoint(handler: Any):
    async def endpoint(request: Request) -> Any:
        return await _dispatch_plugin_route(request, handler)
    return endpoint


@asynccontextmanager
async def lifespan(application: FastAPI):
    global PLUGIN_MANAGER, CHECKIN_TASK, PROVIDER_TASK, POLL_TASK, REFRESH_TASK, RATE_REFRESH_TASK, MODEL_PROBE_TASK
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
                from . import error_log as _el
                _el.error("plugin_manager_init_failed", exc, component="api", origin="plugin_load")
            except Exception:
                pass
    try:
        CHECKIN_TASK = asyncio.create_task(_checkins.checkin_scheduler_loop())
    except Exception:
        CHECKIN_TASK = None
    try:
        PROVIDER_TASK = asyncio.create_task(provider_hub.tick_loop())
    except Exception:
        PROVIDER_TASK = None
    try:
        POLL_TASK = asyncio.create_task(_poll_interval_loop()) if int(settings.poll_ms or 0) > 0 else None
    except Exception:
        POLL_TASK = None
    try:
        REFRESH_TASK = asyncio.create_task(_refresh_scheduler_loop())
    except Exception:
        REFRESH_TASK = None
    try:
        RATE_REFRESH_TASK = asyncio.create_task(_rate_refresh_scheduler_loop())
    except Exception:
        RATE_REFRESH_TASK = None
    try:
        MODEL_PROBE_TASK = asyncio.create_task(_model_probe_scheduler_loop())
    except Exception:
        MODEL_PROBE_TASK = None
    try:
        from . import keepalive as _keepalive
        KEEPALIVE_TASK = asyncio.create_task(_keepalive.keepalive_scheduler_loop())
    except Exception:
        KEEPALIVE_TASK = None
    yield
    for _task in (CHECKIN_TASK, PROVIDER_TASK, POLL_TASK, REFRESH_TASK, RATE_REFRESH_TASK, MODEL_PROBE_TASK, KEEPALIVE_TASK):
        if _task is not None:
            _task.cancel()
            try:
                await _task
            except asyncio.CancelledError:
                pass
            except Exception:
                pass
    try:
        db.close()
    except Exception:
        pass


app = FastAPI(title="Credit Atlas API", version="2.0.0", docs_url=None, redoc_url=None, lifespan=lifespan)
_APP = app


@app.middleware("http")
async def cors_and_error_middleware(request: Request, call_next):
    if request.method == "OPTIONS":
        return _set_cors(Response(status_code=204), request)
    try:
        response = await call_next(request)
    except RelayError as exc:
        response = _json({"error": {"message": exc.message, "type": "invalid_request_error", "code": exc.code}}, exc.status)
    except Exception as exc:
        try:
            from . import error_log as _el
            _el.error("http_internal_error", exc, component="api_middleware", origin="api_relay",
                      method=request.method, path=request.url.path)
        except Exception:
            pass
        response = _json({"error": {"message": "服务暂时不可用，请稍后重试", "type": "server_error", "code": "internal_error"}}, 500)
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
        errs = PLUGIN_RESULT.get("errors") or {}
        summary = PLUGIN_RESULT.get("summary") or {}
        return {"ok": ok, "db": db_ok, "lastPoll": HOT_RELOAD_STATE.get("lastPoll"),
                "errors": len(errs),
                "pluginErrors": sorted(errs.keys()),
                "pluginSummary": summary,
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
    ident, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    name = str(body.get("name") or body.get("user") or "").strip()
    password = str(body.get("pass") or body.get("password") or "")
    role = str(body.get("role") or "user")
    if not name: return _err("用户名必填", 400)
    if len(password) < 8 or len(password) > 128: return _err("密码长度需为 8-128 位", 400)
    if role not in ("user", "admin"): return _err("角色只能是 user 或 admin", 400)
    if _role_of(ident) != "superadmin" and role == "admin": pass
    users = get_users()
    if name in users: return _err("用户名已存在", 400)
    import secrets as _secrets
    salt = _secrets.token_hex(16)
    credits = 0.0
    try: credits = float(body.get("credits") or 0)
    except Exception: credits = 0.0
    users[name] = {"salt": salt, "hash": _hash_pw(password, salt), "pbkdf2Iterations": 600000,
                   "role": role, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                   "disabled": False, "credits": credits, "totalCredits": credits, "usedCredits": 0,
                   "allowWebLogin": bool(body.get("allowWebLogin", role != "superadmin"))}
    save_users(users)
    return {"ok": True, "user": users_public_name(name)}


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
            "errorDetails": result.get("errorDetails") or {},
            "quarantined": result.get("quarantined") or {},
            "summary": result.get("summary") or {},
            "slots": result.get("slots") or []}



def _plugin_manifest(plugin_id: str) -> dict | None:
    result = PLUGIN_RESULT
    for m in (result.get("manifests") or []):
        if m.get("id") == plugin_id:
            return m
    return None


def _plugin_source_files(plugin_id: str) -> dict:
    """读取插件源码（用户安装目录优先，其次内置目录）与 UI 模块路径。"""
    out = {"code": "", "uiCode": "", "file": "", "builtin": False, "installed": False, "hasUi": False}
    if PLUGIN_MANAGER is None:
        return out
    item = PLUGIN_MANAGER.find_plugin_file(plugin_id)
    if item:
        out["file"] = str(item["file"])
        out["builtin"] = bool(item.get("builtin"))
        out["installed"] = not bool(item.get("builtin"))
        try:
            out["code"] = Path(item["file"]).read_text(encoding="utf-8")
        except Exception:
            out["code"] = ""
    ui_path = PLUGIN_MANAGER.ui_module_path(plugin_id)
    if ui_path:
        out["hasUi"] = True
        try:
            out["uiCode"] = Path(ui_path).read_text(encoding="utf-8")
        except Exception:
            out["uiCode"] = ""
    return out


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




@app.get("/api/plugins/{plugin_id}/detail")
@app.get("/v1/api/plugins/{plugin_id}/detail")
async def api_plugin_detail(plugin_id: str, request: Request):
    """读取单个插件：清单 + 配置 + 源码（用户安装或内置），供前端编辑/查看。"""
    _, err = _require_admin(request)
    if err:
        return err
    if PLUGIN_MANAGER is None:
        return _not_implemented("plugin_manager")
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", plugin_id):
        return _err("插件 ID 非法", 400)
    _reload_plugins(force=False)
    manifest = _plugin_manifest(plugin_id)
    src = _plugin_source_files(plugin_id)
    if manifest is None and not src["file"]:
        return _err("插件不存在", 404)
    schema = (manifest or {}).get("configSchema")
    cfg = PLUGIN_MANAGER.config_store.get(plugin_id, schema if isinstance(schema, dict) else None)
    return {"ok": True, "id": plugin_id, "plugin": manifest or {},
            "enabled": not PLUGIN_MANAGER.is_disabled(plugin_id),
            "config": cfg, "configSchema": schema,
            "code": src["code"], "uiCode": src["uiCode"], "hasUi": src["hasUi"],
            "installed": src["installed"], "builtin": src["builtin"], "file": src["file"]}


@app.get("/api/plugins/{plugin_id}/config")
@app.get("/v1/api/plugins/{plugin_id}/config")
async def api_plugin_config_get(plugin_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    if PLUGIN_MANAGER is None:
        return _not_implemented("plugin_manager")
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", plugin_id):
        return _err("插件 ID 非法", 400)
    _reload_plugins(force=False)
    manifest = _plugin_manifest(plugin_id)
    if manifest is None:
        return _err("插件不存在", 404)
    schema = manifest.get("configSchema")
    cfg = PLUGIN_MANAGER.config_store.get(plugin_id, schema if isinstance(schema, dict) else None)
    return {"ok": True, "id": plugin_id, "config": cfg, "configSchema": schema}


@app.put("/api/plugins/{plugin_id}")
@app.put("/v1/api/plugins/{plugin_id}")
@app.patch("/api/plugins/{plugin_id}")
@app.patch("/v1/api/plugins/{plugin_id}")
async def api_plugin_update(plugin_id: str, request: Request):
    """更新已安装插件的代码/UI 代码（内置只读插件返回 400，可先用同 ID 安装覆盖副本）。"""
    _, err = _require_admin(request)
    if err:
        return err
    if PLUGIN_MANAGER is None:
        return _not_implemented("plugin_manager")
    body = await _body(request)
    code = body.get("code") if "code" in body else None
    ui_code = body.get("uiCode") if "uiCode" in body else (body.get("ui_code") if "ui_code" in body else None)
    if code is None and ui_code is None:
        return _err("缺少要更新的内容：code 或 uiCode", 400)
    result = PLUGIN_MANAGER.update(plugin_id, code, ui_code)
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
    _reload_plugins(force=False)
    manifest = _plugin_manifest(plugin_id)
    schema = (manifest or {}).get("configSchema") if manifest else None
    result = PLUGIN_MANAGER.config_store.set(plugin_id, schema if isinstance(schema, dict) else None,
                                             body.get("config") or {})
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
            "errorDetails": result.get("errorDetails") or {},
            "quarantined": result.get("quarantined") or {},
            "summary": result.get("summary") or {},
            "intervalMs": settings.hot_reload_interval_ms}


# ---------- 平台数据（直接复用 platform.json） ----------
def _providers_file() -> str:
    return os.path.join(settings.data_dir, "providers.json")


def _read_provider_state() -> dict:
    """旧版供应商插件状态文件 providers.json：{disabled:[...], custom:[...]}。"""
    try:
        doc = json.load(open(_providers_file(), encoding="utf-8"))
        if isinstance(doc, dict):
            return {"disabled": [str(x) for x in (doc.get("disabled") or [])],
                    "custom": [c for c in (doc.get("custom") or []) if isinstance(c, dict) and c.get("id")]}
    except Exception:
        pass
    return {"disabled": [], "custom": []}


def _write_provider_state(state: dict) -> None:
    path = _providers_file()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    doc = {"disabled": sorted(set(str(x) for x in (state.get("disabled") or []))),
           "custom": [c for c in (state.get("custom") or []) if isinstance(c, dict)]}
    tmp = f"{path}.tmp-{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


BUILTIN_PROVIDERS = []  # 供应商全部由 plugins/py 插件声明（WorkBuddy/Trae/MiniMax/DeepSeek web 等）

def _provider_list() -> list[dict]:
    """合并内置供应商 + providers.json 自定义 + 插件声明（按 id 去重），并应用启停状态。"""
    state = _read_provider_state()
    disabled = {str(x).lower() for x in state.get("disabled") or []}
    plugins = PLUGIN_RESULT.get("manifests") or []
    data = get_platform()
    out: list[dict] = []

    def add(p: dict) -> None:
        if not p.get("id") or any(x["id"].lower() == str(p["id"]).lower() for x in out):
            return
        p["enabled"] = str(p["id"]).lower() not in disabled and p.get("enabled", True) is not False
        out.append(p)

    for p in BUILTIN_PROVIDERS:
        add(dict(p))
    for p in (data.get("providers") or []):
        if isinstance(p, dict) and p.get("id"):
            add({"id": p.get("id"), "name": p.get("name") or p.get("id"), "enabled": p.get("enabled", True),
                 "builtin": bool(p.get("builtin")), "capabilities": p.get("capabilities") or [],
                 "ui": p.get("ui") or {}})
    for spec in state.get("custom") or []:
        pid = str(spec.get("id") or "").lower()
        add({"id": pid, "name": spec.get("name") or pid, "color": spec.get("color") or "#8fb4ff",
             "glyph": spec.get("glyph") or str(spec.get("name") or pid)[:2], "builtin": False,
             "custom": True, "note": spec.get("note") or "", "checkinInfo": "不支持",
             "capabilities": ["credentials"],
             "ui": {"manualToken": True, "region": False, "authCode": False,
                    "loginHint": f"{spec.get('name') or pid} 为自定义供应商：请使用「手动填写 accessToken」导入账号。"}})
    for m in plugins:
        if "provider" in (m.get("capabilities") or []):
            add({"id": m["id"], "name": m.get("providerName") or m.get("name") or m["id"],
                 "color": m.get("color") or "#8fb4ff",
                 "glyph": m.get("glyph") or str(m.get("name") or m["id"])[:2],
                 "builtin": bool(m.get("builtin", False)),
                 "checkinInfo": "接口签到" if "checkin" in (m.get("capabilities") or []) else "不支持",
                 "capabilities": m.get("capabilities") or [], "ui": m.get("ui") or {"manualToken": True},
                 "plugin": True, "tag": m.get("tag") or ""})
    return out


@app.get("/api/platform/providers")
@app.get("/v1/api/platform/providers")
async def api_platform_providers(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    return {"providers": _provider_list()}


@app.post("/api/platform/providers")
@app.post("/v1/api/platform/providers")
async def api_platform_provider_create(request: Request):
    """新增自定义供应商（只登记凭据池，供手动导入 accessToken）。"""
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    pid = re.sub(r"[^a-z0-9_-]", "", str(body.get("id") or "").strip().lower())
    name = str(body.get("name") or "").strip()
    if not pid or not name:
        return _err("供应商 id 与 name 必填（id 只允许小写字母/数字/-/_）", 400)
    if any(p["id"].lower() == pid for p in _provider_list()):
        return _err(f"供应商 {pid} 已存在", 409)
    state = _read_provider_state()
    state["custom"] = list(state.get("custom") or []) + [{
        "id": pid, "name": name, "color": str(body.get("color") or "#8fb4ff")[:16],
        "glyph": str(body.get("glyph") or name[:2])[:4], "note": str(body.get("note") or "")[:200],
    }]
    _write_provider_state(state)
    plugin = next((p for p in _provider_list() if p["id"] == pid), None)
    return {"ok": True, "provider": plugin, "id": pid}


@app.patch("/api/platform/providers/{provider_id}")
@app.patch("/v1/api/platform/providers/{provider_id}")
async def api_platform_provider_patch(provider_id: str, request: Request):
    """启用/停用供应商（内置供应商只可停用，不可删除）。"""
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    target = next((p for p in _provider_list() if p["id"].lower() == str(provider_id).lower()), None)
    if not target:
        return _err("供应商不存在", 404)
    state = _read_provider_state()
    disabled = {str(x).lower() for x in state.get("disabled") or []}
    enabled = bool(body.get("enabled", True))
    if enabled:
        disabled.discard(target["id"].lower())
    else:
        disabled.add(target["id"].lower())
    state["disabled"] = sorted(disabled)
    _write_provider_state(state)
    target["enabled"] = enabled
    return {"ok": True, "provider": target, "id": target["id"], "enabled": enabled}


@app.delete("/api/platform/providers/{provider_id}")
@app.delete("/v1/api/platform/providers/{provider_id}")
async def api_platform_provider_delete(provider_id: str, request: Request):
    """删除自定义供应商（内置仅可停用）。"""
    _, err = _require_admin(request)
    if err:
        return err
    target = next((p for p in _provider_list() if p["id"].lower() == str(provider_id).lower()), None)
    if not target:
        return _err("供应商不存在", 404)
    if target.get("builtin"):
        return _err("内置供应商不支持删除，请停用", 400)
    state = _read_provider_state()
    state["custom"] = [c for c in (state.get("custom") or []) if str(c.get("id") or "").lower() != target["id"].lower()]
    state["disabled"] = [d for d in (state.get("disabled") or []) if str(d).lower() != target["id"].lower()]
    _write_provider_state(state)
    return {"ok": True, "id": target["id"]}


def _load_phone_map() -> dict:
    """账号 → 手机号映射：data/phone-map.json（平台 key 小写，账号 ID/账号名 → 手机号）。"""
    try:
        with open(os.path.join(settings.data_dir, "phone-map.json"), encoding="utf-8") as f:
            doc = json.load(f)
        return doc if isinstance(doc, dict) else {}
    except Exception:
        return {}


def _account_phone(acc: dict, pmap: dict) -> str:
    """旧 Node #phoneOf 口径：映射表 → 凭据自带手机号 → 11 位账号名本身。"""
    m = pmap.get(str(acc.get("platform") or "").lower()) or {}
    if isinstance(m, dict):
        if acc.get("accountId") and m.get(acc.get("accountId")):
            return str(m[acc["accountId"]])
        if acc.get("account") and m.get(acc.get("account")):
            return str(m[acc["account"]])
    if acc.get("credentialPhone"):
        return str(acc["credentialPhone"])
    acct = str(acc.get("account") or "")
    if re.fullmatch(r"\d{11}", acct):
        return acct
    return ""


def _decorate_accounts(accounts: list) -> list:
    """为账号补充 phone / displayPhone / displayName，供前端账号显示与一键复制手机号使用。

    present=false 的占位记录（凭据缺失的旧行）不进接口返回，与旧 Node listAccounts 一致：
    它们留在 platform.json 里以便账号恢复后沿用配置，但不出现在界面统计与列表里。
    """
    pmap = _load_phone_map()
    out = []
    for a in accounts or []:
        if isinstance(a, dict) and a.get("present") is False:
            continue
        row = dict(a)
        phone = _account_phone(row, pmap)
        row["phone"] = phone
        row["displayPhone"] = phone
        row["displayName"] = phone or row.get("account") or row.get("accountId") or row.get("id") or ""
        out.append(row)
    return out


@app.get("/api/platform/accounts")
@app.get("/v1/api/platform/accounts")
async def api_platform_accounts(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform()
    accounts = _decorate_accounts(data.get("accounts") or [])
    keys = [_public_key(k) for k in (data.get("virtualKeys") or [])]
    return {"accounts": accounts, "data": accounts, "keys": keys,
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
            cands.append({"id": f"{ent['id']}-{ent.get('tag') or _platform_tag(ent.get('platform'))}",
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
            tag = _platform_tag(p)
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


@app.patch("/api/platform/models/{model_id}")
@app.patch("/v1/api/platform/models/{model_id}")
async def api_platform_model_patch(model_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    models = data.get("models") or {}
    entries = models.get("entries") if isinstance(models, dict) else models
    if not isinstance(entries, list):
        return _err("模型目录为空", 404)
    for e in entries:
        if str(e.get("id")) == model_id:
            if "exposed" in body:
                e["exposed"] = bool(body["exposed"])
            if "customName" in body:
                e["customName"] = str(body["customName"] or "")
            if isinstance(body.get("bindings"), dict):
                for plat, patch in body["bindings"].items():
                    if isinstance(patch, dict):
                        e.setdefault("bindings", {}).setdefault(plat, {}).update(patch)
            if isinstance(body.get("rotation"), dict):
                e.setdefault("rotation", {}).update(body["rotation"])
            save_platform(data)
            return {"ok": True, "model": e}
    return _err("模型不存在", 404)


@app.post("/api/platform/models/bulk")
@app.post("/v1/api/platform/models/bulk")
async def api_platform_models_bulk(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    exposed = bool(body.get("exposed"))
    data = get_platform()
    models = data.get("models") or {}
    entries = models.get("entries") if isinstance(models, dict) else models
    if isinstance(entries, list):
        for e in entries:
            if isinstance(e, dict):
                e["exposed"] = exposed
        save_platform(data)
    return {"ok": True, "exposed": exposed}


@app.post("/api/register")
@app.post("/v1/api/register")
async def api_register(request: Request):
    body = await _body(request)
    st = get_auth_settings()
    if not st.get("registrationEnabled"):
        return _err("自助注册未开启", 403)
    name = str(body.get("user") or body.get("name") or "").strip()
    password = str(body.get("pass") or body.get("password") or "")
    if not name or len(password) < 8:
        return _err("用户名必填，密码至少 8 位", 400)
    users = get_users()
    if name in users:
        return _err("用户名已存在", 400)
    from .security import AuthService
    try:
        AuthService().seed_user(name, password, role="user", allowWebLogin=True)
    except Exception:
        pass
    return {"ok": True, "user": users_public()[0] if users_public() else {"name": name}}


@app.get("/api/platform/overview")
@app.get("/v1/api/platform/overview")
async def api_platform_overview(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform()
    accounts = [a for a in (data.get("accounts") or []) if a.get("present") is not False]

    # 账号统计（旧版返回结构：前端 renderOverview 读 accounts.total/healthy/enabled/byPlatform）
    by_platform = {}
    for a in accounts:
        row = by_platform.setdefault(a.get("platform") or "未知", {"platform": a.get("platform") or "未知", "total": 0, "healthy": 0, "enabled": 0})
        row["total"] += 1
        if a.get("healthy") is True:
            row["healthy"] += 1
        if a.get("enabled") is not False:
            row["enabled"] += 1
    now_ms = int(time.time() * 1000)
    expiring7d = sum(1 for a in accounts if 0 < int(a.get("expiresAtMs") or 0) - now_ms <= 7 * 86400000)
    expired = sum(1 for a in accounts if 0 < int(a.get("expiresAtMs") or 0) <= now_ms)

    # 今日签到统计（北京时区日期）
    day = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d")
    today_checkins = [c for c in (data.get("checkins") or []) if str(c.get("finishedAt") or c.get("startedAt") or "").startswith(day)]
    ok_status = {"claimed", "success", "ok", "成功", "成功领取"}
    claimed_list = [c for c in today_checkins if c.get("ok") is True and str(c.get("status") or "").lower() in ok_status]
    by_account = {}
    for c in claimed_list:
        k = f"{c.get('platform') or ''}|{c.get('accountId') or c.get('account') or ''}"
        by_account[k] = max(by_account.get(k) or 0, float(c.get("credit") or 0))

    # 24h 网关请求统计
    since = (datetime.now(timezone.utc) - timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    row24 = db.one("SELECT COUNT(*) AS count, SUM(CASE WHEN status < 400 THEN 1 ELSE 0 END) AS ok FROM requests WHERE created_at >= %s", (since,)) or {}
    cnt24 = int(row24.get("count") or 0)
    ok24 = int(row24.get("ok") or 0)
    upstreams = data.get("upstreams") or []

    return {"settings": data.get("settings") or {},
            "accounts": {"total": len(accounts),
                         "healthy": sum(1 for a in accounts if a.get("healthy") is True),
                         "enabled": sum(1 for a in accounts if a.get("enabled") is not False),
                         "expiring7d": expiring7d,
                         "expired": expired,
                         "byPlatform": list(by_platform.values())},
            "checkins": {"today": len(today_checkins),
                         "claimed": len(claimed_list),
                         "already": sum(1 for c in today_checkins if c.get("status") == "already"),
                         "failed": sum(1 for c in today_checkins if c.get("ok") is not True and c.get("status") != "unsupported"),
                         "successAccounts": len(by_account),
                         "gainedToday": round(sum(by_account.values()), 2)},
            "gateway": {"requests24h": cnt24,
                        "successRate": round(ok24 / cnt24 * 1000) / 10 if cnt24 else 100,
                        "activeUpstreams": sum(1 for u in upstreams if u.get("enabled") is not False and u.get("status") == "healthy"),
                        "upstreams": upstreams,
                        "requests": db.query("SELECT id, key_id, provider, model, status, latency_ms, input_tokens, output_tokens, owner, error, created_at FROM requests ORDER BY id DESC LIMIT 8")},
            "upstreams": upstreams,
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


EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"]
# 默认输入模态：绑定未显式声明 input 时按「文本 + 图像」算，识图能力默认对所有平台模型可用
DEFAULT_INPUT_MODALITIES = ("text", "image")
# 默认输出模态：普通对话模型只产出文本
DEFAULT_OUTPUT_MODALITIES = ("text",)


def _binding_modalities(b: dict) -> tuple[list[str], list[str]]:
    """绑定声明的输入 / 输出模态（未声明时走默认值）。"""
    inp = b.get("input")
    if not isinstance(inp, list) or not inp:
        inp = list(DEFAULT_INPUT_MODALITIES)
    out = b.get("output")
    if not isinstance(out, list) or not out:
        out = list(DEFAULT_OUTPUT_MODALITIES)
    return list(inp), list(out)


def _binding_capabilities(b: dict | None, inp: list[str], out: list[str], mid: str = "") -> list[str]:
    """由输入/输出模态 + 绑定显式声明推导能力清单。

    覆盖多模态供应商的生成类能力：识图(vision)、工具(tools)、文生图(image_generation)、
    图生视频/文生视频(video_generation)、语音合成(text_to_speech / tts)、语音转写(speech_to_text /
    transcription)、向量(embedding)。显式 capabilities 字段优先，其余按模态推导去重。
    """
    bb = b or {}
    caps: list[str] = []

    def add(x: str) -> None:
        if x and x not in caps:
            caps.append(x)

    explicit = bb.get("capabilities")
    if isinstance(explicit, list):
        for x in explicit:
            add(str(x))
    if bb.get("tools") is not False:
        add("tools")
    if "image" in inp:
        add("vision")
    if "audio" in inp:
        add("speech_to_text")
    if "image" in out:
        add("image_generation")
    if "video" in out:
        add("video_generation")
    if "audio" in out:
        add("text_to_speech")
    if "embedding" in out or bb.get("embedding") is True:
        add("embedding")
    low = str(mid or bb.get("modelId") or "").lower()
    if any(k in low for k in ("embed", "bge-", "text-embedding")):
        add("embedding")
    return caps


def _entry_reasoning(entry: dict, platform: str | None = None) -> dict | None:
    """汇总模型绑定里的思考档位：supportedEfforts / defaultEffort / allowOff。"""
    bindings = entry.get("bindings") or {}
    plats = [platform] if platform else list(bindings)
    efforts: list[str] = []
    default_effort = None
    allow_off = False
    found = False
    for plat in plats:
        b = bindings.get(plat)
        if not isinstance(b, dict) or b.get("enabled", True) is False:
            continue
        r = b.get("reasoning")
        if not isinstance(r, dict):
            continue
        found = True
        for e in (r.get("supportedEfforts") or []):
            if str(e) not in efforts:
                efforts.append(str(e))
        if default_effort is None and r.get("defaultEffort"):
            default_effort = str(r["defaultEffort"])
        if r.get("canDisableThinking") is True or r.get("allowOff") is True:
            allow_off = True
    if not found:
        return None
    efforts = sorted(efforts, key=lambda x: (EFFORT_ORDER.index(x) if x in EFFORT_ORDER else 99, x))
    if not efforts and not default_effort:
        return None
    return {"supported": bool(efforts), "efforts": efforts, "defaultEffort": default_effort, "allowOff": allow_off}


def _reasoning_fields(entry: dict, platform: str | None = None) -> dict:
    r = _entry_reasoning(entry, platform)
    if not r or not r["supported"]:
        return {}
    labels = {"low": "低", "medium": "中", "high": "高", "xhigh": "超高", "max": "最大"}
    return {
        "reasoning": {"supported": True, "efforts": [{"id": e, "label": labels.get(e, e)} for e in r["efforts"]],
                      "default_effort": r["defaultEffort"], "allow_off": r["allowOff"]},
        "reasoning_effort": {"supported": True, "efforts": r["efforts"],
                             "default": r["defaultEffort"], "allow_off": r["allowOff"]},
    }


def _model_item(entry: dict, platform: str, tag: str) -> dict:
    b = (entry.get("bindings") or {}).get(platform) or {}
    item = {"id": f"{entry.get('id')}-{tag}", "object": "model", "created": 1700000000,
            "owned_by": "Credit Atlas", "name": f"[{tag}] {entry.get('name') or entry.get('id')}",
            "display_name": f"[{tag}] {entry.get('name') or entry.get('id')}", "base_name": entry.get("name") or entry.get("id"),
            "platforms": [platform], "platform": platform, "available": True}
    if b.get("contextWindow"):
        item["context_length"] = int(b["contextWindow"])
    if b.get("maxTokens"):
        item["max_output_tokens"] = int(b["maxTokens"])
    # 输入/输出模态未声明时走默认值：输入默认「文本 + 图像」，输出默认「文本」。
    inp, out = _binding_modalities(b)
    item["input_modalities"] = list(inp)
    item["input"] = list(inp)
    item["output_modalities"] = list(out)
    item["output"] = list(out)
    if b.get("creditMultiplier") is not None:
        item["credit_multiplier"] = float(b["creditMultiplier"])
    # 能力清单独立于 tools 字段输出：缺 tools 时按默认支持处理，视能力不会因字段缺失而丢失
    tools_ok = b.get("tools") is not False
    item["tools"] = tools_ok
    item["supports_tools"] = tools_ok
    item["capabilities"] = _binding_capabilities(b, inp, out, str(entry.get("id") or ""))
    item.update(_reasoning_fields(entry, platform))
    return item


@app.get("/models")
@app.get("/v1/models")
async def relay_models(request: Request):
    _relay_identity(request)
    data = get_platform()
    settings = data.get("settings") or {}
    items: list[dict] = []
    entries = [e for e in _platform_models() if isinstance(e, dict)]
    if settings.get("autoModesEnabled", True) is not False:
        by_id = {e.get("id"): e for e in entries}
        for mid, mname, mid_mode in (("auto-free", "免费优先", "free"), ("auto-speed", "速度优先", "speed"), ("auto-performance", "性能优先", "performance")):
            auto_item = {"id": mid, "object": "model", "created": 1700000000, "owned_by": "Credit Atlas",
                         "name": mname, "display_name": mname, "auto": True, "autoMode": mid_mode, "available": True}
            # 自动档的思考档位：取候选模型（用户自定义库或默认）共同支持的档位
            try:
                from .gateway import _auto_candidates
                cands = _auto_candidates(mid)
            except Exception:
                cands = []
            efforts: list[str] = []
            default_effort = None
            allow_off = True
            any_reason = False
            for c in cands:
                ent = by_id.get(c.get("id"))
                r = _entry_reasoning(ent or {}, c.get("platform"))
                if not r or not r["supported"]:
                    allow_off = False
                    continue
                any_reason = True
                for e in r["efforts"]:
                    if e not in efforts:
                        efforts.append(e)
                if default_effort is None and r["defaultEffort"]:
                    default_effort = r["defaultEffort"]
                allow_off = allow_off and bool(r["allowOff"])
            if any_reason and efforts:
                efforts = sorted(efforts, key=lambda x: (EFFORT_ORDER.index(x) if x in EFFORT_ORDER else 99, x))
                labels = {"low": "低", "medium": "中", "high": "高", "xhigh": "超高", "max": "最大"}
                auto_item["reasoning"] = {"supported": True, "efforts": [{"id": e, "label": labels.get(e, e)} for e in efforts],
                                          "default_effort": default_effort, "allow_off": allow_off}
                auto_item["reasoning_effort"] = {"supported": True, "efforts": efforts,
                                                 "default": default_effort, "allow_off": allow_off}
            # 自动档能力取自候选模型：任一候选支持识图/工具，即对自动档声明可用
            caps_tools = False
            caps_vision = False
            for c in cands:
                ent = by_id.get(c.get("id")) or {}
                bb = (ent.get("bindings") or {}).get(c.get("platform")) or {}
                inp = bb.get("input") if isinstance(bb.get("input"), list) and bb.get("input") else list(DEFAULT_INPUT_MODALITIES)
                if bb.get("tools") is not False:
                    caps_tools = True
                if "image" in inp:
                    caps_vision = True
            if cands:
                auto_item["input_modalities"] = list(DEFAULT_INPUT_MODALITIES)
                auto_item["input"] = list(DEFAULT_INPUT_MODALITIES)
                auto_item["output_modalities"] = list(DEFAULT_OUTPUT_MODALITIES)
                auto_item["output"] = list(DEFAULT_OUTPUT_MODALITIES)
                auto_item["tools"] = caps_tools
                auto_item["supports_tools"] = caps_tools
                auto_item["capabilities"] = (["tools"] if caps_tools else []) + (["vision"] if caps_vision else [])
            items.append(auto_item)
    for e in entries:
        if not e.get("exposed"):
            continue
        bindings = e.get("bindings") or {}
        for p in bindings:
            if not isinstance(bindings.get(p), dict) or bindings[p].get("enabled", True) is False:
                continue
            tag = _platform_tag(p)
            items.append(_model_item(e, p, tag))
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
    path = request.url.path
    if path.endswith("/search") or path.endswith("/web_search"):
        return await _relay_search(request)
    if path.endswith("/messages"):
        return await _relay_anthropic_messages(request)
    if path.endswith("/messages/count_tokens"):
        return await _relay_anthropic_count_tokens(request)
    if path.endswith("/responses"):
        return await _relay_responses(request)
    if path.endswith("/audio/speech"):
        return await _relay_audio_speech(request)
    if path.endswith("/audio/transcriptions"):
        return await _relay_audio_transcriptions(request)
    return await relay_chat(request, path)


def _relay_vkey(request: Request) -> dict:
    auth = request.headers.get("authorization", "") or request.headers.get("x-api-key", "")
    key = auth[7:].strip() if auth.lower().startswith("bearer ") else auth.strip()
    vkey = find_virtual_key(key)
    if not vkey:
        raise RelayError(401, "虚拟 Key 无效或已冻结", "invalid_api_key")
    return vkey


async def _relay_anthropic_messages(request: Request) -> Any:
    """Anthropic Messages API：请求转 OpenAI 形状后复用 gateway 的路由/轮换，响应再转回 Anthropic。

    错误响应按 Anthropic 形状 {"type":"error","error":{...}} 返回。
    """
    from . import protocols as _protocols
    try:
        raw = await request.json()
    except Exception:
        raise RelayError(400, "请求体必须是合法 JSON", "invalid_json")
    if not isinstance(raw, dict) or not str(raw.get("model") or "").strip():
        raise RelayError(400, "缺少 model 字段", "missing_model")
    chat_body = _protocols.anthropic_to_openai_request(raw)
    stream = bool(raw.get("stream")) and not raw.get("_no_stream")
    chat_body["stream"] = stream
    try:
        resp = await relay_chat(request, request.url.path, body=chat_body)
    except RelayError as exc:
        out = _json(_protocols.anthropic_error(exc.status, exc.message), exc.status)
        return _set_cors(out, request)
    if stream and isinstance(resp, StreamingResponse):
        model = str(chat_body.get("model") or "")
        orig_iter = resp.body_iterator

        async def gen():
            writer = _protocols.AnthropicStreamWriter(model)
            buf = b""
            try:
                async for chunk in orig_iter:
                    if isinstance(chunk, str):
                        chunk = chunk.encode("utf-8")
                    buf += chunk
                    while b"\n" in buf:
                        line, buf = buf.split(b"\n", 1)
                        text = line.decode("utf-8", "replace").strip()
                        if not text.startswith("data:"):
                            continue
                        payload = text[5:].strip()
                        if not payload or payload == "[DONE]":
                            continue
                        try:
                            j = json.loads(payload)
                        except Exception:
                            continue
                        writer.push_chunk(j)
            except Exception:
                pass
            yield writer.finish()
        return StreamingResponse(gen(), media_type="text/event-stream",
                                 headers={"cache-control": "no-cache, no-transform",
                                          "connection": "keep-alive", "x-accel-buffering": "no"})
    if isinstance(resp, StreamingResponse):
        return resp
    msg = _protocols.openai_to_anthropic_message(resp if isinstance(resp, dict) else {}, chat_body.get("model"))
    return _json(msg)


async def _relay_anthropic_count_tokens(request: Request) -> Any:
    """Anthropic count_tokens：优先插件 count_tokens 钩子（官方接口），否则本地估算。"""
    from . import protocols as _protocols
    _relay_vkey(request)
    try:
        body = await request.json()
    except Exception:
        raise RelayError(400, "请求体必须是合法 JSON", "invalid_json")
    model = str(body.get("model") or "").strip()
    entry = _load_catalog().get(model) if model else None
    if entry:
        platform = str(entry.get("platform") or "").lower()
        hook = provider_hub.get(platform) or {}
        fn = hook.get("count_tokens")
        if callable(fn):
            try:
                r = fn(body, entry)
                if hasattr(r, "__await__"):
                    r = await r
                if isinstance(r, dict) and r.get("input_tokens") is not None:
                    return {"input_tokens": int(r["input_tokens"])}
            except Exception:
                pass
    return {"input_tokens": _protocols.estimate_anthropic_tokens(body)}


async def _relay_responses(request: Request) -> Any:
    """OpenAI Responses API：请求转 Chat 后复用 gateway，响应转回 Responses 对象。"""
    from . import protocols as _protocols
    try:
        raw = await request.json()
    except Exception:
        raise RelayError(400, "请求体必须是合法 JSON", "invalid_json")
    if not isinstance(raw, dict) or not str(raw.get("model") or "").strip():
        raise RelayError(400, "缺少 model 字段", "missing_model")
    want_stream = bool(raw.get("stream"))
    chat_body = _protocols.responses_request_to_chat(raw)
    try:
        resp = await relay_chat(request, request.url.path, body=chat_body)
    except RelayError as exc:
        raise
    if isinstance(resp, StreamingResponse):
        return resp
    out = _protocols.chat_completion_to_responses(resp if isinstance(resp, dict) else {}, raw.get("model"))
    if want_stream:
        return StreamingResponse(iter([_protocols.responses_sse_events(out).encode("utf-8")]),
                                 media_type="text/event-stream",
                                 headers={"cache-control": "no-cache, no-transform",
                                          "connection": "keep-alive", "x-accel-buffering": "no"})
    return _json(out)


async def _relay_audio_speech(request: Request) -> Any:
    """OpenAI /v1/audio/speech：经 comfyfleet 调度 TTS（默认夏一可声纹），返回音频字节。"""
    from . import audio as _audio
    _relay_vkey(request)
    try:
        body = await request.json()
    except Exception:
        raise RelayError(400, "请求体必须是合法 JSON", "invalid_json")
    text = str(body.get("input") or body.get("text") or "").strip()
    if not text:
        raise RelayError(400, "缺少 input 文本", "invalid_request")
    try:
        res = await _audio.synthesize_speech(text, body.get("voice"), body.get("speed", body.get("duration_factor")))
    except _audio.AudioError as exc:
        raise RelayError(exc.status, exc.message, exc.code)
    return Response(content=res["audio"], media_type=res.get("content_type") or "audio/wav",
                    headers={"content-disposition": f'inline; filename={res.get("filename") or "speech.wav"}'})


async def _relay_audio_transcriptions(request: Request) -> Any:
    """OpenAI /v1/audio/transcriptions：multipart 或 JSON(base64) 音频 → ASR 文本。"""
    from . import audio as _audio
    _relay_vkey(request)
    ctype = str(request.headers.get("content-type") or "")
    audio_bytes = b""
    filename = "audio.wav"
    language = "zh"
    if "multipart/form-data" in ctype:
        form = await request.form()
        f = form.get("file") or form.get("audio")
        if f is None:
            raise RelayError(400, "缺少 file 字段", "invalid_request")
        try:
            audio_bytes = await f.read()
        except Exception:
            audio_bytes = getattr(f, "file", None).read() if hasattr(f, "file") else b""
        filename = str(getattr(f, "filename", None) or "audio.wav")
        language = str(form.get("language") or "zh")
    else:
        try:
            body = await request.json()
        except Exception:
            raise RelayError(400, "请求体必须是合法 JSON", "invalid_json")
        b64 = body.get("audio_base64") or body.get("audio") or ""
        import base64 as _b64
        try:
            audio_bytes = _b64.b64decode(b64) if b64 else b""
        except Exception:
            audio_bytes = b""
        filename = str(body.get("filename") or "audio.wav")
        language = str(body.get("language") or "zh")
    if not audio_bytes:
        raise RelayError(400, "缺少音频数据", "invalid_request")
    try:
        res = await _audio.transcribe_audio(audio_bytes, filename, language)
    except _audio.AudioError as exc:
        raise RelayError(exc.status, exc.message, exc.code)
    return _json({"text": res.get("text") or "", "task_no": res.get("task_no")})




async def _relay_search(request: Request) -> Any:
    """虚拟 Key 联网搜索：/search、/web_search 与 /v1 别名。"""
    auth = request.headers.get("authorization", "") or request.headers.get("x-api-key", "")
    key = auth[7:].strip() if auth.lower().startswith("bearer ") else auth.strip()
    vkey = find_virtual_key(key)
    if not vkey:
        raise RelayError(401, "虚拟 Key 无效或已冻结", "invalid_api_key")
    data = get_platform()
    if (data.get("settings") or {}).get("webSearchEnabled") is False:
        raise RelayError(403, "联网搜索未启用", "web_search_disabled")
    body = {}
    if request.method == "POST":
        try: body = await request.json()
        except Exception: body = {}
    query = str(body.get("query") or body.get("q") or request.query_params.get("query") or request.query_params.get("q") or "").strip()
    if not query:
        raise RelayError(400, "缺少 query 参数", "missing_query")
    last = "没有可用的搜索账号"
    for _hook in provider_hub.all().values():
        fn = _hook.get("search")
        if callable(fn):
            try:
                r = await fn(query, int(body.get("max_results") or body.get("limit") or 10), bool(body.get("agentic")))
            except Exception as exc:
                last = str(exc)[:160]
                continue
            if isinstance(r, dict) and r.get("ok"):
                return r
            last = (r or {}).get("error") or last
    return _json({"error": {"message": "服务暂时不可用，请稍后重试", "type": "server_error", "code": "upstream_unavailable"}}, 502)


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


# ---------- 平台账号与模型管理（Python 全量接口） ----------
# ---------- 账号身份与重复检测（核心通用 + 插件可按平台扩展） ----------
def _account_identity_keys(acc: dict) -> set[str]:
    """账号的稳定身份键集合：同一平台内任一键相同即视为同一账号。

    不同平台身份口径不同，核心统一收集候选键；插件可在 provider_hub 注册
    ``identity_keys(acc) -> list[str]`` 补充平台专有键（如 WorkBuddy 的 uid、
    Trae 的 userId、MiniMax 的手机号）。
    """
    src = acc if isinstance(acc, dict) else {}
    keys: set[str] = set()
    for k in ("accountId", "id", "credentialPhone", "phone", "upstreamId"):
        v = str(src.get(k) or "").strip()
        if v and v.lower() not in ("unknown", "none", "null"):
            keys.add(v)
    # 账号显示名若是纯手机号（11 位数字）也可作为身份键
    acct = str(src.get("account") or "").strip()
    if re.fullmatch(r"1\d{10}", acct):
        keys.add(acct)
    plat = str(src.get("platform") or "").strip().lower()
    hook = provider_hub.get(plat)
    if hook and callable(hook.get("identity_keys")):
        try:
            for v in hook["identity_keys"](src) or []:
                v = str(v or "").strip()
                if v and v.lower() not in ("unknown", "none", "null"):
                    keys.add(v)
        except Exception as exc:
            try:
                from . import error_log as _el
                _el.error("identity_keys_failed", exc, component="accounts", origin="plugin",
                          plugin_id=plat, account=acct)
            except Exception:
                pass
    return keys


def find_duplicate_accounts(data: dict | None = None) -> list[dict]:
    """检测同平台重复账号：返回每组重复的详细报告。

    占位账号（present=False 或账号名为 unknown）不参与判定，避免误报历史占位行。
    """
    data = data if data is not None else get_platform()
    groups: dict[tuple[str, str], list[dict]] = {}
    for acc in data.get("accounts") or []:
        if not isinstance(acc, dict) or acc.get("present") is False:
            continue
        plat = str(acc.get("platform") or "").strip()
        if not plat or str(acc.get("account") or "").strip().lower() == "unknown":
            continue
        for key in _account_identity_keys(acc):
            groups.setdefault((plat.lower(), key), []).append(acc)
    seen_pairs: set[tuple] = set()
    out: list[dict] = []
    for (plat_l, key), rows in groups.items():
        if len(rows) < 2:
            continue
        ids = tuple(sorted(str(r.get("id") or "") for r in rows))
        if ids in seen_pairs:
            continue
        seen_pairs.add(ids)
        out.append({"platform": rows[0].get("platform"), "identityKey": key,
                    "count": len(rows),
                    "accounts": [{"id": r.get("id"), "account": r.get("account"),
                                  "accountId": r.get("accountId"), "status": r.get("status"),
                                  "healthy": r.get("healthy"), "createdAt": r.get("createdAt")} for r in rows]})
    return out


def deduplicate_accounts(data: dict | None = None) -> dict:
    """合并同平台重复账号：保留最健康/最早/信息最全的一条，其余删除并合并冷却/签到/设备配置。"""
    data = data if data is not None else get_platform()
    dups = find_duplicate_accounts(data)
    removed: list[dict] = []
    to_remove_ids: set[str] = set()
    for group in dups:
        rows = [a for a in (data.get("accounts") or [])
                if a.get("id") in {x["id"] for x in group["accounts"]}]
        if len(rows) < 2:
            continue
        def rank(a):
            healthy = 1 if a.get("healthy") and a.get("status") == "active" else 0
            present = 1 if a.get("present") is not False else 0
            info = sum(1 for k in ("credentialPhone", "accountId", "device", "expiresAtMs") if a.get(k))
            # 健康优先 → 信息全优先 → 最早创建优先（createdAt 是 ISO 字符串，按字典序升序即更早）
            return (healthy, present, info, str(a.get("createdAt") or ""))
        rows.sort(key=lambda a: (rank(a)[0], rank(a)[1], rank(a)[2]), reverse=True)
        rows.sort(key=lambda a: str(a.get("createdAt") or ""))  # 稳定排序：同级别保留最早创建
        keeper = rows[0]
        for loser in rows[1:]:
            lid = str(loser.get("id") or "")
            if not lid or lid in to_remove_ids:
                continue
            for k, v in loser.items():
                if k not in keeper or keeper.get(k) in (None, "", False):
                    keeper[k] = v
            to_remove_ids.add(lid)
            removed.append({"id": lid, "platform": loser.get("platform"),
                            "account": loser.get("account"), "mergedInto": keeper.get("id")})
    if to_remove_ids:
        data["accounts"] = [a for a in (data.get("accounts") or []) if str(a.get("id") or "") not in to_remove_ids]
        save_platform(data)
        try:
            from . import gateway as _gw
            for rid in to_remove_ids:
                _gw.reset_cooldowns(rid)
        except Exception:
            pass
    return {"ok": True, "duplicateGroups": len(dups), "removed": removed}


def _find_account(data: dict, aid: str) -> dict | None:
    for a in data.get("accounts") or []:
        if str(a.get("id")) == str(aid) or str(a.get("accountId")) == str(aid):
            return a
    return None


@app.post("/api/platform/accounts/import")
@app.post("/v1/api/platform/accounts/import")
async def api_platform_account_import(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    platform = str(body.get("platform") or "").strip()
    account = str(body.get("account") or "").strip()
    account_id = str(body.get("accountId") or "").strip()
    token = str(body.get("accessToken") or body.get("token") or "").strip()
    if not platform or not token:
        return _err("缺少 platform 或 accessToken", 400)
    data = get_platform()
    accounts = data.setdefault("accounts", [])
    import hashlib
    aid = hashlib.sha256(f"{platform}:{account_id}/{account}".encode()).hexdigest()
    existing = _find_account(data, aid)
    # 核心重复检测：按平台稳定身份键查找既有账号（兼容旧行 id 口径差异）
    keys = _account_identity_keys({"platform": platform, "account": account, "accountId": account_id,
                                   "credentialPhone": None})
    existing = None
    for a in accounts:
        if str(a.get("platform") or "").strip().lower() != platform.strip().lower():
            continue
        if a.get("present") is False:
            continue
        if keys.intersection(_account_identity_keys(a)) or str(a.get("id")) == aid:
            existing = a
            break
    if existing:
        aid = str(existing.get("id") or aid)
        existing.update({"platform": platform, "account": account or existing.get("account"),
                         "accountId": account_id or existing.get("accountId"),
                         "present": True, "enabled": True})
    else:
        accounts.append({"id": aid, "platform": platform, "account": account or account_id, "accountId": account_id,
                         "present": True, "enabled": True, "healthy": True, "status": "active",
                         "checkin": {"enabled": True, "intervalMs": 0, "lastRunAt": None, "lastStatus": "never", "lastError": ""}})
    settings_map = data.setdefault("settings", {})
    settings_map["credentialOverrides"] = settings_map.get("credentialOverrides") or {}
    override_key = f"{platform}:{account_id or account}"
    hook = provider_hub.get(platform)
    if hook and callable(hook.get("save_credential")):
        try:
            res = hook["save_credential"](account, account_id, token, body, aid)
        except Exception as exc:
            return _err(f"写入凭据失败：{str(exc)[:160]}", 500)
        if isinstance(res, dict) and res.get("ok") is False:
            return _err(str(res.get("error") or "写入凭据失败")[:200], 500)
    # 新账号没有设备身份时按核心口径派生一份（派生/自定义），后续可经 /device 修改
    try:
        target_acc = _find_account(data, aid)
        if target_acc is not None and not target_acc.get("device"):
            _apply_device(target_acc, data)
    except Exception:
        pass
    save_platform(data)
    # 导入成功后立即探测一次，新账号不会停在「健康 + 尚未检测」的假状态
    try:
        target = _find_account(data, aid)
        if target is not None:
            probe_res = await _account_probe.probe_account(target)
            _account_probe.apply_probe(target, probe_res)
            save_platform(data)
    except Exception:
        pass
    # 新增账号成功后立即签到一次（核心统一负责，失败不影响账号落库）
    try:
        await _checkins.checkin_after_grant(aid, platform)
    except Exception:
        pass
    return {"ok": True, "id": aid, "platform": platform}


@app.patch("/api/platform/accounts/{account_id}")
@app.patch("/v1/api/platform/accounts/{account_id}")
async def api_platform_account_patch(account_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    for k in ("enabled", "priority", "weight", "healthy", "status", "expiringSoon"):
        if k in body:
            acc[k] = body[k]
    if "checkinEnabled" in body:
        ck = dict(acc.get("checkin") or {})
        ck["enabled"] = bool(body["checkinEnabled"])
        acc["checkin"] = ck
    if "device" in body and isinstance(body["device"], dict):
        acc["device"] = {**(acc.get("device") or {}), **body["device"]}
    save_platform(data)
    return {"ok": True, "account": acc}


# ---------- 设备身份（派生 / 自定义，核心持有；前端「凭证与设备」页调用） ----------
def _device_salt(data: dict) -> str:
    """平台设备盐（platform.json 的 deviceSalt）；缺失时生成并落盘。"""
    salt = str(data.get("deviceSalt") or "")
    if len(salt) != 64 or any(c not in "0123456789abcdef" for c in salt):
        import secrets as _secrets
        salt = _secrets.token_hex(32)
        data["deviceSalt"] = salt
    return salt


def _expand_hmac(salt: str, identity: str, kind: str, length: int, seed: str = "") -> str:
    import hashlib as _hashlib
    out = ""
    counter = 0
    while len(out) < length:
        out += _hashlib.sha256(f"{salt}\0{identity}\0{kind}\0{seed}\0{counter}".encode()).hexdigest()
        counter += 1
    return out[:length]


def _numeric_device_id(seed: str) -> str:
    """Trae 签到设备号：官方客户端的 15 位数字形状，按账号稳定隔离。"""
    import hashlib as _hashlib
    h = _hashlib.sha256(seed.encode()).digest()
    value = int.from_bytes(h[:8], "big")
    return str(10 ** 15 + value % (9 * 10 ** 15))


def _derive_device_identity(platform: str, account_id: str, salt: str, overrides: dict | None = None) -> dict:
    ov = overrides or {}
    long_identity = str(platform).lower() == "trae"
    machine_len = int(ov.get("machineLength") or (64 if long_identity else 36))
    session_len = int(ov.get("sessionLength") or (64 if long_identity else 36))
    identity = f"{platform}:{account_id}"
    seed = str(ov.get("sessionSeed") or "")
    return {
        "machineId": _expand_hmac(salt, identity, "machine", machine_len),
        "sessionId": _expand_hmac(salt, identity,
                                  "rotating-session" if ov.get("sessionMode") == "rotate" else "session",
                                  session_len, seed),
    }


def _apply_device(acc: dict, data: dict) -> None:
    """按旧版 Node 同口径为新账号补齐 device 身份（无 device 字段时只补一次，已有则原样保留）。"""
    cfg = dict(acc.get("device") or {})
    if cfg.get("machineId") and cfg.get("sessionId"):
        acc["device"] = cfg
        return
    salt = _device_salt(data)
    derived = _derive_device_identity(str(acc.get("platform") or ""), str(acc.get("accountId") or acc.get("id") or ""),
                                      salt, cfg)
    if str(acc.get("platform") or "").lower() == "trae":
        derived["sessionId"] = _numeric_device_id(
            f"trae-checkin\0{derived['machineId']}\0{acc.get('accountId') or ''}\0{cfg.get('sessionSeed') or ''}")
    identity = {
        "machineId": cfg.get("sourceMachineId") or cfg.get("customMachineId") or derived["machineId"],
        "sessionId": cfg.get("sourceSessionId") or cfg.get("customSessionId") or derived["sessionId"],
    }
    acc["device"] = {**cfg, **identity, "mode": cfg.get("mode") or "derived",
                     "sessionMode": cfg.get("sessionMode") or "stable",
                     "sessionSeed": cfg.get("sessionSeed") or "",
                     "generation": int(cfg.get("generation") or 0)}


@app.post("/api/platform/accounts/{account_id}/device")
@app.post("/v1/api/platform/accounts/{account_id}/device")
async def api_platform_account_device(account_id: str, request: Request):
    """设置账号的设备身份：mode=derived（派生）或 custom（自定义 machineId/sessionId）。"""
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    mode = str(body.get("mode") or "derived").strip().lower()
    if mode not in ("derived", "custom"):
        return _err("mode 仅支持 derived / custom", 400)
    dev = dict(acc.get("device") or {})
    dev["mode"] = mode
    if mode == "custom":
        machine_id = str(body.get("machineId") or "").strip().lower()
        session_id = str(body.get("sessionId") or "").strip().lower()
        if not machine_id or not session_id:
            return _err("自定义模式必须填写 machineId 与 sessionId", 400)
        if not re.fullmatch(r"[0-9a-f]{1,128}", machine_id) or not re.fullmatch(r"[0-9a-f]{1,128}", session_id):
            return _err("machineId / sessionId 必须是 1-128 位十六进制字符串", 400)
        dev["customMachineId"] = machine_id
        dev["customSessionId"] = session_id
        dev["machineId"] = machine_id
        dev["sessionId"] = session_id
    else:
        dev.pop("customMachineId", None)
        dev.pop("customSessionId", None)
        dev.pop("machineId", None)
        dev.pop("sessionId", None)
        data_salt = _device_salt(data)
        derived = _derive_device_identity(str(acc.get("platform") or ""),
                                          str(acc.get("accountId") or acc.get("id") or ""),
                                          data_salt, dev)
        if str(acc.get("platform") or "").lower() == "trae":
            derived["sessionId"] = _numeric_device_id(
                f"trae-checkin\0{derived['machineId']}\0{acc.get('accountId') or ''}\0{dev.get('sessionSeed') or ''}")
        dev["machineId"] = derived["machineId"]
        dev["sessionId"] = derived["sessionId"]
    acc["device"] = dev
    acc["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
    save_platform(data)
    return {"ok": True, "account": acc, "device": acc["device"]}


@app.post("/api/platform/accounts/{account_id}/device/rotate")
@app.post("/v1/api/platform/accounts/{account_id}/device/rotate")
async def api_platform_account_device_rotate(account_id: str, request: Request):
    """轮换设备会话：重新生成 sessionSeed 与 sessionId，generation +1。"""
    _, err = _require_admin(request)
    if err:
        return err
    import secrets as _secrets
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    dev = dict(acc.get("device") or {})
    dev.pop("customSessionId", None)
    dev["sessionMode"] = "rotate"
    dev["sessionSeed"] = _secrets.token_hex(32)
    dev["generation"] = int(dev.get("generation") or 0) + 1
    if dev.get("mode") == "custom" and dev.get("customMachineId"):
        dev["machineId"] = dev["customMachineId"]
    else:
        derived = _derive_device_identity(str(acc.get("platform") or ""),
                                          str(acc.get("accountId") or acc.get("id") or ""),
                                          _device_salt(data), dev)
        dev["machineId"] = derived["machineId"]
    derived_id = _derive_device_identity(str(acc.get("platform") or ""),
                                         str(acc.get("accountId") or acc.get("id") or ""),
                                         _device_salt(data), dev)
    if str(acc.get("platform") or "").lower() == "trae":
        dev["sessionId"] = _numeric_device_id(
            f"trae-checkin\0{dev['machineId']}\0{acc.get('accountId') or ''}\0{dev.get('sessionSeed') or ''}")
    else:
        dev["sessionId"] = derived_id["sessionId"]
    acc["device"] = dev
    acc["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
    save_platform(data)
    return {"ok": True, "account": acc, "device": dev}


@app.delete("/api/platform/accounts/{account_id}")
@app.delete("/v1/api/platform/accounts/{account_id}")
async def api_platform_account_delete(account_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    data["accounts"] = [a for a in data.get("accounts", []) if a is not acc]
    save_platform(data)
    return {"ok": True, "deleted": acc.get("id")}


@app.post("/api/platform/accounts/{account_id}/checkin")
@app.post("/v1/api/platform/accounts/{account_id}/checkin")
async def api_platform_account_checkin(account_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    return await _checkins.run_checkins(account_id)


@app.post("/api/platform/accounts/{account_id}/probe")
@app.post("/v1/api/platform/accounts/{account_id}/probe")
async def api_platform_account_probe(account_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    hook = provider_hub.get(acc.get("platform"))
    if hook and callable(hook.get("probe")):
        try:
            res = await hook["probe"](acc)
        except Exception as exc:
            res = {"ok": False, "status": "error", "error": str(exc)[:200]}
        healthy = bool(res.get("ok"))
        if healthy:
            acc.update({"healthy": True, "status": "active", "lastError": ""})
        else:
            acc.update({"healthy": False, "status": res.get("status") or "invalid"})
        save_platform(data)
        return {"ok": healthy, "accountId": acc.get("id"), "healthy": healthy,
                "status": acc.get("status"), "message": res.get("error") or ("账号可用" if healthy else "账号状态异常")}
    ok = acc.get("healthy") is True and acc.get("present") is not False
    return {"ok": ok, "accountId": acc.get("id"), "healthy": ok, "status": acc.get("status") or ("active" if ok else "invalid"),
            "message": acc.get("lastError") or ("账号可用" if ok else "账号状态异常")}


@app.post("/api/platform/accounts/probe")
@app.post("/v1/api/platform/accounts/probe")
async def api_platform_accounts_probe(request: Request):
    """一键检测全部账号（或 body.id 指定单个）：只读请求，不消耗积分。"""
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    single = str(body.get("id") or body.get("accountId") or "").strip()
    if single:
        acc = _find_account(data, single)
        if not acc:
            return _err("账号不存在", 404)
        res = await _account_probe.probe_account(acc)
        out = _account_probe.apply_probe(acc, res)
        save_platform(data)
        out["account"] = acc.get("account")
        out["error"] = out.get("error") or ""
        return out
    targets = [a for a in (data.get("accounts") or []) if a.get("present") is not False]
    results = []
    sem = asyncio.Semaphore(4)

    async def one(acc: dict) -> dict:
        async with sem:
            r = await _account_probe.probe_account(acc)
        out = _account_probe.apply_probe(acc, r)
        out["account"] = acc.get("account")
        return out

    if targets:
        results = list(await asyncio.gather(*[one(a) for a in targets]))
    save_platform(data)
    available = sum(1 for r in results if r.get("ok"))
    return {"ok": True, "total": len(results), "available": available,
            "unavailable": len(results) - available, "results": results,
            "accounts": _decorate_accounts(data.get("accounts") or [])}


@app.post("/api/platform/accounts/model-probe")
@app.post("/v1/api/platform/accounts/model-probe")
async def api_platform_accounts_model_probe(request: Request):
    """账号-模型巡检：先只读探测账号，再按到期时间恢复冻结记录。"""
    _, err = _require_admin(request)
    if err:
        return err
    return await _run_model_probe_once()


async def _run_model_probe_once() -> dict:
    """单轮账号-模型巡检（HTTP 接口与后台调度共用）。"""
    data = get_platform()
    if (data.get("settings") or {}).get("modelProbeEnabled") is False:
        return {"ok": True, "skipped": True, "reason": "modelProbeEnabled=false",
                "checked": 0, "frozen": 0, "recovered": 0}
    started = time.time()
    now_ms = int(started * 1000)
    accounts = [a for a in (data.get("accounts") or []) if a.get("present") is not False and a.get("enabled") is not False]
    fm = _freeze_map(data)
    frozen = recovered = unavailable = 0
    details = []
    for acc in accounts:
        res = await _account_probe.probe_account(acc)
        out = _account_probe.apply_probe(acc, res)
        if not out.get("ok"):
            unavailable += 1
            details.append({"accountId": acc.get("id"), "account": acc.get("account"),
                            "platform": acc.get("platform"), "ok": False, "error": out.get("error") or "不可用"})
            continue
        for key in list(fm.keys()):
            rec = fm.get(key)
            if isinstance(rec, dict) and str(rec.get("accountId")) == str(acc.get("id")) and float(rec.get("frozenUntil") or 0) <= now_ms:
                del fm[key]
                recovered += 1
        details.append({"accountId": acc.get("id"), "account": acc.get("account"),
                        "platform": acc.get("platform"), "ok": True})
    data["accountModelFreeze"] = fm
    last = {"lastRunAt": _account_probe._now_iso(), "durationMs": int((time.time() - started) * 1000),
            "accounts": len(accounts), "frozen": frozen, "recovered": recovered, "unavailableAccounts": unavailable}
    data["modelProbe"] = last
    save_platform(data)
    return {"ok": True, "checked": len(accounts), "frozen": frozen, "recovered": recovered,
            "unavailableAccounts": unavailable, "lastRunAt": last["lastRunAt"], "details": details}


@app.post("/api/platform/accounts/{account_id}/reauthorize")
@app.post("/v1/api/platform/accounts/{account_id}/reauthorize")
async def api_platform_account_reauthorize(account_id: str, request: Request):
    """为已有账号重新发起授权登录：由供应商插件 login_start 钩子提供。"""
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    plat = str(acc.get("platform") or "").strip().lower()
    hook = provider_hub.get(plat)
    if hook and callable(hook.get("login_start")):
        result = await hook["login_start"](acc)
    else:
        return _err(f"{acc.get('platform') or plat} 未提供浏览器授权登录，请使用手动导入 accessToken", 400)
    if result.get("ok"):
        result["platform"] = acc.get("platform")
        result["account"] = acc.get("account")
        result["accountId"] = acc.get("accountId")
    return _json(result, 200 if result.get("ok") else 400)


@app.get("/api/platform/upstreams")
@app.get("/v1/api/platform/upstreams")
async def api_platform_upstreams(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    ups = []
    for u in get_platform().get("upstreams") or []:
        ups.append({k: v for k, v in u.items() if k not in ("apiKeyEncrypted", "apiKey")} | {"hasApiKey": bool(u.get("apiKeyEncrypted") or u.get("apiKey"))})
    return {"data": ups, "upstreams": ups}


@app.post("/api/platform/upstreams")
@app.post("/v1/api/platform/upstreams")
async def api_platform_upstream_create(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    ups = data.setdefault("upstreams", [])
    import uuid
    uid = "up_" + uuid.uuid4().hex[:24]
    item = {"id": uid, "name": str(body.get("name") or "自定义上游"), "type": body.get("type") or "openai",
            "baseUrl": str(body.get("baseUrl") or ""), "apiKey": str(body.get("apiKey") or ""),
            "enabled": body.get("enabled", True), "priority": int(body.get("priority") or 50), "weight": int(body.get("weight") or 1),
            "status": "unknown", "models": body.get("models") or []}
    ups.append(item)
    save_platform(data)
    return {"ok": True, "upstream": {k: v for k, v in item.items() if k != "apiKey"}}


@app.patch("/api/platform/upstreams/{upstream_id}")
@app.patch("/v1/api/platform/upstreams/{upstream_id}")
async def api_platform_upstream_patch(upstream_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    for u in data.get("upstreams") or []:
        if str(u.get("id")) == upstream_id:
            u.update(body)
            save_platform(data)
            return {"ok": True, "upstream": {k: v for k, v in u.items() if k != "apiKey"}}
    return _err("上游不存在", 404)


@app.delete("/api/platform/upstreams/{upstream_id}")
@app.delete("/v1/api/platform/upstreams/{upstream_id}")
async def api_platform_upstream_delete(upstream_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform()
    before = len(data.get("upstreams") or [])
    data["upstreams"] = [u for u in (data.get("upstreams") or []) if str(u.get("id")) != upstream_id]
    save_platform(data)
    return {"ok": len(data["upstreams"]) < before}


@app.post("/api/platform/upstreams/{upstream_id}/test")
@app.post("/v1/api/platform/upstreams/{upstream_id}/test")
async def api_platform_upstream_test(upstream_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    for u in get_platform().get("upstreams") or []:
        if str(u.get("id")) == upstream_id:
            return {"ok": True, "success": True, "message": f"上游 {u.get('name')} 已配置：{u.get('baseUrl')}"}
    return _err("上游不存在", 404)


# ---------- 虚拟 Key / 控制台兼容接口 ----------
@app.get("/api/platform/virtual-keys")
@app.get("/v1/api/platform/virtual-keys")
async def api_virtual_keys_list(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    return {"data": [_public_key(k) for k in (get_platform().get("virtualKeys") or [])]}


@app.post("/api/platform/virtual-keys")
@app.post("/v1/api/platform/virtual-keys")
async def api_virtual_keys_create(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    import hashlib, uuid
    secret = "cp_" + uuid.uuid4().hex + uuid.uuid4().hex[:8]
    key = {"id": "key_" + uuid.uuid4().hex[:24], "name": str(body.get("name") or "新密钥"), "prefix": secret[:11],
           "hash": hashlib.sha256(secret.encode()).hexdigest(), "scopes": body.get("scopes") or ["relay"],
           "enabled": True, "revokedAt": None, "rateLimit": int(body.get("rateLimit") or 0),
           "budgetTokens": int(body.get("budgetTokens") or 0), "usedTokens": 0, "owner": body.get("owner") or "",
           "createdAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")}
    data.setdefault("virtualKeys", []).append(key)
    save_platform(data)
    return {"ok": True, "key": _public_key(key) | {"secret": secret, "plain": secret}}


def _vk(data, key_id):
    return next((k for k in (data.get("virtualKeys") or []) if str(k.get("id")) == str(key_id)), None)


@app.delete("/api/platform/virtual-keys/{key_id}")
@app.delete("/v1/api/platform/virtual-keys/{key_id}")
async def api_virtual_keys_revoke(key_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform(); k = _vk(data, key_id)
    if not k: return _err("密钥不存在", 404)
    k["enabled"] = False; k["revokedAt"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    save_platform(data)
    return {"ok": True, "key": _public_key(k)}


@app.post("/api/platform/virtual-keys/{key_id}/restore")
@app.post("/v1/api/platform/virtual-keys/{key_id}/restore")
async def api_virtual_keys_restore(key_id: str, request: Request):
    _, err = _require_admin(request)
    if err: return err
    data = get_platform(); k = _vk(data, key_id)
    if not k: return _err("密钥不存在", 404)
    k["enabled"] = True; k["revokedAt"] = None
    save_platform(data)
    return {"ok": True, "key": _public_key(k)}


@app.delete("/api/platform/virtual-keys/{key_id}/permanent")
@app.delete("/v1/api/platform/virtual-keys/{key_id}/permanent")
async def api_virtual_keys_purge(key_id: str, request: Request):
    _, err = _require_admin(request)
    if err: return err
    data = get_platform(); before = len(data.get("virtualKeys") or [])
    data["virtualKeys"] = [k for k in (data.get("virtualKeys") or []) if str(k.get("id")) != key_id]
    save_platform(data)
    return {"ok": len(data["virtualKeys"]) < before}


@app.get("/api/platform/gateway/requests")
@app.get("/v1/api/platform/gateway/requests")
async def api_gateway_requests(request: Request):
    _, err = _require_admin(request)
    if err: return err
    q = request.query_params
    limit = min(500, max(1, int(q.get("limit") or 50)))
    rows = db.query("SELECT id, key_id, provider, model, status, latency_ms, input_tokens, output_tokens, owner, error, created_at FROM requests ORDER BY id DESC LIMIT %s", (limit,))
    return {"data": rows, "requests": rows}


def _freeze_map(data: dict | None = None) -> dict:
    data = data or get_platform()
    fm = data.get("accountModelFreeze")
    return fm if isinstance(fm, dict) else {}


def _freeze_list(data: dict, active_only: bool = False) -> list[dict]:
    now = int(time.time() * 1000)
    out = []
    for key, rec in _freeze_map(data).items():
        if not isinstance(rec, dict):
            continue
        until = float(rec.get("frozenUntil") or 0)
        active = until > now
        if active_only and not active:
            continue
        item = dict(rec)
        item["key"] = key
        item["active"] = active
        item["remainingMs"] = max(0, int(until - now))
        out.append(item)
    out.sort(key=lambda x: float(x.get("frozenUntil") or 0))
    return out


def _free_quota_list(data: dict) -> list[dict]:
    """平台免费模型 24h 配额窗口：下次可激活/重置倒计时。"""
    now = int(time.time() * 1000)
    out = []
    for key, w in (data.get("freeQuotaWindows") or {}).items():
        if not isinstance(w, dict):
            continue
        next_at = float(w.get("nextAt") or 0)
        out.append({"key": key, "accountId": w.get("accountId"), "platform": w.get("platform") or "",
                    "modelId": w.get("modelId"), "startedAt": w.get("startedAt"), "nextAt": next_at,
                    "remainingMs": max(0, int(next_at - now)), "updatedAt": w.get("updatedAt"),
                    "lastResult": w.get("lastResult"), "activatedCount": w.get("activatedCount") or 0})
    out.sort(key=lambda x: x["nextAt"])
    return out


def _platform_display_name(pkey: str) -> str:
    hook = provider_hub.get(pkey)
    if hook and hook.get("platform"):
        return str(hook["platform"])
    for m in (PLUGIN_RESULT.get("manifests") or []):
        if str(m.get("id")) == str(pkey) and m.get("name"):
            return str(m["name"])
    return str(pkey)


@app.get("/api/platform/account-models")
@app.get("/v1/api/platform/account-models")
async def api_account_models(request: Request):
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    now = int(time.time() * 1000)
    accounts = [a for a in (data.get("accounts") or []) if a.get("present") is not False and a.get("enabled") is not False]
    fmap = _freeze_map(data)
    entries = []
    for e in _platform_models():
        if not isinstance(e, dict):
            continue
        for pkey, binding in (e.get("bindings") or {}).items():
            if not isinstance(binding, dict) or binding.get("enabled", True) is False:
                continue
            platform = _platform_display_name(pkey)
            plat_accounts = [a for a in accounts if str(a.get("platform")) == platform]
            if not plat_accounts:
                continue
            available, frozen = [], []
            for acc in plat_accounts:
                rec = fmap.get(f"{acc.get('id')}\x00{binding.get('modelId')}") or fmap.get(f"{acc.get('id')}\x00{e.get('id')}")
                if rec and float(rec.get("frozenUntil") or 0) > now:
                    frozen.append({"accountId": acc.get("id"), "account": acc.get("account"), "accountIdText": acc.get("accountId"),
                                   "reason": rec.get("reason"), "error": rec.get("error"), "frozenAt": rec.get("frozenAt"),
                                   "frozenUntil": rec.get("frozenUntil")})
                else:
                    available.append({"accountId": acc.get("id"), "account": acc.get("account"), "accountIdText": acc.get("accountId")})
            rate = binding.get("creditMultiplier")
            entries.append({"id": e.get("id"), "name": e.get("name") or e.get("id"), "platform": pkey, "platformName": platform,
                            "modelId": binding.get("modelId"), "creditMultiplier": float(rate or 0),
                            "isFree": rate is not None and float(rate) == 0, "exposed": e.get("exposed") is True,
                            "accounts": len(plat_accounts), "availableCount": len(available), "frozenCount": len(frozen),
                            "available": available, "frozen": frozen})
    return {"updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()), "lastProbe": data.get("modelProbe") or None,
            "entries": entries}


@app.get("/api/platform/account-model-freezes")
@app.get("/v1/api/platform/account-model-freezes")
async def api_account_model_freezes(request: Request):
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    active_only = request.query_params.get("active") == "1"
    return {"data": _freeze_list(data, active_only), "lastProbe": data.get("modelProbe") or None}


@app.post("/api/platform/free-quota/tick")
@app.post("/v1/api/platform/free-quota/tick")
async def api_platform_free_quota_tick(request: Request):
    _, err = _require_admin(request)
    if err: return err
    checked = activated = 0
    for hook in provider_hub.all().values():
        fn = hook.get("free_quota_tick")
        if callable(fn):
            try:
                r = await fn()
            except Exception:
                continue
            if isinstance(r, dict):
                checked += int(r.get("checked") or 0)
                activated += int(r.get("activated") or 0)
    return {"checked": checked, "activated": activated}


@app.get("/api/platform/free-quota")
@app.get("/v1/api/platform/free-quota")
async def api_platform_free_quota(request: Request):
    """平台免费模型配额窗口与倒计时（供前端展示）。"""
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    return {"data": _free_quota_list(data), "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())}


@app.post("/api/platform/account-model-freezes/unfreeze")
@app.post("/v1/api/platform/account-model-freezes/unfreeze")
async def api_account_model_unfreeze(request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    account_id = str(body.get("accountId") or "")
    model_id = str(body.get("modelId") or "")
    data = get_platform()
    fm = _freeze_map(data)
    removed = 0
    for k in list(fm.keys()):
        rec = fm[k]
        if isinstance(rec, dict) and str(rec.get("accountId")) == account_id and str(rec.get("modelId")) == model_id:
            del fm[k]; removed += 1
    if removed:
        data["accountModelFreeze"] = fm
        save_platform(data)
    return {"ok": removed > 0, "removed": removed}


@app.post("/api/platform/account-model-freezes/unfreeze-account")
@app.post("/v1/api/platform/account-model-freezes/unfreeze-account")
async def api_account_model_unfreeze_account(request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    account_id = str(body.get("accountId") or "")
    data = get_platform()
    fm = _freeze_map(data)
    removed = 0
    for k in list(fm.keys()):
        if isinstance(fm[k], dict) and str(fm[k].get("accountId")) == account_id:
            del fm[k]; removed += 1
    if removed:
        data["accountModelFreeze"] = fm
        save_platform(data)
    return {"ok": True, "removed": removed}


@app.post("/api/platform/account-model-freezes/freeze")
@app.post("/v1/api/platform/account-model-freezes/freeze")
async def api_account_model_freeze(request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    account_id = str(body.get("accountId") or "")
    model_id = str(body.get("modelId") or "")
    if not account_id or not model_id:
        return _err("缺少 accountId 或 modelId", 400)
    data = get_platform()
    fm = _freeze_map(data)
    key = f"{account_id}\x00{model_id}"
    prev = fm.get(key) or {}
    now_ms = int(time.time() * 1000)
    until = int(body.get("frozenUntilMs") or 0) or (now_ms + 1800000)
    rec = {"accountId": account_id, "modelId": model_id, "reason": body.get("reason") or "manual",
           "error": str(body.get("error") or "手动冻结")[:300], "frozenAt": prev.get("frozenAt") or time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
           "frozenUntil": until, "consecutiveFreezes": int(prev.get("consecutiveFreezes") or 0) + 1}
    acc = _find_account(data, account_id)
    if acc:
        rec.update({"platform": acc.get("platform"), "account": acc.get("account"), "accountIdText": acc.get("accountId"), "modelKey": model_id.lower()})
    fm[key] = rec
    data["accountModelFreeze"] = fm
    save_platform(data)
    return rec


@app.post("/api/platform/account-model-freezes/test")
@app.post("/v1/api/platform/account-model-freezes/test")
async def api_account_model_freeze_test(request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    account_id = str(body.get("accountId") or "")
    model_id = str(body.get("modelId") or "")
    data = get_platform()
    fm = _freeze_map(data)
    for k in list(fm.keys()):
        rec = fm[k]
        if isinstance(rec, dict) and str(rec.get("accountId")) == account_id and str(rec.get("modelId")) == model_id:
            rec["frozenUntil"] = 0
            data["accountModelFreeze"] = fm
            save_platform(data)
            return {"ok": True, "recovered": True, "message": "已解除冻结"}
    return {"ok": False, "recovered": False, "message": "该账号-模型当前未处于冻结状态"}


@app.get("/api/platform/audit")
@app.get("/v1/api/platform/audit")
async def api_platform_audit(request: Request):
    _, err = _require_admin(request)
    if err: return err
    try:
        lines = open(os.path.join(settings.data_dir, "audit.log"), encoding="utf-8").read().splitlines()[-200:]
    except Exception:
        lines = []
    return {"lines": lines, "data": lines}


ROTATION_PRIORITY_FIELDS = [
    {"id": "packageExpiry", "label": "积分包最近到期时间", "hint": "剩余积分包中最早到期的先用（升序=越早到期越优先）"},
    {"id": "balance", "label": "剩余积分余额", "hint": "账号剩余积分（升序=少优先，降序=多优先）"},
    {"id": "priority", "label": "账号优先级数值", "hint": "账号编辑里的优先级，数值越小越优先"},
    {"id": "weight", "label": "账号权重", "hint": "账号编辑里的权重"},
    {"id": "lastUsedAt", "label": "最近使用时间", "hint": "最久未用的先上（同层内轮转）"},
    {"id": "tokenExpiry", "label": "凭据到期时间", "hint": "凭据到期早的先用，避免被迫续期"},
    {"id": "consecutiveFailures", "label": "连续失败次数", "hint": "连续失败少的优先"},
    {"id": "failureCount", "label": "累计失败次数", "hint": "累计失败少的优先"},
    {"id": "successCount", "label": "成功次数", "hint": "成功多的优先"},
    {"id": "createdAt", "label": "加入账号池时间", "hint": "先加入的优先"},
]


def _rotation_settings(data: dict) -> dict:
    """global 轮换设置（存于 settings.accountRotation*）→ 前端 rotSet 形状。"""
    st = data.get("settings") or {}
    return {
        "enabled": st.get("accountRotationEnabled", True) is not False,
        "strategy": st.get("accountRotationStrategy") or "priority",
        "priorityLevels": st.get("accountRotationPriorityLevels") or [{"field": "priority", "direction": "asc"}],
        "cooldownMs": st.get("accountRotationCooldownMs", 1800000),
        "failureThreshold": st.get("accountRotationFailureThreshold", 3),
    }


def _rotation_state(data: dict) -> list[dict]:
    """accountRotation 的 dict（key "platform:accountId"）→ [{key, ...state}]。"""
    out = []
    for key, rec in (data.get("accountRotation") or {}).items():
        if isinstance(rec, dict):
            row = dict(rec)
            row["key"] = key
            out.append(row)
    return out


@app.get("/api/platform/account-rotation")
@app.get("/v1/api/platform/account-rotation")
async def api_account_rotation(request: Request):
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    return {
        "settings": _rotation_settings(data),
        "state": _rotation_state(data),
        "profiles": data.get("rotationProfiles") or [],
        "customStrategies": data.get("customStrategies") or [],
        "priorityFields": ROTATION_PRIORITY_FIELDS,
    }


@app.patch("/api/platform/account-rotation")
@app.patch("/v1/api/platform/account-rotation")
async def api_account_rotation_patch(request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    data = get_platform()
    st = data.setdefault("settings", {})
    field_map = {
        "strategy": "accountRotationStrategy",
        "enabled": "accountRotationEnabled",
        "priorityLevels": "accountRotationPriorityLevels",
        "cooldownMs": "accountRotationCooldownMs",
        "failureThreshold": "accountRotationFailureThreshold",
    }
    for src, dst in field_map.items():
        if src in body:
            st[dst] = body[src]
    save_platform(data)
    return {"ok": True, "settings": _rotation_settings(data)}


@app.post("/api/platform/account-rotation/reset")
@app.post("/v1/api/platform/account-rotation/reset")
async def api_account_rotation_reset(request: Request):
    """重置全部账号冷却与失败计数（控制台「重置账号轮换」按钮）。"""
    _, err = _require_admin(request)
    if err: return err
    from . import gateway as _gateway
    cleared = _gateway.reset_cooldowns(None)
    data = get_platform()
    stat = data.get("accountRuntime") or data.get("accountRotationState")
    if isinstance(stat, dict) and stat:
        data["accountRuntime"] = {}
        data["accountRotationState"] = {}
        save_platform(data)
    return {"ok": True, "cleared": cleared}


@app.post("/api/platform/accounts/{account_id}/rotation/reset")
@app.post("/v1/api/platform/accounts/{account_id}/rotation/reset")
async def api_account_rotation_reset_one(account_id: str, request: Request):
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    from . import gateway as _gateway
    cleared = _gateway.reset_cooldowns(str(acc.get("id") or account_id))
    return {"ok": True, "cleared": cleared, "account": acc.get("id")}


@app.post("/api/platform/models/runtime/reset")
@app.post("/v1/api/platform/models/runtime/reset")
async def api_models_runtime_reset(request: Request):
    """清除模型运行态冷却与计数：清空 accountModelFreeze 与模型条目 runtime。"""
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    n = len(data.get("accountModelFreeze") or {})
    data["accountModelFreeze"] = {}
    entries = (data.get("models") or {}).get("entries") if isinstance(data.get("models"), dict) else None
    for e in entries or []:
        if isinstance(e, dict) and e.get("runtime"):
            e["runtime"] = {}
    save_platform(data)
    return {"ok": True, "clearedFreezes": n}


@app.get("/api/platform/rotation-profiles")
@app.get("/v1/api/platform/rotation-profiles")
async def api_rotation_profiles(request: Request):
    _, err = _require_admin(request)
    if err: return err
    profiles = get_platform().get("rotationProfiles") or []
    return {"profiles": profiles, "data": profiles,
            "activeId": get_platform().get("activeRotationProfileId") or ""}


@app.get("/api/platform/rotation-strategies")
@app.get("/v1/api/platform/rotation-strategies")
async def api_rotation_strategies(request: Request):
    _, err = _require_admin(request)
    if err: return err
    strategies = get_platform().get("customStrategies") or []
    return {"strategies": strategies, "data": strategies}


@app.get("/api/platform/web-search/status")
@app.get("/v1/api/platform/web-search/status")
async def api_web_search_status(request: Request):
    _, err = _require_admin(request)
    if err: return err
    st = get_platform().get("settings") or {}
    accounts = ready = 0
    for hook in provider_hub.all().values():
        fn = hook.get("search_status")
        if callable(fn):
            try:
                r = fn() or {}
            except Exception:
                continue
            accounts += int(r.get("accounts") or 0)
            ready += int(r.get("ready") or 0)
    return {"enabled": st.get("webSearchEnabled", True), "defaultLimit": st.get("webSearchDefaultLimit", 10),
            "defaultAgentic": st.get("webSearchDefaultAgentic") is True, "workbuddyAccounts": accounts, "workbuddyReady": ready,
            "searchAccounts": accounts, "searchReady": ready}


def _local_gateway_config() -> dict:
    """DSH 聚合网关配置：地址来自 DSH_MODEL_GATEWAY_URL，密钥来自 DSH_MODEL_GATEWAY_KEY 或 _KEY_FILE。"""
    url = str(os.getenv("DSH_MODEL_GATEWAY_URL") or "").strip().rstrip("/")
    key = str(os.getenv("DSH_MODEL_GATEWAY_KEY") or "").strip()
    key_file = str(os.getenv("DSH_MODEL_GATEWAY_KEY_FILE") or "").strip()
    if not key and key_file:
        try:
            with open(key_file, encoding="utf-8") as fh:
                key = fh.read().strip()
        except Exception:
            pass
    return {"url": url, "key": key, "configured": bool(url and key)}


def _public_upstream_item(u: dict) -> dict:
    return {k: v for k, v in u.items() if k not in ("apiKeyEncrypted", "apiKey")} | {
        "hasApiKey": bool(u.get("apiKeyEncrypted") or u.get("apiKey"))}


async def _discover_local_gateway_models(timeout: float = 15.0) -> dict:
    cfg = _local_gateway_config()
    if not cfg["configured"]:
        return {"ok": False, "configured": False, "error": "未配置 DSH_MODEL_GATEWAY_URL / DSH_MODEL_GATEWAY_KEY",
                "models": [], "url": cfg["url"]}
    try:
        import httpx
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
            r = await client.get(cfg["url"] + "/v1/models",
                                 headers={"authorization": "Bearer " + cfg["key"], "accept": "application/json"})
            if r.status_code >= 400:
                return {"ok": False, "configured": True, "error": f"HTTP {r.status_code}", "models": [], "url": cfg["url"]}
            j = r.json()
        items = [m for m in (j.get("data") if isinstance(j, dict) else []) or []
                 if isinstance(m, dict) and isinstance(m.get("id"), str) and m.get("id")]
        models = []
        for m in items:
            if m["id"] not in models:
                models.append(m["id"])
        return {"ok": True, "configured": True, "error": "", "models": models, "items": items, "url": cfg["url"]}
    except Exception as exc:
        return {"ok": False, "configured": True, "error": str(exc)[:160], "models": [], "url": cfg["url"]}


@app.get("/api/platform/model-gateway/local")
@app.get("/v1/api/platform/model-gateway/local")
async def api_model_gateway_local(request: Request):
    _, err = _require_admin(request)
    if err: return err
    cfg = _local_gateway_config()
    discovered = await _discover_local_gateway_models()
    data = get_platform()
    upstream = next((u for u in (data.get("upstreams") or [])
                     if u.get("type") == "local-dsh" or (cfg["url"] and u.get("baseUrl") == cfg["url"] + "/v1")), None)
    return {"ok": True, "configured": cfg["configured"], "url": cfg["url"],
            "discoverOk": bool(discovered.get("ok")), "error": discovered.get("error") or "",
            "models": discovered.get("models") or [], "upstream": _public_upstream_item(upstream) if upstream else None}


@app.post("/api/platform/model-gateway/local")
@app.post("/v1/api/platform/model-gateway/local")
async def api_model_gateway_local_sync(request: Request):
    _, err = _require_admin(request)
    if err: return err
    cfg = _local_gateway_config()
    if not cfg["configured"]:
        return _err("未配置 DSH_MODEL_GATEWAY_URL / DSH_MODEL_GATEWAY_KEY", 400)
    discovered = await _discover_local_gateway_models()
    if not discovered.get("ok"):
        return _err(str(discovered.get("error") or "外部网关模型发现失败")[:200], 400)
    models = discovered.get("models") or []
    data = get_platform()
    ups = data.setdefault("upstreams", [])
    import uuid
    at = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
    upstream = next((u for u in ups if u.get("type") == "local-dsh" or u.get("baseUrl") == cfg["url"] + "/v1"), None)
    if upstream is None:
        upstream = {"id": "up_" + uuid.uuid4().hex[:24], "name": "DSH 模型聚合网关", "type": "local-dsh",
                    "provider": "local-dsh", "baseUrl": cfg["url"] + "/v1", "apiKey": cfg["key"],
                    "enabled": True, "priority": 50, "weight": 1, "models": models, "status": "healthy",
                    "lastCheckedAt": at, "latencyMs": None, "lastError": "", "createdAt": at, "updatedAt": at}
        ups.append(upstream)
    else:
        upstream.update({"name": upstream.get("name") or "DSH 模型聚合网关", "type": "local-dsh",
                         "baseUrl": cfg["url"] + "/v1", "apiKey": cfg["key"], "models": models,
                         "enabled": True, "status": "healthy", "lastCheckedAt": at, "lastError": "", "updatedAt": at})
    save_platform(data)
    return {"ok": True, "upstream": _public_upstream_item(upstream), "models": models}


@app.get("/api/poll/history")
@app.get("/v1/api/poll/history")
async def api_poll_history(request: Request):
    _, err = _require_admin(request)
    if err: return err
    try: rows = db.query("SELECT * FROM poll_log ORDER BY id DESC LIMIT 50")
    except Exception: rows = []
    return {"data": rows}


async def _poll_interval_loop():
    """后台定时间隔采集（POLL_MS，默认 10 分钟）：首次延迟 30 秒，避免与启动争抢资源。"""
    try:
        await asyncio.sleep(30)
    except asyncio.CancelledError:
        return
    while True:
        try:
            from . import collectors as _collectors
            r = await _collectors.run_poll_once()
            HOT_RELOAD_STATE["lastPoll"] = r.get("at")
        except Exception:
            pass
        try:
            await asyncio.sleep(max(60000, int(settings.poll_ms or 600000)) / 1000.0)
        except asyncio.CancelledError:
            return


@app.post("/api/poll/now")
@app.post("/v1/api/poll/now")
async def api_poll_now(request: Request):
    _, err = _require_admin(request)
    if err: return err
    from . import collectors as _collectors
    try:
        r = await _collectors.run_poll_once()
    except Exception as exc:
        return {"ok": False, "error": f"采集失败：{str(exc)[:200]}", "rows": 0, "elapsed": 0}
    HOT_RELOAD_STATE["lastPoll"] = r.get("at")
    return r


@app.get("/api/security/status")
@app.get("/v1/api/security/status")
async def api_security_status(request: Request):
    _, err = _require_admin(request)
    if err: return err
    return {"ok": True, "jwt": "HS256", "rbac": "enabled", "db": "mysql", "version": "2.0-py"}


@app.get("/api/security/i18n")
@app.get("/v1/api/security/i18n")
async def api_security_i18n(request: Request):
    lang = request.query_params.get("lang") or "zh"
    return {"lang": lang, "dict": {}}


@app.get("/api/usage/apiconnections")
@app.get("/v1/api/usage/apiconnections")
async def api_usage_apiconnections(request: Request):
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    decorated = _decorate_accounts(data.get("accounts") or [])
    return {"accounts": decorated, "keys": [_public_key(k) for k in (data.get("virtualKeys") or [])],
            "onlineAccountCount": sum(1 for a in decorated if a.get("healthy")),
            "totalAccountCount": len(data.get("accounts") or []),
            "totalKeyCount": len(data.get("virtualKeys") or []),
            "activeKeyCount": sum(1 for k in data.get("virtualKeys") or [] if k.get("enabled") and not k.get("revokedAt"))}


# ---------- 自动续期（核心调度：按账号到期时间 + 提前量调用插件 refresh 钩子） ----------
def _refresh_window_ms(expires_at_ms: int, obtained_at_ms: int) -> int:
    """按用户口径计算续期窗口：总有效期 >12h 则到期前 12h 续；<=12h 则到期前 1h 续。"""
    lifetime = int(expires_at_ms or 0) - int(obtained_at_ms or 0)
    return 12 * 3600 * 1000 if lifetime > 12 * 3600 * 1000 else 1 * 3600 * 1000


def _refresh_settings() -> dict:
    st = get_platform().get("settings") or {}
    try:
        ahead = int(st.get("refreshAheadMs") or 12 * 3600 * 1000)
    except Exception:
        ahead = 12 * 3600 * 1000
    try:
        interval = int(st.get("refreshIntervalMs") or 60000)
    except Exception:
        interval = 60000
    return {"enabled": st.get("refreshEnabled") is not False,
            "aheadMs": max(60000, min(ahead, 365 * 86400000)),
            "intervalMs": max(1000, interval),
            "ack": st.get("refreshOwnerAcknowledged") is not False}


_REFRESH_DUE_LOCK: asyncio.Lock | None = None


async def refresh_due_accounts(force: bool = False, ahead_ms: int | None = None) -> dict:
    """对所有可续期账号调用插件 refresh 钩子（同一个平台一次调用，由插件按自身到期时间筛选）。

    - force=False：只刷新已进入「到期前 aheadMs」窗口的账号
    - force=True：无论是否临期都刷新（手动「立即续期」用）
    返回各平台结果汇总，写回 refreshState 供控制台展示。
    """
    global _REFRESH_DUE_LOCK
    if _REFRESH_DUE_LOCK is None:
        _REFRESH_DUE_LOCK = asyncio.Lock()
    if _REFRESH_DUE_LOCK.locked():
        return {"ok": True, "skipped": True, "reason": "已有续期轮次在运行，跳过并发刷新"}
    async with _REFRESH_DUE_LOCK:
        return await _refresh_due_accounts_impl(force=force, ahead_ms=ahead_ms)


def _due_account_ids(data: dict, force: bool) -> dict[str, set[str]]:
    """核心统一裁定「哪些账号该续期」，返回 {platform_key: {account_id/account_name}}。

    规则：
    - 总有效期 > 12h：到期前 12h 才续
    - 总有效期 <= 12h：到期前 1h 才续
    - force=True：忽略窗口，全部可续账号都刷新
    - 缺到期时间但有 refreshable=True：不主动刷（避免无依据的高频刷新）
    """
    now_ms = int(time.time() * 1000)
    due: dict[str, set[str]] = {}
    for acc in data.get("accounts") or []:
        if not isinstance(acc, dict) or acc.get("enabled") is False or acc.get("present") is False:
            continue
        if acc.get("refreshable") is False or acc.get("refreshRevoked") is True:
            continue
        plat = str(acc.get("platform") or "").strip().lower()
        ids = due.setdefault(plat, set())
        keys = {str(acc.get("accountId") or ""), str(acc.get("id") or ""), str(acc.get("account") or "")}
        keys.discard("")
        if force:
            ids.update(keys)
            continue
        exp = int(acc.get("expiresAtMs") or 0)
        if exp <= 0:
            continue
        # 凭据总有效期：优先取显式 obtainedAtMs；否则按缓存的 lifetimeMs 或 vault 的 refreshedAtMs 推断。
        obtained = int(acc.get("obtainedAtMs") or 0)
        if not obtained and acc.get("refreshedAtMs"):
            try:
                from datetime import datetime as _dt
                obtained = int(_dt.fromisoformat(str(acc["refreshedAtMs"]).replace("Z", "+00:00")).timestamp() * 1000)
            except Exception:
                obtained = 0
        if obtained > 0 and exp > obtained:
            window = _refresh_window_ms(exp, obtained)
        elif int(acc.get("lifetimeMs") or 0) > 0:
            window = _refresh_window_ms(exp, exp - int(acc["lifetimeMs"]))
        else:
            window = 12 * 3600 * 1000
        if exp - now_ms <= window:
            ids.update(keys)
    return due


async def _refresh_due_accounts_impl(force: bool = False, ahead_ms: int | None = None) -> dict:
    """核心裁定到期窗口 → 把待续账号白名单交给插件做协议级令牌交换。"""
    data = get_platform()
    due = _due_account_ids(data, force=force)
    outcomes: dict[str, dict] = {}
    for pid, hook in provider_hub.all().items():
        fn = hook.get("refresh")
        if not callable(fn):
            continue
        plat_label = str(hook.get("platform") or pid)
        # 兼容 hook 注册键与账号 platform 显示名不同
        keys = set(due.get(pid, set()))
        for k, v in due.items():
            if str(hook.get("platform") or "").lower() == k.lower() or str(hook.get("tag") or "").lower() == k.lower():
                keys.update(v)
        if not keys and not force:
            continue
        try:
            try:
                res = fn(force=force, ahead_ms=ahead_ms, account_ids=keys if not force else None)
            except TypeError:
                res = fn(force=force, ahead_ms=ahead_ms) if ahead_ms is not None else fn()
            if hasattr(res, "__await__"):
                res = await res
        except Exception as exc:
            res = {"ok": False, "error": str(exc)[:200]}
        rows = res if isinstance(res, list) else ((res or {}).get("results") if isinstance(res, dict) else [])
        rows = rows if isinstance(rows, list) else []
        outcomes[str(pid)] = {"ok": any(bool(r.get("ok")) for r in rows) if rows else False,
                             "total": len(rows),
                             "refreshed": sum(1 for r in rows if r.get("ok")),
                             "failed": sum(1 for r in rows if not r.get("ok")),
                             "due": sorted(keys),
                             "results": rows}
    at = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
    summary = {"lastRunAt": at, "force": bool(force), "aheadMs": ahead_ms,
               "platforms": {k: {kk: vv for kk, vv in v.items() if kk != "results"} for k, v in outcomes.items()}}
    try:
        data = get_platform()
        data["refreshState"] = {**summary, "details": outcomes}
        save_platform(data)
    except Exception:
        pass
    return {"ok": any(v.get("ok") for v in outcomes.values()), **summary, "details": outcomes}


async def _refresh_scheduler_loop():
    """后台自动续期：按 refreshIntervalMs 检查，进入到期前 refreshAheadMs 窗口即续期。"""
    try:
        await asyncio.sleep(10)
    except asyncio.CancelledError:
        return
    while True:
        try:
            conf = _refresh_settings()
            if conf["enabled"] and conf["ack"]:
                await refresh_due_accounts(force=False, ahead_ms=conf["aheadMs"])
        except Exception as exc:
            try:
                from . import error_log as _el
                _el.error("refresh_scheduler_tick_failed", exc, component="refresh", origin="core")
            except Exception:
                pass
        try:
            await asyncio.sleep(max(1.0, _refresh_settings()["intervalMs"] / 1000.0))
        except asyncio.CancelledError:
            return


def _rate_refresh_settings() -> tuple[bool, int]:
    st = get_platform().get("settings") or {}
    enabled = st.get("rateRefreshEnabled") is not False
    try:
        interval = int(st.get("rateRefreshIntervalMs") or 6 * 3600 * 1000)
    except Exception:
        interval = 6 * 3600 * 1000
    return enabled, max(60000, interval)


async def _rate_refresh_scheduler_loop():
    """后台自动刷新实时倍率：启动后 5 秒先刷一次，之后按 rateRefreshIntervalMs（默认 6 小时）。"""
    try:
        await asyncio.sleep(5)
    except asyncio.CancelledError:
        return
    while True:
        try:
            enabled, _interval = _rate_refresh_settings()
            if enabled:
                await _rate_refresh.refresh_platform_rates()
        except Exception as exc:
            try:
                from . import error_log as _el
                _el.error("rate_refresh_scheduler_tick_failed", exc, component="rate_refresh", origin="core")
            except Exception:
                pass
        try:
            _, interval = _rate_refresh_settings()
            await asyncio.sleep(max(1.0, interval / 1000.0))
        except asyncio.CancelledError:
            return


def _model_probe_settings() -> tuple[bool, int]:
    st = get_platform().get("settings") or {}
    enabled = st.get("modelProbeEnabled") is not False
    try:
        interval = int(st.get("modelProbeIntervalMs") or 10 * 60 * 1000)
    except Exception:
        interval = 10 * 60 * 1000
    return enabled, max(60000, interval)


async def _model_probe_scheduler_loop():
    """后台账号-模型巡检（只读探测 + 到期冻结恢复）：启动后 8 秒先跑一次，之后按 modelProbeIntervalMs。"""
    try:
        await asyncio.sleep(8)
    except asyncio.CancelledError:
        return
    while True:
        try:
            enabled, _interval = _model_probe_settings()
            if enabled:
                await _run_model_probe_once()
        except Exception as exc:
            try:
                from . import error_log as _el
                _el.error("model_probe_scheduler_tick_failed", exc, component="model_probe", origin="core")
            except Exception:
                pass
        try:
            _, interval = _model_probe_settings()
            await asyncio.sleep(max(1.0, interval / 1000.0))
        except asyncio.CancelledError:
            return


@app.post("/api/platform/accounts/refresh")
@app.post("/v1/api/platform/accounts/refresh")
async def api_platform_accounts_refresh_all(request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    return await refresh_due_accounts(force=bool(body.get("force", True)))


@app.post("/api/platform/accounts/{account_id}/refresh")
@app.post("/v1/api/platform/accounts/{account_id}/refresh")
async def api_platform_account_refresh(account_id: str, request: Request):
    """立即续期该账号凭据（手动入口）；无 refreshToken 时返回 409 与明确原因。"""
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    if acc.get("refreshRevoked") is True:
        return _err("refresh token 已被平台吊销，请点「重新授权」重新登录", 409)
    if acc.get("refreshable") is False:
        return _err("该账号没有 refreshToken（无法自动续期）；请重新导入带 refreshToken 的凭据或重新登录该平台", 409)
    hook = provider_hub.get(str(acc.get("platform") or ""))
    if not hook or not callable(hook.get("refresh")):
        return _err(f"{acc.get('platform') or ''} 暂不支持续期（插件未提供 refresh 钩子）", 400)
    result = await refresh_due_accounts(force=True)
    rows = []
    for pid, detail in (result.get("details") or {}).items():
        rows.extend(detail.get("results") or [])
    label = str(acc.get("account") or "")
    plat = str(acc.get("platform") or "").lower()
    same_plat = [r for r in rows if str(r.get("platform") or "").lower() == plat]
    hit = next((r for r in same_plat if str(r.get("account") or "") == label), None) if label else None
    if hit is None and len(same_plat) == 1:
        hit = same_plat[0]
    if hit is None:
        return _err("续期结果中未找到该账号；该凭据可能不支持续期，请重新导入凭据", 400)
    hit = dict(hit)
    if hit.get("ok") is not True and not hit.get("error"):
        hit["error"] = "刷新失败"
    hit["accountState"] = next((a for a in (get_platform().get("accounts") or []) if str(a.get("id")) == str(acc.get("id"))), None)
    return hit


@app.get("/api/platform/accounts/keepalive")
@app.get("/v1/api/platform/accounts/keepalive")
async def api_accounts_keepalive_status(request: Request):
    """查询反代平台账号的保活状态（上次保活时间/结果/是否长期未用）。"""
    _, err = _require_admin(request)
    if err: return err
    from . import keepalive as _ka
    data = get_platform()
    plat_set = _ka.keepalive_platforms()
    rows = []
    for a in data.get("accounts") or []:
        if str(a.get("platform") or "").lower() in plat_set:
            rows.append({"id": a.get("id"), "platform": a.get("platform"), "account": a.get("account"),
                         "keepalive": a.get("keepalive") or {}, "lastUsedAt": a.get("lastUsedAt"),
                         "idleMs": _ka.account_idle_ms(a)})
    return {"ok": True, "platforms": sorted(plat_set), "settings": _ka._enabled_settings(), "rows": rows}


@app.post("/api/platform/accounts/keepalive/run")
@app.post("/v1/api/platform/accounts/keepalive/run")
async def api_accounts_keepalive_run(request: Request):
    """立即执行一轮保活（`force` 忽略「长期未用」判断，对所有反代平台账号跑一次）。"""
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    from . import keepalive as _ka
    return await _ka.run_keepalive(force=bool(body.get("force", False)))


@app.get("/api/platform/accounts/duplicates")
@app.get("/v1/api/platform/accounts/duplicates")
async def api_accounts_duplicates(request: Request):
    """检测同平台重复账号（只读），返回重复组明细。"""
    _, err = _require_admin(request)
    if err: return err
    groups = find_duplicate_accounts()
    return {"ok": True, "count": len(groups), "groups": groups}


@app.post("/api/platform/accounts/duplicates/merge")
@app.post("/v1/api/platform/accounts/duplicates/merge")
async def api_accounts_duplicates_merge(request: Request):
    """合并同平台重复账号：保留最健康/最早的一条，其余移除并合并配置。"""
    _, err = _require_admin(request)
    if err: return err
    return deduplicate_accounts()


@app.get("/api/logs/errors")
@app.get("/v1/api/logs/errors")
async def api_logs_errors(request: Request):
    """读取统一错误日志 DATA_DIR/logs/core/errors.log 或 logs/plugins/<id>/errors.log。"""
    _, err = _require_admin(request)
    if err: return err
    from . import error_log as _el
    q = request.query_params
    scope = str(q.get("scope") or "core").strip().lower()
    pid = str(q.get("plugin_id") or "").strip()
    kind = str(q.get("kind") or "errors").strip()
    try:
        limit = max(1, min(2000, int(q.get("limit") or 100)))
    except Exception:
        limit = 100
    if scope == "plugin" or pid:
        if not pid:
            root = _el.logs_dir() / "plugins"
            items = []
            if root.is_dir():
                for d in sorted(root.iterdir()):
                    if d.is_dir():
                        items.extend(_el.read_recent(d.name, limit=limit, kind=kind))
            rows = sorted(items, key=lambda r: str(r.get("at") or ""), reverse=True)[:limit]
        else:
            rows = _el.read_recent(pid, limit=limit, kind=kind)
    else:
        rows = _el.read_recent(None, limit=limit, kind=kind)
    return {"ok": True, "dir": str(_el.logs_dir()), "scope": scope, "pluginId": pid, "rows": rows}


@app.get("/api/credentials")
@app.get("/v1/api/credentials")
async def api_credentials(request: Request):
    _, err = _require_admin(request)
    if err: return err
    return {"data": _decorate_accounts(get_platform().get("accounts") or [])}


# ---------- 剩余控制台接口（授权/费率/安全/密钥） ----------
@app.get("/api/keys")
@app.get("/v1/api/keys")
async def api_keys_list(request: Request):
    _, err = _require_admin(request)
    if err: return err
    return {"data": get_platform().get("apiKeys") or []}


def _persist_login_account(platform: str, acc: dict) -> dict:
    """把授权得到的账号写入供应商插件凭据池与 platform.json（由插件 persist_account 钩子实现）。"""
    hook = provider_hub.get(platform)
    if hook and callable(hook.get("persist_account")):
        return hook["persist_account"](acc)
    return acc


def _grant_account_keys(acc: dict, platform: str = "") -> list[str]:
    """授权返回体 → 命中 platform.json 的账号行 id 列表。

    插件返回的 account 可能只带 uid / nickname（WorkBuddy）、userId / accountName（Trae）、
    或 accountId（MiniMax），不能只按 id/accountId 找，否则自动签到静默跳过。
    """
    src = acc if isinstance(acc, dict) else {}
    candidates = [str(src.get(k) or "") for k in
                  ("id", "accountId", "uid", "userId", "account", "nickname", "accountName")]
    candidates = [c for c in candidates if c]
    data = get_platform()
    hits = []
    for a in data.get("accounts") or []:
        if not isinstance(a, dict):
            continue
        if platform and str(a.get("platform") or "").strip().lower() != str(platform).strip().lower():
            continue
        own = [str(a.get(k) or "") for k in ("id", "accountId", "account", "accountIdText")]
        if any(c in own for c in candidates):
            hits.append(str(a.get("id") or ""))
    return [h for h in hits if h]


async def _probe_saved_account(platform: str, acc: dict) -> dict:
    """登录/导入写入账号后立即做一次只读探测，把真实 healthy/status 写回账号记录。

    旧 Node 版 importAccount 后也会 probeOne；不做这一步的话，新账号会被默认
    healthy=True 一直显示「健康」，直到下一次手动「全部检测」才暴露真实状态。
    """
    data = get_platform()
    target = None
    aid = str(acc.get("id") or "")
    if aid:
        target = _find_account(data, aid)
    if target is None:
        for hit_id in _grant_account_keys(acc, platform):
            target = _find_account(data, hit_id)
            if target is not None:
                break
    if target is None:
        return {}
    try:
        res = await _account_probe.probe_account(target)
        _account_probe.apply_probe(target, res)
        save_platform(data)
    except Exception:
        return {}
    return {"healthy": target.get("healthy"), "status": target.get("status"),
            "lastProbeAt": target.get("lastProbeAt"), "lastProbeError": target.get("lastProbeError")}


async def _plugin_login_poll(login_id: str) -> dict | None:
    """插件自持授权会话的轮询（设备码等，核心不存会话状态）。

    约定：插件钩子 ``login_poll(login_id)`` 返回
    ``{"state": "pending"|"done"|"error", ...}``；
    会话不属于该插件时返回「不存在」类错误，核心据此继续试下一个插件。
    """
    for _plat, hook in provider_hub.all().items():
        fn = hook.get("login_poll")
        if not callable(fn):
            continue
        try:
            result = await fn(login_id)
        except Exception:
            continue
        if not isinstance(result, dict):
            continue
        err = str(result.get("error") or "")
        if result.get("state") == "error" and "不存在" in err:
            continue
        return result
    return None


@app.post("/api/platform/account-login/start")
@app.post("/v1/api/platform/account-login/start")
async def api_account_login_start(request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    platform = str(body.get("platform") or "").strip()
    hook = provider_hub.get(platform)
    if hook and callable(hook.get("login_start")):
        return await hook["login_start"](str(body.get("region") or "cn"))
    return {"ok": False, "error": f"平台 {platform or '(空)'} 暂不支持授权登录", "platform": platform}


@app.get("/api/platform/account-login/{login_id}")
@app.get("/v1/api/platform/account-login/{login_id}")
async def api_account_login_get(login_id: str, request: Request):
    _, err = _require_admin(request)
    if err: return err
    info = _account_login.get_login(login_id)
    if not info:
        for _plat, hook in provider_hub.all().items():
            fn = hook.get("login_get")
            if not callable(fn):
                continue
            try:
                hit = fn(login_id)
            except Exception:
                continue
            if isinstance(hit, dict) and hit.get("loginId"):
                info = hit
                break
    if not info:
        return {"ok": False, "loginId": login_id, "error": "登录会话不存在或已过期"}
    return {"ok": True, **info}


@app.post("/api/platform/account-login/{login_id}/poll")
@app.post("/v1/api/platform/account-login/{login_id}/poll")
async def api_account_login_poll(login_id: str, request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    if body.get("code"):
        sub = _account_login.submit_login_code(login_id, str(body.get("code")))
        if not sub.get("ok"):
            return {"state": "error", "error": sub.get("error") or "授权码提交失败"}
    result = await _account_login.poll_login(login_id)
    from_plugin = False
    if result.get("state") == "error" and "不存在" in str(result.get("error") or ""):
        plugin_result = await _plugin_login_poll(login_id)
        if plugin_result is not None:
            result = plugin_result
            from_plugin = True
    if result.get("state") == "done" and result.get("account") and not from_plugin:
        acc = result["account"]
        info = _account_login.get_login(login_id) or {}
        platform = str(info.get("platform") or "")
        try:
            saved = _persist_login_account(platform, acc)
            result["account"] = {**acc, **saved}
        except Exception as exc:
            return {"state": "error", "error": f"授权成功但保存账号失败：{str(exc)[:120]}"}
    if result.get("state") == "done" and result.get("account"):
        acct = result["account"]
        platform = str(acct.get("platform") or "")
        if not platform:
            info = _account_login.get_login(login_id) or {}
            platform = str(info.get("platform") or "")
        try:
            probed = await _probe_saved_account(platform, acct)
        except Exception:
            probed = {}
        if probed:
            result["account"] = {**acct, **probed}
        # 授权（新增或重新授权）成功后立即签到一次。
        # 插件返回体可能只有 uid/nickname（WorkBuddy）或 userId/accountName（Trae）：
        # 先按这些字段定位刚落库的账号行，再执行签到，否则会静默跳过。
        try:
            hits = _grant_account_keys(acct, platform)
            ck = await _checkins.checkin_after_grant(hits[0] if hits else "", platform)
            if ck:
                result["checkin"] = {"ok": bool(ck.get("ok")), "results": ck.get("results") or []}
        except Exception:
            pass
    return result


@app.post("/api/platform/account-login/{login_id}/cancel")
@app.post("/v1/api/platform/account-login/{login_id}/cancel")
async def api_account_login_cancel(login_id: str, request: Request):
    _, err = _require_admin(request)
    if err: return err
    return _account_login.cancel_login(login_id)


@app.post("/api/platform/account-login/{login_id}/code")
@app.post("/v1/api/platform/account-login/{login_id}/code")
async def api_account_login_code(login_id: str, request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    return _account_login.submit_login_code(login_id, str(body.get("code") or ""))


@app.post("/api/platform/rates/refresh")
@app.post("/v1/api/platform/rates/refresh")
async def api_rates_refresh(request: Request):
    _, err = _require_admin(request)
    if err: return err
    try:
        return await _rate_refresh.refresh_platform_rates()
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:200]}


@app.post("/api/platform/web-search/test")
@app.post("/v1/api/platform/web-search/test")
async def api_web_search_test(request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    query = str(body.get("query") or "").strip()
    if not query:
        return _err("搜索词 query 不能为空", 400)
    last = "没有可用的搜索账号"
    for _hook in provider_hub.all().values():
        fn = _hook.get("search")
        if callable(fn):
            try:
                r = await fn(query, int(body.get("maxResults") or body.get("limit") or 10), bool(body.get("agentic")))
            except Exception as exc:
                last = str(exc)[:160]
                continue
            if isinstance(r, dict) and r.get("ok"):
                return r
            last = (r or {}).get("error") or last
    return {"ok": False, "error": last}


# ---------- 用户 CRUD（补齐 PATCH/DELETE） ----------
@app.post("/api/users/{name}/credits")
async def _unused_users_credits():
    return _err("not used", 404)


@app.patch("/api/users/{name}")
@app.patch("/v1/api/users/{name}")
async def api_users_patch(name: str, request: Request):
    ident, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    users = get_users()
    if name not in users:
        return _err("用户不存在", 404)
    actor = _role_of(ident)
    target_role = str(users[name].get("role") or "user")
    if target_role == "superadmin" and actor != "superadmin":
        return _err("只有超级管理员可以修改超级管理员", 403)
    if "pass" in body and body.get("pass"):
        pw = str(body["pass"])
        if len(pw) < 8: return _err("密码长度需为 8-128 位", 400)
        salt = __import__("secrets").token_hex(16)
        users[name]["salt"] = salt
        users[name]["hash"] = _hash_pw(pw, salt)
        users[name]["pbkdf2Iterations"] = 600000
    if "role" in body and body.get("role"):
        new_role = str(body["role"])
        if new_role not in ("superadmin", "admin", "user"): return _err("角色非法", 400)
        if new_role == "superadmin" and actor != "superadmin": return _err("只有超级管理员可以授予超级管理员", 403)
        users[name]["role"] = new_role
    if "allowWebLogin" in body: users[name]["allowWebLogin"] = bool(body["allowWebLogin"])
    if "disabled" in body: users[name]["disabled"] = bool(body["disabled"])
    if body.get("addCredits") not in (None, ""):
        try: delta = float(body["addCredits"])
        except Exception: return _err("积分必须是数字", 400)
        users[name]["credits"] = float(users[name].get("credits") or 0) + delta
        if delta > 0: users[name]["totalCredits"] = float(users[name].get("totalCredits") or 0) + delta
    save_users(users)
    return {"ok": True, "user": users_public_name(name)}


@app.delete("/api/users/{name}")
@app.delete("/v1/api/users/{name}")
async def api_users_delete(name: str, request: Request):
    ident, err = _require_admin(request)
    if err: return err
    users = get_users()
    if name not in users: return _err("用户不存在", 404)
    actor_name = str(ident.get("username") or "")
    if name == actor_name: return _err("不能删除当前登录账号", 400)
    if str(users[name].get("role")) == "superadmin" and _role_of(ident) != "superadmin":
        return _err("只有超级管理员可以删除超级管理员", 403)
    remaining_admins = [k for k, v in users.items() if k != name and str(v.get("role")) == "superadmin"]
    if str(users[name].get("role")) == "superadmin" and not remaining_admins:
        return _err("至少保留一个超级管理员", 400)
    users.pop(name, None)
    save_users(users)
    return {"ok": True, "deleted": name}


def _hash_pw(pw: str, salt: str) -> str:
    import hashlib
    return hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"), salt.encode("utf-8"), 600000, dklen=32).hex()


def users_public_name(name: str) -> dict:
    u = get_users().get(name) or {}
    role = u.get("role", "user")
    return {"user": name, "name": name, "role": role, "disabled": bool(u.get("disabled")),
            "allowWebLogin": u.get("allowWebLogin", role != "superadmin"),
            "credits": float(u.get("credits") or 0), "totalCredits": float(u.get("totalCredits") or 0),
            "usedCredits": float(u.get("usedCredits") or 0), "createdAt": u.get("createdAt"),
            "lastLoginAt": u.get("lastLoginAt")}


# ---------- TOTP 双因素认证 ----------
_TOTP_PENDING: dict[str, str] = {}


@app.post("/api/security/totp/setup")
@app.post("/v1/api/security/totp/setup")
async def api_security_totp_setup(request: Request):
    ident, err = _require_admin(request)
    if err: return err
    user = str(ident.get("username") or "")
    secret = _security.generate_totp_secret()
    _TOTP_PENDING[user] = secret
    return {"ok": True, "secret": secret, "uri": _security.totp_uri(user, secret),
            "code": _security.totp_generate(secret)}


@app.post("/api/security/totp/enable")
@app.post("/v1/api/security/totp/enable")
async def api_security_totp_enable(request: Request):
    ident, err = _require_admin(request)
    if err: return err
    user = str(ident.get("username") or "")
    body = await _body(request)
    code = str(body.get("code") or "").strip()
    secret = _TOTP_PENDING.get(user) or (_security.AuthService().get_mfa(user) or {}).get("totp_secret")
    if not secret: return _err("请先生成 TOTP 密钥", 400)
    if not _security.totp_verify(secret, code): return _err("验证码不正确", 400)
    try:
        db.execute("INSERT INTO auth_mfa (username, totp_secret, totp_enabled) VALUES (%s, %s, 1) "
                   "ON DUPLICATE KEY UPDATE totp_secret=VALUES(totp_secret), totp_enabled=1", (user, secret))
    except Exception as exc:
        return _err(f"保存 TOTP 失败：{str(exc)[:100]}", 500)
    _TOTP_PENDING.pop(user, None)
    return {"ok": True, "totpEnabled": True}


@app.post("/api/security/totp/disable")
async def api_security_totp_disable(request: Request):
    ident, err = _require_admin(request)
    if err: return err
    user = str(ident.get("username") or "")
    try:
        db.execute("UPDATE auth_mfa SET totp_enabled=0 WHERE username=%s", (user,))
    except Exception:
        pass
    return {"ok": True, "totpEnabled": False}


# ---------- OAuth PKCE 辅助 / Passkey 挑战 ----------
_OAUTH_STATES: dict[str, dict] = {}
_PASSKEY_CHALLENGES: dict[str, str] = {}


@app.post("/api/security/oauth/start")
@app.post("/v1/api/security/oauth/start")
async def api_security_oauth_start(request: Request):
    ident, err = _require_admin(request)
    if err: return err
    import base64, hashlib, secrets as _secrets
    state = _secrets.token_urlsafe(24)
    verifier = _secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    _OAUTH_STATES[state] = {"codeVerifier": verifier, "at": int(time.time())}
    body = await _body(request)
    provider = str(body.get("provider") or "credit-atlas")
    return {"ok": True, "state": state, "codeVerifier": verifier, "codeChallenge": challenge,
            "codeChallengeMethod": "S256", "provider": provider,
            "authorizeUrl": f"{settings.public_base_url}/api/auth/oauth/callback?state={state}"}


@app.post("/api/security/passkey/challenge")
@app.post("/v1/api/security/passkey/challenge")
async def api_security_passkey_challenge(request: Request):
    ident, err = _require_admin(request)
    if err: return err
    import secrets as _secrets, base64
    user = str(ident.get("username") or "")
    challenge = base64.urlsafe_b64encode(_secrets.token_bytes(32)).decode().rstrip("=")
    _PASSKEY_CHALLENGES[user] = challenge
    return {"ok": True, "challenge": challenge, "rp": {"name": "Credit Atlas"},
            "user": {"id": user, "name": user}, "timeout": 60000}
