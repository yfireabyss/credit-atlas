# Credit Atlas 平台架构

> 本文描述当前部署架构（0.2.1 起：后端 Python 3.12 + FastAPI + PyMySQL；供应商全部插件化：WorkBuddy / Trae / MiniMax / DeepSeek web；无外部凭据同步）。

## 边界

服务保留原有积分采集与 MCP，新增账号控制面和 OpenAI 兼容网关。管理控制台、
账号凭据、定时任务、转发网关在同一后端容器内运行，使用既有 MySQL `credit_mcp` 表、
`/app/data/platform.json` 与 `/app/data/users.json` 持久化，不重建或覆盖线上数据。

```text
账号密码控制台 ─┐
MCP / REST ─────┼─ 管理鉴权（Python security：JWT + PBKDF2 + Refresh Cookie）
                │
OpenAI 客户端 ───┴─ relay 虚拟 Key（platform.json.virtualKeys，sha256 比对）
                         │
                         ▼
                  路由与故障切换
                         │
            ┌────────────┼────────────┐
            ▼            ▼            ▼
       外部 OpenAI     OFM       OmniRoute / 其它兼容网关
            │
            ▼
 WorkBuddy / Trae 凭据目录（明文永不进 API）
```

## 容器与进程边界

| 容器 | 技术栈 | 端口 | 职责 |
|---|---|---|---|
| `credit-atlas-mcp` | Python 3.12 + FastAPI + PyMySQL | 3100 | 管理 API、插件、网关、MCP；`uvicorn app.main:app` |
| `credit-atlas-frontend` | Python 静态服务 + 反向代理 | 8080 → 宿主 18080 | 提供 `frontend/console.html`，反代 `/api`、`/v1`、`/mcp` |
| `credit-atlas-mysql` | MySQL 8.4 | 内部 `3306` | `credit_mcp` 业务库 |

- 入口文件：`backend_py/app/main.py`；API 装配：`backend_py/app/api.py`；
  认证与安全：`backend_py/app/security.py`；插件管理：`backend_py/app/plugin_manager.py`；
  数据兼容：`backend_py/app/platform_state.py`；网关：`backend_py/app/gateway.py`；统计：`backend_py/app/store.py`。
- 根路径 `/api` 与 `/v1` 双前缀等价；前端反代保留同源相对路径。
- 容器间按 Compose 服务名 DNS 寻址：`MYSQL_HOST=mysql`、`API_TARGET=http://credit-atlas-mcp:3100`。

## 账号与凭据（单写入者）

- 本服务不提供任何外部凭据同步；账号由用户在本控制台「账号管理」手动添加、续期、删除，凭据写入挂载的 `/app/data/credentials` 目录。
- Trae 的 refresh token 为一次性轮换：刷新后新值立即原子写回；同一账号不要在别处同时刷新，否则旧 refresh token 作废。
- 自动签到 / 自动续期默认开启，由本服务作为唯一写入者统一负责号池账号的签到与凭据续期；可在「账号管理 → 自动管理」关闭或调整间隔。
- 手动签到先查状态、已领取不重复写入；仅 WorkBuddy / Trae 支持签到。

## 设备身份

设备盐只生成一次并持久化。派生 ID 以 `platform + accountId + purpose` 为输入，
同一账号跨重启稳定、不同账号互相隔离。自定义值优先于派生值。旋转只生成新的
session ID，不擅自更改长期 machine ID。硬件码不是访问密钥，不能替代鉴权。

## 网关

- 固定对外供应商名称：**Credit Atlas**（模型列表 `owned_by` 与接入文档一致）。
- `GET /v1/models`（及 `/models`）：校验虚拟 Key 后返回已暴露的合并模型目录与三档自动模式。
- `POST /v1/chat/completions`、`POST /v1/responses`：OpenAI 格式转发，支持 SSE/流式响应。
- `POST /v1/messages`、`POST /v1/messages/count_tokens`：Anthropic Messages 格式，请求转换为 OpenAI 形状后复用同一套模型调度与账号轮换，响应/流式事件转换回 Anthropic 形状。
- 虚拟 Key 校验：`sha256(secret).hexdigest()` 与 `platform.json` 中 `virtualKeys[].hash` 以 `hmac.compare_digest` 比对，且 `enabled != false` 且无 `revokedAt`；未带 Key 返回 401。
- 模型调度：平台模型目录（WorkBuddy / Trae / MiniMax / DeepSeek web 绑定）→ 核心通用转发引擎 `_relay_provider` 选号（账号过滤/冷却/并发信号量/会话-账号亲和/流式保活），平台插件只提供协议级 attempt；其它走配置的聚合网关/上游。
- 账号轮换策略已从核心迁出为插件 `plugins/py/account_rotation.py`（多级优先级/权重/轮询/最久未用/自定义策略、运行态计数与阈值冷却、管理路由），经核心扩展点 `rotation_hub` 接入；插件停用或异常时，核心自动回退 `rotation_fallback`：同模型候选账号中积分余额（`balances` 表最新快照）最多的优先。
- 只在响应正文尚未交付时切换上游；流式响应一旦开始，不拼接第二个上游。
- 请求正文只用于当次转发，不写日志；请求记录只保存模型、状态、时延和 token 数到 `requests` 表。
- 转发 Key 为 `cp_...`，只存 SHA-256，明文只在创建时展示一次。

## 控制台

`frontend/console.html` 为单文件 HTML/CSS/JS 控制台，由独立前端容器 `credit-atlas-frontend`（18080，Python 标准库静态服务 `frontend/server.py`）提供并反代 `/api`、`/v1` 到 `credit-atlas-mcp:3100`；后端 3100 根路径 302 跳转到前端，只提供 API 与网关。后端全部为 Python（`backend_py/app`）。页面按职责拆分：运行总览、用量分析、请求与审计、账号管理（含自动管理与签到）、凭证与设备、余额与账本、模型与路由、访问密钥、系统设置、使用手册。每个功能只保留一个入口（例如添加账号/续期、自动签到/续期开关与签到执行/记录均在账号管理，轮换规则/冷却/运行态仅在轮换策略页，设备身份仅在凭证与设备）。

**前端页面固化挂载**：compose 把宿主 `./frontend` 整个目录只读挂载到容器 `/app`（`./frontend:/app:ro`）。`server.py` 每次请求都 `read_bytes()` 读 `console.html`，所以改宿主 `frontend/console.html` 即刻生效 —— 不重建镜像、不重启容器。挂目录而非单文件（避免 inode 替换后容器仍读旧文件）；`server.py` 与 `console.html` 都来自宿主。MySQL 数据（`mysql-data`）与后端 `data/` 同样为宿主持久化卷，部署不丢数据。



## 历史兼容

- MiniMax 平台由 `plugins/py/minimax.py` 插件重新接入（Anthropic 兼容 + 显式缓存断点）；统计层保留历史 `MiniMax` 行兼容。
- 已移除外部凭据同步模块 `lib/sync.js` 及 `CRED_SYNC_URL` / `CRED_SYNC_TOKEN` / `ALLOW_SELF_REFRESH` 配置。

## 部署

仅绑定 部署主机 的 `localhost` 与 `localhost`，不设置公网端口和公网反代。
以后需要公网时，再单独增加 TLS 反代与访问控制，不把管理端口直接暴露到 `0.0.0.0`。

## 模块边界与数据归属（强制规范）

**两条原则：同类任务用同一个模块执行；同类数据归类存放。**

### 一、核心模块职责（一个功能只有一个实现处）

| 模块 | 只做这件事 | 不得越界 |
|---|---|---|
| `api.py` | 应用装配（lifespan/middleware/include_router）与尚未拆出的路由；新路由不进 api.py | 不新增业务逻辑实现、不直接拼数据读写 |
| `api_deps.py` | 路由公共依赖：`_json` / `_err` / `_body` / `_require_admin` / `_identify` 等 | 不写业务逻辑 |
| `routers/*.py` | **APIRouter 分域路由**：一个域一个文件（`router = APIRouter()`），api.py 用 `include_router` 挂载 | 不重复实现鉴权/响应构造，统一从 `api_deps` 导入 |
| `accounts.py` | **账号身份与查找的唯一实现**：`find_account` / `find_account_by_any` / `account_identity_keys` / `find_duplicate_accounts` / `deduplicate_accounts` / `grant_account_keys` | 其它模块不得再内联「遍历 accounts 找 id」 |
| `platform_state.py` | JSON 存储统一入口：`get_platform` / `save_platform` / `update_platform`（原子读改写）/ `get_settings` + users/apikeys/auth-settings | 其它模块不直接 `open(platform.json)`；需「读→await→写」时必须用 `update_platform`，禁止旧快照整份覆盖 |
| `gateway.py` | 统一转发引擎：选号/轮换/冷却/并发/亲和/流式/日志 | 不写平台协议细节（在插件） |
| `checkins.py` | 签到调度：错峰、历史、`checkin_after_grant` | 不做账号查找逻辑（调 `accounts.py`） |
| `keepalive.py` | 反代平台会话保活调度（空闲判定、记账） | 不写平台协议（调插件 `keepalive` 钩子） |
| `account_probe.py` | 探测框架与 `apply_probe` 写回 `healthy/status` | — |
| `rate_refresh.py` | 费率汇总写回 | — |
| `model_sync.py` | 插件模型目录自动注册 | — |
| `model_catalog.py` | 模型目录投影 `_model_item`/`_platform_models`、模态与 reasoning 推导 | — |
| `provider_state.py` | `providers.json` 供应商状态与 `_provider_list` | — |
| `rotation_state.py` | 账号-模型冻结 `_freeze_map` 与轮换设置 `_rotation_settings` | — |
| `local_gateway.py` | 本地 外部聚合网关配置与模型发现 | — |
| `refresh_scheduler.py` | 自动续期调度 `refresh_due_accounts`/`_refresh_window_ms`/`_REFRESH_DUE_LOCK` | — |
| `plugin_runtime.py` | 插件运行时：`PLUGIN_MANAGER`/`PLUGIN_RESULT`/`HOT_RELOAD_STATE`/`APP`、`reload_plugins`/`register_plugin_routes`/`dispatch_plugin_route` | api.py 只调用 |
| `collectors.py` | 采集调度与写库（先 balances 后 usage） | — |
| `protocols.py` | `/v1/messages`、`/v1/responses`、`count_tokens` 协议转换 | 插件不做跨协议转换 |
| `audio.py` | `/v1/audio/speech`、`/transcriptions` 经 comfifyfleet | — |
| `security.py` | 鉴权/JWT/PBKDF2/会话/RBAC | — |
| `plugin_manager.py` | 插件加载、校验、隔离、路由注册 | — |
| `provider_hub.py` | 插件钩子注册表 | — |
| `error_log.py` | 统一错误日志读写（`DATA_DIR/logs/`） | — |
| `cache_store.py` | 统一缓存目录：`core_cache()` / `plugin_cache(id)` / `CacheStore`（read/write/delete） | 插件只写自己 `plugins/<id>/` |
| `data_paths.py` | `DATA_DIR/archive/` 归档路径解析：`resolve()` / `archive_path()` / `migrate()` / `list_legacy_leftovers()` | 读方一律走 `resolve()` |
| `store.py` | MySQL 统计查询（dashboard / credits / usage） | — |
| `db.py` | MySQL 连接与 `query/one/execute` | — |
| `config.py` | 环境变量设置 | — |
| `device.py` | 设备身份：`_device_salt` / `_expand_hmac` / `_numeric_device_id` / `_derive_device_identity` / `_apply_device` | api.py 只做路由与参数校验 |

### 二、数据归属（一类数据只放一处）

| 数据 | 位置 | 说明 |
|---|---|---|
| 账号池 / 模型目录 / 虚拟 Key / 上游 / 签到历史 / 轮换状态 / 模型冻结 | `DATA_DIR/platform.json` | 核心唯一 JSON 存储，经 `platform_state.py` 读写 |
| 用户 / 权限 / API Key / 会话 | `users.json`、`apikeys.json`、`rbac.json`、`sessions.json`、`auth-settings.json` | 同上 |
| 凭据（各平台 token / vault / 池） | `DATA_DIR/credentials/`（WorkBuddy vault、`.trae-auth.cn.json`、`.minimax-code-pool.json`、`deepseek-web.json`） | 插件原子写回；核心不存明文 |
| 错误日志 | `DATA_DIR/logs/core/errors.log`、`DATA_DIR/logs/plugins/<id>/{errors,load-errors}.log` | 见 `PLUGIN_SPEC.md` 第 10 节 |
| 请求日志 / 用量 / 积分 | MySQL `credit_mcp`（`requests`、`credits_detail`、`balances`、`expire_lots`、`granted_lots`） | 核心 `store.py` / `collectors.py` 写 |
| 冷却 | `DATA_DIR/account-cooldown.json` | `gateway._save_cool()` |
| **统一缓存目录** | `DATA_DIR/cache/core/`（核心）、`DATA_DIR/cache/plugins/<plugin_id>/`（插件专属，`ctx.cache`） | 新落盘缓存只放这里；见 `PLUGIN_SPEC.md` 10b；`cache_store.py` |
| **归档区（DATA_DIR/archive/）** | `archive/analysis/`（efficiency.json、lot-baseline.json、lot-snapshot.json、session-map.json）<br>`archive/hosts/{tokens,sessions}/<host>.json`<br>`archive/legacy/`（audit.log、hot-reload.json、usage.sqlite、task-plugins/、plugin-errors.log）<br>`archive/reference/phone-map.json` | 统一由 `data_paths.py` 解析（`resolve()` 先归档、再回退旧根路径）；`fetch_hosts.sh` / 离线脚本写归档；运行时读用 `data_paths.resolve()` |
| 去重基准 | `accounts.find_duplicate_accounts` 动态计算，不落盘 | 不存副本 |

### 三、路由模块化（APIRouter 分域，参考 FastAPI 官方 Bigger Applications 与社区实践）

GitHub 上大型 FastAPI 项目的通行做法：**按业务域拆 APIRouter 模块，每个模块自带 `router = APIRouter()`，主应用只做 `include_router`**（FastAPI 官方文档 `bigger-applications.md`；`fastapi-best-practices` 的「每个 domain 一个 router.py」；社区 ADR 的「route modules + server.include_router」模式），而不是把几百条路由堆在 `main.py`/`api.py`。共享依赖（鉴权、响应构造、请求体解析）抽到公共 deps 模块，各 router 从 deps 导入，避免循环依赖和重复实现。

本项目落地约定：

```
backend_py/app/
├── api.py                 # FastAPI 实例、middleware、lifespan、include_router
├── api_deps.py            # 公共依赖：_json/_err/_body/_require_admin/_identify ...
├── routers/
│   ├── __init__.py
│   ├── health.py            # /health、/、/v1 兼容别名
│   ├── auth.py              # /api/login、/api/auth/*、/api/me
│   ├── users.py             # /api/users CRUD、/api/register
│   ├── monitoring.py        # /api/dashboard、/api/query、/api/balances、/api/credits/detail、/api/expiring、/api/monitor/stream
│   ├── plugins.py           # /api/plugins*、/api/ui/plugins*、/api/hot-reload/*
│   ├── providers.py         # /api/platform/providers*
│   ├── platform_settings.py # /api/platform/settings、models、auto-modes、overview
│   ├── accounts.py          # /api/platform/accounts*、checkins、refresh、keepalive、duplicates、logs/errors、credentials
│   ├── account_login.py     # /api/platform/account-login/*
│   ├── gateway.py           # /models、/chat/completions、/responses、/messages、/search、/web_search、/audio/*
│   ├── virtual_keys.py      # /api/platform/virtual-keys*、gateway/requests
│   ├── rotation.py          # account-model-freezes、free-quota、account-rotation、rotation-profiles/strategies、audit
│   ├── upstreams.py         # /api/platform/upstreams*、model-gateway/local
│   ├── console.py           # /api/keys、poll、security/status|i18n、usage/apiconnections、rates/refresh、web-search/test
│   ├── security_extra.py    # TOTP、OAuth PKCE、Passkey 挑战
│   └── <新域>.py            # 新增：一个业务域一个文件
```

- 每个 `routers/<域>.py` 顶层 `router = APIRouter()`，路由用 `@router.get/post/patch/delete`，双前缀（`/api/...` 与 `/v1/api/...`）照旧各写一个装饰器。
- `api.py` 末尾 `app.include_router(xxx.router)`（或用统一循环挂载），并把旧函数名重导出（`api_dashboard = _routers_monitoring.api_dashboard`）保持测试与调用方兼容。
- 守卫 `scripts/check_console_api.py` 同时扫描 `api.py` 的 `@app.` 与 `routers/*.py` 的 `@router.`。
- 业务实现继续留在各自领域模块（`gateway.py`/`accounts.py`/`checkins.py`/`store.py`…），router 文件只做参数校验与调用。

### 三·补、include_router 挂载顺序（先匹配者胜）

- 具体路径路由必须先挂；**通配路由（`/v1/{rest:path}` 兼容别名）必须最后 include**，否则会抢走 `/v1/models`、`/v1/chat/completions` 等具体网关路由（曾因 health 路由先 include 导致网关 404）。
- 新增路由模块时，若含 catch-all / 前缀通配，必须放在 `api.py` 的 include 列表末尾。

### 四、扩展新功能时的自检

1. 这个任务归类到哪个现有模块？已有就放进去，不再新建平行实现。
2. 这段数据属于上表哪一类？归到该位置，不新开散落文件。
3. 如果确需新模块，在 `ARCHITECTURE.md` 的本节登记职责与边界，并在 `CONSISTENCY_AUDIT.md` 记一笔。
4. 任何「遍历 `accounts` 找账号」「打开 `platform.json`」的重复写法，一律改为调用 `accounts.py` / `platform_state.py`。


### 五、模块间调用接口（内部 API 约定）

**依赖方向单向：`routers/*` → `api_deps` + 领域模块（`accounts`/`device`/`platform_state`/`gateway`/`store`/`checkins`/`keepalive`…）。任何领域模块不得反向 `import api`（除 `main.py` 只取 `app`）。**

| 调用方 | 可调用的内部接口 | 不可做 |
|---|---|---|
| `routers/<域>.py` | `api_deps`（`_body`/`_err`/`_json`/`_require_admin`/`_require_auth`/`_identify`/`_issue_login`/`_public_key`/`_service`…）；领域模块（`platform_state.get_platform/save_platform/update_platform/get_settings`、`accounts.*`、`device.*`、`store.*`、`gateway.*`、`checkins.*`） | 不得自己写 `_require_admin`、不得直接 `open(platform.json)`、不得 import `api` |
| 领域模块（`gateway`/`checkins`/`keepalive`/`accounts`/`device`/`rate_refresh`/`model_sync`/`collectors`） | `platform_state.*`、`provider_hub.*`、`error_log.error`、`accounts.*`（账号查找）、`db` | 不得 import `api` 或 `routers`；不得自己内联账号查找/平台筛选 |
| 插件（`plugins/py/*`） | `provider_hub` 钩子契约 + 通过 `_core.core("模块名")` 取核心模块（`platform_state`/`accounts`/`gateway`/`account_login`/`config`/`error_log`/`token_store`…） | 不得 import `api` 路由模块；不得直接改 `platform.json` 的 `healthy/status`（探测由核心 `apply_probe`） |
| `api.py` | `api_deps`、领域模块、`routers.*.router`（`include_router`）+ 重导出旧函数名 | 只保留应用装配、middleware、lifespan、尚未迁出的路由；新路由不进 `api.py` |

约定：

- 路由函数名保持全局唯一（重导出到 `api.py` 以便测试 `from app import api; api.xxx` 仍可用）。
- 新增「公共依赖」一律加到 `api_deps.py`，不要在 router 文件里复制一份。
- 新增领域服务 → 在 `api.py` 外的独立模块实现，router 只调用；如需新 router，同步更新本节与 `CONSISTENCY_AUDIT.md`。
- 内部接口稳定性：`accounts.py`（账号身份/查找/去重/授权定位/按平台筛账号）、`platform_state.py`（存储读改写/设置）、`api_deps.py`（响应/鉴权）视为内部公开 API，改名需全局 grep 并同步本表。
