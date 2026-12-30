# Credit Atlas 插件开发规范（Python v1）

本规范参考 DSH（DeepSeek Harness）的 Cordis 插件/包布局设计，并结合本项目 Python 3.12 + FastAPI 运行时落地：

- **每个功能都是一个独立插件**（后端 Python 路由 + 可选前端 UI 模块）。
- **插件通过目录挂载热插拔**：`PLUGIN_DIR=/app/plugins/py`（宿主 `./plugins/py` 只读）与 `USER_PLUGIN_DIR=/app/data/plugins`（宿主 `./data/plugins` 可写），新增或修改 `.py` 后由 `PluginManager.load()` 自动 reload，不重启后端容器、不中断 `/v1/*` 转发链路。前端 UI 模块仍在 `./plugins/ui`。
- **插件失败隔离**：单个插件加载失败只记录到 `errors` 并跳过，不影响其他插件与核心服务。

## 1. 插件文件结构

```
plugins/
  <plugin-id>.py          # 后端插件入口（必须，顶层 *.py）
  py/<plugin-id>.py       # 内置 Python 插件布局（与顶层等价）
  ui/<plugin-id>.js       # 可选：前端 UI 模块（ES Module，仍为 .js）
  <plugin-id>/            # 可选：插件私有资源目录
```

- 文件名建议与 `id` 一致，只允许 `[a-zA-Z0-9_-]`。
- 后端入口路径：`/app/plugins/<file>.py` 或 `/app/plugins/py/<file>.py`。
- 前端模块 URL：`/api/ui/plugins/<plugin-id>/module`（由后端读取 `plugins/ui/<plugin-id>.js` 返回，`Content-Type: text/javascript; charset=utf-8`，`cache-control: no-store`）。

## 2. 后端插件入口契约（Python）

```python
# plugins/py/<plugin-id>.py
plugin = {
    "id": "hello-ui",                       # 必填，唯一，[a-zA-Z0-9_-]
    "name": "示例插件页",                     # 展示名
    "version": "1.0.0",                     # 语义化版本
    "apiVersion": 1,                        # 插件 API 版本，目前仅支持 1
    "description": "...",                   # 功能说明
    "capabilities": ["analytics"],          # 能力标签（供前端/管理页展示）
    "ui": {                                 # 可选：前端热插拔页面描述
        "id": "hello-ui",
        "title": "示例插件页",
        "description": "...",
        "module": "/api/ui/plugins/hello-ui/module",
        "icon": "bolt",
    },
    "configSchema": {                       # 可选：Config Schema（JSON Schema 子集校验）
        "type": "object",
        "properties": {"note": {"type": "string", "default": ""}},
        "additionalProperties": False,
    },
    "on_load": on_load,                     # 或 onLoad / apply
}

def on_load(ctx):
    ctx.register_route("GET", "/api/plugins/hello-ui", lambda request: {"ok": True})
```

同时兼容 Cordis 风格导出：`def apply(ctx, config)`、`inject = [...]`、`Config = {...}`（按文件名为 `id`，
配置注入来自 `PluginConfigStore`）。`on_load` / `onLoad` / `apply` 三选一即可。

### ctx 能力

| 成员 | 说明 |
|---|---|
| `ctx.register_route(method, path, handler)` | 注册后端 HTTP 路由；`handler(request) -> object`（自动 JSON 响应）。推荐命名空间 `/api/plugins/<id>/*`。 |
| `ctx.registerRoute(method, path, handler)` | `register_route` 的驼峰别名。 |
| `ctx.db` | `app.db.db`（PyMySQL 连接池，提供 `query/one/execute`）。 |
| `ctx.auth` / `ctx.security` | 认证/用户/API Key 模块（`app.security`）。 |
| `ctx.store` | 用量统计 Store（`app.store`）。 |
| `ctx.cache` | **插件专属 CacheStore**（`DATA_DIR/cache/plugins/<plugin_id>/`）：`read(name, default)` / `write(name, value)` / `delete(name)` / `path(name)` / `dir()`；写不到别的插件目录。详见第 10b 节。 |
| `ctx.rbac` | RBAC 策略（`app.security.rbac`）。 |
| `ctx.platform` | 核心平台数据（`app.platform_state`）。 |
| `ctx.config` | 通过 Config Schema 校验后的插件配置字典。 |
| `ctx.logger` | 日志（默认 `logging.getLogger("credit_atlas.plugins")`）。 |
| `ctx.effect(fn)` / `ctx.on(event, fn)` | 预留生命周期/事件钩子（v1 不主动触发，供后续版本）。 |

### Config Schema 校验

`PluginConfigStore.validate_config(schema, config)` 在插件加载与 `PUT /api/plugins/{id}/config` 时执行，
支持 `type`（object/string/number/integer/boolean/array）、`required`、`properties`、`enum`、
`default`、`minimum`/`maximum`、`minLength`/`maxLength`、`additionalProperties`。
校验失败时插件不加载（错误写入 `/api/plugins` 的 `errors`），配置接口返回 400。

### 路由与安全约定

- 核心路由 `/api/platform/*`、`/api/users`、`/api/auth/*`、`/v1/*` 保留给核心与内建业务，不通过插件重复注册。
- 插件路由 `/api/plugins/<id>/*` 中，只有白名单（`framework-status`、`provider-registry`、`monitor`、`analytics`、`user-management`、`relay`、`hotcheck-test`、`hello-ui`）允许匿名只读；其他插件路由默认需要管理员 JWT。
- 禁止在插件内写死容器/宿主 IP（由 `NETWORKING.md` 约定，`scripts/guard.sh` 会拦截）。

## 3. 前端 UI 插件契约

后端在 `plugin.ui.module` 声明模块路径；前端控制台登录后调用 `GET /api/ui/plugins` 获取清单，动态添加侧栏「插件」分组导航并 `import()` 模块。

```js
// plugins/ui/<id>.js
export function mount(root, ctx) {
  root.innerHTML = '<section class="card">...</section>';
  // 可异步调用 ctx.api('/api/plugins/<id>/...') 获取数据
  return () => { /* 可选清理函数：离开视图时调用 */ };
}
```

`ctx` 提供：`api(path, options)`（自动带 JWT/API_BASE）、`apiUrl(path)`、`toast(title,msg,type)`、`esc(text)`、`icon(name)`、`state`。

前端插件要求：
- 所有用户可见文本建议走 `ctx`/现有 i18n key 或简中，样式沿用 `.card / .card-head / .card-body / .kpi-grid` 等主题类；
- 不替换应用根节点、不阻塞主视图、异步请求需在 cleanup 中标记失效（示例见 `plugins/ui/hello-ui.js`）；
- 模块加载失败只在当前页面显示错误，不影响控制台其他功能。

## 4. 从 DSH 借鉴的架构要点

| DSH（Cordis）机制 | 本项目落地 |
|---|---|
| bundle/package + manifest 声明 | Python 插件 `plugin = {...}`（id/name/version/apiVersion/capabilities/ui） |
| `apply(ctx, config)` 生命周期与 registrations-as-effects | `on_load/onLoad/apply` + `register_route`；预留 `ctx.effect/on` |
| 按依赖 `inject` 决定是否激活 | `capabilities` 能力声明；核心 ctx 已注入平台服务 |
| Host 插件 + Client 插件（UI 模块）分离 | 后端 `plugins/py/*.py` + 前端 `plugins/ui/*.js` 动态 import |
| 插件安装/启停/重载状态持久化 | 只读内置目录 + 可写用户目录 + `plugin-manager.json` 状态 + 文件哈希检测，自动 reload；UI 显示清单来自 `/api/plugins` |
| 配置 schema `Config` 校验与展示 | `PluginConfigStore` JSON Schema 子集校验 + `PUT /api/plugins/{id}/config` |
| 插件页面列表与元数据（title/description/icon） | `/api/ui/plugins` 与 `/api/plugins` 返回 `ui` 元数据 |

## 5. 生命周期与热加载

1. 启动：`backend_py/app/api.py` 的 `lifespan` 构造 `PluginManager(settings)` 并调用 `load()`，扫描内置与用户插件目录，逐个加载 `.py` 并调用 `on_load`/`onLoad`/`apply`；成功则把 `routes` 挂到 FastAPI，失败仅记录到 `errors`。
2. 热加载：`POST /api/hot-reload/apply` 触发 `load(force=True)`，按文件 mtime/size + 内容哈希检测变化并原子替换路由表，不重启容器、不断开已建立连接。
3. 原子性：新路由表全部构建完成后才替换旧表；加载中的请求继续使用旧 handler，避免转发链路中断。
4. UI 更新：新增/修改 `plugins/ui/<id>.js` 后前端刷新即生效（`cache-control: no-store`）。

## 6. 示例

参见 `plugins/py/hello_ui.py` + `plugins/ui/hello-ui.js`：新增后端路由 `GET /api/plugins/hello-ui` 与前端页面「示例插件页」，无需重建任何容器。

## 7. 插件管理 HTTP API（前端 / 脚本对接）

前端控制台与外部脚本通过下面这组管理接口「增删改查」插件：列表、详情、安装（新建）、更新、启停、配置读取/保存、卸载。**除 UI 模块静态读取外，全部要求管理员身份（`admin` / `superadmin`）**。

### 连接方式

| 项 | 值 |
|---|---|
| 同源地址（浏览器，推荐） | `http://192.0.2.10:18080`（前端容器同源反代 `/api`、`/v1` 到后端；页面内直接用相对路径 `api('/api/plugins')`） |
| 直连后端 | `http://192.0.2.10:3100`（或 `192.0.2.11:3100`） |
| 路径前缀 | `/api/plugins` 主路径；`/v1/api/plugins` 为等价别名（`/v1/api/*` → `/api/*`），两者返回一致 |
| 认证 | 先 `POST /api/login` `{"user":"<管理员>","pass":"<密码>"}` 取 `token`（JWT，约 15 分钟有效，另有 HttpOnly `ct_refresh` Cookie 可 `POST /api/auth/refresh` 轮换），之后每个请求带 `Authorization: Bearer <token>` |
| 请求体 | `Content-Type: application/json` |
| 成功响应 | `{"ok":true,...}` 或资源对象；错误为 `{"error":"可读错误"}`，HTTP 400/401/403/404 |

curl 示例：

```bash
BASE=http://192.0.2.10:18080
TOKEN=$(curl -s -X POST $BASE/api/login -H 'content-type: application/json' \
  -d '{"user":"admin","pass":"<你的管理员密码>"}' | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])')
H="Authorization: Bearer $TOKEN"
curl -s "$BASE/api/plugins" -H "$H"
```

前端 `console.html` 里用封装好的 `api()`：

```js
const list = await api('/api/plugins');                       // 查列表
const detail = await api('/api/plugins/' + id + '/detail');   // 查详情（含源码/配置）
await api('/api/plugins', { method: 'POST', body: { id, code, uiCode } });
await api('/api/plugins/' + id, { method: 'PUT', body: { code, uiCode } });
```

### 接口总览

| 操作 | 方法 | 路径 | 请求体 | 说明 |
|---|---|---|---|---|
| 查（列表） | GET | `/api/plugins` | — | `{routes:[...], plugins:[{id,name,version,apiVersion,description,capabilities,ui,config,configSchema,routes,builtin,enabled}], errors, slots}`；`errors` 为加载失败插件及原因 |
| 查（详情） | GET | `/api/plugins/{id}/detail` | — | `{ok,id,plugin,enabled,config,configSchema,code,uiCode,hasUi,installed,builtin,file}`：含后端源码 `code`、UI 源码 `uiCode`，供前端编辑表单回填 |
| 查（配置） | GET | `/api/plugins/{id}/config` | — | `{ok,id,config,configSchema}`；`config` 已合并 `configSchema` 里的默认值 |
| 增（安装） | POST | `/api/plugins` | `{id, code, uiCode?}` | 写入用户插件目录（`USER_PLUGIN_DIR`，0600），自动启用并热加载；同 ID 已存在则覆盖（可用于覆盖内置插件） |
| 改（源码） | PUT / PATCH | `/api/plugins/{id}` | `{code?, uiCode?}` | 仅允许修改**用户目录已安装**插件；内置插件只读，返回 `400` `{ok:false,builtin:true}`，请用同样 ID `POST /api/plugins` 安装覆盖副本；`uiCode` 传空串可删除 UI 模块 |
| 改（配置） | PUT | `/api/plugins/{id}/config` | `{config:{...}}` | 按该插件 `configSchema` 校验并持久化到 `data/plugin-configs.json`，成功后触发重载；校验失败返回 400 与 `error` |
| 改（启停） | POST | `/api/plugins/{id}/enable` 或 `/disable` | — | `enable` 从 `data/plugin-manager.json` 的 `disabled` 移除；`disable` 写入禁用表并重载 |
| 删（卸载） | DELETE | `/api/plugins/{id}` | — | 用户安装插件：删除 `py` 与 `ui` 文件并清配置；**内置插件**不可删，退化为「停用」并返回 `{ok:true,disabledInstead:true}` |
| 重载 | POST | `/api/hot-reload/apply` | `{dryRun?}` | 重新扫描插件目录并原子替换路由表 |
| 查（UI 清单） | GET | `/api/ui/plugins` | — | 已认证即可；只列 `ui.module` 存在的已启用插件 |
| 查（UI 模块） | GET | `/api/ui/plugins/{id}/module` | — | 公开静态，返回浏览器 ES Module（`text/javascript`，`no-store`） |

### 代码示例：安装 → 改代码 → 改配置 → 卸载

```bash
# 安装（新建）
curl -s -X POST "$BASE/api/plugins" -H "$H" -H 'content-type: application/json' -d '{
  "id": "demo-plugin",
  "code": "def on_load(ctx):\n    ctx.register_route(\"GET\", \"/api/plugins/demo-plugin\", lambda req: {\"ok\": True, \"plugin\": \"demo-plugin\"})\n\nplugin = {\"id\": \"demo-plugin\", \"name\": \"Demo\", \"version\": \"1.0.0\", \"apiVersion\": 1, \"description\": \"demo\", \"capabilities\": [\"status\"], \"on_load\": on_load}\n",
  "uiCode": "export function mount(root){ root.innerHTML = '<p>demo</p>'; }"
}'

# 查详情 / 配置
curl -s "$BASE/api/plugins/demo-plugin/detail" -H "$H"
curl -s "$BASE/api/plugins/demo-plugin/config" -H "$H"

# 改代码（PUT 也支持 PATCH）
curl -s -X PUT "$BASE/api/plugins/demo-plugin" -H "$H" -H 'content-type: application/json'   -d '{"code":"<新的完整 Python 插件源码>","uiCode":"<新的 UI 模块源码或空串>"}'

# 改配置（按插件 configSchema 校验）
curl -s -X PUT "$BASE/api/plugins/demo-plugin/config" -H "$H" -H 'content-type: application/json'   -d '{"config":{"greeting":"hello"}}'

# 启停
curl -s -X POST "$BASE/api/plugins/demo-plugin/disable" -H "$H"
curl -s -X POST "$BASE/api/plugins/demo-plugin/enable" -H "$H"

# 卸载
curl -s -X DELETE "$BASE/api/plugins/demo-plugin" -H "$H"
```

### 错误与边界

- 未登录：`401 {"error":"未授权：请登录或提供 API Key"}`；非管理员：`403 {"error":"需要管理员权限"}`。
- 插件 ID 仅允许 `[a-zA-Z0-9_-]{1,64}`，非法 ID 返回 400。
- 插件加载失败（语法错误、`plugin` 字段不合法、`configSchema` 校验失败等）不会中断其他插件：失败项出现在 `GET /api/plugins` 的 `errors[id]`，`plugins` 列表不含该项，修复源码后再 `PUT` 或 `POST /api/hot-reload/apply` 即可恢复。
- `GET /api/plugins/{id}` 这种两段路径留给插件自有状态路由（例如 `/api/plugins/workbuddy`），核心管理 CRUD 统一使用 `/detail`、`/config` 等子路径，互不冲突。


## 8. 核心与插件的职责边界（强制规范）

**一句话原则：核心负责「决策与调度」，插件负责「协议与凭据」。** 任何平台专有逻辑都不进核心；任何跨账号调度、轮换、冷却、定时、权限判定都不进插件。

### 8.1 核心提供的能力（全部在 `backend_py/app`）

| 核心模块 | 职责 | 插件不得自行实现 |
|---|---|---|
| `gateway.py` | 统一转发引擎 `_relay_provider`：虚拟 Key 鉴权、模型目录路由、账号筛选与排序、会话亲和、账号级/全局并发槽位、超时与流式首块确认、15s keep-alive、失败冷却与账号-模型冻结、401 失效判定、429 限流粒度、请求日志 | 账号轮换、冷却、重试、并发控制、超时调度、流式保活 |
| `api.py::_refresh_scheduler_loop` / `_due_account_ids` | **续期唯一决策者**：按「总有效期 >12h → 到期前 12h；≤12h → 到期前 1h」裁定待续账号，每分钟检查、`refreshIntervalMs` 调度、并发锁、结果写 `refreshState` | 判断到期窗口、决定何时续期、自己起定时器 |
| `checkins.py` | 签到调度：每日错峰、自动签到、手动签到、新增/重新授权成功后自动签到一次（`checkin_after_grant`）、签到历史写 `platform.json` | 自己决定何时签到、自己写签到历史 |
| `account_probe.py` | 账号探测框架与 `apply_probe` 写回 `healthy/status` | 自己改 `platform.json` 的 `healthy/status` |
| `rate_refresh.py` | 费率汇总与写回 | 自己写 `models.entries[].bindings[].creditMultiplier` |
| `account_login.py` | 授权会话框架（10 分钟 TTL）；授权成功后由核心调用 `persist_account` → `_probe_saved_account` → `checkin_after_grant` | 自己触发签到或探测 |
| `protocols.py` | `/v1/messages`（Anthropic↔OpenAI）、`/v1/responses`、`/v1/messages/count_tokens` 协议转换 | 在插件里做跨协议网关转换 |
| `audio.py` | `/v1/audio/speech`、`/v1/audio/transcriptions` 经 comfyfleet 的 TTS/ASR | 在网关插件里自建音频队列 |
| `model_sync.py` / `api.py::_model_item` | 模型能力默认值与生成类能力推导（`input_modalities`、`output_modalities`、`capabilities`） | 绕过核心自行改写模型目录 |
| `api.py::device` 路由 | 设备身份派生/自定义/轮换与 `deviceSalt` | 自己生成或轮换 `device` 字段 |

### 8.2 插件职责边界

插件**只做**这几件事：

1. 协议级单账号 attempt（`prepare_account` / `stream_attempt` / `complete_attempt`）；
2. 平台专有凭据读写与原子写回；
3. 平台专有只读查询（探测、费率、余额、用量、负载、搜索）；
4. 平台专有操作（签到一次、令牌交换一次、授权会话换取令牌、设备相关请求）；
5. 前缀为 `/api/plugins/<id>/*` 的自有管理/调试路由。

插件**禁止**：

- 禁止在插件里设置定时器、后台循环、或按时间决定是否执行（调度归核心）；
- 禁止在插件里按账号池轮换或重试其他账号（选号归核心）；
- 禁止直接修改 `platform.json` 的 `healthy/status` 作为调度依据（探测写回由核心 `apply_probe` 完成；`refreshRevoked` 这类凭据级标记例外，由插件随凭据写回）；
- 禁止注册 `/api/platform/*`、`/api/users`、`/api/auth/*`、`/v1/*` 等核心保留路由；
- 禁止以 `collectAccountUsage` 等未实现的能力名虚报 manifest `capabilities`。

### 8.3 供应商插件钩子契约（`provider_hub`）

在 `on_load(ctx)` 中通过 `ctx.register_provider(platform, hooks)`（或 `ctx.provider_hub.register`）注册。插件重载时核心先 `clear()` 再重新注册。

| 钩子键 | 形态 | 职责与边界 |
|---|---|---|
| `platform` | string | 账号 `platform` 显示名，如 `WorkBuddy`；核心按小写 key 查找 |
| `tag` | string | 模型别名后缀，如 `wb`（`/v1/models` 中为 `{modelId}-wb`） |
| `prepare_account` | `sync (acc) -> handle \| None` | 为单账号准备协议凭据/会话句柄；返回 None 表示不可用；不做选号 |
| `stream_attempt` | `(handle, model_id, body, timeout_ms) -> AsyncIterator[dict]` | 单账号协议级流式 attempt：产出归一化 OpenAI SSE chunk（含 usage/finish_reason/tool_calls） |
| `complete_attempt` | `async (handle, model_id, body, timeout_ms) -> (result, usage)` | 单账号协议级非流式 attempt |
| `on_success` | `sync (acc, entry, model_id)` | attempt 成功后的回调（如记录免费配额窗口） |
| `on_rate_limit` | `sync (acc, entry, model_id, msg)` | 429 时的回调（如记录配额重置窗口）；核心同时做账号-模型冻结与冷却 |
| `relay`（兼容保留） | `async (request, vkey, entry, model, body, path, started)` | 仅兼容旧插件整段接管；**新插件不应提供**，转发引擎由核心持有 |
| `login_start` | `async (region_or_account)` | 发起授权登录，返回 `{ok, loginId, authUrl, ...}` |
| `login_poll` | `async (session)` / `async (login_id)` | 轮询授权会话；核心 `account_login.poll_login` 与 `_plugin_login_poll` 调用，返回 `{state:"done", account}`；成功后由核心落库、探测、签到 |
| `persist_account` | `sync (acc) -> dict` | 授权成功后把凭据写回供应商凭据池与账号行；**不得**触发签到或调度 |
| `save_credential` | `sync (account, account_id, token, body, aid) -> {ok}` | 手动导入 accessToken 时写供应商凭据文件；核心负责探测与签到 |
| `checkin` | `async (account) -> dict` | **对单个账号执行一次签到**，返回 `{ok,status,message}`；调度、错峰、历史记录由核心 `checkins.py` 负责 |
| `probe` | `async (account) -> {ok,status,error}` | 只读探测单账号凭据是否有效；写回由核心 `apply_probe` 完成 |
| `refresh` | `async (force=False, ahead_ms=None, account_ids=None) -> list[dict]` | **纯协议级令牌交换**：核心已裁定到期窗口并传入 `account_ids` 白名单（force=True 时 `account_ids=None` 表示全量）；插件只对这些账号交换令牌、原子写回、返回逐账号结果，**不做窗口判断、不做定时、不加跨账号重试**。一次性轮换 token 须在插件内用 `asyncio.Lock` 串行化 |
| `fetch_rates` | `async () -> {ok,rates,reasoning?,error}` | 只读平台倍率目录；核心 `rate_refresh.refresh_platform_rates` 汇总写回 |
| `collect_usage` | `async (days) -> {rows,errors}` | 平台用量行；核心 `collectors.run_poll_once` 写 `credits_detail`。**先写 balances 再调 usage**，插件可读取刚落库的余额快照做差分 |
| `collect_balances` | `async () -> {balances,expireLots,grantedLots,errors}` | 平台余额与额度包；核心负责写库 |
| `count_tokens` | `(body, entry) -> {input_tokens}`（可选） | 官方 token 计数；核心 `/v1/messages/count_tokens` 优先调用，缺失时本地估算 |
| `search` | `async (query, max_results, agentic) -> {ok,...}` | 联网搜索（`/search`、`/web_search` 与 `/api/platform/web-search/test`） |
| `search_status` | `sync () -> {accounts, ready}` | 可用账号统计 |
| `free_quota_tick` | `async () -> {checked, activated}` | 免费模型配额窗口重激活；由核心调用 |
| `tick` | `async () -> dict` | 通用后台回调（核心 `provider_hub.tick_loop` 约每 60 秒调用）；仅用于无状态维护，不做账号轮换 |
| `keepalive` | `async (account) -> {ok,status,error}` | **反代平台专用**：只做一次协议级只读请求（如 `users/current`）让平台顺带续期登录态；节拍/开关/空闲判定/记账全在核心 `keepalive.py`，插件不得自起定时器 |
| `direct_test` | `async (body) -> dict` | 供应商直连测试 |

### 8.4 续期机制（核心权威实现）

1. 核心 `settings.refreshEnabled` + `refreshOwnerAcknowledged` 控制开关，`refreshIntervalMs` 控制检查间隔（线上 3600000，即 1 小时）。
2. 核心 `_due_account_ids(data, force)` 按账号 `expiresAtMs` 与凭据总有效期（`obtainedAtMs`/`lifetimeMs`，缺失时按 >12h）裁定：
   - 总有效期 **> 12 小时** → 到期前 **12 小时** 才续；
   - 总有效期 **≤ 12 小时** → 到期前 **1 小时** 才续；
   - 不在窗口内一律不碰，避免频繁刷新导致一次性 refresh token 被平台判 revoked。
3. 核心持 `_REFRESH_DUE_LOCK` 串行化每轮续期，避免两个 `force` 请求重叠；对每个提供了 `refresh` 钩子的平台，只传核心选出的 `account_ids` 白名单。
4. 插件按白名单做令牌交换并原子写回，返回逐账号结果；核心汇总写 `refreshState`。
5. 手动路由：`POST /api/platform/accounts/refresh`（`{"force":true}` 全量）与 `POST /api/platform/accounts/{id}/refresh`（单账号，无 refreshToken 返回 409）。

### 8.5 自动签到机制（核心权威实现）

1. 新增账号导入 `POST /api/platform/accounts/import` 成功后，核心立即 `checkin_after_grant(aid, platform)`。
2. 授权登录 `POST /api/platform/account-login/{login_id}/poll` 返回 `state="done"` 后，核心依次 `persist_account` → `_probe_saved_account` → `checkin_after_grant()`；按 `uid/userId/nickname/accountName/account/accountId/id` 全字段定位落库账号行，响应附 `checkin` 字段。
3. 后台 `checkins.checkin_scheduler_loop` 按 `checkinIntervalMs` 逐一错峰签到，每天每个账号成功一次后不重复。

### 8.6 转发引擎与高并发（核心持有）

- 通用转发引擎位于核心 `backend_py/app/gateway.py::_relay_provider`：账号排序/冷却轮换、会话亲和、429 只冻结「账号-模型」不再整号冷却、401 失效判定、首块确认后再向客户端发送（账号失败可无损切换）、15 秒 keep-alive、`[DONE]` 兜底、请求日志均由核心完成。供应商插件只提供协议级单账号 attempt（`prepare_account`/`stream_attempt`/`complete_attempt`）。
- 并发限制：`platform.json` 的 `settings.accountMaxConcurrency`（每账号同时在途默认 8）与 `settings.relayMaxConcurrency`（进程全局默认 128），也可用环境变量 `RELAY_ACCOUNT_MAX_CONCURRENCY` / `RELAY_GLOBAL_MAX_CONCURRENCY` 配置；超限请求在等待上限内排队，超时按线上游错误处理。
- 请求日志 `gateway.log_request` 通过有界队列 + 独立线程写 MySQL，不阻塞事件循环；流式生成器 `finally` 保证释放上游连接与并发槽位。
- WorkBuddy 直连使用按事件循环复用的共享 `httpx.AsyncClient` 连接池（`max_connections=256`、`max_keepalive_connections=64`）。

约定：

- 核心通过 `plugin_manager` 把 `provider_hub` 模块和 `register_provider` 回调注入 `ctx`；未注册任何插件平台时相关转发/登录/签到/搜索返回明确错误或忽略，不影响核心其它链路。
- 钩子函数内部如需核心能力（`platform_state`、`gateway`、`config`、`account_login` 等），可用 `plugins/py/*_impl/_core.py` 的 `core(name)` 做容器（`app.*`）与仓库（`backend_py.app.*`）双布局导入。
- 插件可用的核心内部接口只有这些模块（`core("模块名")`）：`platform_state`（`get_platform`/`save_platform`/`update_platform`/`get_settings`）、`accounts`（`find_account`/`find_account_by_any`/`account_identity_keys`/`accounts_for_platform`/`grant_account_keys`）、`device`（设备身份）、`gateway`（冷却/冻结）、`account_login`（会话）、`config`、`error_log`、`data_paths`（归档路径解析 `resolve`/`resolve_read`）、`wb_token_store`（WorkBuddy refreshToken 加密库：`load_tokens`/`put_tokens`/`update_expiry`/`mark_revoked`，仅进程内可解密；accessToken 留 vault 文件明文供中转直读）。**插件不得 import `app.api` / `routers/*`；不得反向 import 核心路由函数**；需要新的核心能力时先加到对应领域模块并在 `ARCHITECTURE.md` 第五节「模块间调用接口」登记，再通过 `core(name)` 调用。
- 供应商实现位于 `plugins/py/workbuddy.py` + `workbuddy_impl/`、`plugins/py/trae.py` + `trae_impl/`、`plugins/py/minimax.py` + `minimax_impl/`、`plugins/py/deepseek_web.py` + `deepseek_web_impl/`；核心 `backend_py/app` 不再包含平台协议代码，`BUILTIN_PROVIDERS` 为空，供应商清单全部来自插件 manifest。


## 9. 启动校验、失败隔离与错误日志

参考 DSH 的插件启动保护，`PluginManager.load()` 对每个插件按阶段逐项校验，任一阶段失败都不会中断其它插件或系统启动：

| 阶段 | 校验内容 |
|---|---|
| `read` | 读取插件 `.py` 源码（权限/编码/缺失） |
| `syntax` | `compile()` 语法预检 |
| `import` | 模块加载执行（捕获任意异常，含 `SystemExit` 等 BaseException） |
| `manifest` | 必须有 `plugin` 字典（或 `default`/`apply` 兼容入口）；`id` 合法且不重复；`apiVersion==1`；`capabilities` 为数组、`ui`/`configSchema` 为对象、`on_load/onLoad/apply` 可调用 |
| `config` | 按 `configSchema` 校验并合并默认值 |
| `on_load` | 同步初始化（返回 awaitable 会被判为校验失败并关闭协程）；**路由与 provider 钩子先暂存，成功后才提交**，失败整体回滚，不会留下半注册路由 |

失败处理：

- `errors[pid] = "<stage>: <message>"`；`errorDetails[pid]` 含 `stage/error/traceback/file/fingerprint/at`，通过 `GET /api/plugins`、`POST /api/hot-reload/apply`、`GET /health` 的 `pluginErrors/pluginSummary` 暴露（`/health` 只暴露 id 与计数）。
- 每次失败追加写入 `DATA_DIR/plugin-errors.log`（JSONL，含堆栈），同时写容器 stdout/stderr：`[plugins] FAILED id=... stage=... error=...` 与 `[plugins] summary loaded=... failed=... quarantined=...`。
- 隔离：失败插件的文件指纹（size:mtime）记入 `data/plugin-manager.json` 的 `quarantined`；后续启动/重载在文件未变时直接跳过且错误仍然可见（`SKIP quarantined` 日志），避免反复触发故障；文件改动、`update`、重新 `install` 或管理员重新启用后自动解除隔离并重试。
- 路由冲突（两个插件注册同一 `METHOD /path`）会把后加载插件判为失败并隔离；provider 钩子冲突同理。
- 前端「插件管理」页新增「启动失败 / 已隔离插件」区域，展示阶段、错误信息与堆栈详情。

Trae / MiniMax / DeepSeek web 供应商实现同样全部插件化：`plugins/py/trae.py` + `trae_impl/`、`plugins/py/minimax.py` + `minimax_impl/`、`plugins/py/deepseek_web.py` + `deepseek_web_impl/`（均注册 `prepare_account/stream_attempt/complete_attempt` 进入核心 `_relay_provider` 通用转发引擎），核心不再包含任何平台的协议调用代码，`BUILTIN_PROVIDERS` 为空，供应商清单全部来自插件 manifest。

## 10. 报错与日志保存位置（强制规范）

**统一目录：`DATA_DIR/logs/`（容器内 `/app/data/logs`，宿主 `./data/logs`，已随 `./data:/app/data` 固化挂载）。** 全项目所有报错日志统一落此目录，按核心 / 插件分目录保存；禁止插件往 `data/` 根目录或自定义目录散落写错误文件。

```
DATA_DIR/logs/
├── core/
│   └── errors.log               # 核心所有模块错误（JSONL，10MB 自动轮转为 errors.log.1）
└── plugins/
    ├── <plugin_id>/
    │   ├── errors.log           # 该插件运行期错误（JSONL）
    │   └── load-errors.log      # 该插件安装/启动校验失败（JSONL）
    └── ...
```

写入入口：`backend_py/app/error_log.py`

- 核心：`error_log.error(event, exc, component="...", origin="core|api_relay|upstream|local_execution", **context)`
- 插件加载失败：`error_log.plugin_load_error(plugin_id, stage, exc, ...)`
- 每条 JSONL 含：`at`、`scope`（core/plugin）、`origin`（错误来源）、`component`、`pluginId`、`event`、`message`、`error`、`traceback`、`context`（时间/平台/账号/路由等上下文）。
- `origin` 取值用于快速定位「谁出的错」：
  - `core`：核心自身逻辑/调度异常
  - `api_relay`：API 网关层内部错误（如中间件兜底 500）
  - `upstream`：上游平台返回错误（401/402/429/5xx 等）
  - `plugin` / `plugin_load`：插件执行或安装加载失败
  - `local_execution`：本机执行端（如误用 shell、脚本调用错误）——不写服务日志，由执行侧直接报错
- 核心已接线的报错点：HTTP 中间件兜底、插件路由注册失败、插件管理器初始化失败、插件加载各阶段失败、网关转发失败与请求日志写库失败、续期/费率刷新/模型巡检调度异常。
- 新增插件或核心功能时，**任何 `except Exception` 不得静默 `pass`**：必须至少调用 `error_log.error(...)` 或明确记录到对应的 `errors.log`，并在 `context` 中附带平台、账号、模型、路由等可定位信息。
- 查询方式：`GET /api/logs/errors?scope=core|plugin&plugin_id=<id>&limit=100`（核心管理接口，读上述统一目录）。

## 11. 账号重复检测机制（核心持有 + 插件补充身份键）

账号池按平台唯一标识「同一真实账号」，禁止同一平台出现两条指向同一凭据的账号行。线上各平台身份口径不同，机制分两层：

1. **核心通用身份键**（`api.py::_account_identity_keys`）：`accountId`、`id`、`credentialPhone`、`phone`、`upstreamId`，以及 11 位手机号形态的 `account`。
2. **插件专有身份键**（可选钩子 `identity_keys(acc) -> list[str]`）：
   - WorkBuddy：`device.sourceMachineId` / `device.machineId`
   - Trae：`accountId` / `userId`
   - MiniMax：`account`（手机号）/ `credential.phone`
   - DeepSeek web端：`accountId` / `account` 里的 11 位手机号（`deepseek-web-13800138001` → `13800138001`）

同一平台内任一键命中即判为重复；`present=False` 或 `account=unknown` 的占位行不参与判定。

**接口**：
- `GET /api/platform/accounts/duplicates`：只读检测，返回重复组明细（平台、身份键、涉及账号行、状态、创建时间）
- `POST /api/platform/accounts/duplicates/merge`：执行合并，保留「健康 → 信息完整 → 最早创建」的一条，其余删除并把缺失字段、冷却状态合并到保留行

**防复发**：`POST /api/platform/accounts/import` 导入前先按身份键查既有账号，命中则更新既有行，不再新建重复行；授权登录 `persist_account` 落库后建议调用 `GET /api/platform/accounts/duplicates` 复核。

**排障**：若发现重复账号，先调用只读检测确认分组与保留策略，再执行合并；合并后 `requests` 历史与 `checkins` 历史仍保留原账号 ID 记录，不丢失审计线索。


## 12. 反代平台（DeepSeek web端）会话保活机制

**为什么需要**：WorkBuddy / Trae / MiniMax 是 OAuth 类供应商，凭据带 refresh token，核心按「到期前 12h / 1h」窗口调 `refresh` 钩子换新。DeepSeek web 这类**网页反代**平台没有 refresh token 端点（`chat.deepseek.com` 只有 `auth_token/list`、`revoke`、`check_device`），它的登录态 `userToken` 是**用一次顺延一次**：每次请求平台都会把有效期往后延；长期不调用就过期。所以需要「长期不用时替它用一下」的心跳。

**分层（与第 8 节一致）**：

| 层 | 职责 | 位置 |
|---|---|---|
| 核心 | 调度节拍、开关、空闲判定、状态记账 | `backend_py/app/keepalive.py` |
| 插件 | 只做一次只读协议请求 | `deepseek_web_impl/relay.py::keepalive(acc)` |

**核心实现**：

- `keepalive_scheduler_loop()`：启动 15 秒后首轮，之后每 `settings.keepaliveIntervalMs`（默认 6 小时）检查一轮。
- 只对注册了 `keepalive` 钩子的平台（当前 `DeepSeek web端`）的 `enabled & present` 账号执行。
- **空闲判定** `account_idle_ms(acc)`：取「进程内最近一次真实调用时间（`gateway` 成功路径 `note_activity`）」「`account.lastUsedAt`」「`account.keepalive.lastRunAt`」的最新者；距今超过 `settings.keepaliveIdleMs`（默认等于 interval）才保活。
- 结果写回 `account.keepalive = {lastRunAt,lastStatus,lastError}`；成功即视为登录态已续期。
- 开关：`settings.keepaliveEnabled`（默认开）、`settings.keepaliveOwnerAcknowledged`（默认确认，与签到的唯一写入者确认同构）。
- 异常写 `logs/core/errors.log`（event `keepalive_scheduler_tick_failed`）。

**插件只需实现**：

```python
async def keepalive(acc: dict) -> dict:
    cred = _cred_for(acc)
    good = await dsw.verify(cred)        # GET /api/v0/users/current
    return {"ok": True, "status": "active", "error": ""} if good else            {"ok": False, "status": "invalid", "error": "token 已失效，请重新授权"}
```

**管理接口**：

- `GET /api/platform/accounts/keepalive`：查看各反代账号的 `keepalive` 状态与 `idleMs`、平台清单与 settings
- `POST /api/platform/accounts/keepalive/run`：立即跑一轮；`{"force": true}` 忽略空闲判定，全量跑一次

**与 `refresh` 钩子的关系**：`refresh`（3 天软有效期，到期前 12h 触发）负责把本地 `expiresAtMs` 顺延并写回凭据池；`keepalive` 只负责「长期没被调用时，用一次只读请求把平台侧登录态续上」。两者都调 `verify`，但语义不同：refresh 是到期窗口的账期续期，keepalive 是活动心跳。插件可以只实现 keepalive（无 refresh 能力时），也可以两者都实现（DeepSeek web 当前两者都有）。


## 10b. 统一缓存目录（DATA_DIR/cache/）

**根目录统一、按归属分目录**（与日志同一套思路）：

```
DATA_DIR/cache/                  # 容器 /app/data/cache，宿主 ./data/cache
├── core/                        # 核心自己的落盘缓存（core_cache()）
└── plugins/<plugin_id>/         # 插件专属缓存（ctx.cache = plugin_cache(plugin_id)）
```

- 实现：`backend_py/app/cache_store.py`（`CacheStore.read/write/delete/path/dir`，原子写 tmp+os.replace，读写异常返回默认值）。
- **插件**：在 `on_load(ctx)` 里拿 `ctx.cache`，**只能写自己 `plugins/<id>/` 这一层**；不要自己拼 `DATA_DIR` 路径、不要在 `data/` 根目录建新文件。
- **核心**：用 `cache_store.core_cache()`；不要散落写 `DATA_DIR/*.json` 作为缓存。
- **「内存态」不进这个目录**：只活在本进程里的短期结构（如网关会话亲和 `_AFFINITY`、keepalive `_LAST_USED`、TOTP 待确认 `_TOTP_PENDING`）属于内存缓存，不落盘；需要跨重启保留的才落 `DATA_DIR/cache/`。
- **归档区 `DATA_DIR/archive/`**（历史遗留已归位，统一 `data_paths.resolve()` 读，旧根路径仍兼容回退）：
  - `archive/analysis/`：`efficiency.json`（analyze_efficiency.py）、`lot-baseline.json` / `lot-snapshot.json`（MiniMax 额度包基线/快照）、`session-map.json`（build_session_map.py）
  - `archive/hosts/tokens|sessions/<host>.json`：`fetch_hosts.sh` 每小时 SSH 抓取的主机快照
  - `archive/legacy/`：`audit.log`（/api/platform/audit 读）、`hot-reload.json`（/api/hot-reload/status 读）、`usage.sqlite`（旧账单库，0 字节死文件）、`task-plugins/`（空目录）、`plugin-errors.log`（兜底）
  - `archive/reference/phone-map.json`：账号→手机号映射（`accounts._load_phone_map`、插件 collect 读）
- 管理接口：`GET /api/cache/status`（看各层文件数/字节）、`POST /api/cache/clear`（`{"pluginId":"..."}` 只清某插件，省略清全部）。
- 新增落盘缓存必须落本目录对应子目录，并在 `ARCHITECTURE.md`「数据归属」表登记一行。
