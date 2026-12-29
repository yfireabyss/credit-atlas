# Credit Atlas 项目规约

## 后端技术栈（已变更）

- **后端全栈变更为 Python 3.12 + FastAPI + PyMySQL**，不再使用 Node.js。
- 入口：`backend_py/app/main.py`（`uvicorn app.main:app --host 0.0.0.0 --port 3100`），镜像 `backend_py/Dockerfile`（`python:3.12-slim`），镜像名 `credit-pool-service-mcp:2.0-py`。
- 保留前端静态容器 `credit-pool-service-frontend`（Python 静态服务 + 反向代理，`API_TARGET=http://credit-pool-service-mcp:3100`）；保留 MySQL 容器 `credit-pool-service-mysql`（`credit_mcp` 库）。
- 容器间一律按 Compose 服务名 DNS 寻址：`credit-pool-service-mysql:3306`、`http://credit-pool-service-mcp:3100`，禁止在源码中硬编码容器 IP。
- 容器/镜像/Compose 项目名统一以 `credit-pool-service` 为前缀：`credit-pool-service-mcp`、`credit-pool-service-frontend`、`credit-pool-service-mysql`。
- 数据兼容：直接复用 `/app/data/platform.json`、`/app/data/users.json` 等既有文件与 MySQL 表，不得重建或覆盖；`/api` 与 `/v1` 双前缀保持接口路径不变。

## 守卫与提交

- 提交前必须运行 `bash scripts/guard.sh`（Python 语法、入口一致性、相对 import、OpenAPI、硬编码 IP、pytest 单测、前端接口覆盖），纯 Python 实现，不再依赖 Node.js/npm，不通过不提交。
- 前端为 `frontend/console.html`（浏览器原生 JS）与 `frontend/server.py`（Python 标准库静态服务+反向代理）；插件 UI 模块 `plugins/ui/*.js` 仅在浏览器运行，不构成 Node 后端依赖。
- 有远程仓库时先 `git pull` 后提交；提交信息用简体中文。
- 不修改 `docs/openapi.yaml` 时不绕过 OpenAPI 守卫。
