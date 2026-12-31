#!/usr/bin/env bash
# 部署前守卫（Python 全栈）：空文件 / 语法 / 入口一致性 / import / OpenAPI / 硬编码 IP / 单测 / 前端接口覆盖
set -euo pipefail
cd "$(dirname "$0")/.."
echo "[guard] 1/7 检查空 Python 文件"
EMPTY=$(find backend_py frontend plugins scripts -name '*.py' ! -name '__init__.py' -size 0 -print 2>/dev/null | grep -v __pycache__ || true)
if [ -n "$EMPTY" ]; then echo "空文件：$EMPTY"; exit 1; fi
echo "[guard] 2/7 Python 语法检查"
python3 -m py_compile backend_py/app/*.py backend_py/app/routers/*.py frontend/server.py plugins/*/backend/plugin.py scripts/*.py
echo "[guard] 2b/7 Python 入口一致性检查"
for f in backend_py/app/main.py backend_py/Dockerfile frontend/server.py; do
  [ -s "$f" ] || { echo "缺少或为空：$f"; exit 1; }
done
[ -s frontend/console.html ] || { echo "frontend/console.html 为空"; exit 1; }
grep -q 'FROM python:3.12-slim' frontend/Dockerfile || { echo "frontend/Dockerfile 不是 Python 前端镜像"; exit 1; }
grep -q 'CMD \["python", "server.py"\]' frontend/Dockerfile || { echo "frontend/Dockerfile 未以 python server.py 启动"; exit 1; }
grep -q 'API_TARGET=http://credit-atlas-mcp:3100' frontend/Dockerfile || { echo "frontend/Dockerfile 未使用服务名 API_TARGET"; exit 1; }
grep -q 'FROM python:3.12-slim' Dockerfile || { echo "根 Dockerfile 不是 Python 后端镜像"; exit 1; }
echo "[guard] 3/7 本地 import 完整性检查"
python3 scripts/check_imports.py
echo "[guard] 4/7 OpenAPI 文档校验"
python3 scripts/check_openapi.py
echo "[guard] 5/7 源码硬编码容器/宿主 IP 检查"
if grep -rnE "172\.19\.|192\.168\.(188\.11|1\.5)" backend_py frontend/server.py plugins scripts 2>/dev/null; then echo "发现硬编码 IP"; exit 1; fi
echo "[guard] 6/7 Python 单元测试"
python3 -m pytest -q backend_py/tests
echo "[guard] 7/7 前端控制台接口覆盖检查"
python3 scripts/check_console_api.py
echo "[guard] PASS"
