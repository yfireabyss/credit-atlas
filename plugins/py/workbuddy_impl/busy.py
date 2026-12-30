"""WorkBuddy 模型负载探针（只读、免费）：POST {chat}/v2/chat/busy {models:[...]}。

- 返回 data: [{model, busy_level}]，busy_level ∈ idle/normal/busy/congested/unavailable/unknown
- 一次最多 50 个 id，超过按 50 分批；国际版网关不提供该端点（404），返回空。
"""
from __future__ import annotations

import httpx

from ._core import core

BATCH = 50
LEVELS = ("idle", "normal", "busy", "congested", "unavailable", "unknown")


def _normalize(level) -> str:
    return str(level) if str(level) in LEVELS else "unknown"


def _parse(data) -> dict:
    out = {}
    for e in data if isinstance(data, list) else []:
        if isinstance(e, dict) and e.get("model"):
            out[str(e["model"])] = _normalize(e.get("busy_level"))
    return out


async def busy_levels(doc: dict, models: list[str]) -> dict:
    from . import growth

    chat, _web = growth._bases(doc)
    ids = [str(m) for m in (models or []) if str(m).strip()]
    if not ids:
        return {"ok": False, "error": "models 不能为空"}
    from . import direct
    auth = doc.get("auth") or {}
    origin = direct._origin(doc)
    headers = {
        "Accept": "application/json, text/plain, */*",
        "X-Requested-With": "XMLHttpRequest",
        "Origin": origin,
        "Referer": origin + "/",
        "User-Agent": direct.CLIENT_UA,
        "Authorization": f"Bearer {auth.get('accessToken') or ''}",
        "Content-Type": "application/json",
    }
    out: dict[str, str] = {}
    async with httpx.AsyncClient(timeout=20.0) as client:
        for i in range(0, len(ids), BATCH):
            batch = ids[i:i + BATCH]
            try:
                r = await client.post(chat + "/v2/chat/busy", headers=headers, json={"models": batch})
            except Exception as exc:
                return {"ok": False, "error": f"busy 探针失败：{str(exc)[:120]}", "levels": out}
            try:
                j = r.json()
            except Exception:
                j = {}
            if r.status_code >= 400 or (isinstance(j, dict) and j.get("code") not in (0, None)):
                return {"ok": False, "status": r.status_code, "levels": out,
                        "error": str((j or {}).get("msg") or f"HTTP {r.status_code}")[:160]}
            out.update(_parse((j or {}).get("data")))
    return {"ok": True, "levels": out, "count": len(out)}
