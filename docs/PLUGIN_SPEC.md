# Credit Atlas 插件开发规范（Python v1，最新架构）

> 本文按当前源码实读重写，与 [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) 共同构成核心/插件边界权威文档。
> 当前版本 `VERSION=0.2.6`；开发版标识 `0.2.6.<提交码>`。

## 0. 核心 / 插件边界总纲

**核心负责决策与调度；插件负责协议与凭据；向上游供应商发送请求时的「身份赋予」接口必须在插件内。**

- 核心 `backend_py/app` 不含任何平台协议代码、不含平台身份派生（无 `device.py`、无 `core("device")`）、不含平台请求头拼装；`BUILTIN_PROVIDERS` 已不存在，供应商清单全部来自插件 manifest。
- 每个供应商插件内部设**唯一底层身份服务**，所有出站请求头、设备标识、签名、query 身份参数、Cookie 装配都从该服务取；插件内其它模块禁止就地拼身份头，也禁止另建第二条派生路径。
- 插件不得自起定时器、不得按账号池轮换或跨账号重试、不得自行判断续期/签到窗口、不得直接改 `platform.json` 的 `healthy/status`（由核心 `apply_probe` 写回）。
- 插件不得自己写「失败粒度」规则：粒度由核心 `availability.classify_failure` 与 `gateway._note_unavailable` 统一裁定，插件只提供原始错误文本。

---

## 1. 插件目录与热加载

```
plugins/
├── py/<plugin-id>.py             # 后端插件入口（必填，顶层 *.py）
├── py/<plugin-id>_impl/*.py      # 供应商插件私有实现（含统一身份服务）
├── ui/<plugin-id>.js             # 可选：前端 UI 模块（ES Module）
└── README.md
```

- 内置只读目录 `PLUGIN_DIR=/app/plugins/py`（宿主 `./plugins/py`）；用户可写目录 `USER_PLUGIN_DIR=/app/data/plugins`（宿主 `./data/plugins`）。
- 加载入口 `api.lifespan` → `PluginManager(settings).load()` → `plugin_runtime.reload_plugins()` → `register_plugin_routes()`。
- 热加载有两条触发路径，都**不需要重启容器**：
  1. 自动：`api._hot_reload_loop` 每个 worker 每 2～10 秒检查文件指纹，变化即重载；
  2. 人工：`POST /api/hot-reload/apply` 强制重载（支持 `{dryRun:true}` 预演）。
- 插件 ID 只允许 `[a-zA-Z0-9_-]{1,64}`；`apiVersion` 仅支持 `1`。

### 1.1 当前内置插件清单（14 个，按源码实测）

| 文件 | id | 类别 | 主要职责 |
|---|---|---|---|
| `py/framework.py` | `framework-status` | 基础 | 框架状态示例 |
| `py/provider_registry.py` | `provider-registry` | 基础 | 上游模型供应商注册中心 |
| `py/monitor.py` | `monitor` | 基础 | 转发流量监控快照 |
| `py/analytics.py` | `analytics` | 基础 | Token 与积分统计 |
| `py/user_management.py` | `user-management` | 基础 | 多用户与虚拟 Key 管理 |
| `py/relay.py` | `relay` | 基础 | 模型网关转发状态 |
| `py/hello_ui.py` | `hello-ui` | UI 示例 | 后端路由 + `plugins/<插件id>/ui/hello-ui.js` |
| `py/availability.py` | `availability` | 业务 | 可用性列表 + `plugins/<插件id>/ui/availability.js` |
| `py/account_rotation.py` | `account-rotation` | 扩展点 | 账号轮换策略与运行态，向 `rotation_hub` 注册 |
| `py/workbuddy.py` | `workbuddy` | 供应商 | WorkBuddy + `workbuddy_impl/` |
| `py/trae.py` | `trae` | 供应商 | Trae + `trae_impl/` |
| `py/minimax.py` | `minimax` | 供应商 | MiniMax + `minimax_impl/` |
| `py/deepseek_web.py` | `deepseek-web` | 供应商 | DeepSeek web端 + `deepseek_web_impl/` |

---

## 2. 后端插件入口契约

```python
# plugins/<插件id>/backend/<plugin-id>.py
def on_load(ctx):
    ctx.register_route("GET", "/api/plugins/<plugin-id>", lambda request: {"ok": True})

plugin = {
    "id": "<plugin-id>",
    "name": "展示名",
    "version": "1.0.0",
    "apiVersion": 1,
    "description": "...",
    "capabilities": ["provider", "credentials"],
    "ui": {                                  # 可选
        "id": "<plugin-id>", "title": "...", "description": "...",
        "module": "/api/ui/plugins/<plugin-id>/module", "icon": "bolt",
    },
    "configSchema": {                         # 可选，JSON Schema 子集
        "type": "object",
        "properties": {"note": {"type": "string", "default": ""}},
        "additionalProperties": False,
    },
    "on_load": on_load,
}
```

兼容 Cordis 风格：`apply(ctx, config)` / `inject` / `Config`；`on_load` / `onLoad` / `apply` 三选一且**必须同步**，返回 awaitable 会判为 `on_load` 阶段失败。

### 2.1 `ctx` 实际注入字段（`plugin_manager.py` 实测）

| 字段 | 来源 | 说明 |
|---|---|---|
| `ctx.register_route(method, path, handler)` / `ctx.registerRoute` | `plugin_manager` | 注册 HTTP 路由；handler 可为 `handler()` / `handler(request)` / `handler(ctx, body)`，支持同步与 awaitable |
| `ctx.register_provider(platform, hooks)` | `plugin_manager` | 向 `provider_hub` 注册供应商钩子；同键重复或冲突即失败 |
| `ctx.provider_hub` | `services["provider_hub"]` | 核心 `provider_hub` 模块 |
| `ctx.logger` | `logging.getLogger(...)` | 插件日志 |
| `ctx.config` | `PluginConfigStore` | 按 `configSchema` 校验并合并默认值后的配置 |
| `ctx.cache` | `_plugin_cache_store(plugin_id)` | 插件专属缓存 `DATA_DIR/cache/plugins/<id>/`：`read/write/delete/path/dir` |
| `ctx.db` / `ctx.auth` / `ctx.store` / `ctx.rbac` / `ctx.platform` | `services` | 核心服务注入（可能为 `None`） |
| `ctx.plugin_admin` | `services["plugin_admin"]` | 插件管理门面（仅插件管理器使用）：`list_state/install_bundle/update_bundle/uninstall/set_enabled/set_protected/get_config/set_config/reload/core_version` |
| `ctx.app_services` | `services` | 完整服务字典 |
| `ctx.effect(fn)` / `ctx.on(event, fn)` | 占位 | 返回 `fn`，v1 不主动触发事件 |

### 2.2 插件访问核心内部模块

`plugins/<插件id>/backend/*_impl/_core.py::core(name)` 提供容器与仓库双布局导入，允许列表：`platform_state`、`accounts`、`gateway`、`account_login`、`config`、`error_log`、`data_paths`、`token_store`、`availability`。

**`core()` 不提供 `device`，不提供任何身份派生模块**；身份派生必须是插件自己的 `*_impl/identity.py` 或 `headers.py`。插件不得 import `app.api` 或 `routers/*`。

> 白名单是硬约束：`backend_py/tests/test_plugin_conformance.py::test_plugins_core_whitelist` 会扫描所有插件源码里的 `core("...")` 调用，出现白名单外的模块名即测试失败。

### 2.3 路由命名空间与安全

- 核心保留路由：`/api/platform/*`（除下表明确由插件提供的子路径）、`/api/users`、`/api/auth/*`、`/v1/*`；插件不得重复注册。
- 插件自有管理/调试路由统一 `/api/plugins/<id>/*`；另有平台专有 `/api/platform/*` 子路径由插件提供（见 §5）。
- 其余匿名只读白名单及管理员 JWT 判定见 `backend_py/app/plugin_manager.py` 与 `routers/plugins.py`。
- 禁止硬编码容器/宿主 IP（`scripts/guard.sh` 第 5 步拦截）。

---

## 3. 生命周期、启动校验与失败隔离

`PluginManager.load()` 分阶段校验，任一阶段失败只隔离该插件：

| 阶段 | 校验 |
|---|---|
| `read` | 读取 `.py` 源码 |
| `syntax` | `compile()` 语法预检 |
| `import` | 模块加载执行（捕获任意异常） |
| `manifest` | `plugin` 字典 / `default` / `apply`；`id` 合法不重复；`apiVersion==1`；`capabilities` 数组、`ui`/`configSchema` 对象；`on_load`/`onLoad`/`apply` 可调用 |
| `config` | 按 `configSchema` 校验并合并默认值 |
| `on_load` | 同步初始化；**路由与 provider 钩子先暂存，成功后才提交**，失败整体回滚 |

错误记录：`errors[pid] = "<stage>: <message>"`、`errorDetails[pid]` 含堆栈/指纹/时间，写 `DATA_DIR/logs/plugins/<id>/load-errors.log`；文件指纹记入 `data/plugin-manager.json` 的 `quarantined`，文件未变时后续启动直接跳过，改动或重新启用后解除隔离。路由冲突、provider 钩子冲突均判后加载插件失败并隔离。查询：`GET /api/plugins`、`POST /api/hot-reload/apply`、`GET /health`（只暴露计数）。

---

## 4. 核心提供的能力（插件不得自行实现）

详细实现位置见 `docs/ARCHITECTURE.md` §2.2。摘要：

| 核心模块 | 职责 | 插件不得自行实现 |
|---|---|---|
| `gateway.py::_relay_provider` | 虚拟 Key 鉴权、模型路由、选号/冷却/并发/亲和、流式首块确认、15s keep-alive、失败分类与冻结、请求日志 | 账号轮换、冷却、重试、并发控制、超时调度、流式保活；**平台请求头与身份** |
| `availability.py` | 失败归类与不可用列表：`classify_failure`/`mark_unavailable`/`blocked`/`clear_on_success` | 自己决定失败粒度、自己写 `accountAvailability` |
| `accounts.py::account_health` | 账号健康度统一口径（`healthState`/`accountHealthy`/`usable`/`healthReason`）——只看账号本身是否被封控/失效，不含模型级记录、积分用尽与轮换冷却 | 自己算健康度 |
| `refresh_scheduler.py` | 续期唯一决策者：>12h→到期前 12h、≤12h→到期前 1h；`_REFRESH_DUE_LOCK`；白名单 `account_ids` | 判断到期窗口、决定何时续期、自起定时器 |
| `checkins.py` | 签到调度：每日错峰、每日每账号成功一次、`checkin_after_grant`、历史写回 | 自己决定何时签到、自己写签到历史 |
| `account_probe.py` | 探测框架与 `apply_probe` 写回 `healthy/status` | 自己改 `platform.json` 的 `healthy/status` |
| `rate_refresh.py` | 费率汇总与写回 | 自己写 `models.entries[].bindings[].creditMultiplier` |
| `account_login.py` | 授权会话框架（10 分钟 TTL）；成功后核心落库、探测、签到 | 自己触发签到或探测 |
| `keepalive.py` | 反代平台空闲判定、节拍、状态记账 | 自起定时器 |
| `protocols.py` | `/v1/messages`、`/v1/responses`、`count_tokens` 协议转换 | 在插件里做跨协议网关转换 |
| `audio.py` | `/v1/audio/*` 经 comfifyfleet 的 TTS/ASR | 在网关插件里自建音频队列 |
| `model_sync.py` / `model_catalog.py` | 模型目录自动注册、能力默认值与推导 | 绕过核心自行改写模型目录 |
| `routers/accounts.py` | 设备身份字段存取与 `device_identity`/`save_device_identity` 钩子转发 | **在核心派生设备 ID 或拼上游身份头** |
| `platform_state.py` / `accounts.py` / `security.py` | JSON 原子存储、账号查找与去重、JWT/RBAC | 自己打开 `platform.json`、内联账号查找 |

---

## 5. 插件提供的 HTTP 接口（实测全量）

### 5.1 插件自有路由（`/api/plugins/<id>/*`）

| 插件 | 路由 |
|---|---|
| `account-rotation` | `GET /api/plugins/account-rotation` |
| `analytics` | `GET /api/plugins/analytics` |
| `availability` | `GET /api/plugins/availability`、`GET /api/plugins/availability/overview`、`POST /api/plugins/availability/probe`、`POST /api/plugins/availability/reset` |
| `deepseek-web` | `GET /api/plugins/deepseek-web` |
| `framework-status` | `GET /api/plugins/framework-status` |
| `hello-ui` | `GET /api/plugins/hello-ui` |
| `minimax` | `GET /api/plugins/minimax`、`POST /api/plugins/minimax/chat`、`.../probe-cache`、`.../probe-all`、`.../login/start`、`.../login/poll`、`.../backfill-labels`、`GET .../models`、`POST .../count-tokens`、`.../media`、`.../upload`、`GET .../media/file-content` |
| `monitor` | `GET /api/plugins/monitor` |
| `provider-registry` | `GET /api/plugins/provider-registry` |
| `relay` | `GET /api/plugins/relay` |
| `trae` | `GET /api/plugins/trae`、`GET /api/plugins/trae/accounts` |
| `user-management` | `GET /api/plugins/user-management` |
| `workbuddy` | `GET /api/plugins/workbuddy`、`GET /api/plugins/workbuddy/accounts`、`GET/POST /api/plugins/workbuddy/growth`、`GET /api/plugins/workbuddy/growth/travel`、`POST /api/plugins/workbuddy/busy`、`POST /api/plugins/workbuddy/media` |

### 5.2 插件提供的 `/api/platform/*` 子路径（容易误判归属，单列）

| 方法 | 路径 | 归属插件 |
|---|---|---|
| `GET/PATCH` | `/api/platform/account-rotation`（+ `/v1/api` 别名） | `account-rotation` |
| `POST` | `/api/platform/account-rotation/reset`（+ `/v1/api` 别名） | `account-rotation` |
| `POST` | `/api/platform/accounts/{account_id}/rotation/reset`（+ `/v1/api` 别名） | `account-rotation` |
| `GET` | `/api/platform/rotation-profiles`、`/api/platform/rotation-strategies`（+ `/v1/api` 别名） | `account-rotation` |
| `GET` | `/api/platform/trae/callback`（+ `/v1/api` 别名） | `trae` |
| `POST` | `/api/platform/workbuddy/direct/test`（+ `/v1/api` 别名） | `workbuddy` |

其余 `/api/platform/*` 路由全部由核心 `routers/*` 提供，详见 `docs/API_SPEC.md`。

### 5.3 核心提供的插件管理接口（`routers/plugins.py`）

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET/POST` | `/api/plugins` | 列表（含 `routes`/`plugins`/`errors`/`errorDetails`/`quarantined`/`summary`/`slots`）/ 安装 |
| `GET` | `/api/plugins/{plugin_id}/detail` | 清单 + 配置 + 源码 + UI 源码 |
| `GET/PUT` | `/api/plugins/{plugin_id}/config` | 读取 / 按 schema 校验保存配置 |
| `PUT/PATCH/DELETE` | `/api/plugins/{plugin_id}` | 更新用户插件源码 / 卸载（内置退化为停用） |
| `POST` | `/api/plugins/{plugin_id}/enable`、`/disable` | 启停（持久化 `plugin-manager.json`） |
| `GET` | `/api/ui/plugins`、`/api/ui/plugins/{plugin_id}/module` | UI 清单与 ES Module（模块公开静态） |
| `GET/POST` | `/api/hot-reload/status`、`/api/hot-reload/apply` | 热加载状态与立即应用 |

`GET /api/plugins/{plugin_id}` 两段路径留给插件自有状态路由，与管理 CRUD 子路径互不冲突。

### 5.3.1 插件管理器（`plugin-manager`）提供的路由

| 方法 | 路径（前缀 `/api/plugins/plugin-manager`） | 说明 |
|---|---|---|
| GET | `/`、`/catalog`、`/updates` | 插件信息 / 合并多源注册表的目录 / 更新汇总（`checked`、`updatable`、`packages`） |
| POST | `/install`、`/update`、`/updates/apply` | 安装（`{id, version?}`）/ 更新 / 一键全部更新 |
| POST | `/uninstall`、`/enable`、`/disable`、`/reload` | 卸载、启停、重载插件（受保护插件卸载返回 `plugin_protected`） |
| POST | `/sources`、`/install-url`、`/protected` | 改注册表源 / 直装 URL 包（必须 sha256）/ 标注或取消「内置插件（不可删除）」 |

**内置插件保护**：`PluginManager.protected_ids() = state.protected ∪ ALWAYS_PROTECTED`，
其中 `ALWAYS_PROTECTED = {"plugin-manager"}`（硬保底，清空 state 也不可删/不可停用）。受保护插件被
`uninstall` 时返回 `{ok:false, code:"plugin_protected"}`，核心 `DELETE /api/plugins/{id}` 返回 HTTP 409。
状态字段 `protected` 在 `plugin-manager.json`（原子写 0600），由插件管理器的 `POST /protected` 标注。

---

## 6. 供应商插件钩子契约（`provider_hub`）

在 `on_load(ctx)` 中 `ctx.register_provider(platform, hooks)` 注册；插件重载时核心先 `provider_hub.clear()` 再重新注册。

| 钩子键 | 形态 | 职责与边界 |
|---|---|---|
| `platform` | str | 账号 `platform` 显示名，如 `WorkBuddy`、`DeepSeek web端` |
| `tag` | str | 模型别名后缀，如 `wb`/`trae`/`mm`/`deepseek-web` |
| `prepare_account` | `sync (acc) -> handle \| None` | 为单账号准备协议凭据/会话句柄；**身份头在这一层由插件身份服务给出** |
| `stream_attempt` | `(handle, model_id, body, timeout_ms) -> AsyncIterator[dict]` | 单账号协议级流式 attempt，产出归一化 OpenAI SSE chunk |
| `complete_attempt` | `async (handle, model_id, body, timeout_ms) -> (result, usage)` | 单账号协议级非流式 attempt |
| `on_success` / `on_rate_limit` | `sync (acc, entry, model_id[, msg])` | 成功/限流回调（免费配额窗口登记）；核心同时做冻结与冷却 |
| `login_start` / `login_poll` / `login_submit_code` / `login_callback` / `login_get` | async / sync | 授权链路各阶段；核心 `account_login.py` 调 `login_start`/`login_poll`/`login_submit_code`/`persist_account` |
| `persist_account` | `sync (acc) -> dict` | 授权成功后写凭据池与账号行；不得触发签到/调度 |
| `save_credential` | `sync (account, account_id, token, body, aid) -> {ok}` | 手动导入 accessToken 时写供应商凭据文件 |
| `identity_keys` | `sync (acc) -> list[str]` | 平台专有去重身份键；核心 `accounts.account_identity_keys` 合并 |
| `checkin` | `async (account) -> {ok,status,message}` | 对单账号执行一次签到 |
| `probe` / `probe_model` | `async (account[, model_id]) -> {ok,status,error,reason}` | 账号级 / 模型级只读探测；写回由核心 `apply_probe` 完成 |
| `refresh` | `async (force=False, ahead_ms=None, account_ids=None) -> list[dict]` | 纯协议级令牌交换；只处理核心传入的白名单；一次性轮换 token 在插件内 `asyncio.Lock` 串行化 |
| `fetch_rates` | `async () -> {ok,rates,reasoning?,error}` | 只读倍率目录 |
| `collect_usage` / `collect_balances` | `async (days) -> {rows,errors}` / `async () -> {balances,expireLots,grantedLots,errors}` | 用量与余额数据源；核心负责写库，先写 balances 再调 usage |
| `count_tokens` | `(body, entry) -> {input_tokens}` | 官方 token 计数；缺失时核心本地估算 |
| `search` / `search_status` | `async (query, max_results, agentic)` / `sync () -> {accounts, ready}` | 联网搜索 |
| `free_quota_tick` / `tick` | `async () -> dict` | 免费窗口重激活 / 核心 `provider_hub.tick_loop` 约每 60 秒调用的无状态维护 |
| `keepalive` | `async (account) -> {ok,status,error}` | 反代平台一次只读协议请求；节拍与记账在核心 |
| `direct_test` | `async (body) -> dict` | 供应商直连测试 |
| `device_identity` | `sync (acc) -> {machineId, sessionId} \| None` | **插件唯一设备身份派生入口**（WorkBuddy / Trae 注册） |
| `save_device_identity` | `sync (cred_dir, account_id, ident) -> bool` | 保存官方客户端设备身份到凭据文件（WorkBuddy 注册） |

各平台实际注册矩阵见 `docs/ARCHITECTURE.md` §3.2。

---

## 7. 出站身份服务的强制边界（重点）

**核心不提供「赋予身份」的接口。所有向上游供应商发送请求时附带的身份，必须在插件里构造；同一平台的全部身份构造必须收敛到该平台的唯一身份服务。**

### 7.1 四平台唯一身份服务

| 平台 | 唯一入口 | 职责要点 |
|---|---|---|
| WorkBuddy | `plugins/<插件id>/backend/workbuddy_impl/headers.py` | 与官方桌面客户端 5.11.6 逐字段对齐；`read_salt`/`ensure_salt` 一机一盐、`derive_device_id`/`device_identity_pair` 派生、`chat_headers`/`billing_headers`/`auth_headers`/`search_headers`/`refresh_headers`/`catalog_headers`/`busy_headers`/`growth_*_headers` 等是全插件唯一请求头出处；`X-Device-Token` 来自官方 Turing Shield SDK，存账号行与 vault |
| Trae | `plugins/<插件id>/backend/trae_impl/identity.py` | `resolve_trae_identity` 唯一身份链（桌面 `storage.json` → CLI `crash-reporter-id` 容器内持久化）；`chat_headers`/`checkin_headers`/`probe_headers`/`rates_headers`/`collect_headers`/`login_headers`/`refresh_headers`、`device_identity_pair`、`login_device_params`、`credential_device_id`、`checkin_device_id_of`、`derive_market_user_id`、`derive_session_id` |
| MiniMax | `plugins/<插件id>/backend/minimax_impl/identity.py` | 所有出站 headers/query/签名的唯一来源；`json_headers`/`profile_headers`/`probe_headers`/`collect_headers`/`media_headers`/`websocket_headers`/`oauth_headers`/`profile_request`/`relay_headers`/`signin_signed_request`（`yy`、`x-timestamp`、`x-signature` 与有序 query，对齐 `dsh-minimax-connect@0.2.0`） |
| DeepSeek web | `plugins/<插件id>/backend/deepseek_web_impl/direct.py` | `anonymous_headers`（未登录请求）、`_auth_headers`（`Authorization: Bearer` + `x-device-id` + Cookie）；`x-device-id` 必须与登录浏览器 `deepseek-device-id:chat` 逐字一致，缺失显式报错，禁止造假 UUID |

### 7.2 插件内不得出现的第二路径

以下是历史上出过问题的写法，**一律禁止**：

- 在 `direct.py` / `probe.py` / `collect.py` 里另写一份 `device_id_of(...) or uid`、`machine_id_of(...) or sha256(uid)` 之类的兜底派生；
- 在模块里就地写 `headers = {"Authorization": ..., "x-device-id": ...}` 而不调用身份服务；
- 在插件里新增第二个 `identity.py` 或把身份逻辑挪回核心。

正确做法：模块需要什么身份参数，就向该平台的唯一身份服务要一个专用函数（如 `chat_headers` / `probe_headers` / `checkin_headers`），身份服务内部决定字段与派生。

### 7.3 核心与插件在身份上的唯一接触点

核心 `routers/accounts.py` / `routers/account_login.py` 只做**字段存取与钩子转发**：

- `/api/platform/accounts/{id}/device`：`derived` 模式调用插件 `device_identity(acc)` 取 `{machineId, sessionId}` 写入账号行；`custom` 模式只校验十六进制格式并保存用户输入。
- `/api/platform/accounts/{id}/device-identity`：仅 WorkBuddy，保存官方客户端抓到的 `xDeviceToken`/`qimei36`/`deviceId`，再调 `save_device_identity` 钩子落凭据文件。
- `/api/platform/accounts/{id}/device/rotate`：核心生成随机 `sessionSeed` 与 `generation+1`，新 `sessionId` 仍由插件 `device_identity(acc)` 给出。
- 授权成功 `_fill_device_identity` 调插件 `device_identity` 补账号行字段。

**新增供应商插件时**：必须先建 `<platform>_impl/identity.py`（或 `headers.py`）作为出站身份唯一入口，再让 `relay` / `login` / `checkin` / `probe` / `refresh` / `collect` 全部调用它；不得在核心增加身份派生模块，也不得在各 impl 模块分散拼头。

---

## 8. 失败粒度与免费额度（插件必须知道的口径）

核心 `availability.classify_failure` + `gateway._note_unavailable` 统一裁定粒度。插件只负责把上游原始错误文本如实回传，不得自行判断粒度，也不得自行写 `accountAvailability`。

| 上游失败 | 归类 / 粒度 | 说明 |
|---|---|---|
| Trae 402 套餐门禁 / `1005` / `4023` / `4001` | `model_gate` / 账号 + 模型 | 6 小时冷却；不冷却账号、不影响健康度 |
| 401 凭据级失效 / 账号受限（WorkBuddy `code=11140`） | `auth` / 账号级 | 整个账号退出轮换，等重新授权或探测恢复；健康度不健康 |
| 429 频率限制 | `rate_limit` / 账号 + 模型 | 只冻结该账号该模型 |
| **免费模型额度用尽（`code=14018`）** | `rate_limit` / 账号 + 该免费模型 | **不得写成账号级 balance**；恢复时间按 24 小时免费窗口 |
| **账号积分用尽（`insufficient_balance` / `1008` / `14018` 收费模型）** | `balance` / 账号级 | 除免费模型外该账号全部不可用；**只有积分用尽才写账号级** |
| 平台禁言 | `muted` / 账号级 | 按上游解封时间 |
| `access_rejected [U002]`、`11128`、上下文过长 | 请求级 | 不冻结、不写不可用记录 |
| 模型暂不可用提示、超时、5xx | `transient` / 账号 + 模型 | 短冷却 60 秒 |

插件侧配合点：

- 免费模型的额度耗尽应通过 `on_rate_limit` 钩子登记 24 小时窗口（WorkBuddy `free_quota.note_free_model_window`）。
- 窗口到期由插件 `tick`（`free_quota_tick`）发一次最小请求重新计时；激活成功后要**解除该账号该模型的模型级不可用记录**，否则窗口虽然转了，账号仍被挡在轮换外。
- `free_quota_tick` 发起请求前必须自查：账号存在、`enabled`、`status` 正常、该账号该模型没有生效中的不可用记录；不满足就跳过并延后重试，不得盲打上游。

---

## 9. 统一错误日志与缓存

- 错误日志统一 `DATA_DIR/logs/`：`core/errors.log`、`plugins/<id>/errors.log`、`plugins/<id>/load-errors.log`，另 `logs/service.log` 为 uvicorn 轮转日志。入口 `error_log.error(...)` / `error_log.plugin_load_error(...)`；`origin` 取 `core`/`api_relay`/`upstream`/`plugin`/`plugin_load`/`local_execution`。任何 `except Exception` 不得静默 `pass`。查询 `GET /api/logs/errors`。
- 缓存统一 `DATA_DIR/cache/`：`core/`（核心 `core_cache()`）与 `plugins/<id>/`（插件 `ctx.cache`），只写自己目录；内存态不落盘。归档 `DATA_DIR/archive/` 统一 `data_paths.resolve()` 读。查询/清理 `GET /api/cache/status`、`POST /api/cache/clear`。

---

## 10. 开发自检清单

1. 新增的能力是「平台协议/凭据/身份」吗？→ 写进对应插件及其唯一身份服务。
2. 新增的能力是「调度/窗口/权限/存储/协议转换」吗？→ 写进核心领域模块并更新 `ARCHITECTURE.md`。
3. 是否注册了 `provider_hub` 钩子并在钩子矩阵中登记？
4. 是否误用了核心保留路由、重复拼了身份头、另建了第二条身份路径、自起了定时器？
5. 是否把免费模型的额度耗尽当成了账号级失效？
6. `python3 scripts/gen_manifest.py` → `bash scripts/guard.sh` → 提交到 `main`（不改 `VERSION`）。
7. 验证一律走平台自己的 API（`/api/platform/*` 或 `/v1/chat/completions`），不写脚本直打上游。
