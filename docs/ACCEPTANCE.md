# 0.3.0 迁移验收清单（逐项对照方案）

> 环境：Node v24.24.0；`npm run build` → `node dist/cli.js guard`（23 项测试全过）。

## 逐项验收

| # | 方案验收项 | 结果 | 证据 |
|---|---|---|---|
| 1 | 首屏监控大屏：在线用户/并发/QPS/token/s，按用户/模型/供应商下钻 | ✅ | 前端 `#/dashboard`（5s 刷新）；`GET /api/monitor/summary` 返回 `onlineUsers/usersTotal/inFlight/requests24h/totalRequests/qps/tokensPerSec/perUser/perModel/perProvider`；单测「监控 summary 字段完整」 |
| 2 | 封堵 user / user×model / user×provider 立即 403、到期恢复、解封生效 | ✅ | `traffic_blocks`；网关 `blockCheck` → `user_suspended`/`model_forbidden_for_user`/`provider_forbidden_for_user`；测试「封堵命中返回 403」「封堵：user / user_model / user_provider 生效与到期恢复」「封堵：user_provider 命中 403；过期封堵不生效」 |
| 3 | 模型暴露/收起即时反映 `/v1/models`；`credit_multiplier` 按用户生效；用户侧无供应商名 | ✅ | `exposedCatalog` + `effectiveMultiplier`；测试「模型暴露与倍率」（exposed 过滤、用户级倍率 1.5 vs 1、`provider` 字段不出现） |
| 4 | 三级权限：admin 越权 403；superadmin 全通；user 只读自己 | ✅ | `canManage`；测试「权限：admin 不能管理不属于自己的用户…」 |
| 5 | Wiki 三级目录按角色隔离，越级 403 | ✅ | `wiki_pages.visibility`；测试「Wiki 分级可见…」 |
| 6 | `/v1` 品牌名 + 协议清单；OpenAI/Anthropic/Responses 通（mock 上游） | ✅ | `GET /v1` → `{service:'Atlas Gateway', protocols:[...]}`；测试「服务信息 /v1 …」「协议面：/v1/responses 与 /v1/messages 经 mock 上游可通」 |
| 7 | 无 `/mcp`、无 `ak_` 管理 Key、无 Ollama 路由 | ✅ | 测试「路由面：无 /mcp、无 Ollama、无 ak_ 管理 Key」；`POST /mcp`→404、`POST /v1/ollama`→404；guard 命令扫描源码 |
| 8 | DSH 市场只显模型接入类；装 `dsh-opencode-go` 成功；非模型类不可见不可装 | ✅ | `src/dsh-market.ts` 筛选 + 安装二次校验（`not_a_model_provider_plugin` 400）；实测 `credit-atlas dsh-host install dsh-opencode-go` → `{"ok":true}`；`market.test.ts` |
| 9 | 单端口 3100：源码仅一处 `listen`，默认端口 3100 | ✅ | 测试「单端口：源码仅一处 listen，默认 3100」 |
| 10 | 单容器 / 本机进程 `/health` ok；SQLite 表齐（9 张） | ✅ | `curl /health` → `{"ok":true,"version":"0.3.0","db":"sqlite"}`；`initSchema()` 建表 |
| 11 | CLI 子命令可用 | ✅ | `install/start/stop/status/doctor/update/upgrade/gen-manifest/guard/migrate/dsh-host`；实测 `doctor`/`guard`/`dsh-host` |
| 12 | `npm pack` → `npm i -g` 能起 | ✅ | `npm pack` 产 `credit-atlas-0.3.0.tgz`（75.8 kB）；临时目录安装后 `credit-atlas --version` = 0.3.0，`credit-atlas start` 起服务 `/health` 200 |
| 13 | 200 并发压测 0 错 | ✅ | mock 上游压测：`{"concurrency":200,"ok":200,"fail":0,"elapsedMs":331,"upstreamHits":200,"requestsRows":200}` |
| 14 | MySQL→SQLite 迁移 | ✅ | 容器网络内实测：`{"ok":true,"migrated":{"account_state":6,"state_entries":0,"auth_sessions":121,...}}` |
| 15 | `VERSION=0.3.0`；README/docs 与代码一致 | ✅ | `VERSION=0.3.0`；README、docs/ARCHITECTURE、API、OPERATIONS、TESTING、UPDATE、AGENTS、CONTRIBUTING、SECURITY 已重写；CHANGELOG `[0.3.0]`；tag 尚未推送（见下） |
| 16 | 旧 Python 代码/旧前端/旧脚本清理 | ✅ | `backend_py/`、`plugins/`、`scripts/`、`marketplace/`、`deploy/`、`lib/`、`release-src/`、旧前端文件已删 |

## 已知未完成（如实标注）

- **内嵌 DSH 宿主**：✅ 已实现——`src/dsh-runtime.ts` 用 `@deepseek-ai/dsh/profile-boot` 在**同进程内**启动 `dsh-base` profile，提供 `ctx.get('llm')`（`listProviders()`）、`pluginManager`、`settings`；实测启动日志 `[credit-atlas] DSH 运行时就绪：2 个供应商`，仅监听 3128 一个端口（无额外端口）。`@deepseek-ai/dsh` 作为可选 peer 依赖（未安装时状态 `unavailable`，主服务照常）。
- **tag `v0.3.0` 未推送**：工作分支为 `dsh-plugin-compat`（远端无 `release` 分支），按分支规约未在非 release 分支打 tag。
- **已接入**：`/v1/chat/completions` 直连内嵌 DSH `ctx.llm.stream()`（`src/dsh-relay.ts`）；`/v1/models` 合并运行时模型。6 项 DSH 直连测试通过（转换/流式/非流式/计费/封堵/402/400）。真实 workbuddy 插件在嵌入 profile 装载成功（25 个模型，实调命中上游返回 429 限流，证明链路打通）。
- 旧站 0.2.x 中未重建到 Node 的功能（账号池 CRUD/轮换/签到、DSH 兼容层等）不包含在 0.3.0；供应商协议适配方向为交给 DSH 插件生态。

## 模型对外声明（补完）
- 自动挡：`POST /api/public-models/auto` 一键声明全部 DSH 上游模型；同 id 多 provider 合并为候选链；可在模型管理页删除/取消。
- 自定义：对外 ID/显示名可改；一个对外模型可挂多个内部候选（provider+model_id），顺序可调。
- 故障转移：`/v1/chat/completions` 按候选顺序尝试，未输出前失败自动换下一个，全部失败返回 `503 模型暂时无法使用（model_unavailable）`；测试 32/32 通过。
