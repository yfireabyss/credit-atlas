# 变更记录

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
