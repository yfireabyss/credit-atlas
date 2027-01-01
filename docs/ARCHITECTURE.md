# Credit Atlas 0.3.0 架构（Node 单栈）

## 技术栈
- **Node.js 24 + TypeScript**（`src/` → `dist/`），HTTP 用 Fastify 5，静态前端 `@fastify/static`。
- **SQLite**：`node:sqlite`（`DatabaseSync`），WAL 模式、`synchronous=NORMAL`、`busy_timeout=5000`。
  单文件 `data/atlas.sqlite`；200 并发转发下写请求日志走单写者，吞吐余量 >1000 倍（实测 36.7 万行/秒写、45 万读/秒）。
- **单端口 3100**：前端 + API + `/v1/*` 网关同源。不再有第二个监听端口。

## 数据面（表）
| 表 | 用途 |
|---|---|
| `users` | 三级用户（superadmin/admin/user）、`parent_admin` 归属、`credits/total_credits/used_credits`、PBKDF2 口令 |
| `auth_sessions` | 刷新会话（`refresh_hash`、过期、撤销） |
| `credits_detail` | 积分流水（delta/balance_after/reason/actor） |
| `traffic_blocks` | 封堵（scope=user / user_model / user_provider，until_ms、reason） |
| `model_rates` | 模型倍率（model_id + username：''=全局 / 用户名=用户级） |
| `wiki_pages` | 分级 Wiki（visibility=public/admin/superadmin） |
| `dsh_model_exposure` | DSH 模型对外声明开关（provider, model_id, exposed） |
| `public_models` / `public_model_routes` | 对外声明模型（自定义 id/name/exposed）与有序内部候选链（ord, provider, model_id） |
| `inhouse_plugins` | 自研插件安装状态（id, version, enabled, source…） |
| `requests` | 网关请求日志（key_id/provider/model/status/tokens/credit/owner…） |
| `state_entries` / `account_state` | 账号级运行态与账号行 |

`data/platform.json` 与 `data/settings.json` 保持 0.2.x 兼容格式（accounts / virtualKeys / models.entries / upstreams / settings）。
模型目录 `models.entries[]`：`{id, name, exposed, bindings:{platform:{modelId, enabled, contextWindow, maxTokens, input, output, tools}}}`；
`exposed` 控制是否对外暴露，`bindings` 决定后台转发平台；对外 id 形如 `<id>-<tag>`（workbuddy→wb、minimax→mm、trae→trae）。
**用户侧只暴露模型（id/名称/倍率/上下文），不暴露供应商名。**

## 初始引导（0.3.0）

- 全新部署只建一个超级管理员：`admin` / `admin@123`（`ADMIN_USER` / `ADMIN_PASS` 可覆盖初始值）。
- 表 `bootstrap_state(id, done, admin_username, completed_at, updated_at)` 记录引导是否完成；`users` 增加 `must_change_password`、`password_changed_at`、`password_version`。
- 引导未完成：`/api/*` 仅放行登录/刷新/登出/改密/引导状态，其余返回 `403 bootstrap_required`；**其他用户不得创建**。
- 首次登录返回 `mustChangePassword: true`；必须调 `POST /api/auth/change-password` 改密（新口令 ≥8 位、不得为 `admin@123`）。改密成功后：`admin@123` 的哈希被替换、`must_change_password` 清零、`bootstrap_state.done=1`、`password_version` 递增使改密前的所有 token 立即失效。
- 引导幂等：重启不会恢复 `admin@123`。

## 认证
- PBKDF2-HMAC-SHA256（兼容旧 `salt/hash/pbkdf2Iterations` 与 `pbkdf2$salt$hash`）。
- HS256 JWT（`Authorization: Bearer`），`ct_refresh` HttpOnly Cookie 刷新（`auth_sessions.refresh_hash` 单次轮换）。
- 角色：`superadmin` 全通；`admin` 只能管理自己名下（`parent_admin`）的 `user`；`user` 仅自己。

## 网关
- `GET /v1/models`：虚拟 Key 鉴权（`cp_` 前缀，只存 SHA-256），返回已暴露模型 + `credit_multiplier`（用户级生效值）。
- `POST /v1/chat/completions`：虚拟 Key → 模型解析 → 封堵检查 → 积分检查 → 转发。优先：public model 候选链（按序故障转移调用 DSH `llm.stream`）或单模型映射到已注册 DSH provider；否则走 `settings.upstreamBaseUrl` 转发。
- 错误码：`invalid_api_key` 401、`user_suspended`/`model_forbidden_for_user`/`provider_forbidden_for_user` 403、`insufficient_credits` 402、`model_not_found` 404、`model_unavailable`/`upstream_not_configured` 503、`unsupported_content` 400。
- `POST /v1/responses`、`POST /v1/messages`、`POST /v1/search` 经 `settings.upstreamBaseUrl` 转发；`/v1/messages/count_tokens`、`/v1/audio/*` 当前未实现（404）。
- **无 MCP（不再有 `ak_` 管理 Key 与 `/mcp`）、无 Ollama。**

## 前端（0.3.0 全新）
`frontend/index.html + app.js + style.css`（原生 ES module，无构建）。
页面：监控大屏（实时指标 + 按用户/模型/供应商）、封堵管理、模型管理（对外声明/自动挡/候选链/倍率）、用户与积分、Wiki、接入点、DSH 插件管理、自研插件管理。

## DSH 内嵌运行时
- `src/dsh-runtime.ts`：通过可选依赖 `@deepseek-ai/dsh`（peerDependencies，可选）的 `profile-boot` 在**同一进程内**启动 profile（`data/dsh-host/profiles/atlas`），**不监听额外端口**（仅加载 `@deepseek-ai/dsh-base` 与已登记 bundle，无 webServer）。
- 可用时提供 `ctx.get('llm')` 服务（`listProviders()` / `listModels()`）与 `pluginManager` / `settings`；路由 `/api/dsh-host/{status,start,providers,models}`。
- 未安装 `@deepseek-ai/dsh` 时状态为 `unavailable`，主服务不受影响。
- 管理：`credit-atlas dsh-host {list,install,remove}` 与 `/api/dsh-host/{bundles,plugins,install,remove}`；市场筛选只放行模型接入类。

## 网关直连 DSH llm.stream（0.3.0 补完）
- `src/dsh-relay.ts`：OpenAI `/v1/chat/completions` ⇄ DSH `GenerateOptions`/`StreamChunk` 转换。
  `convertOpenAiRequest` 把 system/developer 合并为 `system`、user/assistant/tool 转为 DSH `RequestMessage`、tools 转 `ToolSchema`；图片输入返回 400 `unsupported_content`。
- 路由优先：`/v1/chat/completions` 解析模型后，若 `resolveDshRoute` 命中已注册 DSH provider（workbuddy / workbuddy-global / trae / minimaxcode / deepseek-*）且运行时 ready，则直接 `llm.stream(options)`；否则回退 `settings.upstreamBaseUrl` 转发；两者都无则 503 `upstream_not_configured`。
- 流式：`text-delta/reasoning-delta/tool-call-delta` 转 OpenAI SSE chunk（含 `stream_options.include_usage` 与 `[DONE]`）；非流式聚合为 `chat.completion` JSON。`usage` 按 `(inputTokens+outputTokens)/1000 × 倍率` 扣积分并写 `requests`。
- 启动播种：`startDshRuntime` 在 boot 后向模型插件 settings 播种 `lastCatalog`（workbuddy 两个 region / trae），否则 pi-ai profiles 无模型会报 `UNKNOWN_MODEL`；凭据通过 `syncDshCredentials` 从 `CRED_DIR`（workbuddy-vault、.workbuddy/.trae/.minimax 文件）软链进嵌入 DSH home。

## 模型对外声明选择（模型管理）
- 新增表 `dsh_model_exposure(provider, model_id, exposed, updated_by, updated_at)`：DSH 上游插件（workbuddy/trae/minimax 等）的模型**默认不对外声明**，管理员在「模型管理」页逐个放行。
- `GET /api/models/available`（admin）：返回 `{platform:[平台模型含 exposed], dsh:[运行时模型含 exposed]}`。
- `POST /api/models/exposure`（admin）：`{kind:'dsh'|'platform', provider, id, exposed}`；平台模型写 `platform.json` 的 `exposed`，DSH 模型写 `dsh_model_exposure`。
- `GET /v1/models` 只列出已声明的模型；`POST /v1/chat/completions` 对未声明的 DSH-only 模型返回 404 `model_not_found`。用户侧响应仍不含供应商字段。

## 对外声明模型（自定义名 + 多候选故障转移）
- 表 `public_models(id, name, exposed, ...)` 与 `public_model_routes(public_id, ord, provider, model_id)`：对外声明模型独立于上游模型，可自定义对外 ID/显示名，并挂 1..N 个内部候选（按 ord 顺序）。
- 接口：`GET/POST /api/public-models`（保存对外模型与 routes 顺序）、`DELETE /api/public-models/:id`、`POST /api/public-models/auto`（自动挡：把 DSH 运行时全部上游模型声明为对外模型；同 id 多 provider 合并成候选链）。
- `/v1/models` 先列 public models（`exposed=true` 才列），再列旧式 platform / DSH 单模型声明并去重；对外响应仍不含 provider。
- `/v1/chat/completions` 命中 public model 时按 `routes` 顺序逐个调用 `llm.stream`：某候选未输出前失败自动换下一个；全部失败返回 `503 {"error":{"message":"模型暂时无法使用","code":"model_unavailable"}}`。流式已开始输出后无法回退，按 SSE 错误收尾。
- 模型管理页：对外模型列表、自动挡按钮、候选链编辑器（添加/上移/下移/移除、自定义显示名、删除）。

## 两套插件管理器
- **DSH 兼容插件管理器**（`/api/dsh-market` + `/api/dsh-host/*`）：上游 DSH 官方插件市场，安装到嵌入 DSH profile。
- **自研插件管理器**（`/api/inhouse-market` + `/api/inhouse-plugins/*`）：上游为本仓库 `plugins/` 目录（`plugins/<id>/plugin.json` 清单，独立版本线）；支持市场扫描、安装、启用/停用、更新（对比版本）、卸载；安装副本落 `DATA_DIR/plugins/<id>/`，状态表 `inhouse_plugins`。前端顶级栏目「DSH 插件管理」「自研插件管理」并列。

## 部署地址自适应（0.3.0）
- `GET /api/system/info`（public）按请求的 `X-Forwarded-Host`/`Host` 头推导 `publicBaseUrl`；优先 `PUBLIC_BASE_URL`，其次 `PUBLIC_HOST`/`PUBLIC_PORT`，都没有就用请求 Host。`/v1` 也返回 `baseUrl`。前端「接入点」等页面展示的地址均取自该接口（不再写死 IP/端口）。
- `deploy.sh --public-url <url>` 或 `.env` 的 `PUBLIC_BASE_URL` 可显式指定对外地址；未指定时自动探测本机第一个内网 IPv4:PORT 写入实例 `.env`。

## DSH 插件市场与核心保护（0.3.0）
- 市场索引 `src/dsh-market-index.ts`：`npmmirror`（tarball 取 index.json，国内最快，9581 条）→ `jsdelivr` → `dshopen.org` 多源兜底；结果落盘 `DATA_DIR/cache/dsh-market-index.json`（TTL 6h）；`?refresh=1` 强制刷新。
- 市场**全量展示并按市场分类归类**（`MARKET_CATEGORY_LABELS`：界面/工具/会话/工作流/开发/模型接入/用量与账单/记忆/主题/技能/…），`searchMarket` 返回 `categories` 统计并支持 `category` 过滤；`modelProvider` 仅作标记（模型接入类用 `dsh-market.ts` 规则实时判定，可用 `?modelOnly=1` 只看模型类）。实测全量 9581 条，其中模型接入类 ~520 条、主题 295、工具 1526。
- 核心保护：`DSH_CORE_BUNDLES = ['@deepseek-ai/dsh-base']` 为内嵌运行时核心，`removeBundle`/`toggleBundle`/`installBundle` 一律拒绝（`core_plugin_protected`）；已装列表返回 `core/enabled/version`。
- 普通插件支持停用/启用：`POST /api/dsh-host/plugins/toggle` 写入 `profile.dsh.profile.disabledBundles` 并从 `bundles` 移出/恢复，重启运行时生效。
- 自研插件：新增远程源（`INHOUSE_PLUGINS_REPO`，默认本仓库）——`GET /api/inhouse-market/remote` 用 `git clone --depth 1 --filter=blob:none --sparse` + `sparse-checkout plugins` 拉取 `plugins/`，缓存 `DATA_DIR/cache/inhouse-remote`（TTL 10min，`?refresh=1`）；安装/更新传 `fromRemote: true` 从远程缓存取源。

## 0.3.0 自研插件与转发链路（补充）
- **4 个内置自研插件**（`plugins/` 目录，Node 版）：`account-hub`（账号中枢）、`account-rotation`（账号轮换策略）、`availability`（可用性列表：可用/不可用模型与账号清单 + 立即检测）、`monitor`（转发流量监控）。每个插件 `plugin.json + index.js（activate）+ ui.js（mount）+ README.md`。
- **自研插件加载器** `src/inhouse-loader.ts`：启动时扫描 `DATA_DIR/plugins/<id>/`（由自研插件管理器安装），加载已启用插件的 `index.js` 并调 `activate(ctx)` 注册路由；ctx 提供 `registerRoute / db / settings / helpers（requireAdmin、availability、dsh、platform）`。前端「自研插件管理」页对已安装且启用的插件动态 `import('/api/inhouse-plugins/<id>/ui.js')` 并 `mount(root, ctx)` 渲染其面板。
- **可用模型清单**：`model_availability` / `account_availability` 表（`src/availability.ts`）。`/v1/chat/completions` 转发成功把候选标 available、失败标 unavailable（带原因/耗时）；「立即检测」对每个 provider listModels 刷状态。
- **视觉默认开启**：`/v1/models` 每个模型带 `input_modalities:['text','image']`、`vision:true`；`dsh-relay` 的 `image_url` 不再 400，图片降级为可读文本占位（`[用户发送了一张图片: <url>]`）。
- **转发不加平台头**：`dsh-relay` 只做字段映射（OpenAI → DSH `llm.stream` options），不设置任何 HTTP 头；上游请求头由 DSH 适配器按其上游协议生成。

## 0.4.0 架构补充
- 后端模块：`pagination.ts`（分页契约）、`relay-enhance.ts`（多 Key/亲和/元数据/上游抓取）、`ops-Commerce.ts` 与 `commerce-extra.ts`（运营）、`security-extra.ts`、`auth-passkey-oidc.ts`（安全认证）、`webserver-shim.ts`（内嵌 DSH webServer 适配，30 条原生路由）。
- 前端：`frontend/js/{api,components,table}.js` + `frontend/js/pages/*` 零构建 ES module，app.js 仅装配；启动时按 app.js mtime 重写 index.html 版本号根治缓存。
- 稳定性：强制摘除 `dsh-model` detached daemon、`DSH_MODEL_NO_AUTO_SETUP=1`、非阻塞限流日志、生效 compose `timeout: 20s`。
