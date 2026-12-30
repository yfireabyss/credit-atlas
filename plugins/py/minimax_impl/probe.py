"""MiniMax 账号可用性探测（只读接口，不发模型请求、不消耗积分）。

用官方只读接口 ``POST https://agent.minimax.cn/matrix/api/v1/commerce/get_membership_info``
验证 access_token 是否仍然有效：

- 200 → 可用（active）；
- 401/403 → 凭据失效（invalid）；
- 其它非 200 或网络异常 → 探测失败（error）。
"""
from __future__ import annotations

import httpx

from . import pool

MEMBERSHIP_URL = "https://agent.minimax.cn/matrix/api/v1/commerce/get_membership_info"
USERINFO_URL = "https://agent.minimax.cn/v1/api/user/info"


async def probe_minimax(acc: dict) -> dict:
    account_id = str(acc.get("accountId") or "")
    label = str(acc.get("account") or "")
    token = pool.access_token(account_id, label)
    if not token:
        return {"ok": False, "status": "invalid", "error": "缺少 MiniMax accessToken"}
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(
                MEMBERSHIP_URL,
                headers={"authorization": f"Bearer {token}", "content-type": "application/json"},
                json={},
            )
    except Exception as exc:
        return {"ok": False, "status": "error", "error": f"探测失败：{str(exc)[:120]}"}

    if resp.status_code in (401, 403):
        return {"ok": False, "status": "invalid", "error": f"鉴权失败 HTTP {resp.status_code}"}
    if resp.status_code != 200:
        return {"ok": False, "status": "error", "error": f"状态查询失败 HTTP {resp.status_code}"}
    try:
        data = resp.json()
    except Exception:
        data = {}
    if isinstance(data, dict) and data.get("error"):
        return {"ok": False, "status": "invalid", "error": str(data.get("error"))[:120]}
    summary = ""
    if isinstance(data, dict):
        cr = data.get("op_credit_summary") or {}
        if isinstance(cr, dict):
            summary = f"剩余额度 {cr.get('free_remaining_amount', 0)} + {cr.get('purchased_remaining_amount', 0)}"
    return {"ok": True, "status": "active", "error": "", "summary": summary}
