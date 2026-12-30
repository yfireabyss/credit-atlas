#!/usr/bin/env bash
# Credit Atlas 一键部署（首次安装 / 全新主机）
#
# 做的事：校验源码指纹 → 生成缺失的 .env（随机强密码）→ 建运行目录 →
#         docker compose build & up → 等待 /health 就绪并核对版本。
# 不碰的：已存在的 .env、data/、credentials/、MySQL 数据卷——重复执行是安全的（幂等）。
#
# 用法：
#   ./scripts/install.sh            # 在仓库根目录执行
#   ./scripts/install.sh --no-build # 跳过镜像构建，只做目录与配置检查
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

no_build=0
[ "${1:-}" = "--no-build" ] && no_build=1

say() { printf '\033[1;36m[install]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[install] %s\033[0m\n' "$*" >&2; exit 1; }

# 1) 版本与完整性：同一批文件必须都能对上指纹，否则拒绝部署
[ -f VERSION ] || die "缺少 VERSION 文件"
VERSION="$(head -1 VERSION | tr -d '[:space:]')"
say "目标版本 $VERSION"
python3 scripts/gen_manifest.py --verify >/dev/null || {
  python3 scripts/gen_manifest.py --verify || true
  die "源码指纹校验失败：文件与 deploy/manifest.json 不一致（请重新检出完整发布包）"
}

# 2) Docker 可用性
command -v docker >/dev/null 2>&1 || die "未找到 docker，请先安装 Docker Engine"
if docker compose version >/dev/null 2>&1; then
  DC="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
  DC="docker-compose"
else
  die "未找到 docker compose 插件"
fi

# 3) 运行目录与配置：只补不影响现有数据的缺省项
mkdir -p data/credentials data/plugins
if [ ! -f .env ]; then
  say "生成 .env（随机密钥）"
  rand() { python3 -c 'import secrets,string;print("".join(secrets.choice(string.ascii_letters+string.digits) for _ in range(32)))'; }
  cat > .env <<EOF
# 由 scripts/install.sh 生成；请妥善保管，不要提交到版本库
ADMIN_USER=admin
ADMIN_PASS=$(rand)
JWT_SECRET=$(rand)
MYSQL_PASSWORD=$(rand)
MYSQL_ROOT_PASSWORD=$(rand)
MYSQL_DATABASE=credit_mcp
MYSQL_USER=credit
# 对外服务地址（控制台显示与回调链接用）
PUBLIC_BASE_URL=http://localhost:3100
EOF
  chmod 600 .env
  say "已生成 .env（含随机 ADMIN_PASS / JWT_SECRET / MYSQL 密码）"
else
  say ".env 已存在，保持不变"
fi

if [ "$no_build" = "1" ]; then
  say "跳过构建（--no-build）"
  exit 0
fi

# 4) 构建启动：带上版本与提交号，便于 /health 核对
COMMIT="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
say "构建镜像并启动（commit=$COMMIT）"
APP_VERSION="$VERSION" APP_COMMIT="$COMMIT" APP_BUILD_TIME="$BUILD_TIME" \
  $DC up -d --build

# 5) 健康闸门：没就绪就报错退出（不会静默留下坏部署）
say "等待服务就绪…"
for i in $(seq 1 60); do
  body="$(curl -fsS -m 3 http://127.0.0.1:3100/health 2>/dev/null || true)"
  if [ -n "$body" ]; then
    ver="$(printf '%s' "$body" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("version",""))' 2>/dev/null || true)"
    if [ "$ver" = "$VERSION" ]; then
      say "就绪：版本 $ver ✔"
      say "控制台 http://127.0.0.1:18080 （或 .env 中的 PUBLIC_BASE_URL）"
      exit 0
    fi
  fi
  sleep 2
done

die "服务 120 秒内未就绪，请查看：$DC logs --tail=100 credit-pool-service-mcp"
