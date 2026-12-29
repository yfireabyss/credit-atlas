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
