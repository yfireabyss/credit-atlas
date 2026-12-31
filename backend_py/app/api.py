"""Credit Atlas Python 后端装配入口：FastAPI 应用、中间件、lifespan 与路由 include。

- 业务路由按域放在 backend_py/app/routers/*.py（APIRouter 分域，见 docs/ARCHITECTURE.md）；
- 内部辅助在 api_deps.py；领域服务在 accounts/device/gateway/refresh_scheduler/... 等模块；
- 本文件只保留：应用实例、中间件、lifespan、route include、旧函数名重导出（测试兼容）。
"""
from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response

from .config import settings
from .db import db
from .gateway import RelayError
from .api_deps import _json, _set_cors
from . import plugin_runtime
from . import provider_hub
from . import checkins as _checkins
from . import collectors as _collectors
from . import refresh_scheduler as _refresh_scheduler
from . import rate_refresh as _rate_refresh
from . import account_probe as _account_probe
from . import keepalive as _keepalive
from . import version as _version

try:
    from .plugin_manager import PluginManager, PluginConfigStore
except ImportError:  # pragma: no cover
    PluginManager = None
    PluginConfigStore = None

CHECKIN_TASK: asyncio.Task | None = None
PROVIDER_TASK: asyncio.Task | None = None
POLL_TASK: asyncio.Task | None = None
REFRESH_TASK: asyncio.Task | None = None
FREE_QUOTA_TASK: asyncio.Task | None = None
RATE_REFRESH_TASK: asyncio.Task | None = None
MODEL_PROBE_TASK: asyncio.Task | None = None
KEEPALIVE_TASK: asyncio.Task | None = None
HOT_RELOAD_TASK: asyncio.Task | None = None

# 兼容旧引用：api.PLUGIN_RESULT 与 plugin_runtime.PLUGIN_RESULT 是同一个 dict 对象
PLUGIN_MANAGER = None
PLUGIN_RESULT = plugin_runtime.PLUGIN_RESULT
HOT_RELOAD_STATE = plugin_runtime.HOT_RELOAD_STATE


_SCHED_LOCK_FD = None


def _acquire_scheduler_lock() -> bool:
    """多 worker 下只让一个进程跑后台调度（签到/采集/刷新/探测），避免重复执行。"""
    global _SCHED_LOCK_FD
    try:
        import fcntl
        path = os.path.join(settings.data_dir, ".scheduler.lock")
        os.makedirs(settings.data_dir, exist_ok=True)
        fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o644)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        _SCHED_LOCK_FD = fd
        return True
    except Exception:
        return False


def _release_scheduler_lock() -> None:
    global _SCHED_LOCK_FD
    if _SCHED_LOCK_FD is not None:
        try:
            import fcntl
            fcntl.flock(_SCHED_LOCK_FD, fcntl.LOCK_UN)
            os.close(_SCHED_LOCK_FD)
        except Exception:
            pass
        _SCHED_LOCK_FD = None


async def _hot_reload_loop(application: FastAPI) -> None:
    """每个 worker 各自监看 plugins 目录；文件变化自动 reload，不需要重启容器。"""
    try:
        await asyncio.sleep(2)
    except asyncio.CancelledError:
        return
    while True:
        try:
            pm = plugin_runtime.PLUGIN_MANAGER
            if pm is not None and callable(getattr(pm, "needs_reload", None)) and pm.needs_reload():
                plugin_runtime.reload_plugins(force=False, app=application)
                plugin_runtime.HOT_RELOAD_STATE["lastReloadAt"] = __import__("time").strftime(
                    "%Y-%m-%dT%H:%M:%S.000Z", __import__("time").gmtime())
        except asyncio.CancelledError:
            return
        except Exception:
            pass
        try:
            interval = float(settings.hot_reload_interval_ms or 60000) / 1000.0
            await asyncio.sleep(max(2.0, min(interval, 10.0)))
        except asyncio.CancelledError:
            return


def _install_file_logging() -> None:
    """把后端访问/应用日志持久化到 DATA_DIR/logs/service.log（容器重建后不丢）。"""
    try:
        import logging
        from logging.handlers import RotatingFileHandler
        log_dir = os.path.join(settings.data_dir, "logs")
        os.makedirs(log_dir, exist_ok=True)
        path = os.path.join(log_dir, "service.log")
        for lg in (logging.getLogger(), logging.getLogger("uvicorn"),
                   logging.getLogger("uvicorn.access"), logging.getLogger("uvicorn.error")):
            if any(getattr(h, "_credit_atlas_file", False) for h in lg.handlers):
                continue
            handler = RotatingFileHandler(path, maxBytes=10 * 1024 * 1024, backupCount=5, encoding="utf-8")
            handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s",
                                                   "%Y-%m-%d %H:%M:%S"))
            handler._credit_atlas_file = True
            lg.addHandler(handler)
    except Exception:
        pass


@asynccontextmanager
async def lifespan(application: FastAPI):
    global PLUGIN_MANAGER, CHECKIN_TASK, PROVIDER_TASK, POLL_TASK, REFRESH_TASK, RATE_REFRESH_TASK, MODEL_PROBE_TASK, KEEPALIVE_TASK, HOT_RELOAD_TASK
    _install_file_logging()
    if PluginManager is not None:
        try:
            PLUGIN_MANAGER = PluginManager(
                builtin_dir=settings.plugin_dir,
                user_dir=settings.user_plugin_dir,
                state_file=os.path.join(settings.data_dir, "plugin-manager.json"),
                config_store=PluginConfigStore() if PluginConfigStore else None,
            )
            plugin_runtime.PLUGIN_MANAGER = PLUGIN_MANAGER
            plugin_runtime.reload_plugins(force=True, app=application)
            plugin_runtime.register_plugin_routes(application)
        except Exception as exc:
            plugin_runtime.PLUGIN_RESULT.setdefault("errors", {})["plugin_manager"] = str(exc)
            try:
                from . import error_log as _el
                _el.error("plugin_manager_init_failed", exc, component="api", origin="plugin_load")
            except Exception:
                pass
    _sched_owner = _acquire_scheduler_lock()
    try:
        CHECKIN_TASK = asyncio.create_task(_checkins.checkin_scheduler_loop()) if _sched_owner else None
    except Exception:
        CHECKIN_TASK = None
    try:
        PROVIDER_TASK = asyncio.create_task(provider_hub.tick_loop()) if _sched_owner else None
    except Exception:
        PROVIDER_TASK = None
    try:
        POLL_TASK = asyncio.create_task(_collectors._poll_interval_loop()) if int(settings.poll_ms or 0) > 0 else None if _sched_owner else None
    except Exception:
        POLL_TASK = None
    try:
        REFRESH_TASK = asyncio.create_task(_refresh_scheduler._refresh_scheduler_loop()) if _sched_owner else None
    except Exception:
        REFRESH_TASK = None
    try:
        RATE_REFRESH_TASK = asyncio.create_task(_rate_refresh._rate_refresh_scheduler_loop()) if _sched_owner else None
    except Exception:
        RATE_REFRESH_TASK = None
    try:
        MODEL_PROBE_TASK = asyncio.create_task(_account_probe._model_probe_scheduler_loop()) if _sched_owner else None
    except Exception:
        MODEL_PROBE_TASK = None
    try:
        KEEPALIVE_TASK = asyncio.create_task(_keepalive.keepalive_scheduler_loop()) if _sched_owner else None
    except Exception:
        KEEPALIVE_TASK = None
    try:
        HOT_RELOAD_TASK = asyncio.create_task(_hot_reload_loop(application))
    except Exception:
        HOT_RELOAD_TASK = None
    yield
    for _task in (CHECKIN_TASK, PROVIDER_TASK, POLL_TASK, REFRESH_TASK, RATE_REFRESH_TASK, MODEL_PROBE_TASK, KEEPALIVE_TASK, HOT_RELOAD_TASK):
        if _task is not None:
            _task.cancel()
            try:
                await _task
            except asyncio.CancelledError:
                pass
            except Exception:
                pass
    _release_scheduler_lock()
    try:
        db.close()
    except Exception:
        pass


app = FastAPI(title="Credit Atlas API", version=_version.version(), docs_url=None, redoc_url=None, lifespan=lifespan)
plugin_runtime.APP = app

# ---------- 路由模块（APIRouter 分域） ----------
from .routers import health as _r_health  # noqa: E402
from .routers import auth as _r_auth  # noqa: E402
from .routers import users as _r_users  # noqa: E402
from .routers import monitoring as _r_monitoring  # noqa: E402
from .routers import plugins as _r_plugins  # noqa: E402
from .routers import providers as _r_providers  # noqa: E402
from .routers import platform_settings as _r_platform_settings  # noqa: E402
from .routers import accounts as _r_accounts  # noqa: E402
from .routers import account_login as _r_account_login  # noqa: E402
from .routers import gateway as _r_gateway  # noqa: E402
from .routers import virtual_keys as _r_virtual_keys  # noqa: E402
from .routers import rotation as _r_rotation  # noqa: E402
from .routers import upstreams as _r_upstreams  # noqa: E402
from .routers import console as _r_console  # noqa: E402
from .routers import security_extra as _r_security_extra  # noqa: E402
from .routers import token_store as _r_token_store  # noqa: E402
from .routers import system as _r_system  # noqa: E402
from .routers import dsh_compat as _r_dsh_compat  # noqa: E402
from .routers import dsh_plugins as _r_dsh_plugins  # noqa: E402
from .routers import frontend as _r_frontend  # noqa: E402
from .routers import dsh_compat_routes as _r_dsh_compat_routes  # noqa: E402

# ⚠️ health.router 里有 /v1/{rest:path} 通配别名，必须最后挂载，否则会抢走 /v1/models、
# /v1/chat/completions 等具体网关路由（先匹配者胜）。
for _mod in (_r_auth, _r_users, _r_monitoring, _r_plugins, _r_providers,
             _r_platform_settings, _r_accounts, _r_account_login, _r_gateway,
             _r_virtual_keys, _r_rotation, _r_upstreams, _r_console, _r_security_extra, _r_token_store,
             _r_system, _r_dsh_compat, _r_dsh_plugins, _r_dsh_compat_routes, _r_frontend, _r_health):
    app.include_router(_mod.router)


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


# ---------- 旧函数名重导出（测试与兼容；新代码请从 routers/ 或领域模块导入） ----------
from .routers.auth import (  # noqa: E402
    api_login, api_auth_refresh, api_auth_logout, api_auth_settings_get, api_auth_settings_patch, api_me,
)
from .routers.monitoring import (  # noqa: E402
    api_dashboard, api_query, api_balances, api_credits_detail, api_expiring, api_monitor_stream,
)
from .routers.security_extra import (  # noqa: E402
    api_security_totp_setup, api_security_totp_enable, api_security_totp_disable,
    api_security_oauth_start, api_security_passkey_challenge,
)
from .routers.accounts import (  # noqa: E402
    api_platform_account_device, api_platform_account_device_rotate, api_logs_errors,
)
from .accounts import (  # noqa: E402
    find_duplicate_accounts, deduplicate_accounts, grant_account_keys as _grant_account_keys,
)
from .model_catalog import _model_item  # noqa: E402
from .provider_state import _provider_list  # noqa: E402
from .local_gateway import _local_gateway_config, _discover_local_gateway_models  # noqa: E402
from .refresh_scheduler import (  # noqa: E402
    _refresh_window_ms, _refresh_settings, refresh_due_accounts, _due_account_ids, _REFRESH_DUE_LOCK,
)
