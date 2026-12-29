"""Trae 账号只读探测（由供应商插件提供）。"""
from __future__ import annotations
import json, os
import httpx

from ._core import core


async def probe_trae(acc: dict) -> dict:
    path = os.path.join(core("config").settings.cred_dir, ".trae-auth.cn.json")
    try:
        pool = json.load(open(path, encoding="utf-8"))
    except Exception:
        return {"ok": False, "status": "invalid", "error": "缺少 Trae 凭据文件"}
    cred = next((c for c in (pool.get("credentials") or []) if str(c.get("userId")) == str(acc.get("accountId"))), None)
    token = str((cred or {}).get("accessToken") or "")
    if not token:
        return {"ok": False, "status": "invalid", "error": "缺少 Trae accessToken"}
    base = str((cred or {}).get("host") or "https://api.trae.cn").rstrip("/")
    headers = {
        "Authorization": f"Cloud-IDE-JWT {token}", "Content-Type": "application/json",
        "User-Agent": "Mozilla/5.0", "Origin": "https://www.trae.cn", "Referer": "https://www.trae.cn/",
    }
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            r = await client.post(f"{base}/trae/api/v2/ug/checkin_credits/status", headers=headers, content=b"{}")
    except Exception as exc:
        return {"ok": False, "status": "error", "error": f"探测失败：{str(exc)[:120]}"}
    if r.status_code in (401, 403):
        return {"ok": False, "status": "invalid", "error": f"鉴权失败 HTTP {r.status_code}"}
    if r.status_code >= 400:
        return {"ok": False, "status": "error", "error": f"状态查询失败 HTTP {r.status_code}"}
    return {"ok": True, "status": "active", "error": ""}


