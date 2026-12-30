"""WorkBuddy 账号只读探测（由供应商插件提供）。"""
from __future__ import annotations
import httpx

from ._core import core
from . import direct
from . import busy as _busy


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
        # 计费/签到接口（www.codebuddy.cn）可能对 CLI 凭据返回网关级 401（APISIX HTML），
        # 但真正用于模型调用的 copilot 接口仍然可用。用只读、免费的 /v2/chat/busy 复核：
        # 复核成功即账号有效，避免把整批可用账号误标成 invalid 导致模型「无可轮换账号」503。
        try:
            res = await _busy.busy_levels(doc, ["hy4.1-flash"])
            if res.get("ok"):
                return {"ok": True, "status": "active", "error": ""}
            if res.get("status") in (401, 403):
                return {"ok": False, "status": "invalid", "error": f"鉴权失败 HTTP {res.get('status')}"}
        except Exception:
            pass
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


async def probe_workbuddy_model(acc: dict, model_id: str) -> dict:
    """模型级只读探测：用 /v2/chat/busy 负载接口看该模型当前是否可用（不消耗积分）。

    busy_level ∈ idle/normal/busy/congested/unavailable/unknown：
    - idle/normal    → 可用
    - busy/congested → 仍限流（模型级），继续等
    - unavailable    → 该模型被下架/无权限（模型级不可用）
    - unknown        → 接口无结论，按限流处理（保守，不误放行）
    国际版网关不提供该端点（404）→ 返回 ok=True（无法判定时不阻塞，由真实请求判定）。
    """
    settings = core("config").settings
    found = direct.read_vault_document(settings.cred_dir, str(acc.get("accountId") or ""))
    doc = (found or {}).get("doc") or {}
    if not doc:
        return {"ok": False, "reason": "auth", "error": "缺少 WorkBuddy 凭据"}
    try:
        res = await _busy.busy_levels(doc, [str(model_id)])
    except Exception as exc:
        return {"ok": False, "reason": "transient", "error": f"负载探测失败：{str(exc)[:120]}"}
    if not res.get("ok"):
        err = str(res.get("error") or "")
        if res.get("status") == 404 or "404" in err:
            return {"ok": True, "reason": "", "error": ""}
        return {"ok": False, "reason": "transient", "error": err[:160]}
    level = str((res.get("levels") or {}).get(str(model_id)) or "unknown")
    if level in ("idle", "normal"):
        return {"ok": True, "reason": "", "error": ""}
    if level == "unavailable":
        return {"ok": False, "reason": "auth", "error": "该模型在当前账号不可用"}
    return {"ok": False, "reason": "rate_limit", "error": f"模型负载 {level}"}
