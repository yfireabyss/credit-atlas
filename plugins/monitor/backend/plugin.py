"""转发流量实时监控插件（Python 契约 v1）。"""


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


def on_load(ctx):
    register_route = _get(ctx, "register_route")
    db = _get(ctx, "db")

    def handler(request):
        totals = _safe_one(
            db,
            "SELECT COUNT(*) AS requests, "
            "COALESCE(SUM(input_tokens),0) AS inputTokens, "
            "COALESCE(SUM(output_tokens),0) AS outputTokens, "
            "COALESCE(SUM(credit),0) AS credit FROM requests",
        )
        return {"ok": True, "plugin": "monitor", "totals": totals, "stream": "/api/monitor/stream"}

    if callable(register_route):
        register_route("GET", "/api/plugins/monitor", handler)
    return handler


plugin = {
    "id": "monitor",
    "name": "转发流量监控插件",
    "version": "1.0.0",
    "apiVersion": 1,
    "description": "近 60 秒调用量、Token/积分速率与最新请求流",
    "capabilities": ["traffic", "sse"],
    "on_load": on_load,
}
