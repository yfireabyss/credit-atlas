# 自研插件开发与发布文档（0.3.0）

本文档是**自研插件**（不走 DSH 官方插件市场的内部插件）的开发、发布与更新规范。
DSH 兼容插件（官方市场模型接入类）由另一套「DSH 插件管理」负责，不在此列。

## 一、目录与版本线

- 每个自研插件一个独立目录：`plugins/<插件id>/`，放在本仓库 `plugins/` 目录下。
- 每个插件**独立版本号、独立开发线**：`plugin.json` 里的 `version` 由该插件自己维护，不与核心版本绑定。
- 目录内**必须**包含：
  - `plugin.json` — 插件清单（见下）
  - `README.md` — **插件说明书**（每个插件必须有自己的说明文档，见第四节）
  - 插件源码文件（`entry` 指定的入口，如 `index.js`）

## 二、plugin.json 清单

```json
{
  "id": "my-plugin",
  "name": "我的插件",
  "version": "1.0.0",
  "description": "一句话说明",
  "entry": "index.js"
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 插件唯一标识，`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`；缺省取目录名 |
| `name` | 否 | 显示名（缺省用 id） |
| `version` | 否 | 该插件自己的版本号（缺省 0.0.0） |
| `description` | 否 | 一句话说明 |
| `entry` | 否 | 入口文件相对路径 |

## 三、发布与更新途径

- **发布** = 把插件源码更新到本仓库 `plugins/<插件id>/`（改 `version`、更新 `README.md`），随核心仓库提交并推送。
- **安装/更新** = 部署端在控制台「自研插件管理」页（`#/inhouse-plugins`）或调用 API，
  从本仓库 `plugins/` 目录扫描并复制到 `DATA_DIR/plugins/<插件id>/`：
  - `GET /api/inhouse-market` — 扫描仓库 `plugins/`（含 installed/updatable 状态）
  - `GET /api/inhouse-plugins` — 已安装列表
  - `POST /api/inhouse-plugins/install` `{id}` — 安装
  - `POST /api/inhouse-plugins/update` `{id}` — 更新（重新复制最新源文件；市场版本变化时显示「可更新」）
  - `POST /api/inhouse-plugins/toggle` `{id, enabled}` — 启用/停用
  - `POST /api/inhouse-plugins/remove` `{id}` — 卸载
- 状态存 SQLite 表 `inhouse_plugins(id, name, version, enabled, source, installed_at, updated_at)`。
- 该管理器与 **DSH 兼容插件管理器**（`/api/dsh-market` + `/api/dsh-host/*`，前端「DSH 插件管理」）并行、互不影响。

## 四、每个插件的说明书要求（强制）

每个 `plugins/<插件id>/README.md` 必须包含并保持与实际相符：

1. 插件 ID、名称、当前 `version`、一句话简介
2. 功能列表与适用场景
3. 安装/更新方式（自研插件管理器）与启用/停用
4. 依赖与环境变量（如有）
5. 配置项与默认值（如有）
6. 入口文件与目录结构
7. 暴露的 HTTP 路由 / 前端页面（如有）
8. 变更记录（版本 → 变更）
9. 与核心版本的兼容范围（如 `core >= 0.3.0`）

## 五、当前自研插件清单（本次发布审核结果）

| 插件 ID | 目录 | 说明书 | 实际状态 |
|---|---|---|---|
| （无） | — | — | 本仓库 `plugins/` 目录当前**没有内置自研插件**（只有 `plugins/README.md` 规范文件），因此不存在“插件说明书与实际不符”的问题；0.2.x 的旧 Python 插件已随 0.3.0 整体移除 |

> 内核自带能力（网关、模型管理、用户/积分、封堵、Wiki、监控、两套插件管理器等）位于 `src/` 核心，不属于自研插件目录。
> 后续新增自研插件时，请按本规范在 `plugins/<插件id>/` 提交 `plugin.json`、源码与 `README.md`，并在上表登记。

## 0.3.0 自研插件新约定（Node 版）
- 目录：`plugins/<id>/{plugin.json,index.js,ui.js,README.md}`。
- 后端 `index.js`：`export function activate(ctx)`；`ctx = { app, registerRoute(method, path, handler), db, settings, pluginId, meta, helpers }`；`helpers.requireAdmin(req, reply)` 做管理员校验；`helpers.availability / helpers.dsh / helpers.platform` 可用。
- 前端 `ui.js`：`export function mount(root, ctx)`；`ctx = { api, esc, toast, fmt }`；由前端动态 import 后挂载。
- 已安装（`DATA_DIR/plugins/<id>/`）且 `enabled=1` 的插件在进程启动时加载；停用/卸载后重启生效。
- 当前内置 4 个：`account-hub` / `account-rotation` / `availability` / `monitor`。
