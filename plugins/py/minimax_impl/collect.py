"""MiniMax 用量与余额采集（由 MiniMax 供应商插件提供）。

核心 ``collectors.run_poll_once`` 调 ``collect_usage(days)`` / ``collect_balances()``，
把返回的行写入 MySQL 的 credits_detail / balances / expire_lots / granted_lots。

官方只读接口（全部实测 2026-12-29）：

- 额度包账本：``GET https://agent.minimax.cn/minimax-cloud/api/v1/credit/details?page_number=1&page_size=100``
  （Bearer access_token）。每包字段：granted_amount / remaining_amount / consumed_amount /
  granted_at_ms / expire_at_ms / credit_type。**官方只给额度包级累计消耗，不区分日期**，
  所以用量按「余额差分」推导（见 :func:`derive_usage_rows`）。
- 会员与自由积分：``POST .../matrix/api/v1/commerce/get_membership_info`` body ``{}``。
  ``op_credit_summary.free_remaining_amount + purchased_remaining_amount`` 是自由积分余额。
  ``has_token_plan=true`` / ``subscription_type != none`` 表示 token plan 账号：
  没有 ``op_credit_summary``，余额只取额度包剩余之和。

⚠️ 旧版 Node 实现的口径（已核对过，保持一致）：

- 余额 = 各额度包 remaining 之和（``status`` 标 ``token-plan``），自由积分账号再加
  ``op_credit_summary`` 的剩余；
- 相邻两轮余额差分：``期间消耗 = 期初余额 − 期末余额 + 期间发放量``，
  精度 = 轮询间隔（约 10 分钟）；**状态不同或间隔 > 1 小时的相邻快照不参与差分**
  （否则会把断档期间的差额误记成消耗）；
- 额度包身份 ``mm:<grantedAtMs>:<creditType>``（官方不给独立 ID），
  发放记录要收全部额度包（含已用光的）——签到额度往往当天就用完。
"""
from __future__ import annotations

import time
from datetime import datetime, timezone, timedelta

import httpx

from . import pool

_DETAILS_PATH = "/minimax-cloud/api/v1/credit/details"
_MEMBERSHIP_PATH = "/matrix/api/v1/commerce/get_membership_info"
AGENT_HOST_CN = "https://agent.minimax.cn"
AGENT_HOST_GLOBAL = "https://agent.minimax.io"
_CST = timezone(timedelta(hours=8))

# 核心在 on_load 时通过 ctx.db 注入的连接池（PLUGIN_SPEC：插件用 ctx 提供的能力，不额外 core import）
_DB = None


def set_db(db) -> None:
    """由插件 on_load 注入 ctx.db（核心 db 对象）。"""
    global _DB
    _DB = db



def _host(site: bool = False) -> str:
    return AGENT_HOST_GLOBAL if site else AGENT_HOST_CN


def _iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


async def _details(client: httpx.AsyncClient, token: str, host: str) -> dict:
    resp = await client.get(
        f"{host}{_DETAILS_PATH}",
        params={"page_number": 1, "page_size": 100},
        headers={"authorization": f"Bearer {token}", "accept": "application/json"},
    )
    resp.raise_for_status()
    return resp.json() if resp.content else {}


async def _membership(client: httpx.AsyncClient, token: str, host: str) -> dict:
    resp = await client.post(
        f"{host}{_MEMBERSHIP_PATH}",
        headers={"authorization": f"Bearer {token}", "accept": "application/json",
                 "content-type": "application/json"},
        content=b"{}",
    )
    resp.raise_for_status()
    return resp.json() if resp.content else {}


def _num(value, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _lot_id(entry: dict) -> str:
    """额度包身份：官方无独立 ID，用「发放时间 + 类型」。（与旧版口径一致）"""
    return f"mm:{int(_num(entry.get('granted_at_ms')))}:{entry.get('credit_type') or 0}"


async def collect_balances() -> dict:
    """余额快照：balance / nearestExpiryMs / status + 到期额度包 + 发放记录。"""
    balances: list[dict] = []
    lots: list[dict] = []
    granted: list[dict] = []
    errors: list[str] = []
    host = _host(False)

    async with httpx.AsyncClient(timeout=30.0) as client:
        for acc in pool.accounts():
            label = str(acc.get("label") or "MiniMax")
            cred = acc.get("credential") or {}
            token = str(cred.get("accessToken") or "")
            if not token:
                continue
            # ── 额度包账本 ────────────────────────────────────────────
            try:
                detail = await _details(client, token, host)
            except Exception as exc:
                errors.append(f"MiniMax余额/{label}: {str(exc)[:80]}")
                continue
            mm_remain = 0.0
            mm_expire = 0
            for e in (detail.get("details") or []):
                if not isinstance(e, dict):
                    continue
                granted_amount = _num(e.get("granted_amount"))
                remain = _num(e.get("remaining_amount"))
                granted_ms = int(_num(e.get("granted_at_ms")))
                expire_ms = int(_num(e.get("expire_at_ms")))
                lot_id = _lot_id(e)
                if granted_amount > 0:
                    granted.append({"platform": "MiniMax", "account": label, "lotId": lot_id,
                                    "grantedAtMs": granted_ms, "granted": granted_amount,
                                    "label": "签到额度"})
                if remain <= 0:
                    continue
                mm_remain += remain
                if expire_ms and (mm_expire == 0 or expire_ms < mm_expire):
                    mm_expire = expire_ms
                lots.append({"platform": "MiniMax", "account": label,
                             "grantedAtMs": granted_ms, "expireAtMs": expire_ms,
                             "amount": remain, "label": "签到额度"})
            if mm_remain > 0:
                balances.append({"platform": "MiniMax", "account": label, "accountId": acc.get("id") or "",
                                 "balance": round(mm_remain, 4),
                                 "nearestExpiryMs": mm_expire, "status": "token-plan"})

            # ── 自由积分（非 token plan 账号）──────────────────────────
            try:
                member = await _membership(client, token, host)
                is_token_plan = member.get("has_token_plan") is True or (
                    member.get("subscription_type") and member.get("subscription_type") != "none")
                if not is_token_plan:
                    summary = member.get("op_credit_summary") or {}
                    free = _num(summary.get("free_remaining_amount"))
                    purchased = _num(summary.get("purchased_remaining_amount"))
                    balances.append({"platform": "MiniMax", "account": label, "accountId": acc.get("id") or "",
                                     "balance": round(free + purchased, 4),
                                     "nearestExpiryMs": 0, "status": "free-credits"})
            except Exception as exc:
                errors.append(f"MiniMax余额/{label}: {str(exc)[:80]}")

    return {"balances": balances, "expireLots": lots, "grantedLots": granted, "errors": errors}


def _parse_ms(value) -> int | None:
    try:
        return int(datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp() * 1000)
    except Exception:
        return None


def derive_usage_rows(db, only_date: str | None = None) -> list[dict]:
    """由 balances 的相邻快照推导 MiniMax 的消耗行（插件自持，与旧版 Node 同口径）。

    期间消耗 = 期初余额 − 期末余额 + 期间发放量；精度 = 轮询间隔（约 10 分钟）。

    保护（都是踩过的坑）：

    - 相邻快照 status 不同（如 token-plan ↔ free-credits，重新登录后）不可比，跳过；
    - 相邻快照间隔 > 1 小时（断档，或账号曾被 401 剔除）不可比，跳过；
    - 期间发放量取 granted_lots 里落在 (t0, t1] 的额度包之和；
    - only_date 给定时只保留该日期的行。
    """
    rows = db.query(
        "SELECT account, poll_at, balance, status FROM balances "
        "WHERE platform='MiniMax' ORDER BY poll_at")
    if not rows:
        return []

    seq: dict[str, list[dict]] = {}
    for r in rows:
        seq.setdefault(str(r.get("account") or ""), []).append(r)

    grants: dict[str, list[tuple[int, float]]] = {}
    try:
        g_rows = db.query(
            "SELECT account, granted_at_ms, granted FROM granted_lots WHERE platform='MiniMax'")
    except Exception:
        g_rows = []
    for g in g_rows or []:
        try:
            ms = int(g.get("granted_at_ms") or 0)
            amt = float(g.get("granted") or 0)
        except (TypeError, ValueError):
            continue
        if ms:
            grants.setdefault(str(g.get("account") or ""), []).append((ms, amt))

    out: list[dict] = []
    for acct, lst in seq.items():
        gl = grants.get(acct, [])
        for i in range(1, len(lst)):
            prev, cur = lst[i - 1], lst[i]
            t0 = _parse_ms(prev.get("poll_at"))
            t1 = _parse_ms(cur.get("poll_at"))
            if not t0 or not t1 or t1 <= t0:
                continue
            if str(prev.get("status") or "") != str(cur.get("status") or ""):
                continue
            if t1 - t0 > 60 * 60 * 1000:
                continue
            try:
                b0 = float(prev.get("balance") or 0)
                b1 = float(cur.get("balance") or 0)
            except (TypeError, ValueError):
                continue
            gain = sum(amt for ms, amt in gl if t0 < ms <= t1)
            delta = b0 - b1 + gain
            if delta <= 0.005:
                continue
            dt = datetime.fromtimestamp(t1 / 1000, tz=timezone.utc).astimezone(_CST)
            date = dt.strftime("%Y-%m-%d")
            if only_date and date != only_date:
                continue
            out.append({
                "platform": "MiniMax", "account": acct, "accountId": "",
                "ts": t1 / 1000.0, "date": date, "hour": dt.hour,
                "credit": round(delta, 4), "model": "",
                "session": f"mm-acct-{acct}@{date}#{t1}",
                "client": "官方余额差分",
            })
    return out


async def collect_usage(days: int = 30) -> dict:
    """用量：MiniMax 官方只给额度包级累计消耗（不分日期），用余额差分推导。

    插件的 ``collect_balances`` 先写入本轮 balances / granted_lots，
    核心再调 ``collect_usage``，所以这里读到的就是刚写入的快照。
    """
    dbo = _DB  # 由 on_load 经 ctx.db 注入（PLUGIN_SPEC：插件不额外 core import 白名单外模块）
    if dbo is None:
        return {"rows": [], "errors": ["db 不可用，无法推导余额差分"]}

    today = datetime.now(_CST).strftime("%Y-%m-%d")
    try:
        rows = derive_usage_rows(dbo, today)
    except Exception as exc:
        return {"rows": [], "errors": [f"MiniMax差分: {str(exc)[:120]}"]}
    return {"rows": rows, "errors": []}


async def fetch_models() -> dict:
    """官方模型目录：``GET https://agent.minimax.cn/mavis/api/v1/models``。

    返回该账号可用的模型：name / 上下文与输出上限 / 输入模态 / 推理与工具能力 /
    effort 档位。控制台「模型与路由」里的 MiniMax 绑定可以据此更新
    contextWindow / maxTokens / input / reasoning。
    """
    host = _host(False)
    last_error = ""
    async with httpx.AsyncClient(timeout=20.0) as client:
        for acc in pool.accounts():
            cred = acc.get("credential") or {}
            token = str(cred.get("accessToken") or "")
            if not token:
                continue
            try:
                resp = await client.get(
                    f"{host}/mavis/api/v1/models",
                    headers={"authorization": f"Bearer {token}", "accept": "application/json"})
                if resp.status_code in (401, 403):
                    last_error = f"HTTP {resp.status_code}"
                    continue
                if resp.status_code != 200:
                    last_error = f"HTTP {resp.status_code}"
                    continue
                data = resp.json()
                out: dict[str, dict] = {}
                for pr in (data.get("providers") or []):
                    cfg = pr.get("config") or {}
                    for key, spec in (cfg.get("models") or {}).items():
                        if not isinstance(spec, dict):
                            continue
                        limit = spec.get("limit") or {}
                        modalities = spec.get("modalities") or {}
                        out[str(key)] = {
                            "id": str(key),
                            "name": str(spec.get("name") or key),
                            "contextWindow": int(limit.get("context") or 0),
                            "maxTokens": int(limit.get("output") or 0),
                            "input": list(modalities.get("input") or []),
                            "output": list(modalities.get("output") or []),
                            "tools": spec.get("tool_call") is True,
                            "reasoning": spec.get("reasoning") is True,
                            "attachment": spec.get("attachment") is True,
                            "effortOptions": list(spec.get("effort_options") or []),
                            "defaultEffort": spec.get("default_effort") or "",
                        }
                if out:
                    return {"ok": True, "models": out, "count": len(out)}
            except Exception as exc:
                last_error = str(exc)[:120]
    return {"ok": False, "models": {}, "count": 0, "error": last_error or "没有可用的 MiniMax 凭据"}


async def fetch_minimax_rates() -> dict:
    """实时费率：MiniMax 没有公开的 creditMultiplier 端点。

    官方计费口径（platform.minimax.cn/docs 价格页）：按 token 计费，
    M3.1-Flash 输入 1.00 元/M、缓存读 0.10 元/M、输出 4.00 元/M。
    取「输入单价」作为 1.0 的基准倍率（与 WorkBuddy/Trae 的 creditMultiplier 同口径：
    1 = 该平台的新输入 token 单价）。
    """
    return {"ok": True, "rates": {}, "reasoning": {},
            "note": "MiniMax 官方无倍率接口；按 token 单价计费（输入 1.00 / 缓存读 0.10 / 输出 4.00 元每百万）"}
