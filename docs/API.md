# Credit Atlas 0.3.0 API

所有 `/api/*` 需 `Authorization: Bearer <JWT>`（`/api/login` 除外）。管理员接口要求 admin/superadmin。

## 认证
| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/login` | `{username,password}` → `{ok,token,access_token,session}` + `ct_refresh` Cookie |
| POST | `/api/auth/refresh` | Cookie 换取新 token |
| POST | `/api/auth/logout` | 撤销当前会话 |
| GET | `/api/me` | 当前用户、用量、积分 |

## 用户与积分
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/users` | 登录 | admin 只看名下 user，user 只看自己 |
| POST | `/api/users` | admin+ | 创建用户（admin 只能建 role=user） |
| PATCH | `/api/users/:name` | admin+ | 改 disabled/role/parent_admin/password |
| DELETE | `/api/users/:name` | admin+ | 删除用户（admin 只可删名下 user） |
| POST | `/api/users/:name/credits` | admin+ | `{delta,reason}` 充值/扣减，落 `credits_detail` |
| GET | `/api/users/:name/credits` | 本人或上级 | 积分流水 |
| GET | `/api/me/credits` | 登录 | 自己的流水 |

## 封堵
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/blocks` | admin+ | 生效中的封堵 |
| POST | `/api/blocks` | admin+ | `{scope:user\|user_model\|user_provider,user_id,model_id?,provider_id?,minutes?,reason?}` |
| DELETE | `/api/blocks/:id` | admin+ | 解封 |

## 模型与倍率
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/models` | 登录 | 已暴露模型 + `effectiveMultiplier`（不含供应商名） |
| PATCH | `/api/models/:id` | admin+ | 改 `exposed` / `alias` / `multiplier` / `displayName` |
| GET | `/api/rates` | 登录 | 倍率覆盖表 |
| POST | `/api/rates` | admin+ | `{model_id,multiplier,username?}`（username 空=全局） |

## 虚拟 Key
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/platform/virtual-keys` | 登录 | 列表（不含明文与 hash） |
| POST | `/api/platform/virtual-keys` | admin+ | 创建，返回一次明文 `secret`（`cp_...`） |

## Wiki
| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/wiki` | 登录 | 按角色过滤的页面列表 |
| GET | `/api/wiki/:slug` | 登录 | 越级 403 |
| POST | `/api/wiki` | admin+ | superadmin 可写任意级别；admin 只能写 admin 级 |

## 监控
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/monitor/summary` | `{onlineUsers,usersTotal,inFlight,requests24h,totalRequests,qps,tokensPerSec,perUser,perModel,perProvider}` |

## 网关（虚拟 Key `cp_...`）
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1` | 服务名 + 协议清单 |
| GET | `/v1/health` | 健康检查 |
| GET | `/v1/models` | 已暴露模型（带 `credit_multiplier`） |
| POST | `/v1/chat/completions` | OpenAI Chat Completions（封堵/积分/上游转发） |
| POST | `/v1/responses`、`/v1/messages`、`/v1/search`、`/v1/audio/*` | 0.3.0 预留 |

错误形状：`{"error":{"message","type","code"}}`。
