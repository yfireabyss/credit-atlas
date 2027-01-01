# Credit Atlas 0.3.0 API

- 管理面 `/api/*`：需 `Authorization: Bearer <JWT>`（标注 public 的除外）；标注「admin+」要求 admin 或 superadmin。
- **初始引导门禁**：引导完成前（`bootstrap_state.done=0`）除 `/api/login`、`/api/auth/refresh`、`/api/auth/logout`、`/api/auth/change-password`、`/api/bootstrap/status` 外的 `/api/*` 一律 `403 {"code":"bootstrap_required"}`；强制改密未完成时除改密接口外一律 `403 {"code":"must_change_password"}`。
- 网关 `/v1/*`：需虚拟 Key `cp_...`（`Authorization: Bearer` 或 `x-api-key`），返回 OpenAI 风格 `{error:{message,type,code}}`。

## 认证 / 账户
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/api/login` | public | `{username,password}` → `{ok,token,access_token,session}` + `ct_refresh` Cookie |
| POST | `/api/auth/refresh` | public(靠 Cookie) | 刷新会话 |
| POST | `/api/auth/logout` | — | 撤销当前会话 |
| GET | `/api/me` | 登录 | 当前用户、用量、积分（含 `mustChangePassword`、`bootstrapDone`） |
| GET | `/api/bootstrap/status` | public | 初始引导状态 `{done, adminUsername, completedAt}` |
| GET | `/api/system/info` | public | `{publicBaseUrl, publicHost, publicPort, listenHost, listenPort, configuredBaseUrl, brandName, version, bootstrapDone}` —— 前端显示地址以它为准（按部署实际地址/端口/反代推导） |
| POST | `/api/auth/change-password` | 登录（仅强制改密账号） | `{newPassword}`（≥8 位且不得为 `admin@123`）；成功后旧 token 立即失效、`admin@123` 失效、引导完成 |
| GET | `/api/me/credits` | 登录 | 自己的积分流水 |

## 用户与积分
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/users` | 登录 | admin 只看名下 user，user 只看自己 |
| POST | `/api/users` | admin+ | 创建用户（admin 只能建 role=user，挂到自己名下） |
| PATCH | `/api/users/:name` | admin+ | 改 disabled/role/parent_admin/password |
| DELETE | `/api/users/:name` | admin+ | 删除用户（admin 只可删名下 user） |
| POST | `/api/users/:name/credits` | admin+ | `{delta,reason}` 充值/扣减，落 `credits_detail` |
| GET | `/api/users/:name/credits` | 本人或上级 | 积分流水 |

## 封堵
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/blocks` | admin+ | 生效中的封堵（过期过滤） |
| POST | `/api/blocks` | admin+ | `{scope:'user'\|'user_model'\|'user_provider',user_id,model_id?,provider_id?,minutes?,reason?}`；`minutes` 缺省/0 = 永久 |
| DELETE | `/api/blocks/:id` | admin+ | 解封 |

## 模型与倍率
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/models` | public（带 JWT 时按用户算倍率） | 已声明模型列表（不含供应商字段） |
| PATCH | `/api/models/:id` | admin+ | 平台模型改 `exposed` / `alias` / `multiplier` / `displayName` |
| GET | `/api/rates` | admin+ | 倍率覆盖表 |
| POST | `/api/rates` | admin+ | `{model_id,multiplier,username?}`（username 空=全局） |
| GET | `/api/models/available` | admin+ | `{platform:[平台模型含 exposed], dsh:[DSH 运行时模型含 exposed]}` |
| POST | `/api/models/exposure` | admin+ | `{kind:'dsh'\|'platform', provider?, id, exposed}` 单模型声明开关 |

## 对外声明模型（自定义名 + 多候选故障转移）
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/public-models` | admin+ | 列表（含 routes 顺序与 exposed） |
| POST | `/api/public-models` | admin+ | `{id,name?,exposed?,routes?:[{provider,model_id}...]}` 新建/覆盖 |
| DELETE | `/api/public-models/:id` | admin+ | 删除对外模型 |
| POST | `/api/public-models/auto` | admin+ | 自动挡：把 DSH 运行时全部上游模型声明为对外模型（同 id 多 provider 合并为候选链） |

## 虚拟 Key
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/platform/virtual-keys` | 登录 | 列表（不含明文与 hash） |
| POST | `/api/platform/virtual-keys` | admin+ | 创建，返回一次明文 `secret`（`cp_...`，owner=创建者） |

## Wiki
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/wiki` | public（带 JWT 按角色过滤） | 页面列表 |
| GET | `/api/wiki/:slug` | public（越级 403） | 页面内容 |
| POST | `/api/wiki` | admin+ | superadmin 可写任意级别；admin 只能写 admin 级 |

## 监控
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/monitor/summary` | `{onlineUsers,usersTotal,inFlight,requests24h,totalRequests,qps,tokensPerSec,perUser,perModel,perProvider}` |

## DSH 兼容插件管理（upstream = DSH 官方插件市场）
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/dsh-market?q=&category=&page=&pageSize=&refresh=1` | admin+ | **全量**官方插件市场：返回 `{total,totalAll,categories:[{id,label,count}],data:[{name,title,description,category,categoryLabel,version,modelProvider,installable}],source,fetchedAt}`；`category` 过滤分类、`q` 模糊搜索、`modelOnly=1` 仅模型接入类；索引多源（npmmirror → jsdelivr → dshopen.org）+ 落盘缓存 6h |
| GET | `/api/dsh-market/status` | admin+ | 索引源/缓存时间/条数/上次错误 |
| GET | `/api/dsh-host/bundles` / `plugins` | admin+ | 已装列表（`plugins:[{name,version,core,enabled,description}]`，`coreBundles:['@deepseek-ai/dsh-base']`） |
| POST | `/api/dsh-host/plugins/toggle` | admin+ | `{name, enabled}` 停用/启用普通插件；核心组件返回 400 `core_plugin_protected` |
| POST | `/api/dsh-host/install` / `/plugins/install` | admin+ | `{name, spec?}` 安装（二次校验模型接入类） |
| POST | `/api/dsh-host/remove` / `/plugins/remove` | admin+ | `{name}` 卸载 |
| GET | `/api/dsh-host/status` / `providers` / `models` | admin+ | 内嵌 DSH 运行时状态、供应商、模型（含 exposed） |
| POST | `/api/dsh-host/start` | admin+ | 启动内嵌 DSH 运行时 |

## 自研插件管理（upstream = 仓库 `plugins/` 目录）
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/inhouse-market` | admin+ | 扫描 `plugins/<id>/plugin.json`，含 installed/updatable/enabled |
| GET | `/api/inhouse-plugins` | admin+ | 已安装列表 |
| POST | `/api/inhouse-plugins/install` | admin+ | `{id}` 安装（复制到 `DATA_DIR/plugins/<id>/`） |
| POST | `/api/inhouse-plugins/update` | admin+ | `{id}` 更新 |
| POST | `/api/inhouse-plugins/toggle` | admin+ | `{id, enabled}` 启用/停用 |
| POST | `/api/inhouse-plugins/remove` | admin+ | `{id}` 卸载 |

## 网关（虚拟 Key `cp_...`）
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1` | 服务名 + 协议清单（`openai-chat`/`openai-responses`/`openai-models`/`anthropic-messages`/`openai-search`/`openai-audio` 清单） |
| GET | `/v1/health` | 健康检查 |
| GET | `/v1/models` | 已声明模型（public models + 平台/DSH 单模型声明），带 `credit_multiplier`，不含供应商 |
| POST | `/v1/chat/completions` | OpenAI Chat Completions（SSE/非流式）：public model 按候选顺序故障转移调用 DSH `llm.stream`；否则平台模型走 DSH 或 `upstreamBaseUrl` 转发 |
| POST | `/v1/responses` `POST /v1/messages` `POST /v1/search` | 经 `settings.upstreamBaseUrl` 转发（无上游时 503 `upstream_not_configured`） |

错误码示例：`invalid_api_key` 401、`insufficient_credits` 402、`user_suspended`/`model_forbidden_for_user`/`provider_forbidden_for_user` 403、`model_not_found` 404、`model_unavailable` 503、`upstream_not_configured` 503、`unsupported_content` 400。

（`/v1/messages/count_tokens`、`/v1/audio/*` 当前**未实现**，请求返回 404。）

### 0.3.0 新增：插件配置 / 侧边栏 / 可用性清单 / 自研插件 UI
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/dsh-host/plugin-detail?name=<包名>` | admin+ | 插件详情：`{name,core,enabled,version,description,manifest,config:{ns,value,schema,revision,autoGenerate}}`（`config` 来自内嵌 DSH `settings.describe()`） |
| GET | `/api/dsh-host/config?ns=<ns>` / `/api/dsh-host/config/:ns` | admin+ | 读取插件配置节（settings 表单）`{ns,value,schema,revision}`；DSH 未就绪 503 `dsh_runtime_unavailable` |
| POST | `/api/dsh-host/config` `{ns,patch,expectedRevision?}` / `/api/dsh-host/config/:ns` | admin+ | 写回插件配置（`settings.update`），乐观锁冲突 409 |
| GET | `/api/dsh-host/plugin-sidebar?name=<包名>` | admin+ | 侧边栏开关：`{supported,value}`（读插件配置 `sidebarPanel` 字段） |
| GET | `/api/availability/overview` | admin+ | 可用 / 不可用 模型与账号清单 |
| POST | `/api/availability/probe` | admin+ | 立即检测：对每个 provider `listModels` 探活并写清单 |
| POST | `/api/availability/reset` | admin+ | 重置清单 |
| GET | `/api/inhouse-plugins/:id/ui.js` | admin+ | 已安装自研插件的前端面板模块（`export function mount(root, ctx)`） |
| GET | `/api/plugins/<id>...` | admin+ | 自研插件自己注册的路由（account-hub / account-rotation / availability / monitor） |

### 0.3.0 用户资料与积分补充
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/me` | 已登录 | `user` 增加 `email`、`unlimitedCredits` |
| PATCH | `/api/me/profile` | 已登录 | `{email}` 修改自己的邮箱（格式校验，空串清除），返回 `{ok, email}` |
| POST | `/api/me/change-password` | 已登录 | `{oldPassword, newPassword}` 自助改密：新密码 ≥8 位；改密后旧密码失效、旧 token 立即失效（`password_version` 递增） |
| POST | `/api/users` | admin+ | 可选 `email` 字段 |
| PATCH | `/api/users/:name` | admin+ | 支持 `email`、`password`、`disabled`、`role`、`parent_admin` |
| GET | `/api/users` | 已登录 | 每行带 `email`、`unlimitedCredits` |
| POST | `/api/users/:name/credits` | admin+ | 对 `superadmin` 返回 400 `unlimited_credits`（余额无限，无需充值/扣减） |

**超级管理员无限余额**：`role='superadmin'` 不设余额上限、不做余额校验（`/v1/chat/completions` 不返回 402）；调用时只累计 `used_credits`，`credits` 余额不再扣减；`/v1/models` 等行为不变。

### 0.3.0 补齐能力接口（渠道 / 选路 / 熔断 / Key 策略 / 审计 / 账单 / 配置导入导出）
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/channels` | admin+ | 渠道列表（首次调用自动从 DSH 运行时/已声明模型同步） |
| POST | `/api/channels` | admin+ | 新建渠道 `{id?,name,type,provider_id,base_url,credentials_ref,models[],groups[],priority,weight,enabled}`；`type ∈ dsh_plugin|openai_compat|anthropic_compat|gemini_compat` |
| PATCH / DELETE | `/api/channels/:id` | admin+ | 更新 / 删除渠道 |
| POST | `/api/channels/:id/test` | admin+ | 连通性测试（dsh_plugin 检查运行时 provider 模型；兼容型用 base_url 探测），结果写 `health` |
| POST | `/api/channels/sync` | admin+ | 从 DSH 运行时同步渠道（幂等，不覆盖用户配置） |
| POST | `/api/channels/import` | admin+ | 批量导入 `{rows:[...]}` / `{csv:"..."}` / `{json:"..."}` |
| GET / POST | `/api/routing/strategy` | admin+ | 读/写选路策略：`priority`（默认，保持原顺序）/`weighted`/`round_robin`/`least_used`/`cost_optimized`/`quota_aware` |
| GET | `/api/circuits` | admin+ | 熔断状态列表（provider/model/是否打开/剩余冷却/失败次数/最后错误） |
| POST | `/api/circuits/reset` | admin+ | 重置熔断（可传 `provider`/`model_id`，空则全部） |
| GET | `/api/logs` | admin+ | 请求明细，支持 `model/owner/provider/status/request_id/limit` 过滤 |
| GET | `/api/audit` | admin+ | 审计日志（管理操作），支持 `actor/action/target/limit` |
| GET | `/api/billing/usage?days=7` | 已登录 | 按天/用户/模型聚合的用量与积分（来自 `requests`） |
| GET / POST | `/api/billing/plans` | 读:已登录 / 写:admin+ | 套餐列表 / 新建或更新套餐 `{id?,name,price,quota,days}` |
| GET / POST | `/api/groups/rates` | 读:admin+ / 写:admin+ | 分组倍率列表 / 设置 `{grp,model_id,multiplier}` |
| GET | `/api/config/export` | admin+ | 导出配置（路由策略 + 渠道 + 分组倍率 + 对外模型，不含凭据明文） |
| POST | `/api/config/import` | admin+ | 导入上述配置（幂等合并） |
| GET / POST / PATCH / DELETE | `/api/platform/virtual-keys[/:id]` | admin+ | 虚拟 Key 全生命周期：创建返回 `secret` 一次；支持 `quota/expires_at/expiresInDays/allowed_models/ip_allowlist/rate_limit_rpm/grp/enabled/revoke`；`GET` 每项带 `policy` |

**选路与熔断**：`/v1/chat/completions` 对外声明模型候选链按策略排序（`priority` 严格保持原顺序，其余策略会优先尝试「未熔断且可用」的候选）；候选失败即写 `model_availability='unavailable'` 并累计熔断失败（连续 3 次打开 60s 冷却），成功则清除熔断计数。
**虚拟 Key 策略**：网关 `/v1/chat/completions`、`/v1/messages`、`/v1/responses`、`/v1/search` 校验过期、额度、允许模型、IP 白名单（支持 CIDR）与每分钟限流。
**协议转换**：`/v1/messages`（Anthropic）与 `/v1/responses`（OpenAI Responses）请求转换为 OpenAI Chat 请求转发，响应再转回对应协议形状。
**请求追踪**：`requests` 新增 `request_id`、`upstream_latency_ms`、`error_code`、`vkey_name`、`grp` 列；`/api/monitor/summary` 返回 `latency{p50,p95,p99}`、`errorRate`、`perKey`。

### 可用性清单语义（模型 × 平台 两层，0.3.0 更新）
- **清单只回答「该模型在这个平台现在能否取到流量」**（`provider × model_id` 一行）；平台内部用哪个账号、如何轮换/签到，由上游插件自行处理。
- 转发失败 → `markModelFailure()` 写 `model_availability`：`state='unavailable'`，同时记录
  - `kind`：`quota_exhausted`（积分/额度用完）| `rate_limited`（限流）| `auth`（凭据失效/未授权）| `transient`（其它/5xx/网络）| `unknown`
  - `unavailable_since`（首次不可用时间）
  - `next_retry_at`（**恢复时间**，毫秒时间戳）：额度完成为「次日 00:10 签到后」；限流优先解析 `retry-after` / `reset` 等上游给出的重置时间，否则 60s 起指数退避（封顶 30 分钟）；凭据失效为次日；其它为指数退避
  - `retry_note`（面向人的恢复说明，如「上游限流，预计 2027-01-01 18:10 解封」）
  - `fail_count`（连续失败次数）
- **并行恢复线**：`reapExpired()` 把所有 `next_retry_at <= now` 的不可用行自动放回可用清单（清空 kind/失败计数），并在 `buildApp()` 中由 30s 间隔的调度器周期执行；读取与选路前也会惰性执行一次。成功调用 (`setModelAvailability(..., 'available')`) 同样清除这些字段。
- **换平台线**：`/v1/chat/completions` 对外声明模型的候选链按策略（`priority` 默认原序）依次尝试：某平台失败即标记不可用并切到下一个平台；全部失败返回 503 `model_unavailable`。
- 接口：`GET /api/availability/overview` 的不可用行新增 `kind / unavailable_since / next_retry_at / retry_note / fail_count / recoverable / remaining_ms`；`POST /api/availability/probe` 失败也走同一分类；`POST /api/availability/reset` 清空清单。

### 免费模型自动声明与动态同步（0.3.0 新增）
- **判定口径**：`creditMultiplier === 0` 严格等于 0 才是免费（来自运行时 `llm.listModels` / WB 插件目录）；倍率缺失或 >0 均不算免费。
- **自动声明**：`syncFreeModels()` 为每个免费模型创建对外模型 `<模型ID>-free`（名称带 `-free` 后缀、备注「免费模型（creditMultiplier=0），自动同步」、`exposed=true`、路由指向对应 `provider + model_id`）；多平台同一模型免费时合并为候选链。`auto_source='free'` 标记自动声明，`manual_override=1` 标记用户手动改过（尊重用户，不再自动改）。
- **动态调整**：每次同步（运行时启动、DSH 模型刷新、手动刷新）都会：新免费 → 自动声明；不再免费 → 自动撤销（`exposed=false`，保留记录）；手工声明的同名模型不覆盖；手工改过的自动声明不撤销。
- **刷新周期**：`startModelRefreshScheduler(6)` 每 6 小时调用 `refreshAndSyncFree()`；WB 插件自身 `multiplierRefreshHours` 默认 6 小时。`refreshDshModels()` 完成后自动同步免费模型。
- **倍率**：`effectiveMultiplier('<id>-free')` 返回 0（除非用户在 `model_rates` 中显式覆盖）。
- **接口**：`GET /api/models/free`（admin+，当前免费模型清单与上次刷新时间）、`POST /api/public-models/sync-free`（admin+，立即刷新并同步），`GET /api/public-models` 每项返回 `auto_source / manual_override / note`。
- **前端**：模型管理页「同步免费模型」按钮 + 免费模型计数与刷新时间；对外声明模型列表对自动免费项显示「免费·自动」徽标。

## 0.4.0 新增 API
- 分页：`GET /api/{users,channels,platform/virtual-keys,public-models,logs,audit}?page=&pageSize=15|30|50&sort=&order=&q=` → `{data,total,page,pageSize,pages}`
- 渠道多 Key：`GET|POST /api/channels/:id/keys`、`DELETE /api/channels/:id/keys/:keyId`
- 亲和缓存：`GET /api/channel-affinity/:tokenId/:model`、`POST /api/channel-affinity`
- 模型元数据：`GET /api/model-metadata`、`POST /api/model-metadata/sync`、`PATCH /api/model-metadata/:provider/:modelId`
- 运营：`GET|POST /api/redemption-codes`、`POST /api/redemption-codes/redeem`、`GET|POST /api/subscriptions`、`GET /api/wallet/transactions`、`POST /api/wallet/topup`、`GET|POST /api/user-groups`、`GET /api/analytics/rankings`
- 通知与任务：`GET|POST /api/notifications`、`POST /api/notifications/:id/read`、`GET|POST /api/system-tasks`、`POST /api/system-tasks/run`
- 安全：`GET /api/auth/2fa/status`、`POST /api/auth/2fa/{enroll,verify,disable}`、`GET|POST /api/auth/passkeys`、`POST /api/auth/passkeys/{register,login}/{begin,finish}`、`GET|POST /api/oidc/providers`、`POST /api/oidc/{start,callback}`、`GET|POST|DELETE /api/request-policies`
- 运维：`GET /api/performance/metrics`、`GET|POST /api/backup`、`POST /api/backup/restore`
- DSH 原生卡片：`/plugins/dsh-connect-{workbuddy,trae}/*`（30 条），`/api/dsh-host/plugin-routes`、`/api/dsh-host/trae-oauth/{start,poll}`、`/api/dsh-host/trae-discover`
