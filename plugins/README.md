# 后端插件目录（PLUGIN_DIR）

本目录挂载到后端容器 `/app/plugins`（只读），插件热插拔加载，无需重启后端容器。

**Python 是唯一后端插件运行时**：`plugins/py/*.py` 是全部插件入口；旧版 Node 后端插件源码（`plugins/*.js`）已随 Node 栈一起删除，不再保留。前端 UI 插件仍在 `plugins/ui/*.js`（浏览器端运行）。

- Python 插件入口：`plugins/py/<id>.py`，模块导出 `plugin = { id, name, version, apiVersion: 1, description, capabilities, ui?, configSchema?, on_load }`（或 `apply`）。
- Python 契约：`ctx` 提供 `register_route(method, path, handler)`、`db`、`logger`、`config`；`handler(request)` 返回 dict（自动 JSON 响应）。`ctx` 同时兼容 dict 与对象属性访问。
- 前端 UI 插件：`plugins/ui/<id>.js`，导出 `mount(root, ctx)`；由控制台按 `GET /api/ui/plugins` 清单动态加载。
- 完整规范：[docs/PLUGIN_SPEC.md](../docs/PLUGIN_SPEC.md)
- 接口规范：[docs/API_SPEC.md](../docs/API_SPEC.md)、[docs/openapi.yaml](../docs/openapi.yaml)

Python 插件清单（每个均注册 `GET /api/plugins/<id>`）：

| 文件 | id | 说明 |
|---|---|---|
| `py/framework.py` | `framework-status` | 框架可热插拔状态示例 |
| `py/provider_registry.py` | `provider-registry` | 上游模型供应商注册中心 |
| `py/monitor.py` | `monitor` | 转发流量实时监控快照 |
| `py/analytics.py` | `analytics` | Token 与积分统计 |
| `py/user_management.py` | `user-management` | 多用户与虚拟 Key 管理 |
| `py/relay.py` | `relay` | 模型网关转发 |
| `py/hello_ui.py` | `hello-ui` | 示例插件页（含前端 UI 声明） |
| `py/deepseek_web.py` | `deepseek-web` | DeepSeek web端供应商插件（provider 能力） |
| `py/workbuddy.py` | `workbuddy` | WorkBuddy 供应商插件：账号池摘要 / 免费配额 / 直连（provider 能力） |

示例：`py/hello_ui.py` + `ui/hello-ui.js`（后端路由 `GET /api/plugins/hello-ui` + 前端页面「示例插件页」）。
