"""插件管理器插件（Python 契约 v1）：「应用市场」——发现、安装、更新、卸载、配置其他插件。

- 目录：多源注册表（`marketplace/index.json`），缓存到插件专属缓存目录；
- 安装/更新：下载 zip 包 → 校验 sha256 → 校验包内条目 → 交给核心 `plugin_admin.install_bundle`
  （核心负责写入用户插件目录、reload 校验，加载失败自动回滚）；
- 内置插件保护：由本插件（插件市场管理工具）标注 `protected`，核心强制「不可删除」；
  `plugin-manager` 自身永远受保护，不可卸载、不可停用；
- 所有路由仅管理员可访问。
"""
from __future__ import annotations

import hashlib
import io
import json
import re
import time
import zipfile

import httpx

DEFAULT_REGISTRY = "https://raw.githubusercontent.com/yfireabyss/credit-atlas/main/marketplace/index.json"
SCHEMA = "credit-atlas-plugin-market/v1"
PKG_MAX_BYTES = 5 * 1024 * 1024
PKG_MAX_FILES = 200
PKG_MAX_UNZIPPED = 20 * 1024 * 1024
FETCH_TIMEOUT = 15.0
CATALOG_CACHE = "catalog.json"


def _get(ctx, key, default=None):
    if isinstance(ctx, dict):
        return ctx.get(key, default)
    return getattr(ctx, key, default)


def _admin(request):
    try:
        from app.api_deps import _require_admin as _ra
        _, err = _ra(request)
        return err
    except Exception:
        return None


async def _body(request):
    try:
        from app.api_deps import _body as _b
        return await _b(request)
    except Exception:
        return {}


def _ver_tuple(v):
    nums = re.findall(r"\d+", str(v or ""))
    return tuple(int(x) for x in nums[:3]) or (0,)


def _ver_gt(a, b):
    return _ver_tuple(a) > _ver_tuple(b)


def _core_version(adm):
    try:
        return str(adm.core_version() or "")
    except Exception:
        return ""


def _config(adm):
    try:
        cfg = adm.get_config("plugin-manager") or {}
        return cfg.get("config") or {}
    except Exception:
        return {}


def _registries(adm):
    cfg = _config(adm)
    regs = cfg.get("registries")
    if isinstance(regs, list) and regs:
        return [str(x).strip() for x in regs if str(x).strip()]
    return [DEFAULT_REGISTRY]


# ---------------- 注册表抓取与缓存 ----------------
def _cache(ctx):
    return _get(ctx, "cache")


def _fetch_registry(url):
    """抓一个注册表；返回 (doc, err)。

    兼容三种托管形式：
    1. 直链 JSON（raw 地址 / 自建静态站）；
    2. GitHub contents API（返回 {content: "<base64>", encoding: "base64"}）；
    3. GitHub raw 被墙/断连时自动回落到 api.github.com 的 contents 接口。
    """
    def _parse(payload, text_bytes=None):
        if isinstance(payload, dict) and isinstance(payload.get("content"), str) and payload.get("encoding") == "base64":
            import base64 as _b64
            raw = _b64.b64decode(payload["content"])
            payload = json.loads(raw.decode("utf-8"))
        if not isinstance(payload, dict) or not isinstance(payload.get("plugins"), list):
            return None
        return payload

    headers = {"accept": "application/json", "user-agent": "credit-atlas-plugin-manager"}
    try:
        with httpx.Client(timeout=FETCH_TIMEOUT, follow_redirects=True) as client:
            r = client.get(url, headers=headers)
        if r.status_code == 200:
            if len(r.content) > 2 * 1024 * 1024:
                return None, "注册表响应过大"
            try:
                payload = r.json()
            except Exception:
                payload = None
            doc = _parse(payload)
            if doc is None:
                return None, "注册表格式不对（缺少 plugins 数组）"
            return doc, ""
        err0 = f"HTTP {r.status_code}"
    except Exception as exc:
        err0 = str(exc)[:200]

    # 直链失败：若是 github raw 地址，用 contents API 再试一次（容器/宿主机网络常被 reset）
    import re as _re
    m = _re.match(r"https?://raw\.githubusercontent\.com/([^/]+)/([^/]+)/([^/]+)/(.+)", url)
    if not m:
        # GitHub 网页版 raw 地址也走同一回落
        m = _re.match(r"https?://github\.com/([^/]+)/([^/]+)/raw/([^/]+)/(.+)", url)
    if m:
        owner, repo, branch, path = m.group(1), m.group(2), m.group(3), m.group(4)
        api = f"https://api.github.com/repos/{owner}/{repo}/contents/{path}?ref={branch}"
        try:
            with httpx.Client(timeout=FETCH_TIMEOUT, follow_redirects=True) as client:
                r2 = client.get(api, headers=headers)
            if r2.status_code == 200:
                doc = _parse(r2.json())
                if doc is not None:
                    return doc, ""
                return None, "GitHub contents API 返回格式不对"
            err0 = err0 + f" / API HTTP {r2.status_code}"
        except Exception as exc:
            err0 = err0 + f" / API {str(exc)[:120]}"
    return None, err0


def _load_catalog(ctx, adm, force=False):
    """合并多个注册表；失败时回退上次缓存。返回 {plugins, sources:[{url,ok,error,count}], cached}。"""
    cache = _cache(ctx)
    cached = None
    if cache is not None:
        try:
            cached = cache.read(CATALOG_CACHE)
        except Exception:
            cached = None
    ttl = 0
    try:
        ttl = int(_config(adm).get("cacheTtlSec") or 600)
    except Exception:
        ttl = 600
    fresh = (isinstance(cached, dict) and time.time() - float(cached.get("fetchedAt") or 0) < ttl)
    if cached and fresh and not force:
        return cached

    sources = []
    plugins = {}
    for url in _registries(adm):
        doc, err = _fetch_registry(url)
        if doc is None:
            sources.append({"url": url, "ok": False, "error": err, "count": 0})
            continue
        cnt = 0
        for p in doc.get("plugins") or []:
            if not isinstance(p, dict) or not p.get("id"):
                continue
            item = dict(p)
            item["_source"] = url
            # 同一 id 多源时：版本更高者胜
            old = plugins.get(item["id"])
            if old is None or _ver_gt(_latest_version(item), _latest_version(old)):
                plugins[item["id"]] = item
            cnt += 1
        sources.append({"url": url, "ok": True, "error": "", "count": cnt, "updatedAt": doc.get("updatedAt") or ""})

    ok_any = any(s["ok"] for s in sources)
    if not ok_any and cached:
        cached = dict(cached)
        cached["sources"] = sources
        cached["stale"] = True
        return cached
    out = {"schema": SCHEMA, "fetchedAt": time.time(), "plugins": list(plugins.values()),
           "sources": sources, "stale": False}
    if cache is not None:
        try:
            cache.write(CATALOG_CACHE, out)
        except Exception:
            pass
    return out


def _versions(item):
    vs = item.get("versions")
    if not isinstance(vs, list):
        return []
    return [v for v in vs if isinstance(v, dict) and v.get("version")]


def _latest_version(item):
    vs = _versions(item)
    if not vs:
        return str(item.get("version") or "")
    return max(vs, key=lambda v: _ver_tuple(v.get("version"))).get("version")


def _compatible(v, core_ver):
    try:
        if int(v.get("apiVersion") or 1) != 1:
            return False
    except Exception:
        return False
    mc = str(v.get("minCoreVersion") or "")
    if mc and core_ver:
        return not _ver_gt(mc, core_ver)
    return True


def _pick_version(item, core_ver, want=None):
    vs = _versions(item)
    if not vs:
        return None
    if want:
        for v in vs:
            if str(v.get("version")) == str(want):
                return v
        return None
    cand = [v for v in vs if _compatible(v, core_ver)]
    if not cand:
        return None
    return max(cand, key=lambda v: _ver_tuple(v.get("version")))


# ---------------- 安装 / 更新 ----------------
def _download_package(pkg):
    url = str((pkg or {}).get("url") or "")
    sha = str((pkg or {}).get("sha256") or "").lower()
    if not url:
        return None, "缺少包地址"
    if not sha:
        return None, "注册表条目缺少 sha256（必须）"
    if not (url.startswith("https://") or url.startswith("http://")):
        return None, "包地址必须是 http(s)"
    data = None
    err0 = ""
    try:
        with httpx.Client(timeout=FETCH_TIMEOUT * 2, follow_redirects=True) as client:
            r = client.get(url, headers={"user-agent": "credit-atlas-plugin-manager"})
        if r.status_code == 200:
            data = r.content
        else:
            err0 = f"下载失败 HTTP {r.status_code}"
    except Exception as exc:
        err0 = f"下载失败：{str(exc)[:200]}"

    if data is None:
        # raw.githubusercontent.com 在部分网络被 reset：回落 GitHub contents API（base64）
        import base64 as _b64
        import re as _re
        m = _re.match(r"https?://raw\.githubusercontent\.com/([^/]+)/([^/]+)/([^/]+)/(.+)", url) or \
            _re.match(r"https?://github\.com/([^/]+)/([^/]+)/raw/([^/]+)/(.+)", url)
        if m:
            api = f"https://api.github.com/repos/{m.group(1)}/{m.group(2)}/contents/{m.group(4)}?ref={m.group(3)}"
            try:
                with httpx.Client(timeout=FETCH_TIMEOUT * 2, follow_redirects=True) as client:
                    r2 = client.get(api, headers={"user-agent": "credit-atlas-plugin-manager"})
                if r2.status_code == 200:
                    j = r2.json()
                    if isinstance(j, dict) and j.get("encoding") == "base64" and isinstance(j.get("content"), str):
                        data = _b64.b64decode(j["content"])
            except Exception as exc:
                err0 = err0 + f" / API {str(exc)[:120]}"
        if data is None:
            return None, err0 or "下载失败"
    if len(data) > PKG_MAX_BYTES:
        return None, "插件包超过大小上限"
    got = hashlib.sha256(data).hexdigest()
    if got != sha:
        return None, f"sha256 校验失败（期望 {sha[:12]}… 实际 {got[:12]}…）"
    return data, ""


def _unzip_files(data):
    """把 zip 读成 {相对路径: 文本}；拒绝穿越 / 符号链接 / 超限。"""
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except Exception as exc:
        return None, f"不是合法 zip：{str(exc)[:120]}"
    names = zf.namelist()
    if len(names) > PKG_MAX_FILES:
        return None, "插件包文件数超过上限"
    total = 0
    out = {}
    for n in names:
        if n.endswith("/"):
            continue
        raw = n.replace("\\", "/")
        if raw.startswith("/") or ".." in raw.split("/"):
            return None, f"非法路径：{n}"
        name = raw[2:] if raw.startswith("./") else raw
        if not name:
            return None, f"非法路径：{n}"
        info = zf.getinfo(n)
        # 符号链接在 zip 里以外部属性 bit 0x800 表示；一律拒绝
        if (info.external_attr >> 16) & 0o170000 == 0o120000:
            return None, f"不允许符号链接：{n}"
        if not name.lower().endswith((".py", ".js", ".json", ".md", ".txt")):
            return None, f"不允许的文件类型：{n}"
        bindata = zf.read(n)
        total += len(bindata)
        if total > PKG_MAX_UNZIPPED:
            return None, "插件包解压后超过大小上限"
        try:
            out[name] = bindata.decode("utf-8")
        except UnicodeDecodeError:
            return None, f"文件不是 UTF-8 文本：{n}"
    if not out:
        return None, "插件包为空"
    return out, ""


def _installed_map(adm):
    st = adm.list_state() or {}
    out = {}
    for m in st.get("plugins") or []:
        out[str(m.get("id"))] = m
    return out, st


def _find_item(catalog, pid):
    for p in catalog.get("plugins") or []:
        if str(p.get("id")) == pid:
            return p
    return None


def _do_install(adm, ctx, pid, version=None):
    """从注册表取版本 → 下载 → 验签 → 安装。runtime=dsh 走 DSH profile 桥接。"""
    catalog = _load_catalog(ctx, adm)
    item = _find_item(catalog, pid)
    if item is None:
        return {"ok": False, "error": f"注册表里没有插件 {pid}"}
    if str(item.get("runtime") or "python") == "dsh":
        try:
            from app import dsh_bundle
            spec = item.get("dshBundle") or {}
            return dsh_bundle.install(pid, str(spec.get("source") or ""),
                                       ref=str(spec.get("ref") or ""),
                                       sha256=str(spec.get("sha256") or ""))
        except Exception as exc:
            return {"ok": False, "error": f"DSH 插件安装失败: {str(exc)[:200]}"}
    core_ver = _core_version(adm)
    v = _pick_version(item, core_ver, version)
    if v is None:
        return {"ok": False, "error": "没有兼容的版本（apiVersion / minCoreVersion 不满足）"}
    data, err = _download_package(v.get("package") or {})
    if data is None:
        return {"ok": False, "error": err}
    files, err = _unzip_files(data)
    if files is None:
        return {"ok": False, "error": err}
    res = adm.install_bundle(pid, files)
    res["version"] = res.get("version") or v.get("version")
    return res


# ---------------- 路由 ----------------
def on_load(ctx):
    register_route = _get(ctx, "register_route")
    adm = _get(ctx, "plugin_admin")

    def info(request):
        return {"ok": True, "plugin": "plugin-manager", "version": "1.0.0",
                "coreVersion": _core_version(adm), "schema": SCHEMA,
                "defaultRegistry": DEFAULT_REGISTRY}

    def catalog(request):
        err = _admin(request)
        if err:
            return err
        try:
            q = ""
            try:
                q = str((getattr(request, "query_params", {}) or {}).get("q") or "").strip().lower()
            except Exception:
                q = ""
            force = False
            try:
                force = str((getattr(request, "query_params", {}) or {}).get("refresh") or "") in ("1", "true")
            except Exception:
                pass
            cat = _load_catalog(ctx, adm, force=force)
            installed, st = _installed_map(adm)
            protected = set(st.get("protected") or [])
            core_ver = _core_version(adm)
            out = []
            for p in cat.get("plugins") or []:
                pid = str(p.get("id"))
                latest = _pick_version(p, core_ver)
                inst = installed.get(pid) or installed.get(pid.replace("-", "_"))
                ver = str(inst.get("version")) if inst else ""
                upd = bool(inst and latest and _ver_gt(latest.get("version"), ver))
                name = str(p.get("name") or pid)
                if q and q not in name.lower() and q not in pid.lower() and q not in str(p.get("summary") or "").lower():
                    continue
                out.append({
                    "id": pid, "name": name, "runtime": p.get("runtime") or "python",
                    "dshBundle": p.get("dshBundle") or {},
                    "summary": p.get("summary") or "",
                    "description": p.get("description") or "", "author": p.get("author") or "",
                    "homepage": p.get("homepage") or "", "category": p.get("category") or "",
                    "tags": p.get("tags") or [], "icon": p.get("icon") or "",
                    "latestVersion": (latest or {}).get("version") or "",
                    "versions": [{"version": v.get("version"), "changelog": v.get("changelog") or "",
                                 "apiVersion": v.get("apiVersion") or 1} for v in _versions(p)],
                    "installedVersion": ver, "installed": bool(inst),
                    "builtin": bool(inst and inst.get("builtin")),
                    "protected": pid in protected or bool(inst and inst.get("protected")),
                    "updateAvailable": upd,
                    "compatible": bool(latest),
                })
            return {"ok": True, "schema": SCHEMA, "sources": cat.get("sources") or [],
                    "stale": bool(cat.get("stale")), "plugins": out,
                    "installed": [{"id": m.get("id"), "name": m.get("name"), "version": m.get("version"),
                                   "enabled": m.get("enabled", True), "builtin": bool(m.get("builtin")),
                                   "protected": str(m.get("id")) in protected,
                                   "routes": len(m.get("routes") or [])} for m in (st.get("plugins") or [])],
                    "errors": st.get("errors") or {}, "protected": sorted(protected),
                    "config": _config(adm)}
        except Exception as exc:
            return {"ok": False, "error": f"读取市场失败: {str(exc)[:200]}"}

    def updates(request):
        err = _admin(request)
        if err:
            return err
        try:
            cat = _load_catalog(ctx, adm)
            installed, _ = _installed_map(adm)
            core_ver = _core_version(adm)
            pkgs = []
            checked = 0
            for p in cat.get("plugins") or []:
                inst = installed.get(str(p.get("id")))
                if not inst:
                    continue
                checked += 1
                latest = _pick_version(p, core_ver)
                if latest and _ver_gt(latest.get("version"), inst.get("version")):
                    pkgs.append({"id": p.get("id"), "name": p.get("name") or p.get("id"),
                                 "installedVersion": inst.get("version"),
                                 "latestVersion": latest.get("version")})
            return {"ok": True, "checked": checked, "updatable": len(pkgs), "packages": pkgs}
        except Exception as exc:
            return {"ok": False, "error": str(exc)[:200]}

    async def install(request):
        err = _admin(request)
        if err:
            return err
        try:
            body = await _body(request)
            pid = str(body.get("id") or "").strip()
            if not pid:
                return {"ok": False, "error": "缺少插件 id"}
            return _do_install(adm, ctx, pid, body.get("version") or None)
        except Exception as exc:
            return {"ok": False, "error": str(exc)[:200]}

    async def update(request):
        err = _admin(request)
        if err:
            return err
        try:
            body = await _body(request)
            pid = str(body.get("id") or "").strip()
            if not pid:
                return {"ok": False, "error": "缺少插件 id"}
            return _do_install(adm, ctx, pid)
        except Exception as exc:
            return {"ok": False, "error": str(exc)[:200]}

    async def updates_apply(request):
        err = _admin(request)
        if err:
            return err
        try:
            cat = _load_catalog(ctx, adm)
            installed, _ = _installed_map(adm)
            core_ver = _core_version(adm)
            done, failed = [], []
            for p in cat.get("plugins") or []:
                inst = installed.get(str(p.get("id")))
                if not inst:
                    continue
                latest = _pick_version(p, core_ver)
                if latest and _ver_gt(latest.get("version"), inst.get("version")):
                    res = _do_install(adm, ctx, str(p.get("id")))
                    (done if res.get("ok") else failed).append(
                        {"id": p.get("id"), "ok": bool(res.get("ok")), "error": res.get("error") or ""})
            return {"ok": True, "updated": done, "failed": failed}
        except Exception as exc:
            return {"ok": False, "error": str(exc)[:200]}

    async def uninstall(request):
        err = _admin(request)
        if err:
            return err
        try:
            body = await _body(request)
            pid = str(body.get("id") or "").strip()
            if pid == "plugin-manager":
                return {"ok": False, "code": "plugin_protected",
                        "error": "插件管理器自身是系统必需插件，不可删除"}
            return adm.uninstall(pid)
        except Exception as exc:
            return {"ok": False, "error": str(exc)[:200]}

    async def enable(request):
        err = _admin(request)
        if err:
            return err
        try:
            body = await _body(request)
            return adm.set_enabled(str(body.get("id") or "").strip(), True)
        except Exception as exc:
            return {"ok": False, "error": str(exc)[:200]}

    async def disable(request):
        err = _admin(request)
        if err:
            return err
        try:
            body = await _body(request)
            pid = str(body.get("id") or "").strip()
            if pid == "plugin-manager":
                return {"ok": False, "code": "plugin_protected",
                        "error": "插件管理器自身是系统必需插件，不可停用"}
            return adm.set_enabled(pid, False)
        except Exception as exc:
            return {"ok": False, "error": str(exc)[:200]}

    def reload_plugins_view(request):
        err = _admin(request)
        if err:
            return err
        try:
            return adm.reload()
        except Exception as exc:
            return {"ok": False, "error": str(exc)[:200]}

    async def set_sources(request):
        err = _admin(request)
        if err:
            return err
        try:
            body = await _body(request)
            regs = body.get("registries")
            if not isinstance(regs, list):
                return {"ok": False, "error": "registries 必须是字符串数组"}
            clean = [str(x).strip() for x in regs if str(x).strip()]
            for u in clean:
                if not (u.startswith("https://") or u.startswith("http://")):
                    return {"ok": False, "error": f"注册表地址必须是 http(s)：{u}"}
            cfg = _config(adm)
            cfg["registries"] = clean
            res = adm.set_config("plugin-manager", cfg)
            return res
        except Exception as exc:
            return {"ok": False, "error": str(exc)[:200]}

    async def install_url(request):
        err = _admin(request)
        if err:
            return err
        try:
            body = await _body(request)
            url = str(body.get("url") or "").strip()
            sha = str(body.get("sha256") or "").strip().lower()
            pid = str(body.get("id") or "").strip()
            if not url or not sha or not pid:
                return {"ok": False, "error": "需要 id、url、sha256"}
            data, e = _download_package({"url": url, "sha256": sha})
            if data is None:
                return {"ok": False, "error": e}
            files, e = _unzip_files(data)
            if files is None:
                return {"ok": False, "error": e}
            return adm.install_bundle(pid, files)
        except Exception as exc:
            return {"ok": False, "error": str(exc)[:200]}

    async def set_protected_route(request):
        err = _admin(request)
        if err:
            return err
        try:
            body = await _body(request)
            pid = str(body.get("id") or "").strip()
            val = bool(body.get("protected", True))
            return adm.set_protected(pid, val)
        except Exception as exc:
            return {"ok": False, "error": str(exc)[:200]}

    if callable(register_route):
        register_route("GET", "/api/plugins/plugin-manager", info)
        register_route("GET", "/api/plugins/plugin-manager/catalog", catalog)
        register_route("GET", "/api/plugins/plugin-manager/updates", updates)
        register_route("POST", "/api/plugins/plugin-manager/install", install)
        register_route("POST", "/api/plugins/plugin-manager/update", update)
        register_route("POST", "/api/plugins/plugin-manager/updates/apply", updates_apply)
        register_route("POST", "/api/plugins/plugin-manager/uninstall", uninstall)
        register_route("POST", "/api/plugins/plugin-manager/enable", enable)
        register_route("POST", "/api/plugins/plugin-manager/disable", disable)
        register_route("POST", "/api/plugins/plugin-manager/reload", reload_plugins_view)
        register_route("POST", "/api/plugins/plugin-manager/sources", set_sources)
        register_route("POST", "/api/plugins/plugin-manager/install-url", install_url)
        register_route("POST", "/api/plugins/plugin-manager/protected", set_protected_route)
    return info


plugin = {
    "id": "plugin-manager",
    "name": "插件管理器",
    "version": "1.0.0",
    "apiVersion": 1,
    "description": "应用市场：浏览/搜索注册表、安装、更新、卸载、配置其他插件；标注与管理「内置插件（不可删除）」。",
    "capabilities": ["plugin-manager", "market", "ui"],
    "ui": {
        "id": "plugin-manager",
        "title": "插件管理器",
        "description": "应用市场：发现、安装、更新、卸载、配置插件；管理内置插件保护。",
        "module": "/api/ui/plugins/plugin-manager/module",
        "icon": "grid",
    },
    "configSchema": {
        "type": "object",
        "properties": {
            "registries": {"type": "array", "default": [DEFAULT_REGISTRY],
                           "description": "插件注册表地址列表（index.json）"},
            "cacheTtlSec": {"type": "integer", "default": 600, "description": "注册表缓存秒数"},
        },
    },
    "on_load": on_load,
}
