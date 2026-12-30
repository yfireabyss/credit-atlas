"""本地 DSH 聚合网关（核心）：DSH_MODEL_GATEWAY_URL/KEY 读取与模型发现。"""
from __future__ import annotations

import os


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

