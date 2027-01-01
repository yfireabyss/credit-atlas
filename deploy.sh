#!/usr/bin/env bash
# Credit Atlas 0.3.0 一键 Docker 部署
# 用法：
#   bash deploy.sh              # 构建 + 启动（前台输出日志尾部）
#   bash deploy.sh --rebuild    # 强制重建镜像
#   bash deploy.sh --stop       # 停止并移除容器
#   bash deploy.sh --logs       # 跟踪日志
set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-3100}"
BIND="${MCP_BIND_ADDR:-0.0.0.0}"
IMAGE="${IMAGE:-credit-atlas:0.3.0}"

case "${1:-}" in
  --stop)  docker compose down; exit 0 ;;
  --logs)  docker compose logs -f; exit 0 ;;
esac

if [ ! -f .env ]; then
  echo "[deploy] 未找到 .env，正在从 .env.example 生成（请随后修改管理员口令与 JWT 密钥）"
  cp .env.example .env
  chmod 600 .env
  sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$(openssl rand -hex 32)|" .env
  sed -i "s|^ADMIN_PASS=.*|ADMIN_PASS=$(openssl rand -base64 18 | tr -d '/+=')|" .env
fi

export PORT BIND
if [ "${1:-}" = "--rebuild" ]; then
  docker compose build --pull
else
  docker compose build
fi
docker compose up -d
echo "[deploy] 已启动：$IMAGE 监听 ${BIND}:${PORT}"
docker compose ps
echo "[deploy] 健康检查：curl -s http://127.0.0.1:${PORT}/health"
