#!/usr/bin/env bash
# 一键部署 credit-mcp 到 T430
# 用法: ./deploy.sh <T430-IP> <SSH用户>
set -euo pipefail

HOST="${1:?用法: ./deploy.sh <T430-IP> <SSH用户>}"
USER="${2:-user}"
REMOTE="/home/$USER/credit-mcp"

echo "==> 目标: $USER@$HOST:$REMOTE"

# 1. 检查连通性
ssh -o ConnectTimeout=8 "$USER@$HOST" 'echo OK' >/dev/null || { echo "SSH 不通，请检查 IP/凭据"; exit 1; }

# 2. 打包源码 + 凭据（凭据单独打包，权限 600）
cd /home/fireabyss/DSH
tar czf /tmp/credit-mcp-src.tar.gz credit-mcp
tar czf /tmp/credit-mcp-creds.tar.gz \
  -C /home/fireabyss/.dsh \
  .trae-auth.cn.json \
  .minimax-code-pool.json \
  workbuddy-vault/cn
chmod 600 /tmp/credit-mcp-creds.tar.gz
echo "==> 源码包 $(du -h /tmp/credit-mcp-src.tar.gz | cut -f1)，凭据包 $(du -h /tmp/credit-mcp-creds.tar.gz | cut -f1)"

# 3. 传输
scp -q /tmp/credit-mcp-src.tar.gz "$USER@$HOST:/tmp/"
scp -q /tmp/credit-mcp-creds.tar.gz "$USER@$HOST:/tmp/"
ssh "$USER@$HOST" "mkdir -p $REMOTE && tar xzf /tmp/credit-mcp-src.tar.gz -C $REMOTE --strip-components=1"

# 4. 在远端恢复凭据到 compose 期望的路径
ssh "$USER@$HOST" "
mkdir -p /home/$USER/.dsh/workbuddy-vault
tar xzf /tmp/credit-mcp-creds.tar.gz -C /home/$USER/.dsh
chmod 700 /home/$USER/.dsh/workbuddy-vault/cn
chmod 600 /home/$USER/.dsh/.trae-auth.cn.json /home/$USER/.dsh/.minimax-code-pool.json
echo '==> 凭据已恢复'
"

# 5. 生成 .env（提示用户改密码）
ssh "$USER@$HOST" "cd $REMOTE && if [ ! -f .env ]; then
cat > .env <<'EOF'
ADMIN_USER=admin
ADMIN_PASS=change-me-please
JWT_SECRET=change-this-to-a-random-string
EOF
echo '==> 已生成 .env（请务必修改 ADMIN_PASS / JWT_SECRET）'
fi"

# 6. 确保 Docker 可用（没有就装）
ssh "$USER@$HOST" "if ! command -v docker >/dev/null 2>&1; then
  echo '==> 安装 Docker...'
  curl -fsSL https://get.docker.com | sh
  echo '==> Docker 安装完成'
fi"

# 7. 构建启动
ssh "$USER@$HOST" "cd $REMOTE && docker compose up -d --build"
echo "==> 已启动。Web: http://$HOST:3100/"
echo "==> 检查: ssh $USER@$HOST 'docker compose -f $REMOTE/docker-compose.yml logs -f'"
