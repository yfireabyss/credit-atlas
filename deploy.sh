#!/usr/bin/env bash
# Credit Atlas 0.3.0 — Docker 一键部署 / 多实例编排
#
# 设计：
#   * 每个实例一个独立「固化目录」 deploys/<实例名>/workspace —— 源码、node_modules、dist、运行数据(data) 全在里面。
#     容器重建、换镜像、程序崩溃重启都不丢代码本体与运行数据。
#   * 镜像提供完整运行环境：node 24、npm、git、编译链；npm 淘宝源与 GitHub 加速源固化在镜像内。
#   * 支持同一台主机部署多个实例（例如 test 环境），各自独立端口、独立数据目录。
#
# 用法：
#   bash deploy.sh                       # 部署默认实例 main（端口 3100）
#   bash deploy.sh --name test --port 3200   # 部署另一个实例 test（端口 3200）
#   bash deploy.sh --name test --stop        # 停止并移除该实例（数据保留）
#   bash deploy.sh --name test --logs        # 跟踪该实例日志
#   bash deploy.sh --name test --status      # 查看该实例状态
#   bash deploy.sh --list                   # 列出本机所有实例
#   bash deploy.sh --rebuild                # 重建镜像（换基础镜像/依赖时用）
#   bash deploy.sh --update                 # 拉取 GitHub 最新代码并重启（走镜像内加速源，**不动 data/**）
#   bash deploy.sh --backup                 # 备份实例数据（data + .env + 源码快照）到 deploys/<实例>/backups/
#   bash deploy.sh --restore <备份目录名>    # 从备份恢复 data 与 .env
#   bash deploy.sh --fresh                  # 全新部署（先自动备份旧数据，再清空重建）
set -euo pipefail

# 探测本机对外 IPv4（部署地址自适应）：
# 优先取默认路由所用地址（最接近「实际对外 IP」），回退到 hostname -I 里第一个非回环地址。
detect_lan_ip() {
  local ip=""
  if command -v ip >/dev/null 2>&1; then
    ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if ($i=="src") {print $(i+1); exit}}' || true)"
  fi
  if [ -z "$ip" ] && command -v hostname >/dev/null 2>&1; then
    ip="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^([0-9]{1,3}\.){3}[0-9]{1,3}$' | grep -v '^127\.' | head -1 || true)"
  fi
  [ -n "$ip" ] || ip="127.0.0.1"
  echo "$ip"
}

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

NAME="main"
PORT="${PORT:-3100}"
BIND_ADDR="${MCP_BIND_ADDR:-0.0.0.0}"
ACTION="deploy"
REBUILD=0
FRESH=0
RESTORE_FROM=""
IMAGE="${IMAGE:-credit-atlas:0.3.0}"
REPO="${ATLAS_REPO:-https://github.com/yfireabyss/credit-atlas.git}"
REF="${ATLAS_REF:-main}"
GITHUB_MIRROR="${GITHUB_MIRROR:-https://gh-proxy.com/https://github.com/}"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com}"
APT_MIRROR="${APT_MIRROR:-https://mirrors.aliyun.com/debian}"
APT_SECURITY_MIRROR="${APT_SECURITY_MIRROR:-https://mirrors.aliyun.com/debian-security}"
DSH_VERSION="${DSH_VERSION:-0.3.0-rc.3}"

while [ $# -gt 0 ]; do
  case "$1" in
    --name)    NAME="$2"; shift 2 ;;
    --port)    PORT="$2"; shift 2 ;;
    --bind)    BIND_ADDR="$2"; shift 2 ;;
    --public-url) PUBLIC_BASE_URL="$2"; PUBLIC_URL_OVERRIDE="$2"; shift 2 ;;
    --image)   IMAGE="$2"; shift 2 ;;
    --ref)     REF="$2"; shift 2 ;;
    --repo)    REPO="$2"; shift 2 ;;
    --rebuild) REBUILD=1; shift ;;
    --update)  ACTION="update"; shift ;;
    --fresh)   FRESH=1; shift ;;
    --backup)  ACTION="backup"; shift ;;
    --restore) ACTION="restore"; RESTORE_FROM="${2:-}"; shift 2 ;;
    --stop)    ACTION="stop"; shift ;;
    --logs)    ACTION="logs"; shift ;;
    --status)  ACTION="status"; shift ;;
    --list)    ACTION="list"; shift ;;
    -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 1 ;;
  esac
done

DEPLOY_DIR="$ROOT/deploys/$NAME"
WS="$DEPLOY_DIR/workspace"
COMPOSE_FILE="$DEPLOY_DIR/compose.yml"
PROJECT="credit-atlas-$NAME"
CONTAINER="credit-atlas-$NAME"

# ---------- 实例目录（固化目录：代码 + 依赖 + 编译产物 + 运行数据） ----------
mkdir -p "$WS"

# 固化目录重建时**保留运行数据**：data/ 绝不因重新克隆而丢失。
# 只有显式 --fresh 才连数据一起清空（并且先做一份带时间戳的备份）。
if [ "$FRESH" = "1" ] && [ -d "$WS" ]; then
  BACKUP_DIR="$DEPLOY_DIR/backups/$(date +%Y%m%d-%H%M%S)-fresh"
  mkdir -p "$BACKUP_DIR"
  [ -d "$WS/data" ] && cp -a "$WS/data" "$BACKUP_DIR/data" 2>/dev/null || true
  [ -f "$DEPLOY_DIR/.env" ] && cp -a "$DEPLOY_DIR/.env" "$BACKUP_DIR/.env" 2>/dev/null || true
  echo "[deploy] --fresh：旧数据已备份到 $BACKUP_DIR"
  rm -rf "$WS"
fi
# 数据安全红线：任何重建都**先克隆到临时目录、成功后再原子替换**；
# 旧目录里的 data/ 在替换完成前一直原样保留 —— 克隆失败绝不会碰数据。
CLONE_TMP=""
if [ ! -d "$WS/.git" ]; then
  echo "[deploy] 初始化实例固化目录：$WS（从 $REPO @ $REF 克隆）"
  CLONE_TMP="$(mktemp -d)/workspace"
  mkdir -p "$CLONE_TMP"
  # 优先走 GitHub 加速镜像（镜像/主机都已验证可用），失败再直连
  MIRROR_URL="${GITHUB_MIRROR}${REPO#https://github.com/}"
  if ! git clone --depth 1 --branch "$REF" "$MIRROR_URL" "$CLONE_TMP" 2>&1 | tail -2; then
    echo "[deploy] 加速源克隆失败，改用直连" >&2
    rm -rf "$CLONE_TMP"
    CLONE_TMP="$(mktemp -d)/workspace"
    mkdir -p "$CLONE_TMP"
    git clone --depth 1 --branch "$REF" "$REPO" "$CLONE_TMP" 2>&1 | tail -2
  fi
  if [ ! -d "$CLONE_TMP/.git" ] || [ ! -f "$CLONE_TMP/package.json" ]; then
    echo "[deploy] 克隆失败（不完整）：旧目录与运行数据均未改动（$WS 保持原样）" >&2
    rm -rf "$(dirname "$CLONE_TMP")" 2>/dev/null || true
    exit 1
  fi
  # 克隆成功：把旧目录里的运行数据搬进新目录，再原子替换
  if [ -d "$WS/data" ]; then
    rm -rf "$CLONE_TMP/data"
    cp -a "$WS/data" "$CLONE_TMP/data"
    echo "[deploy] 运行数据已保留并迁移到新固化目录"
  fi
  OLD_WS="$(mktemp -d)/old-workspace"
  if [ -d "$WS" ]; then mv "$WS" "$OLD_WS"; fi
  mv "$CLONE_TMP" "$WS"
  rm -rf "$(dirname "$CLONE_TMP")" "$(dirname "$OLD_WS")" 2>/dev/null || true
  echo "[deploy] 固化目录已就绪：$WS"
fi

# ---------- 实例环境变量（先加载，再据此生成 compose，保证容器拿到真实口令） ----------
ENV_FILE="$DEPLOY_DIR/.env"
if [ ! -f "$ENV_FILE" ]; then
  cat > "$ENV_FILE" <<EOF
ADMIN_USER="${ADMIN_USER:-admin}"
ADMIN_PASS="${ADMIN_PASS:-admin@123}"
JWT_SECRET="${JWT_SECRET:-$(openssl rand -hex 32)}"
PUBLIC_BASE_URL="${PUBLIC_BASE_URL:-}"
BRAND_NAME="${BRAND_NAME:-Atlas Gateway}"
BRAND_TAGLINE="${BRAND_TAGLINE:-统一账号与模型控制台}"
NPM_REGISTRY="${NPM_REGISTRY}"
GITHUB_MIRROR="${GITHUB_MIRROR}"
DSH_VERSION="${DSH_VERSION}"
EOF
  chmod 600 "$ENV_FILE"
  echo "[deploy] 已生成实例环境变量文件：$ENV_FILE（请修改 ADMIN_PASS）"
fi
set -a; . "$ENV_FILE"; set +a
ADMIN_USER="${ADMIN_USER:-admin}"
ADMIN_PASS="${ADMIN_PASS:-admin@123}"
JWT_SECRET="${JWT_SECRET:-please-change-this-secret}"
# 未显式配置时留空：服务端按访问方 Host 头推导对外地址（部署地址自适应，
# 从 192.168.188.11:3100 打开就显示 192.168.188.11:3100，从别的地址打开就显示那个地址）。
PUBLIC_BASE_URL="${PUBLIC_BASE_URL:-}"
# 允许命令行 --public-url 覆盖 .env 里的值（反代 / 固定域名场景）
if [ -n "${PUBLIC_URL_OVERRIDE:-}" ]; then PUBLIC_BASE_URL="$PUBLIC_URL_OVERRIDE"; fi
# 本机对外 IP（仅打印便于运维核对，不写死进 .env）
DETECTED_LAN_IP="$(detect_lan_ip)"
BRAND_NAME="${BRAND_NAME:-Atlas Gateway}"
BRAND_TAGLINE="${BRAND_TAGLINE:-统一账号与模型控制台}"

# 运行时用 compose 模板生成实例专属 compose（端口、数据目录、镜像各自独立）
# 属主归一：固化目录必须归当前用户（容器以 uid=1000 的 node 运行，不是 root）
if [ -d "$WS" ]; then
  ROOT_OWNED="$(find "$WS" -maxdepth 4 -not -path "*/node_modules/*" -user root 2>/dev/null | head -5 || true)"
  if [ -n "$ROOT_OWNED" ]; then
    echo "[deploy] 发现 root 属主文件，尝试修正属主（需当前用户对目录有写权限）…"
  fi
  chown -R "$(id -u):$(id -g)" "$WS" 2>/dev/null || {
    echo "[deploy] 无法自动修正属主（可能含 root 属主文件）。请执行一次：sudo chown -R $(id -un):$(id -gn) $WS"
  }
fi

mkdir -p "$DEPLOY_DIR"
cat > "$COMPOSE_FILE" <<EOF
name: ${PROJECT}
services:
  credit-atlas:
    image: ${IMAGE}
    container_name: ${CONTAINER}
    restart: unless-stopped
    ports:
      - "${BIND_ADDR}:${PORT}:3100"
    environment:
      DSH_MODEL_NO_AUTO_SETUP: "1"
      TZ: ${TZ:-Asia/Shanghai}
      PORT: "3100"
      HOST: "0.0.0.0"
      WORKSPACE: /workspace
      DATA_DIR: /workspace/data
      CRED_DIR: /workspace/data/credentials
      DSH_RUNTIME_HOME: /workspace/data/dsh-host
      NPM_CONFIG_REGISTRY: ${NPM_REGISTRY}
      DSH_VERSION: ${DSH_VERSION}
      JWT_SECRET: ${JWT_SECRET:-please-change-this-secret}
      ADMIN_USER: ${ADMIN_USER:-admin}
      ADMIN_PASS: ${ADMIN_PASS:-admin@123}
      PUBLIC_BASE_URL: ${PUBLIC_BASE_URL}
      BRAND_NAME: ${BRAND_NAME:-Atlas Gateway}
      BRAND_TAGLINE: ${BRAND_TAGLINE:-统一账号与模型控制台}
    user: "${CONTAINER_UID:-1000}:${CONTAINER_GID:-1000}"
    volumes:
      - ${WS}:/workspace
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3100/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 30s
      timeout: 20s
      start_period: 30s
      retries: 3
    stop_grace_period: 20s
EOF

compose() { docker compose -p "$PROJECT" -f "$COMPOSE_FILE" "$@"; }

case "$ACTION" in
  list)
    echo "实例目录：$ROOT/deploys"
    for d in "$ROOT"/deploys/*/; do
      [ -d "$d" ] || continue
      n="$(basename "$d")"
      st="$(docker ps -a --filter "name=^credit-atlas-$n$" --format '{{.Status}}' 2>/dev/null | head -1)"
      pt="$(grep -oE '[0-9.]+:([0-9]+):3100' "$d/compose.yml" 2>/dev/null | head -1 | cut -d: -f2)"
      printf '%-16s port=%-6s status=%s\n' "$n" "${pt:-?}" "${st:-未部署}"
    done
    exit 0 ;;
  backup)
    BACKUP_DIR="$DEPLOY_DIR/backups/$(date +%Y%m%d-%H%M%S)"
    mkdir -p "$BACKUP_DIR"
    echo "[deploy] 备份实例数据 → $BACKUP_DIR"
    [ -d "$WS/data" ] && cp -a "$WS/data" "$BACKUP_DIR/data"
    [ -f "$DEPLOY_DIR/.env" ] && cp -a "$DEPLOY_DIR/.env" "$BACKUP_DIR/.env"
    ( cd "$WS" && tar czf "$BACKUP_DIR/source.tar.gz" --exclude=node_modules --exclude=data . ) 2>/dev/null || true
    echo "[deploy] 备份完成：$(du -sh "$BACKUP_DIR" | cut -f1)"
    ls -1 "$BACKUP_DIR"
    exit 0 ;;
  restore)
    SRC="$DEPLOY_DIR/backups"
    if [ -z "$RESTORE_FROM" ]; then
      echo "[deploy] 可用备份："; ls -1t "$SRC" 2>/dev/null | head -10
      echo "用法：bash deploy.sh --name $NAME --restore <备份目录名>"
      exit 0
    fi
    B="$SRC/$RESTORE_FROM"
    [ -d "$B" ] || { echo "[deploy] 找不到备份：$B" >&2; exit 1; }
    echo "[deploy] 从备份恢复：$B"
    if [ -d "$B/data" ]; then
      docker compose -p "$PROJECT" -f "$COMPOSE_FILE" down 2>/dev/null || true
      rm -rf "$WS/data"
      cp -a "$B/data" "$WS/data"
      echo "[deploy] 数据已恢复"
    fi
    if [ -f "$B/.env" ]; then cp -a "$B/.env" "$DEPLOY_DIR/.env"; echo "[deploy] .env 已恢复"; fi
    exit 0 ;;
  stop)
    compose down || true
    echo "[deploy] 实例 $NAME 已停止（固化目录与数据保留在 $WS）"
    exit 0 ;;
  logs)
    compose logs -f; exit 0 ;;
  status)
    compose ps; exit 0 ;;
  update)
    echo "[deploy] 更新实例 $NAME 到 $REF ——运行数据不动"
    command -v git >/dev/null 2>&1 || { echo "[deploy] 缺少 git" >&2; exit 1; }
    # 1) 更新前快照（数据 + .env + 旧源码提交号）
    SNAP_DIR="$DEPLOY_DIR/backups/$(date +%Y%m%d-%H%M%S)-preupdate"
    mkdir -p "$SNAP_DIR"
    [ -d "$WS/data" ] && cp -a "$WS/data" "$SNAP_DIR/data" 2>/dev/null || true
    [ -f "$DEPLOY_DIR/.env" ] && cp -a "$DEPLOY_DIR/.env" "$SNAP_DIR/.env" 2>/dev/null || true
    OLD_SHA="$(git -C "$WS" rev-parse HEAD 2>/dev/null || echo none)"
    echo "[deploy] 更新前快照：$SNAP_DIR（旧提交 $OLD_SHA）"

    # 2) 取远程最新：镜像 + 直连多轮重试，避免偶发网络抖动导致更新半途失败
    MIRROR_URL="${GITHUB_MIRROR}${REPO#https://github.com/}"
    echo "[deploy] 拉取 $REF …"
    FETCH_OK=0
    if [ "${ATLAS_UPDATE_SKIP_FETCH:-0}" = "1" ]; then
      FETCH_OK=1
      echo "[deploy] 脚本自更新重跑：跳过拉取（代码已在上一步对齐）"
    fi
    if [ "$FETCH_OK" != "1" ]; then
    for attempt in 1 2 3; do
      if git -C "$WS" fetch --prune --depth=50 "$MIRROR_URL" "refs/heads/$REF" 2>&1 | tail -2; then FETCH_OK=1; break; fi
      echo "[deploy] 镜像第 $attempt 次拉取失败，重试 …" >&2; sleep 2
      if git -C "$WS" fetch --prune --depth=50 "$REPO" "refs/heads/$REF" 2>&1 | tail -2; then FETCH_OK=1; break; fi
      echo "[deploy] 直连第 $attempt 次拉取失败，重试 …" >&2; sleep 2
    done
    if [ "$FETCH_OK" != "1" ]; then echo "[deploy] 拉取失败（3 轮镜像+直连均失败），线上保持 $OLD_SHA 不变" >&2; exit 1; fi
    FETCHED="$(git -C "$WS" rev-parse FETCH_HEAD)"
    else
      FETCHED="$(git -C "$WS" rev-parse HEAD)"
    fi
    [ -n "$FETCHED" ] || { echo "[deploy] 未取到远程提交，线上保持 $OLD_SHA 不变" >&2; exit 1; }
    echo "[deploy] 远程 $REF 提交：$FETCHED"

    # 3) 代码对齐到远程：工作区脏文件（含未跟踪的新文件）不阻止更新；data/ 永不触碰
    if [ "$(git -C "$WS" rev-parse HEAD 2>/dev/null || echo none)" != "$FETCHED" ]; then
      git -C "$WS" reset --hard "$FETCHED" 2>&1 | tail -2 \
        || { echo "[deploy] reset 失败，线上保持 $OLD_SHA 不变" >&2; exit 1; }
      git -C "$WS" clean -fd -e data -e node_modules -e dist -e .env 2>&1 | tail -3 || true
    else
      echo "[deploy] 已是目标提交，跳过代码更新"
    fi
    NEW_SHA="$(git -C "$WS" rev-parse HEAD)"

    # 4) 记录部署版本（后端 /health 的 git 字段以此为准）
    cat > "$WS/.atlas-build.json" <<EOFJSON
{"commit":"$NEW_SHA","branch":"$REF","deployedAt":"$(date -Iseconds)","ref":"$REF"}
EOFJSON
    cp "$ROOT/docker-entrypoint.sh" "$WS/docker-entrypoint.sh" 2>/dev/null || true
    chmod +x "$WS/docker-entrypoint.sh" 2>/dev/null || true
    # 入口脚本按源码时间戳重新编译；这里主动编译一次并校验，失败即回滚代码
    echo "[deploy] 编译 dist/ …"
    if ! ( cd "$WS" && npm run build >/tmp/atlas-build-$$.log 2>&1 ); then
      echo "[deploy] 编译失败，回滚到 $OLD_SHA（data 未动）" >&2
      tail -20 /tmp/atlas-build-$$.log >&2 || true
      [ "$OLD_SHA" != "none" ] && git -C "$WS" reset --hard "$OLD_SHA" >/dev/null 2>&1 || true
      ( cd "$WS" && npm run build >/dev/null 2>&1 ) || true
      exit 1
    fi

    # 5) 强制重建并启动容器（compose up -d 在 compose 未变时不会重启，会继续跑旧内存代码）
    compose up -d --force-recreate >/dev/null
    echo "[deploy] 已重建并启动容器，等待健康检查 …"
    # 6) 健康核对：确认容器 healthy 且 /health 返回的提交号 == 远程提交号
    OK=0
    for i in $(seq 1 40); do
      H="$(curl -fsS -m 5 "http://127.0.0.1:${PORT}/health" 2>/dev/null || true)"
      if [ -n "$H" ] && printf '%s' "$H" | grep -q '"ok":true' && printf '%s' "$H" | grep -q "\"commit\":\"$NEW_SHA\"" && docker inspect --format '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null | grep -q healthy; then OK=1; break; fi
      sleep 1
    done
    if [ "$OK" != "1" ]; then
      echo "[deploy] 更新 Health 校验失败：期望提交 $NEW_SHA，实际：${H:-无响应}" >&2
      echo "[deploy] 回滚到 $OLD_SHA" >&2
      [ "$OLD_SHA" != "none" ] && git -C "$WS" reset --hard "$OLD_SHA" >/dev/null 2>&1 && ( cd "$WS" && npm run build >/dev/null 2>&1 ) || true
      cat > "$WS/.atlas-build.json" <<EOFJSON
{"commit":"$OLD_SHA","branch":"$REF","deployedAt":"$(date -Iseconds)","ref":"$REF","rolledBackFrom":"$NEW_SHA"}
EOFJSON
      compose up -d --force-recreate >/dev/null 2>&1 || true
      exit 1
    fi
    # 7) 若仓库里的 deploy.sh 更新了：同步到外层并重跑一遍（用新模板重建 compose，避免旧脚本覆盖稳定性配置）
    if [ -f "$WS/deploy.sh" ] && ! cmp -s "$WS/deploy.sh" "$ROOT/deploy.sh" && [ "${ATLAS_UPDATE_REEXEC:-0}" != "1" ]; then
      cp "$WS/deploy.sh" "$ROOT/deploy.sh" && chmod +x "$ROOT/deploy.sh" 2>/dev/null || true
      echo "[deploy] 检测到 deploy.sh 更新，使用新脚本重建实例配置 …"
      ATLAS_UPDATE_REEXEC=1 ATLAS_UPDATE_SKIP_FETCH=1 bash "$ROOT/deploy.sh" --name "$NAME" --port "$PORT" --update || { echo "[deploy] 新脚本执行失败，已保留当前代码提交 $NEW_SHA" >&2; exit 1; }
      exit 0
    fi
    echo "[deploy] 更新完成：$OLD_SHA → $NEW_SHA（data/ 未改动，快照 $SNAP_DIR）"
    compose ps
    exit 0 ;;
esac

# ---------- 镜像 ----------
if [ "$REBUILD" = "1" ] || ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "[deploy] 构建镜像 $IMAGE（npm 淘宝源 + GitHub 加速已固化）"
  docker build --pull \
    --build-arg "NPM_REGISTRY=$NPM_REGISTRY" \
    --build-arg "GITHUB_MIRROR=$GITHUB_MIRROR" \
    --build-arg "DSH_VERSION=$DSH_VERSION" \
    --build-arg "APT_MIRROR=$APT_MIRROR" \
    --build-arg "APT_SECURITY_MIRROR=$APT_SECURITY_MIRROR" \
    -t "$IMAGE" "$ROOT"
fi

# 记录本次部署的提交号（/health 的 git 字段以此为准）
_sha="$(git -C "$WS" rev-parse HEAD 2>/dev/null || echo '')"
_branch="$(git -C "$WS" rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')"
[ -n "$_sha" ] && cat > "$WS/.atlas-build.json" <<EOFJSON
{"commit":"$_sha","branch":"$_branch","deployedAt":"$(date -Iseconds)","ref":"$_branch"}
EOFJSON
compose up -d
echo "[deploy] 实例 $NAME 已启动：容器 $CONTAINER，端口 ${BIND_ADDR}:${PORT}（代码提交 ${_sha:-未知}）"
echo "[deploy] 固化目录：$WS（代码 / 依赖 / dist / 运行数据都在这里，容器重建不丢）"
echo "[deploy] 健康检查：curl -s http://127.0.0.1:${PORT}/health"
compose ps
