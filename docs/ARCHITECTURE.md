# Credit Atlas 开发架构（核心 / 插件边界权威文档）

> 本文以当前源码为唯一依据（Python 3.12 + FastAPI + PyMySQL；`VERSION=0.2.6`；开发版标识 `0.2.6.<提交码>`）。
> 凡本文写出的路径、函数、钩子、路由，均来自源码实读；未实现的能力不写入。
> 配套文档：插件开发规范见 [`PLUGIN_SPEC.md`](PLUGIN_SPEC.md)，接口逐条见 [`../API_CONTRACT.md`](../API_CONTRACT.md)。

## 0. 一句话原则

**核心只做「决策、调度、存储、协议转换、通用转发引擎」；插件做「平台协议、平台凭据、以及向上游供应商发送请求时附带/赋予身份的全部逻辑」。**

身份归属是硬边界：

> **任何向上游供应商发出请求时，构造身份头、设备标识、签名、query 身份参数、Cookie / Bearer 装配的接口，一律位于对应平台插件内部；核心 `backend_py/app` 不含任何平台身份派生或平台请求头拼装代码，也不提供跨平台的「通用身份接口」给插件调用。**

核心只在两处「经手」设备身份字段：账号行的 `device` / `deviceIdentity` 存取与 `device_identity` / `save_device_identity` 钩子转发（见 §4.3）。字段值从哪来、怎么派生、怎么塞进上游请求头，全部由插件决定。

插件内部还有第二条硬边界：

> **每个平台插件内部有且只有一个「统一底层身份服务」模块（`*_impl/identity.py` 或 `headers.py`）；该平台的其它模块一律不得自行拼装身份头或另建第二条身份派生路径。**

---

## 1. 容器与进程边界

| 容器 | 技术栈 | 端口 | 职责 | 入口 |
|---|---|---|---|---|
| `credit-atlas-mcp` | Python 3.12 + FastAPI + PyMySQL | 3100 | 管理 API、网关、插件运行时、后台调度 | `backend_py/app/main.py` → `app.main:app` |
| `credit-atlas-mcp（3100 单端口统一提供前端与 API）` | Python 标准库静态服务 + 反向代理 | 8080 → 宿主 18080 | 提供 `frontend/index.html（拆分为 css/app.css、css/bt-layout.css、js/app.js、js/nav.js）`，反代 `/api`、`/v1`、`/mcp` 等 | `frontend/server.py` |
| `credit-atlas-mysql` | `mysql:8.4.4` | 内部 3306 | `credit_mcp` 业务库 | — |

- 容器间一律按 Compose 服务名 DNS 寻址：`MYSQL_HOST=credit-atlas-mysql:3306`、`API_TARGET=http://credit-atlas-mcp:3100`；源码不硬编码容器/宿主 IP（守卫第 5 步拦截）。
- 前端 `./frontend:/app:ro` 整目录只读挂载，`server.py` 每次请求 `read_bytes()` 读 `index.html`，改宿主文件即刻生效，无需重建镜像或重启容器。
- 后端应用装配：`backend_py/app/api.py`（`FastAPI` 实例、`cors_and_error_middleware`、`lifespan`、路由 `include_router`、旧函数名重导出）。**应用启动时 `lifespan` 先加载插件，再抢调度锁启动后台任务。**
- 多 worker 下由 `api._acquire_scheduler_lock()`（`DATA_DIR/.scheduler.lock` + `fcntl.flock`）保证只有一个进程跑后台调度循环。

### 1.1 后台调度（全部归核心，插件不自起定时器）

`api.lifespan` 创建并管理以下任务，退出时逐个 cancel 并释放锁：

| 任务 | 实现模块 | 职责 |
|---|---|---|
| `CHECKIN_TASK` | `checkins.checkin_scheduler_loop` | 自动签到错峰调度 |
| `PROVIDER_TASK` | `provider_hub.tick_loop` | 每 60 秒调用各插件 `tick` 钩子（免费窗口重激活等无状态维护） |
| `POLL_TASK` | `collectors._poll_interval_loop` | 按 `POLL_MS`（默认 600000）采集余额/用量 |
| `REFRESH_TASK` | `refresh_scheduler._refresh_scheduler_loop` | 按到期窗口裁定续期并调插件 `refresh` 白名单 |
| `RATE_REFRESH_TASK` | `rate_refresh._rate_refresh_scheduler_loop` | 调插件 `fetch_rates` 汇总写回倍率 |
| `MODEL_PROBE_TASK` | `account_probe._model_probe_scheduler_loop` | 模型级不可用记录到期清理与探测恢复 |
| `KEEPALIVE_TASK` | `keepalive.keepalive_scheduler_loop` | 反代平台空闲心跳 |
| `HOT_RELOAD_TASK` | `api._hot_reload_loop` | **每个 worker 各自监看插件目录，文件变化自动热加载**（见 §6.3） |

### 1.2 账号健康度口径（单一权威，与不可用清单是两回事）

账号健康度由 `accounts.account_health(acc, data, now_ms)` 统一计算，返回：

```python
{"state": "healthy|unprobed|invalid|expired|disabled|absent|unknown",
 "healthy": bool, "usable": bool, "reason": str}
```

**健康度只回答「账号本身是否被上游封控 / 凭据是否失效」**，与「账号-模型不可用清单」完全解耦：

- 影响健康度的只有：`present=false`（凭据缺失）、`enabled=false`（停用）、`expiresAtMs` 过期、
  账号级 `accountAvailability` 记录、`status`/`healthy` 探活结果。
- **不影响健康度**：模型级记录（某账号某模型限流 / 额度用尽 / 套餐门禁）、账号级 `balance`（积分用尽）、
  轮换失败阈值冷却（`cooldownReason=failure`）。这些只体现在 `usable`（此刻能否参与轮换）或不可用清单里。
- 详细判定顺序：`present` → `enabled` → `expiresAtMs` → 账号级 `accountAvailability`（排除 `balance`）
  → `cooldownReason=muted` 的平台禁言 → `status`/`healthy`。
- 返回字段：`healthState`（`healthy`/`invalid`/`expired`/`disabled`/`absent`/`unprobed`）、
  `accountHealthy`（健康度布尔，前端「健康账号」KPI、`/api/platform/overview` 的 `healthy`
  与分平台 `healthy` 均以 `accountHealthy === true` 为准）、`usable`（此刻能否参与轮换，含冷却让位）、
  `healthReason`（原因文案）。
- 前端 `healthBadge` 直接读 `healthState`，不再自行推断；`usable` 仅用于「在线/可轮换」类统计。

---

## 2. 核心提供的接口（HTTP）

核心路由按域拆在 `backend_py/app/routers/*.py`（18 个模块、262 条 `@router.*` 路由，含 `/api/*` 与 `/v1/api/*` 双前缀等价别名）；`api.py` 按固定顺序 `include_router`，**含 `/v1/{rest:path}` 通配别名的 `health.router` 必须最后挂载**。

`/api/*` 与 `/v1/*` 为管理面与网关面两套前缀，插件不得注册 `/api/platform/*`、`/api/users`、`/api/auth/*`、`/v1/*` 等核心保留路由。

### 2.1 核心 HTTP 路由逐域清单

| 域模块 | 路径（列 `/api` 主路径，均有 `/v1/api` 等价别名） | 归属与职责 |
|---|---|---|
| `routers/health.py` | `GET /health`、`GET /`、`GET /v1/health`、`GET /v1`、`GET /v1/{rest:path}` | 存活检测、双前缀兼容别名（最后挂载） |
| `routers/auth.py` | `POST /api/login`、`POST /api/auth/refresh`、`POST /api/auth/logout`、`GET/PATCH /api/auth/settings`、`GET /api/me` | 登录、JWT + Refresh Cookie、当前用户 |
| `routers/users.py` | `GET/POST /api/users`、`PATCH/DELETE /api/users/{name}`、`POST /api/users/{name}/credits` | 用户 CRUD 与积分充值 |
| `routers/console.py` | `GET /api/keys`、`GET /api/poll/history`、`POST /api/poll/now`、`GET /api/security/status`、`GET /api/security/i18n`、`GET /api/usage/apiconnections`、`POST /api/platform/rates/refresh`、`POST /api/platform/web-search/test`、`GET /api/cache/status`、`POST /api/cache/clear`、`GET /api/data/archive/status`、`POST /api/data/archive/migrate` | 控制台杂项、采集、缓存与归档 |
| `routers/plugins.py` | `GET/POST /api/plugins`、`GET /api/plugins/{plugin_id}/detail`、`GET/PUT /api/plugins/{plugin_id}/config`、`PUT/PATCH/DELETE /api/plugins/{plugin_id}`、`POST /api/plugins/{plugin_id}/enable|disable`、`GET /api/ui/plugins`、`GET /api/ui/plugins/{plugin_id}/module`、`GET /api/hot-reload/status`、`POST /api/hot-reload/apply` | **插件管理 CRUD 与热加载（核心持有）** |
| `routers/providers.py` | `GET/POST /api/platform/providers`、`PATCH/DELETE /api/platform/providers/{provider_id}` | 供应商清单与自定义供应商 |
| `routers/platform_settings.py` | `GET/PATCH /api/platform/settings`、`GET /api/platform/models`、`PATCH /api/platform/models/{model_id}`、`POST /api/platform/models/bulk`、`GET /api/platform/auto-modes`、`PUT /api/platform/auto-modes/library`、`GET /api/platform/auto-modes/available`、`GET /api/platform/overview`、`POST /api/register` | 全局设置、模型目录与自动模式 |
| `routers/accounts.py` | `GET /api/platform/accounts`、`POST /api/platform/accounts/import`、`PATCH/DELETE /api/platform/accounts/{account_id}`、`POST .../device`、`.../device-identity`、`.../device/rotate`、`.../checkin`、`.../probe`、`.../reauthorize`、`.../refresh`、`POST /api/platform/accounts/probe`、`.../model-probe`、`.../refresh`、`GET /api/platform/accounts/keepalive`、`POST .../keepalive/run`、`GET .../duplicates`、`POST .../duplicates/merge`、`GET/POST /api/platform/checkins`、`POST /api/platform/checkins/run`、`GET /api/logs/errors`、`GET /api/credentials` | 账号池控制面、设备身份存取、探测/签到/续期/保活调度入口 |
| `routers/account_login.py` | `POST /api/platform/account-login/start`、`GET /api/platform/account-login/{login_id}`、`POST .../{login_id}/poll|cancel|code` | 授权会话框架（10 分钟 TTL） |
| `routers/gateway.py` | `GET /v1/models`（+ `/models`）、`POST /v1/chat/completions`、`POST /v1/responses`、`POST /v1/messages`、`POST /v1/messages/count_tokens`、`GET/POST /v1/search`、`GET/POST /v1/web_search`、`POST /v1/audio/speech`、`POST /v1/audio/transcriptions` | **OpenAI / Anthropic 兼容网关与协议转换（核心持有）** |
| `routers/virtual_keys.py` | `GET/POST /api/platform/virtual-keys`、`DELETE /api/platform/virtual-keys/{key_id}`、`POST .../{key_id}/restore`、`DELETE .../{key_id}/permanent`、`GET /api/platform/gateway/requests` | 虚拟 Key（`cp_...`）与请求日志 |
| `routers/rotation.py` | `GET /api/platform/account-models`、`GET /api/platform/account-model-freezes`、`POST /api/platform/account-model-freezes/unfreeze|unfreeze-account|freeze|test`、`GET /api/platform/free-quota`、`POST /api/platform/free-quota/tick`、`GET /api/platform/audit`、`POST /api/platform/models/runtime/reset`、`GET /api/platform/web-search/status`、`GET /api/platform/account-availability` | 冻结、免费配额、审计、可用性 |
| `routers/upstreams.py` | `GET/POST /api/platform/upstreams`、`PATCH/DELETE /api/platform/upstreams/{upstream_id}`、`POST .../{upstream_id}/test`、`GET/POST /api/platform/model-gateway/local` | 外部聚合网关/上游配置 |
| `routers/monitoring.py` | `GET /api/dashboard`、`GET /api/query`、`GET /api/balances`、`GET /api/credits/detail`、`GET /api/expiring`、`GET /api/monitor/stream` | 统计查询与 SSE 监控 |
| `routers/security_extra.py` | `POST /api/security/totp/setup|enable|disable`、`POST /api/security/oauth/start`、`POST /api/security/passkey/challenge` | TOTP / OAuth PKCE / Passkey |
| `routers/token_store.py` | `POST /api/internal/tokens/token`、`POST /api/internal/tokens/expiry` | 内部令牌加密存储接口 |
| `routers/system.py` | `GET /api/system/version`、`GET /api/system/update/check`、`GET /api/system/changelog` | 版本与更新检查 |

> **注意**：`frontend/server.py` 反代列表含 `/mcp`，但后端 `backend_py/app` 当前**没有** `/mcp/sse`、`/mcp/message` 路由实现，控制台帮助页里的 MCP 说明属历史文案。开发文档不把不存在的接口列为可用能力。

### 2.2 核心领域模块与职责（一个功能一个实现处）

| 模块 | 只做这件事 | 不得越界 |
|---|---|---|
| `api.py` | FastAPI 实例、middleware、lifespan、include_router、调度锁、插件自动热加载循环、旧函数名重导出 | 新路由不进 `api.py`，不写平台协议 |
| `api_deps.py` | 公共依赖：`_json`/`_err`/`_body`/`_require_admin`/`_require_auth`/`_identify`、CORS | 不写业务逻辑 |
| `accounts.py` | 账号身份与查找唯一实现：`find_account`/`find_account_by_any`/`account_identity_keys`/`find_duplicate_accounts`/`deduplicate_accounts`/`grant_account_keys`/`accounts_for_platform`/`account_health`/`_decorate_accounts` | 其它模块不内联「遍历 accounts 找 id」 |
| `platform_state.py` | JSON 存储统一入口：`get_platform`/`save_platform`/`update_platform`（原子读改写 + 跨进程写锁）/`get_settings` | 其它模块不直接 `open(platform.json)` |
| `gateway.py` | 统一转发引擎 `_relay_provider`：虚拟 Key 鉴权、模型目录路由、选号/冷却/并发槽/会话亲和、流式首块确认、keep-alive、失败分类与冻结、请求日志 | **不写平台请求头、不写平台身份、不写平台协议细节** |
| `availability.py` | 不可用列表唯一实现：`classify_failure`/`mark_unavailable`/`blocked`/`clear`/`clear_on_success`/`list_rows`/`reset_all`/`on_probe_ok` | 不自己判断账号该不该打 |
| `security.py` | 鉴权 / JWT / PBKDF2 / 会话 / RBAC | — |
| `plugin_manager.py` | 插件加载、校验、隔离、路由注册、配置校验、provider 钩子暂存提交 | — |
| `plugin_runtime.py` | `PLUGIN_MANAGER`/`PLUGIN_RESULT`/`HOT_RELOAD_STATE`/`APP`、`reload_plugins`/`register_plugin_routes`/`dispatch_plugin_route`/`find_ui_module` | `api.py` 只调用 |
| `provider_hub.py` | 供应商钩子注册表：`register`/`get`/`all`/`clear`/`tag_of`/`display_name`/`get_model_probe`/`tick_loop` | 只存钩子，不执行平台协议 |
| `rotation_hub.py` | 轮换引擎扩展点：`register`/`clear`/`get`/`order_accounts`/`record_rotation`/`resolve_policy` | 策略实现在 `plugins/<插件id>/backend/account_rotation.py` |
| `rotation_fallback.py` | 轮换插件缺席时的兜底选号（积分余额最多优先） | — |
| `checkins.py`、`keepalive.py`、`account_probe.py`、`rate_refresh.py`、`model_sync.py`、`refresh_scheduler.py`、`collectors.py`、`model_catalog.py`、`provider_state.py`、`local_gateway.py`、`store.py`、`db.py`、`config.py`、`cache_store.py`、`data_paths.py`、`error_log.py`、`protocols.py`、`audio.py`、`token_store.py`、`_token_crypto.py`、`version.py`、`update_check.py` | 各自领域服务，职责见源码 docstring | 详见 `docs/PLUGIN_SPEC.md` §8 |

**核心不存在 `device.py`**（通用设备身份派生模块已删除）。设备身份全部下沉平台插件。

### 2.3 核心内部 API 约定

依赖方向单向：`routers/*` → `api_deps` + 领域模块；领域模块不得反向 `import api` 或 `routers/*`。

插件通过 `plugins/<插件id>/backend/*_impl/_core.py::core(name)` 取核心内部模块，允许列表：`platform_state`、`accounts`、`gateway`、`account_login`、`config`、`error_log`、`data_paths`、`token_store`、`availability`。**`core()` 不含 `device`，也不含任何平台身份服务。**

---

## 3. 插件提供的接口（HTTP 与钩子）

### 3.1 插件 HTTP 路由（实测 14 个插件、63 条 `register_route`）

| 插件 id | 路由 |
|---|---|
| `account-rotation` | `GET /api/plugins/account-rotation`、`GET/PATCH /api/platform/account-rotation`、`POST /api/platform/account-rotation/reset`、`POST /api/platform/accounts/{account_id}/rotation/reset`、`GET /api/platform/rotation-profiles`、`GET /api/platform/rotation-strategies`（均含 `/v1/api` 别名） |
| `analytics` | `GET /api/plugins/analytics` |
| `availability` | `GET /api/plugins/availability`、`GET /api/plugins/availability/overview`、`POST /api/plugins/availability/probe`、`POST /api/plugins/availability/reset` |
| `deepseek-web` | `GET /api/plugins/deepseek-web` |
| `framework-status` | `GET /api/plugins/framework-status` |
| `hello-ui` | `GET /api/plugins/hello-ui` |
| `minimax` | `GET /api/plugins/minimax`、`POST /api/plugins/minimax/chat`、`POST .../probe-cache`、`POST .../probe-all`、`POST .../login/start`、`POST .../login/poll`、`POST .../backfill-labels`、`GET .../models`、`POST .../count-tokens`、`POST .../media`、`POST .../upload`、`GET .../media/file-content` |
| `monitor` | `GET /api/plugins/monitor` |
| `plugin-manager` | `GET /api/plugins/plugin-manager`、`/catalog`、`/updates`；`POST .../install`、`/update`、`/updates/apply`、`/uninstall`、`/enable`、`/disable`、`/reload`、`/sources`、`/install-url`、`/protected` |
| `provider-registry` | `GET /api/plugins/provider-registry` |
| `relay` | `GET /api/plugins/relay` |
| `trae` | `GET /api/plugins/trae`、`GET /api/plugins/trae/accounts`、`GET /api/platform/trae/callback`（+ `/v1/api` 别名） |
| `user-management` | `GET /api/plugins/user-management` |
| `workbuddy` | `GET /api/plugins/workbuddy`、`GET /api/plugins/workbuddy/accounts`、`GET/POST /api/plugins/workbuddy/growth`、`GET /api/plugins/workbuddy/growth/travel`、`POST /api/plugins/workbuddy/busy`、`POST /api/plugins/workbuddy/media`、`POST /api/platform/workbuddy/direct/test`（+ `/v1/api` 别名） |

路由由 `plugin_runtime.register_plugin_routes()` 挂载，标记 `_credit_atlas_plugin_route=True`，热重载时先摘旧再挂新；冲突路由或冲突 provider 钩子会导致后加载插件在 `on_load` 阶段失败并被隔离。

### 3.2 供应商插件钩子（`ctx.register_provider`）

四个供应商插件向 `provider_hub` 注册钩子；核心只调用、不实现协议。

| 平台注册键 / 显示名 | 插件入口 | 实现目录 |
|---|---|---|
| `workbuddy` / `WorkBuddy` | `plugins/<插件id>/backend/workbuddy.py` | `workbuddy_impl/` |
| `trae` / `Trae` | `plugins/<插件id>/backend/trae.py` | `trae_impl/` |
| `minimax` / `MiniMax` | `plugins/<插件id>/backend/minimax.py` | `minimax_impl/` |

实际注册钩子矩阵（按源码 `hooks = {...}` 实测）：

| 钩子 | WorkBuddy | Trae | MiniMax | DeepSeek web | 核心调用处 |
|---|---|---|---|---|---|
| `platform` / `tag` | ✓ | ✓ | ✓ | ✓ | `provider_hub`、`gateway`、`refresh_scheduler` |
| `prepare_account` / `stream_attempt` / `complete_attempt` | ✓ | ✓ | ✓ | ✓ | `gateway._relay_provider` |
| `on_success` / `on_rate_limit` | ✓ | — | — | — | `gateway` |
| `login_start` / `login_poll` / `persist_account` | ✓ | ✓ | ✓ | ✓ | `account_login` |
| `login_submit_code` | — | ✓ | — | ✓ | `account_login` |
| `login_callback` | — | ✓ | — | — | `account_login` |
| `login_get` | — | — | ✓ | ✓ | 插件自有路由 |
| `save_credential` | ✓ | ✓ | ✓ | ✓ | 账号导入 |
| `identity_keys` | ✓ | ✓ | ✓ | ✓ | `accounts.account_identity_keys` |
| `checkin` | ✓ | ✓ | ✓ | — | `checkins` |
| `probe` | ✓ | ✓ | ✓ | ✓ | `account_probe` |
| `probe_model` | ✓ | ✓ | — | — | `provider_hub.get_model_probe` |
| `refresh` | ✓ | ✓ | ✓ | ✓ | `refresh_scheduler` |
| `fetch_rates` | ✓ | ✓ | ✓ | — | `rate_refresh` |
| `collect_usage` / `collect_balances` | ✓ | ✓ | ✓ | — | `collectors` |
| `count_tokens` | ✓ | — | ✓ | — | `routers/gateway.py` |
| `search` / `search_status` | ✓ | — | — | — | `routers/gateway.py`、`routers/console.py` |
| `free_quota_tick` / `tick` | ✓ | — | — | — | `provider_hub.tick_loop`、`routers/rotation.py` |
| `direct_test` | ✓ | — | — | — | `workbuddy.py` 自有路由 |
| `keepalive` | — | — | — | ✓ | `keepalive` |
| `device_identity` | ✓ | ✓ | — | — | `routers/accounts.py`、`routers/account_login.py` |
| `save_device_identity` | ✓ | — | — | — | `routers/accounts.py::api_platform_account_device_identity` |

### 3.3 其它扩展点

- `account-rotation` 插件通过 `register("account-rotation", hooks)` 向 `rotation_hub` 注册 `order_accounts` / `record_rotation` / `resolve_rotation_policy`；核心 `gateway` 调用，缺席时回退 `rotation_fallback`。
- UI 插件 `plugins/<插件id>/ui/availability.js`、`plugins/<插件id>/ui/hello-ui.js`、`plugins/<插件id>/ui/plugin-manager.js` 导出 `mount(root, ctx)`，由 `GET /api/ui/plugins` 清单动态加载。

---

## 4. 身份与请求头归属（最关键边界）

### 4.1 硬规则

1. **向上游供应商发请求时的「身份赋予」全在插件**：构造 `Authorization` / `X-Ide-Token` / `X-Device-Token` / `x-device-id` / `x-machine-id` / `yy`+`x-timestamp`+`x-signature` / query 身份参数 / Cookie 头 / `Origin` / `Referer` / `User-Agent` / trace 头，全部在对应 `*_impl` 模块里完成。
2. **每个平台的唯一身份服务**：一个平台的请求头、设备标识、签名、query 身份参数只能由它自己的统一身份服务产出。插件内其它模块（`direct.py`、`probe.py`、`collect.py`、`checkin.py`、`login.py`、`refresh.py`）一律调用它，**不得就地拼头，也不得另建第二条派生路径**。
3. **核心网关只做虚拟 Key 鉴权与通用转发**：`gateway.py` 对调用方校验 `cp_...`，对上游仅透传插件 `prepare_account` / `stream_attempt` / `complete_attempt` 产出的请求与归一化 SSE chunk；核心不生成任何平台身份头。
4. **核心 `backend_py/app` 无 `device.py`、无通用 `device` 派生函数、无 `core("device")` 入口**。设备身份派生在插件里，账号行的 `device` 字段只是插件派生结果的持久化容器。
5. **自检只能走平台自己的 API**：验证与探活必须走 `/api/platform/*` 或 `/v1/chat/completions`（网关），禁止写临时脚本直接打上游。

### 4.2 四个平台的统一身份服务（唯一出处）

| 平台 | 唯一身份服务文件 | 提供什么 | 约束来源 |
|---|---|---|---|
| WorkBuddy | `plugins/<插件id>/backend/workbuddy_impl/headers.py` | `read_salt` / `ensure_salt` / `derive_device_id` / `device_identity_pair` / `identity_headers` / `chat_headers` / `billing_headers` / `auth_headers` / `refresh_headers` / `catalog_headers` / `busy_headers` / `growth_*_headers` / `uuid7_hex` / `uuid4_dash` | **以 DSH 的 WB 插件（dsh-connect-workbuddy 5.40.3，本机配置 usageIdentity=true）为唯一基准，逐字段完全一致**：chat/refresh/授权 UA=`CLI/2.63.2 CodeBuddy/2.63.2`，产品路径 UA=`WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0`；chat 头含 legacyCommon + `X-CodeBuddy-Request: 1` + 归属头（`X-Agent-Purpose: conversation`、`X-IDE-Name/Type: WorkBuddy`、`X-IDE-Version: 5.8.3`、`X-Product: WorkBuddy`）+ 设备派生对（salt 来自 `DATA_DIR/.workbuddy-device.json`）+ `X-Conversation-ID` 用 DSH `deriveStableConversationId`（前缀派生亲和键）+ 其余 id 为 UUIDv7 32hex（`X-Request-ID=messageId`）；**不发** `X-Agent-Intent/Runtime/Type`、trace 家族、`acp-connection-id`；CN 对话基址 `https://copilot.tencent.com`；出站体在 `direct.prepare_body` 里逐条复刻 DSH `prepareChatBody`（补 system 头 / 渠道指纹中性化 / 工具 schema 归一化 / reasoning_content→reasoning 镜像）；**不发** `cache_retention`；刷新 `X-Auth-Refresh-Source: workbuddy`；`X-Device-Token` 由官方 Turing Shield SDK 签出，core 不碰 |
| Trae | `plugins/<插件id>/backend/trae_impl/identity.py` | `read_trae_identity` / `read_trae_cli_identity` / `resolve_trae_identity` / `identity_headers` / `checkin_device_id_of` / `checkin_device_id` / `machine_id_of` / `device_id_of` / `credential_device_id` / `trae_account_id` / `chat_headers` / `probe_headers` / `rates_headers` / `collect_headers` / `checkin_headers` / `login_headers` / `refresh_headers` / `device_identity_pair` / `login_device_params` | 桌面 `storage.json` → CLI `crash-reporter-id` 持久化状态；CRT 身份在容器内首次生成后固定 |
| MiniMax | `plugins/<插件id>/backend/minimax_impl/identity.py` | `json_headers` / `profile_headers` / `probe_headers` / `collect_headers` / `media_headers` / `websocket_headers` / `oauth_headers` / `profile_request` / `relay_headers` / `signin_signed_request` | 对齐 DSH 原生 `dsh-minimax-connect@0.2.0`；cn 区签到必须带 `yy`/`x-timestamp`/`x-signature` 与有序 query |
| DeepSeek web | `plugins/<插件id>/backend/deepseek_web_impl/direct.py` | `anonymous_headers` / `_auth_headers`（并附 `x-device-id`、Cookie、`Bearer`） | `x-device-id` 必须与登录浏览器 `localStorage["deepseek-device-id:chat"]` 逐字一致；缺失时显式报错，不降级造假 UUID |

### WorkBuddy 授权登录（对齐 DSH `dsh-connect-workbuddy` 5.40.3 oauth 流程）

- `login_start`：`POST {base}/v2/plugin/auth/state?platform=workbuddy`（body `{}`，头 `Accept`/`Content-Type` + 插件 UA），
  返回 `state` 与 `authUrl`（CN 版用 WorkBuddy App 扫码确认；国际版网页登录）；`loginId` 形如 `wbo_<32hex>`，会话 600 秒。
- `login_poll`：`GET {base}/v2/plugin/auth/token?state=...`，`code` 0/200 且 `data.accessToken` 非空即完成；
  账号信息按 DSH `collectAccount` 取：`GET /v2/plugin/account`（回退 `/v2/plugin/login/account`，`X-Domain`），
  `uid` 缺失时回退 JWT `sub`；`nickname/uin/enterpriseId` 取自 profile（回退 JWT）；
  `expiresAtMs`/`refreshExpiresAtMs` 兼容绝对时间（s/ms）与相对 TTL（秒）。
- `persist_account`：vault 文件名/`accountId` = `sha256("workbuddy\0" + (uin ?? uid ?? nickname))[:24]`；
  `auth` 段含 `accessToken, refreshToken, expiresAt, refreshExpiresAt, lastRefreshTime, domain`（秒），
  `account` 段含 `uid, nickname, uin`（有则加 `enterpriseId`）；refreshToken 进加密库时文件内留空。
  账号行 `accountId` 仍为 uid，`read_vault_document` 兼容按 uid / uin 哈希 / vault accountId 多键匹配。

### 4.3 核心与插件的交互点（仅数据搬运，不派生身份）

- `POST /api/platform/accounts/{account_id}/device`（核心）：校验 `mode=derived|custom`、十六进制格式，写账号行 `device`；`derived` 时调插件 `device_identity(acc)` 钩子拿 `{machineId, sessionId}` 填入，**核心不自己算 ID**。
- `POST /api/platform/accounts/{account_id}/device-identity`（核心）：仅 WorkBuddy，写入官方客户端抓到的 `xDeviceToken`/`qimei36`/`deviceId` 到账号行与 vault，再调插件 `save_device_identity` 钩子落凭据文件；**核心不生成这些值**。
- `POST /api/platform/accounts/{account_id}/device/rotate`（核心）：把 `sessionMode` 设 `rotate`、生成随机 `sessionSeed`、`generation+1`，再调插件 `device_identity(acc)` 由插件给出新的 `sessionId`。
- `routers/account_login.py::_fill_device_identity`：授权成功后调插件 `device_identity` 补账号行设备字段。
- `accounts.account_identity_keys`：通用键 + 插件 `identity_keys(acc)` 补充平台专有键，用于重复账号检测。

---

## 5. 调度与数据归属

### 5.1 核心权威调度（插件不判断时间、不自起定时器）

| 机制 | 核心实现 | 插件只做 |
|---|---|---|
| 续期 | `refresh_scheduler._due_account_ids`：总有效期 >12h→到期前 12h；≤12h→到期前 1h；`_REFRESH_DUE_LOCK` 串行；只把白名单 `account_ids` 传给插件 `refresh` | 对白名单账号做一次协议级令牌交换、原子写回、返回逐账号结果 |
| 签到 | `checkins.checkin_scheduler_loop` 错峰、每日每账号成功一次；`checkin_after_grant` 在导入/授权成功后触发 | `checkin(account)` 单次协议签到，返回 `{ok,status,message}` |
| 探测 | `account_probe.apply_probe` 写回 `healthy/status` | `probe(account)`、`probe_model(acc, model_id)` 只读探测 |
| 采集 | `collectors.run_poll_once` 先写 `balances` 再调 `collect_usage` | `collect_balances` / `collect_usage` 返回行 |
| 保活 | `keepalive.keepalive_scheduler_loop` 空闲判定与记账 | `keepalive(account)` 一次只读协议请求 |
| 费率 | `rate_refresh.refresh_platform_rates` 汇总写回 | `fetch_rates()` 只读目录 |
| 免费窗口 | `provider_hub.tick_loop` 每 60 秒调插件 `tick` | WorkBuddy 插件 `free_quota_tick`：到点发一次最小请求重启 24h 计时 |
| 转发 | `gateway._relay_provider` 选号、亲和、并发、冷却、冻结、流式 | `prepare_account`/`stream_attempt`/`complete_attempt` |

各调度开关在 `DATA_DIR/settings.json`（经 `platform_state.get_settings` 读写），与运行态 `platform.json` 分离；`platform.json` 的写由 `platform_state.update_platform` 持跨进程写锁。

### 5.2 不可用与轮换的粒度规则（高频坑，务必遵守）

| 上游失败 | 归类 | 粒度 | 恢复方式 |
|---|---|---|---|
| Trae `HTTP 402` 套餐不覆盖该模型（`Trae code 1005` / `requires a paid plan` / `plan does not cover it`） | `model_gate` | **账号+该模型** | 模型门禁，6 小时冷却，不冷却账号 |
| Trae `4023` / `4001`（模型不可用 / 该路由不认该模型） | `model_gate` | 账号+模型 | 同上 |
| 401 凭据级失效（`invalid token`、`INVALID_TOKEN`、APISIX `401 Authorization Required`、Trae `1001`、MiniMax 401、DeepSeek `INVALID_TOKEN`） | `auth` | **账号级**（`modelKey="*"`） | 重新授权 / 探测通过 |
| WorkBuddy `code=11140` 账号受限（`账号存在异常行为，已被限制使用`） | `auth` | 账号级 | 重新授权 / 申诉（账号被封控 → 健康度不健康） |
| 401 单模型权限类 | `auth` | 账号+模型 | 到期自动放行 |
| 429 频率限制（`code=6004`） | `rate_limit` | 账号+模型 | 上游给的重置时间或默认冷却 |
| **免费模型额度用尽（`code=14018`）** | `rate_limit` | **账号+该免费模型** | 24 小时免费窗口（`_free_quota_recover_ms`） |
| **账号积分用尽（`insufficient_balance` / `1008` / 「余额不足 / 积分已用尽」/ `code=14018` 收费模型）** | `balance` | **账号级**（免费模型除外） | 充值或探测 |
| 平台禁言（`muted`） | `muted` | 账号级 | 上游解封时间 |
| `access_rejected [U002]` 端点级拒绝 | `transient` | 不冻结、不写不可用记录 | 请求级问题，换号重试 |
| `11128` 渠道/身份头校验失败 | 不写账号状态 | — | 请求级问题（缺会话头 / developer 角色） |
| `TRAE_PROMPT_TOO_LARGE` 等上下文过长 | 400 | 不写账号状态 | 请求级 |
| 模型暂不可用（「服务额度或资源暂时耗尽」）、超时、5xx | `transient` | 账号+模型 | 短冷却（60 秒） |

关键约束：

- **只有上游明确说「账号积分/余额用尽」才把整个账号写入不可用清单（`balance`，账号级）**；
  其余任何错误（单模型额度用尽、限流、套餐门禁、临时失败）只写「该账号+该模型」。
- 账号级 `balance` 记录：`availability.blocked(data, acc, model_id, is_free=True)` 对其**放行**——免费额度与付费余额互不影响。
- 免费模型的额度用尽**永远不得写成账号级 `balance`**：`gateway._note_unavailable` 在 `kind == "balance"` 且模型免费时改写为 `rate_limit` + 模型级。
- **模型级失败（`rate_limit` / `model_gate` / 免费额度 / 暂不可用提示）不计入账号级连续失败**，
  也不会触发轮换失败阈值冷却或账号级内存冷却（`gateway._failure_counts_for_account`）。
- `_is_balance_error` **不得只看 HTTP 402**（Trae 1005 门禁也返回 402）：先判 `model_gate`，再判余额语义。
- 模型级 `auth` 记录带 `recoverAtMs`，到期自动放行；只有 `recoverAtMs == 0` 的账号级记录才永久阻塞。
- `accountModelFreeze`（账号+模型冻结看板）同样按模型粒度，`_model_frozen` 只看 `frozenUntil > now`。
- 全池候选都被冻结时**不得把候选清空**：`_relay_provider` 把 `_model_frozen` 的账号只降级排序（`fresh + stale`），
  否则会误报 503「无可轮换账号」并丢掉真实原因（免费模型应为 429 `free_quota_exhausted`）。
- 模型巡检（`account_probe._probe_models_of_account`）**不能用 `probe_model` 清「额度用尽/用量超限」型记录**：
  WorkBuddy 的负载探针 `busy_levels` 只看负载不看配额，会误判 ok → 清记录 → 立刻又 429。
  `_is_quota_exhausted_record`（14018「额度已用尽」、`code=6004`「使用量已超出频率限制」）一律跳过，
  等到期清理 / 免费窗口重激活。

### 5.3 数据归属（一类数据只放一处）

| 数据 | 位置 | 写入者 |
|---|---|---|
| 账号池、模型目录、虚拟 Key、上游、签到历史、轮换状态、模型冻结、免费额度窗口 | `DATA_DIR/platform.json` | 核心 `platform_state.py` |
| 设置（与运行态分离） | `DATA_DIR/settings.json` | 核心 `platform_state.get_settings` |
| 用户、权限、API Key、会话、认证设置、插件状态 | `users.json`、`apikeys.json`、`rbac.json`、`sessions.json`、`auth-settings.json`、`plugin-manager.json`、`plugin-configs.json` | 核心 `security.py` / `plugin_manager.py` |
| 平台凭据（token / vault / 池）与设备盐 | `DATA_DIR/credentials/`（WorkBuddy vault、Trae CLI 身份状态、`.minimax-code-pool.json`、`deepseek-web.json`） | 对应平台插件原子写回；核心不存明文 |
| 请求日志、用量、积分、余额、额度包、采集历史 | MySQL `credit_mcp`：`requests`、`credits_detail`、`balances`、`expire_lots`、`granted_lots`、`poll_log` | 核心 `store.py` / `collectors.py` / `gateway.log_request` |
| 账号冷却 | `DATA_DIR/account-cooldown.json` | 核心 `gateway._save_cool` |
| 错误日志 | `DATA_DIR/logs/core/errors.log`、`DATA_DIR/logs/plugins/<id>/{errors,load-errors}.log`、`DATA_DIR/logs/service.log` | 核心 `error_log.py` / `api._install_file_logging` |
| 统一缓存 | `DATA_DIR/cache/core/`、`DATA_DIR/cache/plugins/<plugin_id>/` | 核心 `cache_store.core_cache()`、插件 `ctx.cache` |
| 归档区 | `DATA_DIR/archive/`（analysis / hosts / legacy / reference），统一 `data_paths.resolve()` | 离线脚本；运行时读走 `resolve()` |

---

## 6. 网关、控制台与热加载

### 6.1 网关

- 对外供应商名称统一为 **Credit Atlas**（`/v1/models` 的 `owned_by`）。
- 虚拟 Key `cp_...` 只存 `sha256`，`gateway` 用 `hmac.compare_digest` 比对且检查未冻结；管理面用 15 分钟 JWT + HttpOnly `ct_refresh` Cookie 单次轮换。
- `/v1/models`、`/v1/chat/completions`、`/v1/responses`、`/v1/messages`、`/v1/messages/count_tokens`、`/v1/search`、`/v1/web_search`、`/v1/audio/*` 全在核心 `routers/gateway.py` + `protocols.py` + `audio.py`；异常对外只返回中性错误码，不暴露账号/平台/尝试次数。
- 自动档（`auto-free` / `auto-speed` / `auto-performance`）逐个尝试候选模型，任一成功即返回；全部失败才报错。

### 6.2 控制台

- 控制台 `frontend/index.html（拆分为 css/app.css、css/bt-layout.css、js/app.js、js/nav.js）` 单文件，由 `credit-atlas-mcp（3100 单端口统一提供前端与 API）`（18080）提供并反代 `/api`、`/v1`、`/mcp`、`/models`、`/chat/completions`、`/responses`；后端 3100 根路径跳转前端。

### 6.3 热加载与免重启部署（当前架构的重要一节）

容器通过 bind mount 暴露了三处可热更目录：

| 宿主路径 | 容器内 | 挂载方式 | 变更后如何生效 |
|---|---|---|---|
| `./plugins` | `/app/plugins`（`PLUGIN_DIR=/app/plugins/py`） | `:ro` | 插件自动热加载（见下），**不重建镜像、不重启容器** |
| `./frontend` | `/app:/app`（前端容器） | `:ro` | `server.py` 每次请求 `read_bytes()`，**即刻生效** |
| `./data` | `/app/data` | `:rw` | 运行时数据，本来就不在镜像里 |
| `./release-src` | `/app/release-src` | `:ro` | 容器内回报提交号用 |

热加载机制：

1. `api._hot_reload_loop`：每个 worker 各自持有任务，每 2～10 秒检查 `PluginManager.needs_reload()`（文件清单 + 大小 + mtime 指纹）；变化即 `reload_plugins(force=False, app=app)` 并重挂插件路由。
2. `POST /api/hot-reload/apply`：人工触发一次强制重载（`{dryRun?}`）。
3. `PluginManager.load()` 的 `on_load` 阶段先暂存路由与 provider 钩子，成功才提交；失败整体回滚并隔离该插件。

部署侧对应改造（`scripts/update.sh`）：

- 比对备份目录与新源码：**只有镜像内 COPY 的内容**（`backend_py/app`、`backend_py/Dockerfile`、`backend_py/requirements.txt`、`VERSION`）变化才 `docker compose up -d --build` 重建并重启服务容器。
- 其余情况（只改 `plugins/`、`frontend/`、`deploy/`、`scripts/`）**不重建、不重启**，脚本自动登录后调 `/api/hot-reload/apply` 完成插件热加载。
- `replace_dir()` 保留挂载点目录 inode：只清空目录内部内容再拷入新文件。**绝不能 `rm -rf` 掉 `plugins/`、`frontend/` 目录本身**——那会让容器内的 bind mount 变成已删除 inode，容器里目录瞬间为空、插件全灭。

---

## 7. 扩展新功能自检

1. 是不是「向上游供应商发请求时要带身份/设备/签名」？→ **必须写进对应平台插件的唯一身份服务**（`*_impl/identity.py` 或 `headers.py`），核心不得新增通用身份模块。
2. 是不是协议级单账号能力（登录、探测、签到、刷新、采集、设备派生）？→ 写进对应供应商插件并注册 `provider_hub` 钩子。
3. 是不是跨账号调度、窗口判断、权限、缓存、存储？→ 写进核心对应领域模块，并在 §2.2 与 `docs/PLUGIN_SPEC.md` §8 登记边界。
4. 是否重复实现「遍历 accounts 找账号」「打开 platform.json」「拼平台请求头」？→ 一律改为调用 `accounts.py`、`platform_state.py`、插件统一身份服务。
5. 是不是「失败粒度」？→ 免费模型的额度用尽只封该账号该模型；只有收费模型的余额不足才封整个账号。
6. 改代码后运行 `python3 scripts/gen_manifest.py` 与 `bash scripts/guard.sh`；`main` 分支不改 `VERSION`，发版规则见 `AGENTS.md`。

## 附录：当前容器化与前端结构（2026-12-31）

- 部署形态：Compose 仅 `credit-atlas-mcp` 与 `credit-atlas-mysql`；3100 单端口统一提供前端与 API；前端静态容器已移除。
- 前端结构：`frontend/index.html` + `css/app.css` + `css/bt-layout.css` + `js/app.js` + `js/nav.js` + `dsh-client-shim.js` + `vendor/react*.js`；宝塔面板式左窄栏 + 右顶部标签。
- 插件结构：`plugins/<插件id>/{backend/plugin.py, ui/ui.js, manifest.json}`；13 个内置插件均自带 UI 配置界面；包内实现位于 `backend/<stem>_impl/`。
- DSH 兼容：`backend_py/app/routers/dsh_compat_routes.py` 在容器内本地应答 `/plugins/dsh-connect-workbuddy/*` 与 `/plugins/dsh-connect-trae/*`，数据源为只读挂载的 `/host-dsh-vault` 与 `cordis.patch.yml`；不连接也不部署本机 DSH 服务。

## 附录：账号体系对接架构（2027-01-01）

- **核心与插件的账号对接**：账号行统一存 `platform.json.accounts`（网关轮换唯一取号来源），凭据文件由各供应商插件私有管理（WB=vault、Trae=pool、MiniMax=pool）。对接契约：账号行 `accountId` 必须等于插件侧可匹配的凭据键（WB 按 uid）、`file` 为相对 CRED_DIR 的凭据路径。
- **账号中枢（account-hub，核心插件不可卸载）**：`GET /api/plugins/account-hub/summary` 聚合各平台账号数/健康数/能力；向下对接各插件的授权登录与凭据导入路由；轮换策略与可用性清单仍由 account-rotation / availability 插件承担，网关选路不变（accounts + accountAvailability）。
- **插件卸载级联清理**（`backend_py/app/platform_lifecycle.py`）：卸载/停用供应商插件时，插件 `cleanup_credentials` 钩子先清私有凭据，核心兜底清 `models.entries` 绑定、`accounts`、`accountAvailability`、`checkins`，并 `provider_hub.unregister` 注销钩子。
- **孤儿平台清理**：`python3 scripts/cleanup_orphan_bindings.py [--dry-run]` 幂等清理已删插件在 platform.json 与凭据目录的残留（deepseek-web 已用此脚本清零）。
- **出站体字段卫生**：`context_length` 是中转选档参数，网关校验后剥离、不进上游体（DSH 原版出站体从无此字段，多一个字段=出站指纹偏差，有 11140 类风控风险）；需要时以独立关键字参数透传给 provider 钩子（签名探测兼容旧插件）。回归：`test_relay_body_hygiene.py`。
