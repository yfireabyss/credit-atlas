# 开源免费额度池 / 签到项目对照（GitHub 实测核验）

抓取日期：2026-12-29（Asia/Shanghai）· 元数据源：GitHub API `stargazers_count` / `pushed_at` / `license.spdx_id` / `language` / `archived` · 原始 JSON 与 README 缓存：`.tmp/2026-12-29/github-research/`

---

## 一、对「双 Flash 叠池」直接有用的六个项目

| 项目 | stars | 最近更新 | 语言 | 许可证 | 自带端点 | 覆盖目标源？ |
|---|---|---|---|---|---|---|
| **neijib1/Free-LLM** | 1492 | 2026-12-29 | JS | MIT | ✅ `/v1/chat/completions` | **覆盖全部 92 家**，`catalog.json` 已含 AetherComputee / Inferaft / AMD / Moark / Munito / AIHubMix / SuperToken / Token Harbor / Vaaya / Zro / ModelScope |
| **0xzr/freellmpool** | 178 | 2026-12-25 | Python | MIT | ✅ | **仅命中 3 个**：ModelScope、Vaaya、SiliconFlow |
| **trefeon/freelane** | 296 | 2026-12-28 | Go | MIT | ✅ OpenAI + Anthropic | keyless 免 key 网关；README 未列双 Flash 目标源 |
| **XuexGao/free-llm-router** | 87 | 2026-12-26 | TS | MIT | ✅ OpenAI + Anthropic + Responses | **15 家国内厂商账号池**（WorkBuddy/Trae/Qoder 类），**不是**免费 API 池；Workers 部署 |
| **Aaron-gx/ChinaCPA** | 18 | 2026-12-05 | Go | 无 SPDX | ✅ OpenAI + Responses + Claude | 国内客户端签到聚合（豆包/Trae/Qoder/千问办公），**不含**免费 API 源 |
| **call-of-slience/DailyClaimer** | 15 | 2026-11-08 | Go | **MIT** | ✅ OpenAI 兼容 | 同上，**许可证明确的二创**（ChinaCPA 本身无 SPDX） |

### 覆盖度实测结论

对 15 个目标源（AetherComputee / Inferaft / ModelScope / AMD / Moark / Munito / Vaaya / AIHubMix / SuperToken / TokenHarbor / Zro / SiliconFlow / zhipu / bigmodel …）逐个 grep README：

```
0xzr/freellmpool          → HIT ModelScope, Vaaya, SiliconFlow（3/15）
XuexGao/free-llm-router   → HIT 0（做的是国内客户端账号池，不是免费 API 池）
trefeon/freelane          → HIT 0（keyless 聚合，provider 清单不在 README）
Aaron-gx/ChinaCPA         → HIT 0
```

**→ 现成开源池没有一个完整覆盖双 Flash 的免费源。** 唯一全覆盖的是 `neijib1/Free-LLM` 的 `catalog.json`（101 家，含全部目标源）。要做叠池，只能自己建 key 池，但**上游目录可以直接吃它的 catalog.json**。

## 二、签到侧主力（国内客户端）

| 项目 | stars | 最近更新 | 语言 | 许可证 | 覆盖 |
|---|---|---|---|---|---|
| **88lin/workbuddy-auto-signin** | **3399** | 2026-12-29 | Python | MIT | WorkBuddy、Qoder CN + 成长中心全部奖励（旅行礼物/派 Buddy/盲盒/任务/连登兑换/断登补签） |
| **BorisSun0424-boop/zaoba**（真上游） | 242 | 2026-11-01 | JS | MIT | WorkBuddy(桌面/HTTP)、豆包工作、Trae CN、Qoder CN、**智谱清言（纯接口签名）** |
| km-hl/zaoba | 3 | 2026-11-15 | JS | MIT | fork + Linux 无桌面扩展 + WorkBuddy 纯 HTTP API + 远程控制台 |
| AIcivilization/dsh-model | 53 | 2026-12-28 | TS | MIT | **14 家**签到 + `free/auto` 免费池 + OpenAI 端点 `:8317/v1`（强制 key） |
| NextAgentX/qoder-trae-workbuddy-switch | 863 | 2026-12-29 | Rust | 无 SPDX | 多账号切换 + 积分到期监控 + 签到 |
| Ningsui0714/bigfish-bot | 4 | 2026-10-26 | JS | MIT | 多厂商账号 + 自动签到攒额度 + **同款模型自动选渠道** + QQ Bot |
| qianai05233/dsh-freeapi-panel | 0 | 2026-10-03 | JS | MIT | **29 家合法免费 LLM 供应商 + 自动故障转移面板**（DSH 插件） |
| Jaylor-Wang/dsh-tool-antigravity | 25 | 2026-11-21 | TS | MIT | 多账号配额轮换 + 多模型路由 |
| sincos45/dsh-tjusai | 0 | 2026-12-15 | JS | MIT | 天大算力平台每日签到 + 额度刷新 |
| mcvea/AIAutomator | 23 | 2026-10-21 | Python | MIT | WorkBuddy、MiniMax Code、TraeWork、DuMate、LobsterAI |
| iii765/AI-Agent-Daily-Checkin | 3 | 2026-12-03 | Python | MIT | MiniMax Code、WorkBuddy、TRAE CN（Playwright CDP） |

**修正**：`km-hl/zaoba` 只是 3★ fork，真上游是 `BorisSun0424-boop/zaoba`（242★）。部署按上游来。

**与你本机 `minimax_checkin` 面板的关系**：`dsh-model` 的 14 家基本全覆盖你的 13 家，是同一层能力的更大版本；`dsh-freeapi-panel`（29 家供应商 + 自动故障转移）是**面板层**，和你的 Credit Atlas 是同一类东西。

## 三、轮换内核（抄逻辑，不直接依赖）

| 项目 | stars | 最近更新 | 语言 | 许可证 | 能力 |
|---|---|---|---|---|---|
| **KarpelesLab/teamclaude** | 578 | 2026-12-22 | JS | MIT | 多订阅账号池 + 配额轮换 + **per-account 独立出站代理**（MITM 透明代理） |
| sylearn/AIUsage | 770 | 2026-12-28 | Swift | Apache-2.0 | 一个面板管全部 AI 订阅：配额/成本/多账号 + Claude Code 代理 |
| **piyush-tyagi-13/llm-keypool** | 68 | 2026-05-05 | Python | MIT | **免费额度 key 池 + 轮换 + 冷却 + OpenAI 兼容代理** —— 正好对应 Credit Atlas 缺的「API-Key 型凭据池」 |
| doxaras/claude-rotate | 52 | 2026-11-17 | Python | MIT | consume-first 配额轮换、**burst 感知 429**、hold-unused |
| dhkts1/tcr | 26 | 2026-12-27 | Rust | 无 SPDX | Rust 本地代理跨多订阅账号跑 Claude Code + Codex |
| North-web-dev/poolctl | 1 | 2026-10-25 | Go | MIT | token/API key 池：健康检查 + 轮换 + 冷却 |
| kmmuntasir/nano-llm-proxy | 1 | 2026-11-26 | Go | GPL-3.0 | 单二进制网关，池化多 provider + 多 key |
| tggo/cerber | 1 | 2026-12-21 | Go | MIT | 多账号池化 + OAuth 登录刷新 |

**`llm-keypool` 就是 `lib/apikey-credentials.js` 的现成参考实现**（68★ MIT，代码量小，pip）。

## 四、免费外层 / 兜底池

| 项目 | stars | 最近更新 | 语言 | 许可证 | 特点 |
|---|---|---|---|---|---|
| **router-for-me/CLIProxyAPI** | **61463** | 2026-12-28 | Go | MIT | OpenAI/Gemini/Claude 三兼容；Antigravity、Codex、Claude Code、Grok Build、Muse Code、Devin |
| **QuantumNous/new-api** | **54350** | 2026-12-28 | Go | **AGPL-3.0** | 通用渠道聚合（⚠️ AGPL，闭源对外分发要排除） |
| songquanpeng/one-api | 37638 | **2026-01-09（11 个月停更）** | JS | MIT | 已被 new-api 取代 |
| Devansh-365/freellm | 102 | 2026-12-19 | TS | MIT | Groq/Gemini/NVIDIA/Cloudflare 等 10 家 |
| kaiser-data/free-llm-proxy-router | 50 | 2026-12-28 | Go | MIT | 单 Go 二进制 |
| MrFadiAi/free-llm-gateway | 217 | **2026-05-24（7 个月停更）** | Python | 无 SPDX | 14+ 免费厂商 |
| open-free-llm-api/openlapwing | 66 | 2026-12-24 | Go | MIT | 官方 API 聚合 + 原生桌面控制台 |
| V-Groups-Foundations/freetoken | 24 | 2026-11-13 | TS | MIT | OpenAI + Anthropic + Responses |
| GoDiao/Free-Way | 42 | 2026-08-18 | TS | MIT | 14+ 免费厂商，供 Claude Code/Codex/OpenCode/Cline |
| alienz-dev/llm-router | 10 | **2026-08-30（停更）** | Python | 无 SPDX | 11 家免费厂商 + 可用性感知路由 |
| OEvortex/llm4free | 397 | 2026-12-21 | Python | Apache-2.0 | 40+ 免费 provider 交互工具包（SDK） |
| SuperWang-AI/woolgate | 4 | 2026-10-05 | Python | Apache-2.0 | 国内免费大模型（GLM/Kimi/Qwen/DeepSeek/豆包）+ 成本感知选路 |

## 五、额度情报层（做订阅源，不 clone）

| 项目 | stars | 最近更新 | 许可证 | 用途 |
|---|---|---|---|---|
| **mnfst/awesome-free-llm-apis** | **15998** | 2026-12-28 | CC0-1.0 | 最大永久免费清单 |
| **open-free-llm-api/awesome-freellm-apis** | **7116** | 2026-12-28 | MIT | 250+ 免费 API，每日同步 + 每 3 天探测 + 人工复核 |
| RitOnchain/awesome-free-ai-apis | 3480 | 2026-12-10 | NOASSERTION | 89 家 / 458 模型 |
| panxunying/ai-coding-welfare | 1721 | 2026-12-28 | MIT | 公益中转站合集，**每日签到**，每 6 小时更新价格 |
| rockbenben/free-llm-intel | 85 | 2026-12-29 | MIT | 每日核对额度/限速/政策，双语 RSS + 周报 |
| yanqingwang/free-ai-credits | 0 | 2026-12-28 | MIT | 50 家厂商每日 10:00 自动核查 + 周报邮件 |
| Q-shuang-dot/ai-coding-welfare | 130 | 2026-12-28 | MIT | 自动巡检可用性 + 签到额度 + 邀请返利 |
| hope0719/token-fbi | 149 | 2026-12-28 | 无 | 免费额度情报站，每日核验 |

## 六、明确不要 clone

| 项目 | 原因 |
|---|---|
| songquanpeng/one-api | 2026-01-09 后 11 个月无提交，已被 new-api 取代 |
| MrFadiAi/free-llm-gateway | 7 个月无提交 |
| alienz-dev/llm-router | 4 个月无提交 |
| QuantumNous/new-api、devasheeshG/claude-code-proxy、kmmuntasir/nano-llm-proxy | **AGPL-3.0 / GPL-3.0**；自建平台若闭源对外分发，直接排除或只做进程外调用 |
| guihuashaoxiang/FreeLLM-API-KeyHub | 仓库无 LICENSE 文件 |
| kaiserdadi/awesome-free-ai-token | 1★ 空壳 |

## 七、关于「模拟硬件 ID / 设备农场多开」的实证结论

用 `android id spoof quota`、`device farm quota`、`api key pool rotation device` 等关键词在 GitHub 仓库搜索与 HTML 搜索中检索，**未找到成规模、可复用的开源实现**。该方向目前基本是闭源商业工具或一次性脚本，**不适合作为自建平台的依赖**。

可替代路径已经成熟：**同一账号多配额 + 代理出口分绑** —— `teamclaude` 与 `claude-rotate` 都实现了 per-account 独立出站 HTTP/SOCKS 代理绑定，本机 `192.168.188.7:7897` 与 `127.0.0.1:7897` 两个出口天然可作分绑池。

对免费 API 层则完全不需要：这些额度按 **key/账号** 计（`Moark` 100 calls/天、`AMD` 每日 points、`ModelScope` 250 魔粒/天、`Kado` 1000 req/UTC day、`OpenRouter` 50 req/天），与设备指纹无关，多设备模拟拿不到第二份额度。
