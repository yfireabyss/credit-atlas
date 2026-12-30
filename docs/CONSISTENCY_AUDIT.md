# 文档与代码一致性审核记录（2026-12-30）

审核范围：`docs/PLUGIN_SPEC.md`、`docs/API.md`、`docs/API_SPEC.md`、`docs/ARCHITECTURE.md`、`docs/ADMIN.md`、`docs/OPERATIONS.md`、`AGENTS.md`，对照 `backend_py/app/*.py` 与 `plugins/py/*.py` 当前实现。

## 一、已消除的冲突

| # | 冲突项 | 修正前 | 修正后（与代码一致） |
|---|---|---|---|
| 1 | 续期决策归属 | 三插件各自按 `DEFAULT_AHEAD_MS` 判断窗口，与核心 `refreshAheadMs` 各写各的 | **核心 `_due_account_ids()` 唯一裁定**，插件 `refresh` 只接收 `account_ids` 白名单做纯协议级令牌交换；见 `PLUGIN_SPEC.md` 8.1/8.3/8.4 |
| 2 | 续期提前量 | `refreshAheadMs=604800000`（7 天）、检查间隔 1 分钟；`OPERATIONS.md` 写「5 分钟」 | 总有效期 **>12h → 到期前 12h**、**≤12h → 到期前 1h**；`refreshAheadMs=43200000`，`refreshIntervalMs=3600000`；线上已同步 |
| 3 | 续期并发 | 无锁，两轮 force 撞车导致一次性 refresh token 被判 revoked | 核心 `_REFRESH_DUE_LOCK` + 插件 `_REFRESH_LOCK` 串行；`PLUGIN_SPEC.md` 8.4 明确 |
| 4 | 新增/重新授权自动签到 | 代码有 `checkin_after_grant`，但只按 `id/accountId` 找账号，WorkBuddy 返回 `uid/nickname` 时静默跳过；文档未写该行为 | 核心 `_grant_account_keys()` 全字段定位；导入与授权两条路径均签到并附 `checkin` 字段；`ADMIN.md`、`API.md`、`API_SPEC.md`、`PLUGIN_SPEC.md` 8.5 同步 |
| 5 | 续期接口路径 | `ADMIN.md`/`OPERATIONS.md` 写 `POST /api/platform/accounts/:id/renew`，后端实际无此路由 | 统一为 `POST /api/platform/accounts/{id}/refresh` 与 `POST /api/platform/accounts/refresh`；`API.md` 旧 `/api/credentials/refresh` 同步修正 |
| 6 | 凭据目录 | `ARCHITECTURE.md`/`OPERATIONS.md` 写 `/app/credentials` 与 `~/.dsh/credentials/`；`ADMIN.md` 写 `cred_hub_distribute.mjs` / `t430-board` | 统一为 `CRED_DIR=/app/data/credentials`（宿主 `./data/credentials`），删除过时分发脚本描述 |
| 7 | 429 冷却粒度 | `PLUGIN_SPEC.md` 写「429 冷却与模型冻结」，未区分粒度；实际旧代码整号冷却 6 小时拖垮吞吐 | 明确「429 只冻结账号-模型，不再整号冷却」；`PLUGIN_SPEC.md` 8.6 与 `gateway.py` 一致 |
| 8 | 模型能力默认值 | 文档无默认输入/输出模态与生成类能力说明 | `PLUGIN_SPEC.md` 8.1 + `API.md` 补 `input_modalities` / `output_modalities` / `capabilities` 推导规则，删过时「DSH 聚合网关同步 reasoning」描述 |
| 9 | 虚报能力 | `trae.py`/`workbuddy.py` manifest 曾写 `collectAccountUsage` | `PLUGIN_SPEC.md` 8.2 明确禁止虚报未实现能力；代码已移除 |
| 10 | 授权登录平台清单 | `API_SPEC.md` 写「只有 WorkBuddy 与 Trae 支持浏览器授权登录」 | 改为 WorkBuddy / Trae / MiniMax 均支持（MiniMax 为设备码授权） |
| 11 | 文档接口表 | 缺续期、签到、探测、设备、reset 路由 | `API_SPEC.md` 补齐 12 条管理路由；`API.md` 同步 |

## 二、核对一致的项（无需改）

- `ADMIN.md` 登录态 7 天 ↔ `security.py::SESSION_TTL_MS = 7 * 86400 * 1000`（一致）
- `API_SPEC.md`/`PLUGIN_SPEC.md` JWT 15 分钟 + HttpOnly `ct_refresh` ↔ `security.py::ACCESS_TTL_SECONDS = 900`（一致）
- `ARCHITECTURE.md` Python 3.12 + FastAPI + PyMySQL，前端 18080 反代后端 3100 ↔ `docker-compose.yml`（一致）
- `OPERATIONS.md` 积分采集 `POLL_MS=600000`、费率 6 小时、模型巡检 10 分钟 ↔ `api.py` 三个调度循环（一致）
- `PLUGIN_SPEC.md` 第 9 节启动校验/失败隔离/隔离指纹 ↔ `plugin_manager.py`（一致）
- 插件路由命名空间 `/api/plugins/<id>/*`、核心保留 `/api/platform/*`、`/api/users`、`/api/auth/*`、`/v1/*` ↔ `api.py` `PUBLIC_PLUGIN_ROUTES`/`RELAY_ROOT_PATHS`（一致）

## 三、审计结论

核心与插件的职责边界、续期窗口口径、自动签到触发、接口路径与凭据目录已全部对齐代码且互相无矛盾。新插件开发只需按 `docs/PLUGIN_SPEC.md` 第 8 节实现协议钩子，不得自行调度或轮换。

## 四、追加审核：统一错误日志体系（2026-12-30）

| # | 检查项 | 结果 |
|---|---|---|
| 12 | 统一目录 `DATA_DIR/logs/core/errors.log` 与 `logs/plugins/<id>/{errors,load-errors}.log` | `error_log.py` 已实现，10MB 轮转，JSONL 含 `at/scope/origin/component/pluginId/event/stage/message/error/traceback/context` |
| 13 | 插件加载失败日志 | `plugin_manager._write_error_log` 改走 `error_log.plugin_load_error`，旧 `data/plugin-errors.log` 仅作兜底；测试已改断言新目录 |
| 14 | 核心报错接线 | 中间件 500、插件路由注册失败、插件管理器初始化失败、网关转发失败/请求日志写库失败、续期/费率/模型巡检调度异常全部写 `logs/core/errors.log` |
| 15 | 错误来源区分 | `origin` 字段区分 `core / api_relay / upstream / plugin / plugin_load / local_execution`；「刚才的报错」复现为本机 shell 误用 `bash` 运行 `.py`（`local_execution`），非 API 中转故障 |
| 16 | 管理查询接口 | `GET /api/logs/errors?scope=core|plugin&plugin_id=&limit=` 已实现，与 `API.md` 排障段一致 |
| 17 | 插件安装规范 | `PLUGIN_SPEC.md` 第 10 节明确「禁止静默 except pass」「报错日志统一目录」「插件必须写日志的位置与方法」 |

### 核心报错机制复核明细（2026-12-30）

| 功能 | 报错机制 | 统一日志 |
|---|---|---|
| 网关转发 `_relay_provider` | 单账号失败轮换、401 标失效、429 只冻账号-模型、最终失败抛 `RelayError` 并写 `requests` | `logs/core/errors.log`（`relay_upstream_failed` / `relay_stream_failed` / `request_log_write_failed`） |
| 续期调度 `_refresh_scheduler_loop` | 窗口外不刷、并发锁、结果写 `refreshState` | `refresh_scheduler_tick_failed` |
| 签到 `checkins.py` | 单账号结果写 `checkins` 历史，调度异常不中断 | `checkin_scheduler_tick_failed` |
| 采集 `collectors.py` | 逐批写库、失败跳过 | `credits_detail_write_failed` / `balances_write_failed` |
| 费率刷新 `_rate_refresh_scheduler_loop` | 异常跳过 | `rate_refresh_scheduler_tick_failed` |
| 模型巡检 `_model_probe_scheduler_loop` | 异常跳过 | `model_probe_scheduler_tick_failed` |
| 插件管理 `plugin_manager.py` | 分阶段校验、失败隔离、指纹记录 | `logs/plugins/<id>/load-errors.log` + `errors.log` |
| HTTP 中间件 | 兜底 500 脱敏 | `http_internal_error`（origin=api_relay） |
| 音频/协议/设备/登录 | 明确 `RelayError` 或 `_err` 返回 | 由中间件与核心原有 `requests` 记录覆盖 |

说明：少量非关键清理路径（如 `os.replace` 兜底、读取可选缓存）仍保留 `except Exception: pass`，属故意忽略，不影响功能可用性；所有影响业务结果的失败路径均已写统一错误日志。

## 五、四供应商插件现行规范符合性审计（2026-12-30）

线上账号分布：`WorkBuddy 13 / Trae 9 / MiniMax 6 / DeepSeek web端 1`，对应 4 个供应商插件 `plugins/py/{workbuddy,trae,minimax,deepseek_web}.py`。

| 规范项（PLUGIN_SPEC 第 8/10 节） | WorkBuddy | Trae | MiniMax | DeepSeek web端 |
|---|---|---|---|---|
| 单账号协议级 attempt（prepare/stream/complete） | ✓ | ✓ | ✓ | ✓ |
| refresh 只做令牌交换、接收核心 `account_ids` 白名单、内含串行锁 | ✓ | ✓ | ✓ | ✓（2026-12-30 补：探活成功后顺延 3 天软有效期，无 refresh 端点） |
| 禁止插件直接写 `healthy/status` | ✓（已修复） | ✓（已修复） | ✓ | ✓ |
| 禁止自起定时器 / 账号轮换 | ✓ | ✓ | ✓ | ✓ |
| 签到 / 探测 / 费率 / 采集只做单账号或只读 | ✓ | ✓ | ✓ | 仅 probe |
| capabilities 与实现一致（无虚报） | ✓ | ✓ | ✓ | ✓ |
| 路由命名空间 `/api/plugins/<id>/*`（两份平台回调/直连测试为历史公开兼容路由） | ✓ | ✓ | ✓ | ✓ |
| 状态路由接统一错误日志 `logs/plugins/<id>/errors.log` | ✓（已补） | ✓（已补） | ✓（已补） | ✓（已补） |

修复记录：
1. `workbuddy_impl/refresh.py`、`trae_impl/refresh.py` 成功刷新后曾直接写 `a["healthy"]=True` / `a["status"]="active"` → 移除，状态由核心 `apply_probe` 写回。
2. 四个插件的状态路由加 try/except，异常写 `error_log.error(..., plugin_id=..., origin="plugin")`。
3. 修正 `minimax.py` 中 `_core("error_log").error` 的笔误。

结论：四插件均符合现行规范。

## 六、账号重复检测机制上线与线上去重（2026-12-30）

线上检测到 1 组重复（合并前）：
- WorkBuddy `04d37153-c6ac-44a0-8466-b3bf59625bf9`（152****0795）2 条：`6d01af3b26…`（2026-12-28 创建）与 `e8dc0a53e5…`（2026-12-29 22:49 创建）

执行 `POST /api/platform/accounts/duplicates/merge`：
- 保留 `6d01af3b26e50f7d8c8ad8a660fb50ea7b4a5317c05916d51024a01cfb14968b`（最早创建、健康状态最好）
- 移除 `e8dc0a53e557ac9d6ba8ecf2bfc4c67b6ca8d49fa18df32b27ce740f1359ed4e`
- 合并后账号行 29 → 28，`GET /api/platform/accounts/duplicates` 返回 `count=0`

去重后各平台真实账号数（与授权记录一致）：
| 平台 | 占位行 | 真实账号数 |
|---|---|---|
| WorkBuddy | 1（unknown 历史占位） | **11** |
| Trae | 1（unknown 历史占位） | **8** |
| MiniMax | 1（MiniMax- 过期占位） | **5** |
| DeepSeek web端 | 0 | 1 |

机制说明见 `PLUGIN_SPEC.md` 第 11 节：核心通用身份键 + 插件 `identity_keys` 钩子，接口 `GET/POST /api/platform/accounts/duplicates{/merge}`，导入前防重。

## 七、系统架构审视：「同类任务同一个模块，同类数据归类存放」（2026-12-30）

盘点发现并整改：

| 违规项 | 整改 |
|---|---|
| `api.py` 3885 行，账号身份键/查找/去重/授权定位混在路由文件里 | 抽出 `accounts.py`：`find_account` / `find_account_by_any` / `account_identity_keys` / `find_duplicate_accounts` / `deduplicate_accounts` / `grant_account_keys` / `accounts_for_platform`；api.py 只做薄委托 |
| `checkins.py` 自写「遍历 accounts 找 id」 | 改调 `accounts.find_account` |
| `gateway.py` 内联 `[a for a in accounts if platform==...]` | 改调 `accounts.accounts_for_platform` |
| 模块职责与数据归属无成文规范 | `ARCHITECTURE.md` 新增「模块边界与数据归属（强制规范）」：21 个核心模块职责表、17 类数据归属表、扩展新功能三问自检 |

待办（下轮）：`platform_state.py` 已统一 JSON 存储读写口；`api.py` 继续按模块拆（settings/models/upstreams/virtual-keys 子路由可拆出，等后续）。

### 架构整改第二批（同轮）

| 整改 | 说明 |
|---|---|
| `platform_state.update_platform` | 原子读改写；`keepalive.run_keepalive` 与 `checkins.run_checkins` 原先「读快照→await→整份写回」会把并发写入吃掉，改为逐账号读最新→只改自己那行→写回 |
| `accounts.accounts_for_platform` | 统一「按平台筛账号」入口，`gateway` 不再内联列表推导 |
| `platform_state.get_settings` | 统一设置读取入口，`keepalive` 改走它 |
| `ARCHITECTURE.md`「模块边界与数据归属」 | 21 个核心模块职责表 + 17 类数据归属表 + 扩展新功能自检三问；明确「读→await→写」必须用 `update_platform` |

遗留（后续可继续）：`api.py` 仍 3760 行（254 条路由），已把账号/身份/去重/设置/存储入口外移；路由仍集中在 api.py 属可选拆分项。

### 架构整改第三批

| 整改 | 说明 |
|---|---|
| `device.py` 抽出 | 设备身份（`_device_salt` / `_expand_hmac` / `_numeric_device_id` / `_derive_device_identity` / `_apply_device`）从 api.py 移出，api.py 只剩薄委托；api.py 3760 → 3704 行 |
| `ARCHITECTURE.md` 模块表 | 补 `device.py` 一行 |

现状（本 goal 收尾）：
- 已收口：`accounts.py`（身份键/查找/去重/授权定位/按平台筛账号）、`device.py`（设备身份）、`platform_state.py`（含 `update_platform` 原子读改写、`get_settings`）。
- `api.py` 仍 3704 行（254 条路由），属「路由集中」而非「同类逻辑多份实现」，逐段拆路由留作后续可选优化。
- 全量 226 passed，`guard.sh PASS`，t430 已重建通过 `/health`。

## 八、路由模块化（APIRouter 分域，2026-12-30）

**为什么不用「一个 api.py 堆全部路由」**：FastAPI 官方 Bigger Applications 文档与社区实践（fastapi-best-practices 的「每个 domain 一个 router.py」、各项目的 ADR）都采用「按业务域拆 `APIRouter` 模块 + 主应用 `include_router`」，共享依赖抽公共 deps，避免后续循环依赖与重复实现。

**本轮落地**：

| 文件 | 内容 |
|---|---|
| `backend_py/app/api_deps.py` | 公共依赖：`_json/_err/_body/_not_implemented/_client_ip/_allowed_origins/_cors_origin/_service/_auth_svc/_identify/_role_of/_is_admin/_require_auth/_require_admin` |
| `backend_py/app/routers/__init__.py` | 路由包约定（一个域一个文件，`router = APIRouter()`） |
| `backend_py/app/routers/monitoring.py` | `/api/dashboard`、`/api/query`、`/api/balances`、`/api/credits/detail`、`/api/expiring`、`/api/monitor/stream`（含 `/v1` 别名，12 条装饰器） |
| `backend_py/app/routers/security_extra.py` | TOTP 3 条、OAuth PKCE、Passkey（9 条装饰器） |
| `backend_py/app/api.py` | `app.include_router(...)` + 旧函数名重导出；3471 行（原 3704） |
| `scripts/check_console_api.py` | 守卫同时扫描 `api.py` 的 `@app.` 与 `routers/*.py` 的 `@router.` |

**拆分踩到的两个坑（已修）**：`_cors_origin` 与 `settings` 漏导入导致中间件把 `/health` 打成 500；已补导入并加回归测试 `test_api_middleware_helpers_exported` 真实调用 `api_deps._allowed_origins()`。

**部署踩到的坑（已修，写入 OPERATIONS.md）**：`scp` 到 t430 的文件为 root:600，docker build 后镜像里变 0 字节 → 容器 `ImportError/AttributeError` 起不来（这就是「连不上模型」的原因）。以后 scp 后必须 `chmod 644`，必要时 `--no-cache` 重建。

现状：api.py 233 条 `@app.` 装饰器仍在，后续新路由一律进 `routers/<域>.py`，老路由按域逐步迁出。

### 路由拆分第二批（同轮）

| 项 | 内容 |
|---|---|
| `routers/auth.py` | 新增：`/api/login`、`/api/auth/refresh`、`/api/auth/logout`、`/api/auth/settings` GET/PATCH、`/api/me`（含 `/v1` 别名，12 条装饰器） |
| `api_deps.py` | 新增 `_issue_login`、`_public_key`（原在 api.py），api.py 从 api_deps 重导出 |
| `api.py` | 3704 → 约 3390 行；`@app.` 254 → 221 |
| 文档 | `ARCHITECTURE.md` 新增第五节「模块间调用接口（内部 API 约定）」：依赖方向单向（routers → api_deps + 领域模块；领域模块不得 import api；插件只走 provider_hub + `_core.core()`），各层可调用/不可做清单，内部公开 API 清单（accounts/platform_state/api_deps） |

线上验证：`/api/login`、`/api/me`、`/api/auth/settings`、`/v1/api/me`、`/api/dashboard`、`/api/auth/logout` 全部 200；容器 `loaded=11 failed=0`。

## 九、路由全量拆分（2026-12-30）

**api.py 从 3348 行降到 181 行**，只保留：FastAPI 实例、middleware、lifespan、`include_router`、旧函数名重导出（测试兼容）。全部 221 条 `@app.` 路由迁入 `backend_py/app/routers/`（同一目录按域分文件）：

| 路由模块 | 域 |
|---|---|
| `health.py` | `/health`、`/`、`/v1` 兼容别名（修复 FastAPI 0.170 `_IncludedRouter` 展开与无参 handler 调用） |
| `auth.py` / `users.py` | 登录/认证/我的账户；用户 CRUD + 注册 |
| `monitoring.py` | dashboard/query/balances/credits/expiring/monitor SSE |
| `plugins.py` | 插件管理、UI 插件、热重载 |
| `providers.py` / `platform_settings.py` | 供应商 CRUD；平台设置/模型目录/自动模式/总览 |
| `accounts.py` / `account_login.py` | 账号 CRUD/设备/探测/续期/保活/去重/日志/凭据；授权登录流程 |
| `gateway.py` | `/models`、`/chat/completions`、`/responses`、`/messages`、`/search`、`/web_search`、`/audio/*` |
| `virtual_keys.py` | 虚拟 Key 与网关请求记录 |
| `rotation.py` | 冻结、免费配额、轮换策略、审计 |
| `upstreams.py` | 上游配置与本地网关 |
| `console.py` | keys、poll、security status、usage、rates refresh、web-search test |
| `security_extra.py` | TOTP、OAuth PKCE、Passkey |

**抽出的核心辅助模块**（同类逻辑只此一份）：
- `plugin_runtime.py`（`PLUGIN_MANAGER`/`PLUGIN_RESULT`/`HOT_RELOAD_STATE`/`APP` + reload/register/dispatch/find_ui_module）
- `model_catalog.py`（`_model_item`/`_platform_models` + 模态与 reasoning 推导）
- `provider_state.py`（`providers.json` + `_provider_list`）
- `rotation_state.py`（`_freeze_map`/`_freeze_list`/`_free_quota_list`/`_rotation_settings`/`_rotation_state`）
- `local_gateway.py`（DSH 聚合网关配置与发现）
- `refresh_scheduler.py`（续期窗口、`refresh_due_accounts`、`_refresh_scheduler_loop`）
- `accounts.py` 增加 `_load_phone_map`/`_account_phone`/`_decorate_accounts`
- `rate_refresh.py` 增加 `_rate_refresh_settings`/`_rate_refresh_scheduler_loop`
- `account_probe.py` 增加 `_model_probe_settings`/`_model_probe_scheduler_loop`/`_run_model_probe_once`
- `collectors.py` 增加 `_poll_interval_loop`
- `account_login.py` 增加 `_persist_login_account`/`_probe_saved_account`/`_plugin_login_poll`
- `api_deps.py` 增加 `CORS_HEADERS`/`CORS_METHODS`/`_set_cors`（+ 之前的 `_issue_login`/`_public_key`）

**验证**：231 passed，`guard.sh PASS`（路由 128 条），`TestClient` 冒烟 `/health`、`/v1/health`、`/v1`、`/v1/api/auth/settings`、`/api/auth/settings`、`/v1/api/dashboard` 均符合预期。

## 十、插件协议层归位：deepseek_web_direct 迁入插件（2026-12-30）

按 PLUGIN_SPEC 新增口径「插件可用的核心内部接口只有 `platform_state`/`accounts`/`device`/`gateway`/`account_login`/`config`/`error_log`」，deepseek-web 插件此前 `core("deepseek_web_direct")` 取协议实现属于「核心承载平台协议」，与「核心 `backend_py/app` 不再包含平台协议代码」相矛盾。

| 改动 | 说明 |
|---|---|
| `backend_py/app/deepseek_web_direct.py` → `plugins/py/deepseek_web_impl/direct.py` | `git mv` 整文件迁移，765 行协议代码（PoW wasm、SSE 状态机、工具调用提示词、凭据池读写、verify）随插件目录走 |
| 去掉 `from .config import settings` | 改为 `_cfg()` → `core("config").settings`（插件白名单内接口），延迟解析 |
| `_asset_path` | 增加相对插件目录的候选（`deepseek_web_impl/<name>`、`../deepseek_web_assets/<name>`），`plugin_dir` 候选保留 |
| `relay.py` | `dsw = core("deepseek_web_direct")` → `from . import direct as dsw`；模块文档字符串同步 |
| `test_deepseek_web.py` | 改为 `from deepseek_web_impl import direct as dsw`（并把 `plugins/py` 加入 `sys.path`） |
| 文档 | ARCHITECTURE 模块表删掉 `deepseek_web_direct.py` 行；`deepseek_web.py` 文档串更新 |

验证：231 passed，`guard.sh PASS`（路由 128 条）；`direct._asset_path()` 解析到 `plugins/py/deepseek_web_assets/sha3_wasm_bg.7b9ca65ddd.wasm`；全局 grep `deepseek_web_direct` 无残留引用。

## 十一、三供应商插件按新规范整改：platform.json 原子写回 + 插件不越界写状态 + core 白名单（2026-12-30）

按 PLUGIN_SPEC 第 8 节（核心与插件职责边界）与 ARCHITECTURE 第五节（模块间调用接口）逐条对照其余三个插件，整改如下：

| 违规点 | 位置 | 整改 |
|---|---|---|
| `get_platform()` 快照 → 改完 → `save_platform(data)` 整份覆盖 | `trae_impl/refresh.py._sync_platform_accounts`、`workbuddy_impl/refresh.py._sync_platform_accounts` | 改 `platform_state.update_platform(mutate)` 原子读改写；账号筛选改调 `accounts.accounts_for_platform` |
| 同上整份覆盖 | `trae_impl/login.py.persist_account`、`workbuddy_impl/login.py.persist_account` | 改 `update_platform` 内做 existing/append 判断，全在锁里 |
| 同上整份覆盖（4 处） | `minimax_impl/login.py`：`persist_account` / `save_credential` / `backfill_labels` / `sync_accounts` | 改 `update_platform`；`backfill_labels` 每账号一次原子改；`sync_accounts` 在锁内重建 MiniMax 行并按 `_KEEP_FIELDS` 继承 |
| 同上整份覆盖（2 处） | `workbuddy_impl/free_quota.py`：`note_free_model_window` / `free_quota_tick` | 改 `update_platform`；`free_quota_tick` 只回填本轮 `touched` 的 key，不再整份覆盖 `freeQuotaWindows` |
| 插件自写 `healthy/status` | `minimax.py::probe_all`（backfill 后调用） | 删除写回，只保留只读探测 `probe_all_public`；状态写回交给核心 `account_probe.apply_probe` |
| `core("db")`（不在白名单） | `minimax_impl/collect.py::collect_usage` | 改为 `on_load` 时 `ctx.db` 注入 `collect.set_db(db)`，删除 `core("db")` 依赖 |
| 静默 `except: pass` | `trae_impl/refresh.py`、`workbuddy_impl/refresh.py`、`workbuddy_impl/free_quota.py` 的平台写回 | 补 `_log_error` → `error_log.error(..., plugin_id=..., origin="plugin")` |

新增守卫测试 `backend_py/tests/test_plugin_conformance.py`（3 个用例）把三条硬线固化：
插件目录不得出现 `save_platform(`、不得直接赋 `["healthy"]`/`["status"]`、`core("...")` 只能取白名单七个模块。

验证：234 passed，`guard.sh PASS`（路由 128 条）。

## 十二、MiniMax 插件按新官方文档 + 新规范更新，并实测 Prompt 缓存命中（2026-12-30）

新文档口径（platform.minimax.cn/docs，2026-12-30 抓取）：
- 《Prompt 缓存》已不再写「显式 cache_control 主动缓存 / TTL 5 分钟 / 写入 1.25×」，
  改为**自动被动缓存**：前缀顺序「系统提示词 → 工具定义 → 历史对话」，`cache_control` 字段仍可声明但统一按自动缓存处理；
  计费只有两档：新增输入按输入价、命中按「缓存读取」价（M4 5.00/0.30、M4-Highspeed 10.00/0.60、M3.1-Flash 1.00/0.10 元/百万 tokens，无写入倍率）。
- 《模型对比》更新：M4 / M4-Highspeed / M3.1-Flash / M3 上下文 1M、输入含视频；
  M4 系 / 3.1-Flash 强制 adaptive、effort 五档（默认 max），M3 可开关、无深度档位。

| 改动 | 说明 |
|---|---|
| `backend_py/app/cache_shaping.py` → `plugins/py/minimax_impl/cache_shaping.py` | 平台专有协议逻辑归位插件（PLUGIN_SPEC 8），插件对核心的 import 清零（只剩 `_core.core` 白名单）；测试改 import；ARCHITECTURE 模块表删该行 |
| 补 `count_tokens` 钩子 | 核心 `/v1/messages/count_tokens` 优先调插件（PLUGIN_SPEC 8.3）；钩子按 `entry.upstreamModel` 换回上游模型名（核心给的是目录别名 `minimax-*-minimax`）、apiKey 被 Token Plan 限额时轮询 OAuth 账号 |
| 按凭据类型选 Anthropic 端点 | `mmoat_`（OAuth）→ `agent.minimax.cn/mavis/api/v1/llm` Bearer；`sk-`（按量付费 Key）→ `api.minimax.cn/anthropic` x-api-key。此前 baseUrl 写死 api 端点，OAuth 令牌打过去 401（probe-cache 首轮 401 的根因） |
| 模型声明更新 | M3.1-Flash / M4 / M4-Highspeed 1M 上下文 + video 输入 + reasoning 五档；M3 1M + video；M2.7 行保留不动 |
| `probe_cache` 令牌回退 | 显式 accessToken → 配置 apiKey → 凭据池 OAuth 账号；apiKey 受 Token Plan 限额（429/2056）时自动换 OAuth 再测，回执带 `tokenKind` |
| 修 `_core` 未定义 | 此前 `status()` except 分支调 `_core(...)` 但模块没 import（真出错会 NameError），补 `from minimax_impl._core import core as _core` |

Prompt 缓存实测（线上 t430，2026-12-30）：
- `POST /api/plugins/minimax/probe-cache`（OAuth 令牌，M3.1-Flash）：两轮 200，首轮 `cacheReadInputTokens=1414`，第二轮 `cacheReadInputTokens=1414`、`hitOnSecondCall=true`、`cacheHitRate=0.9993`、`cacheBreakpoints=2`、`tokenKind=oauth`。
- 冷缓存对照（全新随机前缀，绕过旧缓存）：第 1 轮 `input_tokens=4825, cache_read=186`；第 2、3 轮 `input_tokens=1, cache_read=5010` → 前缀真的入缓存并稳定命中。
- 网关端到端（虚拟 Key `/v1/chat/completions`，模型 `minimax-m3.1-flash-mm`）：第 1 轮 `cached_tokens=128`，第 2 轮 `cached_tokens=13696`（`prompt_cache_hit_tokens` 同步）、`prompt_tokens_details.cached_tokens` 有值；流式最后一帧也带 `cache_read_input_tokens=13696`。
- 核心 `/v1/messages/count_tokens` 走插件钩子返回官方值 203（此前回退本地估算只给 42）。

遗留（核心侧，未改）：`gateway.py::_write_request_log` 的 `INSERT INTO requests` 只写 input_tokens/output_tokens，表里已有的 `cache_read`/`cache_write` 列恒 0 —— 缓存命中在响应里给到调用方，但没落库，看板统计不到。

## 十三、DATA_DIR 散落文件归档（2026-12-30）

盘点「散在 DATA_DIR 根目录」的文件 → 逐个查读写方 → 统一归到 `DATA_DIR/archive/` 四个子目录（见 `backend_py/app/data_paths.py`）。

| 文件 | 是什么 | 谁写 / 谁读 | 归到 |
|---|---|---|---|
| `efficiency.json` | 三平台积分效率系数（1 积分≈多少 token） | 离线脚本 `analyze_efficiency.py` 生成；**运行时无读方** | `archive/analysis/` |
| `lot-baseline.json` / `lot-snapshot.json` | MiniMax 额度包（lot）基线 / 快照，用于「累计消耗差分拆到每日」 | 人工核验脚本用（`verify_minimax.py`）；运行时无读方 | `archive/analysis/` |
| `session-map.json` | 「计费 session → 主机·会话名」映射（1.8MB） | `build_session_map.py` 生成；运行时无读方 | `archive/analysis/` |
| `tokens/`、`sessions/` | 各主机每小时 SSH 抓的 token / 会话扫描快照 | `fetch_hosts.sh`（t430 crontab `17 * * * *`）写；运行时无读方 | `archive/hosts/{tokens,sessions}/` |
| `audit.log` | 旧审计日志（642KB，12-29 后不再写） | `/api/platform/audit` 读末 200 行 | `archive/legacy/` |
| `hot-reload.json` | 旧热重载状态（旧 Node 版遗留，已无人写） | `/api/hot-reload/status` 读 | `archive/legacy/` |
| `usage.sqlite` | 旧账单 sqlite（**0 字节**，已停写） | 离线审计脚本（audit_*.py 等） | `archive/legacy/` |
| `task-plugins/` | 旧空目录 | 无 | `archive/legacy/task-plugins/` |
| `plugin-errors.log` | 旧插件错误日志（现统一写 `logs/plugins/<id>/`），仅兜底 | `plugin_manager` 兜底写 | `archive/legacy/` |
| `phone-map.json` | 账号→完整手机号映射（1.4KB） | 脚本 `build_phone_map.py` 生成；`accounts._load_phone_map`、trae/workbuddy `collect._display_name` 读 | `archive/reference/` |

**为什么散落**：它们是不同时期各写各的（Node 版遗留、离线一次性分析脚本、外部 shell 脚本 `fetch_hosts.sh`），没有统一归档规则。

**为什么之前没乱改**：这些都是运行时仍在读（`phone-map` / `audit.log` / `hot-reload.json`）或脚本仍需读的东西，挪位必须同时改读写方。

**归档做法**：
- `data_paths.py`：`archive_path()` / `legacy_path()` / `resolve()`（先归档、再回退旧根路径，兼容迁移前后的读）/ `migrate()`（幂等搬运）/ `list_legacy_leftovers()`。
- 读方改走 `data_paths.resolve(...)`：`accounts._load_phone_map`、trae/workbuddy `collect.py`（经新 `_data_paths.py` helper）、`routers/rotation.py`(audit)、`routers/plugins.py`(hot-reload)、`plugin_manager` 兜底日志。
- 写方改到归档：`fetch_hosts.sh`（`$DATA/archive/hosts/{tokens,sessions}`、`archive/legacy/usage.sqlite`、`archive/analysis/session-map.json`）、`analyze_efficiency.py`、`build_session_map.py`、`build_trae_map.py`、`migrate_phone.py` 及 7 个 audit_*.py。
- 管理接口：`GET /api/data/archive/status`（各分区文件数/字节 + `leftover`）、`POST /api/data/archive/migrate`。
- 已线上执行迁移：`analysis 4 / hosts 6 / legacy 4(+task-plugins) / reference 1`，`leftover: []`；`/api/platform/accounts`、`/api/dashboard`、`/api/platform/audit`、`/api/hot-reload/status`、`/api/platform/accounts/keepalive`、`duplicates` 全部 200，`loaded=11 failed=0`。239 passed，guard PASS。

## 十四、deepseek-web 插件按新文档收口（2026-12-30）

对照 PLUGIN_SPEC 第 8/10/10b 节与 ARCHITECTURE 第五节最新口径逐条核对 deepseek-web 插件：

| 检查项 | 结果 |
|---|---|
| `core("...")` 白名单 | ✓ 只用 `config` / `platform_state` / `accounts` / `error_log` |
| 禁止 `save_platform(` 整份覆盖 | ✓ 走 `platform_state.update_platform` |
| 禁止插件写 `healthy`/`status` | ✓ 未写（探测写回由核心 `apply_probe`） |
| 账号查找不内联 | ✓ 走 `accounts.find_account_by_any` / `accounts_for_platform` |
| 落盘缓存归 `DATA_DIR/cache/` | 本插件无落盘缓存（无跨重启缓存需求），无需迁移；PoW wasm 用 `deepseek_web_assets/` 静态资产，不是缓存 |
| 静默 `except: pass` | 3 处整改：`deepseek_web.py` provider 注册失败 → `provider_register_failed`；`direct.wait_file_ready` 轮询失败 → `deepseek_file_ready_poll_failed`（只记一次）；`chat_direct` 内联图片上传失败 → `deepseek_inline_image_upload_failed` |
| `count_tokens` 钩子 | 未补（可选钩子）：deepseek-web 无官方 token 计数接口，核心回退本地估算 |

文档：PLUGIN_SPEC 第 11 节「插件专有身份键」补 DeepSeek web端 行（手机号提取，已在 `identity_keys` 钩子实现）。

验证：239 passed，`guard.sh PASS`；生产 `loaded=11 failed=0`，`/api/plugins/deepseek-web` 200（accounts 1）。

## 十五、Trae 插件按新文档收口（2026-12-30）

对照 PLUGIN_SPEC 第 8/10/10b 节与 ARCHITECTURE 第五节逐条核对 Trae 插件（`plugins/py/trae.py` + `trae_impl/`）：

| 检查项 | 结果 |
|---|---|
| `core("...")` 白名单 | ✓ 只用 `platform_state` / `accounts` / `account_login` / `config` / `error_log` / `data_paths` |
| 禁止直接 import app.* | 整改：`_platform_module()` 由 `from app import platform_state` 改为 `_core.core("platform_state")` |
| 账号筛选不内联 | 整改：`_accounts()` 改调 `accounts.accounts_for_platform(data, "Trae")` |
| 禁止 `save_platform(` 整份覆盖 | ✓ 走 `platform_state.update_platform`（上轮已改） |
| 禁止插件写 `healthy`/`status` | ✓ 未写（探测写回由核心 `apply_probe`） |
| 状态路由与钩子注册异常接 error_log | 整改：`accounts_view` 包 try/except → `plugin_handler_failed`；provider 注册失败 → `provider_register_failed` |
| 静默 `except: pass` | 整改 4 处：`collect._display_name` phone-map 读取 → `trae_phone_map_read_failed`；`direct` 工具 schema 解析 → `trae_tool_schema_parse_failed`、两处错误体 JSON 解析 → `trae_error_body_parse_failed`/`trae_stream_error_body_parse_failed`；`login._extract_auth_code` 三处 JSON 解析 → `trae_auth_code_*_parse_failed` |
| 落盘缓存归 `DATA_DIR/cache/` | 本插件无落盘缓存，无需迁移；`_data_paths.resolve_read("phone-map.json")` 已走归档区 |
| `identity_keys` | ✓ accountId / userId（第 11 节） |

验证：243 passed，`guard.sh PASS`（路由 132 条）；t430 四个文件 md5 与本地一致，热重载 `loaded=11 failed=0`，`/api/plugins/trae` 200（total 9 / enabled 8 / healthy 5）。

## 十六、WorkBuddy 插件按新文档收口（2026-12-30）

对照 PLUGIN_SPEC 第 8/10/10b 节与 ARCHITECTURE 第五节逐条核对 WorkBuddy 插件（`plugins/py/workbuddy.py` + `workbuddy_impl/`）：

| 检查项 | 结果 |
|---|---|
| `core("...")` 白名单 | ✓ 只用 `platform_state` / `accounts` / `account_login` / `config` / `error_log` / `data_paths` |
| 禁止直接 import app.* | ✓ 上轮（68cd598）已改 `_core.core("platform_state")` |
| 账号筛选不内联 | ✓ 上轮已改 `accounts.accounts_for_platform(data, "WorkBuddy")` / `.find_account` |
| 禁止 `save_platform(` 整份覆盖 | ✓ 走 `platform_state.update_platform` |
| 禁止插件写 `healthy`/`status` | ✓ 未写（探测写回由核心 `apply_probe`） |
| 状态路由与钩子注册异常接 error_log | ✓ 上轮已接 `plugin_handler_failed` / `provider_register_failed` |
| 静默 `except: pass` | 本轮整改 17 处：`workbuddy.py` 的 `_platform_module` 失败 → `workbuddy_platform_module_failed`、`_data` 读平台失败 → `workbuddy_platform_read_failed`、`_core_cfg` → `workbuddy_config_module_failed`；`direct.py` 流式 chunk 解析（两处）→ `workbuddy_stream_chunk_parse_failed` / `workbuddy_tail_chunk_parse_failed`、`_stable_conversation_id` → `workbuddy_stable_conversation_id_failed`、设备盐读取 → `workbuddy_device_salt_read_failed`、vault 读取 → `workbuddy_vault_doc_read_failed`（两处）、综述搜索 synthesis 解析 → `workbuddy_search_synthesis_parse_failed`；`collect.py` phone-map 读 → `workbuddy_phone_map_read_failed`、vault 文档读 → `workbuddy_vault_doc_read_failed`；`rates.py` 倍率解析 → `workbuddy_credits_parse_failed`、文档读 → `workbuddy_rates_doc_read_failed`；`login.py` 资料接口 → `workbuddy_login_profile_fetch_failed`；`free_quota.py` 倍率/重置时间解析 → `workbuddy_free_quota_rate_parse_failed` / `workbuddy_free_quota_reset_parse_failed`；`refresh.py` vault 读 → `workbuddy_refresh_vault_doc_read_failed`；`relay.py` `on_success`/`on_rate_limit` 的免费窗口记账 → `workbuddy_free_quota_note_failed` |
| 落盘缓存归 `DATA_DIR/cache/` | 本插件无落盘缓存（无跨重启缓存需求），无需迁移；`collect._display_name` 已走 `_data_paths.resolve_read("phone-map.json")` |
| `identity_keys` | ✓ `device.sourceMachineId` / `device.machineId`（第 11 节） |
| `count_tokens` 钩子 | 补：`workbuddy_impl/tokens.py` 本地估算（WorkBuddy 无官方计数端点，实测 13 条候选路径全 404），注册为 `count_tokens` 钩子；按 Anthropic Messages 字段计（CJK 1 字 1 token、ASCII 4 字符 1 token、image 1600、tool schema 计入） |

保留的 `except ... : pass` 仅限 `_log_error` 辅助函数自身（错误日志写入失败绝不抛出，PLUGIN_SPEC 第 10 节）与已带语义返回值的解析分支（`except Exception: return None` 不属静默）。

验证：246 passed，`guard.sh PASS`（路由 132 条）。

## 十七、MiniMax 插件剩余静默 except 收口（2026-12-30）

在第十二节基础上补查剩余异常点，全部接统一错误日志：

| 位置 | 处理 |
|---|---|
| `minimax.py::on_load` 的 `mm_collect.set_db(ctx.db)` 失败 | `minimax_set_db_failed`（component=minimax / plugin_id=minimax / origin=plugin） |
| `minimax.py::on_load` 的 provider 注册失败（`register_provider` / `provider_hub.register`） | `provider_register_failed` |
| `minimax_impl/media.py` WebSocket `task_finish` 发送失败 | `minimax_ws_task_finish_send_failed` |

注：`_log_error` 辅助函数自身的 `except Exception: pass` 为"日志写入失败绝不抛出"的兜底（PLUGIN_SPEC 第 10 节允许）；`minimax_impl/pool.py` 写入失败时 `os.unlink(tmp)` 的兜底同样属于清理路径且原样 re-raise。其余解析分支均为带语义返回值的 `except ...: return 默认值`，不属静默 pass。

验证：246 passed，`guard.sh PASS`；t430 已同步 `minimax.py` / `minimax_impl/media.py` 并热重载 `loaded=11 failed=0`，`/api/plugins/minimax|workbuddy|trae|deepseek-web` 全部 200。

## 十八、MiniMax 账号筛选改走 accounts 模块（2026-12-30）

对照 ARCHITECTURE 第五节「`accounts.py` 是账号身份与查找的唯一实现，其它模块不得再内联『遍历 accounts 找 id』」与 PLUGIN_SPEC 第 8.3 节（`core("accounts")` 白名单）：

| 位置 | 原写法 | 整改 |
|---|---|---|
| `minimax_impl/login.py` 4 处 `_mut`（persist_account / save_credential / backfill_labels / sync_accounts） | 内联 `for a in accounts: a.get("platform") == "MiniMax"` 三次筛选 / 四次遍历 | 新增 `_mm_accounts(data)` → `core("accounts").accounts_for_platform(data, "MiniMax")`（核心不可用时回退等价内联，仅保底） |
| `sync_accounts` 的 `kept = [a for a in accounts if not MiniMax]` | 内联反向筛选 | 用 `id()` 集合剔除 `_mm_accounts(data)` 给出的行，同一对象引用，不误删其它平台行 |

行为不变：`persist_account` 仍按 accountId → 行 id → 同名依次找旧行并原地 update；`save_credential` 按 `id/accountId` 找；`backfill_labels` 按 `accountId` 改 `account` 与哈希 id；`sync_accounts` 仍按 accountId/label 继承 `_KEEP_FIELDS`。

验证：247 passed，`guard.sh PASS`（路由 132 条）；`test_plugin_conformance.py` 3/3 通过（core 白名单仍只 `config` / `error_log` / `platform_state` + 新增 `accounts`）。
