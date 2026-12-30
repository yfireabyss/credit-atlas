"""多用户管理插件（Python 契约 v1）。"""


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


def _safe_all(db, sql):
    if db is None:
        return []
    try:
        if hasattr(db, "query"):
            return list(db.query(sql) or [])
    except Exception:
        return []
    return []


def on_load(ctx):
    register_route = _get(ctx, "register_route")
    db = _get(ctx, "db")

    def handler(request):
        users = _safe_all(db, "SELECT role FROM users")
        key_row = _safe_one(db, "SELECT COUNT(*) AS n FROM virtual_keys")
        return {
            "ok": True,
            "plugin": "user-management",
            "userCount": int(_safe_one(db, "SELECT COUNT(*) AS n FROM users").get("n") or 0),
            "roles": sorted({str(u.get("role")) for u in users if u.get("role")}),
            "keys": int(key_row.get("n") or 0),
        }

    if callable(register_route):
        register_route("GET", "/api/plugins/user-management", handler)
    return handler


plugin = {
    "id": "user-management",
    "name": "多用户管理插件",
    "version": "1.0.0",
    "apiVersion": 1,
    "description": "超级管理员/普通管理员/普通用户、allowWebLogin、API Key 与系统积分",
    "capabilities": ["users", "roles", "apikeys", "credits"],
    "on_load": on_load,
}
