# Credit Atlas 0.3.0 — Atlas Gateway

Node.js（24）+ TypeScript 单栈：**中转网关 + 模型/积分控制台**。单端口 3100 同时提供前端与 API，数据落 SQLite（`data/atlas.sqlite`），**无 MySQL、无 Python、无 MCP、无 Ollama**。

## 快速开始

### Docker 一键部署（推荐，运行代码全部在镜像内）

```bash
cp .env.example .env    # 改 ADMIN_PASS / JWT_SECRET
bash deploy.sh           # 构建（npm 淘宝源 + GitHub 加速已固化进镜像）并启动
curl -s http://127.0.0.1:3100/health

## 0.4.0 功能总览
- **5 顶级导航**：网关运行 / 账号与访问 / 运营与商业 / 插件与工具 / 系统与设置（保留宝塔式标签条语义，设置支持钻入式子侧栏 8 组）
- **服务端分页**：`page/pageSize(15|30|50)/sort/order/q`，响应带 `total/page/pages`；偏好持久化；列表操作局部刷新不回顶
- **渠道体系**：多 Key、亲和缓存、批量测速、上游模型抓取（SSRF 防护）、类型预设与字段提示
- **模型与元数据**：`model_metadata` 真实上下文/倍率/多模态同步（90 条），对外声明单一事实源与上游暴露联动
- **运营与商业**：兑换码生成与核销、订阅、钱包流水、用户组倍率、用量排行、通知公告、系统任务中心
- **安全与运维**：IP 黑白名单、Guardrails、SSRF、Webhook、TOTP 2FA、Passkey(WebAuthn)、OIDC、统一请求策略、性能监控、备份恢复
- **DSH Web 原生兼容**：内嵌 webServer 适配层挂载 30 条 WB/Trae 原生路由（扫码登录/账号导入导出/签到/刷新/能力开关）

# 同一主机多实例（独立端口/数据/目录）
bash deploy.sh --name test --port 3200
bash deploy.sh --list
```

- **固化目录** `deploys/<实例>/workspace/`：源码、依赖、编译产物、运行数据都在宿主；容器重建或换镜像都不丢。
- 容器内即可更新：`docker exec credit-atlas-main git -C /workspace pull`、`npm --prefix /workspace install <pkg>`（源已配好）。
- 镜像自带完整运行环境（node 24 / npm / git / 编译链）与内嵌 DSH 运行时。

### 本机直接运行

```bash
npm install            # 可选：装 @deepseek-ai/dsh 才启用内嵌 DSH 运行时（npm i @deepseek-ai/dsh）
npm run build
node dist/cli.js install      # 初始化 SQLite、种子管理员、内置 Wiki
node dist/cli.js start        # 监听 127.0.0.1:3100（HOST/PORT 可配）
```

### 默认超级管理员与初始引导

| 项 | 值 |
|---|---|
| 默认超级管理员用户名 | **`admin`** |
| 默认密码 | **`admin@123`** |

- 全新部署**只有**这个超级管理员：`admin` / `admin@123`（可在 `.env` 用 `ADMIN_USER` / `ADMIN_PASS` 覆盖初始值）。
- **初始引导流程**：`admin` 第一次登录后，系统**强制要求修改密码**；修改成功后默认口令 `admin@123` 立即失效（哈希被替换），不得再次使用。
- 在 `admin` 完成首次改密之前：**其他用户不得创建**（所有 `/api/*` 除登录/改密/引导状态外返回 `403 bootstrap_required`）。
- 引导是幂等的：重启不会把 `admin@123` 恢复回来；引导完成后，`admin` 用新密码登录。
- `GET /api/bootstrap/status` 可查看引导是否完成；`POST /api/auth/change-password` 供强制改密调用（需登录 Token，`{newPassword}`）。

## 功能总览

- **控制台页面**（左侧导航）：监控大屏、封堵管理、模型管理、用户与积分、Wiki 文档、接入点、DSH 插件管理、自研插件管理。
- **三级用户**：`superadmin` / `admin` / `user`；admin 只管理 `parent_admin` 名下的 user。
- **积分**：`credits_detail` 流水，管理员充值/扣减；网关按 `(输入+输出 tokens)/1000 × 倍率` 扣费，不足返回 `402 insufficient_credits`。
- **封堵**：`user` / `user_model` / `user_provider` 三种粒度，命中 403，`until_ms=0` 永久，到期自动失效。
- **模型管理**：
  - DSH 上游模型默认不对外声明，管理员逐个放行（`dsh_model_exposure`）；
  - **对外声明模型**（`public_models` + `public_model_routes`）：对外 ID/显示名可自定义，可挂 1..N 个内部上游候选并排序；**自动挡**一键声明全部上游模型；调用按候选顺序故障转移，全失败返回 `503 model_unavailable`（「模型暂时无法使用」）；
  - 倍率：`model_rates` 支持全局与按用户覆盖，`/v1/models` 返回 `credit_multiplier`；用户侧响应不含上游供应商字段。
- **网关 `/v1`**：`/v1`、`/v1/health`、`/v1/models`、`/v1/chat/completions`（OpenAI 协议，SSE 流式；优先直连内嵌 DSH `llm.stream`，否则回退 `settings.upstreamBaseUrl` 转发；`/v1/responses`、`/v1/messages`、`/v1/search` 经 `upstreamBaseUrl` 转发）。
- **内嵌 DSH 运行时**：可选依赖 `@deepseek-ai/dsh`（peer，可选），同进程 `profile-boot` 启动 `dsh-base` + 已登记 bundle，**不监听额外端口**；提供 `ctx.llm` 等服务与 `/api/dsh-host/{status,start,providers,models}`。`/api/dsh-host/start` 可启动运行时。
- **两套并行的插件管理器**：
  - **DSH 兼容插件管理**（`/api/dsh-market`、`/api/dsh-host/*`，页面「DSH 插件管理」）：上游 = DSH 官方插件市场，只放行模型接入类（`dsh-connect-*`、category∈{model,connector} 等）。
  - **自研插件管理**（`/api/inhouse-market`、`/api/inhouse-plugins/*`，页面「自研插件管理」）：上游 = 本仓库 `plugins/` 目录（`plugins/<id>/plugin.json`，每个插件独立版本号/开发线）；支持扫描/安装/启停/更新/卸载。见 [docs/PLUGIN_DEV.md](docs/PLUGIN_DEV.md)。
- **Wiki**：`wiki_pages.visibility` ∈ `public` / `admin` / `superadmin`，越级 403。
- **监控**：`GET /api/monitor/summary`（在线用户、在途并发、24h/累计请求、qps、tokens/s、按用户/模型/供应商分布）。

## 认证与网关

- 管理面：`POST /api/login` → JWT（`Authorization: Bearer`）+ HttpOnly 刷新 Cookie `ct_refresh`（`auth_sessions`）。
- 网关：虚拟 Key `cp_...`（`Authorization: Bearer` 或 `x-api-key`，只存 SHA-256）；无效返回 401 `invalid_api_key`。
- 网关错误码：`402 insufficient_credits`、`403 user_suspended` / `model_forbidden_for_user` / `provider_forbidden_for_user`、`404 model_not_found`、`503 model_unavailable` / `upstream_not_configured`。

## CLI（替代旧 .sh 脚本）

```text
credit-atlas install | start | stop | status | doctor
credit-atlas update | upgrade | gen-manifest | guard
credit-atlas migrate [--from-mysql]
credit-atlas dsh-host list | install <pkg> [--spec ...] | remove <pkg>
```

## 文档

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)：架构（Node 单栈、SQLite、用户体系、封堵、倍率、网关、DSH 运行时、两套插件管理器）
- [docs/API.md](docs/API.md)：HTTP API（含模型管理、对外模型、插件管理）
- [docs/PLUGIN_DEV.md](docs/PLUGIN_DEV.md)：自研插件开发与发布文档（目录规范、说明书要求、当前插件清单）
- [docs/UPDATE.md](docs/UPDATE.md)：安装、更新与 **Docker 一键部署**
- [docs/OPERATIONS.md](docs/OPERATIONS.md)：运维与排障
- [docs/TESTING.md](docs/TESTING.md)：测试
- [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md)：0.3.0 验收对照与已知未完成
- [AGENTS.md](AGENTS.md)：项目规约（含自研插件开发发布规约）

## 版本

- `VERSION` = `0.3.0`；发布版本号只在此文件。
- 数据库：`data/atlas.sqlite`；备份直接复制该文件（WAL 下建议先 `PRAGMA wal_checkpoint`）。
- **旧 0.2.x 的 Python 后端、MySQL 依赖、MCP（`ak_` 管理 Key）与旧前端已于 0.3.0 移除**；旧站未重建功能（账号池 CRUD/轮换/签到等）不在 0.3.0。

## 部署与更新（0.4.1 起：不可变 Release）
- 发布：`bash scripts/release.sh X.Y.Z`（校验 CHANGELOG/VERSION → build+guard → 推 main/release → 打 tag `vX.Y.Z`）；GitHub Actions 产出不可变 Release：`credit-atlas-X.Y.Z-code.tar.gz`、`SHA256SUMS`、`release.json`，附 Sigstore 构建来源证明。
- 部署机：`bash deploy.sh --update` 下载并校验 Release → 解压到 `deploys/<实例>/releases/<ver>-<sha12>/`（只读）→ 用运行时镜像 `credit-atlas-runtime:<runtimeKey>` 启动，代码只读挂载、数据在 `deploys/<实例>/data/` → 健康门禁（容器 healthy + `/health` 的 version/commit 匹配）→ 失败自动回滚。
- 其他：`--check-update`、`--rollback`、`--update --to vX.Y.Z`、`--rebuild-runtime`、`--status`、`--backup`、`--restore`。详见 `docs/UPDATE.md`。
