# 安装与更新（0.3.0 CLI 命令化）

不再使用 `.sh` 脚本；全部改由 `credit-atlas` 命令提供（bin 指向 `dist/cli.js`）。

```bash
npm install && npm run build
node dist/cli.js install      # 建目录 + 初始化 SQLite + 种子管理员 + 内置 Wiki
node dist/cli.js start --port 3100 --host 0.0.0.0
node dist/cli.js status
node dist/cli.js doctor
node dist/cli.js guard
```

- 数据目录 `DATA_DIR`（默认 `/app/data` 或本机按需指定），数据库 `data/atlas.sqlite`。
- 备份：`cp data/atlas.sqlite`（WAL 模式建议先 `PRAGMA wal_checkpoint` 或停服后复制）。
- 版本号 `VERSION`（0.3.0）；开发版标识 `0.3.0.<提交码>`。
