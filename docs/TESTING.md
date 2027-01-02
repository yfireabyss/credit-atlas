# 测试（0.3.0）

```bash
npm run build
node dist/cli.js guard        # tsc --noEmit + 移除能力扫描 + node --test dist/tests/*.test.js
node --test dist/tests/*.test.js
```

当前 35 项测试全部通过（`node dist/cli.js guard` 输出 `[guard] PASS`）：

- `smoke.test.ts`：PBKDF2 口令兼容、JWT HS256、SQLite 种子、内置 Wiki 分级、HTTP 登录/鉴权、封堵、倍率生效
- `gateway.test.ts`：虚拟 Key、`/v1/models` 倍率、chat 转发与扣费、封堵 403、协议转发（responses/messages）、user_provider 封堵与过期
- `market.test.ts`：DSH 市场模型接入类筛选
- `acceptance.test.ts`：三级权限越权 403、封堵三种 scope 与到期、模型 exposed/倍率/无供应商字段、Wiki 三级可见、`/v1` 品牌与协议、无 `/mcp`·Ollama·`ak_` 断言、单端口断言、DSH 市场安装二次校验、监控字段、`/api/models` 无供应商字段
- `dsh-relay.test.ts`：OpenAI⇄DSH 协议转换、图片 400、`collectDsh` 聚合、非流式走 DSH 且扣费/记录、流式 SSE（含 `[DONE]` 与 include_usage）、封堵 403 / 余额 402、DSH 模型对外声明选择
- `public-models.test.ts`：自动挡一键声明全部上游模型、同 id 多 provider 合并候选链、自定义对外名与多候选故障转移（首个失败自动下一个）、全失败 503 `model_unavailable`
- `inhouse-plugins.test.ts`：自研插件市场扫描、安装/启停/更新/卸载、普通用户 403

## 0.4.0 e2e 回归基线
运行：`CHROME_BIN=/usr/bin/microsoft-edge node scripts/e2e-smoke.mjs`（可设 `ATLAS_URL`、`ATLAS_PASS`）。
零额外依赖，CDP 协议驱动，覆盖 12 项：登录页密码框可编辑、登录进入控制台、服务端分页（共 39 条 15/页）、每页 30 条切换、Trae 能力开关即时渲染、Trae 上下文分档下拉、Trae 识图能力跟随上游、渠道页模块化加载、兑换码页模块化加载、系统任务页模块化加载、声明与上游表一致性、请求策略删除。

## 0.4.1 移动端/平板适配（Vant Tabbar + 卡片视图 + pure-admin 响应式结构参考）
- 参考来源：Vant Grid/Tabbar 语义（youzan/vant）、vue-pure-admin 的 deviceDetection/isMobile 移动端布局切换。
- ≤1100px 平板收窄侧栏；≤900px 抽屉侧栏+遮罩、底部导航栏（当前顶级下主要页面+更多）、顶部场景条、弹窗全屏、宽表横滚；≤520px 两列 KPI、卡片视图（宽表自动转卡片，td[data-label]）。
- 契约测试：responsive.test.ts（6 项）+ frontend-contract 新增 1 项，总计 107/107 PASS。

## 0.4.1 移动端 e2e（`scripts/e2e-mobile.mjs`，24 项）
运行：`CHROME_BIN=/usr/bin/microsoft-edge node scripts/e2e-mobile.mjs`（CDP + Emulation 模拟 390×844 / 768×1024 / 1024×768 视口）。
覆盖：手机登录页可输入密码、登录进入控制台、三视口无横向溢出、底部 Tabbar 4 项（46px 紧凑 / 图标 15px / 无悬浮遮挡按钮）、场景条当前顶级、场景条视图切换按钮、手机端隐藏桌面标签条、仪表盘两栏折叠单列、平板竖屏抽屉导航、平板横屏桌面侧栏+底栏隐藏、顶级切换（网关运行→账号与访问）、底栏随分组更新、底栏进入用户页、更多抽屉按分组宫格、抽屉点选进 API Key 管理、卡片视图宽表转卡片（td[data-label]）、卡片视图无溢出、场景条打开抽屉侧栏、选择顶级后自动收起、手机弹窗接近全屏。
桌面 `scripts/e2e-smoke.mjs` 现固定 1440×900 视口运行。

## 0.4.1 15 天免密与访问令牌自动刷新（`src/tests/remember.test.ts`，5 项）
- 登录勾选「15 天内免密登录」→ `rememberDays: 15` 写入会话 15 天与 `ct_refresh` Cookie `Max-Age=1296000`；未勾选为 1 天。
- 访问令牌（JWT）15 分钟过期后：`api()` 在 401 时调用 `/api/auth/refresh`（并发合并一次）换新令牌并重放原请求，用户无感。
- `/api/auth/refresh` 走滑动续期：同一 refresh Cookie 顺延 15 天，无需重新输入密码。
- 启动入口 `startApp()`：有未过期免密标记走 boot；无 token 但刷新 Cookie 仍在时用 Cookie 兜底换令牌，免密继续有效。
- 改密后旧访问令牌立即 401（pv 版本号），刷新 Cookie 可换到新版本令牌。
