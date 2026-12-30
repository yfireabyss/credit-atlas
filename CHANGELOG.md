# Credit Atlas 变更记录

## [2.1.1] - 2026-12-30

### WorkBuddy 令牌加密存储修复
- 修复 `_key_from_file`：密钥文件存在但内容非法时不再自动生成新密钥覆盖（防止用旧密钥加密的密文永久不可解）；缺失时仍自动创建。
- `_b64d` 容忍 base64 缺失尾部 `=` 填充。
- `load_tokens` 改为逐列独立解密：某列旧密文解不开不再拖死整条记录，`access_token_enc` 为空时显式清零。
- 补 3 条单测（密钥文件损坏不被覆盖、无填充仍可解、缺失自动创建）。

## [2.1.0] - 2026-12-30

### 版本化部署与更新
- 新增 `VERSION`（唯一版本来源），`/health` 与 `/api/system/version` 回报版本号、提交、构建时间与源码指纹文件数。
- 新增 `deploy/manifest.json` 源码指纹清单与 `scripts/gen_manifest.py`（生成 / `--verify` 校验），校验失败拒绝部署，杜绝「部分文件更新导致 ImportError」。
- 新增 `scripts/install.sh` 一键部署（幂等，缺失时生成随机 `.env` 密钥，健康闸门核对版本）。
- 新增 `scripts/update.sh` 手动更新：校验 SHA256 与源码指纹 → 备份当前代码 → 原子替换 → 重建启动 → 健康检查，失败自动回滚；**不触碰 `data/`、`credentials/`、`.env` 与 MySQL 卷**。
- 新增 `.github/workflows/release.yml`：打 `v*` tag 自动跑守卫、校验指纹、打包发布资产、创建带更新说明的 GitHub Release。
- 新增 `docs/UPDATE.md` 部署与更新手册。

### 更新检测
- 新增 `backend_py/app/update_check.py` 与 `/api/system/version`、`/api/system/update/check`、`/api/system/changelog`；控制台设置页展示当前版本、检测更新并展示更新说明。
- 新增环境变量 `UPDATE_REPO`（默认 `yfireabyss/credit-atlas`）。

### 开源准备
- 仓库更名 `credit-atlas`，README 补充来源声明与上游许可核查。
- 清理根目录历史一次性脚本与截图，`.gitignore` 补充更新备份目录。

## 2026-12-28 — 移除 MiniMax 平台支持

- 剔除 MiniMax 平台：移除采集、签到、凭据刷新、系数、设备登录与界面入口；历史库中的 MiniMax 行在读取/写入层统一过滤，不再进入任何统计。
- `lib/store.js` 新增 `EXCLUDED_PLATFORMS` 过滤；`lib/platform.js` 加载状态时清理 MiniMax 账号、签到记录与轮换记录。
- 模型目录保留 WorkBuddy / Trae 供应的 `minimax-*` 系列模型（属平台模型，不是 MiniMax 平台账号）。

## 2026-12-28 — 移除凭据同步，改为手动账号管理；固定供应商名与 Anthropic 兼容

- 删除 `lib/sync.js` 及 `CRED_SYNC_URL` / `CRED_SYNC_TOKEN` / `ALLOW_SELF_REFRESH` 配置；续期改由本服务直接调用平台刷新接口并原子写回。
- 控制台新增手动账号管理：`POST /api/platform/accounts/import`、`POST /api/platform/accounts/:id/renew`、`DELETE /api/platform/accounts/:id`；续期失败给出明确原因。
- 固定对外供应商名为 **Credit Atlas**（模型列表 `owned_by`、适配器、使用手册统一）。
- 新增 `lib/anthropic.js`：`POST /v1/messages`、`POST /v1/messages/count_tokens`，支持流式、tool_use/tool_result、多模态图片与 Anthropic 错误体；固定接入参数增加一键复制。
- 控制台栏目按职责拆分：账号管理、签到与轮换、凭证与设备，去除重复按钮与重复设置项。

## 2026-12-28 — 修复即将到期口径

- Trae 最近到期只统计仍有剩余额度的额度包；`store.expiring` / `expiringLots` 以 `expire_lots` 中 `amount > 0` 的包为准。
- 总览「即将到期」按 7 天内到期的积分包计数并返回 `expiringSoonAmount`。

## 2026-12-28 — Credit Atlas 统一控制面（历史记录，部分功能后续已调整）

- 新增账号池、签到、设备身份、加密上游、虚拟 Key、流式模型网关与审计。
- 原积分看板保留在 `/?legacy=1`；首页切换为响应式 Credit Atlas 控制台。
- 管理登录使用 PBKDF2 账号密码；转发使用独立 `cp_...` Key。
- 生产仅内网/VPN 监听，不开放公网。

## 2026-12-23 — 修 localParts 的秒/毫秒混用（看板缺当前小时）

**症状**：看板「今日」柱状图只到 14 点，15/16/17 点空白，当前小时没有数据；
「近 24 小时」图的整点标签整体偏移。

**根因**：`lib/store.js` 的 `localParts(ts)` 一律按「秒」处理（`ts * 1000`），
但两类调用方传入的单位不同：

| 调用点 | 传入值 | 单位 |
|---|---|---|
| `lib/store.js:311` `deriveMiniMaxDeltas` | `t1 = Date.parse(poll_at)` | **毫秒** |
| `lib/store.js:463` `rollingHours` | 整点毫秒 | **毫秒** |
| `lib/collectors.js:239` Trae | 平台 `usage_time` | 秒 |
| `lib/collectors.js:293` WorkBuddy | `Date.parse(...) / 1000` | 秒 |

毫秒入参被当成秒再乘 1000 → 溢出成一个荒谬的日期 → 算出的 `hour` 偏 1 小时。
于是 MiniMax 的差分行（消耗主体）hour 全错：真实的 15 点被记成 14 点，
15/16/17 点在图上就空了。

**修复**：`localParts` 按阈值区分单位（`|ts| > 1e11` 视为毫秒），两种输入都正确。
`rollingHours` 的整点标签随之修正。

**影响面**：所有 `hour` 列（今日分布、近 24 小时分布、分钟明细）。
**验证**：重建后 `byHour` 出现 hour=18；`rolling24h` 标签 15:00~18:00 正确。

## 2026-12-23 — 修 MiniMax 差分推导的 hour 错位（同源问题）

见上条，两者同源，已一并修复。
