"""WorkBuddy 实时倍率读取（由供应商插件提供，对应 /v3/config 与旧目录 /v2/enterprises/personal/models）。"""
from __future__ import annotations
import re
import httpx

from ._core import core

PRODUCT_UA = "WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0"
EFFORT_LADDER = ["low", "medium", "high", "xhigh", "max"]


def _log_error(event: str, exc: BaseException | str | None = None, **context) -> None:
    """统一错误日志（PLUGIN_SPEC 第 10 节）：插件异常不得静默 pass。"""
    try:
        core("error_log").error(event, exc, component="workbuddy", plugin_id="workbuddy",
                                origin="plugin", **context)
    except Exception:
        pass


def parse_workbuddy_credits(value):
    if not isinstance(value, str):
        return None
    m = re.search(r"x\s*([0-9]*\.?[0-9]+)", value, re.IGNORECASE)
    if not m:
        return None
    try:
        n = float(m.group(1))
        return n if n >= 0 else None
    except Exception as exc:
        _log_error("workbuddy_credits_parse_failed", exc, value=str(value)[:80])
        return None


def parse_workbuddy_reasoning(value):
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
    out = {}
    if supported:
        out["supportedEfforts"] = list(dict.fromkeys(str(x) for x in supported if str(x).strip()))
    if default_effort:
        out["defaultEffort"] = default_effort
    if can_disable is not None:
        out["canDisableThinking"] = can_disable
        out["allowOff"] = can_disable is True
    return out


def _list_workbuddy_docs():
    import os, json
    settings = core("config").settings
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
        except Exception as exc:
            _log_error("workbuddy_rates_doc_read_failed", exc, file=name)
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
            merged = {}
            reasoning = {}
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
