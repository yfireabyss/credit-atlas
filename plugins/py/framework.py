"""后端框架示例插件（Python 契约 v1）。

证明业务能力可由独立插件文件热插拔，无需改动后端核心入口。
"""

from datetime import datetime, timezone


def _get(ctx, key, default=None):
    if isinstance(ctx, dict):
        return ctx.get(key, default)
    return getattr(ctx, key, default)


def on_load(ctx):
    register_route = _get(ctx, "register_route")
    logger = _get(ctx, "logger")
    if callable(logger):
        logger.info("plugin framework-status loaded")

    def handler(request):
        return {
            "ok": True,
            "plugin": "framework-status",
            "loadedAt": datetime.now(timezone.utc).isoformat(),
            "capabilities": ["status"],
            "note": "由 PLUGIN_DIR 热插拔加载，无需重启后端容器",
        }

    if callable(register_route):
        register_route("GET", "/api/plugins/framework-status", handler)
    return handler


plugin = {
    "id": "framework-status",
    "name": "框架状态插件",
    "version": "1.0.0",
    "apiVersion": 1,
    "description": "演示插件式后端的可热插拔状态能力",
    "capabilities": ["status"],
    "configSchema": {
        "type": "object",
        "properties": {"note": {"type": "string", "description": "自定义状态说明"}},
        "additionalProperties": False,
    },
    "on_load": on_load,
}
