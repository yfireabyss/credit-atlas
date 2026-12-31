# Credit Atlas 后端 API 规范（最新架构 · 核心/插件归属）

> 机器可读版：[`docs/openapi.yaml`](openapi.yaml)（守卫 `scripts/check_openapi.py` 校验）。
> 后端栈：**Python 3.12 + FastAPI + PyMySQL**（`backend_py/app/main.py`、`api.py` + `routers/*.py`；`VERSION=0.2.6`）。
> 基础地址：浏览器经前端容器 `http://<host>:18080` 同源相对路径（反代 `/api`、`/v1`、`/mcp`、`/models`、`/chat/completions`、`/responses`）；直连后端 `http://<host>:3100`。容器间用 Compose 服务名 DNS：`credit-atlas-mysql:3306`、`http://credit-atlas-mcp:3100`。
> **所有 `/api/*` 路由均有 `/v1/api/*` 等价别名**（`routers/health.py` 的 `GET /v1/{rest:path}` 通配别名最后挂载）。

## 1. 通用约定

| 项 | 约定 |
|---|---|
| 认证 | `Authorization: Bearer <token>`；登录返回 15 分钟 JWT + HttpOnly `ct_refresh` Cookie（单次轮换） |
| 网关认证 | 虚拟 Key `cp_...`（`Authorization: Bearer` 或 `x-api-key`，仅存 SHA-256） |
| 内容类型 | JSON `application/json; charset=utf-8`；SSE `text/event-stream; charset=utf-8` |
| 成功响应 | 资源对象或 `{"data":[...]}`；批量状态接口 `{"ok":true,...}` |
| 错误响应 | `{"error":"可读错误信息"}`（400/401/402/403/404/409/429/500/502/503）；网关 `/v1/*` 为 `{"error":{"message","type","code"}}` |
| 分页 | 列表多用 `limit` / `offset`（上限 2000） |
| 时间 | 毫秒时间戳 `*_ms` / `*AtMs`（BIGINT），ISO 字符串 `*At`（UTC） |
| 角色 | `superadmin` > `admin` > `user`；管理接口按 RBAC `subject/resource/action` 校验 |
| 限流 | 登录：IP 20/min、账号 10/min；已认证请求 300/min；虚拟 Key 可按 Key 设置分钟限流 |

**归属标记**：下表中「核心」= `backend_py/app/routers/*` 实现；「插件」= `plugins/<插件id>/backend/plugin.py` 通过 `ctx.register_route` 实现。向上游供应商发请求时的身份赋予接口**全部位于插件内部**，不暴露为 HTTP 接口、核心也不提供跨平台身份接口（详见 [`ARCHITECTURE.md`](ARCHITECTURE.md) §4、[`PLUGIN_SPEC.md`](PLUGIN_SPEC.md) §7）。

## 2. 认证与安全（核心）

| 方法 | 路径 | 归属 | 权限 | 说明 |
|---|---|---|---|---|
| POST | `/api/login` | 核心 `routers/auth.py` | 公开 | `{user, pass, totp?, remember?}` → `{token, access_token, token_type, expiresAt, role, user, session}` |
| POST | `/api/auth/refresh` | 核心 | Refresh Cookie | 轮换 Refresh Cookie 并返回新 Access Token |
| POST | `/api/auth/logout` | 核心 | 会话可选 | 撤销当前 `sid` 并清除 Cookie |
| GET/PATCH | `/api/auth/settings` | 核心 | 公开只读 / admin | 注册开关与欢迎积分 |
| GET | `/api/me` | 核心 | 已认证 | 当前用户、积分、用量、我的 Key、最近请求 |
| POST | `/api/register` | 核心 `routers/platform_settings.py` | 公开（需开启注册） | `{user, pass}` |
| POST | `/api/security/totp/setup` | 核心 `routers/security_extra.py` | 已认证 | 生成 TOTP secret/uri/code |
| POST | `/api/security/totp/enable` | 核心 | 已认证 | `{code}` 启用 TOTP |
| POST | `/api/security/totp/disable` | 核心 | 已认证 | 关闭 TOTP |
| POST | `/api/security/oauth/start` | 核心 | 已认证 | PKCE state/codeChallenge |
| POST | `/api/security/passkey/challenge` | 核心 | 已认证 | WebAuthn 注册挑战 |
| GET | `/api/security/status` | 核心 `routers/console.py` | 已认证 | 缓存模式、RBAC、DB、插件、语言、会话 |
| GET | `/api/security/i18n` | 核心 | 已认证 | 国际化文案 |
| POST | `/api/internal/tokens/token` | 核心 `routers/token_store.py` | 内部 | 令牌加密存储 |
| POST | `/api/internal/tokens/expiry` | 核心 | 内部 | 令牌到期写回 |

## 3. 用户与 API 用量（核心）

| 方法 | 路径 | 归属 | 权限 | 说明 |
|---|---|---|---|---|
| GET/POST | `/api/users` | 核心 `routers/users.py` | admin | 用户列表 / 新建 `{name, pass, role, credits, allowWebLogin}` |
| PATCH/DELETE | `/api/users/{name}` | 核心 | admin | 改密码/角色/禁用/积分；删除用户 |
| POST | `/api/users/{name}/credits` | 核心 | admin | 充值积分 |
| GET | `/api/usage/apiconnections` | 核心 `routers/console.py` | admin | 按账号/Key/模型汇总连接、请求、Token、积分 |
| GET | `/api/keys` | 核心 `routers/console.py` | admin | MCP API Key 列表（脱敏） |

## 4. 平台账号、供应商与授权

### 4.1 核心提供

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET/POST | `/api/platform/providers` | admin | 供应商插件清单 / 新增自定义供应商（`routers/providers.py`） |
| PATCH/DELETE | `/api/platform/providers/{provider_id}` | admin | 启停 / 删除自定义供应商 |
| GET | `/api/platform/accounts` | admin | 账号列表（`routers/accounts.py`），每行含 `healthState`/`usable`/`healthReason` |
| POST | `/api/platform/accounts/import` | admin | 导入凭据；成功后核心立即探测与签到一次 |
| PATCH/DELETE | `/api/platform/accounts/{account_id}` | admin | 修改权重/启停/签到开关/`device` / 删除凭据 |
| POST | `/api/platform/accounts/{account_id}/device` | admin | 设置设备身份 `mode=derived|custom`；ID 由插件 `device_identity` 给出 |
| POST | `/api/platform/accounts/{account_id}/device-identity` | admin | 仅 WorkBuddy，保存官方客户端设备身份并调插件 `save_device_identity` |
| POST | `/api/platform/accounts/{account_id}/device/rotate` | admin | 轮换会话种子与 generation，新 ID 由插件给出 |
| POST | `/api/platform/accounts/{account_id}/checkin` | admin | 手动单账号签到一次 |
| POST | `/api/platform/accounts/{account_id}/probe` | admin | 单账号只读探测 |
| POST | `/api/platform/accounts/probe` | admin | 全量/指定账号探测（并发 4） |
| POST | `/api/platform/accounts/model-probe` | admin | 模型级只读探测 |
| POST | `/api/platform/accounts/{account_id}/reauthorize` | admin | 重新发起授权 |
| POST | `/api/platform/accounts/{account_id}/refresh` | admin | 单账号立即续期；无 refreshToken 返回 `409` |
| POST | `/api/platform/accounts/refresh` | admin | 核心裁定窗口后调插件 `refresh`（`{"force":true}` 全量） |
| GET | `/api/platform/accounts/keepalive` | admin | 反代平台保活状态 |
| POST | `/api/platform/accounts/keepalive/run` | admin | 立即保活（`{force}`） |
| GET | `/api/platform/accounts/duplicates` | admin | 重复账号检测（只读） |
| POST | `/api/platform/accounts/duplicates/merge` | admin | 合并重复账号 |
| GET | `/api/credentials` | admin | 凭据脱敏列表 |
| GET | `/api/logs/errors` | admin | `scope=core|plugin&plugin_id=&limit=100` |
| GET/POST | `/api/platform/checkins` | admin | 签到历史 / 签到调度 |
| POST | `/api/platform/checkins/run` | admin | 全量签到 |
| POST | `/api/platform/account-login/start` | admin | `{platform, region?, callbackUrl?}` → `{ok, loginId, authUrl, userCode?, ui, expiresInSec}` |
| GET | `/api/platform/account-login/{login_id}` | admin | 会话信息 |
| POST | `/api/platform/account-login/{login_id}/poll` | admin | 轮询授权；成功后核心落库、探测、签到并附 `checkin` |
| POST | `/api/platform/account-login/{login_id}/code` | admin | 提交授权码 |
| POST | `/api/platform/account-login/{login_id}/cancel` | admin | 取消会话 |
| GET | `/api/platform/overview` | admin | 总览、网关统计、账号健康（按 `accountHealthy` 统计） |

### 4.2 插件提供（平台专有子路径）

| 方法 | 路径 | 归属插件 |
|---|---|---|
| GET | `/api/platform/trae/callback` | `trae` |
| POST | `/api/platform/workbuddy/direct/test` | `workbuddy` |

## 5. 模型目录、路由与网关

### 5.1 核心管理面

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET/PATCH | `/api/platform/settings` | admin | 全局设置（`routers/platform_settings.py`） |
| GET | `/api/platform/models` | admin | 模型目录与各平台 binding |
| PATCH | `/api/platform/models/{model_id}` | admin | 修改暴露/自定义名/binding/轮换策略 |
| POST | `/api/platform/models/bulk` | admin | 批量暴露/隐藏 |
| GET | `/api/platform/auto-modes` | admin | 三档自动模式及候选 |
| PUT | `/api/platform/auto-modes/library` | admin | 编辑自动模式模型库 |
| GET | `/api/platform/auto-modes/available` | admin | 可选已暴露模型 |
| GET/POST | `/api/platform/upstreams` | admin | 上游列表 / 新增（`routers/upstreams.py`） |
| PATCH/DELETE | `/api/platform/upstreams/{upstream_id}` | admin | 编辑 / 删除 |
| POST | `/api/platform/upstreams/{upstream_id}/test` | admin | 连通测试 |
| GET/POST | `/api/platform/model-gateway/local` | admin | 外部聚合网关探测与登记 |
| GET/POST | `/api/platform/virtual-keys` | admin | 虚拟 Key 列表 / 创建（`routers/virtual_keys.py`） |
| DELETE | `/api/platform/virtual-keys/{key_id}` | admin | 冻结；`POST .../{key_id}/restore` 恢复；`DELETE .../{key_id}/permanent` 删除 |
| GET | `/api/platform/gateway/requests` | admin | 最近网关请求日志 |
| POST | `/api/platform/rates/refresh` | admin | 立即刷新实时费率（`routers/console.py`） |
| POST | `/api/platform/web-search/test` | admin | 联网搜索测试 |
| GET | `/api/platform/web-search/status` | admin | 搜索状态（`routers/rotation.py`） |

### 5.2 插件提供

| 方法 | 路径 | 归属插件 |
|---|---|---|
| GET/PATCH/POST | `/api/platform/account-rotation` 系列、`/api/platform/rotation-profiles`、`/api/platform/rotation-strategies`、`/api/platform/accounts/{account_id}/rotation/reset` | `account-rotation` |

### 5.3 网关对外接口（核心 `routers/gateway.py`）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/health`、`/`、`/v1/health`、`/v1` | 公开 | 存活与兼容别名（`routers/health.py`） |
| GET | `/v1/models`、`/models` | 虚拟 Key | 暴露模型清单（auto 模式在前） |
| POST | `/v1/chat/completions`、`/chat/completions` | 虚拟 Key | OpenAI 兼容对话（支持 SSE）；失败在正文写出前自动切换候选 |
| POST | `/v1/responses`、`/responses` | 虚拟 Key | Responses API |
| POST | `/v1/messages`、`/messages` | 虚拟 Key | Anthropic 兼容消息 API |
| POST | `/v1/messages/count_tokens` | 虚拟 Key | Token 估算 |
| GET/POST | `/v1/search`、`/v1/web_search`（+ 无 `/v1` 别名） | 虚拟 Key | 联网搜索（不消耗模型 token） |
| POST | `/v1/audio/speech`、`/v1/audio/transcriptions` | 虚拟 Key | TTS/ASR（ComfyFleet） |

> `frontend/server.py` 反代了 `/mcp`，但后端当前无 `/mcp/sse`、`/mcp/message` 实现，不列入可用接口。

## 6. 统计、余额与监控（核心）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/dashboard` | admin | 今日/昨日消耗、平台分布、趋势、活跃率（`routers/monitoring.py`） |
| GET | `/api/query?group=day|hour|hourPlatform|halfHourPlatform|minutePlatform|week|session|model|account&platform=&from=&to=&limit=` | admin | 多维度用量聚合 |
| GET | `/api/balances` | admin | 各平台账号最新余额 |
| GET | `/api/credits/detail?platform=&month=&accountId=&from=&to=&limit=` | admin | 积分消耗明细 |
| GET | `/api/expiring?days=7` | admin | 即将到期额度包 |
| GET | `/api/monitor/stream?token=<JWT>` | admin | SSE 实时监控（每 1.5 秒一帧） |
| GET | `/api/poll/history` | admin | 采集历史（`routers/console.py`） |
| POST | `/api/poll/now` | admin | 立即触发一轮采集 |
| GET | `/api/cache/status` | admin | 缓存分层状态 |
| POST | `/api/cache/clear` | admin | 清理缓存（`{"pluginId":"..."}` 可限定插件） |
| GET/POST | `/api/data/archive/status`、`/api/data/archive/migrate` | admin | 归档区状态与迁移 |
| GET | `/api/system/version`、`/api/system/update/check`、`/api/system/changelog` | admin | 版本与更新检查（`routers/system.py`） |

## 7. 插件与热加载

### 7.1 核心管理接口（`routers/plugins.py`，管理员）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/plugins` | `{routes, plugins, errors, errorDetails, quarantined, summary, slots}` |
| GET | `/api/plugins/{plugin_id}/detail` | 清单 + 配置 + 后端源码 + UI 源码 |
| GET/PUT | `/api/plugins/{plugin_id}/config` | 读取 / 按 schema 校验保存配置 |
| POST | `/api/plugins` | 安装 `{id, code, uiCode?}` 到用户目录并热加载 |
| PUT/PATCH | `/api/plugins/{plugin_id}` | 更新用户插件源码；内置插件只读（400 `builtin:true`） |
| POST | `/api/plugins/{plugin_id}/enable`、`/disable` | 启停并持久化 `plugin-manager.json` |
| DELETE | `/api/plugins/{plugin_id}` | 卸载用户插件；内置退化为停用 `{ok:true,disabledInstead:true}`；**受保护（内置）插件返回 409 `{code:"plugin_protected"}`** |
| GET | `/api/ui/plugins` | 已认证；可挂载 UI 插件元数据 |
| GET | `/api/ui/plugins/{plugin_id}/module` | 公开静态 ES Module（`.js`，`no-store`） |
| GET/POST | `/api/hot-reload/status`、`/api/hot-reload/apply` | 热加载状态 / 立即应用（`{dryRun?}`） |

### 7.2 插件提供接口（`/api/plugins/<id>/*`）

`account-rotation`、`analytics`、`availability`、`deepseek-web`、`framework-status`、`hello-ui`、`minimax`、`monitor`、`provider-registry`、`relay`、`trae`、`user-management`、`workbuddy` 各自自有路由逐条见 [`API_CONTRACT.md`](../API_CONTRACT.md) §2.2 与 [`PLUGIN_SPEC.md`](PLUGIN_SPEC.md) §5.1。

`GET /api/plugins/{plugin_id}` 两段路径留给插件状态路由，与管理 CRUD 子路径互不冲突。

## 8. 账号可用性字段

`GET /api/platform/accounts`、`GET /api/platform/overview` 的账号行统一携带：

| 字段 | 类型 | 含义 |
|---|---|---|
| `healthState` | string | `healthy`/`unprobed`/`invalid`/`expired`/`disabled`/`absent`/`unknown`（只看账号本身是否被上游封控/失效，不含模型级记录、余额与轮换冷却） |
| `accountHealthy` | boolean | 账号健康度（健康 = 未被封控且凭据有效）；总览 `healthy` 与前端「健康账号」KPI 用这个 |
| `usable` | boolean | 此刻能否参与轮换（含轮换冷却让位） |
| `healthReason` | string | 原因说明 |

判定实现：`backend_py/app/accounts.py::account_health`。

## 9. 响应示例

```http
POST /api/login
Content-Type: application/json
{"user":"admin","pass":"••••••"}

200 OK
Set-Cookie: ct_refresh=<opaque>; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=604800
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "access_token": "eyJ...",
  "token_type": "Bearer",
  "expiresAt": 1798539999999,
  "role": "superadmin",
  "user": {"name":"admin","role":"superadmin","credits":0,"allowWebLogin":true},
  "session": {"sid":"...","current":true,"login_method":"password"}
}
```

```http
POST /api/platform/account-login/start  {"platform":"Trae"}
200 OK
{
  "ok": true, "loginId": "trae_...", "platform": "Trae",
  "authUrl": "https://www.trae.cn/authorization?...",
  "expiresInSec": 600, "authMode": "code",
  "instruction": "打开授权链接并登录 Trae 账号，页面会显示 10 分钟有效的授权码…"
}
```

错误示例：`{"error":"用户积分不足，请联系管理员充值"}`。

**续期窗口由核心裁定**（总有效期 >12h→到期前 12h、≤12h→到期前 1h），插件只按白名单做协议级令牌交换；设备/身份头由各平台插件的唯一身份服务构造，核心不感知。
