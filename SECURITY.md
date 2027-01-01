# 安全策略与部署边界

- 默认监听 `127.0.0.1:3100`（`HOST` 可改）；对外暴露请自行加反代与 TLS。
- 管理面 `/api/*` 用 JWT（`Authorization: Bearer`）+ HttpOnly 刷新 Cookie；网关 `/v1/*` 用虚拟 Key（`cp_` 前缀，只存 SHA-256）。
- 三级权限：`superadmin` / `admin` / `user`；管理员只能管理 `parent_admin` 名下的普通用户。
- 密码用 PBKDF2-HMAC-SHA256；敏感配置只放环境变量或 `data/`（不入库）。
- 不内置 `/mcp` 管理面、不保存 `ak_` 管理 Key、不提供 Ollama 适配。
