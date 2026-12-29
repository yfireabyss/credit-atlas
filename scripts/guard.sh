#!/usr/bin/env bash
# 部署前守卫：空文件 / 语法 / 硬编码 IP / 测试，必须全部通过才允许部署
set -euo pipefail
cd "$(dirname "$0")/.."
echo "[guard] 1/6 检查空 JS 文件"
EMPTY=$(find . -path ./node_modules -prune -o -path ./.git -prune -o -name '*.js' -size 0 -print)
if [ -n "$EMPTY" ]; then echo "空文件：$EMPTY"; exit 1; fi
echo "[guard] 2/6 语法检查"
for f in server.js frontend/server.js lib/*.js lib/providers/*.js plugins/*.js; do node --check "$f"; done
echo "[guard] 2b/6 入口文件一致性检查"
grep -q "loadBackendPlugins" server.js || { echo "server.js 不是后端入口（缺少 loadBackendPlugins）"; exit 1; }
if grep -q "credit-frontend listening" server.js; then echo "server.js 被前端入口覆盖"; exit 1; fi
grep -q 'CMD \["node", "server.js"\]' Dockerfile || { echo "根 Dockerfile 不是后端 Dockerfile"; exit 1; }
grep -q "frontend/server.js" frontend/Dockerfile || { echo "frontend/Dockerfile 未使用 frontend/server.js"; exit 1; }
echo "[guard] 3/6 本地 import 完整性检查"
node scripts/check-imports.mjs
echo "[guard] 4/6 OpenAPI 文档校验"
node scripts/check-openapi.mjs
echo "[guard] 5/6 源码硬编码容器/宿主 IP 检查"
if grep -rnE "172\.19\.|192\.168\.(188\.11|1\.5)" server.js lib frontend plugins 2>/dev/null; then echo "发现硬编码 IP"; exit 1; fi
echo "[guard] 6/6 单元测试"
npm test >/dev/null
echo "[guard] PASS"
