# Credit Atlas 项目规约

## 技术栈

- 后端：Python 3.12 + FastAPI + PyMySQL，入口 `backend_py/app/main.py`。
- 容器：`backend_py/Dockerfile`（`python:3.12-slim`），镜像 `credit-atlas-mcp:0.2.1`。
- 前端静态容器 `credit-atlas-frontend`（Python 标准库静态服务 + 反向代理，`API_TARGET=http://credit-atlas-mcp:3100`）。
- 数据库容器 `credit-atlas-mysql`（MySQL，`credit_mcp` 库）。
- 容器间一律按 Compose 服务名 DNS 寻址：`credit-atlas-mysql:3306`、`http://credit-atlas-mcp:3100`，禁止在源码中硬编码容器 IP。
- 项目名统一以 `credit-atlas` 为前缀。

## 数据

- 运行时数据位于 `DATA_DIR`（容器内 `/app/data`）：`platform.json`、`users.json`、`apikeys.json`、`plugin-manager.json` 等 JSON 文件与 MySQL 表，更新时不得重建或覆盖。
- `CRED_DIR`（默认 `/app/data/credentials`）存放平台凭据；`.env` 存放部署密钥，均不进入版本库。

## 守卫与提交

- 提交前必须运行 `bash scripts/guard.sh`：Python 语法、入口一致性、相对 import、OpenAPI、硬编码 IP、pytest 单测、前端接口覆盖；不通过不提交。
- 前端为 `frontend/console.html`（浏览器原生 JS）与 `frontend/server.py`（Python 标准库静态服务 + 反向代理）；插件 UI 模块 `plugins/ui/*.js` 仅在浏览器运行。
- 有远程仓库时先 `git pull` 后提交；提交信息用简体中文。
- 改代码后需运行 `python3 scripts/gen_manifest.py` 重新生成 `deploy/manifest.json`，否则指纹校验会失败。
