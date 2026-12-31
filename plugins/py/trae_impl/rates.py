"""Trae 实时倍率读取（由 Trae 供应商插件提供）。"""
from __future__ import annotations
import time, uuid
import httpx

from ._core import core

TRAE_APP_ID = "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8"
TRAE_VERSION = "3.4.38"
TRAE_VERSION_CODE = "20261124"
TRAE_CN_CHAT_BASE = "https://trae-api-cn.mchost.guru"
TRAE_SG_CHAT_BASE = "https://coresg-normal.trae.ai"
TRAE_FUNCTIONS = ["solo_work_remote", "solo_work_lite", "solo_agent_remote", "chat_v3", "solo_coder"]


def _list_trae_creds() -> list[dict]:
    import os, json
    settings = core("config").settings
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


def parse_trae_context_window(raw) -> dict:
    """上游模型目录的上下文窗口：{"dev": N, "max": M}（N 为默认档，M 为 max 档上限）。"""
    if not isinstance(raw, dict):
        return {}
    out: dict = {}
    for k in ("dev", "max"):
        v = raw.get(k)
        if isinstance(v, (int, float)) and v > 0:
            out[k] = int(v)
    return out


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
            from .identity import resolve_trae_identity, identity_headers
            _dev = identity_headers(resolve_trae_identity(str(cred.get("edition") or "cn")))
            headers = {
                "Authorization": f"Cloud-IDE-JWT {cred.get('accessToken')}",
                "X-Ide-Token": cred.get("accessToken"), "x-plugin-channel": "icube-ai",
                "User-Agent": f"Trae/{TRAE_VERSION}", "x-app-id": TRAE_APP_ID,
                **_dev,
                "x-device-type": "linux", "x-app-version": TRAE_VERSION, "x-ide-version": TRAE_VERSION,
                "x-app-version-code": TRAE_VERSION_CODE, "x-ide-version-code": TRAE_VERSION_CODE,
                "x-ide-version-type": "stable", "x-custom-trace-id": trace,
                "x-flow-traceparent": f"04-{trace}-{trace[:16]}-01", "request-traffic-type": "prod",
                "Content-Type": "application/json", "X-Cloudide-Token": cred.get("accessToken"),
                "x-uid": uid, "x-request-id": req_id, "x-trae-request-id": req_id, "Accept": "application/json",
            }
            merged: dict[str, float] = {}
            contexts: dict[str, dict] = {}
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
                        cw = parse_trae_context_window(row.get("context_window_tokens"))
                        if cw:
                            # 同一模型在不同 function 下返回的档位不同（solo_work_remote 200000、
                            # solo_agent_remote/chat_v3 350000/1000000）：逐档取最大值合并。
                            cur = contexts.setdefault(mid, {})
                            for k, v in cw.items():
                                cur[k] = max(int(cur.get(k) or 0), int(v))
                except Exception as exc:
                    failed = str(exc)[:160]
            if any_ok and (merged or contexts):
                return {"ok": True, "rates": merged, "contexts": contexts, "error": ""}
            last_error = failed or "Trae 目录未返回费率"
    return {"ok": False, "rates": {}, "contexts": {}, "error": f"Trae 费率读取失败：{last_error}"}
