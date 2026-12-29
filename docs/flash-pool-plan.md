# 双 Flash 叠池方案：GLM-5.3-Flash × DeepSeek-V4.1-Flash

数据源：`https://free-llm.com/catalog.json`（101 providers，每晚重生成，抓取于 2026-12-29 11:29）
交叉核验：[RitOnchain/awesome-free-ai-apis](https://github.com/RitOnchain/awesome-free-ai-apis) providers + models 双表

---

## 一、结论：每日可叠加的真实额度

### GLM-5.3-Flash —— 18 家供，但**日额度明确的只有 4 家**

| 供应商 | 精确 model ID | Base URL | 每日额度 | 限流 | 注册 |
|---|---|---|---|---|---|
| **AetherComputee** | `glm-5.3-flash` | `https://api.aethercomputee.com/v1` | **5,000,000 tokens/天**（与 glm-5.4、claude-fable-5.2 另共享 1M/天 + 1,000 req/天） | 5 RPM，5 并发 | 邮箱 |
| **Munito AI** | `deepseek-ai/deepseek-v4.1-flash-1214` 同档 | `https://api.munito.ai/inference/v1` | 其他 chat 模型 **4M tokens/天**，00:00 UTC 重置 | 2.5~20 RPM | **手机** |
| **AIHubMix** | `coding-glm-5.3-flash-free` | `https://aihubmix.com/v1` | 100 req/天 + 1M tokens/天（500 RPD 档） | 5 RPM | 邮箱（**Anthropic 兼容**） |
| **SuperToken** | `st/zai-org/GLM-5.3-Flash:FREE` | `https://std.ai.id/v1` | **全站共享 200M tokens/天**，00:00 UTC 重置 | 未公布，429 即限流 | 邮箱 |
| AMD Radeon Cloud | `GLM-5.3-Flash` | `https://developer.amd.com.cn/radeon/api/v1` | 每日 points，**00:00 UTC+8 重置** | 20 RPM/账号，8 并发/key | **手机** |
| Moark (Gitee AI) | `GLM-5.3-Flash` | `https://api.moark.com/v1` | 100 calls/天 | 未公布 | **手机** |
| OrcaRouter | `z-ai/glm-5.3-flash-free` | `https://api.orcarouter.ai/v1` | 50 req/天，00:00 UTC 重置 | 10 RPM | 邮箱 |
| Architect Inference | `glm-5.3-flash` | `https://router.inference.ai.exchange/v1` | 50 req/天，00:00 UTC 重置 | 50 req/天 | 邮箱 |
| NVIDIA NIM | `z-ai/glm-5.3-flash` | `https://integrate.api.nvidia.com/v1` | 未公布 | ~40 RPM | **手机** |
| Pollinations.ai | `z-ai/glm-5.3-flash` | `https://gen.pollinations.ai/v1` | Pollen 积分制 | — | 邮箱 |
| Gonka Broker | `zai-org/GLM-5.3-Flash` | `https://proxy.gonkabroker.com/v1` | SMS 后**每月**赠 token | 网络限 | **手机** |
| AxForge | `glm-5.3-flash` | `https://api.axforge.ai/v1` | 3M tokens/30 天（$0 卡校验） | 120 calls/min，**1 并发** | 绑卡 |
| Baseten / BF16 / Dahl / Sail / Hackrouter / UncensoredLabs / AMD Token Lab | 见下表 | — | 一次性试用 | — | 邮箱/绑卡 |

**GLM-5.3-Flash 日额度合计（保守）≈ 5M（AetherComputee）+ 4M（Munito）+ 1M（AIHubMix）+ 共享池（SuperToken）+ 100 calls（Moark）+ 150 req（Orca + Architect）+ AMD points**

### DeepSeek-V4.1-Flash —— 28 家供，**日额度明确的有 6 家**

| 供应商 | 精确 model ID | Base URL | 每日额度 | 限流 | 注册 |
|---|---|---|---|---|---|
| **Inferaft** | `deepseek-v4.1-flash` | `https://inferaft.com/v1` | **10,000,000 tokens/天**（上限 4M/5 小时），**有效至 2027-01-08** | 2 并发（付费 64） | catalog 标记 `no` |
| **AetherComputee** | `deepseek-v4.1-flash` | `https://api.aethercomputee.com/v1` | **5,000,000 tokens/天**（需在控制台手动领取） | 5 RPM，5 并发 | 邮箱 |
| **Munito AI** | `deepseek-ai/deepseek-v4.1-flash-1214` | `https://api.munito.ai/inference/v1` | **1M tokens/天**，00:00 UTC 重置 | 2.5 RPM | **手机** |
| **Vaaya** | `deepseek/deepseek-v4.1-flash:free` | `https://vaaya.ai/api/llm/v1` | **200,000 tokens/天** | 30 req/min | 邮箱 |
| SuperToken | `st/deepseek-v4.1-flash-free` | `https://std.ai.id/v1` | 全站共享 200M tokens/天，00:00 UTC | 429 即限流 | 邮箱 |
| Token Harbor | `deepseek-v4.1-flash:free` | `https://tokenharbor.ai/v1` | 滚动 7 天窗口 | 60 req/min，1,800/h/账号 | 邮箱（**Anthropic 兼容**） |
| Zro (MoonMath) | `deepseek-v4.1-flash` | `https://zro.moonmath.ai/v1` | 每日重置（额度未公布） | — | 邮箱 |
| **ModelScope** | `deepseek-ai/DeepSeek-V4.1-Flash` / `-1214` / `-1017` / `deepseek-ai/DeepSeek-V4-Flash-0731` | `https://api-inference.modelscope.cn/v1` | **250 魔粒/天**（登录 200 + 绑阿里云 50），约 0.5~2 魔粒/次 → **125~500 次/天** | 并发按平台负载动态限 | **手机 + 实名** |
| AMD Radeon Cloud | `DeepSeek-V4.1-Flash` | `https://developer.amd.com.cn/radeon/api/v1` | 每日 points，00:00 UTC+8 重置 | 20 RPM/账号 | **手机** |
| Moark (Gitee AI) | `deepseek-v4-flash-0731` | `https://api.moark.com/v1` | 100 calls/天 | — | **手机** |
| OrcaRouter | `deepseek/deepseek-v4.1-flash-1214-free` | `https://api.orcarouter.ai/v1` | 50 req/天，00:00 UTC | 10 RPM | 邮箱 |
| Architect Inference | `deepseek-v4.1-flash` | `https://router.inference.ai.exchange/v1` | 50 req/天，00:00 UTC | 50 req/天 | 邮箱 |
| OVH AI Endpoints | `DeepSeek-V4.1-Flash-1017` | `https://oai.endpoints.kepler.ai.cloud.ovh.net/v1` | 未公布 | 2 RPM/IP | 邮箱 |
| Pollinations.ai | `deepseek/deepseek-v4.1-flash-1017` | `https://gen.pollinations.ai/v1` | Pollen 积分制 | — | 邮箱 |
| dl.new | `deepseek/deepseek-v4.1-flash-1214` | `https://api.dl.new/v1` | 未公布 | 无每分钟限制 | catalog 标记 `no` |
| LLMTR | `evren/deepseek-v4.1-flash-tr` | `https://llmtr.com/v1` | 按模型日额度（如 200K tokens/天） | 未公布 | 邮箱 |
| Regolo.ai | `deepseek-v4.1-flash` | `https://api.regolo.ai/v1` | 1M tokens/天（30 天试用） | 未公布 | 邮箱 |
| FreeInference | `deepseek-v4-flash` | `https://freeinference.org/v1` | 未公布（"generous quota"，429 即限流） | 未公布 | 邮箱 |
| UncensoredLabs | `deepseek-v4.1-flash-1214` / `-abliterated` | `https://uncensoredlabs.dev/v1` | 未公布 | 10 req/min，1~2 并发 | 邮箱 |
| Inferbase | `deepseek-v4-flash` | `https://api.inferbase.ai/v1` | 50 req + $0.50/天（10 天内），5,000 req/月 | 10 req/min/组织 | catalog 标记 `no` |
| Scaleway | `deepseek-v4.1-flash-1017` / `-1214` | `https://api.scaleway.ai/v1` | 额度制 | 300 RPM，200K TPM | 绑卡 |

**DeepSeek-V4.1-Flash 日额度合计（保守）≈ 10M（Inferaft）+ 5M（AetherComputee）+ 1M（Munito）+ 200K（Vaaya）+ 500 次（ModelScope）+ 150 req（Orca + Architect）+ 100 calls（Moark）+ AMD points**

### 参照：Qwen3.8-27B（15 家，日额度明确的 6 家）

`Cerebras`（**无日上限，300 RPM**，需绑卡）· `Groq`（100 req + 200K tokens/天）· `Cloudflare`（10,000 neurons/天）· `ModelScope`（250 魔粒/天）· `Moark`（100 calls/天）· `VLM Run`（**匿名 100 req/天/IP，10/min**）· `Architect Inference`（50 req/天）· `AMD Radeon`（points）· `OVH`（2 RPM/IP）· `AxForge` / `Regolo` / `Scaleway` / `Qwen 阿里云`（额度制）

---

## 二、模型 ID 归一表（同一模型，11 种拼法）

对外统一暴露 `glm-5.3-flash` / `deepseek-v4.1-flash` / `qwen3.8-27b`，内部按上游逐家映射：

| 归一模型 | 各家实际 model ID |
|---|---|
| `glm-5.3-flash` | `glm-5.3-flash` · `GLM-5.3-Flash` · `zai-org/GLM-5.3-Flash` · `z-ai/glm-5.3-flash` · `z-ai/glm-5.3-flash-free` · `coding-glm-5.3-flash-free` · `glm-5.3-flash-free` · `st/zai-org/GLM-5.3-Flash:FREE` · `supertoken/GLM-5.3-Flash` · `zai-org/glm-5.3-flash-uncensored` · `glm-5.3-flash-abliterated` |
| `deepseek-v4.1-flash` | `deepseek-v4.1-flash` · `DeepSeek-V4.1-Flash` · `deepseek-ai/DeepSeek-V4.1-Flash` · `deepseek-ai/DeepSeek-V4.1-Flash-1017` · `deepseek-ai/DeepSeek-V4.1-Flash-1214` · `deepseek/deepseek-v4.1-flash-1214` · `deepseek/deepseek-v4.1-flash-1214-free` · `deepseek/deepseek-v4.1-flash:free` · `st/deepseek-v4.1-flash-free` · `supertoken/deepseek-v4.1-flash` · `deepseek-v4-flash` · `deepseek-v4.1-flash-tr` · `deepseek-v4.1-flash-1214-abliterated` |
| `qwen3.8-27b` | `qwen3.8-27b` · `Qwen/Qwen3.8-27B` · `Qwen3.8-27B` · `qwen/qwen3.8-27b` · `@cf/qwen/qwen3.8-27b` · `qwen-3.8-27b` |

**注意 `:FREE` / `-free` / `:free` 后缀是各家自定义的「零价路由」标记，不是模型本身的一部分** —— 归一时必须按「模型族 + 版本」匹配，不能按全串匹配。

---

## 三、国内直连 vs 需代理

| 直连（无需代理） | 需走 `socks5h://127.0.0.1:7897` |
|---|---|
| `api-inference.modelscope.cn` | `api.aethercomputee.com` |
| `developer.amd.com.cn` | `inferaft.com` |
| `api.moark.com` | `api.munito.ai` |
| `api.aihubmix.com` | `api.vaaya.ai` / `std.ai.id` / `api.orcarouter.ai` / `api.hackrouter.ai` |
| `open.bigmodel.cn` / `api.siliconflow.cn` | `router.inference.ai.exchange` / `api.tokenharbor.ai` / `api.regolo.ai` / `api.scaleway.ai` |

Credit Atlas 服务端出站统一走 Clash 7897 即可全部覆盖；国内三家（ModelScope / AMD / Moark）无需代理，延迟最低，适合放前排。

---

## 四、三种接线方案

### 方案 A：直连（推荐主路径）
每家注册拿 key → 在 Credit Atlas 建 **API-Key 型账号** → 上游各挂一条 → 对外模型名做归一映射。

- 落地改动：`lib/credentials.js` 现有 `importWorkBuddy/importTrae/importMiniMax` 都是**文件池型 OAuth** 凭据；这批全是**静态 API Key**，需要新增一类 `apikey` 凭据池（一份 JSON：`{ name, baseUrl, apiKey, models[] }`），并在 `lib/platform.js` 的 `PLATFORMS` 增加对应条目、在 `CHECKIN_PLATFORMS` 之外（它们**没有签到**，额度是自动重置的，签到适配器不适用）。
- 好处：每个 key 独立账号，直接复用现有的 `pickNextAccount` / 轮换策略 / 冷却 / 冻结逻辑，429 自动换下一家。

### 方案 B：Free-LLM Router 做二层
把所有免费 key 灌进本地 Router（`http://localhost:4000/v1`，MIT、零依赖、自动 failover），Credit Atlas 只把它当**一个**上游。

- 优点：不用改 Credit Atlas 一行代码就拿到 20~30 家的自动切换。
- 缺点：Router 不懂「模型归一」和「额度优先级」，也无法把某个平台的额度单独记账；且它与 Credit Atlas 现有轮换逻辑功能重叠。
- 定位：**当作兜底层**，而不是主层。

### 方案 C：自建叠池（Credit Atlas 原生）
在方案 A 基础上把上游做成分层：**GLM-5.3-Flash 池** 与 **DeepSeek-V4.1-Flash 池** 各自独立账号组，按「日额度从大到小 + 到期快先用」排序，请求时同池内轮换、429/额度耗尽自动切下一家。

- 复用现有 `accountRotationPriorityLevels`（priority / lastUsedAt / createdAt）+ `accountModelFreeze` + `cooldownMs`。
- 额外要做的：① API-Key 型凭据池；② 模型 ID 归一映射表；③ 每账号的**日额度画像**（tokens/day、req/day、重置时刻），用于排序与耗尽预测。

**结论：A + C 组合落地，B 作为第三层兜底。**

---

## 五、落地顺序（按「额度 ÷ 接入成本」排序）

| 序 | 供应商 | 为什么先做 | 需手机号 | 日额度 |
|---|---|---|---|---|
| 1 | **AetherComputee** | 一次注册同时拿 GLM 5M + DeepSeek 5M = 10M tokens/天，全场最高 | 否 | 10M |
| 2 | **Inferaft** | DeepSeek 10M tokens/天，只要到 2027-01-08，2 并发 | 否 | 10M |
| 3 | **ModelScope** | 250 魔粒/天 ≈ 125~500 次，Qwen3.8-27B 也在，**国内直连** | **是** | 250 次 |
| 4 | **AMD Radeon Cloud** | 每日 points、00:00 UTC+8、四个模型全有、**国内直连** | **是** | points |
| 5 | **Moark (Gitee AI)** | 100 calls/天，三个模型全有，国内 | **是** | 100 |
| 6 | **Munito AI** | DeepSeek 1M + 其他 chat 4M/天 | **是** | 5M |
| 7 | **AIHubMix** | 1M tokens/天 + 100 req，**Anthropic 兼容**（Claude Code 直连） | 否 | 1M |
| 8 | **Vaaya** | 200K tokens/天，30 RPM，纯邮箱 | 否 | 200K |
| 9 | **SuperToken** | 200M tokens/天全站共享，零成本 | 否 | 共享 |
| 10 | **OrcaRouter / Architect Inference** | 各 50 req/天，零成本 | 否 | 150 req |

前 6 家做完，**双 Flash 合计日额度保守估计 ≥ 20M tokens + 500 次调用 + points 池**。

---

## 六、下一步开发项（按依赖排序）

1. **`lib/apikey-credentials.js`** —— 新的 API-Key 型凭据池：`listCredentials / importCredential / deleteCredential / verifyCredential`，文件格式 `{ accounts: [{ id, name, baseUrl, apiKey, models: [{ canonical, upstream }], dailyQuota: {tokens, requests, resetAt} }] }`，密文存储沿用现有加密字段机制。
2. **`lib/model-alias.js`** —— 模型 ID 归一表（上面第二节的映射），对外 `glm-5.3-flash` 命中 11 种拼法，`deepseek-v4.1-flash` 命中 13 种。
3. **`lib/platform.js`** —— `PLATFORMS` 增补这批上游；`CHECKIN_PLATFORMS` **不加入**（它们无签到，额度自动重置）；新增「日额度画像」字段参与轮换排序。
4. **`lib/collectors.js`** —— 只读配额探测：多数免费层支持 `GET /v1/models` 或在响应头带 `x-ratelimit-*`，据此更新当日剩余额度，供排序用。
5. **控制台** —— 现有 `lib/console.js` 的「设备 / 上游 / 密钥」三张表已是这个模型，API-Key 型账号复用「上游」表即可。

---

## 七、时效与核验

- 本文档全部额度数字来自 `free-llm.com/catalog.json` 的 `daily_limit` / `rate_limit` / `signup_requirement` 字段，机器可读，非二手转述；抓取时间 2026-12-29 11:29（北京时间）。
- `verified` 字段：`Moark` `ModelScope` `Gonka` `Sail Research` `LLMTR` 标为 `false`（未经探测验证），其余为 `true`。标 `false` 的额度数字只作参考，实际以注册后控制台为准。
- 免费额度每周都可能变。已知近期终止：CheapLLM / OakLM / Novita / Cerebrium / Upstage / Friendli / NLP Cloud 等（见 [graveyard.md](https://github.com/RitOnchain/awesome-free-ai-apis/blob/master/changelog/graveyard.md)）。
- 程序化消费请用 catalog.json，不要硬编码本文档；把它接成「上游目录自动生成器」，让额度变更自动反映到 Credit Atlas。

---

## 八、官方文档核验修正（2026-12-29 二次核验，本节优先级高于上面各节）

`catalog.json` 是社区探测数据，官方定价页/文档核验推翻了其中 **9 条**。以下按影响程度排序。

### ⛔ 修正 1（最关键）：GLM-5.3-Flash 在官方全线收费

| 平台 | 实际情况 | 来源 |
|---|---|---|
| Z.AI（国际版 `api.z.ai/api/paas/v4`） | **GLM-5.3-Flash 已转收费 $0.15 / $0.50 每百万 token**。免费层只剩 GLM-4.5 / 4.7 / 4.6V-Flash | z.ai 定价页 |
| 智谱国内版（`open.bigmodel.cn/api/paas/v4`） | 免费且**零费率**（输入/输出/缓存全免）的只有 **GLM-4.7-Flash** 与 **GLM-4.6V-Flash**；GLM-4-Flash / GLM-4.5-Flash 已从官方免费列表移除；**GLM-5.x 全按量付费** | bigmodel 定价页 |
| ModelScope 魔搭 | **不提供 GLM-5.3-Flash**（catalog 过滤结果中 ModelScope 无 glm-5.3 命中） | catalog.json |
| 硅基流动 / 商汤 / 火山 / 百炼 | 无 GLM-5.3-Flash 免费层 | 各站定价页 |

**→ 结论：GLM-5.3-Flash 的全部免费供给都来自第三方聚合站**（AetherComputee / Munito / AIHubMix / SuperToken / AMD / Moark / OrcaRouter / Architect Inference / NVIDIA NIM / Pollinations / Gonka / AxForge / Baseten / BF16 / Dahl / Hackrouter / UncensoredLabs / Logfare / Sail / AMD Token Lab），**没有任何官方背书**，条款、稳定性、随时消失的风险都最高。

**→ 若要一个长期稳定的「GLM 味」底座，唯一选择是官方零费率的 `GLM-4.7-Flash` / `GLM-4.6V-Flash`**（智谱国内 + Z.AI 两处，同一模型、两份额度、互不干扰，且**两家都有官方 Anthropic 端点**：
- 智谱 `https://open.bigmodel.cn/api/anthropic`
- Z.AI `https://api.z.ai/api/anthropic`
）。建议策略：**对外主推 `glm-4.7-flash`（官方零费率、可直喂 Claude Code），`glm-5.3-flash` 作为第三方聚合的实验性别名，掉了就降级。**

### ⚠️ 修正 2：OpenRouter ToS 禁止对外转售

官方条款明文：**禁止 resell API access / developing a competing service**。OpenRouter 只能自用或内部代理，**不能作为对外聚合转发服务的上游**。credit-pool-service 若对外提供服务，必须排除 OpenRouter。

### ⚠️ 修正 3：Groq 限流已下调

官方现值 **10 RPM / 100 RPD / 8K TPM / 200K TPD**（按模型分账，换模型≠换配额）。catalog.json 里流传的 30 RPM / 1000 RPD 是 10 月旧值。多 Key 不叠加（按 organization 计）。

### ✅ 修正 4：确认魔搭魔粒制（catalog 正确）

官方已改魔粒制：**注册登录 200 魔粒/日 + 绑定实名阿里云 +50 = 250 魔粒/日**（轻量 0.5 / 主流 1 / 旗舰 2 每次）。短期魔粒 24 小时过期、长期 90 天。官方明令**不得用于高并发 / SLA 业务**，且**收到 429 后仍持续调用算滥用，可永久封号** → 网关侧必须 429 退避而非重试打满。

### ➕ 修正 5：新增两个双协议源（此前清单遗漏，额度可观）

| 平台 | Base URL | 每日额度 | 注册 | 协议 |
|---|---|---|---|---|
| **国家超算互联网 SCNet** | `https://api.scnet.cn/api/llm/v1` | **客户端每日可领 3000 万 Tokens**（网页 1000 万 / 客户端 1 亿）；量包 30 天有效 | 账号 + 实名 + 报名审核 | **OpenAI + Anthropic** 双协议 |
| **腾讯 EdgeOne Makers** | `https://ai-gateway.edgeone.link/v1` | 新账号 50 万 free tokens；Star +50 万、邀请码 +50 万、部署排名最高 1000 万 | 邮箱 + GitHub 用户名 + **达人邀请码（审核，每账户一次）** | **OpenAI + Anthropic** 双协议；内置 `@makers/deepseek-v4-flash` **无需厂商 Key** |

SCNet 的年终活动（每日 3000 万、0.1 元秒杀）**截止 2026-12-31 23:59**。

### ⚠️ 修正 6：AMD 中国站额度是「每天 1 积分」

注册 14 天内每天 5 积分，之后**每天 1 积分**，北京时间 00:00（UTC+8）重置，14 款 Free 模型，OpenAI + Anthropic 双协议，不需卡。⚠️ 新用户首次建 Key 前须先兑换一次积分。积分极小 —— 这是「模型广度补充通道」，不是「额度主力」。

### ⚠️ 修正 7：可做「国内双协议 + 日刷」最优解是 Moark

Moark（Gitee AI）**100 次/天**，OpenAI + Anthropic 双协议，手机号注册，不绑卡，超限返回 `400 已达到最大当日免费 API 使用次数`。比 AMD 更实用（额度是次数不是积分）。

### ➕ 修正 8：华为云 CodeArts 码道

**每日签到 1000 积分**（账号页实测 100/天，口径以账号页为准），30 天过期。⚠️ 非官方 API，靠第三方包装成 OpenAI + Anthropic 本地代理，**5 并发上限** → 网关侧必须做并发收敛。活动截止 2026-12-31。

### ❌ 修正 9：以下「有免费额度」的说法全部不成立，直接剔除候选

| 平台 | 核实结果 |
|---|---|
| Together AI | 唯一 Free 计价模型 Ternary-Bonsai-27B，但**必须先激活预付**，余额 $0 时 API 返 **402**。官方原文："doesn't currently offer free trials" |
| SambaNova Cloud | 无支付方式/无余额直接 **402 PAYMENT_METHOD_REQUIRED**；Developer 档 20M tokens/天但必须绑卡+充值 |
| Cerebras | 官方 FAQ："Is there a permanently free tier? **No**"；$5 试用需已验证支付方式，2026-08 起无卡免费层取消 |
| Mistral La Plateforme | Free mode **不含 API 额度**，用 Free Key 发请求返 **402 (code 2314)** |
| Hugging Face Inference Providers | 免费用户 = None（2026-10-07 官方 PR 删除全部免费额度措辞） |
| Replicate | 2026-10-13 起模型页不再免费 |
| xAI (Grok) | 官方 API 页与开发者定价页**均无免费额度声明** |
| GitHub Models | 2026-07-30 全面退役 |
| 阶跃星辰 StepFun | 免费活动 2026-07-18 23:59 已结束，现行全按量 |
| 蚂蚁百灵 | 每日 50 万 Token **已取消** → 改为每月 1 日发 1 张 10 元券 |
| DeepSeek 官方 | 官方定价页/FAQ **从未公布**注册赠送数量 |
| 腾讯混元旧平台 | 2026-09-30 00:00 全面停服，`hunyuan-lite` 免费随之终结 |
| 零一万物独立站 | 2026-08 已公告逐步停服 API 调用与充值 |
| 天工 | `model-platform.api.sensenova.cn` 302 跳消费端、`api.*` 503，**无公开开发者免费额度** |
| Chutes | EAP 2026-02-27 终止，现仅预付 |
| Qwen 阿里云百炼 | 新人每模型 100 万 Token，**90 天倒计时**，非日刷；且**同一实名主体不可重领**（多账号无效） |
| 火山方舟 | 安心体验每模型 50 万一次性；**协作奖励 T+1 次日发放 ≤5M tokens/模型、30 天有效**；必须先在控制台手动开通模型否则 404/403 |
| 百度千帆 | 智能搜索生成每日 100 次（与百度搜索共享，总上限 10 万/天）；17 服务各 100 万 Token / 3 个月 |
| 硅基流动 | 新人 2000 万 Token；实名礼 16 元券（截止 2026-12-31）；**对话类小模型「永久免费」已取消**，现零费率只剩 GLM-Z1-9B-0414 等 10 个非对话模型 |

### 📌 修正 10：客户端签到积分不能进聚合网关

MiniMax Code(400/天)、TRAE CN(200/天)、WorkBuddy(100/天)、扣子 Coze(1500/天，仅 1 天)、Qoder CN(100/天)、豆包工作(+200)、华为 CodeArts(1000 积分) —— 这些积分**只在客户端内计费，无标准 API 出口**，不能直接当聚合网关上游。

但 WorkBuddy / Trae 有官方 CodeBuddy API 出口，积分可在客户端外消费 —— 这正是 credit-pool-service 现有的 `lib/workbuddy-direct.js` / `lib/trae-direct.js` 走的路，属于**另一类供给**（客户端型），与本文档的免费 API 池不冲突。

### 📌 修正 11：有签到机制的只有 7 家（实测级）

**智谱清言 / 扣子 / MiniMax Code / TRAE / WorkBuddy / Qoder / 豆包工作** 有每日签到；**Kimi / 文心 / 千问 / 智谱开放平台均无签到机制**（JS 全量检索 + 接口探测双证伪）。

智谱清言签到是纯接口可自动化（幂等可盲调）：
```
POST https://chatglm.cn/chatglm/member-api/member/daily_login_score
body: {}
X-Sign = md5(`${timestamp}-${nonce}-8a1317a7468aa3ad86e997d08f3f31cb`)
status=10001 表示今日已领
```
需 `App-Name: chatglm`、`X-App-Platform: pc`、`X-App-Version: 2.0.7`、`X-Device-Id`（须与 token 内 device_id 一致，取自 `localStorage['chatglm-deid']`）。
**但清言积分是对话端体验卡（7 天），不是 API 余额 → 不可作网关上游。**

### 📌 修正 12：Globe / Google AI Studio 免费层条款

- Gemini 免费层**限额只在登录后 AI Studio 可见**，官方文档已不再公布 → 自动化探测不到，只能运行时读 + 429 自适应
- EEA/瑞士/英国自 2026-03-23 起只允许 Paid Services 向终端用户提供 API 客户端
- Gemini 免费层数据会被用于改进产品；Mistral 免费模式默认拿数据训练（需 Admin 面板 opt-out）
- Cloudflare `@cf/` 模型**不支持** `/ai/v1/messages`（无 Anthropic 协议）

### ✅ 最终可用「长期底座」名单（2026-12 核验后只剩 8 条）

**智谱 GLM-4.7-Flash / GLM-4.6V-Flash（零费率 + 官方 Anthropic 端点）· Z.AI GLM-Flash · Cloudflare Workers AI · Google AI Studio · Groq · AMD Token Factory · 魔搭 ModelScope · Moark**

其余全部是「一次性赠额 + 90 天/3 个月倒计时」或「每 5 小时 / 每日刷新配额」，只能作弹性补充。

---

## 九、修正后的最终落地顺序（双 Flash + 稳定 GLM 双线并行）

| 序 | 平台 | 供给类型 | 日额度 | 注册 | 为什么排这个位置 |
|---|---|---|---|---|---|
| 1 | **智谱 GLM-4.7-Flash**（`open.bigmodel.cn/api/paas/v4` + `/api/anthropic`） | 官方零费率 | 无限（只受并发） | 手机 | **唯一长期稳定 GLM 底座**，Anthropic 协议可直喂 Claude Code |
| 2 | **AetherComputee** | 第三方聚合 | GLM 5M + DS 5M = **10M tokens/天** | 邮箱 | 双 Flash 额度最大单点 |
| 3 | **Inferaft** | 第三方聚合 | DS **10M tokens/天**（至 2027-01-08） | 免注册 | DeepSeek 最大单点，但有硬截止 |
| 4 | **ModelScope 魔搭** | 官方 | 250 魔粒/天 ≈ 125~500 次 | 手机+实名 | 国内直连，双协议，须 429 退避 |
| 5 | **Moark** | 官方 | 100 次/天 | 手机 | 国内双协议日刷最优解 |
| 6 | **Munito AI** | 官方 | DS 1M + 其他 chat 4M/天 | 手机 | 双协议 |
| 7 | **SCNet** | 官方 | **每日 3000 万 Tokens** | 实名+审核 | 国内最大日额度，双协议 |
| 8 | **AIHubMix** | 第三方 | 1M tokens + 100 req/天 | 邮箱 | Anthropic 兼容，含 coding-glm-5.3-flash-free |
| 9 | **EdgeOne Makers** | 官方 | 50 万 free tokens 起 | 邮箱+邀请码 | 内置 `@makers/deepseek-v4-flash` 免厂商 Key，双协议 |
| 10 | **Vaaya / SuperToken / Zro / Token Harbor** | 第三方 | 200K~共享池/每日/滚动 7 天 | 邮箱 | 补量与兜底 |
| 11 | **AMD Token Factory** | 官方 | 每天 1 积分（注册 14 天内 5） | 手机 | 广度补充，非额度主力 |

**建议的对外模型命名：**
- `glm-4.7-flash` → 官方零费率主力（长期）
- `glm-5.3-flash` → 第三方聚合别名（实验性，429/失效自动降级到 `glm-4.7-flash`）
- `deepseek-v4.1-flash` → 第三方聚合主力（Inferaft + AetherComputee + Munito + Vaaya + SuperToken + ModelScope + Moark，合计 ≥ 16M tokens/天）
- `qwen3.8-27b` → ModelScope + Groq + Cloudflare + VLM Run 兜底
