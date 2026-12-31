"""控制台杂项路由：轮询、安全状态、使用量、密钥、速率与联网搜索测试。"""
from __future__ import annotations

from fastapi import APIRouter, Request, Response
import time

from ..api_deps import _require_admin, _body, _err, _public_key
from ..platform_state import get_platform
from ..db import db
from .. import provider_hub
from .. import plugin_runtime
from .. import rate_refresh as _rate_refresh
from ..accounts import _decorate_accounts
from .. import version as _version

router = APIRouter()


@router.get("/api/keys")
@router.get("/v1/api/keys")
async def api_keys_list(request: Request):
    _, err = _require_admin(request)
    if err: return err
    return {"data": get_platform().get("apiKeys") or []}


@router.get("/api/poll/history")
@router.get("/v1/api/poll/history")
async def api_poll_history(request: Request):
    _, err = _require_admin(request)
    if err: return err
    try: rows = db.query("SELECT * FROM poll_log ORDER BY id DESC LIMIT 50")
    except Exception: rows = []
    return {"data": rows}


@router.post("/api/poll/now")
@router.post("/v1/api/poll/now")
async def api_poll_now(request: Request):
    _, err = _require_admin(request)
    if err: return err
    from .. import collectors as _collectors
    try:
        r = await _collectors.run_poll_once()
    except Exception as exc:
        return {"ok": False, "error": f"采集失败：{str(exc)[:200]}", "rows": 0, "elapsed": 0}
    plugin_runtime.HOT_RELOAD_STATE["lastPoll"] = r.get("at")
    return r


@router.get("/api/security/status")
@router.get("/v1/api/security/status")
async def api_security_status(request: Request):
    _, err = _require_admin(request)
    if err: return err
    return {"ok": True, "jwt": "HS256", "rbac": "enabled", "db": "mysql", "version": _version.version()}


@router.get("/api/security/i18n")
@router.get("/v1/api/security/i18n")
async def api_security_i18n(request: Request):
    lang = request.query_params.get("lang") or "zh"
    return {"lang": lang, "dict": {}}


@router.get("/api/usage/apiconnections")
@router.get("/v1/api/usage/apiconnections")
async def api_usage_apiconnections(request: Request):
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    decorated = _decorate_accounts(data.get("accounts") or [], data)
    return {"accounts": decorated, "keys": [_public_key(k) for k in (data.get("virtualKeys") or [])],
            "onlineAccountCount": sum(1 for a in decorated if a.get("usable")),
            "totalAccountCount": len(data.get("accounts") or []),
            "totalKeyCount": len(data.get("virtualKeys") or []),
            "activeKeyCount": sum(1 for k in data.get("virtualKeys") or [] if k.get("enabled") and not k.get("revokedAt"))}


@router.post("/api/platform/rates/refresh")
@router.post("/v1/api/platform/rates/refresh")
async def api_rates_refresh(request: Request):
    _, err = _require_admin(request)
    if err: return err
    try:
        return await _rate_refresh.refresh_platform_rates()
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:200]}


@router.post("/api/platform/web-search/test")
@router.post("/v1/api/platform/web-search/test")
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



# ---------- 统一缓存目录（DATA_DIR/cache/）管理接口 ----------
@router.get("/api/cache/status")
@router.get("/v1/api/cache/status")
async def api_cache_status(request: Request):
    """查看统一缓存目录：core/ 与 plugins/<id>/ 各自文件数与字节。"""
    _, err = _require_admin(request)
    if err: return err
    from .. import cache_store
    root = cache_store.cache_root()

    def _stat(p):
        try:
            files = [f for f in p.rglob("*") if f.is_file()]
            return {"dir": str(p), "files": len(files),
                    "bytes": sum(f.stat().st_size for f in files)}
        except Exception:
            return {"dir": str(p), "files": 0, "bytes": 0}

    plugins = []
    try:
        pdir = root / "plugins"
        if pdir.is_dir():
            plugins = [{"pluginId": d.name, **_stat(d)} for d in sorted(pdir.iterdir()) if d.is_dir()]
    except Exception:
        pass
    return {"ok": True, "root": str(root), "core": _stat(cache_store.core_cache_dir()), "plugins": plugins}


@router.post("/api/cache/clear")
@router.post("/v1/api/cache/clear")
async def api_cache_clear(request: Request):
    """清空统一缓存目录（管理员）。可传 {"pluginId": "..."} 只清某个插件。"""
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    from .. import cache_store
    pid = str(body.get("pluginId") or "").strip()
    if pid:
        import shutil
        shutil.rmtree(cache_store.plugin_cache_dir(pid), ignore_errors=True)
        return {"ok": True, "cleared": "plugin", "pluginId": pid}
    return {"ok": True, "cleared": "all", "files": cache_store.clear_all()}


# ---------- DATA_DIR/archive/ 归档区：状态与迁移 ----------
@router.get("/api/data/archive/status")
@router.get("/v1/api/data/archive/status")
async def api_data_archive_status(request: Request):
    """查看 DATA_DIR 根目录还有哪些散落文件未归档，及归档区现有文件。"""
    _, err = _require_admin(request)
    if err: return err
    from .. import data_paths
    root = data_paths.archive_dir()

    def _stat(d):
        try:
            files = [f for f in d.rglob("*") if f.is_file()]
            return {"dir": str(d), "files": len(files), "bytes": sum(f.stat().st_size for f in files)}
        except Exception:
            return {"dir": str(d), "files": 0, "bytes": 0}

    sections = {k: _stat(p) for k, p in (
        ("analysis", data_paths.analysis_dir()), ("hosts", data_paths.hosts_dir()),
        ("legacy", data_paths.legacy_dir()), ("reference", data_paths.reference_dir()))}
    return {"ok": True, "archive": str(root), "sections": sections,
            "leftover": data_paths.list_legacy_leftovers()}


@router.post("/api/data/archive/migrate")
@router.post("/v1/api/data/archive/migrate")
async def api_data_archive_migrate(request: Request):
    """把 DATA_DIR 根目录的旧文件搬进 archive/（幂等；已归档则不覆盖）。"""
    _, err = _require_admin(request)
    if err: return err
    from .. import data_paths
    return data_paths.migrate()
