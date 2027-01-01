# Credit Atlas 项目规约（0.3.0 Node 单栈）

## 技术栈

- 后端：**Node.js 24 + TypeScript + Fastify 5 + SQLite（node:sqlite，WAL）**，入口 `src/app.ts`，CLI `src/cli.ts`。
- 前端：`frontend/index.html` + `app.js` + `style.css`（原生 ES module，无构建），与 API 同源单端口 **3100**。
- **0.3.0 起无 Python、无 MySQL、无 MCP（`ak_` 管理 Key）、无 Ollama**；只有 `credit-atlas` 一个容器。
- 包名 `credit-atlas`，`bin: credit-atlas`，`engines.node >= 24`；`npm run build` 产物在 `dist/`（不入库）。
- 旧版 Python 目录（`backend_py/`、`scripts/`、`marketplace/` 等）已于 0.3.0 清理；`plugins/` 现在是**自研插件目录**（见下文「自研插件开发与发布规约」）。

## 数据

- 运行时数据位于 `DATA_DIR`（默认 `/app/data`）：`platform.json`、`settings.json`、`users.json`、`auth-settings.json`、`atlas.sqlite`、`credentials/`。
- `platform.json` 的 `models.entries` / `virtualKeys` / `accounts` 与 0.2.x 格式兼容；`models.entries[].exposed` 控制是否对外暴露。
- 凭据与 `.env` 不进版本库。

## 守卫与提交

- 提交前必须运行 `node dist/cli.js guard`（先 `npm run build`）：`tsc --noEmit`、被移除能力（mcp/ollama/ak_）扫描、`node --test dist/tests/*.test.js`。
- 测试：`npm run build && node --test dist/tests/*.test.js`。
- 有远程仓库时先 `git pull` 后提交；提交信息用**简体中文**。
- `.env`、`data/`、`mysql-data/`、`dist/`、`node_modules/` 不进版本库。
- **版本号只在发版时更新**：`VERSION` 是唯一发布版本号（当前 `0.3.0`）。

## 分支规约

- `main`（开发/集成）与 `release`（发行）两条长期分支；日常改动走 `main`，发版提交在 `release` 上做。
- 不得 force-push；tag 只能打在 `release` 分支的提交上。

## 部署与更新

- 单镜像：`Dockerfile`（`node:24-slim`）；`docker-compose.yml` 只有 `credit-atlas` 一个服务，端口 `3100`。
- **一键部署**：`bash deploy.sh`（`--name`/`--port`/`--rebuild`/`--update`/`--stop`/`--logs`/`--list`）；同一主机可部署多实例，各自独立端口/数据/目录。
- **固化目录**：每实例 `deploys/<实例名>/workspace/` 整体挂载到容器 `/workspace`（源码 + node_modules + dist + data 全在宿主），容器重建/换镜像都不丢；入口脚本 `docker-entrypoint.sh` 负责补依赖、补 DSH 运行时、按需重新编译。
- **国内源固化进镜像**（Dockerfile ARG）：npm 淘宝源 `NPM_REGISTRY`（默认 `https://registry.npmmirror.com`）、GitHub 加速 `GITHUB_MIRROR`（默认 `https://gh-proxy.com/https://github.com/`，git `insteadOf` 改写）。
- 命令化（替代旧 `.sh`）：
  - `node dist/cli.js install` 初始化（目录、SQLite、种子管理员、内置 Wiki）
  - `node dist/cli.js start [--port 3100] [--host ...]`
  - `node dist/cli.js stop | status | doctor | guard | gen-manifest`
  - `node dist/cli.js migrate --from-mysql`（MySQL `credit_mcp` → SQLite，幂等）
  - `node dist/cli.js dsh-host {list,install <pkg>,remove <pkg>}`
- 健康检查 `GET /health`；服务只监听一个端口（`PORT`，默认 3100）。
- 更新部署：重新构建 `npm run build` 或重建镜像；数据目录 `data/` 不受影响。

## 初始引导（强制）

- 全新部署默认超级管理员：`admin` / `admin@123`（README 必须写明；`.env` 可用 `ADMIN_USER`/`ADMIN_PASS` 覆盖初始值）。
- `admin` 首次登录强制改密；改密成功前：不能创建任何其他用户，`/api/*` 除登录/改密/引导状态外一律 `403 bootstrap_required`。
- 改密成功后 `admin@123` 立即且永久失效（哈希被替换，`password_version` 递增使旧 token 失效，`bootstrap_state.done=1`）；重启不得恢复默认口令。

## 0.3.0 功能约定

- 三级用户：`superadmin` / `admin` / `user`；`admin` 只能管理 `parent_admin === 自己` 的 `user`。
- 封堵：`traffic_blocks`（scope = `user` / `user_model` / `user_provider`；`until_ms=0` 永久，到期自动失效）。
- 积分：`credits_detail` 流水；网关按 `tokens × 倍率` 扣费；余额不足返回 `402 insufficient_credits`。
- 倍率：`model_rates`（`username=''` 全局，否则用户级）；`/v1/models` 返回 `credit_multiplier`。
- Wiki：`wiki_pages.visibility` ∈ `public` / `admin` / `superadmin`；越级 403。
- 网关 `/v1/*`：OpenAI Chat Completions（SSE）、Responses、Messages、Search、Models；**不含 Ollama / MCP**。

## 自研插件开发与发布规约（0.3.0）

- **两套插件管理器并行、互不影响**：
  - **DSH 兼容插件管理器**：上游 = DSH 官方插件市场（`/api/dsh-market`、`/api/dsh-host/*`，前端顶级栏目「DSH 插件管理」），只放行模型接入类插件。
  - **自研插件管理器**：上游 = **本仓库 `plugins/` 目录**（`/api/inhouse-market`、`/api/inhouse-plugins/*`，前端顶级栏目「自研插件管理」）。
- **自研插件目录布局**：每个插件单独一个目录 `plugins/<插件id>/`，目录内必须有 `plugin.json`（`{id,name,version,description,entry}`）与 `README.md` **插件说明书**（必须，内容要求见 `docs/PLUGIN_DEV.md` 第四节）。每个插件**独立版本号、独立开发线**，不再与核心同一条版本线。
- **开发文档**：自研插件开发规范与当前插件清单见 `docs/PLUGIN_DEV.md`；新增/修改自研插件时必须同步更新该插件的 `README.md`，使其与实际一致。
- **发布途径**：自研插件的发布 = 把插件源码更新到本仓库 `plugins/<插件id>/`（随核心仓库提交/推送）；部署端通过「自研插件管理」页或 API 安装/更新（安装副本落 `DATA_DIR/plugins/<插件id>/`，状态记 SQLite `inhouse_plugins`）。
- 更新只更新自研插件目录下的插件文件，核心代码的更新仍走核心发版流程；两者互不绑定。
