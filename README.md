# Credit Atlas — 统一账号、积分与模型网关

Debian 容器化服务：账号级并发采集三平台（WorkBuddy / Trae / MiniMax）积分消耗，
SQLite WAL 存储，提供 REST API、MCP 协议与带鉴权的移动端自适应 Web 管理界面。

在原有积分看板之上，新增 **Credit Atlas 控制台**：

- 账号池：三平台账号启停、优先级、权重、签到与凭据状态；
- 签到中心：WorkBuddy / Trae / MiniMax 手动签到与到账核验，自动签到默认关闭；
- 凭据与设备：稳定派生的每账号设备身份、自定义硬件码、会话轮换、单写入者保护；
- 模型与路由：OpenAI 兼容上游、OFM / OmniRoute 适配、连通性测试与故障切换；
- 访问密钥：独立 `cp_...` 虚拟 Key，支持速率限制、token 预算、吊销；
- OpenAI 网关：`/v1/models`、`/v1/chat/completions`、`/v1/responses`，支持流式转发；
- 用量审计：请求时延、状态与 token 统计，**不保存 prompt 正文**；
- 原看板：控制台左下角或 `http://192.168.188.11:3100/?legacy=1`。

管理与转发使用两套凭据：控制台使用账号密码登录；模型网关使用独立虚拟 Key。
当前仅监听内网与虚拟局域网，**未部署公网访问**。架构与单写入者约束见
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 开发验证

```bash
npm test
npm run check
docker build -t credit-atlas:test .
```

> **统计口径**：token plan 订阅账号不统计（订阅流量 5 小时轮询，统计 token 意义不大）。
> 采集器自动读 `has_token_plan` / `subscription_type`，订阅账号跳过。

## 部署位置

| 项 | 值 |
|---|---|
| 主机 | `server-T430` = 192.168.188.11（Ubuntu 24.04，容器镜像为 Debian bookworm） |
| 访问地址 | http://192.168.188.11:3100/ （**仅 192.168 内网**，Tailscale/外网不可达） |
| 登录 | 用户名密码 `fireabyss` / 见 `.env` 的 `ADMIN_PASS` |
| 凭据目录 | `~/.dsh/credentials/`（容器内 `/app/credentials`，可写） |
| 数据目录 | `~/credit-mcp/data/`（SQLite + users.json + apikeys.json + audit.log） |

### OpenAI 兼容调用

在控制台「访问密钥」创建转发 Key，再在「模型与路由」添加并测试上游：

```bash
curl http://192.168.188.11:3100/v1/models \
  -H 'Authorization: Bearer cp_你的虚拟Key'

curl http://192.168.188.11:3100/v1/chat/completions \
  -H 'Authorization: Bearer cp_你的虚拟Key' \
  -H 'Content-Type: application/json' \
  -d '{"model":"上游模型ID","messages":[{"role":"user","content":"你好"}],"stream":true}'
```

未配置健康上游时返回 `503`；未带 Key 或 Key 已吊销时返回 `401`。

### 启用自动签到 / 自刷新

先停止 DSH 插件、定时脚本对同账号的相同写入操作，避免重复签到或 refresh token
相互轮换。自动签到在控制台中开启即表示确认本服务为唯一签到写入者；自动刷新还需：

```dotenv
ALLOW_SELF_REFRESH=1
CRED_SYNC_URL=
```

然后在控制台明确开启。当前生产部署维持只读同步，不自动刷新。

端口绑定只监听 `192.168.1.5:3100` 与 `192.168.188.11:3100`，不监听 `0.0.0.0`，
因此 `127.0.0.1:3100`、Tailscale `100.91.x:3100` 均拒绝连接。

## 实测性能

账号级并发（每平台每账号一个任务，受全局并发上限 6 约束）+ 批量事务写：

| 项 | 串行版 | 并发版 |
|---|---:|---:|
| 全量采集一轮 | ~82 秒 | **15–19 秒** |
| SQLite 写入 | — | ~90 ms |
| 数据量 | — | ~14300 行 / 21–24 账号余额 |

→ 轮询间隔 **10 分钟**（`POLL_MS=600000`），余量充足。

关键优化：
- WorkBuddy `pageSize=500`（上游支持），每账号 40+ 页 → 3–6 页；
- Trae `page_size=50`（上限，100 返回 `code 9004`）；
- 全局并发闸 `MAX_CONCURRENCY=6`，避免打爆上游；
- 失败重试（指数退避 3 次），且**错误记录到 `poll_log` / `/health`，不再静默丢弃**。

## 准确度

与平台官方接口逐条对账（`audit_accuracy.py` / `audit_trae.py`）：

| 平台 | 服务库 | 官方直读 | 差异 |
|---|---:|---:|---:|
| WorkBuddy | 5555 行 / 426.83 | 426.83 | **0** |
| Trae | 175 行 / 57.8436 | 57.8436 | **0** |
| MiniMax | 账本逐笔 | 账本逐笔 | 一致 |

### 关键修复记录（数据曾偏小 ~50%）
1. **时区口径**：所有日期一律按 **CST(UTC+8)**。早期用 `toISOString()` 得到 UTC 日期，
   且 WorkBuddy 接口的 `startTime`/`endTime` 参数被误填成 UTC 字符串，
   导致查询窗口整体前移 8 小时，**每天下午的用量被整段漏掉**。
2. **凭据去重**：Trae 凭据池同一账号可能有多条历史 token，采集时必须按账号去重，
   否则重复计数（实测 11 条 → 8 个真实账号）。
3. **失败不静默**：任一页失败即 `break` 会导致数据缺失；现在重试后仍失败才停止，并记入错误列表。

## 功能

### Web 界面（用户名密码登录，移动端自适应）
- 概览：今日/昨日消耗、今日调用数、轮询间隔
- 按 **天 / 小时 / 周 / 月 / 会话 / 模型 / 账号** 查询，可按平台与日期范围过滤
- 各账号余额、30 天内到期、轮询历史、账号与凭据（脱敏）
- API Key 管理（创建/吊销）、调用审计（最近 50 条）
- 移动端：viewport 适配、safe-area、响应式栅格、44px 触控目标、表格横向滚动

### REST API
```bash
TOKEN=$(curl -s -X POST http://192.168.188.11:3100/api/login \
  -H 'Content-Type: application/json' \
  -d '{"user":"fireabyss","pass":"..."}' | jq -r .token)

curl -H "Authorization: Bearer $TOKEN" 'http://192.168.188.11:3100/api/query?group=day'
curl -H "Authorization: Bearer $TOKEN" http://192.168.188.11:3100/api/balances
curl -H "Authorization: Bearer $TOKEN" 'http://192.168.188.11:3100/api/expiring?days=30'
curl -H "Authorization: Bearer $TOKEN" http://192.168.188.11:3100/api/credentials
curl -H "Authorization: Bearer $TOKEN" http://192.168.188.11:3100/api/audit
curl -X POST -H "Authorization: Bearer $TOKEN" http://192.168.188.11:3100/api/poll/now
```

`group` 取值：`day` / `hour` / `week` / `month` / `session` / `model` / `account`。

### 鉴权模型

| 方式 | 说明 |
|---|---|
| 用户名密码 | PBKDF2(120k) 存储于 `data/users.json`；登录返回会话 token（7 天） |
| API Key | `POST /api/keys` 创建，**明文只显示一次**，服务端只存哈希；可设 `read` / `read,write` 作用域；`DELETE /api/keys/:id` 吊销 |
| 限流 | 按身份 300 次/分钟 |
| 审计 | `data/audit.log` 记录每次调用的 actor / 动作 / 结果 / IP |

MCP 端点**必须**鉴权（`Authorization: Bearer <API Key>`，SSE 也支持 `?key=` 参数）。

### MCP 工具
- `query_credits` — 按维度查询积分消耗
- `get_balances` — 各账号当前余额
- `get_expiring` — 即将到期的积分
- `get_poll_status` — 轮询状态
- `list_credentials` — 凭据状态（脱敏 + 过期时间）
- `update_credential` — **更新凭据**（签到方式变更 / token 刷新后写回），需 `write` 作用域

### 凭据更新（签到方式变更）
签到方式或 token 刷新后，通过 API/MCP 写回，**无需重启容器**：

```bash
# 先校验新 token 是否可用
curl -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  http://192.168.188.11:3100/api/credentials/verify \
  -d '{"platform":"MiniMax","accessToken":"<新 token>"}'

# 确认可用后写回
curl -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  http://192.168.188.11:3100/api/credentials/update \
  -d '{"platform":"MiniMax","label":"15263730795","accessToken":"<新 token>","refreshToken":"<新 refresh>","expiresAtMs":1796860801818}'
```

平台支持：`MiniMax`（按 label/accountId）、`WorkBuddy`（按 account/accountId）、`Trae`（按 account/accountId，会同步同账号的旧条目）。

> 实现注意：凭据必须以**目录**方式挂载。单个文件 bind mount 不支持 `rename`，
> 原子写入会报 `EBUSY`。容器以宿主 uid 运行（`PUID/PGID`），保证写出的文件属主不变。

## 数据表

- `usage` — 逐次消耗（platform/account/ts/date/hour/credit/model/session/cache token…）
- `balances` — 每次轮询的账号余额快照
- `poll_log` — 轮询历史

## 运维

```bash
cd ~/credit-mcp
docker compose ps
docker compose logs -f
docker compose restart
PUID=$(id -u) PGID=$(id -g) docker compose up -d --force-recreate
```

## 验证脚本

- `verify_v2.py` — 功能/鉴权/权限/移动端/MCP/凭据/审计 全量回归
- `audit_accuracy.py` — 与 WorkBuddy、Trae 官方接口对账
- `audit_trae.py` — Trae 独立对账
- `diag_collect.js` — 逐账号分页完整性诊断
