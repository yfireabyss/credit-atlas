# 运维手册

## 进程与端口

- 服务进程：`python -m uvicorn app.main:app --host 0.0.0.0 --port 3100`（容器内由 `backend_py/Dockerfile` 启动，镜像 `credit-pool-service-mcp:2.0-py`）。
- 默认端口：`3100`（环境变量 `PORT`）。
- 健康检查：`GET /health` 返回 `{ok:true, lastPoll, errors, platform}`；Dockerfile 内置 `HEALTHCHECK` 每 30 秒访问一次。
- 生产 Compose 只绑定 `192.168.188.11:3100` 与 `192.168.1.5:3100`，不监听 `0.0.0.0`。

## 目录与数据

| 路径（容器内） | 宿主路径 | 内容 |
|---|---|---|
| `/app/data` | `~/credit-mcp/data/` | `usage.sqlite`、`platform.json`、`platform.sqlite`、`secret.key`、`users.json`、`apikeys.json`、`audit.log`、`sessions.json`、`efficiency.json`、`tokens/`、`session-map.json` |
| `/app/data/credentials` | `./data/credentials` | Trae 池 `.trae-auth.cn.json`、WorkBuddy vault `workbuddy-vault/cn/*.json`（必须以目录方式挂载） |

数据库表：`usage`（逐次消耗）、`balances`（每轮余额快照）、`expire_lots`（到期明细）、`granted_lots`（发放明细）、`poll_log`（轮询历史）、`requests`（网关请求，`platform.sqlite`）。

## 定时任务

| 任务 | 默认 | 说明 |
|---|---|---|
| 积分采集 | 每 10 分钟（`POLL_MS=600000`），启动后延迟约 3 秒首轮 | 采集 WorkBuddy/Trae 用量、余额、到期、发放 |
| 自动签到 | 默认开启（`checkinEnabled=true`），启动后 3 秒补签一次，其后按 `checkinIntervalMs`（1 小时）检查 | 每个账号按北京时间每天成功签一次；当天已 claimed/already 跳过，失败账号按 `checkinIntervalMs` 重试；可在「账号管理 → 自动管理」关闭 |
| 自动续期 | 默认开启（`refreshEnabled=true`），按 `refreshIntervalMs`（1 小时）检查；**核心按总有效期 >12h→到期前 12h、≤12h→到期前 1h 裁定**，窗口外绝不刷；`settings.refreshAheadMs=43200000` | 单次轮换 token 由核心串行锁与插件白名单保证不撞车；可在「账号管理 → 自动管理」关闭 |
| 实时费率刷新 | 每 6 小时（`rateRefreshIntervalMs=21600000`），启动后延迟 5 秒 | 从 WorkBuddy/Trae 目录拉取 `creditMultiplier` |
| 看板自动刷新 | 旧看板页面每小时 | 前端行为，非服务端任务 |

## 常用操作

```bash
cd ~/credit-mcp
docker compose ps
docker compose logs -f --tail=200
docker compose restart
docker compose up -d --build
curl -s http://192.168.188.11:3100/health
```

- 立即采集：控制台「用量分析」或「系统设置」的「立即采集」，或 `POST /api/poll/now`（写权限）。
- 立即刷新费率：`POST /api/platform/rates/refresh`。
- 查看轮询错误：`GET /api/poll/history`、`/health` 的 `errors` 字段与容器日志中的 `[poll error]`。

## 账号与凭据维护

- 添加账号：控制台「账号管理 → 添加账号」手动填写 accessToken（可选 refreshToken）。
- 续期：核心裁定到期并调用插件 `refresh` 钩子；手动立即续期 `POST /api/platform/accounts/{id}/refresh`（无 refreshToken 返回 409），全量 `POST /api/platform/accounts/refresh`。
- 删除：账号行内「删除」或 `DELETE /api/platform/accounts/:id`。
- 本服务**不提供外部凭据同步**，所有账号变更都在控制台或接口完成。
- 凭据文件权限为 `0600`；容器以宿主 uid（`PUID/PGID`）运行，写入后属主保持不变。

## 备份与恢复

- 备份 `~/credit-mcp/data/` 整目录（重点是 `usage.sqlite`、`platform.json`、`secret.key`）与凭据目录 `./data/credentials`。
- `secret.key` 丢失会导致已加密的上游 API Key 无法解密，需重新填写上游 Key。
- 恢复时保持目录属主为运行用户的 uid，再 `docker compose restart`。

## 排障

| 现象 | 排查 |
|---|---|
| 容器 unhealthy | 看 `docker compose logs`，确认 3100 端口被允许、`/health` 可访问 |
| 轮询停止 | 检查日志中 `[poll]` 与 `[poll error]`，确认上游可达；看 `/health` 的 `lastPoll` 与 `errors` |
| 模型请求 503 | 检查「模型与路由」：目录模型是否已暴露、平台绑定是否启用、上游是否健康；查看 `details.attempts` |
| 账号续期 409/400 | 该账号凭据无 `refreshToken` 或不支持续期，需重新导入带 refreshToken 的凭据或重新授权 |
| 容器无法写凭据 | 确认 `/app/data/credentials` 以目录方式挂载（不能单文件 bind mount，`rename` 会报 EBUSY） |
| 登录失败 | 核对 `.env` 的 `ADMIN_USER` / `ADMIN_PASS`；首次启动会据此写入 `users.json` |

## 升级

1. 备份数据目录与凭据目录；
2. 拉取代码后运行 `bash scripts/guard.sh`（Python 全栈守卫）；
3. 构建并启动容器：`docker compose up -d --build`；
4. 访问 `/health` 与页面确认正常；确认无异常后再清理旧备份。


## 部署注意事项（scp 与镜像构建）

- 用 `scp` 把源码传到 t430 时，文件属主变成 `root` 且权限是 `600`；容器镜像构建读不到 `600` 的 root 文件，镜像里会出现**0 字节**文件，容器启动时报 `ImportError/AttributeError`（例如 `module app.accounts has no attribute ...`）。
- 因此 `scp` 之后必须 `chmod 644` 所有新/改的 `backend_py/app/*.py`、`plugins/py/**/*.py`；构建前可 `find backend_py/app -name '*.py' -size 0` 自查，必要时 `docker compose build --no-cache credit-pool-service-mcp`。
