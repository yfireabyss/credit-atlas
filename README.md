# Credit Atlas — 多平台 AI 账号池 · 积分采集 · OpenAI/Anthropic 兼容网关

Python 容器化服务：按账号级并发采集各供应商平台（WorkBuddy / Trae / MiniMax 等，随已加载插件启用）的积分与余额，MySQL 持久化，提供 REST API 与带鉴权的移动端自适应 Web 管理界面，并对外提供 OpenAI / Anthropic 兼容的模型网关（账号轮换、限流冷却、模型目录、自动档回退）。

## 功能

- **账号管理**：添加账号、续期、删除、启停、优先级/权重、「自动管理」（自动签到 / 自动续期开关与间隔）；支持插件化供应商。
- **健康度口径统一**：每个账号带 `healthState` / `accountHealthy` / `usable` / `healthReason`；健康度只看账号本身是否被封控/失效，与「账号-模型不可用清单」是两回事。
- **积分与用量**：积分采集、余额、账本、到期预警、今日获取、区间趋势、时段分布、维度查询。
- **模型网关**：`/v1/models`、`/v1/chat/completions`、`/v1/messages`、`/v1/responses`、`/v1/search`、`/v1/audio/*`；平台模型目录按插件 manifest 自动注册；账号轮换、冷却与模型级冻结。
- **失败粒度正确**：免费模型额度用尽只冻结「该账号该模型」；只有收费模型余额不足才把整个账号退出轮换。
- **访问密钥**：虚拟 Key（`cp_...`）与 MCP API Key（`ak_...`）的创建、冻结、恢复、删除。
- **控制台（宝塔面板式布局）**：左窄栏主栏目（工作台 / 账号与凭据 / 模型网关 / 系统 / 帮助），同栏目功能以标签分布在右侧顶部；源码拆分为 `frontend/index.html`、`css/app.css`、`css/bt-layout.css`、`js/app.js`、`js/nav.js`。
- **插件一体化目录**：每个插件占 `plugins/<插件id>/`，内含 `backend/plugin.py`、`ui/ui.js`、`manifest.json`，全部 13 个内置插件均自带 UI 配置界面。
- **DSH 兼容层**：容器内 `backend_py/app/routers/dsh_compat_routes.py` 本地应答 `/plugins/dsh-connect-workbuddy/*` 与 `/plugins/dsh-connect-trae/*`，让 DSH 插件配置页在容器内完成渲染，无需连接或部署本机 DSH 服务。
- **插件热加载 + 免重启部署**：改插件或前端不重建镜像、不重启容器，服务不中断。
- **插件管理器（应用市场）**：内置插件 `plugin-manager` 提供注册表浏览/安装/更新/卸载/配置；被标注为「内置」的插件不可删除（含管理器自身），核心强制。
- **版本化更新**：`VERSION` 版本号、源码指纹校验、`/health` 回报版本、`/api/system/update/check` 自动检测 GitHub Release。

## 快速开始

```bash
git clone https://github.com/yfireabyss/credit-atlas.git
cd credit-atlas
./scripts/install.sh          # 校验源码指纹 → 生成 .env → 构建启动 → 核对 /health 版本
```

安装完成后访问 `http://127.0.0.1:3100`（单端口统一提供前端与 API）（或 `.env` 中 `PUBLIC_BASE_URL`），用 `.env` 里的 `ADMIN_USER` / `ADMIN_PASS` 登录。

## 文档导航

| 文档 | 内容 |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | **最新架构权威文档**：核心/插件边界、调度、数据归属、失败粒度、出站身份归属、热加载机制 |
| [docs/PLUGIN_SPEC.md](docs/PLUGIN_SPEC.md) | **插件开发规范**：生命周期、钩子矩阵、四平台统一身份服务、失败粒度口径 |
| [API_CONTRACT.md](API_CONTRACT.md) | **前后端 API 契约**：核心接口 vs 插件接口逐条划清、健康字段契约 |
| [docs/API_SPEC.md](docs/API_SPEC.md) | 接口规范与字段定义 |
| [docs/API.md](docs/API.md) | 管理 REST API、OpenAI/Anthropic 网关、错误码与失败粒度 |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | 端口、目录、定时任务、可用性数据速查、备份恢复与排障 |
| [docs/UPDATE.md](docs/UPDATE.md) | 部署、手动更新、**按需重建/免重启热更新**、发布流程 |
| [docs/ADMIN.md](docs/ADMIN.md) | 控制台各页面操作手册、接入方式与常见问题 |
| [docs/TESTING.md](docs/TESTING.md) | 测试范围、约定与调试方式 |
| [DEPLOY.md](DEPLOY.md) | 部署与配置步骤 |
| [AGENTS.md](AGENTS.md) | 项目规约：版本号、分支、守卫与提交、部署通道 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 开发与提交规范 |
| [SECURITY.md](SECURITY.md) | 凭据/密钥处理与部署安全边界 |
| [CHANGELOG.md](CHANGELOG.md) | 变更记录 |

## 开发验证

```bash
python3 scripts/gen_manifest.py   # 重建源码指纹（改代码后必做）
bash scripts/guard.sh              # 部署守卫：语法/import/OpenAPI/硬编码 IP/单测/前端接口覆盖
```

守卫全绿（当前 396 passed / 2 skipped）后才允许提交。

## 架构要点（30 秒版）

- **核心**（`backend_py/app`）负责决策、调度、存储、协议转换、通用转发引擎。
- **插件**（`plugins/py`）负责平台协议、平台凭据，以及**向上游发请求时的全部身份赋予**。
- 核心**没有** `device.py`、没有通用设备身份派生、没有 `core("device")` 入口。
- 每个平台插件有且只有一个统一身份服务：`workbuddy_impl/headers.py`、`trae_impl/identity.py`、`minimax_impl/identity.py`、`deepseek_web_impl/direct.py`。
- 插件变更自动热加载；部署脚本据此免重启。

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

协议适配（WorkBuddy / Trae / MiniMax）是对各平台公开客户端接口的独立逆向与实现，不包含上述项目的源码。

## 许可

MIT，见 [LICENSE](LICENSE)。使用前请阅读 [SECURITY.md](SECURITY.md)。
