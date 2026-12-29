#!/usr/bin/env bash
# 部署前守卫：空文件 / 语法 / Python 入口一致性 / 本地 import / OpenAPI / 硬编码 IP / 单元测试
set -euo pipefail
cd "$(dirname "$0")/.."
echo "[guard] 1/7 检查空文件（JS / PY）"
# __init__.py 允许为空（Python 包标记）；排除依赖与临时目录
EMPTY=$(find . -path ./node_modules -prune -o -path ./.git -prune -o -path ./.tmp -prune -o \( -name '*.js' -o -name '*.py' \) ! -name '__init__.py' -size 0 -print)
if [ -n "$EMPTY" ]; then echo "空文件：$EMPTY"; exit 1; fi
echo "[guard] 2/7 语法检查（JS + Python）"
for f in server.js frontend/server.js lib/*.js lib/providers/*.js plugins/*.js; do node --check "$f"; done
python3 -m py_compile backend_py/app/*.py frontend/server.py plugins/py/*.py
echo "[guard] 2b/7 Python 入口一致性检查"
for f in backend_py/app/main.py backend_py/Dockerfile frontend/server.py; do
  [ -s "$f" ] || { echo "缺少或为空：$f"; exit 1; }
done
[ -s frontend/console.html ] || { echo "frontend/console.html 为空"; exit 1; }
grep -q 'FROM python:3.12-slim' frontend/Dockerfile || { echo "frontend/Dockerfile 不是 Python 前端镜像"; exit 1; }
grep -q 'CMD \["python", "server.py"\]' frontend/Dockerfile || { echo "frontend/Dockerfile 未以 python server.py 启动"; exit 1; }
grep -q 'API_TARGET=http://credit-mcp:3100' frontend/Dockerfile || { echo "frontend/Dockerfile 未使用服务名 API_TARGET"; exit 1; }
echo "[guard] 3/7 本地 import 完整性检查"
node scripts/check-imports.mjs
echo "[guard] 4/7 OpenAPI 文档校验"
node scripts/check-openapi.mjs
echo "[guard] 5/7 源码硬编码容器/宿主 IP 检查"
if grep -rnE "172\.19\.|192\.168\.(188\.11|1\.5)" server.js lib frontend plugins 2>/dev/null; then echo "发现硬编码 IP"; exit 1; fi
echo "[guard] 6/7 单元测试（Python）"
python3 -m pytest -q backend_py/tests
echo "[guard] 7/7 单元测试（Node 插件/库）"
npm test >/dev/null
echo "[guard] PASS"
