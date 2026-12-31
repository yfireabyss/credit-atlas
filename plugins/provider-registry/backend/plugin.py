"""上游模型供应商注册中心插件（Python 契约 v1）。"""


def _get(ctx, key, default=None):
    if isinstance(ctx, dict):
        return ctx.get(key, default)
    return getattr(ctx, key, default)


def _safe_one(db, sql, args=None):
    if db is None:
        return None
    try:
        if hasattr(db, "one"):
            return db.one(sql, args)
        if hasattr(db, "query"):
            rows = db.query(sql, args)
            return rows[0] if rows else None
    except Exception:
        return None
    return None


def on_load(ctx):
    register_route = _get(ctx, "register_route")
    db = _get(ctx, "db")
    config = _get(ctx, "config") or {}

    def handler(request):
        row = _safe_one(db, "SELECT COUNT(*) AS n FROM providers")
        return {
            "ok": True,
            "plugin": "provider-registry",
            "providers": [
                {"id": pid, "name": name, "enabled": True, "capabilities": ["login", "collectUsage", "collectBalances", "checkin"]}
                for pid, name in (config.get("providers") or [
                    ("workbuddy", "WorkBuddy"),
                    ("trae", "Trae"),
                    ("minimax", "MiniMax"),
                    ("custom", "自定义供应商"),
                ])
            ],
            "accounts": int((row or {}).get("n") or 0),
        }

    if callable(register_route):
        register_route("GET", "/api/plugins/provider-registry", handler)
    return handler


plugin = {
    "id": "provider-registry",
    "name": "上游模型供应商插件",
    "version": "1.0.0",
    "apiVersion": 1,
    "description": "管理 WorkBuddy / Trae / MiniMax 与自定义供应商插件的授权、账号、采集与点击签到",
    "capabilities": ["providers", "accounts", "login"],
    "configSchema": {
        "type": "object",
        "properties": {"providers": {"type": "array", "items": {"type": "array"}}},
    },
    "on_load": on_load,
}
