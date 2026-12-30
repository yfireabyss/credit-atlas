"""WorkBuddy 成长中心（growth 域）：任务列表/接受/领奖、连登 status/redeem、Buddy 旅行、抽奖、heatmap。

协议依据（开源复刻 free-llm-router 的 tasks.ts / travel.ts 与旧 Node 插件 upstream.ts）：
- 任务列表：GET  {chat}/v2/activity/growth/tasks              （桌面指纹头）
- 接受任务：POST {chat}/v2/activity/growth/tasks/accept        body {"task_codes": [...]}
- 领奖（权威路径）：POST {web}/activity/growth/tasks/<code>/claim   无 body，必须 x-client-platform: web
- 连登：   GET  {chat}/activity/growth/streak
- 兑换：   POST {chat}/activity/growth/redeem   body {"tier": "7d", "client_token": uuid}
- 旅行：   GET/POST {chat}/activity/growth/buddy/travel/{status,depart,claim}
- 抽奖：   POST {chat}/activity/growth/lottery/draw   body {"client_token": uuid}
- heatmap：GET  {chat}/v2/activity/growth/heatmap

全部幂等：状态由上游决定；已领 / 已兑换 / 已派过均按「成功或跳过」处理，绝不重复写入。
"""
from __future__ import annotations

import uuid

import httpx

from ._core import core

CHAT_BASE_CN = "https://copilot.tencent.com"
WEB_BASE_CN = "https://www.workbuddy.cn"
CHAT_BASE_INTL = "https://www.workbuddy.ai"
WEB_BASE_INTL = "https://www.workbuddy.ai"
UA_DESKTOP = "WorkBuddy/5.5.6 WorkBuddy/5.5.6 CLI/2.137.1"
UA_WEB = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"


def _is_intl(doc: dict) -> bool:
    return ".workbuddy.ai" in str((doc.get("auth") or {}).get("domain") or "")


def _bases(doc: dict) -> tuple[str, str]:
    return (CHAT_BASE_INTL, WEB_BASE_INTL) if _is_intl(doc) else (CHAT_BASE_CN, WEB_BASE_CN)


def _desktop_headers(doc: dict) -> dict:
    uid = str((doc.get("account") or {}).get("uid") or "")
    tok = str((doc.get("auth") or {}).get("accessToken") or "")
    return {
        "Content-Type": "application/json", "Accept": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        "Origin": CHAT_BASE_CN, "Referer": CHAT_BASE_CN + "/",
        "User-Agent": UA_DESKTOP, "X-CodeBuddy-Request": "1",
        "X-Domain": "copilot.tencent.com", "X-Product": "SaaS",
        "X-User-Id": uid, "X-No-Enterprise-Id": "1",
        "Authorization": f"Bearer {tok}",
    }


def _web_headers(doc: dict) -> dict:
    uid = str((doc.get("account") or {}).get("uid") or "")
    tok = str((doc.get("auth") or {}).get("accessToken") or "")
    return {
        "Content-Type": "application/json", "Accept": "application/json, text/plain, */*",
        "x-client-platform": "web",
        "Origin": WEB_BASE_CN, "Referer": WEB_BASE_CN + "/",
        "User-Agent": UA_WEB,
        "X-User-Id": uid,
        "Authorization": f"Bearer {tok}",
    }


def _norm_tasks(payload: dict) -> list[dict]:
    """把上游 tasks[] 归一成插件卡片要的扁平结构（兼容 progress 嵌套 / 扁平两种形态）。"""
    data = payload.get("data") if isinstance(payload, dict) else None
    tasks = data.get("tasks") if isinstance(data, dict) else None
    out = []
    for t in tasks if isinstance(tasks, list) else []:
        if not isinstance(t, dict):
            continue
        code = str(t.get("task_code") or "")
        if not code:
            continue
        prog = t.get("progress") if isinstance(t.get("progress"), dict) else {}
        cur = prog.get("current", t.get("current", 0)) or 0
        tgt = prog.get("target", t.get("target", 0)) or 0
        try:
            cur, tgt = int(cur), int(tgt)
        except Exception:
            cur, tgt = 0, 0
        accept = str(t.get("accept_status") or "")
        claimed = accept == "claimed"
        out.append({
            "taskCode": code, "title": str(t.get("title") or ""), "description": str(t.get("description") or ""),
            "credit": float(t.get("reward_credit") or 0), "energy": float(t.get("reward_energy") or 0),
            "current": cur, "target": tgt, "acceptStatus": accept, "status": str(t.get("status") or ""),
            "claimable": (not claimed) and tgt > 0 and cur >= tgt, "claimed": claimed,
        })
    return out


async def _call(client: httpx.AsyncClient, method: str, url: str, headers: dict, body: dict | None = None):
    r = await client.request(method, url, headers=headers, json=body if body is not None else None)
    try:
        j = r.json()
    except Exception:
        j = {}
    code = j.get("code") if isinstance(j, dict) else None
    ok = r.status_code < 400 and (code in (0, None))
    return ok, r.status_code, j, (str(j.get("msg") or j.get("message") or "") if isinstance(j, dict) else "")


async def growth_summary(doc: dict) -> dict:
    """一次读全：任务（含可领标记）、连登状态（含可兑换档位）。只读，不消耗积分。"""
    chat, _web = _bases(doc)
    h = _desktop_headers(doc)
    async with httpx.AsyncClient(timeout=30.0) as client:
        ok, st, j, msg = await _call(client, "GET", chat + "/v2/activity/growth/tasks", h)
        tasks = _norm_tasks(j) if ok else []
        ok2, st2, j2, msg2 = await _call(client, "GET", chat + "/activity/growth/streak", h)
    streak = {}
    if ok2 and isinstance(j2, dict):
        d = j2.get("data") or {}
        s = d.get("streak") or {}
        rs = d.get("redemption_status") or {}
        tiers = []
        for tier in ("7d", "14d", "28d"):
            if rs.get(f"tier_{tier}_status") == "available":
                tiers.append(tier)
        streak = {
            "days": s.get("days", 0), "monthTotalDays": s.get("month_total_days", 0),
            "nextTier": s.get("next_tier", ""), "nextTierRemaining": s.get("next_tier_remaining", 0),
            "redeemableTiers": tiers, "makeupCardBalance": (d.get("makeup_cards") or {}).get("balance", 0),
        }
    return {
        "ok": bool(ok or ok2), "platform": "WorkBuddy",
        "tasks": tasks, "claimable": [t["taskCode"] for t in tasks if t["claimable"]],
        "streak": streak, "errors": [] if (ok and ok2) else [m for m in (msg, msg2) if m],
    }


async def accept_tasks(doc: dict, task_codes: list[str]) -> dict:
    codes = [str(c) for c in (task_codes or []) if str(c).strip()]
    if not codes:
        return {"ok": False, "error": "task_codes 不能为空"}
    chat, _web = _bases(doc)
    async with httpx.AsyncClient(timeout=30.0) as client:
        ok, st, j, msg = await _call(client, "POST", chat + "/v2/activity/growth/tasks/accept",
                                     _desktop_headers(doc), {"task_codes": codes})
    return {"ok": ok, "status": st, "accepted": codes if ok else [], "message": msg}


async def claim_task(doc: dict, task_code: str) -> dict:
    """领奖：走 web 域（无 /v2 前缀），必须带 x-client-platform: web；已领返回 already_claimed。"""
    code = str(task_code or "").strip()
    if not code:
        return {"ok": False, "error": "task_code 不能为空"}
    _chat, web = _bases(doc)
    async with httpx.AsyncClient(timeout=30.0) as client:
        ok, st, j, msg = await _call(client, "POST",
                                     f"{web}/activity/growth/tasks/{code}/claim", _web_headers(doc))
    data = j.get("data") if isinstance(j, dict) else {}
    data = data if isinstance(data, dict) else {}
    return {"ok": ok, "status": st, "taskCode": code, "credit": float(data.get("credit") or 0),
            "energy": float(data.get("energy") or 0), "alreadyClaimed": data.get("already_claimed") is True,
            "message": msg}


async def redeem_tier(doc: dict, tier: str) -> dict:
    chat, _web = _bases(doc)
    async with httpx.AsyncClient(timeout=30.0) as client:
        ok, st, j, msg = await _call(client, "POST", chat + "/activity/growth/redeem", _desktop_headers(doc),
                                     {"tier": str(tier), "client_token": str(uuid.uuid4())})
    data = j.get("data") if isinstance(j, dict) else {}
    data = data if isinstance(data, dict) else {}
    return {"ok": ok, "status": st, "tier": tier, "credit": float(data.get("credit_granted") or data.get("credit") or 0),
            "alreadyClaimed": data.get("already_claimed") is True, "message": msg}


async def lottery_draw(doc: dict) -> dict:
    chat, _web = _bases(doc)
    async with httpx.AsyncClient(timeout=30.0) as client:
        ok, st, j, msg = await _call(client, "POST", chat + "/activity/growth/lottery/draw", _desktop_headers(doc),
                                     {"client_token": str(uuid.uuid4())})
    data = j.get("data") if isinstance(j, dict) else {}
    return {"ok": ok, "status": st, "data": data if isinstance(data, dict) else {}, "message": msg}


async def travel_status(doc: dict) -> dict:
    chat, _web = _bases(doc)
    async with httpx.AsyncClient(timeout=30.0) as client:
        ok, st, j, msg = await _call(client, "GET", chat + "/activity/growth/buddy/travel/status", _desktop_headers(doc))
    d = (j.get("data") if isinstance(j, dict) else {}) or {}
    return {"ok": ok, "status": st, "state": d.get("state", ""), "dailyLimitReached": d.get("daily_limit_reached") is True,
            "rewardCredit": d.get("reward_credit", 0), "message": msg}


async def travel_action(doc: dict, action: str) -> dict:
    """action: depart | claim。幂等：已派过/无可领都算 ok。"""
    chat, _web = _bases(doc)
    path = "/activity/growth/buddy/travel/" + ("depart" if action == "depart" else "claim")
    async with httpx.AsyncClient(timeout=30.0) as client:
        ok, st, j, msg = await _call(client, "POST", chat + path, _desktop_headers(doc), {})
    return {"ok": ok, "status": st, "action": action, "message": msg}


async def heatmap(doc: dict) -> dict:
    chat, _web = _bases(doc)
    async with httpx.AsyncClient(timeout=30.0) as client:
        ok, st, j, msg = await _call(client, "GET", chat + "/v2/activity/growth/heatmap", _desktop_headers(doc))
    d = (j.get("data") if isinstance(j, dict) else {}) or {}
    today = d.get("today") or {}
    return {"ok": ok, "status": st, "today": today, "message": msg}
