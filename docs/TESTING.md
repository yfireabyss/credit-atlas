# 测试说明

## 运行方式

```bash
npm test        # 运行全部测试（Node.js 内置 node:test）
npm run check   # 语法检查 server.js + 全部测试
```

测试文件：

| 文件 | 覆盖内容 |
|---|---|
| `lib/platform.test.js` | 设备身份派生/轮换、账号配置持久化、上游密钥加密与不泄露、虚拟 Key 认证/吊销/永久删除、网关流式与非流式转发、故障切换、预算与速率限制、上游测试超时、responses 流式、设置校验与定时器生命周期、账号轮换、模型目录合并与暴露、统一模型调度与全失败报错、WorkBuddy 直连轮换、三档自动模式、模型排序与实时费率刷新 |
| `lib/console.test.js` | 控制台各页面与导航、平台配色、旧看板能力迁移、内联 JavaScript 语法、唯一入口（添加账号/续期/签到/全部签到各 1 个）、不再出现 MiniMax |
| `lib/expiry.test.js` | Trae 最近到期只统计仍有余额的积分包、`expiringLots` / `expiring` 口径、历史 MiniMax 数据不进入任何统计 |
| `lib/anthropic.test.js` | Anthropic 请求/响应/SSE 转换、`/v1/messages` 与 `count_tokens` 端点、固定供应商名 `Credit Atlas`、手动账号导入/删除、续期失败与成功路径、控制台账号管理路由可达 |

## 测试约定

- 所有测试只访问本机回环服务器（`127.0.0.1` 随机端口）或内存/临时目录，不访问外网、不读写生产数据。
- 每个测试通过 `t.after` 清理临时目录、关闭 HTTP 服务与 `PlatformService`。
- 涉及时间的断言使用相对当前时间（`Date.now() ± n 天`），避免写死日期。
- 平台测试的凭据通过 `credentials.listCredentials()` 注入夹具；手动导入测试通过设置 `process.env.CRED_DIR` 指向临时目录。
- 需要替换上游时使用 `service.fetch = stubFetch` 或 `globalThis.fetch = ...`，并在 `t.after` 恢复原函数。

## 新增测试

1. 在对应 `lib/<模块>.test.js` 中追加 `test('中文描述', ...)`；
2. 若新增模块测试文件，把它加入 `package.json` 的 `test` 与 `check` 脚本；
3. 运行 `npm run check` 确认全部通过后再提交。

## 端到端/浏览器验证（可选）

仓库外的临时验证脚本可用 Playwright 访问运行中的服务：登录 → 切换各栏目 → 检查页面标题、按钮唯一性与关键 KPI。验证脚本不提交到仓库，统一放在 `.tmp/` 目录。

## 调试小工具

- `node --check <文件>`：语法检查单个文件。
- `node --test --test-name-pattern="关键字" lib/xxx.test.js`：只跑某个测试。
- `curl http://127.0.0.1:3100/health`：确认服务健康。
- 数据库为 SQLite（`data/usage.sqlite`），可用 Node 内置 `node:sqlite` 或 `sqlite3` 只读查看。
