# 免费额度上游源清单（可拉入 Credit Atlas）

采集日期：2026-12-29
数据源：
- [RitOnchain/awesome-free-ai-apis](https://github.com/RitOnchain/awesome-free-ai-apis)（89 providers / 458 免费模型路由，核验 2026-12-10）
- [nejib1/Free-LLM](https://github.com/nejib1/Free-LLM)（101 providers / 578+ 模型，每日自动刷新 2026-12-28）
- [free-llm.com/catalog.json](https://free-llm.com/catalog.json)（结构化 feed：base_url / category / signup_requirement / rate_limit / daily_limit / credits / verified / models[]）

---

## 一、永久免费层（可永久当上游，邮箱注册即可）

| 平台 | Base URL | 注册 | 每日额度 | 免费模型（可直接填进 Credit Atlas） |
|---|---|---|---|---|
| Cloudflare Workers AI | `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1` | 邮箱 | 10,000 neurons/day；文本 300 req/min | `@cf/ibm-granite/granite-4.0-h-micro` `@cf/aisingapore/gemma-sea-lion-v4-27b-it` `@cf/meta/llama-3.2-11b-vision-instruct` `@cf/qwen/qwen2.5-coder-32b-instruct` |
| Kilo AI Gateway | `https://ai-gateway.kilo.ai/api/v1` | 邮箱 | 200 req/h per IP（匿名可用） | `nvidia/nemotron-3.5-lightning:free` `nvidia/nemotron-3.5-super-vl:free` `nvidia/nemotron-3-ultra-550b:free` `stepfun/step-5-preview` `stepfun/step-3.7-flash:free` |
| Google AI Studio | `https://generativelanguage.googleapis.com/v1beta/openai` | 邮箱 | 按模型 | `gemini-3.8-flash`(1M) `gemini-3.6-flash` `gemini-3.5-flash-lite` `gemini-4-hydrogen` `gemma-4-26b-a4b-it` |
| Groq | `https://api.groq.com/openai/v1` | 邮箱 | 100 req/day + 200K tokens/day | `openai/gpt-oss-120b` `openai/gpt-oss-20b` `qwen/qwen3.8-27b` |
| Cohere | `https://api.cohere.ai/compatibility/v1` | 邮箱 | 20 RPM，1,000 calls/month | `command-a-03-2025` `north-mini-code-1.0` `command-a-vision-07-2025` |
| Pollinations.ai | `https://gen.pollinations.ai/v1` | 邮箱 | 靠 Pollen 积分 | `moonshotai/kimi-k2.6` `z-ai/glm-5.3-flash` `mistralai/mistral-large-3` `openai/gpt-oss-20b` |
| **Vaaya** | `https://vaaya.ai/api/llm/v1` | 邮箱 | **200,000 tokens/day** | `vaaya/free` `openai/gpt-oss-120b:free` `google/gemma-4-26b-a4b-it:free` |
| AI Horde | `https://oai.aihorde.net/v1` | 邮箱 | kudos 排队 | `Qwen/Qwen3.8-Flash-Next` `Sao10K/L3-8B-Stheno-v3.2` |
| FLOPMesh | `https://api.flopmesh.com/v1` | 邮箱 | 30 RPM / 4 并发 | `qwen/qwen3-14b` `qwen/qwen3-32b-fp8` |
| Plugsky | `https://api.plugsky.com/v1` | 邮箱 | 500 req/day | `plugsky-micro` `plugsky-lite` |
| OVH AI Endpoints | `https://oai.endpoints.kepler.ai.cloud.ovh.net/v1` | 邮箱 | 2 RPM/IP（带 key 400 RPM） | `gpt-oss-120b` `Qwen2.5-VL-72B-Instruct` `Meta-Llama-3_3-70B-Instruct` `Qwen3.5-397B-A17B` |
| Routeway | `https://api.routeway.ai/v1` | 邮箱 | 200 req/day，5 RPM | `gemma-4-26b-a4b-it-*:free` |
| LLM.kiwi | `https://api.llm.kiwi/v1` | 邮箱 | 未公布 | `auto` `minimax-m3` `nemotron-3-ultra` |
| SEA-LION API | `https://api.sea-lion.ai/v1` | 邮箱 | 10 req/min | `aisingapore/Qwen-SEA-LION-v5-27B` `aisingapore/Llama-SEA-LION-v3.5-70B-R` |
| Agnes AI | `https://apihub.agnes-ai.com/v1` | 邮箱 | 30 RPM（视频 2 RPM） | `agnes-3.0-flash`(512K) `agnes-2.5-flash` |
| FreeInference | `https://freeinference.org/v1` | 邮箱 | 未公布，429 即限流 | `deepseek-v4-flash`(1M) `qwen3.6-35b` |
| OpenTyphoon | `https://api.opentyphoon.ai/v1` | 邮箱 | 5 req/s，200 RPM | `typhoon-v2.5-30b-a3b-instruct` |
| Z.AI (GLM) | `https://api.z.ai/api/paas/v4` | 邮箱 | ~1 req/s，Flash 档 1,000 req/day | `glm-4.7-flash` `glm-4.5-flash` `glm-4.6v-flash` |
| Kado | `https://api.kado.so/v1` | 邮箱 | 60 RPM，1,000 req/UTC day | `kado`（DeepSeek-V4.1-Flash-1017） `kado-overflow` |
| KRAFTON Raon | `https://raon-api.krafton.ai/v1` | 邮箱 | 控制台内显示 | `raon-1-mini` |
| Mixlayer | `https://models.mixlayer.ai/v1` | 邮箱 | 控制台内显示 | `qwen/qwen3.5-4b-free` |
| **BlockRun** | `https://blockrun.ai/free` | **无需账号/无 key** | 未公布 | `nvidia/nemotron-3-ultra-550b-a55b` `stepfun/step-5-preview` `thinkingmachines/inkling-2-small` |
| Merkium | `https://chat.merkium.nl` | 邮箱 | 30 RPM | `ceres-1.0-pro` `pluto-1.2-pro` |
| Logfare | `https://logfare.ai/register` | 邮箱 | 公允使用（未公布） | `logfare/auto` |
| NLP Cloud | `https://nlpcloud.com/` | 邮箱 | 极低吞吐，2 并发 | `granite-4.0-h-micro` `meta-llama/llama-3.3-70b-instruct` `ibm/granite-4-h-small` |
| Aion Labs | `https://api.aionlabs.ai/v1` | 需绑卡 | 20,000 tokens/day | `aion-labs/aion-3.5-mini` |
| Nous Portal | `https://inference-api.nousresearch.com/v1` | 需绑卡 | 标准限流 | `upstage/solar-mini-4-5:free` `tencent/hy4-flash:free` `qwen4-max:free` |

## 二、每日 / 每月自动重置（额度会回来，最适合做主池）

| 平台 | Base URL | 注册 | 重置周期与额度 | 免费模型 |
|---|---|---|---|---|
| **EdgeOne Makers** | `https://ai-gateway.edgeone.link/v1` | 邮箱 | 未公布 | `@makers/hy4` `@makers/hy4-flash` `@makers/hy3` `@makers/deepseek-flash` |
| AIHubMix | `https://aihubmix.com/v1` | 邮箱 | 100 req/day + 1M tokens/day，5 RPM | `coding-glm-5.3-free` `coding-glm-5.3-flash-free` `coding-minimax-m3-free` `xiaomi-mimo-v2.6-pro-free` |
| OpenRouter | `https://openrouter.ai/api/v1` | 邮箱 | 50 req/day（充 $10 → 1000），20 RPM | `google/gemma-4-31b-it:free` `nvidia/nemotron-3.5-super-vl:free` `stepfun/step-3.7-flash:free` `ling-3.2-flash:free` |
| Vercel AI Gateway | `https://ai-gateway.vercel.sh/v1` | 邮箱 | **$5/月** | `minimax/minimax-m3.1-flash` `nvidia/nemotron-3.5-lightning-free` `meta/llama-3.3-70b` |
| Requesty | `https://router.requesty.ai/v1` | 邮箱 | 200 req/day（新 org），20 RPM | `nvidia/nemotron-3.5-lightning-30b-a3b` `nvidia/nemotron-3.ultra-550b-a55b` |
| OrcaRouter | `https://api.orcarouter.ai/v1` | 邮箱 | 50 req/day（Hy4 preview 250/day） | `z-ai/glm-5.3-flash-free` `deepseek/deepseek-v4.1-flash-1214-free` `tencent/hy4-preview-free` |
| Kiosapi.id | `https://api.kiosapi.id/v1` | 邮箱 | 50 req/day，**07:00 WIB 重置** | `zai/glm-4.7-flash` `aisingapore/sea-lion-27b` |
| Inferbase | `https://api.inferbase.ai/v1` | 邮箱 | 100 req/day + $0.5/day，5,000 req/month | `openai-gpt-oss-120b` `deepseek-v4-flash` |
| Token Harbor | `https://tokenharbor.ai/v1` | 邮箱 | 滚动窗口重置，60 RPM / 1,800 h | `deepseek-v4.1-flash:free` `mimo-v2.6-flash:free` `th-rudder` |
| Zro (MoonMath) | `https://zro.moonmath.ai/v1` | 邮箱 | 每日重置（仅 Flash） | `deepseek-v4.1-flash` |
| Synap | `https://synap402.com/login` | 邮箱 | 100K tokens + 50 req/day | `Qwen3 Coder 30B` |
| AnyAPI | `https://dash.anyapi.ai/` | 邮箱 | 100K AnyTokens/day | `google/gemma-4-12b` `Qwen2.5-Coder-32B-Instruct:free` |
| NovAI | `https://aiapi-pro.com/register` | 邮箱 | 10 free calls/day，**00:00 UTC+8 重置**，5 RPM | `glm-4.6v-flash` `glm-4.1v-thinking-flash` |
| BeatAPI | `https://beatapi.io/dashboard/apikeys` | 邮箱 | 每日额度（可变） | `glm-5.3-flash-free` `deepseek-v4.1-flash-free` `hy4-flash-free` |
| Hanzo AI | `https://hanzo.ai/` | 邮箱 | 50 req/day | `hanzo/zen` `zen-coder` `zen-vl` |
| BazaarLink | `https://api.bazaarlink.ai/v1` | 邮箱 | 60 weighted units/day | `deepseek/deepseek-flash-free:free` `stealth/glyph-cluster:free` |
| Kiosapi / Inpherio | `https://inpherio.co.uk/v1` | 邮箱 | 20 calls/h/模型 | `qwen3.5:2b` `granite3.3:2b` `gemma4:e4b` |
| LLMTR | `https://llmtr.com/v1` | 邮箱 | 按模型日额度（如 200K tokens/day） | `nvidia/nemotron-3-ultra-550b-a55b` `evren/deepseek-v4.1-flash-tr` |
| SuperToken | `https://std.ai.id/v1` | 邮箱 | 用尽即 429 | `st/deepseek-v4.1-flash-free` `st/zai-org/GLM-5.3-Flash:FREE` `st/MiniMaxAI/MiniMax-M2.7:FREE` |
| EdgeOne / CLoD / Runcrate / dl.new / Inferaft / Inola / TensorNet / Heli / MegaNova / Poixe / AetherComputee / SimpleLLM / UncensoredLabs | 见下 | 邮箱 | 未公布到按日不等 | `deepseek-v4.1-flash` / `glm-5.3-flash` / `gemma-4-31b` 等 |
| Bytez | `https://api.bytez.com/models/v2/openai/v1` | 邮箱 | $1 / 每 4 周 | — |

### 上面一行展开的 Base URL
```
CLoD                https://api.clod.io/v1
Runcrate            https://api.runcrate.ai/v1
dl.new              https://api.dl.new/v1
Inferaft            https://inferaft.com/v1
Inola               https://api.inola.ai/v1/infer
TensorNet App       https://api.tensornet.app/v1
Heli                https://getheli.ru/v1
MegaNova            https://api.meganova.ai/v1
Poixe AI            https://api.poixe.com/v1
AetherComputee      https://api.aethercomputee.com/v1
SimpleLLM           https://api.simplellm.eu/v1
UncensoredLabs      https://uncensoredlabs.dev/v1
```

## 三、需要手机号 / 实名（国内优先）

| 平台 | Base URL | 注册 | 每日额度 | 免费模型 |
|---|---|---|---|---|
| **ModelScope 魔搭** | `https://api-inference.modelscope.cn/v1` | 手机 + 阿里云实名 | **200 魔粒/天（登录）+50（绑定）= 250**；每次调用 0.5~2 魔粒 | `Qwen/Qwen3.8-27B` `Qwen/Qwen3.8-Flash-Next` `Qwen/Qwen3.5-27B` `nex-agi/Nex-N2.5-Pro` `meituan-longcat/LongCat-Flash-Lite` `deepseek-v4-flash-0731` `stepfun-ai/Step-3.7-Flash` `MiniMax-M3` |
| **AMD Radeon Cloud** | `https://developer.amd.com.cn/radeon/api/v1` | 手机 | 每日 points，**00:00 UTC+8 重置**；20 RPM/账号、30 RPM/key、8 并发 | `GLM-5.3-Flash` `MiMo-V2.6-Flash` `Qwen3.8-Flash-Next` `DeepSeek-V4.1-Flash` `MiniCPM-V-4.7-35B-A3B` |
| **Moark (Gitee AI)** | `https://api.moark.com/v1` | 手机 | **100 calls/day/用户** | `deepseek-v4-flash-0731` `GLM-5.3-Flash` `qwen3.8-27b` |
| SenseNova 商汤 | `https://token.sensenova.cn/v1` | 手机 | 120,000 points/滚动 5 小时；1,200,000/周；Flash-Lite 池 60,000 | `sensenova-6.9-flash` `deepseek-flash` `glm-5.3` `sensenova-6.8-flash-lite` |
| **Zhipu BigModel 智谱** | `https://open.bigmodel.cn/api/paas/v4` | 手机 | 免费 Flash 模型低并发（GLM-4.7-Flash 约 1 并发） | `glm-4.7-flash` `glm-4.5-flash` `glm-4-flash-250414` `glm-4.6v-flash` `glm-4v-flash` |
| SiliconFlow 硅基流动 | `https://api.siliconflow.cn/v1` | 手机 + 实名 | 部分小模型 0 元永久免费；新用户 $1/16元券（活动至 2026-12-31） | `Qwen/Qwen2.5-7B-Instruct` `Qwen/Qwen3.5-4B` `THUDM/GLM-4-9B-0414` `THUDM/GLM-Z1-9B-0414` `XingChenAGI/Xing4.0-29B` |
| NVIDIA NIM | `https://integrate.api.nvidia.com/v1` | 手机 | ~40 RPM，额度未公布 | `z-ai/glm-5.3-flash` `nvidia/nemotron-3.5-lightning` `nvidia/mistral-large-4-1t-a52b` `google/gemma-3-12b-it` |
| Munito AI | `https://api.munito.ai/inference/v1` | 手机 | 每日免费额度（未公布） | `deepseek-ai/deepseek-v4.1-flash-1214` `gemma-4-12b` |
| Gonka Broker | `https://proxy.gonkabroker.com/v1` | 手机 | SMS 验证后每月赠 token | `zai-org/GLM-5.3-Flash` `deepseek-ai/DeepSeek-V4-Flash-0731` |
| iFlytek 讯飞 | `https://spark-api-open.xf-yun.com/v1` | 手机 | 未公布 | `lite` |
| Volcengine Ark 火山 | `https://ark.cn-beijing.volces.com/api/v3` | 手机 | 500K tokens/模型（一次性，90 天） | `doubao-seed-2-1-pro-260915` `doubao-seed-2-1-turbo-260628` |

## 四、一次性试用（补长尾，不占日常池）

`Baseten` `https://inference.baseten.co/v1`｜`Jina AI` `https://api.jina.ai/v1`｜`BF16` `https://api.bf16.ai/v1`｜`Infercom` `https://api.infercom.ai/v1`｜`Liquid AI` `https://api.liquid.ai/openai/v1`｜`VLM Run` `https://gateway.vlm.run/v1/openai`｜`Arka` `https://api.builditomi.com/v1`｜`AMD Token Lab` `https://api.tokenlab.amd.com/v1`｜`Regolo.ai` `https://api.regolo.ai/v1`（30 天 1M tokens/day）｜`Fireworks AI` `https://api.fireworks.ai/inference/v1`｜`Voyage AI` `https://api.voyageai.com/v1`｜`Hackrouter` `https://api.hackrouter.ai/v1`｜`DropRouter` `https://droprouter.com/v1`｜`Qwen 阿里云` `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`｜`Architect Inference` `https://router.inference.ai.exchange/v1`｜`Public AI` `https://api.publicai.co/v1`｜`Dahl Inference` `https://inference.dahl.global/v1`（100M tokens）｜`Coze` `https://api.coze.com/v1`｜`HPC-AI` `https://api.hpc-ai.com/inference/v1`｜`Scaleway` `https://api.scaleway.ai/v1`｜`Cerebras` `https://api.cerebras.ai/v1`｜`Tencent TokenHub` `https://tokenhub-intl.tencentcloudmaas.com/v1`｜`Anthropic 兼容`：`FreeInference` `Logfare` `Munito` `Gonka` `Moark` `OpenRouter` `AIHubMix` `Requesty` `Token Harbor` `Nous Portal` `AxForge` `Wallaby` `Sail Research`

## 五、Anthropic 兼容（Claude Code 可直连）

`OpenRouter`｜`Requesty`｜`Token Harbor`｜`AIHubMix`｜`Logfare`｜`FreeInference`｜`Munito AI`｜`Gonka Broker`｜`Moark`｜`Nous Portal`｜`Wallaby`｜`Sail Research`｜`AxForge`｜`Free-LLM Router`（本地聚合，前述全部免费 key 汇总到一个端点）

## 六、按「每日额度绝对值」排序（最值得先拉）

1. **ModelScope** — 250 魔粒/天 ≈ 125~500 次调用/天，国内直连、21 个模型
2. **Vaaya** — 200,000 tokens/天
3. **Cloudflare Workers AI** — 10,000 neurons/天
4. **AIHubMix** — 100 req/day + 1M tokens/day
5. **Groq** — 100 req/day + 200K tokens/day
6. **Moark** — 100 calls/天
7. **Inferbase** — 100 req/day + $0.5/day
8. **NovAI** — 10 calls/day 但按 UTC+8 整点重置，模型含 glm-4.6v-flash
9. **Kado / Routeway / Plugsky** — 1,000 / 200 / 500 req/day
10. **OpenRouter** — 50 req/day，充 $10 变 1,000/day

## 七、数据可信度与时效

- 两份清单互相独立且都标注了核验日期：RitOnchain 2026-12-10（89 家）、nejib1 2026-12-28（101 家，每日重生成）
- 免费额度**每周都可能变**：已知 CheapLLM / OakLM / Novita / Cerebrium / Upstage / Friendli / NLP Cloud 等的免费额度在最近一周内终止（见 [graveyard.md](https://github.com/RitOnchain/awesome-free-ai-apis/blob/master/changelog/graveyard.md)）
- 要程序化消费，用 `https://free-llm.com/catalog.json`（字段：`base_url` `category` `signup_requirement` `rate_limit` `daily_limit` `credits` `verified` `models[]`），别硬编码本文档
