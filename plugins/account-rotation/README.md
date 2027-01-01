# account-rotation — 账号轮换策略插件

| 项 | 值 |
|---|---|
| 插件 ID | `account-rotation` |
| 名称 | 账号轮换策略 |
| 版本 | 1.0.0 |
| 简介 | 账号轮换策略配置：多级优先级 / 权重 / 轮询 / 最久未用 / 自定义策略，冷却阈值与运行态 |

## 功能
- 策略配置存 SQLite `rotation_config`（id=`default`，JSON：`{strategy, cooldownMs, priorityField, weightField, enabled}`）。
- `strategy` 可选：`priority`（按优先级字段）、`weight`（按权重）、`round_robin`（轮询）、`lru`（最久未用）、`custom`。
- 当前无账号池数据时返回默认配置（不报错），配置可供其它组件读取。

## 接口（admin+）
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/platform/account-rotation` | 读配置 `{config, schema}` |
| PATCH | `/api/platform/account-rotation` | 更新配置（校验 strategy 合法、cooldownMs ≥ 0），返回新配置 |
| POST | `/api/platform/account-rotation/reset` | 恢复默认配置 |

## 目录结构
```
plugins/account-rotation/
  plugin.json  index.js  ui.js  README.md
```

## 配置项
- `strategy`：枚举；`cooldownMs`：非负整数（毫秒）；`priorityField`/`weightField`：字段名；`enabled`：布尔。

## 兼容范围
`core >= 0.3.0`。

## 变更记录
- 1.0.0（2027-01-01）：首个 Node 版，含配置读写、重置与前端面板。
