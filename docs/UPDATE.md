# 安装与更新（0.3.0 CLI 命令化）

不再使用 `.sh` 脚本；全部改由 `credit-atlas` 命令提供（bin 指向 `dist/cli.js`）。

```bash
npm install && npm run build        # 可选：npm i @deepseek-ai/dsh 启用内嵌 DSH 运行时
node dist/cli.js install            # 建目录 + 初始化 SQLite + 种子管理员 + 内置 Wiki
node dist/cli.js start --port 3100 --host 0.0.0.0
node dist/cli.js stop | status | doctor | guard
node dist/cli.js gen-manifest
node dist/cli.js migrate --from-mysql    # MySQL→SQLite（需 mysql2）
node dist/cli.js dsh-host {list,install <pkg>,remove <pkg>}
```

- 数据目录 `DATA_DIR`（默认 `/app/data` 或本机按需指定），数据库 `atlas.sqlite`。
- 备份：`cp data/atlas.sqlite`（WAL 模式建议先 `PRAGMA wal_checkpoint` 或停服后复制）。
- 版本号 `VERSION`（0.3.0）；开发版标识 `0.3.0.<提交码>`。
- **自研插件更新**：把插件源码更新到仓库 `plugins/<插件id>/`（含 `plugin.json`、源码、`README.md` 说明书）→ 部署端在「自研插件管理」页点更新（`POST /api/inhouse-plugins/update`）。每个插件独立版本线，见 `docs/PLUGIN_DEV.md`。
- **DSH 兼容插件更新**：在「DSH 插件管理」页从 DSH 官方插件市场安装/卸载（`/api/dsh-host/*`）。
- 发布：打 `vX.Y.Z` tag 触发 `.github/workflows/release.yml`（校验 VERSION 一致、构建、guard、npm pack、创建 GitHub Release）。

## Docker 一键部署（推荐）

```bash
cp .env.example .env      # 改 ADMIN_PASS / JWT_SECRET
bash deploy.sh             # 构建镜像 + 启动（--rebuild 强制重建 / --stop 停止 / --logs 看日志）
curl -s http://127.0.0.1:3100/health
```

- **运行代码全部固化在镜像里**：镜像内含 `dist/`（编译产物）、`frontend/`、`wiki/`、`plugins/`、`docs/`，
  以及内嵌 DSH 运行时依赖 `@deepseek-ai/dsh`（可选 peer 依赖已随镜像装好，开箱即用）。
- **国内源固化进镜像**（`Dockerfile` ARG，可覆盖）：
  - `NPM_REGISTRY=https://registry.npmmirror.com`（npm 淘宝源）
  - `GITHUB_MIRROR=https://gh-proxy.com/https://github.com/`（git `insteadOf` 改写 GitHub 地址；直连仍可用）
  - `DSH_VERSION=0.3.0-rc.3`
- 容器只监听 **3100** 一个端口；数据持久化在宿主 `./data`（容器内 `/app/data`：SQLite、platform.json、DSH home、凭据）。
- `.env` 不入库；`.dockerignore` 排除 `node_modules/dist/data/.git` 等，构建上下文最小化。
