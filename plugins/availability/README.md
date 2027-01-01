# availability — 可用性列表插件

| 项 | 值 |
|---|---|
| 插件 ID | `availability` |
| 名称 | 可用性列表 |
| 版本 | 1.0.0 |
| 简介 | 按「模型」与「账号」两个维度给出可用 / 不可用清单，支持立即检测（探活）与重置 |

## 功能
- **可用模型清单 / 不可用模型清单**：数据来自 `model_availability` 表。转发（`/v1/chat/completions`）成功会把候选标为可用、失败标为不可用（带原因与耗时），清单实时反映。
- **可用账号清单 / 不可用账号清单**：数据来自 `account_availability` 表。
- **立即检测**：对 DSH 运行时已注册的每个 provider 调 `listModels` 探活，成功列出模型标可用、失败标不可用并记原因。
- **重置**：清空两份清单（回到「未知=可用」状态）。

## 安装与更新
- 自研插件管理器（`#/inhouse-plugins`）：安装 / 启用 / 停用 / 更新 / 卸载。
- 发布：本目录 `plugins/availability/` 随仓库提交；部署端更新后重启生效。

## 依赖
- 核心提供 `helpers.requireAdmin` / `helpers.availability` / `helpers.dsh`；无额外环境变量。

## 接口（由插件注册，admin+）
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/plugins/availability` / `/api/plugins/availability/overview` | 总览 `{accounts:{available,unavailable}, models:{available,unavailable}, totals}` |
| POST | `/api/plugins/availability/probe` | 立即检测（探活），返回各 provider 结果 + 最新总览 |
| POST | `/api/plugins/availability/reset` | 重置清单 |

## 目录结构
```
plugins/availability/
  plugin.json  插件清单
  index.js     后端（activate(ctx) 注册路由）
  ui.js        前端面板（mount(root, ctx)）
  README.md    本说明书
```

## 配置项
无（不需要配置；检测对象为 DSH 运行时已装 provider 与其模型）。

## 兼容范围
`core >= 0.3.0`（依赖核心 `availability` 模块与 `inhouse-loader`）。

## 变更记录
- 1.0.0（2027-01-01）：首个 Node 版，含可用/不可用模型与账号清单、立即检测、重置、前端面板。
