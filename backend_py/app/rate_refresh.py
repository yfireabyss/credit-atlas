"""平台实时费率刷新（Python 版）：WorkBuddy /v3/config 与 Trae get_detail_param。

只读请求，不消耗积分；任一端失败不影响另一端，失败时保留原倍率。
写回 platform.json 的 models.entries[].bindings[platform].creditMultiplier、
reasoning（WorkBuddy 目录 reasoning 能力）与 rateRefresh 状态。
"""
from __future__ import annotations
import re, time, uuid
from datetime import datetime, timezone

import httpx

from .config import settings
from .platform_state import get_platform, save_platform

PRODUCT_UA = "WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0"
TRAE_APP_ID = "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8"
TRAE_VERSION = "3.4.38"
TRAE_VERSION_CODE = "20261124"
TRAE_CN_CHAT_BASE = "https://trae-api-cn.mchost.guru"
TRAE_SG_CHAT_BASE = "https://coresg-normal.trae.ai"
TRAE_FUNCTIONS = ["solo_work_remote", "solo_work_lite", "solo_agent_remote", "chat_v3", "solo_coder"]
EFFORT_LADDER = ["low", "medium", "high", "xhigh", "max"]


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def parse_workbuddy_credits(value) -> float | None:
    if not isinstance(value, str):
        return None
    m = re.search(r"x\s*([0-9]*\.?[0-9]+)", value, re.IGNORECASE)
    if not m:
        return None
    try:
        n = float(m.group(1))
        return n if n >= 0 else None
    except Exception:
        return None


def parse_workbuddy_reasoning(value) -> dict | None:
    if not isinstance(value, dict):
        return None
    effort = value.get("effort") if isinstance(value.get("effort"), str) else None
    supported = value.get("supportedEfforts") if isinstance(value.get("supportedEfforts"), list) else None
    if not supported and effort:
        supported = list(EFFORT_LADDER)
    default_effort = value.get("defaultEffort") if isinstance(value.get("defaultEffort"), str) else effort
    can_disable = value.get("canDisableThinking") if isinstance(value.get("canDisableThinking"), bool) else None
    if not supported and not default_effort and can_disable is None:
        return None
    out: dict = {}
    if supported:
        out["supportedEfforts"] = list(dict.fromkeys(str(x) for x in supported if str(x).strip()))
    if default_effort:
        out["defaultEffort"] = default_effort
    if can_disable is not None:
        out["canDisableThinking"] = can_disable
        out["allowOff"] = can_disable is True
    return out


def _list_workbuddy_docs() -> list[dict]:
    import os, json
    d = os.path.join(settings.cred_dir, "workbuddy-vault/cn")
    out = []
    try:
        names = [n for n in os.listdir(d) if n.endswith(".json")]
    except OSError:
        return out
    for name in names:
        try:
            doc = json.load(open(os.path.join(d, name), encoding="utf-8"))
            if (doc.get("auth") or {}).get("accessToken") and (doc.get("account") or {}).get("uid"):
                out.append(doc)
        except Exception:
            continue
    return out


async def fetch_workbuddy_rates(timeout: float = 20.0) -> dict:
    docs = _list_workbuddy_docs()
    if not docs:
        return {"ok": False, "rates": {}, "reasoning": {}, "error": "没有可用的 WorkBuddy vault 凭据"}
    last_error = ""
    async with httpx.AsyncClient(timeout=timeout) as client:
        for doc in docs:
            auth = doc.get("auth") or {}
            acct = doc.get("account") or {}
            global_ = ".workbuddy.ai" in str(auth.get("domain") or "")
            base = "https://www.workbuddy.ai" if global_ else "https://copilot.tencent.com"
            headers = {"Authorization": f"Bearer {auth.get('accessToken') or ''}", "Accept": "application/json",
                       "User-Agent": PRODUCT_UA,
                       "Origin": base if global_ else "https://www.codebuddy.cn",
                       "Referer": (base if global_ else "https://www.codebuddy.cn") + "/",
                       "X-User-Id": str(acct.get("uid") or "")}
            if acct.get("enterpriseId"):
                headers["X-Enterprise-Id"] = str(acct["enterpriseId"])
                headers["X-Tenant-Id"] = str(acct["enterpriseId"])
            else:
                headers["X-No-Enterprise-Id"] = "1"
            if auth.get("domain"):
                headers["X-Domain"] = auth["domain"]
            else:
                headers["X-No-Department-Info"] = "1"
            merged: dict[str, float] = {}
            reasoning: dict[str, dict] = {}
            any_ok = False
            failed = ""
            for path in ("/v3/config", "/v2/enterprises/personal/models"):
                try:
                    r = await client.get(base + path, headers=headers)
                    if r.status_code >= 400:
                        failed = f"HTTP {r.status_code}"; continue
                    doc_json = r.json()
                    if isinstance(doc_json, dict) and doc_json.get("code") not in (None, 0):
                        failed = f"code={doc_json.get('code')}"; continue
                    any_ok = True
                    models = (doc_json.get("data") or {}).get("models") if isinstance(doc_json.get("data"), dict) else doc_json.get("data")
                    for m in (models if isinstance(models, list) else []):
                        mid = m.get("id")
                        if not isinstance(mid, str) or not mid:
                            continue
                        rate = parse_workbuddy_credits(m.get("credits"))
                        if rate is not None and mid not in merged:
                            merged[mid] = rate
                        if path == "/v3/config":
                            rs = parse_workbuddy_reasoning(m.get("reasoning"))
                            if rs and mid not in reasoning:
                                reasoning[mid] = rs
                except Exception as exc:
                    failed = str(exc)[:160]
            if any_ok and merged:
                return {"ok": True, "rates": merged, "reasoning": reasoning, "error": ""}
            last_error = failed or "WorkBuddy 目录未返回倍率"
    return {"ok": False, "rates": {}, "reasoning": {}, "error": f"WorkBuddy 费率读取失败：{last_error}"}


def _list_trae_creds() -> list[dict]:
    import os, json
    try:
        doc = json.load(open(os.path.join(settings.cred_dir, ".trae-auth.cn.json"), encoding="utf-8"))
    except Exception:
        return []
    return [c for c in (doc.get("credentials") or []) if isinstance(c, dict) and c.get("accessToken")]


def parse_trae_rate(display_contact_config) -> float | None:
    import json
    cc = display_contact_config
    if isinstance(cc, str):
        try: cc = json.loads(cc)
        except Exception: return None
    if not isinstance(cc, dict): return None
    cr = cc.get("consumption_rate")
    if not isinstance(cr, dict) or cr.get("enable") is not True: return None
    try:
        rate = float((cr.get("data") or {}).get("rate"))
        return rate if rate >= 0 else None
    except Exception:
        return None


async def fetch_trae_rates(timeout: float = 20.0) -> dict:
    import hashlib
    creds = _list_trae_creds()
    if not creds:
        return {"ok": False, "rates": {}, "error": "没有可用的 Trae 凭据"}
    last_error = ""
    async with httpx.AsyncClient(timeout=timeout) as client:
        for cred in creds:
            host = str(cred.get("host") or "").replace("https://", "").replace("http://", "")
            global_ = host.endswith("trae.ai")
            base = TRAE_SG_CHAT_BASE if global_ else TRAE_CN_CHAT_BASE
            req_id = str(uuid.uuid4())
            trace = req_id.replace("-", "")[:32]
            uid = str(cred.get("userId") or "")
            headers = {
                "Authorization": f"Cloud-IDE-JWT {cred.get('accessToken')}",
                "X-Ide-Token": cred.get("accessToken"), "x-plugin-channel": "icube-ai",
                "User-Agent": f"Trae/{TRAE_VERSION}", "x-app-id": TRAE_APP_ID,
                "x-machine-id": hashlib.sha256(uid.encode()).hexdigest()[:64],
                "x-device-id": hashlib.sha256(("trae-device:" + uid).encode()).hexdigest()[:32],
                "x-device-type": "linux", "x-app-version": TRAE_VERSION, "x-ide-version": TRAE_VERSION,
                "x-app-version-code": TRAE_VERSION_CODE, "x-ide-version-code": TRAE_VERSION_CODE,
                "x-ide-version-type": "stable", "x-custom-trace-id": trace,
                "x-flow-traceparent": f"04-{trace}-{trace[:16]}-01", "request-traffic-type": "prod",
                "Content-Type": "application/json", "X-Cloudide-Token": cred.get("accessToken"),
                "x-uid": uid, "x-request-id": req_id, "x-trae-request-id": req_id, "Accept": "application/json",
            }
            merged: dict[str, float] = {}
            any_ok = False
            failed = ""
            for fn in TRAE_FUNCTIONS:
                try:
                    r = await client.post(base + "/api/ide/v1/get_detail_param", headers=headers, json={
                        "function": fn, "config_names": None, "need_prompt": False, "current_config_info": None,
                        "poly_prompt": True, "mode_type": None, "agent_type": None})
                    if r.status_code >= 400:
                        failed = f"HTTP {r.status_code}"; continue
                    j = r.json()
                    if isinstance(j, dict) and j.get("code") not in (None, 0):
                        failed = f"code={j.get('code')}"; continue
                    any_ok = True
                    for row in (j.get("config_info_list") or []):
                        mid = row.get("config_name")
                        if not isinstance(mid, str) or not mid: continue
                        rate = parse_trae_rate(row.get("display_contact_config"))
                        if rate is not None and mid not in merged:
                            merged[mid] = rate
                except Exception as exc:
                    failed = str(exc)[:160]
            if any_ok and merged:
                return {"ok": True, "rates": merged, "error": ""}
            last_error = failed or "Trae 目录未返回费率"
    return {"ok": False, "rates": {}, "error": f"Trae 费率读取失败：{last_error}"}


async def refresh_platform_rates() -> dict:
    started = time.time()
    import asyncio
    wb, trae = await asyncio.gather(fetch_workbuddy_rates(), fetch_trae_rates(), return_exceptions=True)
    if isinstance(wb, Exception): wb = {"ok": False, "rates": {}, "reasoning": {}, "error": str(wb)[:160]}
    if isinstance(trae, Exception): trae = {"ok": False, "rates": {}, "error": str(trae)[:160]}
    data = get_platform()
    models = data.get("models") or {}
    entries = models.get("entries") if isinstance(models, dict) else models
    updated = 0
    for platform, outcome in (("workbuddy", wb), ("trae", trae)):
        if not outcome or not outcome.get("ok"):
            continue
        for e in entries or []:
            if not isinstance(e, dict):
                continue
            b = (e.get("bindings") or {}).get(platform)
            if not isinstance(b, dict):
                continue
            native = b.get("modelId")
            rate = outcome.get("rates", {}).get(native, outcome.get("rates", {}).get(e.get("id")))
            if rate is None:
                continue
            if b.get("creditMultiplier") != rate:
                b["creditMultiplier"] = rate
                b["rateUpdatedAt"] = _now_iso()
                updated += 1
            if platform == "workbuddy" and outcome.get("reasoning"):
                rs = outcome["reasoning"].get(native) or outcome["reasoning"].get(e.get("id"))
                if rs:
                    b["reasoning"] = rs
    at = _now_iso()
    data["rateRefresh"] = {
        "lastRunAt": at, "durationMs": int((time.time() - started) * 1000), "updatedCount": updated,
        "workbuddy": {"ok": bool((wb or {}).get("ok")), "error": (wb or {}).get("error", ""), "count": len((wb or {}).get("rates", {}))},
        "trae": {"ok": bool((trae or {}).get("ok")), "error": (trae or {}).get("error", ""), "count": len((trae or {}).get("rates", {}))},
    }
    save_platform(data)
    return {"ok": bool((wb or {}).get("ok")) or bool((trae or {}).get("ok")), "updated": updated,
            "workbuddy": data["rateRefresh"]["workbuddy"], "trae": data["rateRefresh"]["trae"], "lastRunAt": at}
