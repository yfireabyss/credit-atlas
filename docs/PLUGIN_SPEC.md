# Credit Atlas 插件开发规范（v1）

本规范参考 DSH（DeepSeek Harness）的 Cordis 插件/包布局设计，并结合本项目 Node.js 运行时落地：

- **每个功能都是一个独立插件**（后端路由 + 可选前端 UI 模块）。
- **插件通过目录挂载热插拔**：`PLUGIN_DIR=/app/plugins`（宿主 `./plugins`），新增或修改 `.js` 后自动 reload，不重启后端容器、不中断 `/v1/*` 转发链路。
- **插件失败隔离**：单个插件加载失败只记录日志并跳过，不影响其他插件与核心服务。

## 1. 插件文件结构

```
plugins/
  <plugin-id>.js          # 后端插件入口（必须，顶层 *.js）
  ui/<plugin-id>.js       # 可选：前端 UI 模块（ES Module）
  <plugin-id>/            # 可选：插件私有资源目录
```

- 文件名建议与 `id` 一致，只允许 `[a-zA-Z0-9_-]`。
- 后端入口路径：`/app/plugins/<file>.js`。
- 前端模块 URL：`/api/ui/plugins/<plugin-id>/module`（由后端读取 `plugins/ui/<plugin-id>.js` 返回，`Content-Type: text/javascript`）。

## 2. 后端插件入口契约

```js
export const plugin = {
  id: 'provider-registry',          // 必填，唯一，[a-zA-Z0-9_-]
  name: '上游模型供应商插件',         // 展示名
  version: '1.0.0',                 // 语义化版本
  apiVersion: 1,                    // 插件 API 版本，目前仅支持 1
  description: '...',               // 功能说明
  capabilities: ['providers', 'accounts', 'login'], // 能力标签（供前端/管理页展示）
  ui: {                             // 可选：前端热插拔页面描述
    id: 'hello-ui',
    title: '示例插件页',
    description: '...',
    module: '/api/ui/plugins/hello-ui/module',
    icon: 'bolt',
  },
  // 生命周期：onLoad(ctx) 或 apply(ctx, config)
  onLoad(ctx) {
    ctx.registerRoute('GET', '/api/plugins/hello-ui', async (req) => ({ ok: true }));
  },
};
```

同时兼容 Cordis 风格导出：`export function apply(ctx, config) {}`、`export const inject = [...]`、`export const Config = {...}`（按文件名为 `id`，配置注入目前为 `{}`）。

### ctx 能力

| 成员 | 说明 |
|---|---|
| `ctx.registerRoute(method, path, handler)` | 注册后端 HTTP 路由；`handler({ req, url, body }) => object`（自动 JSON 响应）。推荐命名空间 `/api/plugins/<id>/*`。 |
| `ctx.platform` | 核心平台服务（账号、模型目录、网关、计费钩子等） |
| `ctx.auth` | 认证/用户/API Key 模块 |
| `ctx.store` | 用量统计 Store（MySQL） |
| `ctx.cache` | Redis/内存缓存 |
| `ctx.rbac` | RBAC 策略 |
| `ctx.taskPlugins` | JS 任务插件运行时 |
| `ctx.logger` | 日志（默认 console） |
| `ctx.effect(fn)` / `ctx.on(event, fn)` | 预留生命周期/事件钩子（v1 不主动触发，供后续版本） |

### 路由与安全约定

- 核心路由 `/api/platform/*`、`/api/users`、`/api/auth/*`、`/v1/*` 保留给核心与内建业务，不通过插件重复注册。
- 插件路由 `/api/plugins/<id>/*` 中，只有白名单（`framework-status`、`provider-registry`、`monitor`、`analytics`、`user-management`、`relay`、`hotcheck-test`、`hello-ui`）允许匿名只读；其他插件路由默认需要管理员 JWT。
- 禁止在插件内写死容器/宿主 IP（由 `NETWORKING.md` 约定，`scripts/guard.sh` 会拦截）。

## 3. 前端 UI 插件契约

后端在 `plugin.ui.module` 声明模块路径；前端控制台登录后调用 `GET /api/ui/plugins` 获取清单，动态添加侧栏「插件」分组导航并 `import()` 模块。

```js
// plugins/ui/<id>.js
export function mount(root, ctx) {
  root.innerHTML = '<section class="card">...</section>';
  // 可异步调用 ctx.api('/api/plugins/<id>/...') 获取数据
  return () => { /* 可选清理函数：离开视图时调用 */ };
}
```

`ctx` 提供：`api(path, options)`（自动带 JWT/API_BASE）、`apiUrl(path)`、`toast(title,msg,type)`、`esc(text)`、`icon(name)`、`state`。

前端插件要求：
- 所有用户可见文本建议走 `ctx`/现有 i18n key 或简中，样式沿用 `.card / .card-head / .card-body / .kpi-grid` 等主题类；
- 不替换应用根节点、不阻塞主视图、异步请求需在 cleanup 中标记失效（示例见 `plugins/ui/hello-ui.js`）；
- 模块加载失败只在当前页面显示错误，不影响控制台其他功能。

## 4. 从 DSH 借鉴的架构要点

| DSH（Cordis）机制 | 本项目落地 |
|---|---|
| bundle/package + manifest 声明 | 插件文件 `export const plugin`（id/name/version/apiVersion/capabilities/ui） |
| `apply(ctx, config)` 生命周期与 registrations-as-effects | `apply/onLoad` + `ctx.registerRoute`；预留 `ctx.effect/on` |
| 按依赖 `inject` 决定是否激活 | `capabilities` 能力声明；核心 ctx 已注入平台服务 |
| Host 插件 + Client 插件（UI 模块）分离 | 后端 `plugins/*.js` + 前端 `plugins/ui/*.js` 动态 import |
| 插件安装/启停/重载状态持久化 | 目录只读挂载 + 每 60s 文件哈希检测，自动 reload；UI 显示清单来自 `/api/plugins` |
| 配置 schema `Config` 校验与展示 | 当前 v1 由插件自行定义/读取 config（后续可加 JSON Schema 校验与管理页） |
| 插件页面列表与元数据（title/description/icon） | `/api/ui/plugins` 与 `/api/plugins` 返回 `ui` 元数据 |

## 5. 生命周期与热加载

1. 启动：`server.js` 扫描 `/app/plugins/*.js`，逐个 `import()` 并调用 `onLoad/apply`；成功则把路由写入运行时路由表，失败仅打印 `[plugins] load failed <file> ...`。
2. 热加载：`lib/hot-reload.js` 每 `HOT_RELOAD_INTERVAL_MS`（默认 60000ms）比较插件目录文件 mtime/size + 内容哈希；变化时调用 `loadBackendPlugins()` 原子替换路由表，不重启容器、不断开已建立连接。
3. 原子性：新路由表全部构建完成后才替换旧表；加载中的请求继续使用旧 handler，避免转发链路中断。
4. UI 更新：新增/修改 `plugins/ui/<id>.js` 后前端刷新即生效（`cache-control: no-store`）。

## 6. 示例

参见 `plugins/hello-ui.js` + `plugins/ui/hello-ui.js`：新增后端路由 `GET /api/plugins/hello-ui` 与前端页面「示例插件页」，无需重建任何容器。
