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

## 3. 未覆盖项（按 new-api 标准的差距）

- 未实现 JWT 短效 Access Token + HttpOnly Refresh Cookie 轮换（现为持久化 session token 哈希，7/15 天）。
- 未实现预扣费 + 差额结算/退款（现为响应后按上游 credit 1:1 扣减与账单回填）。
- 未实现 Casbin 细粒度 RBAC、TOTP/WebAuthn、OAuth/OIDC、Redis 多节点缓存。
- 前端非 React/i18next 架构，仍为单页内联 JS/CSS；已做桌面/手机响应式适配，但未引入 i18n。
- 未实现 JavaScript 任务插件运行时（moejs）与多数据库（MySQL/PostgreSQL）直连测试矩阵。

## 4. 验证

- `npm test`：89/89 通过。
- 线上 t430 `credit-mcp` 容器 healthy，`/health` 200。
