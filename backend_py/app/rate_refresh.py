"""平台实时费率刷新（Python 版）：Trae 核心内置；其余平台由供应商插件注册 fetch_rates 钩子（如 WorkBuddy）。

只读请求，不消耗积分；任一端失败不影响另一端，失败时保留原倍率。
写回 platform.json 的 models.entries[].bindings[platform].creditMultiplier、
reasoning（供应商目录 reasoning 能力）与 rateRefresh 状态。
"""
from __future__ import annotations
import time, uuid
from datetime import datetime, timezone

import httpx

from .config import settings
from .platform_state import get_platform, save_platform

TRAE_APP_ID = "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8"
TRAE_VERSION = "3.4.38"
TRAE_VERSION_CODE = "20261124"
TRAE_CN_CHAT_BASE = "https://trae-api-cn.mchost.guru"
TRAE_SG_CHAT_BASE = "https://coresg-normal.trae.ai"
TRAE_FUNCTIONS = ["solo_work_remote", "solo_work_lite", "solo_agent_remote", "chat_v3", "solo_coder"]


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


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
    from . import provider_hub
    jobs: dict[str, object] = {}
    for pid, hook in provider_hub.all().items():
        fn = hook.get("fetch_rates")
        if callable(fn):
            jobs[pid] = fn()
    jobs["trae"] = fetch_trae_rates()
    keys = list(jobs.keys())
    results = await asyncio.gather(*[jobs[k] for k in keys], return_exceptions=True)
    outcomes: dict[str, dict] = {}
    for k, r in zip(keys, results):
        if isinstance(r, Exception):
            r = {"ok": False, "rates": {}, "error": str(r)[:160]}
        outcomes[k] = r if isinstance(r, dict) else {"ok": False, "rates": {}, "error": "empty"}
    data = get_platform()
    models = data.get("models") or {}
    entries = models.get("entries") if isinstance(models, dict) else models
    updated = 0
    for platform, outcome in outcomes.items():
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
            rs_map = outcome.get("reasoning") or {}
            if rs_map:
                rs = rs_map.get(native) or rs_map.get(e.get("id"))
                if rs:
                    b["reasoning"] = rs
    at = _now_iso()
    summary = {pid: {"ok": bool((o or {}).get("ok")), "error": (o or {}).get("error", ""),
                     "count": len((o or {}).get("rates", {}) or {})} for pid, o in outcomes.items()}
    data["rateRefresh"] = {"lastRunAt": at, "durationMs": int((time.time() - started) * 1000), "updatedCount": updated, **summary}
    save_platform(data)
    return {"ok": any(bool((o or {}).get("ok")) for o in outcomes.values()), "updated": updated, **summary, "lastRunAt": at}
