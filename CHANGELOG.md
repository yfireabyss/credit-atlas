# credit-mcp 变更记录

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

**注意**：本项目不在 git 版本管理下，改动前请手工备份（`*.bak-*`）。

## 2026-12-23 — 修 MiniMax 差分推导的 hour 错位（同源问题）

见上条，两者同源，已一并修复。
