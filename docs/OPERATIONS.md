# 运维（0.3.0）

- 端口：**只有 3100**（`PORT` 可改），单进程同时提供前端与 API。
- 数据：`DATA_DIR`（`platform.json`、`settings.json`、`users.json`、`auth-settings.json`、`atlas.sqlite`、`credentials/`、`dsh-host/`、`plugins/`）。
- 环境变量：`PORT`、`HOST`、`DATA_DIR`、`CRED_DIR`、`JWT_SECRET`、`ADMIN_USER`、`ADMIN_PASS`、`PUBLIC_BASE_URL`、`BRAND_NAME`、`BRAND_TAGLINE`、`DB_FILE`、`UPSTREAM_BASE_URL`；可选 `DSH_RUNTIME_HOME`（嵌入 DSH home，默认 `DATA_DIR/dsh-host`）、`INHOUSE_PLUGINS_DIR`（自研插件市场源目录，默认仓库 `plugins/`）。
- 健康检查：`GET /health`（返回 version/build/db/users/bootstrapDone）。
- 默认超级管理员：`admin` / `admin@123`（首次登录强制改密，改密后 `admin@123` 永久失效；引导完成前不能创建其他用户）。
- SQLite 13 张表：`users`、`auth_sessions`、`credits_detail`、`traffic_blocks`、`model_rates`、`wiki_pages`、`dsh_model_exposure`、`public_models`、`public_model_routes`、`inhouse_plugins`、`requests`、`state_entries`、`account_state`。
- 内嵌 DSH 运行时：需可选依赖 `@deepseek-ai/dsh`；未安装时 `/api/dsh-host/status` 返回 `unavailable`，主服务不受影响。模型插件凭据从 `CRED_DIR` 软链进嵌入 DSH home（`workbuddy-vault`、`.workbuddy*`/`.trae*`/`.minimax*`）。
- 旧 0.2.x 的 MySQL / Python / MCP / Ollama 相关依赖与代码已移除；旧 Python 版插件不再随仓库存放（见 `docs/PLUGIN_DEV.md`）。
