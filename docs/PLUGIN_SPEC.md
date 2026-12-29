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
| `ctx.cache` | 缓存预留接口。 |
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
| 同源地址（浏览器，推荐） | `http://192.168.188.11:18080`（前端容器同源反代 `/api`、`/v1` 到后端；页面内直接用相对路径 `api('/api/plugins')`） |
| 直连后端 | `http://192.168.188.11:3100`（或 `192.168.1.5:3100`） |
| 路径前缀 | `/api/plugins` 主路径；`/v1/api/plugins` 为等价别名（`/v1/api/*` → `/api/*`），两者返回一致 |
| 认证 | 先 `POST /api/login` `{"user":"<管理员>","pass":"<密码>"}` 取 `token`（JWT，约 15 分钟有效，另有 HttpOnly `ct_refresh` Cookie 可 `POST /api/auth/refresh` 轮换），之后每个请求带 `Authorization: Bearer <token>` |
| 请求体 | `Content-Type: application/json` |
| 成功响应 | `{"ok":true,...}` 或资源对象；错误为 `{"error":"可读错误"}`，HTTP 400/401/403/404 |

curl 示例：

```bash
BASE=http://192.168.188.11:18080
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


## 8. 供应商插件钩子契约（provider_hub）

核心只保留通用网关、登录会话框架、签到调度、账号探测框架与费率刷新汇总；具体平台的协议能力由供应商插件在 `on_load(ctx)` 中通过 `ctx.register_provider(platform, hooks)`（或 `ctx.provider_hub.register`）注册到 `backend_py/app/provider_hub.py`。插件重载时核心先 `clear()` 再重新注册。

| 钩子键 | 形态 | 说明 |
|---|---|---|
| `platform` | string | 账号 `platform` 显示名，如 `WorkBuddy`；核心按小写 key 查找 |
| `tag` | string | 模型别名后缀，如 `wb`（`/v1/models` 中为 `{modelId}-wb`） |
| `prepare_account` | `sync (acc) -> handle \| None` | 为单账号准备协议凭据/会话句柄；返回 None 表示该账号不可用（如缺凭据） |
| `stream_attempt` | `(handle, model_id, body, timeout_ms) -> AsyncIterator[dict]` | 单账号协议级流式 attempt：产出归一化 OpenAI SSE chunk（含 usage/finish_reason/tool_calls） |
| `complete_attempt` | `async (handle, model_id, body, timeout_ms) -> (result, usage)` | 单账号协议级非流式 attempt |
| `on_success` | `sync (acc, entry, model_id)` | attempt 成功后的回调（如记录免费配额窗口） |
| `on_rate_limit` | `sync (acc, entry, model_id, msg)` | 429 时的回调（如记录配额重置窗口）；核心同时做账号冷却与模型冻结 |
| `relay`（兼容保留） | `async (request, vkey, entry, model, body, path, started)` | 仅兼容旧插件整段接管转发；**新插件不应再提供**，转发引擎由核心持有 |
| `login_start` | `async (region_or_account)` | 发起授权登录，返回 `{ok, loginId, authUrl, ...}` |
| `login_poll` | `async (session)` | 轮询会话；核心 `account_login.poll_login` 在会话 `platform` 不是 Trae 时调用 |
| `persist_account` | `sync (acc) -> dict` | 授权成功后把账号写入凭据池与 `platform.json` |
| `save_credential` | `sync (account, account_id, token, body, aid) -> {ok}` | 手动导入 accessToken 时写入供应商凭据文件 |
| `checkin` | `async (account) -> dict` | 每日签到；核心 `checkins.checkin_account` 按账号 platform 调用 |
| `probe` | `async (account) -> {ok,status,error}` | 只读账号探测 |
| `fetch_rates` | `async () -> {ok,rates,reasoning?,error}` | 实时倍率读取；核心 `rate_refresh.refresh_platform_rates` 汇总 |
| `search` | `async (query, max_results, agentic) -> {ok,...}` | 联网搜索（`/search`、`/web_search` 与 `/api/platform/web-search/test`） |
| `search_status` | `sync () -> {accounts, ready}` | 联网搜索可用账号统计（核心合并为 `workbuddyAccounts/workbuddyReady` 等前端兼容字段） |
| `free_quota_tick` | `async () -> {checked, activated}` | 免费模型配额窗口重激活；前端 `POST /api/platform/free-quota/tick` 触发 |
| `tick` | `async () -> dict` | 通用后台调度（核心 `provider_hub.tick_loop` 约每 60 秒调用，供定时任务使用） |
| `direct_test` | `async (body) -> dict` | 供应商直连测试；WorkBuddy 插件同时注册 `POST /api/platform/workbuddy/direct/test` |

### 转发引擎与高并发（核心持有）

- 通用转发引擎位于核心 `backend_py/app/gateway.py::_relay_provider`（及 Trae/deepseek-web 内置 relay）：账号排序/冷却轮换、429 冷却与模型冻结、首块确认后再向客户端发送（账号失败可无损切换）、15 秒 keep-alive、`[DONE]` 兜底、请求日志、用量记录均由核心完成。供应商插件只提供协议级单账号 attempt（`prepare_account`/`stream_attempt`/`complete_attempt`）。
- 并发限制：`platform.json` 的 `settings.accountMaxConcurrency`（每账号同时在途默认 8）与 `settings.relayMaxConcurrency`（进程全局默认 128），也可用环境变量 `RELAY_ACCOUNT_MAX_CONCURRENCY` / `RELAY_GLOBAL_MAX_CONCURRENCY` 配置；超限请求在等待上限内排队，超时按线上游错误处理。
- 请求日志 `gateway.log_request` 通过有界队列 + 独立线程写 MySQL，不阻塞事件循环；流式生成器 `finally` 保证释放上游连接与并发槽位。
- WorkBuddy 直连使用按事件循环复用的共享 `httpx.AsyncClient` 连接池（`max_connections=256`、`max_keepalive_connections=64`）。

约定：

- 核心通过 `plugin_manager` 把 `provider_hub` 模块和 `register_provider` 回调注入 `ctx`；未注册任何插件平台时相关转发/登录/签到/搜索返回明确错误或忽略，不影响核心其它链路。
- 钩子函数内部如需核心能力（`platform_state`、`gateway`、`config`、`account_login` 等），可用 `plugins/py/workbuddy_impl/_core.py` 的 `core(name)` 做容器（`app.*`）与仓库（`backend_py.app.*`）双布局导入。
- WorkBuddy 的完整实现位于 `plugins/py/workbuddy_impl/`（direct / relay / login / checkin / probe / rates / search / free_quota / credential / direct_test），核心 `backend_py/app` 不再包含 WorkBuddy 平台协议代码。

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
