# Credit Atlas API 审计（对照 QuantumNous/new-api 规范，当前 Python 实现）

审计日期：2026-12-29 · 架构：Python 3.12 + FastAPI + PyMySQL + 供应商插件

## 1. 已落地能力（Python 后端）

- **JWT 短效 Access Token + HttpOnly Refresh Cookie 轮换**：`backend_py/app/security.py` HS256 JWT；Refresh Cookie 单次轮换；`auth_sessions` 登录会话控制面，logout 撤销 sid；`auth_version` 在密码/角色/禁用变更时递增使旧会话失效；`/api/auth/refresh`、`/api/auth/logout`。
- **三角色 RBAC + Web 登录许可**：`superadmin/admin/user`，`allowWebLogin`（超管默认关闭 Web 登录），层级授权在服务端强制；`/api/users/*` CRUD 与 `/api/usage/apiconnections` 连接/API Key 统计；前端桌面/移动自适应页面。
- **TOTP（RFC 6238）**：`/api/security/totp/setup|enable`，登录必须携带 `totp`；**WebAuthn/Passkey** 与 **OAuth/OIDC PKCE** 接口。
- **插件化供应商**：核心 `provider_hub` 定义通用钩子（转发 attempt、登录/轮询/授权码/凭据落盘、签到、探测、费率、采集、搜索、免费配额窗口）；WorkBuddy、Trae、MiniMax、DeepSeek web 全部以插件提供；核心转发引擎 `gateway._relay_provider` 负责账号轮换、冷却、并发信号量、会话亲和、流式保活与错误脱敏。
- **插件管理与启动保护**：插件 CRUD（列表/详情/配置/安装/启停/卸载）+ 热重载替换路由；启动分阶段校验、失败隔离持久化、`plugin-errors.log` JSONL、前端失败详情展示（见 `docs/PLUGIN_SPEC.md` 第 7–9 节）。
- **模型网关**：`/v1/models`、`/v1/chat/completions`、`/v1/responses`、`/v1/messages`、`/v1/messages/count_tokens`、`/v1/search`、`/v1/web_search`、`/v1/audio/*`；虚拟 Key `cp_` 仅存 SHA-256；对外错误统一脱敏（429/503/504/502），不暴露后台供应商名称与上游原文。
- **数据与采集**：MySQL 8.4 `credit_mcp` 为唯一主库（`credits_detail/balances/expire_lots/granted_lots/poll_log/requests` 等）；`POST /api/poll/now` 调用各供应商 `collect_usage/collect_balances` 钩子采集并写入 MySQL，后台 `POLL_MS` 定时采集；无 SQLite 运行时依赖。
- **规范化**：OpenAI/Anthropic 兼容请求转换、usage 缓存字段归一（含 prompt_tokens_details.cached_tokens / prompt_cache_hit_tokens）、自动档模型库自定义（auto-free/auto-speed/auto-performance，前端可配置）。
- **测试与守卫**：`bash scripts/guard.sh`（Python 语法/import/OpenAPI/硬编码 IP/pytest/前端接口覆盖）；单测覆盖安全、插件启动校验与隔离、核心转发并发与轮换、采集写入、供应商插件契约。

## 2. 与 new-api 的差距 / 后续可选

- 计费预扣 hold/settle/refund 与 Redis 多节点缓存、Casbin 策略文件、任务插件 JS 运行时：Python 端当前未实现（本平台计费以平台积分/费率统计为主，虚拟 Key 鉴权已实现）。
- PostgreSQL 兼容：当前仅 MySQL。
- 完整 7 语言 i18n 字典：前端 `data-i18n` 机制保留，`/api/security/i18n` 为可扩展的字典接口。
