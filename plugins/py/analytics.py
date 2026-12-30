"""Token 与积分统计插件（Python 契约 v1）。"""


def _get(ctx, key, default=None):
    if isinstance(ctx, dict):
        return ctx.get(key, default)
    return getattr(ctx, key, default)


def _safe_one(db, sql):
    if db is None:
        return {}
    try:
        if hasattr(db, "one"):
            return db.one(sql) or {}
        if hasattr(db, "query"):
            rows = db.query(sql)
            return rows[0] if rows else {}
    except Exception:
        return {}
    return {}


def _safe_all(db, sql, args=None):
    if db is None:
        return []
    try:
        if hasattr(db, "query"):
            return list(db.query(sql, args) or [])
        if hasattr(db, "one"):
            row = db.one(sql, args)
            return [row] if row else []
    except Exception:
        return []
    return []


def on_load(ctx):
    register_route = _get(ctx, "register_route")
    db = _get(ctx, "db")

    def handler(request):
        usage_rows = _safe_one(db, "SELECT COUNT(*) AS n FROM `usage`").get("n") or 0
        balances = len(_safe_all(db, "SELECT * FROM balances ORDER BY id DESC LIMIT 1000"))
        expiring = _safe_all(db, "SELECT * FROM credit_lots WHERE expires_at IS NOT NULL")
        return {
            "ok": True,
            "plugin": "analytics",
            "usageRows": int(usage_rows),
            "balances": balances,
            "expiring7d": len(expiring),
        }

    if callable(register_route):
        register_route("GET", "/api/plugins/analytics", handler)
    return handler


plugin = {
    "id": "analytics",
    "name": "Token 与积分统计插件",
    "version": "1.0.0",
    "apiVersion": 1,
    "description": "用量分析、余额账本、积分明细与到期统计",
    "capabilities": ["usage", "credits", "balances"],
    "on_load": on_load,
}
