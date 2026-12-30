# 部署

## 前提

- 已安装 Docker Engine 与 `docker compose` 插件。
- 准备一个可写的数据目录与 `DATA_DIR`（容器内 `/app/data`），运行数据与凭据都存放在这里。

## 一键部署

```bash
git clone https://github.com/yfireabyss/credit-atlas.git
cd credit-atlas
./scripts/install.sh
```

`install.sh` 会：

1. 校验源码指纹（`deploy/manifest.json`）；
2. 若缺少 `.env`，生成随机 `ADMIN_PASS`、`JWT_SECRET`、MySQL 密码；
3. 创建 `data/` 目录；
4. `docker compose up -d --build`；
5. 轮询 `/health`，确认版本号与 `VERSION` 一致。

重复执行是安全的：已有 `.env` 与 `data/` 不会被覆盖。

## 配置（`.env`）

| 变量 | 说明 | 默认 |
|---|---|---|
| `ADMIN_USER` / `ADMIN_PASS` | 控制台管理员账号 | `admin` / 安装脚本随机生成 |
| `JWT_SECRET` | 登录令牌签名密钥 | 安装脚本随机生成 |
| `MYSQL_DATABASE` / `MYSQL_USER` / `MYSQL_PASSWORD` / `MYSQL_ROOT_PASSWORD` | MySQL 连接与初始化 | 安装脚本随机生成密码 |
| `PUBLIC_BASE_URL` | 对外服务地址（回调与展示用） | `http://localhost:3100` |
| `MCP_BIND_ADDR` / `MCP_PORT` | 后端监听地址与端口 | `127.0.0.1` / `3100` |
| `FRONTEND_BIND_ADDR` / `FRONTEND_PORT` | 前端监听地址与端口 | `127.0.0.1` / `18080` |
| `MYSQL_DATA_DIR` | MySQL 数据卷在宿主的路径 | `./mysql-data` |
| `UPDATE_REPO` | 更新检测的发布仓库（`owner/name`） | `yfireabyss/credit-atlas` |
| `UPDATE_GITHUB_TOKEN` | 可选只读令牌，用于提高 GitHub API 速率额度 | 空 |
| `AUDIO_QUEUE_URL` 等 | 可选的 TTS/ASR 上游队列 | 空（音频接口返回 503） |

完整的可选变量与说明见 [docs/UPDATE.md](docs/UPDATE.md) 与 [docs/OPERATIONS.md](docs/OPERATIONS.md)。

## 访问

- 控制台：`http://<你的地址>:18080`
- 后端 API：`http://<你的地址>:3100`
- 健康检查：`GET /health`，返回 `ok`、`version`、`manifestFiles` 等。

默认只监听 `127.0.0.1`。需要从其他主机访问时，在 `.env` 设置 `MCP_BIND_ADDR=0.0.0.0` 与 `FRONTEND_BIND_ADDR=0.0.0.0`，并自行配置 TLS 与访问控制（见 [SECURITY.md](SECURITY.md)）。

## 凭据导入

平台账号凭据可通过控制台「账号管理 → 添加账号」导入，或把凭据文件放入 `DATA_DIR/credentials/` 后在控制台续期。凭据目录不进入版本库。

## 更新

```bash
./scripts/update.sh --check          # 检查是否有新版本
./scripts/update.sh                  # 更新到最新 Release（校验 + 自动回滚）
./scripts/update.sh --version 0.2.2  # 更新到指定版本
```

详见 [docs/UPDATE.md](docs/UPDATE.md)。更新只替换源码与镜像，不会触碰 `data/`、凭据、`.env` 与 MySQL 数据卷。
