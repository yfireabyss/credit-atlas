# Credit Atlas API 全量审计（对照 QuantumNous/new-api 规范）

审计日期：2026-12-29
参考：`../new-api/AGENTS.md`、`.agents/rules/billing.md`、`docs/authentication.md`、`pluginkit/v1.md`、`web/AGENTS.md`

## 1. API 清单（共 89 条路由，含动态匹配）

| 分组 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| 认证 | `/api/login`, `/api/register`, `/api/auth/settings`, `/api/me`, `/api/me/keys` | 公开/会话 | 登录、注册、当前用户、自建网关 Key |
| 管理-用户 | `/api/users`, `/api/users/:name`, `/api/usage/apiconnections` | 管理员 | 三角色 CRUD、Web 登录许可、API 连接与用量 |
| 管理-平台控制面 | `/api/platform/*`（accounts, providers, auto-modes, models, upstreams, virtual-keys, checkins, rates, account-model-freezes, rotation-profiles/strategies, account-login, trae/callback, settings, audit, gateway/requests, monitor/stream...） | 管理员 | 供应商插件化管理与运行态 |
| 数据查询 | `/api/dashboard`, `/api/query`, `/api/accounts`, `/api/balances`, `/api/expiring`, `/api/credits/detail`, `/api/poll/*`, `/api/keys`, `/api/credentials/*`, `/api/audit` | 管理员 | 看板、维度查询、凭据与审计 |
| 网关 | `/v1/models`, `/v1/chat/completions`, `/v1/responses`, `/v1/messages`, `/v1/messages/count_tokens`, `/v1/search`, `/v1/web_search`, `/v1/audio/*`, `/mcp/sse`, `/mcp/message`, `/health` | 虚拟 Key (`cp_`) | 统一模型中继 |

## 2. 对照 new-api 规范的关键改造

1. **计费安全（billing.md）**
   - `chargeUserCredits` 拒绝 NaN/Infinity/负数/越界金额，按 1e-4 精度四舍五入，杜绝负扣费与溢出（安全不变量）。
   - `#chargeTokens` 对 `usage.credit` 做有限性与上界校验。
   - 新增 `assertBoundedUsageParams`：对 `max_tokens` / `max_completion_tokens` / `max_output_tokens` / `n` 实施 0..2,000,000 上界，在 relay JSON 解析点统一拒绝越界参数（400）。
2. **认证安全（OWASP ASVS / docs/authentication.md）**
   - PBKDF2-HMAC-SHA256 迭代从 120,000 提升到 600,000。
   - 登录接口增加 IP（20/min）与账号（10/min）双维度限流；登录审计不含口令。
   - 三角色 `superadmin/admin/user` + `allowWebLogin`（超管默认关闭 Web 登录）、层级授权在服务端强制，前端不作为安全边界。
3. **可插拔供应商（pluginkit/v1.md 思路）**
   - `lib/providers/registry.js` + 插件契约：授权（start/poll/callback/cancel/导入）、凭据、采集、余额、签到、刷新、模型直连、缓存亲和键、联网搜索、费率刷新全部封装在插件内，核心按能力探测调用。
4. **数据与兼容性**
   - 主库 SQLite（WAL），经 `VACUUM INTO` 一致性快照持久化至 MySQL（platform_files）；快照忽略 `-wal/-shm` sidecar，避免 `database disk image is malformed`。
   - 不声称支持 PostgreSQL；如需跨三库兼容需按 new-api 规范另行迁移模型层与测试矩阵。

## 3. 已补齐项（逐项实现并验证）

- **JWT 短效 Access Token + HttpOnly Refresh Cookie 轮换**：`lib/security.js` HS256 JWT 15 分钟；Refresh Cookie `HttpOnly; SameSite=Strict; Path=/api/auth` 单次轮换；`auth_sessions` 登录会话控制面，logout 撤销 sid；`auth_version` 在密码/角色/禁用变更时递增使旧会话失效；`/api/auth/refresh`、`/api/auth/logout`；前端 401 自动 refresh 重试。
- **预扣费 + 差额结算/退款**：`lib/billing-hooks.js` 在转发前检查余额并预扣 hold（0.01 起，受余额/上界约束）；`#chargeTokens` 结算实际上游 credit，多退少补；转发异常路径自动 refund；`billing_reservations` 记录 held/settled/refunded 全生命周期；金额拒绝 NaN/Infinity/负值/越界。
- **Casbin 风格 RBAC**：`Rbac` 策略文件 `data/rbac.json`，默认策略覆盖 superadmin/admin/user；`needAdmin` 按资源（users/platform/provider/monitor/usage/security/rbac 等）+ action（read/write）强制鉴权；`/api/security/rbac` 增删规则。
- **TOTP（RFC 6238）**：`/api/security/totp/setup|enable`，启用后登录必须提交 `totp` 验证码（错误返回 401 totpRequired）。
- **WebAuthn/Passkey**：注册挑战 + 注册校验（P-256 COSE 公钥）+ 断言校验函数；`/api/security/passkey/challenge|register`、`/api/auth/passkey/login/options|verify`。
- **OAuth/OIDC**：`/api/security/oauth/start`（state + PKCE S256）、`/api/auth/oauth/callback`（state 校验、code 交换、subject 绑定）。
- **Redis 多节点缓存**：`CacheStore` 支持 `REDIS_URL`（ioredis），不可用时内存降级；已用真实 Redis 验证 `mode=redis get=v1`。
- **前端 i18n**：`lib/i18n.js` 7 语言字典与接口 `/api/security/i18n`；控制台语言切换器、导航与页面标题按字典翻译。
- **JavaScript 任务插件运行时**：`lib/task-plugin.js` 隔离 vm 执行 manifest（apiVersion/key/name/models/routes）与 native 处理器；路由匹配、usage 事实统一上界裁剪；`/api/security/task-plugins/install|execute`、`DELETE /api/security/task-plugins/:key`，并在 HTTP 顶层挂载插件声明路径（如 `/demo/v1/jobs`）。
- **多数据库兼容层与测试矩阵**：`lib/db.js` 统一 `Db`（SQLite / MySQL / PostgreSQL），`?` 占位符自动转换 `$n`；已用真实实例验证：SQLite、MySQL 8.4（连接 TLS/公钥检索、VARCHAR/DOUBLE 类型修正）、PostgreSQL 15（`username` 跨库列名、pg rows 返回结构）；auth 表移除 SQLite 专属 `ON CONFLICT`。
- **回归测试**：新增 `lib/security.test.js`（JWT/TOTP/RBAC/CacheStore/TaskPlugin/RBAC、计费 hold/settle/refund、SQLite 兼容层），全量 96/96 通过。

## 4. 验证

- `npm test`：89/89 通过。
- 线上 t430 `credit-pool-service-mcp` 容器 healthy，`/health` 200。
