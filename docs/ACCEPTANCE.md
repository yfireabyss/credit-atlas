# 0.3.0 验收对照（与当前代码一致）

> 环境：Node v24.24.0；`npm run build` → `node dist/cli.js guard`（35 项测试全过）。

## 逐项验收

| # | 验收项 | 结果 | 证据 |
|---|---|---|---|
| 1 | 监控大屏：在线用户/在途并发/QPS/token/s，按用户/模型/供应商分布 | ✅ | `#/dashboard`（5s 刷新）；`GET /api/monitor/summary` |
| 2 | 封堵 user / user×model / user×provider 立即 403、到期恢复、解封生效 | ✅ | `traffic_blocks` + `blockCheck`；gateway/acceptance 测试 |
| 3 | 模型 exposed 控制 `/v1/models`；`credit_multiplier` 按用户生效；用户侧无供应商字段 | ✅ | acceptance/dsh-relay 测试；`/api/models` 与 `/v1/models` 均去掉 provider/upstreamModel |
| 4 | 三级权限：admin 越权 403；superadmin 全通；user 只读自己 | ✅ | `canManage`；acceptance 测试 |
| 5 | Wiki 三级可见、越级 403 | ✅ | `wiki_pages.visibility`；acceptance 测试 |
| 6 | `/v1` 品牌名 + 协议清单；responses/messages 经 mock 上游可通 | ✅ | gateway/acceptance 测试；`/v1/chat/completions` 直连 DSH `llm.stream`（见下） |
| 7 | 无 `/mcp`、无 `ak_` 管理 Key、无 Ollama 路由 | ✅ | acceptance 测试 + guard 源码扫描 |
| 8 | DSH 市场只显模型接入类；安装二次校验 | ✅ | `src/dsh-market.ts`；`market.test.ts` |
| 9 | 单端口 3100（源码仅一处 `listen`） | ✅ | acceptance 测试 |
| 10 | `/health` ok；SQLite 表齐（13 张） | ✅ | `initSchema()`：users / auth_sessions / credits_detail / traffic_blocks / model_rates / wiki_pages / dsh_model_exposure / public_models / public_model_routes / inhouse_plugins / requests / state_entries / account_state |
| 11 | CLI 子命令可用 | ✅ | `install/start/stop/status/doctor/update/upgrade/gen-manifest/guard/migrate/dsh-host{list,install,remove}` |
| 12 | `npm pack` → 安装后可启动 | ✅ | 0.3.0 包可 `npm pack`，安装后 `credit-atlas --version` = 0.3.0，`/health` 200 |
| 13 | 200 并发压测 0 错 | ✅ | mock 上游：`{"concurrency":200,"ok":200,"fail":0,"elapsedMs":331,"upstreamHits":200,"requestsRows":200}` |
| 14 | MySQL→SQLite 迁移 | ✅ | 实测：`account_state 6 / auth_sessions 121` 等迁移成功 |
| 15 | 文档与代码一致 | ✅ | README、ARCHITECTURE、API、OPERATIONS、TESTING、UPDATE、PLUGIN_DEV、AGENTS、CONTRIBUTING、SECURITY 已按 35 项测试与当前路由审核更新 |
| 16 | 旧 Python 代码/旧前端/旧脚本清理 | ✅ | `backend_py/`、旧 `plugins/`（Python 版）、`scripts/`、`marketplace/` 等已删；`plugins/` 现为自研插件目录（仅规范 README，暂无插件） |
| 17 | `/v1/chat/completions` 直连 DSH `llm.stream`（SSE + 非流式 + 扣费 + 封堵/402） | ✅ | `src/dsh-relay.ts`；`dsh-relay.test.ts` 7 项；真实 workbuddy 插件在嵌入 profile 可列 25 模型并命中上游 |
| 18 | 模型对外声明选择（DSH 模型默认不声明；声明后才可列/可调） | ✅ | `dsh_model_exposure`；`dsh-relay.test.ts`「模型对外声明选择」 |
| 19 | 对外声明模型自定义名 + 多候选故障转移 + 自动挡 | ✅ | `public_models`/`public_model_routes`；`public-models.test.ts` 2 项 |
| 20 | 两套插件管理器（DSH 兼容 + 自研）与两个顶级栏目 | ✅ | `inhouse-plugins.test.ts` 3 项；页面 `#/dsh-plugins`、`#/inhouse-plugins` |

## 已知限制（如实标注）

- **内嵌 DSH 运行时为可选**：需 `@deepseek-ai/dsh`（peer 可选依赖）；未安装时相关接口返回 `unavailable`，主服务不受影响。
- **DSH 模型插件的真实调用依赖其上游凭据/额度**；测试用 mock llm 验收，真实 workbuddy 链路可到上游（曾在限流 429 下验证）。
- **多模态图片输入**：`/v1/chat/completions` 直连 DSH 时不支持 `image_url`（返回 400 `unsupported_content`）。
- **`tool_choice`** 不生效（透传 tools 定义，由 DSH 适配器处理）。
- **`/v1/messages/count_tokens` 与 `/v1/audio/*` 未实现**（404）。
- **旧站 0.2.x 的账号池管理/轮换/签到/供应商协议** 不在 0.3.0（供应商适配交给 DSH 插件生态；账号池能力未重建）。
- **自研插件目录暂无内置插件**（`plugins/` 仅规范 README）；每个未来自研插件必须带 `README.md` 说明书（`docs/PLUGIN_DEV.md`）。
- **发布 tag**：0.3.0 已按发版流程在主分支合入并发布（v0.3.0）。
