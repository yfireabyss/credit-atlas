"""Token 与积分统计、余额账本、SSE 监控快照。"""
from __future__ import annotations
import time
from .db import db

def dashboard() -> dict:
    day = time.strftime("%Y-%m-%d", time.gmtime())
    today = db.one("SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens, COALESCE(SUM(credit),0) AS credit FROM requests WHERE created_at LIKE %s", (day + "%",)) or {}
    total = db.one("SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens FROM `usage`") or {}
    return {"today": today, "total": total, "platforms": platform_distribution(), "updatedAt": int(time.time()*1000)}

def platform_distribution() -> list[dict]:
    return db.query("SELECT platform, COUNT(*) AS rows, COALESCE(SUM(credit),0) AS credit FROM credits_detail GROUP BY platform ORDER BY credit DESC LIMIT 20")

def usage_query(group: str = "day", limit: int = 200, platform: str = "", from_ts: str = "", to_ts: str = "") -> list[dict]:
    groups = {"day":"date","hour":"hour","hourPlatform":"hour","halfHourPlatform":"hour","minutePlatform":"hour","week":"date","session":"session","model":"model","account":"account"}
    col = groups.get(group, "date")
    where, args = [], []
    if platform: where.append("platform=%s"); args.append(platform)
    if from_ts: where.append("date>=%s"); args.append(from_ts[:10])
    if to_ts: where.append("date<=%s"); args.append(to_ts[:10])
    w = (" WHERE " + " AND ".join(where)) if where else ""
    return db.query(f"SELECT {col} AS bucket, COUNT(*) AS calls, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens, SUM(credit) AS credit FROM credits_detail{w} GROUP BY {col} ORDER BY {col} DESC LIMIT %s", (*args, max(1, min(2000, int(limit)))))

def balances() -> list[dict]:
    return db.query("SELECT b.* FROM balances b JOIN (SELECT platform,account,MAX(poll_at) mx FROM balances GROUP BY platform,account) x ON b.platform=x.platform AND b.account=x.account AND b.poll_at=x.mx")

def credits_detail(limit: int = 200, platform: str = "", month: str = "", account_id: str = "") -> dict:
    where, args = [], []
    if platform: where.append("platform=%s"); args.append(platform)
    if month: where.append("month=%s"); args.append(month)
    if account_id: where.append("account_id=%s"); args.append(account_id)
    w = (" WHERE " + " AND ".join(where)) if where else ""
    rows = db.query(f"SELECT * FROM credits_detail{w} ORDER BY fetched_at_ms DESC LIMIT %s", (*args, max(1, min(2000, int(limit)))))
    total = db.one(f"SELECT COALESCE(SUM(credit),0) AS total FROM credits_detail{w}", tuple(args)) or {"total": 0}
    return {"rows": rows, "total": len(rows), "totalCredit": total["total"]}

def expiring(days: int = 7) -> list[dict]:
    end = int(time.time()*1000) + max(1, int(days))*86400000
    return db.query("SELECT * FROM expire_lots WHERE expire_at_ms IS NOT NULL AND expire_at_ms<=%s ORDER BY expire_at_ms", (end,))

def monitor_snapshot() -> dict:
    recent = db.query("SELECT id,provider,model,status,latency_ms,input_tokens,output_tokens,owner,created_at FROM requests ORDER BY id DESC LIMIT 12")
    return {"ts": int(time.time()*1000), "windowSec": 60, "callsPerMin": len(recent),
            "inputTokensPerMin": sum(int(r.get("input_tokens") or 0) for r in recent),
            "outputTokensPerMin": sum(int(r.get("output_tokens") or 0) for r in recent),
            "creditPerMin": 0, "pendingBillCount": 0, "onlineAccounts": 0, "onlineKeys": 0, "recent": recent}
