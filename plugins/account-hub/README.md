# account-hub — 账号中枢插件

| 项 | 值 |
|---|---|
| 插件 ID | `account-hub` |
| 名称 | 账号中枢 |
| 版本 | 1.0.0 |
| 简介 | 各平台账号统一入口：汇总视图、按平台统计启用/健康、凭据与模型目录情况 |

## 功能
- 汇总各平台（WorkBuddy / Trae / MiniMax / DeepSeek …）账号状态：账号总数、启用数、健康数、凭据是否齐备。
- 数据来源：核心 `platform.json` 的 `accounts`（0.2.x 兼容结构）与内嵌 DSH 运行时已注册 provider / 模型数；无账号池数据时返回空态而不是报错。
- 按平台给出：账号数 / 启用 / 健康 / 模型数。

## 接口（由插件注册，admin+）
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/plugins/account-hub`、`/api/plugins/account-hub/summary` | `{totals:{accounts,enabled,healthy,platforms}, platforms:[{id,name,accounts,enabled,healthy,models}]}` |

## 目录结构
```
plugins/account-hub/
  plugin.json  index.js  ui.js  README.md
```

## 配置项
无。

## 兼容范围
`core >= 0.3.0`。账号池数据来自核心 `platform-state`；凭据文件由核心 `syncDshCredentials` 桥接给 DSH 插件。

## 变更记录
- 1.0.0（2027-01-01）：首个 Node 版，含汇总接口与前端面板。
