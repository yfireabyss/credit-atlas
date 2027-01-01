# 运维（0.3.0）

- 端口：**只有 3100**（`PORT` 可改），单进程同时提供前端与 API。
- 数据：`DATA_DIR`（`platform.json`、`settings.json`、`users.json`、`auth-settings.json`、`atlas.sqlite`、`credentials/`、`dsh-host/`、`plugins/`）。
- 环境变量：`PORT`、`HOST`、`DATA_DIR`、`CRED_DIR`、`JWT_SECRET`、`ADMIN_USER`、`ADMIN_PASS`、`PUBLIC_BASE_URL`、`BRAND_NAME`、`BRAND_TAGLINE`、`DB_FILE`、`UPSTREAM_BASE_URL`；可选 `DSH_RUNTIME_HOME`（嵌入 DSH home，默认 `DATA_DIR/dsh-host`）、`INHOUSE_PLUGINS_DIR`（自研插件市场源目录，默认仓库 `plugins/`）。
- 健康检查：`GET /health`（返回 version/build/db/users/bootstrapDone）。
- 默认超级管理员：`admin` / `admin@123`（首次登录强制改密，改密后 `admin@123` 永久失效；引导完成前不能创建其他用户）。
- SQLite 13 张表：`users`、`auth_sessions`、`credits_detail`、`traffic_blocks`、`model_rates`、`wiki_pages`、`dsh_model_exposure`、`public_models`、`public_model_routes`、`inhouse_plugins`、`requests`、`state_entries`、`account_state`。
- 内嵌 DSH 运行时：需可选依赖 `@deepseek-ai/dsh`；未安装时 `/api/dsh-host/status` 返回 `unavailable`，主服务不受影响。模型插件凭据从 `CRED_DIR` 软链进嵌入 DSH home（`workbuddy-vault`、`.workbuddy*`/`.trae*`/`.minimax*`）。
- 旧 0.2.x 的 MySQL / Python / MCP / Ollama 相关依赖与代码已移除；旧 Python 版插件不再随仓库存放（见 `docs/PLUGIN_DEV.md`）。

## 数据安全红线（更新 / 重装 / 重建绝不覆盖已有数据）

- **固化目录**：每实例 `deploys/<name>/workspace` 挂载到容器 `/workspace`；运行数据在 `deploys/<name>/workspace/data`（`atlas.sqlite`、`platform.json`、`credentials/`、`dsh-host/`、`plugins/`、`cache/`）。实例配置在 `deploys/<name>/.env` 与 `deploys/<name>/compose.yml`。
- **`deploy.sh` 重建策略**：若固化目录缺 `.git`，先 `git clone` 到临时目录并校验 `.git` 与 `package.json` 完整，再把旧目录的 `data/` 迁入新目录并原子替换；**克隆失败时旧目录与 data 原样不动**，绝不会出现「先删目录再克隆失败」的数据丢失。
- **备份与恢复**：
  - `bash deploy.sh --name main --backup`：把 `data/`、`.env` 与源码快照备份到 `deploys/main/backups/<时间戳>/`。
  - `bash deploy.sh --name main --restore <备份目录名>`：从备份恢复 `data/` 与 `.env`（会先停容器）。
  - `bash deploy.sh --name main --update`：拉取最新代码并重启；**更新前自动做 `*-preupdate` 快照**，不动 `data/`。
  - `bash deploy.sh --name main --fresh`：显式全新部署；**先自动备份旧数据到 `*-fresh`，再清空重建**。
- **容器非 root**：镜像 `USER node`（uid/gid 1000，与宿主 `fireabyss` 一致），compose 固定 `user: "1000:1000"`；容器写入不会产生 root 属主文件。
- **实测演练（2027-01-01）**：删除 `.git` 模拟固化目录丢失后执行 `bash deploy.sh --name main --port 3100`，新克隆成功并原子替换；`platform.json` md5、`users=1`、`public_models=7`、`model_availability=7`、`inhouse_plugins=4`、凭据文件（`.trae-auth.cn.json`、`.minimax-code-pool.json`）逐项一致，零数据丢失。

## 0.4.0 运维补充
- 备份：`POST /api/backup` 在 `DATA_DIR/backups/` 生成 sqlite 副本；`POST /api/backup/restore` 仅允许恢复该目录内副本。
- 系统任务：`POST /api/system-tasks/run` 执行 `sync_model_metadata` / `prune_affinity`。
- 上线红线：生效 compose 为 `deploys/main/compose.yml`；`docker inspect` 核验 `Timeout: 20s` 与 `DSH_MODEL_NO_AUTO_SETUP=1`；`docker top` 不得出现 `dsh-model/bin`；`users/public_models/requests/channels` 行数不减。
