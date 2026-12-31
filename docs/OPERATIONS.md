# 运维手册（最新架构）

> 边界与接口归属见 [`ARCHITECTURE.md`](ARCHITECTURE.md)、[`API_CONTRACT.md`](../API_CONTRACT.md)；部署细节见 [`UPDATE.md`](UPDATE.md)。

## 1. 进程与端口

- 后端：`python -m uvicorn app.main:app --host 0.0.0.0 --port 3100`（`backend_py/Dockerfile`，`python:3.12-slim`，`APP_VERSION` 来自 `VERSION=0.2.6`）。
- 前端：`frontend/server.py`（容器 8080 → 宿主 18080，反代 `/api`、`/v1`、`/mcp`、`/models`、`/chat/completions`、`/responses`）。
- 数据库：`mysql:8.4.4`（`credit-atlas-mysql`，内部 3306，`credit_mcp` 库）。
- 健康检查：`GET /health` 返回版本/提交/构建/插件摘要等；`Dockerfile` 内置 `HEALTHCHECK` 每 30 秒访问一次。
- `api._acquire_scheduler_lock()` 用 `DATA_DIR/.scheduler.lock`（`flock`）保证多 worker 下仅一个进程跑后台调度；**插件热加载循环每个 worker 都跑**，不受这把锁限制。

## 2. 目录与数据

| 路径（容器内） | 宿主路径 | 内容 |
|---|---|---|
| `/app/data` | `./data` | `platform.json`（账号池/模型目录/虚拟 Key/上游/签到历史/轮换状态/冻结/免费额度窗口）、`settings.json`、`users.json`、`apikeys.json`、`rbac.json`、`sessions.json`、`auth-settings.json`、`plugin-manager.json`、`plugin-configs.json`、`account-cooldown.json`、`logs/`、`cache/`、`archive/`、`.scheduler.lock` |
| `/app/data/credentials` | `./data/credentials` | WorkBuddy vault 与设备盐、Trae CLI 身份状态（`.trae-cli-identity.json`）、`.minimax-code-pool.json`、`deepseek-web.json`；由对应插件原子写回 |
| `/app/plugins/py` | `./plugins/py` | 内置 Python 插件（只读挂载，可热更） |
| `/app/data/plugins` | `./data/plugins` | 用户安装插件（可写） |
| `/app/release-src` | `./release-src` | 发布源码只读挂载，容器据此回报提交号 |

MySQL `credit_mcp` 表（源码实读）：`requests`、`credits_detail`、`balances`、`expire_lots`、`granted_lots`、`poll_log`。

**统一日志**：`DATA_DIR/logs/core/errors.log`、`DATA_DIR/logs/plugins/<id>/{errors,load-errors}.log`、`DATA_DIR/logs/service.log`；查询 `GET /api/logs/errors`。
**统一缓存**：`DATA_DIR/cache/core/`、`DATA_DIR/cache/plugins/<id>/`；查询/清理 `GET /api/cache/status`、`POST /api/cache/clear`。
**归档区**：`DATA_DIR/archive/` 由 `data_paths.resolve()` 统一读；`/api/data/archive/status`、`/api/data/archive/migrate`。

## 3. 后台调度（核心持有，插件不自起定时器）

| 任务 | 默认 | 说明 |
|---|---|---|
| 积分采集 | `POLL_MS=600000`（10 分钟） | `collectors._poll_interval_loop`；先写 `balances` 再调插件 `collect_usage` |
| 自动签到 | 默认开启，`checkinIntervalMs` 检查 | `checkins.checkin_scheduler_loop` 每日错峰，每账号每天成功一次；导入/授权成功后 `checkin_after_grant` |
| 自动续期 | 默认开启，`refreshIntervalMs`（默认 1 小时） | **核心按总有效期 >12h→到期前 12h、≤12h→到期前 1h 裁定**，白名单传插件 `refresh`；`_REFRESH_DUE_LOCK` 串行 |
| 实时费率刷新 | `rateRefreshIntervalMs`（默认 6 小时） | `rate_refresh` 调插件 `fetch_rates` 汇总写回 |
| 模型级探测 | `modelProbeIntervalMs` | `account_probe._model_probe_scheduler_loop` 到期清理与恢复 |
| 会话保活 | `keepaliveIntervalMs`（默认 6 小时） | `keepalive.keepalive_scheduler_loop` 空闲判定后调插件 `keepalive` |
| 插件 tick | 每 60 秒 | `provider_hub.tick_loop` 调插件 `tick`（WorkBuddy 免费窗口重激活） |
| 插件热加载 | 每 2～10 秒 | `api._hot_reload_loop` 每个 worker 独立检测插件目录指纹 |

开关在 `DATA_DIR/settings.json`（与运行态 `platform.json` 分离）。

## 4. 常用操作

```bash
cd <部署目录>
docker compose ps
docker compose logs -f --tail=200
curl -s http://localhost:3100/health | python3 -m json.tool
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:18080/
python3 scripts/gen_manifest.py --verify
```

- 立即采集：`POST /api/poll/now`（写权限）。
- 立即刷新费率：`POST /api/platform/rates/refresh`。
- 立即续期：`POST /api/platform/accounts/{id}/refresh`（无 refreshToken 返回 `409`）、`POST /api/platform/accounts/refresh`（`{"force":true}` 全量）。
- 立即保活：`POST /api/platform/accounts/keepalive/run`（`{"force":true}` 忽略空闲判定）。
- 立即热加载插件：`POST /api/hot-reload/apply`（`{"dryRun":true}` 预演）；也可直接改宿主 `plugins/<插件id>/backend/plugin.py`，2～10 秒内自动生效。
- 查看错误：`GET /api/logs/errors?scope=core|plugin&plugin_id=<id>&limit=100`、`GET /api/poll/history`、`/health` 的插件摘要与容器日志 `[poll error]`。

## 5. 账号与凭据维护

- 添加账号：控制台「账号管理 → 添加账号」授权链接或 `POST /api/platform/accounts/import`；成功后核心自动探测与签到一次。
- 续期：核心裁定窗口并调插件 `refresh`；一次性轮换 token（Trae）由插件内 `asyncio.Lock` 串行化，同一账号不要在别处同时刷新。
- 设备身份：`POST /api/platform/accounts/{id}/device`（`derived` 由插件 `device_identity` 派生 / `custom` 十六进制自定义）、`.../device-identity`（仅 WorkBuddy 官方客户端设备身份）、`.../device/rotate`。**身份派生与上游请求头装配全在插件内，核心只存取字段。**
- 删除：`DELETE /api/platform/accounts/{id}`。
- 本服务**不提供外部凭据同步**，所有账号变更在本控制台或接口完成；凭据文件权限 `0600`，`/app/data/credentials` 必须以目录方式挂载（不能单文件 bind mount，`rename` 会报 EBUSY）。

## 6. 可用性与轮换排障

| 现象 | 排查 |
|---|---|
| 免费模型报「额度已用尽」后整个账号消失 | 免费模型额度用尽只应写该账号该模型的记录。若账号整体消失，查 `platform.json` 的 `accountAvailability` 里是否有 `modelKey="*"` 且 `reason="balance"` 的记录（那是旧版本误写，需清理） |
| 明明有多个可用账号却报「无可轮换账号」 | 逐层复现：`gateway._account_dead` → `gateway._model_frozen` → `availability.blocked(data, acc, model_id, is_free)`；三者任一为真都会把账号剔除 |
| 某平台请求 401 / 风控踢号 | 先查该平台插件唯一身份服务是否被绕过；DeepSeek web 的 `x-device-id` 必须与登录浏览器 `deepseek-device-id:chat` 逐字一致，缺失时显式报错，不要伪造 UUID；WorkBuddy `code=11140` 是账号级受限，需重新授权 |
| 插件未加载 / 路由 404 | `GET /api/plugins` 的 `errors`/`errorDetails`/`quarantined`；看 `DATA_DIR/logs/plugins/<id>/load-errors.log`；修复文件后指纹变化会自动解除隔离并热加载 |
| 设备身份不对 | 查 `device_identity` 钩子实现（WorkBuddy `headers.device_identity_pair`、Trae `identity.device_identity_pair`）；核心无 `device.py`，不在核心改派生逻辑 |
| 账号续期 409/400 | 该账号凭据无 `refreshToken` 或不支持续期，需重新导入带 refreshToken 的凭据或重新授权 |
| 模型请求 503 | 检查「模型与路由」：模型是否暴露、平台绑定是否启用、账号健康度；对外错误只给 `model_unavailable`，内部明细在 `requests` 表与控制台审计 |
| 容器 unhealthy / 轮询停止 | `docker compose logs` 确认 3100 可达、`/health` 正常；看 `lastPoll` 与 `[poll error]` |
| 登录失败 | 核对 `.env` 的 `ADMIN_USER`/`ADMIN_PASS`；首次启动据此写入 `users.json` |

### 6.1 可用性数据速查

| 数据 | 位置 | 含义 |
|---|---|---|
| `platform.json` → `accountAvailability` | key = `platform:accountId:modelKey`（`*` = 账号级） | 不可用记录；`reason` ∈ `rate_limit`/`auth`/`balance`/`muted`/`transient`；`recoverAtMs=0` 表示不自动恢复 |
| `platform.json` → `accountModelFreeze` | key = `accountId\0modelId` | 账号+模型冻结看板；`frozenUntil` 到期自动放行 |
| `platform.json` → `freeQuotaWindows` | key = `accountId|modelId` | 免费模型 24 小时窗口；`nextAt` 到点由插件 `tick` 激活 |
| `DATA_DIR/account-cooldown.json` | key = `accountId` | 账号级冷却截止时间 |

## 7. 备份与恢复

- 备份 `./data/` 整目录（`platform.json`、`settings.json`、`users.json`、`secret.key`、凭据目录、日志）与 MySQL 数据卷。
- `secret.key` 丢失会导致已加密的上游 API Key 无法解密，需重新填写。
- 恢复时保持目录属主为运行用户 uid，再 `docker compose restart`。

## 8. 升级

1. 备份数据与凭据目录；
2. 拉取代码后 `python3 scripts/gen_manifest.py --verify` 与 `bash scripts/guard.sh`；
3. 仅用 `scripts/update.sh` 两条通道（`--version` 发布通道 / `--channel dev|release` 分支通道），禁止手工 scp 到部署目录；
4. 访问 `/health` 与前端确认版本、提交号与功能正常，再清理旧备份。

**注意**：`update.sh` 会自动判定是否需要重建容器——只有镜像内文件（`backend_py/app`、`Dockerfile`、`requirements.txt`、`VERSION`）变化才重建重启；只改插件/前端时走热加载，服务不中断。详见 [`UPDATE.md`](UPDATE.md)。

## 9. 部署注意事项（scp 与镜像构建）

用 `scp` 传源码到部署主机时属主会变成 `root` 且权限 `600`，镜像构建读不到会出现 0 字节文件并导致 `ImportError/AttributeError`。若确需传文件，之后必须 `chmod 644` 所有新/改的 `backend_py/app/*.py`、`plugins/<插件id>/backend/**/*.py`；构建前 `find backend_py/app -name '*.py' -size 0` 自查。正式部署统一走 `scripts/update.sh`。

**绝不能 `rm -rf` 部署目录下的 `plugins/` 或 `frontend/`**：这两个目录是容器的 bind mount 挂载点，删掉会让容器内的挂载变成已删除 inode，容器里目录瞬间为空、插件全部加载失败。`update.sh` 的 `replace_dir()` 已改为保留目录 inode、只替换内部内容。
