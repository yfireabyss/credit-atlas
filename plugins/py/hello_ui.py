"""示例插件（Python 契约 v1）：后端路由 + 前端 UI 声明。"""

import time


def _get(ctx, key, default=None):
    if isinstance(ctx, dict):
        return ctx.get(key, default)
    return getattr(ctx, key, default)


def on_load(ctx):
    register_route = _get(ctx, "register_route")
    config = _get(ctx, "config") or {}

    def handler(request):
        return {
            "ok": True,
            "plugin": "hello-ui",
            "message": config.get("message", "来自后端插件热加载路由"),
            "ts": int(time.time() * 1000),
        }

    if callable(register_route):
        register_route("GET", "/api/plugins/hello-ui", handler)
    return handler


plugin = {
    "id": "hello-ui",
    "name": "示例插件页",
    "version": "1.0.0",
    "apiVersion": 1,
    "description": "演示前端热插拔：前端控制台通过 /api/ui/plugins 清单动态加载本插件页面，无需重建前端容器。",
    "capabilities": ["ui-demo", "status"],
    "ui": {
        "id": "hello-ui",
        "title": "示例插件页",
        "description": "后端 plugins/py/hello_ui.py + plugins/ui/hello-ui.js 组成一个可热插拔的完整插件。",
        "module": "/api/ui/plugins/hello-ui/module",
        "icon": "bolt",
    },
    "configSchema": {
        "type": "object",
        "properties": {"message": {"type": "string", "default": "来自后端插件热加载路由"}},
    },
    "on_load": on_load,
}

# hot-reload smoke 1798681575
