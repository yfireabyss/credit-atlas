# API 参考

本服务提供三类接口：

1. **管理 REST API**（`/api/*`）：管理员会话或 MCP API Key 调用。
2. **模型网关**（`/v1/*`）：虚拟 Key（`cp_...`）调用，支持 OpenAI 与 Anthropic 两种格式。
3. **MCP 服务**（`/mcp/sse`、`/mcp/message`）：MCP API Key 或 `?key=` 调用。

固定供应商名称：**Credit Atlas**（模型列表 `owned_by` 与接入文档统一使用该名称）。

## 1. 鉴权

| 身份 | 获取方式 | 请求头 | 用途 |
|---|---|---|---|
| 管理会话 | `POST /api/login`，返回 `token`（会话令牌） | `Authorization: Bearer <token>` / `X-API-Key` | 控制台与管理 REST API |
| MCP API Key | `POST /api/keys`（管理会话调用） | `Authorization: Bearer ak_...` 或 `?key=ak_...`（SSE） | `/api/*`（按 scope）与 `/mcp/*` |
| 虚拟 Key | `POST /api/platform/virtual-keys`（管理会话调用） | `Authorization: Bearer cp_...` 或 `x-api-key: cp_...` | `/v1/*` 模型网关 |

- 写操作需要会话或 API Key 具有 `write` / 对应 scope；只读接口只要求有效身份。
- 登出：`POST /api/logout`。

## 2. 登录与会话

### `POST /api/login`

请求体：`{"user": "<管理员账号>", "pass": "<管理员密码>"}`，兼容 `u` / `p` 字段。

响应：`{"token": "<会话令牌>", "user": {"name": "<管理员账号>"}}`（另有 `expiresAt` 等字段）。

失败：`401`。

### `POST /api/logout`

注销当前会话令牌。

## 3. 管理 REST API

### 认证与凭据

| 方法与路径 | 说明 |
|---|---|
| `GET /api/credentials` | 凭据列表（脱敏，含平台、账号、到期时间、`refreshable`） |
| `POST /api/credentials/verify` | 校验候选 token 是否可用（需 write） |
| `POST /api/credentials/update` | 更新 WorkBuddy / Trae 凭据（需 write） |
| `POST /api/platform/accounts/refresh` | 触发全部凭据续期（核心裁定，可传 `{"force":true}` 强制；需管理员） |

凭据更新/校验请求体示例：

```json
{"platform":"WorkBuddy","account":"152****3762","accessToken":"<新 token>"}
```

### 账号管理

| 方法与路径 | 说明 |
|---|---|
| `GET /api/platform/accounts` | 账号列表（从本服务凭据目录重载，不进行外部同步） |
| `POST /api/platform/account-login/start` | 生成授权链接（体 `{platform:"WorkBuddy"|"Trae", region?:"cn"|"global"}`），返回 `loginId`、`authUrl`、`expiresInSec` |
| `GET /api/platform/account-login/:loginId` | 查询授权会话状态（不含令牌明文） |
| `POST /api/platform/account-login/:loginId/poll` | 检查并完成授权：WorkBuddy/Trae/MiniMax 按插件会话轮询；Trae 可传 `{code:"授权码"}`。成功后核心自动落库、探测并签到一次，返回 `{state:"done",account,checkin}` |
| `POST /api/platform/account-login/:loginId/cancel` | 取消授权会话 |
| `POST /api/platform/accounts/import` | 手动导入账号（备用方式）：传 platform、account、accessToken（可选 refreshToken、accountId、expiresAtMs、host、domain）；导入成功后核心自动签到一次 |
| `POST /api/platform/accounts/:id/refresh` | 立即续期该账号凭据（核心调用插件纯协议级令牌交换）；无 refreshToken 返回 `409` 与明确原因 |
| `DELETE /api/platform/accounts/:id` | 删除账号并移除凭据文件 |
| `PATCH /api/platform/accounts/:id` | 修改启停、优先级、权重、指定上游、是否允许自动签到 |
| `POST /api/platform/accounts/:id/checkin` | 单账号签到 |
| `POST /api/platform/accounts/:id/device` | 设置设备身份（派生 / 自定义） |
| `POST /api/platform/accounts/:id/device/rotate` | 轮换设备 Session ID |
| `GET /api/platform/account-rotation` | 查询轮换规则与运行态（「轮换策略」页使用） |
| `PATCH /api/platform/account-rotation` | 更新轮换规则（strategy、cooldownMs、failureThreshold、enabled） |
| `GET /api/platform/accounts/keepalive` | 反代平台账号保活状态（上次保活/是否长期未用） |
| `POST /api/platform/accounts/keepalive/run` | 立即执行一轮保活（`force` 忽略空闲判定） |
| `GET /api/platform/accounts/duplicates` | 检测同平台重复账号（只读） |
| `POST /api/platform/accounts/duplicates/merge` | 合并同平台重复账号（保留最健康/最早/信息最全的一条） |
| `PATCH /api/platform/settings` | 其中 `checkinEnabled` / `refreshEnabled` / `checkinIntervalMs` / `refreshIntervalMs`（默认 3600000）/ `refreshAheadMs`（默认 43200000 = 12h）/ `checkinOwnerAcknowledged` / `refreshOwnerAcknowledged` 为「账号管理 → 自动管理」使用；**续期窗口由核心裁定，插件不参与判断** |
| `POST /api/platform/account-rotation/reset` | 重置全部账号冷却与失败计数 |
| `POST /api/platform/accounts/:id/rotation/reset` | 重置单个账号冷却与失败计数 |

导入账号请求体（`POST /api/platform/accounts/import`）：

```json
{
  "platform": "Trae",
  "account": "DemoUser",
  "accessToken": "<accessToken>",
  "accountId": "可选 UID",
  "refreshToken": "可选 refreshToken",
  "expiresAtMs": 1799128552751,
  "host": "可选，Trae 默认 https://api.trae.cn",
  "domain": "可选，WorkBuddy 默认 www.codebuddy.cn"
}
```

### 签到

| 方法与路径 | 说明 |
|---|---|
| `GET /api/platform/checkins?limit=100` | 签到历史 |
| `POST /api/platform/checkins/run` | 全部账号签到（可传账号 ID 限定单账号接口见上） |
| `GET /api/checkins` | 旧版签到列表（兼容） |

### 模型目录与路由

| 方法与路径 | 说明 |
|---|---|
| `GET /api/platform/models` | 模型目录（合并关系、暴露开关、轮换策略、运行态、自动模式） |
| `GET /api/platform/account-availability` | 查询不可用账号列表（账号+模型粒度、原因、恢复时间） |
| `PATCH /api/platform/models/:id` | 修改暴露（`exposed`）、轮换策略（`rotation.strategy/platformOrder/enabledPlatforms`）、平台绑定开关/优先级/权重 |
| `POST /api/platform/models/bulk` | 批量暴露/收起（`{exposed:true/false, ids?:[...]}`） |
| `POST /api/platform/models/import` | 导入完整目录条目（保留已配置暴露/轮换） |
| `POST /api/platform/models/runtime/reset` | 清除模型运行态冷却与计数 |
| `GET /api/platform/auto-modes` | 三档自动模式及候选 |
| `GET /api/platform/rates` | 实时费率刷新状态 |
| `POST /api/platform/rates/refresh` | 立即刷新平台实时费率 |
| `GET /api/platform/workbuddy/direct` | WorkBuddy 直连状态（账号、设备盐、免费模型） |
| `POST /api/platform/workbuddy/direct/test` | 用指定/首个可用 WorkBuddy 账号测试直连 |

### 上游、网关与密钥

| 方法与路径 | 说明 |
|---|---|
| `GET /api/platform/upstreams` | 上游列表 |
| `POST /api/platform/upstreams` | 新增上游（name、type、baseUrl、apiKey、models、priority、weight、enabled） |
| `PATCH /api/platform/upstreams/:id` | 编辑上游 |
| `DELETE /api/platform/upstreams/:id` | 删除上游 |
| `POST /api/platform/upstreams/:id/test` | 连通测试 |
| `GET /api/platform/model-gateway/local` | 探测可选外部聚合网关并列出其模型 |
| `POST /api/platform/model-gateway/local` | 将外部网格模型登记为本服务上游 |
| `GET /api/platform/virtual-keys` | 虚拟 Key 列表 |
| `POST /api/platform/virtual-keys` | 创建虚拟 Key（name、scopes、rateLimit、budgetTokens），明文只返回一次 |
| `DELETE /api/platform/virtual-keys/:id` | 冻结虚拟 Key（立即失效，保留记录，`enabled=false`、`revokedAt` 有值） |
| `POST /api/platform/virtual-keys/:id/restore` | 恢复已冻结的虚拟 Key（重新启用、清除 `revokedAt`） |
| `DELETE /api/platform/virtual-keys/:id/permanent` | 删除虚拟 Key（从持久化列表永久移除） |
| `GET /api/platform/gateway/requests?limit=100` | 网关请求记录（不保存 prompt） |
| `GET /api/platform/audit?limit=100` | 平台操作审计 |
| `GET /api/platform/overview` | 控制台总览数据 |
| `GET /api/platform/settings` | 读取设置（含 `adapters`、`integrations`） |
| `PATCH /api/platform/settings` | 更新设置 |

### 旧版看板与统计接口

| 方法与路径 | 说明 |
|---|---|
| `GET /api/dashboard?days=30` | 看板总览（消耗、余额、趋势、到期、折算、`expiringSoon` 等） |
| `GET /api/query?group=day&platform=&from=&to=` | 维度查询；`group` 支持 `day/hour/week/month/session/model/account` 等 |
| `GET /api/balances` | 最新余额快照 |
| `GET /api/expiring?days=30` | 即将到期账号（按仍有余额的到期积分包聚合） |
| `GET /api/accounts` | 账号余额列表 |
| `GET /api/poll/status` | 轮询状态 |
| `GET /api/poll/history` | 轮询历史 |
| `POST /api/poll/now` | 立即采集一次（需 write） |
| `GET /api/audit?limit=100` | 操作审计 |
| `GET /health` | 健康检查（无需鉴权） |

### 管理 API Key（MCP）

| 方法与路径 | 说明 |
|---|---|
| `GET /api/keys` | API Key 列表（脱敏） |
| `POST /api/keys` | 创建 API Key（name、scopes: read / read,write），明文只返回一次 |
| `DELETE /api/keys/:id` | 冻结 API Key（立即失效，保留记录，`revoked=true`） |
| `POST /api/keys/:id/restore` | 恢复已冻结的 API Key（重新生效、清除 `revokedAt`） |
| `DELETE /api/keys/:id/permanent` | 删除 API Key（从列表永久移除） |

## 4. 模型网关（`/v1/*`）

### 4.1 OpenAI 格式

- `GET /v1/models`（别名 `GET /models`）
- `POST /v1/chat/completions`
- `POST /v1/responses`

请求头：`Authorization: Bearer cp_...`。

`GET /v1/models` 返回 `{"object":"list","data":[...]}`：

- 不包含 WorkBuddy 平台内置三档模式（`fast-model` / `balanced-model` / `deep-model`），它们不对外暴露，直接调用返回 `404 model_not_found`。
- 最前为启用中的三档自动模式：`auto-free` → `auto-speed` → `auto-performance`；
- 其后为已暴露模型，稳定排序：**上游供应商顺序（`settings.providerOrder` / `rotation.platformOrder`，默认 WorkBuddy → Trae → MiniMax → DeepSeek web）→ 同一供应商内模型名称 a-z → 名称相同按版本号升序**；
- 每条模型包含 `id`、`object`、`created`、`owned_by: "Credit Atlas"`、`name`、`platforms`、`available`，有数据时附带 `context_length`、`max_output_tokens`、`credit_multiplier`；绑定声明了 `contextOptions` 时附带 `context_length_options`（可选长度数组）与 `default_context_length`；
- 自动模式额外带 `auto: true`、`autoMode`。

上下文长度选择：请求体可带 `context_length`，若模型声明了 `context_length_options`，该值必须取自列表，否则返回 `400 invalid_context_length`；合法值原样传给上游。未声明可选长度时不限制。

调用示例：

```bash
curl http://localhost:3100/v1/chat/completions \
  -H 'Authorization: Bearer cp_你的虚拟Key' \
  -H 'Content-Type: application/json' \
  -d '{"model":"auto-free","messages":[{"role":"user","content":"你好"}],"stream":true}'
```

### 4.1a 模型标签与思考等级

`GET /v1/models` 的每条模型除基础字段外还会返回：

- `name` / `display_name`：模型展示名，自动附带当前生效的促销标签后缀（如 `Hy4.1 flash · 限时免费`、`DeepSeek-V4.1-Flash · 夜间折扣`、`GLM-5.4 · 订阅优先`；0 倍率显示 `· 免费`）；`base_name` 为不带后缀的原名。
- `badges`：当前生效的标签数组，元素含 `id`、`label`（如 免费 / 限时免费 / 限时折扣 / 夜间折扣 / 订阅优先）、`kind`、`source`（promotion/tier/rate）、`running`、可选 `discount_multiplier` 与 `text`。**0 倍率免费模型一定有「免费」标识**：无免费促销时加 `label:"免费"` 并排在 `badges` 最前，`name` 显示为 `Hy4 flash · 免费`；若同时命中「限时免费」等促销，则沿用促销标签（`Hy4.1 flash · 限时免费`），不重复叠加；付费模型不带该标签。
- `promotion`：当前主标签（优先级最高者）；`discount_multiplier`：当前生效的折后倍率（仅正在进行的促销才给，常驻标签不给）。
- `reasoning`：模型声明的思考能力 `{supported:true,efforts:[{id,label}],default_effort,allow_off}`；不支持思考的模型不返回该字段。`reasoning_effort` 为同内容的精简别名（efforts 为 id 数组）。
- 标签与思考能力随「模型与路由 → 刷新实时费率」从 WorkBuddy `/v3/config` 的 `modelPromotions` / `modelTiers` / `models[].reasoning` 写入目录，按当前时刻解析（限时活动过期自动消失、夜间折扣仅夜间给折扣倍率）。

- `input` / `input_modalities`：模型支持输入模态数组（`["text","image"]` 或 `["text"]`），来自 WorkBuddy / Trae 绑定声明的 `input`；客户端据此判断能否发送图片。自动模式返回所有候选共同支持的模态交集。

思考等级（推理强度）设置（三种接口都支持，统一归一化为档位并在模型声明范围内校验）：

- OpenAI Chat Completions：请求体 `reasoning_effort`（`low` / `medium` / `high` / `xhigh` / `max`；`off` / `none` 表示关闭思考）；也接受别名 `reasoning_effort_level`、`thinking_effort`、`reasoning:{effort}`。
- OpenAI Responses：请求体 `reasoning:{effort:"low"}` 或 `reasoning_effort:"low"` 均可，转发上游时统一写成 `reasoning:{effort:...}`（`off` → `none`），保留 `reasoning.summary`。
- Anthropic Messages：`thinking:{type:"enabled",budget_tokens:N}`（<2048→low、<8192→medium、<16384→high、≥16384→max）或 `thinking:{type:"disabled"}`（→off）；也接受 `reasoning_effort`。
- 服务端按模型声明校验：请求了不支持的档位返回 `400 invalid_reasoning_effort`（`error.details.supported_efforts` 列出可用档位）；模型不允许关闭思考时，请求 `off` 会被忽略并沿用模型默认档。
- 能力来源：WorkBuddy `/v3/config` 的 `models[].reasoning` 优先；平台未声明的绑定由 `model_sync` 按默认能力补齐，输入默认 `["text","image"]`、输出默认 `["text"]`，并按模态推导 `capabilities`（vision/tools/image_generation/video_generation/text_to_speech/speech_to_text/embedding）。自动模式按候选交集声明可用档位。

### 4.1b 独立联网搜索（WorkBuddy 搜索接口，不耗模型 token）

- `POST /v1/search`（兼容 `GET /v1/search`、`POST /v1/web_search`、`/search`）
- 请求：`{"query":"搜索词","limit":10,"agentic":false}`；`limit` 1-20，默认取设置 `webSearchDefaultLimit`；`agentic:true` 走带引用综述，额外返回 `summary`。
- 返回：`{"ok":true,"query":"…","mode":"snippet","results":[{"title","url","snippet","date?"}],"truncated":false,"latencyMs":123,"provider":"Credit Atlas"}`。
- 鉴权同其他 `/v1/*`（`Authorization: Bearer cp_...`）；不计模型 token，但计入虚拟 Key 速率限制与网关请求日志（模型名 `web-search`）。
- 账号轮换：按「轮换策略」逐 WorkBuddy 账号尝试，401/429/5xx/会话失焦记为账号失败并换下一个；无可用账号返回 `503 web_search_no_account`，全部失败返回 `503 web_search_failed`，搜索关闭返回 `403 web_search_disabled`，空搜索词返回 `400 invalid_query`。
- 管理端测试：`POST /api/platform/web-search/test`（体 `{query,limit?,agentic?}`）、`GET /api/platform/web-search/status`。

#### 排障与错误日志

- 全项目报错日志统一目录：`DATA_DIR/logs/`（容器内 `/app/data/logs`，宿主 `./data/logs`）。
  - 核心：`logs/core/errors.log`
  - 插件：`logs/plugins/<plugin_id>/errors.log`、`logs/plugins/<plugin_id>/load-errors.log`
- JSONL 每行含 `at / scope / origin / component / pluginId / event / message / error / traceback / context`；`origin` 区分 `core`、`api_relay`、`upstream`、`plugin`、`plugin_load`。
- 管理查询：`GET /api/logs/errors?scope=core|plugin&plugin_id=<id>&limit=100`。
- 请求级明细另见 MySQL `requests` 表与 `GET /api/platform/gateway/requests`。

## 4.2 Anthropic 格式

- `POST /v1/messages`
- `POST /v1/messages/count_tokens`

请求头：`x-api-key: cp_...` 或 `Authorization: Bearer cp_...`；可选 `anthropic-version`。

支持的能力：

- `system`（字符串或内容块）；
- `messages` 中的文本、图片（base64 / URL）、`tool_use` / `tool_result`；
- `tools` 与 `tool_choice`（auto / any / tool / none）；
- 流式 `stream: true`：返回 `message_start` → `content_block_start/delta/stop` → `message_delta`（含 `stop_reason` 与 `output_tokens`）→ `message_stop`；
- 非流式返回 `{"id","type":"message","role":"assistant","model","content":[...],"stop_reason","stop_sequence","usage"}`；
- 错误响应统一为 `{"type":"error","error":{"type":"<错误码>","message":"..."}}`。

调用示例：

```bash
curl http://localhost:3100/v1/messages \
  -H 'x-api-key: cp_你的虚拟Key' \
  -H 'anthropic-version: 2023-06-01' \
  -H 'Content-Type: application/json' \
  -d '{"model":"auto-free","max_tokens":256,"messages":[{"role":"user","content":"你好"}]}'
```

### 4.3 错误码

OpenAI 路径错误体：`{"error":{"message","type","code","details"}}`；Anthropic 路径为 Anthropic 形状。

| HTTP | code | 含义 |
|---|---|---|
| 400 | `invalid_json` | 请求体不是有效 JSON |
| 401 | `invalid_key` | 虚拟 Key 无效或已冻结 |
| 403 | `gateway_disabled` / `insufficient_scope` / `auto_mode_disabled` | 网关关闭、Key 缺 relay scope、自动模式未启用 |
| 404 | `model_not_found` / `not_found` | 模型未暴露或不存在 / 路径不支持 |
| 409 | `model_not_enabled` | 模型在目录中但平台绑定未启用（上游网关 404 配置类错误） |
| 413 | `body_too_large` | 请求体超过 10MB 限制 |
| 429 | `rate_limited` / `budget_exceeded` / 上游 429 | 超过速率限制、token 预算耗尽或上游限流 |
| 429 | `free_quota_exhausted` | 免费模型（creditMultiplier 0）今日额度用尽；文案给出 UTC+8 重置时间（如 `该免费模型今日额度已用尽，将于 14:40 重置，或改用其他模型`） |
| 429/503/503 | `model_unavailable` | 模型在当前所有可用平台/账号上均无法回答（资源或额度暂时耗尽）：对外统一为这一个中性错误码 |
| 503 | `search_unavailable` | 联网搜索服务当前不可用（无可用搜索通道） |
| 500 | `upstream_error` | 未预期的内部或上游异常 |

对外错误响应**不暴露内部调度细节**：模型在所有平台/账号都失败（自动模式候选耗尽、账号全部冷却/异常、无健康上游）时，只返回 `error.code = model_unavailable` 与一句「模型当前暂不可用…请稍后重试或改用其他模型」，不带 `details.attempts`、账号名/账号 ID、平台归属（WorkBuddy/Trae）、尝试次数、冷却或轮换状态，也不带管理端自救建议（这些只保存在服务端 `requests` 日志与控制台审计中）。成功响应同样会剔除上游/中间层可能注入的内部轮换提示行（如 `[dsh-connect-workbuddy] … 上游异常，已改用池中另一个账号回答`），调用方只会拿到正常回答正文。

参数级错误仍给出可据以修正请求的公开信息：`404 model_not_found` 附带 `details.exposed`（当前可用模型清单）；`400 invalid_reasoning_effort` 附带 `details.supported_efforts`、`default_effort`、`allow_off`。

### 4.4 流式转发行为

- 上游支持 SSE 时逐块转发，不缓存整段响应；
- 只有在响应头/正文尚未写出时才切换下一个上游或账号；流式一旦开始不拼接第二个上游；
- `chargeTokens` 按 `usage.prompt_tokens/input_tokens` 与 `completion_tokens/output_tokens` 统计并扣减虚拟 Key 预算（若配置）。

## 5. MCP 服务

- SSE 入口：`GET /mcp/sse`（`Authorization: Bearer ak_...` 或 `?key=ak_...`），返回 `event: endpoint` 指向 `/mcp/message?sessionId=...`；
- 消息：`POST /mcp/message`（JSON-RPC 2.0；`initialize`、`tools/list`、`tools/call`、`ping`）；
- 可用工具：
  - `query_credits`（group、platform、account、model、from、to、limit）
  - `get_balances`
  - `get_expiring`（days）
  - `get_poll_status`
  - `list_credentials`
  - `update_credential`（需 write scope；platform 仅支持 WorkBuddy / Trae）

## 6. 通用限制与约定

- 请求体最大 10MB；上游请求单次超时默认 30 秒（`PlatformService` 构造参数 `requestTimeoutMs`，服务端由环境变量/默认值控制）。
- 端口默认 3100，所有时间按 CST（UTC+8）统计；日期格式 `YYYY-MM-DD`。
- 响应头 `Cache-Control: no-store`（管理接口）或 `application/json; charset=utf-8`；`/v1/*` 支持 CORS 预检。
