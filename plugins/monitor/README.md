# monitor — 转发流量监控插件

| 项 | 值 |
|---|---|
| 插件 ID | `monitor` |
| 名称 | 转发流量监控 |
| 版本 | 1.0.0 |
| 简介 | 近 60 秒调用量、Token 输入/输出速率、积分速率与最新请求流 |

## 功能
- 从核心 `requests` 表统计最近 60 秒：请求总数、成功/失败数、输入 Token、输出 Token、积分消耗、按上游/模型分组。
- 输出最新 20 条请求流（时间、模型、上游、状态、耗时、Token、积分）。
- 前端面板每 5 秒自动刷新（可手动刷新）。

## 接口（admin+）
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/plugins/monitor` | `{ok, plugin, totals:{requests,ok,failed,inputTokens,outputTokens,credits}, byProvider, byModel, recent:[...]}` |

## 目录结构
```
plugins/monitor/
  plugin.json  index.js  ui.js  README.md
```

## 配置项
无。

## 兼容范围
`core >= 0.3.0`（依赖 `requests` 表；表为空时返回 0 与空列表）。

## 变更记录
- 1.0.0（2027-01-01）：首个 Node 版，含 60 秒统计、请求流与前端面板。
