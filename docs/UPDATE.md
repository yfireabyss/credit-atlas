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

### 固化目录（代码本体与运行数据都不丢）

- 每个实例一个**固化目录** `deploys/<实例名>/workspace/`，整体挂载进容器 `/workspace`：
  里面同时装着**源码、`node_modules`、`dist/` 编译产物、`data/` 运行数据**。
- 因此：容器重建、换镜像、升级 Node 版本、甚至误删容器，**代码本体与运行数据都还在**（数据在宿主目录）。
- 入口脚本 `docker-entrypoint.sh` 每次启动会：缺依赖就装（淘宝源）→ 缺 DSH 运行时就补装 → 源码比 `dist/` 新就重新 `tsc` 编译。

### 容器内直接更新（不用来回搬）

```bash
docker exec credit-atlas-main git -C /workspace pull            # 从 GitHub 更新源码（镜像内已配 GitHub 加速）
docker exec credit-atlas-main npm --prefix /workspace install <pkg>   # 更新依赖（镜像内已配 npm 淘宝源）
docker restart credit-atlas-main                                # 重启后入口脚本自动重编译
```

`bash deploy.sh --update` 是上面这套的封装（拉取 + 重启 + 自动编译）。

### 同一台主机多实例（如 main + test）

```bash
bash deploy.sh --name main --port 3100      # 默认实例
bash deploy.sh --name test --port 3200      # 另一个实例：独立端口、独立固化目录、独立数据
bash deploy.sh --list                       # 列出所有实例与状态
bash deploy.sh --name test --stop           # 停该实例（数据保留在 deploys/test/workspace/data）
```

实例之间：容器名 `credit-atlas-<实例名>`、compose 项目 `credit-atlas-<实例名>`、端口、固化目录、数据库全部隔离；
共用同一份镜像（`credit-atlas:0.3.0`），不会互相影响。

### 镜像提供的完整运行环境

- `node 24` + `npm` + `git` + `build-essential/python3/make/g++`（可现场编译原生模块）；
- **国内源固化进镜像**（`Dockerfile` ARG，可覆盖）：
  - `NPM_REGISTRY=https://registry.npmmirror.com`（npm 淘宝源）
  - `GITHUB_MIRROR=https://gh-proxy.com/https://github.com/`（git `insteadOf` 改写 GitHub 地址）
  - `DSH_VERSION=0.3.0-rc.3`（内嵌 DSH 运行时）
- 容器只监听 **3100** 一个端口；镜像内还自带一份 `/opt/credit-atlas` 副本，未挂载工作区时也能独立运行。
- `.env` 不入库；`.dockerignore` 排除 `node_modules/dist/data/deploys/.git` 等，构建上下文最小化。
