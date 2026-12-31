"""DSH Host 路由兼容层：在容器内本地应答 WB/Trae 插件前端的 /plugins/<id>/* 请求。

让插件配置页 UI 认为自己在跟 DSH 服务对话；所有数据来自容器本地：
- 配置读写：cordis.patch.yml（复用 dsh_bundle）
- 账号/凭据：/host-dsh-vault/<region>/*.json（只读挂载）
- 转发能力：容器内 plugins/py/{workbuddy,trae}_impl 已注册的 provider 钩子
响应形状逐一对齐 DSH dsh-connect-workbuddy 5.40.3 的 handler。
"""
from __future__ import annotations

import json
import re
import time
from pathlib import Path
from typing import Any
import os

from fastapi import APIRouter, Request
from fastapi.responses import Response

from ..api_deps import _body, _err, _json, _require_admin
from .. import dsh_bundle as _db

router = APIRouter()

PLUGIN_PREFIX = re.compile(r"^/plugins/(dsh-connect-[a-z]+)/(.+)$")


def _vault_dir(region: str) -> Path:
    base = Path(os.environ.get("DSH_VAULT_DIR", "/host-dsh-vault")) / region
    return base if base.is_dir() else Path("/nonexistent")


def _vault_accounts(region: str) -> list[dict]:
    out = []
    d = _vault_dir(region)
    for f in sorted(d.glob("*.json")):
        if f.name.startswith("."):
            continue
        try:
            doc = json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            continue
        acc = doc.get("account") or {}
        if not isinstance(acc, dict) or not doc.get("accountId"):
            continue
        auth = doc.get("auth") or {}
        out.append({
            "id": doc.get("accountId") or f.stem,
            "file": f.name,
            "uid": acc.get("uid") or "",
            "nickname": acc.get("nickname") or acc.get("accountName") or "",
            "domain": auth.get("domain") or "",
            "refreshedAtMs": doc.get("refreshedAtMs") or 0,
            "expiresAt": auth.get("expiresAt") or 0,
        })
    return out


def _region_of(request: Request) -> str:
    r = (request.query_params.get("region") or "").strip().lower()
    return r if r in ("cn", "global") else "cn"


def _plugin_config(plugin_id: str) -> dict:
    try:
        d = _db.detail(plugin_id)
        return (d.get("patchRow") or {}).get("config") or {}
    except Exception:
        return {}


def _region_slot(cfg: dict, region: str) -> dict:
    r = (cfg.get("regions") or {}).get(region)
    return r if isinstance(r, dict) else {}


def _now_ms() -> int:
    return int(time.time() * 1000)


def _usage_doc(plugin_id: str, region: str) -> dict:
    """对齐 DSH workBuddyWebStatus() 的完整返回形状（卡片所有面板消费字段）。"""
    cfg = _plugin_config(plugin_id)
    slot = _region_slot(cfg, region)
    accounts = _vault_accounts(region)
    primary = accounts[0] if accounts else {}
    models = [{"id": m.get("id"), "name": m.get("name") or m.get("id"),
               "contextWindow": m.get("contextWindow"),
               "nativeContextWindow": m.get("contextWindow"),
               "maxTokens": m.get("maxTokens"),
               "creditMultiplier": m.get("creditMultiplier"),
               "supportsImages": m.get("supportsImages", False),
               "multimodal": m.get("multimodal", True),
               "reasoning": m.get("reasoning") or {},
               "promos": m.get("promos") or []}
              for m in _catalog_rows(plugin_id, region) if isinstance(m, dict) and m.get("id")]
    enabled_ids = slot.get("enabledModelIds") or [m["id"] for m in models]
    image_ids = slot.get("imageModelIds") or [m["id"] for m in models if m.get("supportsImages")]
    off_ids = slot.get("offModelIds") or []
    acct_rows = [{"id": a["id"], "accountName": a["nickname"] or a["id"][:8],
                  "domain": a["domain"], "source": "vault",
                  "tokenExpiresAtMs": a["expiresAt"], "selected": a["id"] == primary.get("id")}
                 for a in accounts]
    pool = {
        "enabled": False,
        "accounts": acct_rows,
        "currentAccountId": primary.get("id", ""),
        "orderAccountIds": [],
        "creditFloor": 0,
        "targetModelId": "",
        "checkedInToday": {},
        "claimable": {},
        "checkedIn": {},
        "exclusions": {},
        "probes": {},
        "credits": {},
        "otherAccounts": [],
        "rows": [],
    }
    base = {
        "status": "signed-in" if accounts else "signed-out",
        "turnCredits": {"total": 0, "turns": 0, "unknownTurns": 0, "last": 0},
        "contextBudgets": {},
        "defaultThinkingEfforts": {},
        "diagVolatile": {"regions": True, "accounts": True, "authFile": True},
        "accountId": primary.get("id", ""),
        "accountName": primary.get("nickname", ""),
        "domain": primary.get("domain", "www.codebuddy.cn" if region == "cn" else "www.workbuddy.ai"),
        "region": region,
        "source": "credit-atlas",
        "tokenExpiresAtMs": primary.get("expiresAt") or 0,
        "refreshExpiresAtMs": 0,
        "selectionExplicit": bool(slot.get("accounts", {}).get(region)) if isinstance(slot.get("accounts"), dict) else False,
        "enabled": slot.get("enabled", True),
        "showCreditsInMainUi": slot.get("showCreditsInMainUi", True),
        "showNewModelsInMainUi": slot.get("showNewModelsInMainUi", False),
        "creditPosition": slot.get("creditPosition", "composer"),
        "imageToolEnabled": slot.get("imageToolEnabled", True),
        "videoToolEnabled": slot.get("videoToolEnabled", False),
        "preferredVideoModels": slot.get("preferredVideoModels") or {},
        "preferredImageModel": slot.get("preferredImageModel") or "",
        "cliBridgeEnabled": bool((cfg.get("cliBridge") or {}).get("enabled", False)) if isinstance(cfg.get("cliBridge"), dict) else False,
        "cliBridgeModel": (cfg.get("cliBridge") or {}).get("model", "") if isinstance(cfg.get("cliBridge"), dict) else "",
        "cliBridgeEffort": (cfg.get("cliBridge") or {}).get("effort", "") if isinstance(cfg.get("cliBridge"), dict) else "",
        "cliBridgeRegionOrder": (cfg.get("cliBridge") or {}).get("regionOrder", ["cn", "global"]) if isinstance(cfg.get("cliBridge"), dict) else ["cn", "global"],
        "sidebarPanelEnabled": bool(cfg.get("sidebarPanel", False)),
        "webSearchEnabled": bool((cfg.get("webSearch") or {}).get("enabled", True)) if isinstance(cfg.get("webSearch"), dict) else True,
        "webSearchTakeover": "not-attempted",
        "pollIntervalMs": 300000,
        "dropForeignThinking": bool(cfg.get("dropForeignThinking", False)),
        "busyLevels": {},
        "accounts": acct_rows,
        "models": models,
        "enabledModelIds": enabled_ids,
        "imageModelIds": image_ids,
        "offModelIds": off_ids,
        "pool": pool,
        "multiplierSchedule": {"nextRefreshAtMs": 0, "paused": False, "failed": False},
        "credits": {"total": 0, "packages": [], "remain": 0, "nextRefreshAtMs": 0},
        "lastCheckin": {},
        "lastRefreshAtMs": 0,
        "newModelIds": [],
        "catalogDegraded": False,
    }
    return base


def _credits_doc(plugin_id: str, region: str) -> dict:
    accounts = _vault_accounts(region)
    slot = _region_slot(_plugin_config(plugin_id), region)
    selected = slot.get("accounts", {}).get(region) if isinstance(slot.get("accounts"), dict) else ""
    out = []
    for a in accounts:
        out.append({
            "id": a["id"],
            "accountName": a["nickname"] or a["id"][:8],
            "selected": a["id"] == selected,
            "credits": 0,
            "expiringSoon": 0,
            "nearestExpiryMs": 0,
            "nextRefreshAtMs": 0,
        })
    return {"accounts": out}


def _catalog_rows(plugin_id: str, region: str) -> list[dict]:
    slot = _region_slot(_plugin_config(plugin_id), region)
    rows = slot.get("lastCatalog")
    return rows if isinstance(rows, list) else []


async def _call_provider_hook(hook_name: str, *args, **kwargs):
    """调用容器内供应商插件注册的钩子（provider_hub）。"""
    from .. import provider_hub
    hub = provider_hub
    get = getattr(hub, "get", None)
    if not callable(get):
        return None
    hook = get("WorkBuddy") or get("workbuddy") or {}
    fn = hook.get(hook_name)
    if not callable(fn):
        return None
    r = fn(*args, **kwargs)
    if hasattr(r, "__await__"):
        r = await r
    return r


def _vault_dir_for(region: str) -> Path:
    return Path(os.environ.get("CRED_DIR", "/app/data/credentials")) / "workbuddy-vault" / region


def _vault_id_of(rec_auth_raw: dict) -> str:
    """DSH 同款 vault 文件名：sha256(workbuddy + (uin ?? uid ?? nickname))[:24]。"""
    import hashlib
    acct = rec_auth_raw.get("account") or {}
    key = str(acct.get("uin") or acct.get("uid") or acct.get("nickname") or "")
    return hashlib.sha256(("workbuddy\0" + key).encode()).hexdigest()[:24]


def _record_from_vault(doc: dict) -> dict:
    """vault 文档 → DSH transfer 导出记录（transferRecordOf 同形）。"""
    auth = doc.get("auth") or {}
    acct = doc.get("account") or {}
    rec: dict = {"access_token": auth.get("accessToken") or ""}
    if auth.get("refreshToken"):
        rec["refresh_token"] = auth["refreshToken"]
    if acct.get("uid"):
        rec["uid"] = acct["uid"]
    if acct.get("nickname") is not None:
        rec["nickname"] = acct["nickname"]
    if auth.get("domain"):
        rec["domain"] = auth["domain"]
    exp = auth.get("expiresAt")
    try:
        exp = int(exp)
    except Exception:
        exp = 0
    if exp > 0:
        rec["expiresAt"] = exp * 1000 if exp < 10 ** 12 else exp
    if auth.get("refreshExpiresAt"):
        try:
            rec["refreshExpiresAt"] = int(auth["refreshExpiresAt"]) * 1000
        except Exception:
            pass
    rec["auth_raw"] = doc
    return rec


def _parse_transfer_text(text: str) -> list[dict]:
    """DSH 导出文件解析：{"accounts":[…]} 或裸数组。"""
    import json as _json
    try:
        doc = _json.loads(text)
    except Exception as exc:
        raise ValueError(f"transfer 文件不是合法 JSON: {str(exc)[:120]}") from exc
    rows = doc.get("accounts") if isinstance(doc, dict) else doc
    return rows if isinstance(rows, list) else []


def _transfer_compat(plugin_id: str, region: str, request: Request, body: dict):
    if plugin_id != "dsh-connect-workbuddy":
        return _err(f"transfer 仅支持 dsh-connect-workbuddy，收到 {plugin_id}", 400)
    action = (request.query_params.get("action") or "").strip()
    if action not in ("export", "preview", "import"):
        return _err("action must be export, preview, or import", 400)
    vdir = _vault_dir_for(region)
    if action == "export":
        ids = set(body.get("accountIds") or body.get("ids") or []) if isinstance(body, dict) else set()
        records = []
        try:
            names = sorted(n for n in os.listdir(vdir) if n.endswith(".json") and not n.startswith("."))
        except OSError:
            names = []
        for name in names:
            try:
                doc = json.loads((vdir / name).read_text(encoding="utf-8"))
            except Exception:
                continue
            uid = str((doc.get("account") or {}).get("uid") or "")
            if ids and uid not in ids:
                continue
            records.append(_record_from_vault(doc))
        return _json({"accounts": records})
    if action == "preview":
        try:
            rows = _parse_transfer_text(str(body.get("text") or body.get("file") or ""))
        except ValueError as exc:
            return _err(str(exc), 400)
        preview = [{"uid": r.get("uid") or "", "nickname": r.get("nickname") or "",
                    "domain": r.get("domain") or "", "hasRefresh": bool(r.get("refresh_token"))}
                   for r in rows]
        return _json({"ok": True, "count": len(preview), "records": preview})
    # import：auth_raw 写回 vault（DSH 同名规则），触发账号行刷新
    try:
        rows = _parse_transfer_text(str(body.get("text") or body.get("file") or ""))
    except ValueError as exc:
        return _err(str(exc), 400)
    imported, skipped = 0, []
    vdir.mkdir(parents=True, exist_ok=True)
    for r in rows:
        raw = r.get("auth_raw")
        if not isinstance(raw, dict) or not raw.get("account"):
            skipped.append({"uid": r.get("uid") or "", "reason": "missing auth_raw"})
            continue
        vid = str(raw.get("accountId") or _vault_id_of(raw))
        raw["accountId"] = vid
        try:
            (vdir / f"{vid}.json").write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            imported += 1
        except OSError as exc:
            skipped.append({"uid": r.get("uid") or "", "reason": str(exc)[:120]})
    # 导入即入池：vault → 账号行
    synced = None
    try:
        from workbuddy_impl import pool_sync
        cred_dir = os.environ.get("CRED_DIR", "/app/data/credentials")
        synced = pool_sync.sync_vault_accounts(cred_dir)
    except Exception as exc:
        synced = {"ok": False, "reason": str(exc)[:160]}
    return _json({"ok": True, "imported": imported, "skipped": skipped, "poolSync": synced})


def _register(plugin_id: str):
    prefix = f"/plugins/{plugin_id}"

    async def handle(plugin_id_: str, subpath: str, request: Request):
        # 插件前端用原生 fetch（不带凭据）调用这些路由——与 DSH Web 的
        # loopback 信任模型等价：同源请求才可达此路由（经前端容器/后端同源端口）。
        region = _region_of(request)
        method = request.method
        body = await _body(request) if method not in ("GET", "HEAD") else {}

        # ── GET 读类 ──
        if subpath == "usage" and method == "GET":
            return _json(_usage_doc(plugin_id, region), headers={"cache-control": "no-store"})
        if subpath == "account-credits" and method == "GET":
            return _json(_credits_doc(plugin_id, region), headers={"cache-control": "no-store"})
        if subpath == "cli-live" and method == "GET":
            return _json({"live": False, "reason": "cli-bridge-unavailable"})
        if subpath == "device-profile" and method == "GET":
            return _json({"ok": True, "devices": [], "reason": "managed-by-credit-atlas"})
        if subpath == "device-sdk" and method == "GET":
            return _json({"ok": True, "sdk": None, "reason": "managed-by-credit-atlas"})

        # ── POST 管理类 ──
        if subpath == "accounts/refresh" and method == "POST":
            accs = _vault_accounts(region)
            return _json({"ok": True, "region": region, "accounts": len(accs),
                          "refreshedAtMs": _now_ms()})
        if subpath in ("models/refresh", "models/multipliers") and method == "POST":
            return _json({"ok": True, "region": region, "models": _catalog_rows(plugin_id, region)})
        if subpath == "media-models" and method == "POST":
            return _json({"models": []})
        if subpath == "probe" and method == "POST":
            model_ids = body.get("modelIds") if isinstance(body, dict) else None
            if not isinstance(model_ids, list) or not model_ids or not all(isinstance(x, str) for x in model_ids):
                return _err("modelIds must be a non-empty array of strings", 400)
            rows = []
            for mid in model_ids:
                rows.append({"modelId": mid, "ok": False, "reason": "probe-unavailable",
                             "error": "probe runs on the DSH host; use credit-atlas availability instead"})
            return _json({"rows": rows})
        if subpath == "tps" and method == "POST":
            return _json({"results": []})
        if subpath == "transfer" and method == "POST":
            # DSH 插件原生账号导入/导出契约（transfer，?action=export|preview|import）。
            # auth_raw 就是 vault 文档本体——与容器挂载的 workbuddy-vault 同形。
            return _transfer_compat(plugin_id, region, request, body)
        if subpath == "benefit/claim" and method == "POST":
            return _json({"action": "claim", "rows": [], "reason": "no-claimable-benefits"})
        if subpath == "checkin" and method == "POST":
            try:
                r = await _call_provider_hook("checkin", region, {})
                return _json({"action": "checkin", "rows": r if isinstance(r, list) else []})
            except Exception as exc:
                return _json({"action": "checkin", "rows": [], "reason": "checkin-failed", "error": str(exc)[:200]})
        if subpath == "pool" and method == "POST":
            action = (request.query_params.get("action") or "").strip()
            if action not in ("checkin", "test", "remove", "growth-redeem", "growth-activity"):
                return _json({"error": "action must be checkin, test, or remove"}, 400)
            if action == "checkin":
                try:
                    r = await _call_provider_hook("checkin", region, {})
                    return _json({"action": "checkin", "rows": r if isinstance(r, list) else []})
                except Exception as exc:
                    return _json({"action": "checkin", "rows": [], "reason": "pool-failed", "error": str(exc)[:200]})
            if action == "test":
                return _json({"action": "test", "modelId": None, "rows": [],
                              "reason": "no-free-model",
                              "error": "model probing runs on the credit-atlas availability page"})
            return _json({"action": action, "rows": []})
        if subpath == "oauth" and method == "POST":
            action = (request.query_params.get("action") or body.get("action") or "").strip()
            if action == "start":
                try:
                    r = await _call_provider_hook("login_start", region)
                    return _json({"action": "start", **(r if isinstance(r, dict) else {})})
                except Exception as exc:
                    return _json({"action": "start", "error": str(exc)[:200]}, 503)
            if action == "poll":
                login_id = body.get("loginId") if isinstance(body, dict) else None
                try:
                    r = await _call_provider_hook("login_poll", region, login_id)
                    return _json({"action": "poll", **(r if isinstance(r, dict) else {})})
                except Exception as exc:
                    return _json({"action": "poll", "error": str(exc)[:200]}, 503)
            return _err("oauth action must be start or poll", 400)
        if subpath == "__save" and method == "POST":
            field = body.get("field") if isinstance(body, dict) else None
            allowed = {"regions", "accounts", "cliBridge", "usageIdentity", "keepPromptLast",
                       "extraInjectedPrefixes", "sessionTitle", "dropForeignThinking",
                       "dropAllThinking", "channelRejectContinue", "sidebarPanel", "webSearch"}
            if field not in allowed:
                return _err("field must be one of: " + ", ".join(sorted(allowed)), 400)
            value = body.get("value")
            cfg = _plugin_config(plugin_id)
            if field == "regions":
                current = cfg.get("regions") if isinstance(cfg.get("regions"), dict) else {}
                incoming = value if isinstance(value, dict) else {}
                merged = dict(current)
                for key, slot in incoming.items():
                    prior = merged.get(key)
                    merged[key] = {**prior, **slot} if isinstance(prior, dict) and isinstance(slot, dict) else slot
                new_cfg = {**cfg, "regions": merged}
            else:
                new_cfg = {**cfg, field: value}
            r = _db.set_config(plugin_id, new_cfg)
            if not r.get("ok"):
                return _err(r.get("error") or "save failed", 500)
            saved = _plugin_config(plugin_id)
            out = saved.get(field) if field != "regions" else saved.get("regions")
            return _json({"ok": True, "value": out})

        return _err(f"unsupported plugin route: {method} {subpath}", 404)

    return handle


_WORKBuddy = _register("dsh-connect-workbuddy")
_TRAE = _register("dsh-connect-trae")


@router.api_route("/plugins/dsh-connect-workbuddy/{subpath:path}", methods=["GET", "POST"], include_in_schema=False)
@router.api_route("/api/plugins/dsh-connect-workbuddy/{subpath:path}", methods=["GET", "POST"], include_in_schema=False)
async def wb_compat(subpath: str, request: Request):
    return await _WORKBuddy("dsh-connect-workbuddy", subpath, request)


@router.api_route("/plugins/dsh-connect-trae/{subpath:path}", methods=["GET", "POST"], include_in_schema=False)
@router.api_route("/api/plugins/dsh-connect-trae/{subpath:path}", methods=["GET", "POST"], include_in_schema=False)
async def trae_compat(subpath: str, request: Request):
    return await _TRAE("dsh-connect-trae", subpath, request)
