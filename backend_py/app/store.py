"""Token 与积分统计、余额账本、SSE 监控快照。"""
from __future__ import annotations
import time
from datetime import datetime, timedelta, timezone

from .db import db

_CST = timezone(timedelta(hours=8))
_PLATS = ["WorkBuddy", "Trae", "MiniMax"]


def _cst(dt_obj: datetime) -> str:
    return dt_obj.astimezone(_CST).strftime("%Y-%m-%d")


def _today() -> str:
    return time.strftime("%Y-%m-%d", time.gmtime(int(time.time()) + 8 * 3600))


def _day_rows(date: str, platform: str = "") -> list[dict]:
    """某天的按平台汇总（credits_detail 按 date 聚合）。"""
    if platform:
        return db.query(
            "SELECT platform, COALESCE(SUM(credit),0) AS credit, COALESCE(SUM(calls),0) AS calls "
            "FROM credits_detail WHERE date=%s AND platform=%s GROUP BY platform",
            (date, platform),
        )
    return db.query(
        "SELECT platform, COALESCE(SUM(credit),0) AS credit, COALESCE(SUM(calls),0) AS calls "
        "FROM credits_detail WHERE date=%s GROUP BY platform",
        (date,),
    )


def _sum_credit(rows: list[dict]) -> float:
    return sum(float(r.get("credit") or 0) for r in rows)


def _sum_calls(rows: list[dict]) -> int:
    return sum(int(r.get("calls") or 0) for r in rows)


def dashboard() -> dict:
    """用量总览：字段与前端 renderOverview / renderAnalytics 契约一致。"""
    now = datetime.now(_CST)
    today = now.strftime("%Y-%m-%d")
    yday = (now - timedelta(days=1)).strftime("%Y-%m-%d")

    day_rows = db.query(
        "SELECT platform, COALESCE(SUM(credit),0) AS credit, COALESCE(SUM(calls),0) AS calls "
        "FROM credits_detail WHERE date=%s GROUP BY platform", (today,))
    total = _sum_credit(day_rows)
    calls = _sum_calls(day_rows)

    y_rows = db.query(
        "SELECT platform, COALESCE(SUM(credit),0) AS credit, COALESCE(SUM(calls),0) AS calls "
        "FROM credits_detail WHERE date=%s GROUP BY platform", (yday,))
    y_total = _sum_credit(y_rows)
    y_calls = _sum_calls(y_rows)

    by_platform = [
        {"platform": p, "credit": round(sum(float(r["credit"]) for r in day_rows if r["platform"] == p), 2),
         "calls": sum(int(r["calls"]) for r in day_rows if r["platform"] == p)}
        for p in _PLATS
    ]

    # ---- 今日按小时 × 平台 ----
    by_hour = db.query(
        "SELECT hour, COALESCE(SUM(credit),0) AS credit, COALESCE(SUM(calls),0) AS calls "
        "FROM credits_detail WHERE date=%s GROUP BY hour ORDER BY hour", (today,))
    by_hour = [{"hour": int(r["hour"] or 0), "credit": round(float(r["credit"] or 0), 2),
                "calls": int(r["calls"] or 0)} for r in by_hour]

    by_hour_platform = db.query(
        "SELECT hour, platform, COALESCE(SUM(credit),0) AS credit FROM credits_detail "
        "WHERE date=%s GROUP BY hour, platform ORDER BY hour", (today,))
    by_hour_platform = [{"hour": int(r["hour"] or 0), "platform": r["platform"],
                         "credit": round(float(r["credit"] or 0), 2)} for r in by_hour_platform]

    # ---- 30 分钟桶：ts 是秒级时间戳，取分钟位判断前后半小时 ----
    hh: dict[tuple[int, int, str], dict] = {}
    for r in db.query(
            "SELECT hour, ts, platform, credit, calls FROM credits_detail WHERE date=%s", (today,)):
        ts = r.get("ts")
        minute = int((float(ts) % 3600) // 60) if ts else 0
        half = 1 if minute >= 30 else 0
        k = (int(r["hour"] or 0), half, r["platform"])
        cur = hh.setdefault(k, {"hour": int(r["hour"] or 0), "half": half, "platform": r["platform"],
                                 "credit": 0.0, "calls": 0})
        cur["credit"] += float(r.get("credit") or 0)
        cur["calls"] += int(r.get("calls") or 0)
    by_half_hour_platform = sorted(hh.values(), key=lambda x: (x["hour"], x["half"], x["platform"]))
    for x in by_half_hour_platform:
        x["credit"] = round(x["credit"], 2)

    by_model = db.query(
        "SELECT model, COALESCE(SUM(credit),0) AS credit, COALESCE(SUM(calls),0) AS calls "
        "FROM credits_detail WHERE date=%s GROUP BY model ORDER BY credit DESC LIMIT 20", (today,))
    by_model = [{"model": r["model"] or "", "credit": round(float(r["credit"] or 0), 2),
                 "calls": int(r["calls"] or 0)} for r in by_model]

    by_account = db.query(
        "SELECT platform, account, COALESCE(SUM(credit),0) AS credit, COALESCE(SUM(calls),0) AS calls "
        "FROM credits_detail WHERE date=%s GROUP BY platform, account ORDER BY credit DESC LIMIT 30", (today,))
    by_account = [{"key": f'{r["platform"]}/{r["account"]}', "credit": round(float(r["credit"] or 0), 2),
                   "calls": int(r["calls"] or 0)} for r in by_account]

    # ---- 今日 vs 昨日（分平台）----
    compare = []
    for p in _PLATS:
        t = sum(float(r["credit"]) for r in day_rows if r["platform"] == p)
        y = sum(float(r["credit"]) for r in y_rows if r["platform"] == p)
        compare.append({"platform": p, "today": round(t, 2), "yesterday": round(y, 2),
                        "diff": round(t - y, 2)})

    # ---- 今日 top sessions ----
    top_sessions = db.query(
        "SELECT platform, account, session, model, MAX(client) AS client, COALESCE(SUM(credit),0) AS credit, "
        "COALESCE(SUM(calls),0) AS calls, MAX(prompt) AS prompt, MIN(ts) AS first_ts, MAX(ts) AS last_ts "
        "FROM credits_detail WHERE date=%s GROUP BY platform, account, session, model "
        "ORDER BY credit DESC LIMIT 12", (today,))
    for s in top_sessions:
        s["credit"] = round(float(s.get("credit") or 0), 2)
        s["calls"] = int(s.get("calls") or 0)

    # ---- 近 30 天趋势（按天 × 平台 + 发放）----
    trend_days = 30
    start = (now - timedelta(days=trend_days - 1)).strftime("%Y-%m-%d")
    days = [(now - timedelta(days=i)).strftime("%Y-%m-%d") for i in range(trend_days - 1, -1, -1)]
    day_map = {}
    for r in db.query(
        "SELECT date, platform, COALESCE(SUM(credit),0) AS credit, COALESCE(SUM(calls),0) AS calls "
        "FROM credits_detail WHERE date>=%s GROUP BY date, platform", (start,)):
        day_map.setdefault(r["date"], {})[r["platform"]] = (float(r["credit"] or 0), int(r["calls"] or 0))

    g_from = int(time.time() * 1000) - 90 * 86400000
    granted = db.query(
        "SELECT platform, granted_at_ms, granted FROM granted_lots WHERE granted_at_ms>=%s", (g_from,))
    g_by_day = {}
    for r in granted:
        d = datetime.fromtimestamp(int(r["granted_at_ms"]) / 1000, _CST).strftime("%Y-%m-%d")
        cur = g_by_day.setdefault(d, {"WorkBuddy": 0.0, "Trae": 0.0, "total": 0.0})
        v = float(r.get("granted") or 0)
        cur[r["platform"]] = cur.get(r["platform"], 0) + v
        cur["total"] += v

    trend = []
    for d in days:
        rec = {"date": d, "WorkBuddy": 0.0, "Trae": 0.0, "total": 0.0, "calls": 0,
               "granted": 0.0, "gWorkBuddy": 0.0, "gTrae": 0.0}
        for p, (c, n) in day_map.get(d, {}).items():
            if p in rec:
                rec[p] = round(c, 2)
        rec["total"] = round(sum(day_map.get(d, {}).get(p, (0, 0))[0] for p in ["WorkBuddy", "Trae"]), 2)
        rec["calls"] = sum(v[1] for v in day_map.get(d, {}).values())
        g = g_by_day.get(d)
        if g:
            rec["granted"] = round(g["total"], 2)
            rec["gWorkBuddy"] = round(g.get("WorkBuddy", 0), 2)
            rec["gTrae"] = round(g.get("Trae", 0), 2)
        trend.append(rec)

    active_days = sum(1 for t in trend if t["total"] > 0)
    sum_trend = sum(t["total"] for t in trend)
    avg = sum_trend / active_days if active_days else 0
    peak = max(trend, key=lambda t: t["total"]) if trend else None

    # ---- 到期计划 ----
    lots = db.query(
        "SELECT platform, account, expire_at_ms, amount FROM expire_lots "
        "WHERE expire_at_ms IS NOT NULL AND expire_at_ms > %s ORDER BY expire_at_ms",
        (int(time.time() * 1000),))
    by_date = {}
    for l in lots:
        d = datetime.fromtimestamp(int(l["expire_at_ms"]) / 1000, _CST).strftime("%Y-%m-%d")
        cur = by_date.setdefault(d, {"date": d, "amount": 0.0, "count": 0, "platforms": {}})
        cur["amount"] += float(l.get("amount") or 0)
        cur["count"] += 1
        cur["platforms"][l["platform"]] = cur["platforms"].get(l["platform"], 0) + float(l.get("amount") or 0)
    expiry = sorted(by_date.values(), key=lambda x: x["date"])
    for x in expiry:
        x["amount"] = round(x["amount"], 2)
    expiry_total = round(sum(x["amount"] for x in expiry), 2)
    expiry_count = len(lots)

    # ---- 当日获取（发放）----
    day_start_ms = int(datetime.strptime(today, "%Y-%m-%d").replace(tzinfo=_CST).timestamp() * 1000)
    y_start_ms = day_start_ms - 86400000
    t_granted = db.query("SELECT platform, granted FROM granted_lots WHERE granted_at_ms>=%s AND granted_at_ms<%s",
                         (day_start_ms, day_start_ms + 86400000))
    y_granted = db.query("SELECT platform, granted FROM granted_lots WHERE granted_at_ms>=%s AND granted_at_ms<%s",
                         (y_start_ms, day_start_ms))
    gt = {}
    for r in t_granted:
        gt[r["platform"]] = gt.get(r["platform"], 0) + float(r.get("granted") or 0)
    gy = {}
    for r in y_granted:
        gy[r["platform"]] = gy.get(r["platform"], 0) + float(r.get("granted") or 0)

    acquire = []
    for p in _PLATS:
        acquire.append({
            "platform": p,
            "granted": round(gt.get(p, 0), 2),
            "grantedYesterday": round(gy.get(p, 0), 2),
            "consumed": round(sum(float(r["credit"]) for r in day_rows if r["platform"] == p), 2),
            "consumedYesterday": round(sum(float(r["credit"]) for r in y_rows if r["platform"] == p), 2),
        })
    granted_total = round(sum(a["granted"] for a in acquire), 2)

    # ---- 余额 ----
    bal_rows = balances()
    balance_total = round(sum(float(b.get("balance") or 0) for b in bal_rows), 2)
    balance_by_platform = {}
    for b in bal_rows:
        p = b.get("platform") or ""
        balance_by_platform[p] = round(balance_by_platform.get(p, 0) + float(b.get("balance") or 0), 2)
    balance_by_account = sorted(
        [{"platform": b.get("platform"), "account": b.get("account"),
          "balance": round(float(b.get("balance") or 0), 2)} for b in bal_rows],
        key=lambda x: -x["balance"])

    # ---- 加权/等效（无系数文件时给出空结构，不报错）----
    per_platform = {}
    weighted = None
    equivalent = None
    for p in ["WorkBuddy", "Trae"]:
        bal = balance_by_platform.get(p, 0) or 0
        burn = sum(float(t.get(p) or 0) for t in trend)
        active = sum(1 for t in trend if (t.get(p) or 0) > 0)
        daily = burn / active if active else 0
        per_platform[p] = {"balance": round(bal, 2), "dailyBurn": round(daily, 2),
                           "runwayDays": int(bal / daily) if daily > 0 else None,
                           "activeDays": active, "windowDays": trend_days}

    # 7 天内到期、仍有剩余额度的积分包
    now_ms = int(time.time() * 1000)
    cutoff = now_ms + 7 * 86400000
    exp_lots = db.query(
        "SELECT platform, account, expire_at_ms, amount FROM expire_lots "
        "WHERE expire_at_ms IS NOT NULL AND expire_at_ms > %s AND expire_at_ms <= %s AND amount > 0 "
        "ORDER BY expire_at_ms", (now_ms, cutoff))
    expiring_soon = len(exp_lots)
    expiring_amount = round(sum(float(x.get("amount") or 0) for x in exp_lots), 2)

    return {
        "date": today,
        "total": round(total, 2),
        "calls": calls,
        "yesterday": {"total": round(y_total, 2), "calls": y_calls},
        "byPlatform": by_platform,
        "byHour": by_hour,
        "byHourPlatform": by_hour_platform,
        "byHalfHourPlatform": by_half_hour_platform,
        "byModel": by_model,
        "byAccount": by_account,
        "compare": compare,
        "topSessions": top_sessions,
        "acquire": acquire,
        "grantedTotal": granted_total,
        "balanceByPlatform": balance_by_platform,
        "balanceByAccount": balance_by_account,
        "perPlatform": per_platform,
        "weighted": weighted,
        "equivalent": equivalent,
        "balanceTotal": balance_total,
        "accountCount": len(bal_rows),
        "expiry": expiry,
        "expiryTotal": expiry_total,
        "expiryCount": expiry_count,
        "trend": trend,
        "trendDays": trend_days,
        "activeDays": active_days,
        "avgPerActiveDay": round(avg, 2),
        "peakDay": {"date": peak["date"], "total": peak["total"]} if peak else None,
        "expiringSoon": expiring_soon,
        "expiringSoonAmount": expiring_amount,
        "lastPoll": None,
        "updatedAt": int(time.time() * 1000),
    }


def platform_distribution() -> list[dict]:
    return db.query(
        "SELECT platform, COUNT(*) AS n, COALESCE(SUM(credit),0) AS credit "
        "FROM credits_detail GROUP BY platform ORDER BY credit DESC LIMIT 20")


def usage_query(group: str = "day", limit: int = 200, platform: str = "", from_ts: str = "", to_ts: str = "") -> list[dict]:
    col_map = {
        "day": "`date`",
        "hour": "`hour`",
        "hourPlatform": "`hour`",
        "halfHourPlatform": "`hour`",
        "minutePlatform": "`hour`",
        "week": "`date`",
        "session": "`session`",
        "model": "`model`",
        "account": "`account`",
    }
    col = col_map.get(group, "`date`")
    where, args = [], []
    if platform:
        where.append("platform=%s")
        args.append(platform)
    if from_ts:
        where.append("date>=%s")
        args.append(from_ts[:10])
    if to_ts:
        where.append("date<=%s")
        args.append(to_ts[:10])
    w = (" WHERE " + " AND ".join(where)) if where else ""
    limit = max(1, min(2000, int(limit)))
    return db.query(
        f"SELECT {col} AS bucket, COUNT(*) AS calls, COALESCE(SUM(input_tokens),0) AS input_tokens, "
        f"COALESCE(SUM(output_tokens),0) AS output_tokens, COALESCE(SUM(credit),0) AS credit "
        f"FROM credits_detail{w} GROUP BY {col} ORDER BY {col} DESC LIMIT %s",
        (*args, limit),
    )


def balances() -> list[dict]:
    rows = db.query(
        "SELECT b.* FROM balances b JOIN (SELECT platform,account,MAX(poll_at) mx FROM balances "
        "GROUP BY platform,account) x ON b.platform=x.platform AND b.account=x.account AND b.poll_at=x.mx")
    return rows


def credits_detail(limit: int = 200, platform: str = "", month: str = "", account_id: str = "") -> dict:
    where, args = [], []
    if platform:
        where.append("platform=%s")
        args.append(platform)
    if month:
        where.append("month=%s")
        args.append(month)
    if account_id:
        where.append("account_id=%s")
        args.append(account_id)
    w = (" WHERE " + " AND ".join(where)) if where else ""
    limit = max(1, min(2000, int(limit)))
    rows = db.query(f"SELECT * FROM credits_detail{w} ORDER BY fetched_at_ms DESC LIMIT %s", (*args, limit))
    total = db.one(f"SELECT COALESCE(SUM(credit),0) AS total FROM credits_detail{w}", tuple(args)) or {"total": 0}
    return {"rows": rows, "total": len(rows), "totalCredit": total["total"] if total else 0}


def expiring(days: int = 7) -> list[dict]:
    end = int(time.time() * 1000) + max(1, int(days)) * 86400000
    now_ms = int(time.time() * 1000)
    lots = db.query(
        "SELECT platform, account, MIN(expire_at_ms) AS nearest_expiry_ms, SUM(amount) AS amount "
        "FROM expire_lots WHERE expire_at_ms > %s AND expire_at_ms <= %s AND amount > 0 "
        "GROUP BY platform, account ORDER BY nearest_expiry_ms", (now_ms, end))
    if not lots:
        return []
    bals = {f'{b.get("platform")}\u0000{b.get("account")}': b for b in balances()}
    out = []
    for lot in lots:
        key = f'{lot["platform"]}\u0000{lot["account"]}'
        b = bals.get(key) or {"platform": lot["platform"], "account": lot["account"],
                               "balance": float(lot.get("amount") or 0), "status": "ok"}
        item = dict(b)
        item["nearest_expiry_ms"] = lot["nearest_expiry_ms"]
        item["expiring_amount"] = float(lot.get("amount") or 0)
        out.append(item)
    return out


def monitor_snapshot() -> dict:
    recent = db.query(
        "SELECT id,provider,model,status,latency_ms,input_tokens,output_tokens,owner,created_at "
        "FROM requests ORDER BY id DESC LIMIT 12")
    return {"ts": int(time.time() * 1000), "windowSec": 60, "callsPerMin": len(recent),
            "inputTokensPerMin": sum(int(r.get("input_tokens") or 0) for r in recent),
            "outputTokensPerMin": sum(int(r.get("output_tokens") or 0) for r in recent),
            "creditPerMin": 0, "pendingBillCount": 0, "onlineAccounts": 0, "onlineKeys": 0,
            "recent": recent}
