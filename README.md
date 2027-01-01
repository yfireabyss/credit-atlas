# Credit Atlas 0.3.0 — Atlas Gateway

Node.js（24）+ TypeScript 单栈：**中转网关 + 账号/模型/积分控制台**。单端口 3100 同时提供前端与 API，数据落 SQLite（`data/atlas.sqlite`），**无 MySQL、无 Python、无 MCP、无 Ollama**。

## 快速开始

```bash
npm install
npm run build
node dist/cli.js install      # 初始化 SQLite、种子管理员、内置 Wiki
node dist/cli.js start        # 监听 127.0.0.1:3100（HOST/PORT 可配）
```

首次登录用环境变量 `ADMIN_USER` / `ADMIN_PASS`（默认 admin / change-me-please，请立刻改）。

## 架构（一图）

```
:3100  唯一端口
 ├─ /           新前端（前端重置为原生 ES module，监控大屏/封堵/模型/用户积分/Wiki/接入点）
 ├─ /api/*      控制面：认证、用户（superadmin/admin/user）、积分、封堵、模型目录与倍率、Wiki、监控
 ├─ /v1/*       OpenAI 兼容网关（/v1、/v1/models、/v1/chat/completions）+ Anthropic Messages 入口
 └─ 数据：SQLite（node:sqlite WAL）—— users / auth_sessions / credits_detail / traffic_blocks /
           model_rates / wiki_pages / requests / state_entries / account_state
```

- 上游模型通过 `data/platform.json` 的 `models.entries`（模型目录 + 各平台绑定）与
  `settings.upstreamBaseUrl`（OpenAI 兼容上游）接入；用户侧 **只暴露模型，不暴露供应商**。
- 模型倍率：`POST /api/rates` 写入 `model_rates`（支持按模型全局与按用户覆盖），`/v1/models` 返回 `credit_multiplier`。

## 三级用户体系与文档级别

| 角色 | 权限 |
|---|---|
| **superadmin** | 全部：建/删管理员、任意用户积分、系统设置、可看/可编辑所有 Wiki |
| **admin** | 只管自己名下用户（`parent_admin`）：充值/扣减积分、查看流水、封堵；看 admin 级 Wiki |
| **user** | 自己的余额/流水/Key；看 public 级 Wiki |

Wiki 表 `wiki_pages`：`visibility` ∈ `public`（所有用户）/ `admin`（管理员及以上）/ `superadmin`（仅超管）。越级访问 403。

## 封堵（对终端请求的实时管控）

`traffic_blocks` 支持三种粒度，网关入口检查，命中立刻 403：

| scope | 效果 | 错误码 |
|---|---|---|
| `user` | 禁用该用户所有请求 | `user_suspended` |
| `user_model` | 禁用该用户 × 某模型 | `model_forbidden_for_user` |
| `user_provider` | 禁用该用户 × 某供应商 | `provider_forbidden_for_user` |

`until_ms=0` 为永久，否则到期自动失效。API：`GET/POST /api/blocks`、`DELETE /api/blocks/:id`。

## 网关 /v1 协议面

- `GET /v1`：服务名（`Atlas Gateway`，`BRAND_NAME` 可改）与支持的协议清单
- `GET /v1/health`、`GET /v1/models`（带 `credit_multiplier`、`context_length`）
- `POST /v1/chat/completions`（OpenAI Chat Completions，SSE 透传）
- `POST /v1/responses`、`POST /v1/messages`、`POST /v1/messages/count_tokens`、`POST /v1/search`、`/v1/audio/*` 预留入口
- 鉴权：虚拟 Key `cp_...`（`Authorization: Bearer` 或 `x-api-key`），只存 SHA-256；失败 401 `invalid_api_key`
- 错误码：`402 insufficient_credits`（积分不足）、`403 user_suspended` / `model_forbidden_for_user`、`404 model_not_found`、`503 upstream_not_configured`

## CLI（替代旧 .sh 脚本）

```text
credit-atlas install      初始化（目录、SQLite、种子管理员、Wiki）
credit-atlas start        启动（--port --host）
credit-atlas status       运行状态
credit-atlas doctor       环境自检
credit-atlas gen-manifest 源码指纹
credit-atlas guard        守卫
credit-atlas migrate      数据迁移入口（MySQL → SQLite）
credit-atlas dsh-host     DSH 插件宿主管理
```

## 文档

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)：0.3.0 架构（Node 单栈、SQLite、用户体系、封堵、倍率、网关）
- [docs/API.md](docs/API.md)：HTTP API
- [docs/UPDATE.md](docs/UPDATE.md)：安装与更新
- [docs/OPERATIONS.md](docs/OPERATIONS.md)：运维与排障
- [docs/TESTING.md](docs/TESTING.md)：测试
- [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md)：0.3.0 迁移验收对照（逐项结果与已知未完成）

## 版本

- `VERSION` = `0.3.0`；发布版本号只在此文件。
- 数据库：`data/atlas.sqlite`；备份直接复制该文件（WAL 下建议先 `PRAGMA wal_checkpoint`）。
- **旧 0.2.x 的 Python 后端、MySQL 依赖、MCP（`ak_` 管理 Key）与旧前端已于 0.3.0 移除**。
