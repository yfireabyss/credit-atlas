# Credit Atlas API 参考（按最新核心 / 插件归属）

> 实测路由清单见 [`API_CONTRACT.md`](../API_CONTRACT.md) §2；字段级规范见 [`API_SPEC.md`](API_SPEC.md)；机器可读版见 [`openapi.yaml`](openapi.yaml)；边界总纲见 [`ARCHITECTURE.md`](ARCHITECTURE.md)。
> **身份归属提醒**：向上游供应商发送请求时附带/赋予身份的接口全部在对应平台插件内部（`workbuddy_impl/headers.py`、`trae_impl/identity.py`、`minimax_impl/identity.py`、`deepseek_web_impl/direct.py`），核心不提供跨平台身份接口。

本服务提供两类接口：

1. **管理 REST API**（`/api/*`）：核心 `routers/*` 提供主体，插件提供 `/api/plugins/<id>/*` 与少量平台专有子路径。
2. **模型网关**（`/v1/*`、`/models`、`/chat/completions`、`/responses`）：全部由核心 `routers/gateway.py` + `protocols.py` + `audio.py` 持有。

固定供应商名称：**Credit Atlas**（模型列表 `owned_by`）。

> **未实现说明**：`frontend/server.py` 反代列表含 `/mcp`，前端帮助页提及 `/mcp/sse`、`/mcp/message`，但当前后端 `backend_py/app` 没有 `/mcp/*` 路由实现，不作为可调用接口。

## 1. 鉴权

| 身份 | 获取方式 | 请求头 | 用途 |
|---|---|---|---|
| 管理会话 | `POST /api/login`，返回 `token` | `Authorization: Bearer <token>` | 控制台与管理 REST API |
| 管理 API Key | `GET/POST /api/keys`（`routers/console.py`） | `Authorization: Bearer ak_...` | 按 scope 访问 `/api/*` |
| 虚拟 Key | `GET/POST /api/platform/virtual-keys`（核心 `routers/virtual_keys.py`） | `Authorization: Bearer cp_...` 或 `x-api-key: cp_...` | `/v1/*` 模型网关 |

- 写操作需 `write` / 对应 scope；只读接口只要求有效身份。
- 登出：`POST /api/auth/logout`（核心 `routers/auth.py`）。

## 2. 登录与会话（核心 `routers/auth.py`）

### `POST /api/login`
请求体：`{"user": "<管理员账号>", "pass": "<密码>", "totp?"}`；返回 `{"token", "access_token", "token_type", "expiresAt", "role", "user", "session"}`，并下发 HttpOnly `ct_refresh` Cookie。失败 `401`。

### `POST /api/auth/refresh`
凭 Refresh Cookie 轮换令牌并返回新 Access Token。

### `POST /api/auth/logout`
撤销当前会话并清除 Cookie。

### `GET /api/me`
当前用户、积分、用量与 Key 信息。

### `GET/PATCH /api/auth/settings`
注册开关与欢迎积分。

## 3. 核心管理 REST API

### 3.1 账号与凭据（核心 `routers/accounts.py`）

| 方法与路径 | 说明 |
|---|---|
| `GET /api/platform/accounts` | 账号列表（凭据不返回明文）；每行含 `healthState`/`accountHealthy`/`usable`/`healthReason` |
| `POST /api/platform/accounts/import` | 手动导入凭据；成功后核心立即探测与签到一次 |
| `PATCH /api/platform/accounts/{id}` | 修改启停、优先级、权重、签到开关、`device` 字段 |
| `DELETE /api/platform/accounts/{id}` | 删除账号并移除凭据 |
| `POST /api/platform/accounts/{id}/device` | 设置设备身份 `mode=derived|custom`；`derived` 由插件 `device_identity` 钩子给出 ID |
| `POST /api/platform/accounts/{id}/device-identity` | 仅 WorkBuddy：保存官方客户端设备身份并调插件 `save_device_identity` |
| `POST /api/platform/accounts/{id}/device/rotate` | 轮换会话种子与 generation，新 `sessionId` 由插件给出 |
| `POST /api/platform/accounts/{id}/checkin` | 单账号立即签到（核心调度，插件执行） |
| `POST /api/platform/accounts/{id}/probe` | 单账号只读探测 |
| `POST /api/platform/accounts/probe` | 全量/指定账号只读探测 |
| `POST /api/platform/accounts/model-probe` | 模型级只读探测 |
| `POST /api/platform/accounts/{id}/refresh` | 单账号立即续期；无 refreshToken 返回 `409` |
| `POST /api/platform/accounts/refresh` | 核心裁定到期窗口后调插件 `refresh`（可 `{"force":true}`） |
| `POST /api/platform/accounts/{id}/reauthorize` | 对已有账号重新发起授权 |
| `GET /api/platform/accounts/keepalive` | 反代平台保活状态 |
| `POST /api/platform/accounts/keepalive/run` | 立即跑一轮保活（`force` 忽略空闲判定） |
| `GET /api/platform/accounts/duplicates` | 检测同平台重复账号（只读） |
| `POST /api/platform/accounts/duplicates/merge` | 合并重复账号 |
| `GET /api/credentials` | 凭据脱敏列表 |
| `GET /api/logs/errors` | 统一错误日志查询（`scope=core|plugin&plugin_id=&limit=`） |

### 3.2 授权会话（核心 `routers/account_login.py`）

| 方法与路径 | 说明 |
|---|---|
| `POST /api/platform/account-login/start` | `{platform, region?, callbackUrl?}` → `{ok, loginId, platform, authUrl, userCode?, ui, expiresInSec}` |
| `GET /api/platform/account-login/{login_id}` | 会话信息（不含令牌明文） |
| `POST /api/platform/account-login/{login_id}/poll` | 轮询授权；成功后核心落库、探测、签到并附 `checkin` 字段 |
| `POST /api/platform/account-login/{login_id}/code` | 提交授权码 |
| `POST /api/platform/account-login/{login_id}/cancel` | 取消会话 |

### 3.3 模型目录、设置与上游（核心）

`GET/PATCH /api/platform/settings`、`GET /api/platform/models`、`PATCH /api/platform/models/{model_id}`、`POST /api/platform/models/bulk`、`GET /api/platform/auto-modes`、`PUT /api/platform/auto-modes/library`、`GET /api/platform/auto-modes/available`、`GET /api/platform/overview`、`GET/POST /api/platform/providers`、`PATCH/DELETE /api/platform/providers/{provider_id}`、`GET/POST /api/platform/upstreams`、`PATCH/DELETE /api/platform/upstreams/{upstream_id}`、`POST /api/platform/upstreams/{upstream_id}/test`、`GET/POST /api/platform/model-gateway/local`、`POST /api/platform/rates/refresh`、`POST /api/platform/web-search/test`、`GET /api/platform/web-search/status`。

### 3.4 虚拟 Key、轮换与统计（核心）

`GET/POST /api/platform/virtual-keys`、`DELETE /api/platform/virtual-keys/{key_id}`（冻结）、`POST .../{key_id}/restore`、`DELETE .../{key_id}/permanent`、`GET /api/platform/gateway/requests`、`GET /api/platform/account-models`、`GET /api/platform/account-model-freezes`、`POST .../freeze|unfreeze|unfreeze-account|test`、`GET /api/platform/free-quota`、`POST /api/platform/free-quota/tick`、`GET /api/platform/account-availability`、`POST /api/platform/models/runtime/reset`、`GET /api/platform/audit`、`GET /api/dashboard`、`GET /api/query`、`GET /api/balances`、`GET /api/credits/detail`、`GET /api/expiring`、`GET /api/monitor/stream`、`GET /api/usage/apiconnections`、`GET /api/poll/history`、`POST /api/poll/now`、`GET /api/cache/status`、`POST /api/cache/clear`、`GET /api/data/archive/status`、`POST /api/data/archive/migrate`、`GET /api/system/version`、`GET /api/system/update/check`、`GET /api/system/changelog`。

### 3.5 用户与安全（核心）

`GET/POST /api/users`、`PATCH/DELETE /api/users/{name}`、`POST /api/users/{name}/credits`、`POST /api/register`、`GET /api/keys`、`GET /api/security/status`、`GET /api/security/i18n`、`POST /api/security/totp/setup|enable|disable`、`POST /api/security/oauth/start`、`POST /api/security/passkey/challenge`、`POST /api/internal/tokens/token`、`POST /api/internal/tokens/expiry`。

### 3.6 插件管理与热加载（核心 `routers/plugins.py`）

`GET/POST /api/plugins`、`GET /api/plugins/{plugin_id}/detail`、`GET/PUT /api/plugins/{plugin_id}/config`、`PUT/PATCH/DELETE /api/plugins/{plugin_id}`、`POST /api/plugins/{plugin_id}/enable|disable`、`GET /api/ui/plugins`、`GET /api/ui/plugins/{plugin_id}/module`、`GET /api/hot-reload/status`、`POST /api/hot-reload/apply`。

**插件代码变更不需要重启容器**：后端每个 worker 每 2～10 秒自动检测插件目录指纹并热加载；也可 `POST /api/hot-reload/apply` 立即应用。

## 4. 插件提供的接口

完整列表见 [`API_CONTRACT.md`](../API_CONTRACT.md) §2.2 与 [`PLUGIN_SPEC.md`](PLUGIN_SPEC.md) §5。要点：

- 绝大多数插件路由在 `/api/plugins/<id>/*`（状态、调试、平台专有操作）。
- 平台专有 `/api/platform/*` 子路径中，以下由插件提供而非核心：`/api/platform/account-rotation*` 与 `/api/platform/rotation-profiles|rotation-strategies`（`account-rotation`）、`/api/platform/trae/callback`（`trae`）、`/api/platform/workbuddy/direct/test`（`workbuddy`）。
- 插件提供的 `/api/plugins/{id}` 两段路径与核心管理 CRUD 子路径（`/detail`、`/config`、`/enable`、`/disable`）互不冲突。

## 5. 模型网关（核心持有，`/v1/*`）

### 5.1 OpenAI 格式
- `GET /v1/models`（别名 `GET /models`）：校验 `cp_...` 后返回已暴露合并模型目录与三档自动模式（`auto-free` → `auto-speed` → `auto-performance`），`owned_by: "Credit Atlas"`。
- `POST /v1/chat/completions`、`POST /v1/responses`：OpenAI 格式转发，支持 SSE。
- 请求体可带 `context_length`、`reasoning_effort`；思考档位按模型声明校验，非法返回 `400 invalid_reasoning_effort`。
- 调用示例：

```bash
curl http://localhost:3100/v1/chat/completions \
  -H 'Authorization: Bearer cp_你的虚拟Key' \
  -H 'Content-Type: application/json' \
  -d '{"model":"auto-free","messages":[{"role":"user","content":"你好"}],"stream":true}'
```

### 5.2 Anthropic 格式
- `POST /v1/messages`、`POST /v1/messages/count_tokens`；`x-api-key: cp_...` 或 `Authorization: Bearer cp_...`，由核心 `protocols.py` 完成形状转换后复用同一套调度与账号轮换。

### 5.3 联网搜索与音频
- `GET/POST /v1/search`、`/v1/web_search`（+ `/search`、`/web_search`）：账号轮换由核心执行，插件仅提供 `search` 协议 attempt；关闭返回 `403 web_search_disabled`，无账号返回 `503 web_search_no_account`。
- `POST /v1/audio/speech`、`POST /v1/audio/transcriptions`：核心 `audio.py` 经 comfifyfleet 转发。

### 5.4 错误码

| HTTP | code | 含义 |
|---|---|---|
| 400 | `invalid_json` / `invalid_context_length` / `invalid_reasoning_effort` | 请求参数错误 |
| 401 | `invalid_key` | 虚拟 Key 无效或已冻结 |
| 402 | `insufficient_balance` | **收费模型**余额不足（该账号整体退出轮换） |
| 403 | `gateway_disabled` / `insufficient_scope` / `auto_mode_disabled` / `web_search_disabled` | 权限或开关关闭 |
| 404 | `model_not_found` / `not_found` | 模型未暴露或路径不支持 |
| 409 | `model_not_enabled` | 模型在目录中但平台绑定未启用 |
| 413 | `body_too_large` | 请求体超过 10MB |
| 429 | `rate_limited` / `budget_exceeded` / `free_quota_exhausted` / `free_quota_exhausted` | 限流、预算或免费额度用尽 |
| 429/503 | `model_unavailable` | 所有候选平台/账号均无法回答，对外只给中性错误码 |
| 503 | `search_unavailable` / `web_search_no_account` / `web_search_failed` / `upstream_auth_invalid` | 搜索不可用 / 上游凭据失效 |
| 500 | `upstream_error` / `internal_error` | 未预期异常 |

对外错误响应**不暴露内部调度细节**（账号名/ID、平台归属、尝试次数、冷却或轮换状态）；成功响应亦剔除上游注入的内部轮换提示行。

### 5.5 失败粒度（关键行为契约）

| 上游情形 | 影响范围 | 说明 |
|---|---|---|
| **套餐门禁（Trae 402 / `code 1005`、4023、4001）** | 只该账号的该模型 | `model_gate`，6 小时冷却；不冷却账号、不影响健康度 |
| **免费模型额度用尽（`code=14018`）** | 只该账号的该免费模型 | 该账号的其它模型照常可用；该模型的其它账号照常可用 |
| **账号积分用尽（402 / `insufficient_balance` / `1008` / `14018` 收费模型）** | 该账号全部模型（免费模型除外） | 账号级 `balance` 记录；**只有积分用尽才写账号级** |
| 429 频率限制 | 该账号该模型 | 模型级冻结，按上游重置时间 |
| 401 凭据失效 / 账号受限（WorkBuddy `code=11140`） | 整个账号 | 账号级 `auth`，等重新授权或探测恢复；健康度不健康 |
| 其它（`access_rejected`、`11128`、上下文过长、模型暂不可用提示等） | 不写账号级 | 请求级不写状态；模型暂不可用按账号+模型短冷却 |

免费模型的额度耗尽、模型门禁、限流**都不会**把整个账号写进不可用账号清单，也不计入账号级连续失败冷却；这是核心 `availability.classify_failure` / `availability.blocked(..., is_free=True)` 与 `gateway._note_unavailable` 的统一口径。

### 5.6 流式转发
- 上游 SSE 逐块转发，不缓存整段；响应头/正文尚未写出时才切换上游或账号；流式一旦开始不拼接第二个上游。
- `chargeTokens` 按 `usage.prompt_tokens/input_tokens` 与 `completion_tokens/output_tokens` 统计并扣减虚拟 Key 预算。
