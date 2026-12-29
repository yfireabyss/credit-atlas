# 后端插件目录（PLUGIN_DIR）

本目录挂载到后端容器 `/app/plugins`（只读），插件热插拔加载，无需重启后端容器。

- 后端插件入口：`plugins/<id>.js`，导出 `plugin = { id, name, version, apiVersion: 1, description, capabilities, ui?, onLoad(ctx) }`（或 `apply(ctx, config)`）。
- 前端 UI 插件：`plugins/ui/<id>.js`，导出 `mount(root, ctx)`；由控制台按 `GET /api/ui/plugins` 清单动态加载。
- 完整规范：[docs/PLUGIN_SPEC.md](../docs/PLUGIN_SPEC.md)
- 接口规范：[docs/API_SPEC.md](../docs/API_SPEC.md)、[docs/openapi.yaml](../docs/openapi.yaml)

示例：`hello-ui.js` + `ui/hello-ui.js`（后端路由 `GET /api/plugins/hello-ui` + 前端页面「示例插件页」）。
