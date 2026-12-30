# Credit Atlas — 多平台 AI 账号池 · 积分采集 · OpenAI/Anthropic 兼容网关

> **架构说明（2.0-py 起）**：后端全栈已变更为 **Python 3.12 + FastAPI + PyMySQL**，不再使用 Node.js；
> 前端静态容器 `credit-pool-service-frontend`（18080）反代 `/api`、`/v1` 到后端容器 `credit-pool-service-mcp:3100`，MySQL 容器
> `credit-pool-service-mysql`（`credit_mcp` 库）只由后端访问。容器间按 Compose 服务名 DNS 寻址，不硬编码容器 IP。
> 既有 `/app/data/platform.json`、`users.json` 与 MySQL 表直接复用；接口路径不变，`/api` 与 `/v1` 双前缀兼容。
> 详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)、[docs/PLUGIN_SPEC.md](docs/PLUGIN_SPEC.md) 与 [DEPLOY.md](DEPLOY.md)。

Python 容器化服务：账号级并发采集各供应商平台（WorkBuddy / Trae / MiniMax / DeepSeek web 等，随已加载插件启用）积分消耗，
MySQL 持久化，提供 REST API、MCP 协议与带鉴权的移动端自适应 Web 管理界面。

在原有积分看板之上，新增 **Credit Atlas 控制台**：

- **运行总览**：账号健康度、运行链路、平台账号分布、最近网关请求；
- **用量分析**：今日平台构成、今日 vs 昨日、获取与消耗、区间趋势、时段分布、维度查询；
- **请求与审计**：网关请求记录、操作审计、轮询历史、凭据状态；
- **账号管理**：添加账号、续期、删除、启停、优先级/权重、「自动管理」（自动签到 / 自动续期开关与间隔）；
- **签到**：全部/单账号签到与签到记录；
- **自定义轮换策略**：「轮换策略」页可新增/编辑/删除自定义策略（名称 + 按序逐级比较条件），在全局策略下拉与方案弹窗中直接选用；启用后账号选号按该策略条件排序。
- **轮换策略**：账号轮换规则（策略、冷却、失败阈值、启用）、重置冷却与轮换运行态；
- **凭证与设备**：设备身份（派生/自定义）、Machine ID / Session ID、轮换设备、凭据到期；
- **余额与账本**：余额、官方等值、可交付 token、到期预警、账号余额明细；
- **模型与路由**：自动模式、WorkBuddy 直连、平台模型目录（插件 manifest 声明模型自动注册）、外部聚合网关（可选）、模型上游；
- **访问密钥**：虚拟 Key（`cp_...`）与 MCP API Key（`ak_...`）的创建、冻结、恢复、删除；
- **系统设置**：网关开关、直连范围、默认路由策略、服务地址、跨域来源；
- **使用手册**：控制台内 `#/help`，与 [docs/ADMIN.md](docs/ADMIN.md) 同步；
- **原看板**：`http://192.0.2.10:3100/?legacy=1`。

更多文档：[API 参考](docs/API.md) · [测试说明](docs/TESTING.md) · [运维手册](docs/OPERATIONS.md) · [参与贡献](CONTRIBUTING.md) · [安全策略](SECURITY.md)。

管理与转发使用两套凭据：控制台使用账号密码登录；模型网关使用独立虚拟 Key。
当前仅监听内网与虚拟局域网，**未部署公网访问**。架构与单写入者约束见
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。


## 开源来源与许可说明

本仓库是独立实现的 Python 版本（FastAPI + PyMySQL），**不是任何上游仓库的 fork**。设计阶段参考了以下开源项目的
公开思路与协议行为，未从 GPL/AGPL 项目复制代码：

| 项目 | 许可 | 参考内容 | 是否复制代码 |
|---|---|---|---|
| [QuantumNous/new-api](https://github.com/QuantumNous/new-api) | AGPL-3.0 | OpenAI 兼容接口规范、错误码约定 | 仅对照接口规范，**无代码引入** |
| [songquanpeng/one-api](https://github.com/songquanpeng/one-api) | MIT | 优先级分层 + 同层轮换思路 | 无代码引入 |
| [North-web-dev/poolctl](https://github.com/North-web-dev/poolctl) | MIT | 账号池轮换策略命名（lru / round_robin / random / weighted） | 无代码引入 |
| [tggo/cerber](https://github.com/tggo/cerber) | MIT | 轮换策略命名（round-robin / fill-first） | 无代码引入 |
| [BorisSun0424-boop/zaoba](https://github.com/BorisSun0424-boop/zaoba) | MIT | WorkBuddy / Trae 客户端接口行为参考 | Python 独立实现 |
| [88lin/workbuddy-auto-signin](https://github.com/88lin/workbuddy-auto-signin) | MIT | WorkBuddy 签到接口行为参考 | Python 独立实现 |
| [piyush-tyagi-13/llm-keypool](https://github.com/piyush-tyagi-13/llm-keypool) | MIT | 免费额度 key 池轮换 / 冷却思路 | 无代码引入 |
| [kmmuntasir/nano-llm-proxy](https://github.com/kmmuntasir/nano-llm-proxy) | GPL-3.0 | 上下文长度模型后缀思路 | 仅思路参考，**无代码引入** |

协议适配（WorkBuddy / Trae / MiniMax / DeepSeek web）是对各平台公开客户端接口的独立逆向与实现，不包含上述项目的源码。
如需进一步核实，`docs/open-source-pools.md` 保留了调研时的仓库元数据（星数、许可证、最近提交）。

## 文档导航

| 文档 | 内容 |
|---|---|
| [docs/ADMIN.md](docs/ADMIN.md) | 控制台各页面操作手册、接入方式与常见问题 |
| [docs/API.md](docs/API.md) | 管理 REST API、OpenAI/Anthropic 网关、MCP 与错误码 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 进程边界、单写入者、设备身份与网关设计 |
| [docs/TESTING.md](docs/TESTING.md) | 测试范围、约定与调试方式 |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | 端口、目录、定时任务、备份恢复与排障 |
| [DEPLOY.md](DEPLOY.md) | 部署到 T430 的步骤 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 开发与提交规范 |
| [SECURITY.md](SECURITY.md) | 凭据/密钥处理与部署安全边界 |
| [CHANGELOG.md](CHANGELOG.md) | 变更记录 |

## 开发验证

```bash
bash scripts/guard.sh
docker build -f backend_py/Dockerfile -t credit-pool-service-mcp:2.0-py .
```

> **统计口径**：token plan 订阅账号不统计（订阅流量 5 小时轮询，统计 token 意义不大）。
> 采集器自动读 `has_token_plan` / `subscription_type`，订阅账号跳过。

## 部署位置

| 项 | 值 |
|---|---|
| 主机 | `server-T430` = 192.0.2.10（Ubuntu 24.04，容器镜像为 Debian bookworm） |
| 访问地址 | http://192.0.2.10:3100/ （**仅 192.168 内网**，Tailscale/外网不可达） |
| 登录 | 用户名密码 `fireabyss` / 见 `.env` 的 `ADMIN_PASS` |
| 凭据目录 | `~/.dsh/credentials/`（容器内 `/app/credentials`，可写） |
| 数据目录 | `~/credit-mcp/data/`（platform.json / users.json / apikeys.json / plugin-manager.json 等运行时 JSON；用量与请求记录在 MySQL） |

### OpenAI 兼容调用

在控制台「访问密钥」创建转发 Key，再在「模型与路由」添加并测试上游：

```bash
curl http://192.0.2.10:3100/v1/models \
  -H 'Authorization: Bearer cp_你的虚拟Key'

curl http://192.0.2.10:3100/v1/chat/completions \
  -H 'Authorization: Bearer cp_你的虚拟Key' \
  -H 'Content-Type: application/json' \
  -d '{"model":"上游模型ID","messages":[{"role":"user","content":"你好"}],"stream":true}'
```

未配置健康上游时返回 `503`；未带 Key 或 Key 已冻结时返回 `401`。

### 自动化任务与续期

- **普通用户我的账户**：普通用户登录后进入「我的账户」页，可查看积分与用量、自建/冻结/恢复/删除自己的网关密钥（最多 10 把）、查看接入说明与最近请求；管理员创建密钥时可绑定所属用户。
- **多用户与积分分发**：支持 admin/user 多用户、自助注册开关、每用户独立积分余额（1 积分 = 1000 tokens）；虚拟密钥可绑定 owner，调用网关时检查积分并按 token 扣减（积分耗尽返回 402）；管理员在「用户管理」页创建用户、充值积分、角色与禁用管理；普通用户仅能访问 `/api/me`。
- **限流冻结看板**：`#/freezes` 页实时倒计时显示各账号-模型的限流/冻结剩余时间，支持「测试」实测是否恢复（成功自动解冻）与手动「解冻」。
- **全路由 token 统计**：所有经网关转发的请求都记录输入/输出 token（上游未回传 usage 时按请求体与输出文本长度估算兜底），并带账号/所属用户字段。
- **账号-模型级冻结与巡检**：网关按「账号-模型」粒度冻结不可用的模型（不是冻结整个账号）；同账号其它模型仍可用；积分耗尽的账号只冻结其非免费模型（免费模型保留，Trae 无免费模型全部冻结）；带恢复时间与指数退避（30 分钟起、24 小时封顶），到期复检可用后自动解冻；每 10 分钟无 token 消耗巡检一次（只读平台目录/配额接口），可在「模型与路由 → 账号-模型可用性」查看与手动触发。
- **签到区块**（账号管理页内）：「今日获取积分」卡片、自动签到总开关（默认开启，仅对已允许自动签到的账号执行，可关闭）、每账号独立自动签到开关、逐账号签到与签到记录。
- **Trae 账号显示手机号**：凭据缺少昵称时，页面用 `phone-map.json` 的账号 ID→手机号映射显示 Trae 手机号（账号管理、签到、凭证与设备、轮换运行态、签到历史一致）；未映射或其它平台保持原账号名。
- **账号可用性检测与重新授权**：「账号管理」页顶部「一键检测全部账号」对每个账号调用平台只读接口验证凭据（不消耗积分），行内「检测」可单测；「重新授权」可为指定账号重新发起平台授权登录覆盖原凭据；凭据是否可续期取决于是否带 `refreshToken`，当前存量凭据多数不带，页面会标注「不可自动刷新（无 refreshToken）」，重新授权后可获得可续期凭据。
- 自动签到与自动续期默认开启（`checkinEnabled=true` / `refreshEnabled=true`，唯一写入者默认确认），由本服务统一管理号池账号：自动签到按北京时间每日每账号签到一次（已成功当天不再重复请求；失败账号按 `checkinIntervalMs` 重试间隔，默认 1 小时）、启动后即补签一次；自动续期按 `refreshIntervalMs`（默认 5 分钟）刷新临近过期或可续期凭据。可在「账号管理 → 自动管理」调整或关闭。
- 账号轮换规则（策略 / 多级优先级 / 冷却 / 阈值 / 启用）在「轮换策略」页管理（`PATCH /api/platform/account-rotation`），与自动任务开关分开；同页还支持多策略方案管理（`/api/platform/rotation-profiles`，可保存多套规则并一键启用，按平台/用途生效），多级优先级支持「积分包最近到期时间」「剩余积分余额」等字段逐级排序。
- 凭据续期由本服务直接调用平台刷新接口并原子写回凭据目录，不依赖任何外部同步。
- 账号在「账号管理」页手动「添加账号」「续期」「删除」；凭据只在服务端保存，界面不回显明文。

端口绑定只监听 `192.0.2.11:3100` 与 `192.0.2.10:3100`，不监听 `0.0.0.0`，
因此 `127.0.0.1:3100`、Tailscale `100.91.x:3100` 均拒绝连接。

## 实测性能

账号级并发（每平台每账号一个任务，受全局并发上限 6 约束）+ 批量事务写：

| 项 | 串行版 | 并发版 |
|---|---:|---:|
| 全量采集一轮 | ~82 秒 | **15–19 秒** |
| MySQL 批量写入 | — | ~90 ms |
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
- 各账号余额、到期预警、轮询历史、凭据状态（脱敏）
- API Key 管理（创建/冻结）、调用审计（最近 50 条）
- 移动端：viewport 适配、safe-area、响应式栅格、44px 触控目标、表格横向滚动

### REST API
```bash
TOKEN=$(curl -s -X POST http://192.0.2.10:3100/api/login \
  -H 'Content-Type: application/json' \
  -d '{"user":"fireabyss","pass":"..."}' | jq -r .token)

curl -H "Authorization: Bearer $TOKEN" 'http://192.0.2.10:3100/api/query?group=day'
curl -H "Authorization: Bearer $TOKEN" http://192.0.2.10:3100/api/balances
curl -H "Authorization: Bearer $TOKEN" 'http://192.0.2.10:3100/api/expiring?days=30'
curl -H "Authorization: Bearer $TOKEN" http://192.0.2.10:3100/api/credentials
curl -H "Authorization: Bearer $TOKEN" http://192.0.2.10:3100/api/audit
curl -X POST -H "Authorization: Bearer $TOKEN" http://192.0.2.10:3100/api/poll/now
```

`group` 取值：`day` / `hour` / `week` / `month` / `session` / `model` / `account`。

### 鉴权模型

| 方式 | 说明 |
|---|---|
| 用户名密码 | PBKDF2(120k) 存储于 `data/users.json`；登录返回会话 token（7 天） |
| API Key | `POST /api/keys` 创建，**明文只显示一次**，服务端只存哈希；可设 `read` / `read,write` 作用域；`DELETE /api/keys/:id` 冻结（立即失效、保留记录），`DELETE /api/keys/:id/permanent` 删除（永久移除） |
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
  http://192.0.2.10:3100/api/credentials/verify \
  -d '{"platform":"Trae","accessToken":"<新 token>"}'

# 确认可用后写回
curl -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  http://192.0.2.10:3100/api/credentials/update \
  -d '{"platform":"WorkBuddy","account":"152****3762","accessToken":"<新 token>"}'
```

平台支持：`WorkBuddy`（按 account/accountId）、`Trae`（按 account/accountId，同账号旧条目一并更新）。

> 实现注意：凭据必须以**目录**方式挂载。单个文件 bind mount 不支持 `rename`，
> 原子写入会报 `EBUSY`。容器以宿主 uid 运行（`PUID/PGID`），保证写出的文件属主不变。

## 数据表

- `usage` — 逐次消耗（platform/account/ts/date/hour/credit/model/session/cache token…）
- `balances` — 每次轮询的账号余额快照
- `expire_lots` — 尚未到期的积分包明细（用于到期预警与即将到期）
- `granted_lots` — 额度发放明细
- `poll_log` — 轮询历史
- `requests`（MySQL）— 网关请求记录（模型、状态、时延、token，不保存 prompt）

## 运维

```bash
cd ~/credit-mcp
docker compose ps
docker compose logs -f
docker compose restart
PUID=$(id -u) PGID=$(id -g) docker compose up -d --force-recreate
```

## 测试与验证脚本

- `python3 -m pytest -q backend_py/tests` / `bash scripts/guard.sh` — 单元测试与部署守卫（见 [docs/TESTING.md](docs/TESTING.md)）
- `verify_v2.py` — 旧版看板功能/鉴权/权限/MCP/凭据/审计回归
- `audit_accuracy.py` — 与 WorkBuddy、Trae 官方接口对账
- `audit_trae.py` — Trae 独立对账
- `diag_collect.js` — 逐账号分页完整性诊断

## 使用手册（控制台内也有同名帮助页）

### 一、接入自己的使用端（OpenAI / Anthropic 双格式）

1. 浏览器打开 `http://192.0.2.10:3100/`，用管理员账号登录。
2. 「访问密钥」→「创建密钥」，得到只显示一次的 `cp_...` 虚拟 Key。
3. 客户端（DSH、ChatBox、Cherry Studio、任意 OpenAI SDK）填：

| 项 | 值 |
|---|---|
| 供应商名称 | **Credit Atlas**（固定，模型列表 owned_by 一致） |
| Base URL（OpenAI） | `http://192.0.2.10:3100/v1` |
| Base URL（Anthropic） | `http://192.0.2.10:3100`（接口 `/v1/messages`） |
| API Key | `cp_...` 虚拟 Key（OpenAI 用 `Authorization: Bearer`；Anthropic 可用 `x-api-key` 或 Bearer） |
| Model | 模型名，例如 `deepseek-v4.1-flash`，或自动模式 `auto-free` |

```bash
curl http://192.0.2.10:3100/v1/chat/completions \
  -H 'Authorization: Bearer cp_你的虚拟Key' \
  -H 'Content-Type: application/json' \
  -d '{"model":"上游模型ID","messages":[{"role":"user","content":"适合"}],"stream":true}'

# Anthropic 格式
curl http://192.0.2.10:3100/v1/messages \
  -H 'x-api-key: cp_你的虚拟Key' \
  -H 'anthropic-version: 2023-06-01' \
  -H 'Content-Type: application/json' \
  -d '{"model":"上游模型ID","max_tokens":256,"messages":[{"role":"user","content":"你好"}]}'
```

没有健康上游返回 `503`；Key 缺失或已冻结返回 `401`；模型目录用 `GET /v1/models`。

### 二、模型从哪里来：平台原生接入，不依赖外部网关

本服务是对外提供模型的中转平台：**使用端主动连本服务的 `/v1/*`**，本服务用账号池里的平台凭据直接向平台官方接口发起请求，并负责账号轮换。这里没有“本机”概念，也不需要把 DSH 部署进容器。

**A. 平台原生接入（默认路径）**

- **WorkBuddy / Trae 独立模型配置**：模型与路由页不再显示 WorkBuddy 账号列表（账号统一在「账号管理」管理）；每个模型按平台绑定（WorkBuddy / Trae）各自独立启用或停用，整条模型另有「已启用 / 未启用」对外启用按钮，手动可调；全部平台停用后该模型自动停止对外提供。直连模式开关仍在「系统设置 → 网关与路由」。
- **平台模型目录**：WorkBuddy 25 + Trae 38 条绑定，同名跨平台合并后共 50 条；逐条可配「平台独立启用（WorkBuddy / Trae 各自已启用或未启用）」「对外启用（已启用 / 未启用）」「自定义模型名称」与「轮换策略」，只有对外启用且至少有一个平台启用的模型才出现在 `GET /v1/models`；设置了自定义名称的模型以自定义名对外（列表、请求、响应一致），原 id 仍可兼容调用。
- **三档自动模式**：`auto-free`（免费优先）、`auto-speed`（速度优先）、`auto-performance`（性能优先），候选失败自动换下一个。
- 客户端把模型名写成合并后的名字（如 `glm-5.3`、`deepseek-v4.1-flash`、`hy4flash-free`）或自动模式名（`auto-*`），配合 `cp_...` 虚拟 Key 调本服务的 `/v1/chat/completions`。

**B. 外部聚合网关（可选上游，不是必需）**

如果本来就有外部 OpenAI 兼容网关（部署在别处，地址可达即可），可在容器环境配置 `DSH_MODEL_GATEWAY_URL` 与 `DSH_MODEL_GATEWAY_KEY`（或 `DSH_MODEL_GATEWAY_KEY_FILE`），然后在「模型与路由 → 外部聚合网关（可选）」点「拉取外部网关模型」，它会被登记为一个普通上游。也可以直接「新增上游」填任意 OpenAI 兼容地址与 Key。

**C. 新增任意上游**

「模型与路由 → 新增上游」支持 openai / anthropic / ofm / omniroute 等类型，填名称、Base URL、API Key、模型清单；创建后点「连通测试」确认健康并自动拉取模型。

### 三、账号轮换逻辑设置

「轮换策略」页的「轮换规则」可配置并保存：

| 设置 | 说明 |
|---|---|
| 轮换策略 | `priority` 按优先级（数值越小越优先）；`weighted` 按权重随机；`round-robin` 轮询；`least-recently-used` 最久未用优先 |
| 失败冷却时间 | 连续失败达到阈值后的冷却时长（分钟） |
| 连续失败阈值 | 达到该次数后进入冷却；成功后自动清零并解除冷却 |
| 启用账号轮换 | 关闭后不做健康过滤与冷却 |

轮换状态按账号记录成功/失败次数、最近使用时间与冷却截止时间，随 `data/platform.json` 持久化；页面提供「查看轮换状态」与「重置冷却」。账号级优先级与权重在「账号管理 → 编辑账号」设置。

### 四、账号管理（手动添加 / 续期 / 删除）

控制台栏目已按职责拆分，功能不重复：

- **账号管理**（`#/accounts`）：添加账号、续期、删除、启停、优先级/权重、搜索筛选，以及「自动管理」（自动签到 / 自动续期的开关与间隔）。
- **签到**（并入「账号管理」页签的签到区块）：全部账号签到、单账号签到、签到记录；旧 `#/tasks`、`#/checkins` 自动跳转到账号管理。
- **轮换策略**（`#/rotation`）：轮换规则（策略 / 冷却 / 失败阈值 / 启用）、重置冷却、轮换运行态。
- **凭证与设备**（`#/devices`）：设备身份（Machine ID / Session ID）、自定义设备与轮换设备、凭据到期状态。

账号不再依赖任何外部同步服务，直接在控制台管理：

- **添加账号（授权链接登录，推荐）**：「账号管理」→「添加账号」→ 选择平台 → 点「生成授权链接」→ 复制或打开链接在浏览器登录该平台账号并授权 → 回到弹窗点「我已完成授权」。
  - WorkBuddy：后台向 `https://www.codebuddy.cn/v2/plugin/auth/state` 申请 state 并生成登录授权链接；你在浏览器登录后，后台轮询 `auth/token` 自动换取 `accessToken` / `refreshToken` 并读取账号资料（uid、昵称）。
  - Trae：后台生成带 PKCE 的官方授权链接（`auth_type=code`）；你在浏览器登录后页面会显示 10 分钟有效的**授权码**，复制粘贴回弹窗，再点「我已完成授权」；后台用 `code_verifier` 向 `/cloudide/api/v3/trae/oauth/ExchangeToken` 换取令牌并读取账号资料（`PlatformCode=TRAE_CLI`）。
  - 备用方式：弹窗底部「手动填写 accessToken（备用）」仍可用于直接粘贴凭据。
- **续期**：账号行内点「续期」，服务端立即向平台刷新接口换取新凭据并原子写回；已启用自动续期时定时器也会在到期前自动续期。
- **删除账号**：账号行内点「删除」，凭据会从本服务凭据目录移除。
- **续期接口**：`POST /api/platform/accounts/:id/renew`（单个账号）；另有 `GET /api/platform/accounts` 重载账号列表。

### 五、MCP / API 接入

- 固定供应商名称：**Credit Atlas**；模型列表与网关文档统一使用该名称。
- Anthropic Messages 兼容：`POST /v1/messages`、`POST /v1/messages/count_tokens`；Base URL 填服务根地址，支持 `x-api-key: cp_...` 或 `Authorization: Bearer cp_...`，模型与自动模式复用同一套目录。

- MCP API Key 在「访问密钥 → MCP 客户端 API Key」创建（read / read,write），用于 `/mcp/*` 与 `/api/*`。
- MCP SSE：`GET http://192.0.2.10:3100/mcp/sse?key=你的API_KEY`，消息 `POST /mcp/message`。
- 网关虚拟 Key（`cp_...`）只用于 `/v1/*` 模型转发，二者互不通用。

### 六、常见问题

| 现象 | 原因 / 处理 |
|---|---|
| 「外部聚合网关（可选）」显示未启用 | 正常状态：该项只是可选上游，不配置不影响 WorkBuddy 直连与平台模型目录 |
| `/v1/models` 返回 503 没有健康上游 | 「模型与路由」里没有启用且健康的上游，先新增或点连通测试 |
| 账号池看不到新账号 | 在「账号管理」点「添加账号」手动导入 accessToken；已有账号可点「续期」 |
| 请求 401 | 虚拟 Key 不存在或已冻结；重新在「访问密钥」创建并复制完整 `cp_...` |

### 七、统一平台模型目录（WorkBuddy / Trae 全量）

「模型与路由 → 平台模型目录」收录两个平台的全部模型：WorkBuddy 25 条、Trae 38 条绑定，同 display name 的模型跨平台合并为一条（当前 50 条，其中 13 条合并模型同时绑定 WorkBuddy 与 Trae）。

- **后台配置暴露**：每条记录有「对外暴露」开关；只有已暴露的模型才出现在 `GET /v1/models` 并允许 `/v1/chat/completions`、`/v1/responses` 调用。页面顶部有「全部暴露」「全部收起」「重置运行态」。
- **合并模型调用**：客户端只写合并后的模型名（如 `glm-5.3`、`deepseek-v4.1-flash`），本服务按该模型的轮换策略（跟随全局 / 按平台顺序 / 按权重 / 轮询 / 最久未用）在平台绑定间调度。
- **账号轮换**：选定平台后按「轮换策略」挑选账号（优先级/权重/轮询/最久未用），遇到 429、超时、5xx、鉴权失败等账号级故障自动换下一个账号；失败达到阈值进入冷却；成功后清零并解除冷却。
- **配置类错误不误伤账号**：DSH 网关返回 404「no configured model」时不惩罚账号、不冷却，而是切换到另一个平台绑定；若所有绑定都未在 DSH 启用，返回 `409 model_not_enabled` 并提示到 DSH 模型设置启用 `enabledModelIds`。
- **全部失败只报模型不可用**：所有平台/账号都失败时对外统一返回 `503`（或 `429`）`error.code = model_unavailable` 与「模型当前暂不可用…」文案，**不暴露** attempts、账号、平台、冷却/轮换等内部信息（明细只在服务端日志与控制台审计中）；成功响应会剔除内部轮换提示行。
- **模型未找到**：请求未暴露或不存在的模型返回 `404 model_not_found`，附 `details.exposed` 当前暴露清单。

相关接口：

| 接口 | 说明 |
|---|---|
| `GET /api/platform/models` | 模型目录（含合并关系、暴露开关、轮换设置、运行态） |
| `PATCH /api/platform/models/:id` | 修改暴露（`exposed`）、轮换策略（`rotation.strategy/platformOrder/enabledPlatforms`）、平台绑定开关/优先级/权重 |
| `POST /api/platform/models/bulk` | 批量暴露/收起（`{exposed:true/false, ids?:[...]}`） |
| `POST /api/platform/models/import` | 导入完整目录条目（保留已配置暴露/轮换） |
| `POST /api/platform/models/runtime/reset` | 清除模型运行态冷却与计数 |
| `GET /v1/models`（虚拟 Key） | 只返回已暴露的合并模型 |

### 七b、WorkBuddy 平台内置三档模式（不对外暴露）

WorkBuddy 平台的三种内置「模式」模型——`fast-model`（快速）、`balanced-model`（均衡）、`deep-model`（极致）——仅平台自用，**不对外暴露**：种子默认隐藏且带 `hidden: true` 标记；历史数据里曾被暴露过的会在加载时被强制纠正；控制台「平台模型目录」中它们的暴露开关被替换为「平台内部」标识；`PATCH /api/platform/models/:id` 不允许把它们的 `exposed` 设为 `true`（报错），批量暴露会跳过它们；`GET /v1/models` 不返回它们，直接调用返回 `404 model_not_found`。

### 八、三档自动模式（auto-free / auto-speed / auto-performance）

「模型与路由 → 自动模式」提供三档，可单独开关。调用方把 `model` 写成对应名字即可，平台按规则自动选模型，候选失败会自动换下一个：

| 模型名 | 规则 |
|---|---|
| `auto-free` | 免费优先：先选 0 倍率免费模型（同系列只留版本最新，如 `hy4.1-flash` 优先，4.0 等旧版不进候选池），再按费率从低到高 |
| `auto-speed` | 速度优先：首选 `deepseek-v4.1-flash`，再选其他 Flash 模型（费用低的 Flash 优先） |
| `auto-performance` | 性能优先：按倍率从高到低 |

- 候选只统计已暴露且平台绑定启用的模型（当前目录 50 条）。
- 关闭某档后该档从 `GET /v1/models` 消失，直接调用返回 `403 auto_mode_disabled`。
- 候选全部失败对外统一返回 `503 model_unavailable`（模型暂不可用；候选失败明细只留在服务端日志与管理端审计，不发给调用方）。
- 单次最多尝试候选数由 `autoModeMaxAttempts` 控制（默认 8）。
- 相关接口：`GET /api/platform/auto-modes`；设置项 `autoModesEnabled`、`autoModeFreeEnabled`、`autoModeSpeedEnabled`、`autoModePerformanceEnabled`、`autoModeMaxAttempts`。

### 九、客户端自动发现模型（一键拉取模型列表）

使用端不用手敲模型名。本服务实现标准 OpenAI 模型列表接口，客户端填好 Base URL 与 API Key 后点「获取模型 / 刷新模型列表」即可：

- `GET /v1/models`（兼容 `/models` 别名）：返回当前已暴露的全部模型 + 启用中的 `auto-*` 自动模式（当前共 53 条）。
- 每条带 `id`、`name`、`platforms`、`available`，普通模型额外带 `context_length`、`max_output_tokens`、`credit_multiplier`，自动模式带 `auto: true`、`autoMode`。
- 支持 CORS 预检（`OPTIONS` 返回 204，带 `Access-Control-Allow-Origin`），浏览器类客户端可直接请求。
- 鉴权：`Authorization: Bearer cp_...`；未带或错误返回 `401 invalid_key`。

### 十、模型列表排序与实时费率刷新

客户端 `GET /v1/models` 的返回顺序：

1. 三档自动模式固定在最前：`auto-free` → `auto-speed` → `auto-performance`
2. 其后所有已暴露模型按信用倍率由低到高：0 倍率免费模型最前，无费率数据的排最后，同费率按 id 排序

**费率跟着平台调整走**：服务定时（默认每 6 小时，启动后延迟 5 秒先刷一次）从 WorkBuddy 目录接口（`/v3/config`、`/v2/enterprises/personal/models`）与 Trae 目录接口（`/api/ide/v1/get_detail_param`）只读拉取实时 `creditMultiplier` 并写回模型目录的 `bindings.creditMultiplier`；平台调价、免费转收费或收费转免费后，排序与自动模式候选顺序自动更新。平台模型目录页面也提供「刷新实时费率」按钮。

- 刷新失败（网络/凭据问题）不会清空或改写已有倍率，各平台独立成功/失败。
- 相关接口：`GET /api/platform/rates`（状态）、`POST /api/platform/rates/refresh`（立即刷新）。
- 设置：`rateRefreshEnabled`（默认 true）、`rateRefreshIntervalMs`（默认 21600000）。

