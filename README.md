# Credit Atlas — 多平台 AI 账号池 · 积分采集 · OpenAI/Anthropic 兼容网关

Python 容器化服务：按账号级并发采集各供应商平台（WorkBuddy / Trae / MiniMax / DeepSeek web 等，随已加载插件启用）的积分与余额，MySQL 持久化，提供 REST API、MCP 协议与带鉴权的移动端自适应 Web 管理界面，并对外提供 OpenAI / Anthropic 兼容的模型网关（账号轮换、限流冷却、模型目录）。

## 功能

- **账号管理**：添加账号、续期、删除、启停、优先级/权重、「自动管理」（自动签到 / 自动续期开关与间隔）；支持插件化供应商。
- **积分与用量**：积分采集、余额、账本、到期预警、今日获取、区间趋势、时段分布、维度查询。
- **模型网关**：`/v1/models`、`/v1/chat/completions`、`/v1/messages`、`/v1/responses`、`/v1/search`、`/v1/audio/*`；平台模型目录按插件 manifest 自动注册；账号轮换与冷却。
- **访问密钥**：虚拟 Key（`cp_...`）与 MCP API Key（`ak_...`）的创建、冻结、恢复、删除。
- **控制台**：运行总览、用量分析、请求与审计、账号管理、签到、轮换策略、凭证与设备、余额与账本、模型与路由、系统设置、使用手册。
- **版本化更新**：`VERSION` 版本号、源码指纹校验、`/health` 回报版本、`/api/system/update/check` 自动检测 GitHub Release。

## 快速开始

```bash
git clone https://github.com/yfireabyss/credit-atlas.git
cd credit-atlas
./scripts/install.sh          # 校验源码指纹 → 生成 .env → 构建启动 → 核对 /health 版本
```

安装完成后访问 `http://127.0.0.1:18080`（或 `.env` 中 `PUBLIC_BASE_URL`），用 `.env` 里的 `ADMIN_USER` / `ADMIN_PASS` 登录。

## 文档导航

| 文档 | 内容 |
|---|---|
| [docs/ADMIN.md](docs/ADMIN.md) | 控制台各页面操作手册、接入方式与常见问题 |
| [docs/API.md](docs/API.md) | 管理 REST API、OpenAI/Anthropic 网关、MCP 与错误码 |
| [docs/API_SPEC.md](docs/API_SPEC.md) | 接口规范与字段定义 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | **最新架构权威文档**：核心/插件边界、调度、数据归属、出站身份归属 |
| [docs/PLUGIN_SPEC.md](docs/PLUGIN_SPEC.md) | **插件开发规范**：生命周期、钩子矩阵、四平台统一身份服务 |
| [API_CONTRACT.md](API_CONTRACT.md) | **前后端 API 契约**：核心接口 vs 插件接口逐条划清 |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | 端口、目录、定时任务、备份恢复与排障 |
| [docs/TESTING.md](docs/TESTING.md) | 测试范围、约定与调试方式 |
| [docs/UPDATE.md](docs/UPDATE.md) | 部署、手动更新、自动检测与发布流程 |
| [DEPLOY.md](DEPLOY.md) | 部署与配置步骤 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 开发与提交规范 |
| [SECURITY.md](SECURITY.md) | 凭据/密钥处理与部署安全边界 |
| [CHANGELOG.md](CHANGELOG.md) | 变更记录 |

## 开发验证

```bash
bash scripts/guard.sh
python3 scripts/gen_manifest.py --verify
docker build -f backend_py/Dockerfile -t credit-atlas-mcp:0.2.1 .
```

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

## 许可

MIT，见 [LICENSE](LICENSE)。使用前请阅读 [SECURITY.md](SECURITY.md)。
