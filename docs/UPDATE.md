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
