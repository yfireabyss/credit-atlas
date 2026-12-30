"""模型网关转发插件（Python 契约 v1）。"""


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
    config = _get(ctx, "config") or {}

    def handler(request):
        setting = _safe_one(db, "SELECT value FROM settings WHERE name='gatewayEnabled'")
        gateway_enabled = config.get("gatewayEnabled", setting.get("value") != "0" if setting else True)
        key_row = _safe_one(db, "SELECT COUNT(*) AS n FROM virtual_keys WHERE enabled=1 AND revoked_at IS NULL")
        return {
            "ok": True,
            "plugin": "relay",
            "gatewayEnabled": bool(gateway_enabled),
            "activeKeys": int(key_row.get("n") or 0),
            "endpoints": ["/v1/models", "/v1/chat/completions", "/v1/responses", "/v1/messages"],
        }

    if callable(register_route):
        register_route("GET", "/api/plugins/relay", handler)
    return handler


plugin = {
    "id": "relay",
    "name": "模型转发插件",
    "version": "1.0.0",
    "apiVersion": 1,
    "description": "虚拟 Key 鉴权、账号轮换、上游直连与多格式协议转换",
    "capabilities": ["relay", "virtual-keys", "routing"],
    "configSchema": {
        "type": "object",
        "properties": {"gatewayEnabled": {"type": "boolean", "default": True}},
    },
    "on_load": on_load,
}
