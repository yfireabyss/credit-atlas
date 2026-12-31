# Credit Atlas 前后端 API 契约（最新架构）

> 权威边界见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 与 [`docs/PLUGIN_SPEC.md`](docs/PLUGIN_SPEC.md)；字段与错误码见 [`docs/API_SPEC.md`](docs/API_SPEC.md)、[`docs/API.md`](docs/API.md)。
>
> 本文所列路由均为源码实读结果：核心 262 条 `@router.*`、插件 50 条 `register_route`。

前后端完全分离：前端容器 `credit-atlas-mcp（3100 单端口统一提供前端与 API）` 只提供 `frontend/index.html（拆分为 css/app.css、css/bt-layout.css、js/app.js、js/nav.js）` 与同源反代；业务实现全部在后端容器 `credit-atlas-mcp`（`backend_py/app` 核心 + `plugins/py` 插件）；MySQL 容器 `credit-atlas-mysql` 只由后端访问。

## 1. 基础约定

| 项 | 值 |
|---|---|
| 浏览器同源地址 | `http://<host>:18080`（反代 `/api`、`/v1`、`/mcp`、`/models`、`/chat/completions`、`/responses`） |
| 直连后端 | `http://<host>:3100`；根路径 `/` 跳转前端 |
| 容器间 DNS | `http://credit-atlas-mcp:3100`、`credit-atlas-mysql:3306`；禁止硬编码容器 IP |
| 管理鉴权 | `Authorization: Bearer <JWT>`（15 分钟）+ HttpOnly `ct_refresh` 单次轮换 Cookie；管理 API Key 走 `ak_...` |
| 网关鉴权 | 虚拟 Key `cp_...`（`Authorization: Bearer` 或 `x-api-key`），只存 SHA-256 |
| 响应 | 成功为资源对象 / `{data:[...]}` / `{ok:true,...}`；失败为 `{error:"..."}`；网关 `/v1/*` 错误为 `{error:{message,type,code}}` |
| 流式 | `GET /api/monitor/stream?token=<JWT>` 为 `text/event-stream`；`/v1/chat/completions` SSE 按 OpenAI 格式 |
| 账号健康字段 | 账号列表每行带 `healthState`（healthy/unprobed/invalid/cooldown/expired/disabled/absent/unknown）、`usable`（布尔）、`healthReason` |

## 2. 接口归属总表（核心 vs 插件）

**核心提供**全部管理面主路由、插件管理 CRUD、OpenAI/Anthropic 兼容网关与协议转换；**插件提供**自有 `/api/plugins/<id>/*` 调试/状态路由，以及平台专有 `/api/platform/*` 子路径。向上游供应商发请求时的身份赋予接口**全部在插件内部**，不作为 HTTP 接口暴露，也不在核心提供。

### 2.1 核心提供的接口分组

| 分组 | 前缀 / 路径 | 实现模块 |
|---|---|---|
| 服务与兼容别名 | `GET /health`、`GET /`、`GET /v1/health`、`GET /v1`、`GET /v1/{rest:path}` | `routers/health.py` |
| 登录与会话 | `POST /api/login`、`POST /api/auth/refresh`、`POST /api/auth/logout`、`GET/PATCH /api/auth/settings`、`GET /api/me` | `routers/auth.py` |
| 用户管理 | `GET/POST /api/users`、`PATCH/DELETE /api/users/{name}`、`POST /api/users/{name}/credits`、`POST /api/register` | `routers/users.py`、`routers/platform_settings.py` |
| 安全扩展 | `POST /api/security/totp/setup|enable|disable`、`POST /api/security/oauth/start`、`POST /api/security/passkey/challenge`、`GET /api/security/status`、`GET /api/security/i18n` | `routers/security_extra.py`、`routers/console.py` |
| 平台设置与模型目录 | `GET/PATCH /api/platform/settings`、`GET /api/platform/models`、`PATCH /api/platform/models/{model_id}`、`POST /api/platform/models/bulk`、`GET /api/platform/auto-modes`、`PUT /api/platform/auto-modes/library`、`GET /api/platform/auto-modes/available`、`GET /api/platform/overview` | `routers/platform_settings.py` |
| 供应商清单 | `GET/POST /api/platform/providers`、`PATCH/DELETE /api/platform/providers/{provider_id}` | `routers/providers.py` |
| 账号控制面 | `GET /api/platform/accounts`、`POST /api/platform/accounts/import`、`PATCH/DELETE /api/platform/accounts/{account_id}`、`POST .../device`、`.../device-identity`、`.../device/rotate`、`.../checkin`、`.../probe`、`.../reauthorize`、`.../refresh`、`POST /api/platform/accounts/probe`、`.../model-probe`、`.../refresh`、`GET /api/platform/accounts/keepalive`、`POST .../keepalive/run`、`GET .../duplicates`、`POST .../duplicates/merge`、`GET /api/credentials` | `routers/accounts.py` |
| 授权会话 | `POST /api/platform/account-login/start`、`GET /api/platform/account-login/{login_id}`、`POST .../{login_id}/poll|cancel|code` | `routers/account_login.py` |
| 签到调度 | `GET /api/platform/checkins`、`POST /api/platform/checkins/run` | `routers/accounts.py` |
| 轮换与可用性 | `GET /api/platform/account-models`、`GET /api/platform/account-model-freezes`、`POST .../freeze|unfreeze|unfreeze-account|test`、`GET /api/platform/free-quota`、`POST .../free-quota/tick`、`GET /api/platform/account-availability`、`POST /api/platform/models/runtime/reset`、`GET /api/platform/audit` | `routers/rotation.py` |
| 上游与虚拟 Key | `GET/POST /api/platform/upstreams`、`PATCH/DELETE .../{upstream_id}`、`POST .../{upstream_id}/test`、`GET/POST /api/platform/model-gateway/local`、`GET/POST /api/platform/virtual-keys`、`DELETE .../{key_id}`、`POST .../{key_id}/restore`、`DELETE .../{key_id}/permanent`、`GET /api/platform/gateway/requests` | `routers/upstreams.py`、`routers/virtual_keys.py` |
| 监控与统计 | `GET /api/dashboard`、`GET /api/query`、`GET /api/balances`、`GET /api/credits/detail`、`GET /api/expiring`、`GET /api/monitor/stream`、`GET /api/usage/apiconnections`、`GET /api/poll/history`、`POST /api/poll/now` | `routers/monitoring.py`、`routers/console.py` |
| 缓存与归档 | `GET /api/cache/status`、`POST /api/cache/clear`、`GET /api/data/archive/status`、`POST /api/data/archive/migrate`、`GET /api/logs/errors` | `routers/console.py`、`routers/accounts.py` |
| 插件管理 | `GET/POST /api/plugins`、`GET .../detail`、`GET/PUT .../config`、`PUT/PATCH/DELETE /api/plugins/{plugin_id}`、`POST .../{plugin_id}/enable|disable`、`GET /api/ui/plugins`、`GET /api/ui/plugins/{plugin_id}/module`、`GET /api/hot-reload/status`、`POST /api/hot-reload/apply` | `routers/plugins.py` |
| 内部令牌与系统 | `POST /api/internal/tokens/token`、`POST /api/internal/tokens/expiry`、`GET /api/system/version`、`GET /api/system/update/check`、`GET /api/system/changelog` | `routers/token_store.py`、`routers/system.py` |
| 模型网关 | `GET /v1/models`（+ `/models`）、`POST /v1/chat/completions`、`POST /v1/responses`、`POST /v1/messages`、`POST /v1/messages/count_tokens`、`GET/POST /v1/search`、`GET/POST /v1/web_search`、`POST /v1/audio/speech`、`POST /v1/audio/transcriptions` | `routers/gateway.py`、`protocols.py`、`audio.py` |

> 上述 `/api/*` 路由均同时提供 `/v1/api/*` 等价别名；`GET /api/keys`、`GET /api/poll/history`、`POST /api/poll/now`、`GET /api/security/status`、`GET /api/security/i18n`、`GET /api/usage/apiconnections`、`POST /api/platform/rates/refresh`、`POST /api/platform/web-search/test` 归 `routers/console.py`。

### 2.2 插件提供的 HTTP 接口（与核心路由区分）

| 归属插件 | 路由 |
|---|---|
| `account-rotation` | `GET /api/plugins/account-rotation`、`GET/PATCH /api/platform/account-rotation`、`POST /api/platform/account-rotation/reset`、`POST /api/platform/accounts/{account_id}/rotation/reset`、`GET /api/platform/rotation-profiles`、`GET /api/platform/rotation-strategies`（均含 `/v1/api` 别名） |
| `analytics` | `GET /api/plugins/analytics` |
| `availability` | `GET /api/plugins/availability`、`GET /api/plugins/availability/overview`、`POST /api/plugins/availability/probe`、`POST /api/plugins/availability/reset` |
| `deepseek-web` | `GET /api/plugins/deepseek-web` |
| `framework-status` | `GET /api/plugins/framework-status` |
| `hello-ui` | `GET /api/plugins/hello-ui` |
| `minimax` | `GET /api/plugins/minimax`、`POST /api/plugins/minimax/chat`、`.../probe-cache`、`.../probe-all`、`.../login/start`、`.../login/poll`、`.../backfill-labels`、`GET .../models`、`POST .../count-tokens`、`.../media`、`.../upload`、`GET .../media/file-content` |
| `monitor` | `GET /api/plugins/monitor` |
| `plugin-manager` | `GET /api/plugins/plugin-manager`、`/catalog`、`/updates`；`POST .../install`、`/update`、`/updates/apply`、`/uninstall`、`/enable`、`/disable`、`/reload`、`/sources`、`/install-url`、`/protected` |
| `provider-registry` | `GET /api/plugins/provider-registry` |
| `relay` | `GET /api/plugins/relay` |
| `trae` | `GET /api/plugins/trae`、`GET /api/plugins/trae/accounts`、`GET /api/platform/trae/callback`（+ `/v1/api` 别名） |
| `user-management` | `GET /api/plugins/user-management` |
| `workbuddy` | `GET /api/plugins/workbuddy`、`GET /api/plugins/workbuddy/accounts`、`GET/POST /api/plugins/workbuddy/growth`、`GET /api/plugins/workbuddy/growth/travel`、`POST /api/plugins/workbuddy/busy`、`POST /api/plugins/workbuddy/media`、`POST /api/platform/workbuddy/direct/test`（+ `/v1/api` 别名） |

### 2.3 未实现的接口（不得写入对接清单）

- 前端 `server.py` 反代列表含 `/mcp`，控制台帮助页写有 `GET /mcp/sse`、`POST /mcp/message`，但 `backend_py/app` **当前没有** `/mcp/*` 路由实现，`docs/openapi.yaml` 亦无对应路径。
- 旧版文档里的 `POST /api/logout`、`GET /api/accounts`、`GET /api/poll/status`、`POST /api/credentials/verify`、`POST /api/credentials/update`、`POST /api/platform/models/import`、`POST /api/platform/audit` 等历史路径已不存在，以 §2.1 实测清单为准。

## 3. 账号可用性字段契约

`GET /api/platform/accounts` 与 `GET /api/platform/overview` 中的每个账号行都带：

| 字段 | 类型 | 含义 |
|---|---|---|
| `healthState` | string | `healthy` / `unprobed` / `invalid` / `cooldown` / `expired` / `disabled` / `absent` / `unknown` |
| `usable` | boolean | 是否真正参与轮换（与网关选号口径一致） |
| `healthReason` | string | 不可用原因（中文短句，含上游错误摘要） |

判定口径（`backend_py/app/accounts.py::account_health`）：`present` → `enabled` → `cooldownUntil` → `expiresAtMs` → 账号级不可用记录 → `status`/`healthy`。`/api/platform/overview` 的 `accounts.healthy`、`byPlatform[].healthy`、`onlineAccountCount` 全部按 `usable === true` 统计。

## 4. 失败粒度契约（对外行为）

| 场景 | 粒度 | 对外错误 |
|---|---|---|
| 收费模型余额不足 | 整个账号（免费模型除外）退出轮换 | 402 `insufficient_balance` |
| 免费模型额度用尽 | 只该账号该模型退出轮换 | 429 `free_quota_exhausted` |
| 429 频率限制 | 只该账号该模型 | 429 `rate_limited` |
| 401 凭据失效 / 账号受限 | 整个账号 | 503 `upstream_auth_invalid` |
| 全部候选不可用 | — | 429/503 `model_unavailable` |

## 5. 同步开发流程

1. 前后端以本契约 + `docs/API_SPEC.md` 为唯一接口标准；涉及「核心还是插件」归属按 §2 判定，身份赋予逻辑只在插件内实现。
2. 改 `frontend/index.html（拆分为 css/app.css、css/bt-layout.css、js/app.js、js/nav.js）`：宿主文件即刻生效，不重建镜像、不重启容器。
3. 改 `plugins/<插件id>/backend/plugin.py` 或 `*_impl/*.py`：**自动热加载**（每个 worker 2～10 秒内检测），或 `POST /api/hot-reload/apply` 立即应用；插件加载失败自动隔离，错误见 `GET /api/plugins` 与 `DATA_DIR/logs/plugins/<id>/load-errors.log`。
4. 改核心 `backend_py/app/*.py`：`docker compose up -d --build credit-atlas-mcp`（MySQL 卷不动）。部署脚本 `scripts/update.sh` 会自动判定：只有镜像内文件变化才重建重启，其余一律热更新。
5. 提交前 `python3 scripts/gen_manifest.py` + `bash scripts/guard.sh`；`main` 不改 `VERSION`。
