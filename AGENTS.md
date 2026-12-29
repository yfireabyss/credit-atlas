# Credit Atlas 项目规约

## 后端技术栈（已变更）

- **后端全栈变更为 Python 3.12 + FastAPI + PyMySQL**，不再使用 Node.js。
- 入口：`backend_py/app/main.py`（`uvicorn app.main:app --host 0.0.0.0 --port 3100`），镜像 `backend_py/Dockerfile`（`python:3.12-slim`），镜像名 `credit-mcp:2.0-py`。
- 保留前端静态容器 `credit-frontend`（Python 静态服务 + 反向代理，`API_TARGET=http://credit-mcp:3100`）；保留 MySQL 容器 `credit-mysql`（`credit_mcp` 库）。
- 容器间一律按 Compose 服务名 DNS 寻址：`mysql:3306`、`http://credit-mcp:3100`，禁止在源码中硬编码容器 IP。
- 数据兼容：直接复用 `/app/data/platform.json`、`/app/data/users.json` 等既有文件与 MySQL 表，不得重建或覆盖；`/api` 与 `/v1` 双前缀保持接口路径不变。

## 守卫与提交

- 提交前必须运行 `bash scripts/guard.sh`（语法、Python 入口一致性、import、OpenAPI、硬编码 IP 与单元测试），不通过不提交。
- 有远程仓库时先 `git pull` 后提交；提交信息用简体中文。
- 不修改 `docs/openapi.yaml` 时不绕过 OpenAPI 守卫。
