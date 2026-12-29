"""WorkBuddy 账号只读探测（由供应商插件提供）。"""
from __future__ import annotations
import httpx

from ._core import core
from . import direct


def _wb_base(domain: str) -> str:
    return "https://www.workbuddy.ai" if ".workbuddy.ai" in str(domain or "") else "https://www.codebuddy.cn"


async def probe_workbuddy(acc: dict) -> dict:
    settings = core("config").settings
    found = direct.read_vault_document(settings.cred_dir, str(acc.get("accountId") or ""))
    doc = (found or {}).get("doc") or {}
    auth = doc.get("auth") or {}
    token = str(auth.get("accessToken") or "")
    if not token:
        return {"ok": False, "status": "invalid", "error": "缺少 WorkBuddy accessToken"}
    domain = str(auth.get("domain") or "")
    base = _wb_base(domain)
    headers = {
        "Authorization": f"Bearer {token}", "Accept": "application/json",
        "Content-Type": "application/json", "User-Agent": "WorkBuddy",
        "X-Requested-With": "XMLHttpRequest", "X-CodeBuddy-Request": "1",
        "Origin": base, "Referer": f"{base}/",
    }
    uid = (doc.get("account") or {}).get("uid")
    if uid:
        headers["X-User-Id"] = str(uid)
    if domain:
        headers["X-Domain"] = domain
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            r = await client.post(f"{base}/v2/billing/meter/checkin-activity-status", headers=headers, content=b"{}")
    except Exception as exc:
        return {"ok": False, "status": "error", "error": f"探测失败：{str(exc)[:120]}"}
    if r.status_code in (401, 403):
        return {"ok": False, "status": "invalid", "error": f"鉴权失败 HTTP {r.status_code}"}
    if r.status_code >= 400:
        return {"ok": False, "status": "error", "error": f"状态查询失败 HTTP {r.status_code}"}
    try:
        j = r.json()
    except Exception:
        j = None
    if isinstance(j, dict) and isinstance(j.get("code"), int) and j.get("code") != 0:
        suffix = f" · {str(j.get('msg'))[:80]}" if j.get("msg") else ""
        return {"ok": False, "status": "error", "error": f"平台返回 code={j.get('code')}{suffix}"}
    return {"ok": True, "status": "active", "error": ""}
