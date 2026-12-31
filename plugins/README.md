# 后端插件目录（PLUGIN_DIR）

本目录挂载到后端容器 `/app/plugins/py`（只读），插件热插拔加载，无需重启后端容器。

**Python 是唯一后端插件运行时**：`plugins/py/*.py` 是全部插件入口；前端 UI 插件在 `plugins/ui/*.js`（浏览器端运行）。

- 后端入口：`plugins/py/<id>.py` → `plugin = { id, name, version, apiVersion: 1, description, capabilities, ui?, configSchema?, on_load }`（或 `apply`）。
- `ctx` 实际注入：`register_route` / `registerRoute`、`register_provider`、`provider_hub`、`logger`、`config`、`cache`、`db`、`auth`、`store`、`rbac`、`platform`、`app_services`、`effect`、`on`。
- 前端 UI 插件：`plugins/ui/<id>.js` 导出 `mount(root, ctx)`，由 `GET /api/ui/plugins` 清单动态加载。
- **身份边界（强制）**：向上游供应商发送请求时附带/赋予身份的逻辑（请求头、设备标识、签名、query 身份参数、Cookie）一律在对应供应商插件 `*Impl/identity.py`（或 `headers.py` / `direct.py`）中实现；核心 `backend_py/app` 不含 `device.py`、不提供跨平台身份接口。

完整规范见 [docs/PLUGIN_SPEC.md](../docs/PLUGIN_SPEC.md)，核心/插件边界见 [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)，接口归属见 [API_CONTRACT.md](../API_CONTRACT.md)。

| 文件 | id | 说明 |
|---|---|---|
| `py/framework.py` | `framework-status` | 框架可热插拔状态示例 |
| `py/provider_registry.py` | `provider-registry` | 上游模型供应商注册中心 |
| `py/monitor.py` | `monitor` | 转发流量实时监控快照 |
| `py/analytics.py` | `analytics` | Token 与积分统计 |
| `py/user_management.py` | `user-management` | 多用户与虚拟 Key 管理 |
| `py/relay.py` | `relay` | 模型网关转发状态 |
| `py/hello_ui.py` | `hello-ui` | 示例插件页（含前端 UI 声明） |
| `py/availability.py` | `availability` | 可用性列表（含前端 UI 模块） |
| `py/account_rotation.py` | `account-rotation` | 账号轮换策略与运行态（向 `rotation_hub` 注册） |
| `py/workbuddy.py` + `workbuddy_impl/` | `workbuddy` | WorkBuddy 供应商插件（`headers.py` 为统一出站身份服务） |
| `py/trae.py` + `trae_impl/` | `trae` | Trae 供应商插件（`identity.py` 为统一身份链与请求头服务） |
| `py/minimax.py` + `minimax_impl/` | `minimax` | MiniMax 供应商插件（`identity.py` 为 headers/query/签名服务） |
| `py/deepseek_web.py` + `deepseek_web_impl/` | `deepseek-web` | DeepSeek web端供应商插件（`direct.py` 为鉴权头与 `x-device-id` 入口） |
