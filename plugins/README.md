# 后端插件目录（PLUGIN_DIR）

本目录挂载到后端容器 `/app/plugins/py`（只读 bind mount），**插件热插拔加载，无需重启后端容器**：每个 worker 每 2～10 秒检测一次文件指纹，变化即自动热加载并重挂路由；也可 `POST /api/hot-reload/apply` 立即应用。

**Python 是唯一后端插件运行时**：`plugins/py/*.py` 是全部插件入口；前端 UI 插件在 `plugins/ui/*.js`（浏览器端运行）。

- 后端入口：`plugins/py/<id>.py` → `plugin = { id, name, version, apiVersion: 1, description, capabilities, ui?, configSchema?, on_load }`（或 `apply`）。
- `ctx` 实际注入：`register_route` / `registerRoute`、`register_provider`、`provider_hub`、`logger`、`config`、`cache`、`db`、`auth`、`store`、`rbac`、`platform`、`app_services`、`effect`、`on`。
- 前端 UI 插件：`plugins/ui/<id>.js` 导出 `mount(root, ctx)`，由 `GET /api/ui/plugins` 清单动态加载。

## 强制边界

1. **身份边界**：向上游供应商发送请求时附带/赋予身份的逻辑（请求头、设备标识、签名、query 身份参数、Cookie）一律在对应供应商插件的唯一身份服务中实现——`workbuddy_impl/headers.py`、`trae_impl/identity.py`、`minimax_impl/identity.py`、`deepseek_web_impl/direct.py`。核心 `backend_py/app` 不含 `device.py`、不提供跨平台身份接口。
2. **单一路径**：同一平台的插件内其它模块（`direct.py`、`probe.py`、`collect.py`、`checkin.py`、`login.py`、`refresh.py`）一律调用该平台的身份服务取请求头，**不得就地拼头，也不得另建第二条身份派生路径**（禁止 `device_id_of(...) or uid` 这类兜底派生）。
3. **核心模块白名单**：插件只能通过 `*_impl/_core.py::core(name)` 访问 `platform_state`、`accounts`、`gateway`、`account_login`、`config`、`error_log`、`data_paths`、`token_store`、`availability` 这几个核心模块；`core()` 不含 `device`。
4. **失败粒度归核心**：插件只回传上游原始错误文本，不自己判断账号级还是模型级，也不自己写 `accountAvailability`。
5. **不自起定时器**：插件不判断续期/签到窗口、不按账号池轮换、不跨账号重试。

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
| `py/workbuddy.py` + `workbuddy_impl/` | `workbuddy` | WorkBuddy 供应商插件（`headers.py` 为统一出站身份服务；`free_quota.py` 管 24h 免费窗口） |
| `py/trae.py` + `trae_impl/` | `trae` | Trae 供应商插件（`identity.py` 为统一身份链与请求头服务） |
| `py/minimax.py` + `minimax_impl/` | `minimax` | MiniMax 供应商插件（`identity.py` 为 headers/query/签名服务） |
| `py/deepseek_web.py` + `deepseek_web_impl/` | `deepseek-web` | DeepSeek web端供应商插件（`direct.py` 为鉴权头与 `x-device-id` 入口） |

示例：`py/hello_ui.py` + `ui/hello-ui.js`（后端路由 `GET /api/plugins/hello-ui` + 前端页面「示例插件页」）。
