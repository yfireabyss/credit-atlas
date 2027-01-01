# Credit Atlas 项目规约（0.3.0 Node 单栈）

## 技术栈

- 后端：**Node.js 24 + TypeScript + Fastify 5 + SQLite（node:sqlite，WAL）**，入口 `src/app.ts`，CLI `src/cli.ts`。
- 前端：`frontend/index.html` + `app.js` + `style.css`（原生 ES module，无构建），与 API 同源单端口 **3100**。
- **0.3.0 起无 Python、无 MySQL、无 MCP（`ak_` 管理 Key）、无 Ollama**；只有 `credit-atlas` 一个容器。
- 包名 `credit-atlas`，`bin: credit-atlas`，`engines.node >= 24`；`npm run build` 产物在 `dist/`（不入库）。
- 现有旧目录（`backend_py/`、`plugins/`、`scripts/`、`marketplace/` 等）已于 0.3.0 清理；不要再引用。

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
- 命令化（替代旧 `.sh`）：
  - `node dist/cli.js install` 初始化（目录、SQLite、种子管理员、内置 Wiki）
  - `node dist/cli.js start [--port 3100] [--host ...]`
  - `node dist/cli.js stop | status | doctor | guard | gen-manifest`
  - `node dist/cli.js migrate --from-mysql`（MySQL `credit_mcp` → SQLite，幂等）
  - `node dist/cli.js dsh-host {list,install <pkg>,remove <pkg>}`
- 健康检查 `GET /health`；服务只监听一个端口（`PORT`，默认 3100）。
- 更新部署：重新构建 `npm run build` 或重建镜像；数据目录 `data/` 不受影响。

## 0.3.0 功能约定

- 三级用户：`superadmin` / `admin` / `user`；`admin` 只能管理 `parent_admin === 自己` 的 `user`。
- 封堵：`traffic_blocks`（scope = `user` / `user_model` / `user_provider`；`until_ms=0` 永久，到期自动失效）。
- 积分：`credits_detail` 流水；网关按 `tokens × 倍率` 扣费；余额不足返回 `402 insufficient_credits`。
- 倍率：`model_rates`（`username=''` 全局，否则用户级）；`/v1/models` 返回 `credit_multiplier`。
- Wiki：`wiki_pages.visibility` ∈ `public` / `admin` / `superadmin`；越级 403。
- 网关 `/v1/*`：OpenAI Chat Completions（SSE）、Responses、Messages、Search、Models；**不含 Ollama / MCP**。
