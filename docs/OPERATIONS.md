# 运维（0.3.0）

- 端口：**只有 3100**（`PORT` 可改），单进程同时提供前端与 API。
- 数据：`DATA_DIR`（`platform.json`、`settings.json`、`users.json`、`atlas.sqlite`、`credentials/`）。
- 环境变量：`PORT`、`HOST`、`DATA_DIR`、`CRED_DIR`、`JWT_SECRET`、`ADMIN_USER`、`ADMIN_PASS`、
  `PUBLIC_BASE_URL`、`BRAND_NAME`、`BRAND_TAGLINE`、`DB_FILE`、`UPSTREAM_BASE_URL`。
- 健康检查：`GET /health`（返回 version/build/db/users）。
- 旧 0.2.x 的 MySQL / Python / MCP / Ollama 相关依赖与代码已移除。
