# Credit Atlas 后端 API 规范（OpenAPI 3.0 摘要）

> 机器可读版本：[`docs/openapi.yaml`](openapi.yaml)（可导入 Swagger UI / Apifox / Postman）。
> 后端栈：**Python 3.12 + FastAPI + PyMySQL**（`backend_py/app/api.py`，镜像 `credit-pool-service-mcp:2.0-py`）；接口路径与既有控制台完全一致。
> 基础地址：浏览器访问前端容器 `http://<host>:18080` 时使用同源相对路径（前端反代 `/api`、`/v1`、`/mcp`）；直连后端 `http://<host>:3100`。根路径与 `/v1` 双前缀兼容。

## 1. 通用约定

| 项 | 约定 |
|---|---|
| 认证 | `Authorization: Bearer <token>`。登录返回 15 分钟 JWT Access Token + HttpOnly `ct_refresh` Refresh Cookie（单次轮换）。 |
| 内容类型 | JSON 请求/响应 `application/json; charset=utf-8`；SSE `text/event-stream; charset=utf-8` |
| 成功响应 | 资源对象或列表 `{ "data": [...] }`；批量状态接口 `{ "ok": true, ... }` |
| 错误响应 | `{ "error": "可读错误信息" }`（HTTP 400/401/402/403/404/409/429/500/502/503）；网关 `/v1/*` 错误为 `{ "error": { "message", "type", "code" } }` |
| 分页 | 列表多用 `limit` / `offset` 查询参数（上限 2000）；大表默认 20~500 |
| 时间 | 毫秒时间戳用 `*_ms` / `*AtMs`（BIGINT），ISO 时间字符串用 `*At`（UTC） |
| 角色 | `superadmin` > `admin` > `user`；管理接口按 RBAC `subject/resource/action` 校验 |
| 限流 | 登录：IP 20/min、账号 10/min；已认证请求 300/min；虚拟 Key 可按 Key 设置分钟限流 |

## 2. 认证与安全

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/api/login` | 公开 | `{user, pass, totp?, remember?}` → `{token, access_token, token_type, expiresAt, role, user, session}`；启用 TOTP 时必须传 `totp` |
| POST | `/api/register` | 公开（需开启注册） | `{user, pass}` |
| GET | `/api/auth/settings` | 公开只读 | `{registrationEnabled, welcomeCredits}` |
| PATCH | `/api/auth/settings` | admin | 更新注册开关/欢迎积分 |
| POST | `/api/auth/refresh` | Refresh Cookie | 轮换 Refresh Cookie 并返回新 Access Token |
| POST | `/api/auth/logout` | 会话可选 | 撤销当前 `sid` 并清除 Cookie |
| GET | `/api/me` | 已认证 | 当前用户、积分、用量、我的 Key、最近请求 |
| GET | `/api/me/keys` | 已认证 | 我的网关 Key 列表 |
| POST | `/api/me/keys` | write | `{name, rateLimit?, budgetTokens?}` → 创建 Key（明文仅返回一次） |
| DELETE | `/api/me/keys/{id}` | write | 冻结我的 Key；`/restore` 恢复；`/permanent` 删除 |
| POST | `/api/security/totp/setup` | 已认证 | 生成 TOTP secret/uri/code |
| POST | `/api/security/totp/enable` | 已认证 | `{code}` 启用 TOTP |
| POST | `/api/security/passkey/challenge` | 已认证 | 获取 WebAuthn 注册挑战 |
| POST | `/api/security/passkey/register` | 已认证 | `{clientDataJSON, attestationObject}` 注册 Passkey |
| POST | `/api/auth/passkey/login/options` | 公开 | `{user}` → 挑战与凭据列表 |
| POST | `/api/auth/passkey/login/verify` | 公开 | 断言登录 |
| POST | `/api/security/oauth/start` | 已认证 | `{provider?, authorizeUrl?}` → PKCE state/codeChallenge |
| GET/POST | `/api/auth/oauth/callback` | 公开 | `{code, state}` 交换 token / 绑定 subject |
| GET | `/api/security/status` | 已认证 | 缓存模式、RBAC 规则、DB、插件、语言、会话、结算单 |
| GET/POST | `/api/security/rbac` | admin（写需 RBAC 规则） | 查询 / `{action:'add'|'remove', subject, resource, actionName}` |
| GET | `/api/security/sessions` | 已认证 | 登录会话列表 |
| GET | `/api/security/reservations` | 已认证 | 预扣费/结算单列表 |
| GET/POST | `/api/security/task-plugins/*` | admin | JS 任务插件安装/执行/删除 |

## 3. 用户与 API 用量

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/users` | admin | 用户列表（普通管理员看不到超管） |
| POST | `/api/users` | admin | `{name, pass, role:'user'|'admin', credits, allowWebLogin}` |
| PATCH | `/api/users/{name}` | admin | 改密码/角色/禁用/`allowWebLogin`/`addCredits` | RBAC：普通管理员不能改超管 |
| DELETE | `/api/users/{name}` | admin | 删除用户；不能删自己；至少保留一个超管 |
| GET | `/api/usage/apiconnections` | admin | 按账号/Key/模型汇总连接、请求、Token、积分 |

## 4. 平台账号、供应商与授权

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/platform/providers` | admin | 供应商插件清单：`id,name,enabled,builtin,capabilities,ui` |
| POST | `/api/platform/providers` | admin | 新增自定义供应商插件（持久化 providers.json） |
| PATCH/DELETE | `/api/platform/providers/{id}` | admin | 启停 / 删除自定义供应商 |
| GET | `/api/platform/accounts` | admin | 账号列表（displayName/phone 手机号显示） |
| POST | `/api/platform/accounts/import` | admin | 手动导入凭据 `{platform, account, accountId, accessToken, refreshToken}`；成功后核心自动签到一次 |
| PATCH/DELETE | `/api/platform/accounts/{id}` | admin | 修改权重/启停/签到开关 / 删除凭据 |
| POST | `/api/platform/accounts/{id}/reauthorize` | admin | 按插件 `login.start` 生成授权链接/设备码 |
| POST | `/api/platform/accounts/{id}/checkin` | admin | 手动单账号签到一次 |
| POST | `/api/platform/accounts/{id}/probe` | admin | 单账号只读探测 |
| POST | `/api/platform/accounts/probe` | admin | 全部账号只读探测（`{id?}` 可限定） |
| GET | `/api/platform/accounts/keepalive` | admin | 反代平台账号保活状态 |
| POST | `/api/platform/accounts/keepalive/run` | admin | 立即执行保活（`{force}`） |
| GET | `/api/platform/accounts/duplicates` | admin | 检测同平台重复账号（只读） |
| POST | `/api/platform/accounts/duplicates/merge` | admin | 合并重复账号 |
| POST | `/api/platform/accounts/refresh` | admin | 核心裁定续期窗口并调用插件 `refresh` 钩子；`{"force":true}` 强制全量 |
| POST | `/api/platform/accounts/{id}/refresh` | admin | 单账号立即续期；无 refreshToken 返回 409 |
| POST | `/api/platform/accounts/{id}/device` | admin | 设置设备身份 `{mode:"derived"\|"custom", machineId?, sessionId?}` |
| POST | `/api/platform/accounts/{id}/device/rotate` | admin | 轮换设备 Session ID |
| POST | `/api/platform/account-rotation/reset` | admin | 清空全部账号冷却 |
| POST | `/api/platform/accounts/{id}/rotation/reset` | admin | 清空单账号冷却 |
| POST | `/api/platform/account-login/start` | admin | `{platform, region?, callbackUrl?}` → `{ok, loginId, platform, authUrl, userCode?, ui, expiresInSec}` |
| POST | `/api/platform/account-login/{loginId}/poll` | admin | 轮询授权结果；Trae 可传 `{code}`；成功后核心落库、探测、自动签到并附 `checkin` 字段 |
| POST | `/api/platform/account-login/{loginId}/cancel` | admin | 取消授权会话 |
| POST | `/api/platform/account-login/{loginId}/code` | admin | 提交授权码 |
| GET | `/api/platform/account-login/{loginId}` | admin | 会话信息 |
| GET | `/api/platform/trae/callback` | 公开（state 校验） | Trae OAuth 回调页；POST 返回 JSON |
| GET | `/api/platform/overview` | admin | 总览、网关统计、账号健康 |

## 5. 模型目录、路由与网关

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET/PATCH | `/api/platform/settings` | admin | 全局设置（网关开关、direct 开关、默认策略、公开地址等） |
| GET | `/api/platform/models` | admin | 模型目录与各平台 binding |
| PATCH | `/api/platform/models/{id}` | admin | 修改暴露/自定义名/binding/轮换策略 |
| POST | `/api/platform/models/bulk` | admin | 批量暴露/隐藏 |
| GET/POST | `/api/platform/upstreams` | admin | 上游网关列表 / 新增 |
| GET/POST | `/api/platform/virtual-keys` | admin | 虚拟 Key 列表 / 创建（`owner` 绑定账号） |
| DELETE | `/api/platform/virtual-keys/{id}` | admin | 冻结；`/restore` 恢复；`/permanent` 删除 |
| GET | `/api/platform/gateway/requests` | admin | 最近网关请求日志 |
| GET | `/v1/models` | 虚拟 Key | 暴露模型清单（auto 模式在前） |
| POST | `/v1/chat/completions` | 虚拟 Key | OpenAI 兼容对话（支持 SSE）；失败自动切换候选 |
| POST | `/v1/responses` | 虚拟 Key | Responses API |
| POST | `/v1/messages` | 虚拟 Key | Anthropic 兼容消息 API |
| POST | `/v1/messages/count_tokens` | 虚拟 Key | Token 估算 |
| GET/POST | `/v1/search`、`/v1/web_search` | 虚拟 Key | WorkBuddy 联网搜索（不消耗模型 token） |
| POST | `/v1/audio/speech`、`/v1/audio/transcriptions` | 虚拟 Key | TTS/ASR（ComfyFleet） |
| GET/POST | `/mcp/sse`、`/mcp/message` | 已认证 | MCP JSON-RPC 查询工具 |

## 6. 统计、余额与监控

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/dashboard` | admin | 今日/昨日消耗、平台分布、趋势、活跃率 |
| GET | `/api/query?group=day|hour|hourPlatform|halfHourPlatform|minutePlatform|week|session|model|account&platform=&from=&to=&limit=` | admin | 多维度用量聚合 |
| GET | `/api/balances` | admin | 各平台账号最新余额 |
| GET | `/api/credits/detail?platform=&month=&accountId=&from=&to=&limit=` | admin | 积分消耗明细 |
| GET | `/api/expiring?days=7` | admin | 即将到期额度包 |
| GET | `/api/monitor/stream?token=<JWT>` | admin | SSE 实时监控，每 1.5 秒推送 `{callsPerMin, inputTokensPerMin, outputTokensPerMin, creditPerMin, pendingBillCount, onlineAccounts, onlineKeys, recent[]}` |
| GET | `/api/poll/status` | admin | 采集状态与周期 |
| POST | `/api/poll/now` | admin | 立即触发一轮采集 |

## 7. 插件与热加载

插件管理 CRUD（管理员；`/v1/api/plugins*` 为等价别名；前端同源调用 `http://<host>:18080/api/plugins*`，直连后端 `http://<host>:3100`；`Authorization: Bearer <token>`，详见 PLUGIN_SPEC.md 第 7 节）：

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/plugins` | admin | 插件列表：`{routes:[...], plugins:[{id,name,version,apiVersion,description,capabilities,ui,config,configSchema,routes,builtin,enabled}], errors, slots}` |
| GET | `/api/plugins/{id}/detail` | admin | 单个插件详情：清单 + `config`/`configSchema` + 后端源码 `code` + UI 源码 `uiCode` + `installed`/`builtin`/`enabled`（前端编辑表单回填用） |
| GET | `/api/plugins/{id}/config` | admin | 读取当前配置（已合并 schema 默认值）：`{ok,id,config,configSchema}` |
| POST | `/api/plugins` | admin | 安装（新建/覆盖）插件：`{id, code, uiCode?}`，写入 `USER_PLUGIN_DIR`，自动启用并热加载 |
| PUT/PATCH | `/api/plugins/{id}` | admin | 更新已安装插件源码：`{code?, uiCode?}`；内置插件只读（400 `builtin:true`），用同 ID `POST /api/plugins` 安装覆盖副本；`uiCode:""` 删除 UI 模块 |
| PUT | `/api/plugins/{id}/config` | admin | 保存插件配置：`{config:{...}}`，按 `configSchema` 校验后持久化并热加载 |
| POST | `/api/plugins/{id}/enable` / `disable` | admin | 启用 / 停用插件（状态持久化到 `data/plugin-manager.json`） |
| DELETE | `/api/plugins/{id}` | admin | 卸载用户安装插件（删除 `py`+`ui` 文件并清配置）；内置插件退化为停用并返回 `{ok:true,disabledInstead:true}` |
| GET | `/api/ui/plugins` | 已认证 | 前端可挂载的 UI 插件元数据（`id,title,description,module,icon`） |
| GET | `/api/ui/plugins/{id}/module` | 公开静态 | 返回 `plugins/ui/<id>.js` 浏览器 ES Module |
| GET | `/api/plugins/{id}` 等 | 按插件约定 | 各插件自有的状态接口（如 `/api/plugins/workbuddy`、`/api/plugins/workbuddy/accounts`），与核心 CRUD 子路径不冲突 |
| GET | `/api/hot-reload/status` | admin | 热加载开关、模式、监视白名单、插件热检测状态 |
| POST | `/api/hot-reload/apply` | admin | 立即检查并热应用前端资产/插件；`{dryRun?}` |
| GET | `/health` | 公开 | 存活检测：`{ok:true}` |

连接示例：

```bash
BASE=http://192.168.188.11:18080
TOKEN=$(curl -s -X POST $BASE/api/login -H 'content-type: application/json' \
  -d '{"user":"admin","pass":"<管理员密码>"}' | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])')
curl -s $BASE/api/plugins -H "Authorization: Bearer $TOKEN"
```

## 8. 响应示例

```http
POST /api/login
Content-Type: application/json
{"user":"fireabyss","pass":"••••••"}

200 OK
Set-Cookie: ct_refresh=<opaque>; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=604800
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "access_token": "eyJ...",
  "token_type": "Bearer",
  "expiresAt": 1798539999999,
  "role": "superadmin",
  "user": {"name":"fireabyss","role":"superadmin","credits":0,"allowWebLogin":true},
  "session": {"sid":"...","current":true,"login_method":"password"}
}
```

```http
POST /api/platform/account-login/start  {"platform":"Trae"}
200 OK
{
  "ok": true, "loginId": "trae_...", "platform": "Trae",
  "authUrl": "https://www.trae.cn/authorization?auth_from=trae&auth_type=code&code_challenge_method=S256…",
  "expiresInSec": 600, "authMode": "code",
  "instruction": "打开授权链接并登录 Trae 账号，页面会显示 10 分钟有效的授权码…"
}
```

`WorkBuddy`、`Trae`、`MiniMax` 均支持浏览器/设备码授权登录（其余平台用 `/api/platform/accounts/import` 手动导入 accessToken）。**续期窗口由核心裁定**（总有效期 >12h→到期前 12h、≤12h→到期前 1h），插件只做协议级令牌交换；详见 `docs/PLUGIN_SPEC.md` 第 8 节。
`POST /api/platform/accounts/{id}/reauthorize` 为已有账号重新发起同一流程。

错误示例：
```json
{"error":"用户积分不足，请联系管理员充值"}
```
