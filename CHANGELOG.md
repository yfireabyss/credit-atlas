# 变更记录

## [0.4.5] - 2027-01-02

### 更新脚本网络健壮性
- `deploy.sh` 支持 `ATLAS_PROXY` / `HTTPS_PROXY`；直连 GitHub 不可达且本机存在 `127.0.0.1:7897` 代理时自动启用；下载统一走 `curl_gh`（先 GitHub，再 `GITHUB_MIRROR` 镜像）；`--check-update` 与资产下载共用同一探测逻辑。

## [0.4.4] - 2027-01-02

### 更新机制收尾
- `deploy.sh --status` 版本状态输出修正（jq 语法），展示 current/previous 的 tag、目录、commit、runtimeKey；`scripts/release.sh` 用法说明清理。
- 验证：v0.4.3 → v0.4.4 增量更新（runtimeKey 未变，秒级切换）、`--rollback` 回退、失败版本（无新格式资产的旧 tag）拒绝且不影响运行容器。

## [0.4.3] - 2027-01-02

### 运行时镜像构建修正
- `deploy/runtime.Dockerfile` 第二阶段重新声明 `ARG APT_MIRROR/APT_SECURITY_MIRROR`（否则构建参数为空导致 sources 格式错误），apt 强制 IPv4 并重试；t430 实测 apt 层 13s 完成。

## [0.4.2] - 2027-01-02

### 运行时镜像构建可靠性
- `deploy/runtime.Dockerfile` 支持 `APT_MIRROR` / `APT_SECURITY_MIRROR` 构建参数（默认阿里云），避免境外 Debian 源在部署机长时间卡顿；`apt-get -o Acquire::Retries=3`。
- `deploy.sh --rebuild-runtime` / 运行时镜像构建透传 APT 镜像参数；`runtimeKey` 因含 `runtime.Dockerfile` 自动变化到 `v0.4.2` 新 key。

## [0.4.1] - 2027-01-02

### 发布与更新机制（不可变 Release + 运行时镜像分离）
- 重写 `.github/workflows/release.yml`：tag 触发 → 校验 tag 在 release 分支、`VERSION` 与 `CHANGELOG` 一致 → CI 内 `npm ci && npm run build && guard` → 确定性 tarball `credit-atlas-<ver>-code.tar.gz`（dist/frontend/wiki/plugins/docs/deploy/package*.json/VERSION/CHANGELOG/README/docker-entrypoint.sh/deploy.sh + `.atlas-build.json`）+ `SHA256SUMS` + `release.json` → `actions/attest-build-provenance@v4` 生成 Sigstore 构建来源证明 → 先建 draft 上传全部资产再发布为不可变 Release。
- 新增 `deploy/runtime.Dockerfile`：运行时镜像只含 Node 24 + 生产依赖 + `@deepseek-ai/dsh` + 入口脚本，按 `runtimeKey = sha256(package-lock.json + runtime.Dockerfile + DSH_VERSION)[0:12]` 打标，依赖不变则不重建。
- `docker-entrypoint.sh` 新增 `ATLAS_RELEASE_DIR` 只读 Release 模式：代码来自只读挂载的 Release 目录，依赖向上解析自镜像 `/opt/credit-atlas/node_modules`，不再在容器内安装依赖或编译。
- 重写 `deploy.sh` 为不可变发布流：`releases/<ver>-<sha12>/` 解压只读代码、`data/` 独立唯一可写卷、`state.json` 记录 current/previous/history；解析 GitHub 最新 Release（`releases/latest` 重定向）、下载并校验 `SHA256SUMS`/`release.json`、按 runtimeKey 构建运行时镜像、`compose up -d --force-recreate`、健康门禁（容器 healthy + `/health` 的 `version`/`git.commit` 与目标一致 + 首页探活）、失败自动回滚；新增 `--check-update`、`--rollback`、`--rebuild-runtime`；数据预升级快照仅保留最近 3 份。
- `/health` 与 `/api/system/info` 的 `git` 字段扩展为 `{commit,branch,deployedAt,tag,version,builtAt,runtimeKey}`。

### 0.4.0 功能与修复（随 0.4.1 一并发布）
- 服务端分页统一契约（`page/pageSize/sort/order/q` → `total/page/pages`）；前端统一表格组件（15/30/50、偏好持久化）。
- 渠道多 Key、亲和缓存、模型元数据同步（90 条真实上下文/倍率）、兑换码/订阅/钱包/用户组/排行/通知/系统任务、TOTP 2FA/Passkey(WebAuthn)/OIDC/请求策略/性能监控/备份恢复。
- 5 顶级导航（网关运行/账号与访问/运营与商业/插件与工具/系统与设置）与钻入式设置子侧栏；页面模块化 `frontend/js/pages/*`。
- 修复登录页密码框被残留遮罩遮挡、失效 token + 15 天免密导致的无限重绘、`startApp` 误替换导致的调用栈溢出。
- 15 天免密：登录 `rememberDays`、HttpOnly 刷新 Cookie 15 天、`api()` 401 自动 `/api/auth/refresh` 并重放原请求、刷新滑动续期。
- Trae/WorkBuddy 插件弹窗对齐 DSH Web：能力开关即时生效、图片/识图默认跟随上游 `multimodal/supportsImages`、上下文分档下拉写 `contextBudgets`、独立签到设备号、企业版面板；修复 WorkBuddy 模型名称倍率链污染（剥离 `· xN` 后缀并清库）。
- 手机/平板响应式：≤1100px 平板收窄侧栏、≤900px 抽屉侧栏+底部 Tabbar（46px 紧凑）+场景条+卡片视图（宽表转卡片）、≤520px 单列 KPI；iOS 安全区；浮动按钮不遮挡内容。
- 首页 `?v=` 构建号改为响应时内存注入（`index:false` + 自定义 `/` 路由），不写盘不脏工作区。

## [0.3.0] - 2027-01-01（Node 单栈重构）

### 架构
- **全面迁移到 Node.js 24 + TypeScript 单栈**：Fastify 5、SQLite（node:sqlite，WAL）、单端口 3100（前端 + API + 网关同源）。不再有 Python 运行时、MySQL 容器、MCP 管理面、Ollama 适配。
- 存储层 `data/atlas.sqlite`：`users` / `auth_sessions` / `credits_detail` / `traffic_blocks` / `model_rates` / `wiki_pages` / `requests` / `state_entries` / `account_state`。
- 安装/更新命令化：`credit-atlas install|start|status|doctor|gen-manifest|guard|migrate|dsh-host`（替代 `.sh`）。
- 旧前端全部退役，新前端为原生 ES module（`frontend/app.js`、`style.css`、`index.html`）。

### 新增能力
- **三级用户体系**：superadmin / admin / user；admin 只能管理名下 `parent_admin` 用户。
- **积分管理**：管理员为下属充值/扣减（落 `credits_detail` 流水）；网关按 `tokens × 倍率` 扣减。
- **流量封堵**：`user` / `user_model` / `user_provider` 三种粒度，命中即 403（`user_suspended` / `model_forbidden_for_user`），到期自动恢复。
- **模型倍率**：`model_rates` 支持全局与按用户覆盖；`/v1/models` 返回 `credit_multiplier`；用户侧只暴露模型不暴露供应商。
- **Wiki 分级可见**：public / admin / superadmin；越级 403。
- **监控大屏**：在线用户、在途并发、24h/累计请求，按用户/模型/供应商分布。
- 网关服务名与品牌名可配（`BRAND_NAME`，默认 `Atlas Gateway`）；`GET /v1` 返回协议清单。


### 网关与模型管理
- `/v1/chat/completions` 直连内嵌 DSH `ctx.llm.stream()`（`src/dsh-relay.ts`）：OpenAI⇄DSH 协议转换、SSE 流式（含 usage 与 `[DONE]`）、非流式聚合、按 token×倍率扣费；支持工具调用与推理字段；图片输入返回 400 `unsupported_content`。
- 模型对外声明：DSH 上游模型默认不对外声明（`dsh_model_exposure`），管理员逐个放行；`/v1/models` 与聊天按声明过滤。
- **对外声明模型**（`public_models` + `public_model_routes`）：对外 ID/显示名可自定义，可挂 1..N 个内部候选并排序；**自动挡**一键声明全部上游模型；调用按候选顺序故障转移，全部失败返回 503 `model_unavailable`「模型暂时无法使用」。
- 用户侧模型响应只含 id/名称/倍率/上下文，不含上游供应商字段；`/api/models` 同样不带 provider。

### 插件管理
- 两套并行插件管理器与前端顶级栏目：**DSH 插件管理**（`/api/dsh-market` + `/api/dsh-host/*`，上游 DSH 官方市场，仅模型接入类）与**自研插件管理**（`/api/inhouse-market` + `/api/inhouse-plugins/*`，上游本仓库 `plugins/` 目录，安装/启停/更新/卸载，独立版本线）。
- 新增自研插件开发文档 `docs/PLUGIN_DEV.md`：每个自研插件必须位于 `plugins/<插件id>/`，含 `plugin.json` 与 README.md 说明书；当前 `plugins/` 暂无内置自研插件。

### 发布信息
- 仅监听单端口 3100；SQLite 共 13 张表；35 项测试（`node dist/cli.js guard` 通过）。
- 旧 Python 版本（backend_py/旧 plugins/scripts/marketplace）、旧前端与旧部署已移除；旧站账号池/轮换/签到能力不在 0.3.0。

## [0.2.6.ROTATE] - 2026-12-31 · 未发布

### 修复「免费模型额度用尽把整个账号踢出轮换」+ 删除 manualOnly + 免重启热更新

- **失败粒度修正（核心）**：
  - `gateway._note_unavailable`：免费模型（`creditMultiplier == 0`）遇到 `code=14018`「额度已用尽」时，
    原先写成**账号级 `balance`** 记录 → 整个账号退出轮换，其它账号的轮换也被拖累。
    现改为**账号 + 该免费模型**的 `rate_limit` 记录；账号级 `balance` 只留给**收费模型**的余额不足。
  - `availability.blocked`：账号级 `balance` 记录对免费模型继续放行（免费额度与付费余额互不影响）。
  - `availability.blocked`：模型级 `auth` 记录带 `recoverAtMs`，到期自动放行；只有 `recoverAtMs == 0`
    的账号级记录才永久阻塞。
  - `gateway._public_upstream_error`：免费模型的额度耗尽对外返回 `429 free_quota_exhausted`，
    不再误报 `402 insufficient_balance`（余额不足）。
  - `gateway._free_quota_recover_ms`：免费模型额度耗尽的冻结时长改为 24 小时（对齐免费窗口），
    上游给了重置时间则用上游的。
- **免费窗口自动激活可用**：`workbuddy_impl/free_quota.py` 在窗口到期后
  - 跳过账号已停用/已失效/该账号该模型仍在不可用列表中的账号，不盲打上游；
  - 激活成功后立即解除该账号该模型的模型级不可用记录与冻结记录，账号真正回到轮换；
  - 遇到 `11140`（账号受限）或 `401` 时把账号标记为失效并把窗口顺延 24 小时，不再每 30 分钟重试。
- **删除 `manualOnly` 机制**：该标记会让后台巡检、自动签到、续期、免费窗口全部跳过账号，
  实际用途有限且与「账号池自动可用」目标冲突，已从 `checkins.py`、`refresh_scheduler.py`、
  `account_probe.py`、`routers/accounts.py`、WorkBuddy 免费窗口与线上数据中彻底移除。
- **插件统一身份服务收口**：WorkBuddy / Trae / MiniMax / DeepSeek web 四个平台的出站请求身份
  （请求头、设备标识、签名、query 身份参数、Cookie）全部收敛到各自插件的**唯一**底层服务：
  - `workbuddy_impl/headers.py`（新增 `device_identity_pair` / `auth_headers` / `search_headers`）
  - `trae_impl/identity.py`（新增 `chat_headers` / `probe_headers` / `rates_headers` / `collect_headers` /
    `checkin_headers` / `login_headers` / `refresh_headers` / `device_identity_pair` /
    `login_device_params` / `credential_device_id`）
  - `minimax_impl/identity.py`（新建：headers、OAuth、签到签名 `yy`/`x-timestamp`/`x-signature` 与有序 query）
  - `deepseek_web_impl/direct.py`（新增 `anonymous_headers`）
  - 删除 Trae 里的 `device_id_of(...) or uid`、`machine_id_of(...) or sha256(uid)` 两条兜底身份路径。
- **部署免重启**：
  - `update.sh` 改为**按变更范围判定**：只有镜像内文件（`backend_py/app`、Dockerfile、requirements、VERSION）
    变化才重建并重启；只改 `plugins/`、`frontend/` 则不重建、不重启，改完自动调 `/api/hot-reload/apply`。
  - 修复 `replace_dir()` 删掉 bind mount 挂载点目录的隐患：现在保留目录 inode，只替换内部内容
    （此前会把容器内 `/app/plugins` 变成空目录、插件加载数从 13 掉到 0）。
  - 后端新增 `api._hot_reload_loop`：每个 worker 每 2～10 秒检测插件目录指纹，变化即自动热加载。
- **账号健康度口径统一**：账号列表与总览统一按 `accounts.account_health` 的
  `healthState` / `usable` / `healthReason` 判定，与网关实际选号口径一致。
- **Trae 设备身份持久化**：容器内 CLI 身份首次生成后落盘（`data/.trae-cli-identity.json`），
  容器重建后 `machineId` / `deviceId` 不再变化。
- **文档**：按最新架构全量重写 `docs/ARCHITECTURE.md`、`docs/PLUGIN_SPEC.md`、`API_CONTRACT.md`、
  `docs/API_SPEC.md`、`docs/API.md`、`docs/OPERATIONS.md`、`docs/UPDATE.md`、`docs/TESTING.md`、
  `docs/ADMIN.md`、`DEPLOY.md`、`README.md`、`plugins/README.md`、`AGENTS.md`。

## [0.2.6.MMFIX] - 2026-12-31 · 未发布

### 修 MiniMax 新增账号链路（授权后拿不到授权信息、无法写入）+ 账号级「免自动操作」标记
- 根因：`login_poll` 钩子有两种契约，核心此前只认一种——
  契约 A（WorkBuddy/Trae）`fn(session)` 返回 `{"done": bool, "account": {...}}`；
  契约 B（MiniMax）`fn(login_id)` 返回 `{"state": "pending|done|error", "account": {...}, "persisted": {...}}`。
  2026-12-30 把 MiniMax 授权会话挪进核心会话表后，核心改用契约 A 判定，
  MiniMax 返回的 `state=done` 不被认 → 授权后一直 pending，表现为「拿不到授权信息、无法写入」。
- 核心 `poll_login` 现在**归一两种返回形状**（state=done / state=error / done 布尔都认），
  并把插件的 `persisted` 标记透传给路由。
- MiniMax 的 `poll_login` 入参**同时接受会话字典与登录 id**；会话补上核心要求的
  `platform` / `loginId` / `done` / `error` 字段（缺 `platform` 时核心取不到钩子直接报错）。
- 路由：插件自己已落库（带 `persisted`）时**核心不再落一次库**，避免重复账号行。
- 新增 `test_login_poll_contract.py`（两种契约 + MiniMax 收字典入参）。

## [0.2.6.STATEDB] - 2026-12-31 · 未发布

### 账号状态与账号级运行态进 MySQL（行级粒度，支持并发）
- 新增 `backend_py/app/state_store.py`：
  - `account_state` 表：一行 = 一个账号行（整行 JSON，字段演进不必改表）；
  - `state_entries` 表：一行 = 一条账号级运行态记录（`section` + `entry_key`），
    覆盖可用性、账号-模型冻结、轮换计数三段。
- `platform_state` 的读路径以 MySQL 为准：`get_platform()` / `update_platform()` 都读
  **合并视图**（JSON 的其余段 + DB 的账号行与运行态），现有读 `data["accounts"]`、
  `data["accountAvailability"]` 的代码一行不用改。
- 写路径：账号行与运行态按**行**写进 MySQL——改 A 账号不会碰到 B 账号，
  改 A 账号的可用性记录不会碰到 B 账号的。整份写回语义保留（不在列表里的行会被删），
  删除带护栏：只删 `updated_at_ms` 不晚于本次写入起始时刻的行，另一个 worker 刚写的行不会被误删。
- DB 不可用时回落 platform.json 里的副本（降级但不出错）；首次读取自动把 JSON 里的
  账号与运行态导入数据库。
- `settings` 仍单独放 `settings.json`（配置量小、与运行态无关、已隔离）。
- 新增 `test_state_store.py`（本机无 MySQL 时跳过；生产等价验证在 t430 容器内执行）。

## [0.2.6.FLOCK] - 2026-12-31 · 未发布

### platform.json 加跨进程写锁（多 worker 下不再丢更新）
- 实测：两个进程各自「读→改→写」同一个 platform.json，60 次写入只剩 **30 条**——
  这就是设置被写回吃掉、账号级失效记录复活的机制（服务是 `UVICORN_WORKERS=2`，
  进程内的 RLock 管不到另一个进程）。
- `platform_state` 加 POSIX `flock` 跨进程排它锁：读走共享锁、写走排它锁，
  锁覆盖「读→改→写」整个窗口；进程内仍可重入（同一线程嵌套不 deadlock）。
  实测改后：两个进程各写 30 条 → **60 条全在**。
- 新增 `test_platform_state_concurrency.py`（起两个子进程真并发写，断言一条不丢）。

## [0.2.6.CHATAUTH] - 2026-12-31 · 未发布

### 区分「对话通道失效」与「计费探活失效」：探活 200 不再把死号放回轮换
- 对话路径写下的账号级失效记录现在带 `source="chat"`。
- 计费探活（billing 端点）成功时**不再清除** `source="chat"` 的记录：探活 200 只证明计费端点认这枚令牌，
  不证明对话通道可用——上游对「计费能用、对话被拒」（风控标记）的令牌在 billing 端点同样回 200。
  此前 2026-12-30 晚 152****0795 就是被 billing 探活「探活通过」后放回轮换，随即 402/503。
- 重新授权成功后清除该账号 `source="chat"` 的记录（新令牌是新机会）；新令牌若仍被拒，
  chat 路径会再写一条新的 chat 来源记录。
- 新增 `test_chat_auth_not_cleared_by_billing_probe.py`。

## [0.2.6.SETTINGSFILE] - 2026-12-31 · 未发布

### 设置独立成 settings.json（配置与运行态分离）
- `platform.json` 一直是**混合状态文件**：21 个顶层段、428 KB，同时装着配置（settings/models/upstreams/virtualKeys）、
  账号行（手机号/uid 是配置，status/healthy/lastProbeAt/cooldown 是运行态）与运行态/日志
  （accountAvailability/accountModelFreeze/accountRotation/checkins/refreshState/modelProbe…）。
  全项目约 90 处写它，任何一处拿旧快照整份写回都会吃掉别人刚改的段——
  2026-12-30 吃掉过账号级 `auth` 记录，2026-12-31 吃掉过 `settings` 里三个开关。
- 现在**设置独立成 `settings.json`**：`get_platform()` 读时合并（现有读 `data["settings"]` 的代码一行不用改），
  `save_platform()` / `update_platform()` 写时拆分，设置只在内容真的变了才落盘。
  运行态写方整份写回 `platform.json` 时，**再也碰不到设置**。
- 只拿到运行态（字典里没有 `settings` 键）的写方不写设置文件——不会把设置当成「空」写回去。
- 兼容：旧数据首次读取自动把 `platform.json` 里的 `settings` 迁移到 `settings.json`。
- 顺带把「点修改写方」统一到原子 `update_platform(mutate)`：设置 PATCH、gateway 的账号标号与
  账号-模型冻结、授权完成后的立即探测、账号管理的单账号/批量/导入后探活。

## [0.2.6.SETTINGSATOMIC] - 2026-12-31 · 未发布

### 修「设置改完又被写回吃掉」+ 把探活开关放到设置页
- 根因：`get_platform()` → 改一行 → `save_platform(整份旧快照)` 不是原子操作。
  账号大批 401 期间，gateway 的标号、探活写回等路径各自持有旧快照再整份写回，
  把期间别人改的 `settings` 整段覆盖回去——昨晚关掉的「授权后探活/签到」
  第二天早上就不见了（`checkinEnabled:false` 留着，晚加的三个键消失）。
- 改为原子读-改-写（持锁的 `update_platform(mutate)`）：设置 PATCH、
  gateway 的账号标号与账号-模型冻结、授权完成后的立即探测、
  账号管理的单账号/批量/导入后探活，全部走 `update_platform`。
- 前端「系统设置」页新增一组显式开关：**授权后立即探活 / 授权后立即签到 / 后台定时巡检账号**，
  默认仍为开，文案说明关掉的理由（新号在第一次真实对话前不向上游发任何请求）。
- 新增 `test_settings_not_clobbered.py`；`test_probe_saved_account.py` 改按 `update_platform` 打桩。

## [0.2.6.WBOFFICIAL] - 2026-12-30 · 未发布

### WorkBuddy 出站头改为与官方 WorkBuddy 桌面客户端 5.11.6 逐字段对齐
- 依据逆向 office 主机 `/opt/apps/workbuddy/resources/app.asar`：`main/server.js` 的
  `buildVlmGatewayHeaders()` / `applyGatewayHeaders()` / `applyTraceHeaders()`，
  `main/account.js` 的 `DesktopAccountRepo.getCheckinRequestHeaders()`，
  `renderer/assets/dist-*.js` 的 axios 层与账号拦截器。
- **对话路径**改了 8 处实质差异：
  - UA `CLI/2.63.2 CodeBuddy/2.63.2` → 官方 `WorkBuddy/<app> WorkBuddy/<app> CLI/<cli>`；
  - `X-Product` `WorkBuddy` → 官方默认 `SaaS`；
  - **删掉** `X-Machine-ID` / `X-Session-ID`（官方客户端从不发这两个）；
  - **删掉** `X-Root-Request-ID`（官方没有这个头）；
  - **删掉** `Origin` / `Referer`（官方这条路径不发）；
  - 对话 id 由 32 位 hex uuidv7 改为官方形态的**连字符 uuid v4**；
  - 补 `acp-connection-id`、`X-Agent-Intent: craft`；
  - 补 trace 家族 `traceparent` / `b3` / `X-B3-TraceId` / `X-B3-ParentSpanId` / `X-B3-SpanId` / `X-B3-Sampled` / `X-Trace-ID`。
- **账号/计费路径**改为官方 axios 形状：Content-Type/Accept=application/json、Authorization、`x-request-id`、
  `X-User-Id`/`X-Enterprise-Id`/`X-Tenant-Id`、UA `axios/1.16.1`、额度查询带 Accept-Language、
  签到可带 `X-Device-Token`（Turing 风控设备令牌，取不到则不发）。不再自称 `WorkBuddy/<ver>` 身份，
  消除「同一个 token 在对话与计费两条路径上自称两个客户端」。
- **refresh** 补 `X-Auth-Refresh-Source: workbuddy`（官方与插件两边的口径）。
- 客户端版本号取官方实际版本 5.11.6（此前写的是 5.8.3）。
- 测试重写为 `test_workbuddy_official_headers.py`（按官方形状断言）。

## [0.2.6.WBSESSION] - 2026-12-30 · 未发布

### 修授权会话「不存在或已过期」：多 worker 下轮询查不到会话
- 根因：服务是 uvicorn 多 worker（`UVICORN_WORKERS=2`），起授权的请求与随后的轮询请求会落到**不同 worker**。授权会话只写进发起那个 worker 的内存，轮询 worker 查 `_SESSIONS` 查不到就直接回「登录会话不存在或已过期」——而落盘文件里会话一直好好躺着。
- `account_login._get_session(login_id)`：先查本 worker 内存，未命中回落读 `login-sessions.json` 并回填内存。
- `_persist_sessions()`：落盘改为**合并**写——每个 worker 只知道自己内存里的会话，整份覆写会把别的 worker 的会话抹掉；内存里的 `done` 状态为权威。
- MiniMax 授权会话原先是插件内纯内存字典（同样跨 worker 查不到），改用核心的落盘会话表。
- 新增 `test_login_session_multiworker.py` 回归测试（跨 worker 回落、合并落盘、过期不落盘）。

## [0.2.6.WBGRANTSW] - 2026-12-30 · 未发布

### 授权/导入后的立即探活与立即签到改为可关闭
- 新增两个设置开关：`probeAfterGrantEnabled`（授权/导入成功后立即探活）、`checkinAfterGrantEnabled`（授权/导入成功后立即签到），默认均为开启，行为不变。
- 动机：授权完成的同一秒内，探活与签到会先后**两次**打同一个 billing 端点（`checkin` 链路第一步就是再查一遍签到状态），随后真正的对话请求接上，在上游看来是一段「刚登录就连打」的序列。关闭后新号在第一次真实对话前不向上游发任何请求，可做纯净对照。
- 覆盖三个入口：授权登录 poll 完成、重新授权、手动导入凭据。
- 前端「自动管理」面板新增这两个开关。

## [0.2.6.WBAUTHFIX] - 2026-12-30 · 未发布

### 修「探活成功但仍被判死」：账号级 auth 记录与账号行写进同一份快照
- 新增 `availability.clear_in_snapshot(data, acc)`：在调用方手上的 platform.json 快照里清该账号的账号级不可用记录。
- `account_probe.apply_probe(acc, res, data)` 增 `data` 参数：探活通过时在**同一份快照**里清记录，账号行与记录一起由一次 `save_platform` 落盘。
- 旧做法的坏处：清理走 `update_platform` 原子写，随后调用方 `save_platform(旧快照)` 把 auth 记录整份写回——探活明明 200，账号仍被 `blocked()` 按 auth 永久挡在轮换外，对外表现为 402/503「无可轮换账号」。
- 授权完成后的探测、手动探活、批量探活、导入后探活四个入口全部传入快照。
- 新增 `test_probe_clears_auth_record.py` 回归测试。

## [0.2.6.WBHEADERS2] - 2026-12-30 · 未发布

### WorkBuddy 请求头统一到单一模块，并修「探活成功但仍被判死」
- 新增 `plugins/<插件id>/backend/workbuddy_impl/headers.py`：把 dsh-connect-workbuddy 的四个头家族（legacyCommon / common / chat / billing / catalog / busy）原样搬进 WB 插件，作为**唯一出处**；WB 的 chat / 探活 / 签到 / 账单采集 / 倍率目录 / 模型负载 / 成长中心全部从它取头，不再各模块就地拼头。
- `direct.build_headers` 改为 `headers.chat_headers`；`probe` / `checkin` / `collect` 走 `headers.billing_headers`；`rates` 走 `headers.catalog_headers`；`busy` 走 `headers.busy_headers`；`growth` 走 `headers.growth_desktop_headers` / `growth_web_headers`。
- 修正 chat 头的两处偏差：domain 非空时不再同时发 `X-No-Department-Info`（与 DSH 互斥口径一致）；补 `X-Request-ID`（与 `X-Conversation-Message-ID` 同值）。
- 修核心 bug：`account_probe.apply_probe` 在探活通过时清掉该账号的账号级不可用记录（此前只有后台 model-probe 一条路径清）。此前「重新授权成功、探活 200」的账号仍被 `availability.blocked` 按 `auth` 永久挡在轮换外，对外表现为 402/503「无可轮换账号」。
- 测试扩到 chat / busy / catalog 三个家族。

## [0.2.6.WBHEADERS] - 2026-12-30 · 未发布

### WorkBuddy 探活/签到/账点头对齐 DSH 插件 billingHeaders（修授权后被上游吊销）
- 根因：`probe_workbuddy` 用裸 `User-Agent: WorkBuddy`、没有 `Accept-Language` / `X-Agent-Purpose` / `X-IDE-Name` / `X-IDE-Type` / `X-IDE-Version` / `X-Product`，也没有 `X-Machine-ID` / `X-Session-ID`；`checkin_workbuddy` 同缺 attribution 头且 UA 无版本。授权完成的同一个请求里立即发出这两条，账号随即 401 吊销。
- 新增 `direct.billing_headers(doc, salt)`：与 dsh-connect-workbuddy `billingHeaders()`（balanced 档）逐字段一致——`WorkBuddy/5.8.3` UA、Accept-Language、attribution 五头、派生设备对（盐缺席整对不发）。
- `probe.py` / `checkin.py` / `collect.py` 全部改走 `billing_headers`。
- `busy.py`（模型负载探针 `/v2/chat/busy`）改回 DSH `legacyCommonHeaders` 形状（CLI UA、Accept `application/json, text/plain, */*`、无归属头）。
- 新增 `test_workbuddy_billing_headers.py` 回归测试。

## [0.2.6.5ed8b44] - 2026-12-30 · 未发布

### MiniMax 续期口径按 12 小时处理
- `_refresh_window_ms`：短寿命令牌（总有效期 ≤ 12h）的续期窗口不再压到「到期前 1 小时」，改为按令牌寿命的 25%（下限 30 分钟）。MiniMax accessToken 12h 寿命 → 窗口 3h，剩余 3h 时即续期，不再卡最后一小时。
- MiniMax refreshToken 有效期口径由 24h 改为 12h（`MINIMAX_REFRESH_TTL_HOURS` 默认 12，与 access 一致）；refreshToken 自身到期窗口同样按寿命 25% 计算，避免一次性轮换令牌过期作废导致只能重新授权。
- 相应更新 `test_core.py`、`test_refresh_ttl_and_delete_password.py` 的窗口期望值。

## [0.2.6.55ffdcc] - 2026-12-30 · 未发布

### 修正 WB 可用性判定与鉴权失效提示
- 回滚上一条「/v2/chat/busy 复核」：实测该接口不校验 Authorization（垃圾 token 也返回 ok），不能用来判账号有效；计费/签到接口 401/403 重新判为凭据失效。
- 网关层 401 HTML（APISIX「401 Authorization Required」）判为账号级凭据失效（`auth_is_account_scope`），后续请求不再把它当成单模型噪声；对外提示「上游账号凭据已失效，请重新授权或更换账号」，避免只显示 503「服务暂时不可用」。
- 说明：「有积分账号仍提示积分不足」链路是：有积分账号先返回 401 被轮换掉，最后落到 0 积分账号返回 429 code=14018「额度已用尽」，核心按余额不足映射为 402；积分快照本身正常。

## [0.2.6.52eec78] - 2026-12-30 · 未发布

### 账号轮换策略插件化，核心保留「同模型积分最多优先」兜底
- 新增插件 `plugins/<插件id>/backend/account_rotation.py`：原核心 `rotation_state.py` 的多级优先级 / 权重 / 轮询 / 最久未用 / 自定义策略排序、选号运行态计数、连续失败阈值冷却及 `/api/platform/account-rotation` 等管理路由整体迁出为可热插拔插件。
- 核心新增 `rotation_hub` 扩展点：`gateway._order_accounts` 优先调用插件排序；插件停用、缺失或异常时自动回退 `rotation_fallback`——同模型候选账号中 `balances` 表最新积分余额最多的优先（冷却/不健康账号排后）。
- 策略字段 `balance` 排序前从余额快照补齐到候选账号副本，修复自定义策略「临期优先/余额多优先」因账号行无余额而恒按 lastUsedAt 回退的问题。
- WorkBuddy 账号探测：计费/签到接口返回 401/403 时用只读 `/v2/chat/busy` 复核，复核成功判为有效，避免把可用账号批量误标 invalid 导致模型 503「无可轮换账号」。

## [0.2.6.3952762] - 2026-12-30 · 未发布

### MiniMax refreshToken 到期入账 + 到期前自动续期
- 官方 `/oauth2/token` 响应只带 `expires_in=43200`（accessToken 12h），不带 refreshToken 到期字段；按线上口径（有效期 1 天、一次性轮换）落库 `refreshExpiresAtMs = 签发/刷新时刻 + 24h`（`MINIMAX_REFRESH_TTL_HOURS` 可调）。
- 核心续期排期 `_due_account_ids` 接入 `ahead_ms` 与 `refreshExpiresAtMs`：accessToken 临期或 refreshToken 到期前 12h 内都会触发刷新。
- MiniMax 刷新成功后把 `expiresAtMs / refreshExpiresAtMs / obtainedAtMs` 同步回 `platform.json` 账号行，并写 `refreshed_at_ms`（此前一直为 0）。
- 续期加跨进程文件锁 `.refresh.lock`，防止两个 worker 同用一枚一次性 refreshToken 造成 `invalid_grant`。

### 删除账号需当前登录密码
- `DELETE /api/platform/accounts/{id}` 必须携带当前登录账户的 `password`，缺失 400、密码错 403。
- 账号管理页删除按钮改为弹窗输入当前登录密码后确认删除。

## [0.2.6.3c3f14f] - 2026-12-30 · 未发布

### 可用性探测改为并发
- 账号-模型巡检（`_run_model_probe_once`）按账号分组并发：每个账号一个并发任务，账号之间并行，账号数即是并发数。
- 同一账号任务内，该账号的模型级不可用清单**逐个（串行）轮流探测**：成功即清除该账号该模型记录，失败按原因续期。
- 新增供应商插件钩子 `probe_model(acc, model_id)`：WorkBuddy 用只读 `/v2/chat/busy` 负载接口，Trae 用只读 `get_detail_param` 模型目录；没有钩子的平台只做到期清理，不发请求。
- 账号状态统一一次读改写落盘（`update_platform`），避免并发覆盖。

### Trae 超长请求不再冻死账号模型
- Trae 插件 `user_input` 本地上限由 1 MiB 收紧到上游实测真实上限 **256 KiB**（261964 字节通过、262164 字节起回 HTTP 403 `code=4011 access_rejected [U002]`）；超限请求本地直接 400 `context_length_exceeded`。
- `access_rejected [U002]` 改判为端点级拒绝（`transient`）：不冻结账号+模型、不冷却账号、不写不可用记录、不计入轮换失败；纯 4011（今日用量上限）仍按限流处理。

## [0.2.6.ed0dc82] - 2026-12-30 · 未发布

### 分支规约：main 开发、release 发版
- `AGENTS.md` 新增「分支规约（强制）」：`main` 只做日常集成交付（不改 `VERSION`、不打 tag、不建 Release），`release` 只在发版时从 `main` 推进并承载版本号与 CHANGELOG 正式小节；发版步骤、tag 只能打在 `release` 提交上、两分支均禁止 force-push，一并写明。
- `scripts/update.sh` 新增 `--channel dev|release`（等价 `--ref main|release`）；`--check` 改为分别报告最新 Release、`main`、`release` 三条通道；输出统一用「发布版本.提交码」。
- `.github/workflows/release.yml` 增加校验：tag 指向的提交必须位于 `release` 分支，否则拒绝发版。
- `docs/UPDATE.md` 同步分支方案与通道对照。

### 账号可用/不可用列表按粒度归因
- 账号整体没积分（如 WorkBuddy `429 code=14018 额度已用尽`）先判为 `balance` 并记**账号级**：除免费模型外全部立即不可用，免费模型成功不清除该记录。
- 单模型 401 不再把整个账号标成 `invalid`/不健康；只有凭据级 auth（invalid token 等）才记账号级，其余只记该「账号+模型」。
- 后台账号-模型巡检（`modelProbeIntervalMs`）默认 5 分钟、上限 5 分钟。

## [0.2.6.5805fd5] - 2026-12-30 · 未发布

### 运维文档补充构建缓存说明
- `docs/UPDATE.md` 新增「构建缓存」章节：说明 apt/Playwright 层命中缓存后重建仅需 1～2 秒，列出会使缓存失效的改动（改镜像源 / 改 requirements.txt / 清缓存），并固定镜像源为 aliyun。

### 规约：版本号只在发版时更新
- 未发布改动不再改 `VERSION`，改用「发布版本 + 提交码」命名（`0.2.6.5805fd5`）；`/health` 增加 `build` 字段回报该标识。
- `scripts/update.sh` 支持 `--ref main` 按分支部署（不必为每次改动发 Release），版本号相同时按提交编号判断是否需要更新。

## [0.2.6] - 2026-12-30

### 重新授权二次确认
- 控制台「重新授权」按钮点击后先弹出二次确认弹窗：必须输入「确认」二字（确定按钮才会启用）并点击「确定」后才继续发起重新授权；取消/关闭则中止。补静态回归测试。

## [0.2.5] - 2026-12-30

### 登录稳定性与更新修复
- DeepSeek web 无头 Chromium 登录增加全局并发上限（同一时间仅 1 个浏览器实例，跨 worker 文件锁；结束/异常都释放并关闭浏览器），避免内存紧张时多个 Chromium 抢资源。
- `update.sh` 在 `docker compose up -d --build` 成功后执行 `docker compose restart`，修复整目录替换后前端 bind mount 旧 inode 导致 18080 页面加载失败的问题。

## [0.2.4] - 2026-12-30

### 授权凭据安全收口
- 授权轮询响应统一脱敏：`account` / `persisted` 中剔除 `refreshToken` / `accessToken`，令牌只在服务端加密入库。
- WorkBuddy/Trae「手动新增账号」支持把请求体里的 `refreshToken` 经统一 `token_store` 加密入库（不写入凭据文件明文）；MiniMax 仍由写池前加密并清空。
- 新增回归测试 `test_login_token_security.py`。

## [0.2.3] - 2026-12-30

### 签到统计口径收口
- 今日已签到账号按当天成功签到记录去重（`platform|id/accountId/account` 任一命中），不再依赖 `lastStatus`，修复「claimed→failed 后重复签到导致 MiniMax 类平台重复领积分」。
- 后台待签队列与手动「全部账号签到」跳过今日已签账号；签到接口支持 `force=true` 强制重跑。
- `overview.checkins.platformStats` 新增 `eligibleAccounts` / `pendingAccounts`，平台明细展示「成功领取账号 / 今日已签到账号 / 失败账号 / 未签到账号」；控制台文案同步。

## [0.2.2] - 2026-12-30

### 更新链路与模型排序
- `scripts/update.sh` 修复并完善：保留部署现用的 `docker-compose.yml`（不覆盖线上定制）、健康检查地址优先取 `.env` 的 `PUBLIC_BASE_URL`、初始化 `SRC`、兼容平铺发布资产解压、回滚循环适配 `set -e`。
- 模型列表排序修正为：上游供应商顺序（WorkBuddy→Trae→MiniMax→DeepSeek web）→ 供应商内模型名称 a-z → 同名按版本号升序；auto 固定最前；控制台帮助文案同步更新。

## [0.2.1] - 2026-12-30

### 账号可用性列表与多 worker
- 账号轮换只从可用账号列表选号；失败按 账号+模型 粒度写入 `accountAvailability`（429 限流到期、401 账号级鉴权不自动重试、余额不足仅限收费模型、禁言/临时失败），后台探测与请求成功自动恢复；新增 `GET /api/platform/account-availability`。
- 401 与 429 失败分类区分，不再混为同一种失败空转重试。
- Uvicorn 改为 `--workers 2`；后台调度用文件锁保证仅一个 worker 执行；账号冷却文件跨 worker 合并共享。
- 模型列表排序改为上游供应商顺序 → 名称 a-z → 版本号升序（默认 WorkBuddy→Trae→MiniMax→DeepSeek web）。

### 轮换策略与模型目录
- 网关选号接入轮换策略：`priority`（多级条件）/ `weighted` / `round-robin` / `least-recently-used` / 自定义策略，支持模型级 `rotation.strategy` 覆盖；运行态记录成功/失败/最近使用时间，连续失败达阈值自动冷却。
- `/v1/models` 与平台模型目录稳定排序：上游供应商 → 模型名称 a-z → 模型版本；`/api/platform/models` 的 entries 与 models 同序。
- 上下文长度选择：绑定声明 `contextOptions` 时 `/v1/models` 暴露 `context_length_options` 与 `default_context_length`；请求 `context_length` 校验并传递上游，非法返回 `400 invalid_context_length`；控制台模型目录支持逐平台配置可选长度。

### 版本化部署与更新
- 新增 `VERSION`（唯一版本来源），`/health` 与 `/api/system/version` 回报版本号、提交、构建时间与源码指纹文件数。
- 新增 `deploy/manifest.json` 源码指纹清单与 `scripts/gen_manifest.py`（生成 / `--verify` 校验），校验失败拒绝部署。
- 新增 `scripts/install.sh` 一键部署（幂等，缺失时生成随机 `.env` 密钥，健康闸门核对版本）。
- 新增 `scripts/update.sh` 手动更新：校验 SHA256 与源码指纹 → 备份当前代码 → 原子替换 → 重建启动 → 健康检查，失败自动回滚；不触碰 `data/`、凭据、`.env` 与 MySQL 卷。
- 新增 `.github/workflows/release.yml`：打 `v*` tag 自动跑守卫、校验指纹、打包发布资产、创建带更新说明的 GitHub Release。
- 新增 `docs/UPDATE.md` 部署与更新手册。

### 更新检测
- 新增 `backend_py/app/update_check.py` 与 `/api/system/version`、`/api/system/update/check`、`/api/system/changelog`；控制台设置页展示当前版本、检测更新并展示更新说明。
- 新增环境变量 `UPDATE_REPO`（默认 `yfireabyss/credit-atlas`）。

### 工程
- 控制台版本面板、源码指纹、部署脚本与发布工作流。
