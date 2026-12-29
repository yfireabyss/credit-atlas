# Credit Atlas 前后端 API 契约（v1）

> 详细接口字段/错误码/示例见 [docs/API_SPEC.md](docs/API_SPEC.md) 与 [docs/openapi.yaml](docs/openapi.yaml)；插件开发规范见 [docs/PLUGIN_SPEC.md](docs/PLUGIN_SPEC.md)。

前后端完全分离，前端容器只提供静态页面（`credit-pool-service-frontend`），全部数据经 HTTP API 与后端容器（`credit-pool-service-mcp`）交换；数据库容器（`credit-pool-service-mysql`）只由后端访问。

## 基础约定
- Base URL：浏览器侧使用同源相对路径（前端容器在 `http://<host>:18080` 反代 `/api`、`/v1` 到后端 `credit-pool-service-mcp:3100`）；直接调用后端为 `http://<host>:3100`。容器间用 Compose 服务名 DNS（`mysql:3306`、`http://credit-pool-service-mcp:3100`），不硬编码容器 IP。
- 鉴权：`Authorization: Bearer <JWT>`（15 分钟短效）；`ct_refresh` HttpOnly Cookie 单次轮换；跨域时 `Access-Control-Allow-Credentials: true` + `SameSite=None; Secure`。
- 统一响应：成功返回 JSON 对象或 `{ data: [...] }`；失败返回 `{ error: "..." }`。
- 流式：`GET /api/monitor/stream?token=<JWT>` 为 `text/event-stream`，1.5 秒一帧。

## API 分组（按插件归属）

| 分组 | 前缀 | 归属插件/模块 | 示例 |
|---|---|---|---|
| 认证与安全 | `/api/login`, `/api/auth/*`, `/api/me`, `/api/security/*` | security 插件 | `POST /api/login`, `POST /api/auth/refresh`, `GET /api/security/status` |
| 用户与计费 | `/api/users`, `/api/usage/apiconnections`, `/api/me/keys` | user/billing 插件 | `GET /api/users`, `GET /api/usage/apiconnections` |
| 供应商与账号 | `/api/platform/providers`, `/api/platform/accounts*`, `/api/platform/account-login/*` | provider-registry 插件 | `POST /api/platform/account-login/start`, `GET /api/platform/accounts` |
| 采集与统计 | `/api/dashboard`, `/api/query`, `/api/balances`, `/api/credits/detail`, `/api/expiring` | analytics 插件 | `GET /api/dashboard`, `GET /api/query?group=day` |
| 实时监控 | `/api/monitor/stream` | monitor 插件 | SSE 实时流 |
| 网关 | `/v1/models`, `/v1/chat/completions`, `/v1/responses`, `/v1/messages` | relay 插件（虚拟 Key） | `POST /v1/chat/completions` |
| 热加载与插件 | `/api/hot-reload/*`, `/api/plugins`, `/api/plugins/*` | framework | `POST /api/hot-reload/apply`, `GET /api/plugins/framework-status` |

## 同步开发流程
1. 前后端先以本契约为唯一接口标准，可并行开发。
2. 前端页面改动：直接改仓库根 `lib/console.js` → 该目录以只读卷挂载到 `credit-pool-service-frontend`，前端按文件 mtime 动态加载新页面，无需重建镜像或重启容器。控制台唯一入口是 `18080`；`3100` 根路径 302 跳转到前端，只提供 API 与网关。
3. 后端插件改动：放入 `plugins/` → `/api/hot-reload/apply` 在线生效，后端容器零重启。
4. 后端核心框架升级：`docker compose up -d --build credit-pool-service-mcp`（滚动发布，MySQL 数据不动）。
