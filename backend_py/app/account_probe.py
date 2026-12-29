"""账号凭据只读探测与账号-模型巡检（Python 版，对应旧 Node #probeOne / probeAccountModels）。

- WorkBuddy：POST {base}/v2/billing/meter/checkin-activity-status（只读，不消耗积分）
- Trae：POST {base}/trae/api/v2/ug/checkin_credits/status（只读）
- deepseek-web：走 deepseek_web_direct.verify
- 其他：按账号 healthy 字段兜底
"""
from __future__ import annotations

import json
import os
import time

import httpx

from .config import settings
from . import workbuddy_direct

SEVEN_DAYS_MS = 7 * 86400000


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())


def _wb_base(domain: str) -> str:
    return "https://www.workbuddy.ai" if ".workbuddy.ai" in str(domain or "") else "https://www.codebuddy.cn"


async def _probe_workbuddy(acc: dict) -> dict:
    found = workbuddy_direct.read_vault_document(settings.cred_dir, str(acc.get("accountId") or ""))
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


async def _probe_trae(acc: dict) -> dict:
    path = os.path.join(settings.cred_dir, ".trae-auth.cn.json")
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


async def _probe_deepseek_web(acc: dict) -> dict:
    try:
        from . import deepseek_web_direct as _dsw
        pool = _dsw.read_credentials()
    except Exception as exc:
        return {"ok": False, "status": "error", "error": str(exc)[:160]}
    hit = next((c for c in pool if str(c.get("id")) == str(acc.get("accountId")) or c.get("label") == acc.get("account")), None) or (pool[0] if pool else None)
    if not hit:
        return {"ok": False, "status": "invalid", "error": "缺少 DeepSeek web端 凭据"}
    try:
        good = await _dsw.verify(hit)
    except Exception as exc:
        return {"ok": False, "status": "error", "error": str(exc)[:160]}
    if not good:
        return {"ok": False, "status": "invalid", "error": "DeepSeek web端 token 已失效，请重新授权"}
    return {"ok": True, "status": "active", "error": ""}


async def probe_account(acc: dict) -> dict:
    """只读探测一个账号，返回 {ok, status, error}。"""
    plat = str(acc.get("platform") or "").strip().lower()
    try:
        if plat == "workbuddy":
            return await _probe_workbuddy(acc)
        if plat == "trae":
            return await _probe_trae(acc)
        if plat in ("deepseek-web", "deepseek web端"):
            return await _probe_deepseek_web(acc)
    except Exception as exc:  # 任何异常都记为探测失败，不抛出到接口层
        return {"ok": False, "status": "error", "error": str(exc)[:160]}
    ok = acc.get("healthy") is True and acc.get("present") is not False
    return {"ok": ok, "status": "active" if ok else "invalid",
            "error": "" if ok else (acc.get("lastError") or "账号状态异常")}


def apply_probe(acc: dict, res: dict) -> dict:
    """把探测结果写回账号记录，返回对外结果。"""
    now_ms = int(time.time() * 1000)
    at = _now_iso()
    healthy = bool(res.get("ok")) and acc.get("present") is not False
    status = str(res.get("status") or ("active" if healthy else "error"))
    error = str(res.get("error") or "")
    exp = int(acc.get("expiresAtMs") or 0)
    if healthy and exp and exp < now_ms:
        healthy, status, error = False, "expired", "凭据已过期"
    expiring = bool(healthy and exp and exp > now_ms and exp - now_ms <= SEVEN_DAYS_MS)
    if expiring and not error:
        error = "凭据将在 7 天内到期，请及时续期"
    acc.update({"healthy": healthy, "status": "active" if healthy else status,
                "expiringSoon": expiring, "lastProbeAt": at, "lastProbeError": error})
    return {"id": acc.get("id"), "platform": acc.get("platform"), "account": acc.get("account"),
            "ok": healthy, "status": status, "error": error, "expiringSoon": expiring, "probeAt": at}
