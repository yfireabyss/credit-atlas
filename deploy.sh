#!/usr/bin/env bash
# Credit Atlas — 不可变 Release 部署与更新（GitHub Releases + 运行时镜像分离 + 健康门禁 + 自动回滚）
#
# 目录（每个实例独立）：
#   deploys/<name>/
#     .env                 实例环境变量（600，不进发布物）
#     state.json           current / previous / history（版本、commit、sha256、runtimeKey）
#     releases/<ver>-<sha12>/  解压后的只读代码（容器挂载到 /opt/credit-atlas/releases/<id>）
#     data/                唯一可写运行数据（容器内 /workspace/data）
#     compose.yml          由本脚本渲染（运行时镜像 + 只读代码挂载 + 数据卷）
#     backups/             数据快照（保留最近 3 份 *-preupdate）
#     logs/                部署与失败日志
#
# 用法：
#   bash deploy.sh                         # 首次部署（或已有实例时等价 update）
#   bash deploy.sh --update                # 更新到 GitHub 最新 Release
#   bash deploy.sh --update --to v0.4.2    # 更新/切换到指定版本
#   bash deploy.sh --check-update          # 只检查是否有新版本（0=有更新 2=已最新）
#   bash deploy.sh --rollback              # 回滚到上一个版本
#   bash deploy.sh --rebuild-runtime       # 重新构建当前版本的运行时镜像
#   bash deploy.sh --backup | --restore <快照名>
#   bash deploy.sh --status | --logs | --stop | --list
set -euo pipefail

NAME="main"
PORT="${PORT:-3100}"
BIND_ADDR="${MCP_BIND_ADDR:-0.0.0.0}"
ACTION="deploy"
TO_TAG=""
FRESH=0
RESTORE_FROM=""
FORCE_RUNTIME=0
REPO_SLUG="${ATLAS_REPO_SLUG:-yfireabyss/credit-atlas}"
REPO="${ATLAS_REPO:-https://github.com/${REPO_SLUG}.git}"
GITHUB_BASE="${ATLAS_GITHUB_BASE:-https://github.com/${REPO_SLUG}}"
GITHUB_MIRROR="${GITHUB_MIRROR:-}"
PROXY="${ATLAS_PROXY:-${HTTPS_PROXY:-${https_proxy:-}}}"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com}"
DSH_VERSION="${DSH_VERSION:-0.3.0-rc.3}"
KEEP_BACKUPS="${KEEP_BACKUPS:-3}"
APT_MIRROR="${APT_MIRROR:-https://mirrors.aliyun.com/debian}"
APT_SECURITY_MIRROR="${APT_SECURITY_MIRROR:-https://mirrors.aliyun.com/debian-security}"

while [ $# -gt 0 ]; do
  case "$1" in
    --name)    NAME="$2"; shift 2 ;;
    --port)    PORT="$2"; shift 2 ;;
    --bind)    BIND_ADDR="$2"; shift 2 ;;
    --to)      TO_TAG="$2"; shift 2 ;;
    --repo)    REPO="$2"; shift 2 ;;
    --ref)     shift 2 ;;                       # 兼容旧参数（Release 以 tag 为准）
    --update)  ACTION="update"; shift ;;
    --check-update) ACTION="check-update"; shift ;;
    --rollback) ACTION="rollback"; shift ;;
    --rebuild-runtime) ACTION="rebuild-runtime"; shift ;;
    --deploy)  ACTION="deploy"; shift ;;
    --fresh)   FRESH=1; ACTION="deploy"; shift ;;
    --backup)  ACTION="backup"; shift ;;
    --restore) ACTION="restore"; RESTORE_FROM="${2:-}"; shift 2 ;;
    --stop)    ACTION="stop"; shift ;;
    --logs)    ACTION="logs"; shift ;;
    --status)  ACTION="status"; shift ;;
    --list)    ACTION="list"; shift ;;
    --rebuild) FORCE_RUNTIME=1; shift ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 1 ;;
  esac
done

ROOT="$(cd "$(dirname "$0")" && pwd)"
DEPLOY_DIR="$ROOT/deploys/$NAME"
DATA_DIR="$DEPLOY_DIR/data"
RELEASES="$DEPLOY_DIR/releases"
ENV_FILE="$DEPLOY_DIR/.env"
COMPOSE_FILE="$DEPLOY_DIR/compose.yml"
STATE_FILE="$DEPLOY_DIR/state.json"
LOGS="$DEPLOY_DIR/logs"
BACKUPS="$DEPLOY_DIR/backups"
PROJECT="credit-atlas-$NAME"
CONTAINER="credit-atlas-$NAME"
LOCK_FILE="$DEPLOY_DIR/.update.lock"

mkdir -p "$DEPLOY_DIR" "$RELEASES" "$DATA_DIR" "$LOGS" "$BACKUPS"
compose() { docker compose -p "$PROJECT" -f "$COMPOSE_FILE" "$@"; }
log() { echo "[deploy $(date +%H:%M:%S)] $*"; }
die() { echo "[deploy] 错误：$*" >&2; exit 1; }

# ---------- 互斥 ----------
exec 9>"$LOCK_FILE"
flock -n 9 || die "另一个部署/更新操作正在进行（$LOCK_FILE）"

# ---------- 实例 .env（首次生成，之后不改） ----------
if [ ! -f "$ENV_FILE" ]; then
  cat > "$ENV_FILE" <<EOF
ADMIN_USER="${ADMIN_USER:-admin}"
ADMIN_PASS="${ADMIN_PASS:-admin@123}"
JWT_SECRET="${JWT_SECRET:-$(openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')}"
PUBLIC_BASE_URL="${PUBLIC_BASE_URL:-}"
BRAND_NAME="${BRAND_NAME:-Atlas Gateway}"
BRAND_TAGLINE="${BRAND_TAGLINE:-统一账号与模型控制台}"
NPM_REGISTRY="${NPM_REGISTRY}"
DSH_VERSION="${DSH_VERSION}"
EOF
  chmod 600 "$ENV_FILE"
  log "已生成实例环境变量：$ENV_FILE（请按需修改 ADMIN_PASS 等）"
fi
set -a; . "$ENV_FILE"; set +a
ADMIN_USER="${ADMIN_USER:-admin}"
ADMIN_PASS="${ADMIN_PASS:-admin@123}"
JWT_SECRET="${JWT_SECRET:-please-change-this-secret}"
PUBLIC_BASE_URL="${PUBLIC_BASE_URL:-}"
BRAND_NAME="${BRAND_NAME:-Atlas Gateway}"
BRAND_TAGLINE="${BRAND_TAGLINE:-统一账号与模型控制台}"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com}"
DSH_VERSION="${DSH_VERSION:-0.3.0-rc.3}"
mkdir -p "$DEPLOY_DIR" "$RELEASES" "$DATA_DIR"

# ---------- 工具 ----------
# 代理策略：优先使用 ATLAS_PROXY / HTTPS_PROXY；直连 GitHub 不可达且本机有 7897 代理时自动启用
PROXY_ARGS=()
if [ -z "$PROXY" ]; then
  if ! curl -sI -m 5 -o /dev/null "https://github.com" 2>/dev/null; then
    if (exec 3<>/dev/tcp/127.0.0.1/7897) 2>/dev/null; then exec 3<&- 3>&-; PROXY="http://127.0.0.1:7897"; fi
  fi
fi
[ -n "$PROXY" ] && PROXY_ARGS=(-x "$PROXY")
curl_gh() {  # 统一走 GitHub（含代理）；失败时再试 gh-proxy 镜像
  if curl -fsSL --connect-timeout 10 --max-time 300 --retry 2 --retry-delay 2 "${PROXY_ARGS[@]}" "$@" 2>/dev/null; then return 0; fi
  local url="" out=""
  local prev=""
  for a in "$@"; do
    case "$a" in -o) prev="-o" ;; *) if [ "$prev" = "-o" ]; then out="$a"; prev=""; else case "$a" in http*) url="$a" ;; esac; fi ;; esac
  done
  if [ -n "$GITHUB_MIRROR" ] && [ -n "$url" ]; then
    local u2="${GITHUB_MIRROR%/}/${url#https://}"
    curl -fsSL --connect-timeout 10 --max-time 300 --retry 2 --retry-delay 2 -o "$out" "$u2" 2>/dev/null && return 0
  fi
  return 1
}
fetch_url() {  # $1=url $2=output
  local url="$1" out="$2" i
  for i in 1 2 3; do
    if curl_gh -o "$out" "$url"; then return 0; fi
    sleep 2
  done
  return 1
}
resolve_latest_tag() {
  local eff tag
  eff="$(curl -sIL --connect-timeout 10 --max-time 30 "${PROXY_ARGS[@]}" -o /dev/null -w '%{url_effective}' "$GITHUB_BASE/releases/latest" 2>/dev/null || true)"
  tag="${eff##*/}"
  case "$tag" in v[0-9]*) echo "$tag"; return 0 ;; esac
  if [ -n "$GITHUB_MIRROR" ]; then
    eff="$(curl -sIL --connect-timeout 10 --max-time 30 -o /dev/null -w '%{url_effective}' "${GITHUB_MIRROR%/}/${GITHUB_BASE#https://}/releases/latest" 2>/dev/null || true)"
    tag="${eff##*/}"
    case "$tag" in v[0-9]*) echo "$tag"; return 0 ;; esac
  fi
  return 1
}
state_get() {  # $1=jq 表达式
  if [ -f "$STATE_FILE" ]; then jq -r "$1" "$STATE_FILE" 2>/dev/null || true; fi
}
compose_project_running() { docker ps -q --filter "name=^${CONTAINER}$" 2>/dev/null | grep -q .; }

render_compose() {  # $1=release-dir-name $2=runtimeKey $3=deployedAt
  local rid="$1" key="$2" when="$3"
  cat > "$COMPOSE_FILE" <<EOF
name: ${PROJECT}
services:
  credit-atlas:
    image: credit-atlas-runtime:${key}
    container_name: ${CONTAINER}
    restart: unless-stopped
    ports:
      - "${BIND_ADDR}:${PORT}:3100"
    environment:
      DSH_MODEL_NO_AUTO_SETUP: "1"
      TZ: Asia/Shanghai
      PORT: "3100"
      HOST: "0.0.0.0"
      WORKSPACE: /workspace
      DATA_DIR: /workspace/data
      CRED_DIR: /workspace/data/credentials
      DSH_RUNTIME_HOME: /workspace/data/dsh-host
      ATLAS_RELEASE_DIR: /opt/credit-atlas/releases/${rid}
      ATLAS_DEPLOYED_AT: "${when}"
      NPM_CONFIG_REGISTRY: ${NPM_REGISTRY}
      DSH_VERSION: ${DSH_VERSION}
      JWT_SECRET: ${JWT_SECRET}
      ADMIN_USER: ${ADMIN_USER}
      ADMIN_PASS: ${ADMIN_PASS}
      PUBLIC_BASE_URL: ${PUBLIC_BASE_URL}
      BRAND_NAME: ${BRAND_NAME}
      BRAND_TAGLINE: ${BRAND_TAGLINE}
    user: "${CONTAINER_UID:-1000}:${CONTAINER_GID:-1000}"
    volumes:
      - ${RELEASES}/${rid}:/opt/credit-atlas/releases/${rid}:ro
      - ${DATA_DIR}:/workspace/data
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3100/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 30s
      timeout: 20s
      start_period: 30s
      retries: 3
    stop_grace_period: 20s
EOF
}

ensure_runtime_image() {  # $1=release dir $2=runtimeKey
  local rel="$1" key="$2" image="credit-atlas-runtime:$key"
  if [ "$FORCE_RUNTIME" != "1" ] && docker image inspect "$image" >/dev/null 2>&1; then return 0; fi
  [ -f "$rel/deploy/runtime.Dockerfile" ] || die "Release 缺少 deploy/runtime.Dockerfile，无法构建运行时镜像"
  log "构建运行时镜像 $image（依赖来自 release 内 package-lock + DSH ${DSH_VERSION}）…"
  if ! docker build --pull -t "$image" \
      --build-arg "NPM_REGISTRY=${NPM_REGISTRY}" \
      --build-arg "DSH_VERSION=${DSH_VERSION}" \
      --build-arg "APT_MIRROR=${APT_MIRROR:-https://mirrors.aliyun.com/debian}" \
      --build-arg "APT_SECURITY_MIRROR=${APT_SECURITY_MIRROR:-https://mirrors.aliyun.com/debian-security}" \
      -f "$rel/deploy/runtime.Dockerfile" "$rel" >"$LOGS/runtime-build-$(date +%Y%m%d-%H%M%S).log" 2>&1; then
    die "运行时镜像构建失败，详见 $LOGS/runtime-build-*.log（线上容器未改动）"
  fi
  log "运行时镜像就绪：$image"
}

install_release() {  # $1=tag  → 下载/校验/解压，输出 release 目录名到 stdout 末尾的 RELEASE_ID=...
  local tag="$1" ver="${1#v}" work sha expected sha_tmpl
  work="$RELEASES/.tmp-$tag-$$"
  rm -rf "$work"; mkdir -p "$work"
  log "下载 Release $tag 资产（$GITHUB_BASE/releases/download/$tag）${PROXY:+（代理 $PROXY）}…"
  fetch_url "$GITHUB_BASE/releases/download/$tag/release.json" "$work/release.json" || { rm -rf "$work"; die "下载 release.json 失败"; }
  fetch_url "$GITHUB_BASE/releases/download/$tag/SHA256SUMS" "$work/SHA256SUMS" || { rm -rf "$work"; die "下载 SHA256SUMS 失败"; }
  local asset
  asset="$(jq -r '.asset // empty' "$work/release.json" 2>/dev/null || true)"
  [ -n "$asset" ] || { rm -rf "$work"; die "release.json 缺少 asset 字段"; }
  fetch_url "$GITHUB_BASE/releases/download/$tag/$asset" "$work/$asset" || { rm -rf "$work"; die "下载 $asset 失败"; }

  # 校验：tag/version 一致 + SHA256SUMS 校验 + release.json.sha256 一致
  local r_ver r_tag r_commit r_key r_sha
  r_ver="$(jq -r '.version // empty' "$work/release.json")"
  r_tag="$(jq -r '.tag // empty' "$work/release.json")"
  r_commit="$(jq -r '.commit // empty' "$work/release.json")"
  r_key="$(jq -r '.runtimeKey // empty' "$work/release.json")"
  r_sha="$(jq -r '.sha256 // empty' "$work/release.json")"
  [ "$r_ver" = "$ver" ] || { rm -rf "$work"; die "release.json version($r_ver) 与 tag($tag) 不一致"; }
  [ "$r_tag" = "$tag" ] || { rm -rf "$work"; die "release.json tag($r_tag) 与目标($tag) 不一致"; }
  printf '%s' "$r_commit" | grep -qE '^[0-9a-f]{40}$' || { rm -rf "$work"; die "release.json commit 非法：$r_commit"; }
  printf '%s' "$r_key" | grep -qE '^[0-9a-f]{12}$' || { rm -rf "$work"; die "release.json runtimeKey 非法：$r_key"; }
  ( cd "$work" && grep " ${asset}\$" SHA256SUMS >/dev/null || cp SHA256SUMS SHA256SUMS ) || true
  ( cd "$work" && sha256sum -c SHA256SUMS --quiet ) || { rm -rf "$work"; die "SHA256SUMS 校验失败（资产被篡改或下载不完整）"; }
  local got_sha; got_sha="$(cd "$work" && sha256sum "$asset" | awk '{print $1}')"
  [ "$got_sha" = "$r_sha" ] || { rm -rf "$work"; die "资产 sha256($got_sha) 与 release.json($r_sha) 不一致"; }
  log "校验通过：$tag commit=${r_commit:0:12} sha256=${got_sha:0:16}… runtimeKey=$r_key"

  # 可选：Sigstore 构建来源证明校验（需要真正的 GitHub CLI 2.x；ATLAS_REQUIRE_ATTESTATION=1 时强制）
  local ghbin; ghbin="$(command -v gh || true)"
  local have_gh=0
  if [ -n "$ghbin" ] && "$ghbin" --version 2>/dev/null | head -1 | grep -qE '^gh version 2\.'; then have_gh=1; fi
  if [ "${ATLAS_REQUIRE_ATTESTATION:-0}" = "1" ]; then
    [ "$have_gh" = "1" ] || { rm -rf "$work"; die "ATLAS_REQUIRE_ATTESTATION=1 但未安装 GitHub CLI 2.x（gh）"; }
    log "验证 Sigstore 构建来源证明（gh attestation verify）…"
    if ! "$ghbin" attestation verify "$work/$asset" --repo "$REPO_SLUG" --format json >"$work/attest.json" 2>"$work/attest.err"; then
      rm -rf "$work"; die "attestation 校验失败：$(tail -3 "$work/attest.err" 2>/dev/null | tr '\n' ' ')"
    fi
    log "构建来源证明验证通过"
  elif [ "$have_gh" = "1" ]; then
    "$ghbin" attestation verify "$work/$asset" --repo "$REPO_SLUG" >/dev/null 2>&1 && log "构建来源证明验证通过" || log "提示：未能验证构建来源证明（已强制校验 SHA256）"
  fi

  local rid="${ver}-${r_commit:0:12}"
  if [ ! -d "$RELEASES/$rid/dist" ]; then
    local xdir="$work/x"; mkdir -p "$xdir"
    tar -xzf "$work/$asset" -C "$xdir"
    local top; top="$(find "$xdir" -maxdepth 1 -mindepth 1 -type d | head -1)"
    [ -f "$top/dist/cli.js" ] && [ -f "$top/frontend/index.html" ] && [ -f "$top/VERSION" ] || { rm -rf "$work"; die "Release 包内容不完整（缺 dist/cli.js / frontend/index.html / VERSION）"; }
    [ "$(cat "$top/VERSION" | tr -d '[:space:]')" = "$ver" ] || { rm -rf "$work"; die "Release 包 VERSION 与 $ver 不一致"; }
    printf '%s|%s|%s|%s|%s\n' "$rid" "$r_commit" "$got_sha" "$r_key" "$r_ver" > "$top/.release-meta"
    mv "$top" "$RELEASES/$rid"
    chmod -R a-w "$RELEASES/$rid" 2>/dev/null || true
  fi
  # 已存在的 release（含旧布局）补齐元数据（若可写）
  if [ ! -f "$RELEASES/$rid/.release-meta" ] || [ -z "$(cat "$RELEASES/$rid/.release-meta" 2>/dev/null || true)" ]; then
    chmod u+w "$RELEASES/$rid" 2>/dev/null || true
    printf '%s|%s|%s|%s|%s\n' "$rid" "$r_commit" "$got_sha" "$r_key" "$r_ver" > "$RELEASES/$rid/.release-meta" 2>/dev/null || true
    chmod a-w "$RELEASES/$rid" 2>/dev/null || true
  fi
  rm -rf "$work"
  echo "$rid|$r_commit|$got_sha|$r_key|$r_ver"
}

wait_healthy() {  # $1=commit $2=version  → 0 成功 / 1 失败
  local commit="$1" ver="$2" i h
  for i in $(seq 1 90); do
    h="$(curl -fsS -m 5 "http://127.0.0.1:${PORT}/health" 2>/dev/null || true)"
    if [ -n "$h" ] && printf '%s' "$h" | grep -q '"ok":true' \
       && printf '%s' "$h" | grep -q "\"commit\":\"$commit\"" \
       && printf '%s' "$h" | grep -q "\"version\":\"$ver\"" \
       && docker inspect --format '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null | grep -q healthy; then
      return 0
    fi
    sleep 1
  done
  return 1
}

write_state() {  # $1=json
  printf '%s\n' "$1" | jq . > "$STATE_FILE.tmp" && mv "$STATE_FILE.tmp" "$STATE_FILE"
}

switch_to() {  # $1=rid $2=commit $3=sha $4=runtimeKey $5=version $6=tag  执行切换+健康门禁；失败返回 1
  local rid="$1" commit="$2" sha="$3" key="$4" ver="$5" tag="$6"
  local rel="$RELEASES/$rid"
  [ -d "$rel" ] || die "release 目录不存在：$rel"
  ensure_runtime_image "$rel" "$key"
  local when; when="$(date -Iseconds)"
  render_compose "$rid" "$key" "$when"
  log "启动容器（$tag，$rid）…"
  if ! compose up -d --force-recreate >"$LOGS/switch-$rid.log" 2>&1; then
    log "容器启动失败，详见 $LOGS/switch-$rid.log"
    docker logs --tail 60 "$CONTAINER" >>"$LOGS/switch-$rid.log" 2>&1 || true
    return 1
  fi
  if ! wait_healthy "$commit" "$ver"; then
    log "健康门禁失败（期望 commit=$commit version=$ver）"
    docker logs --tail 80 "$CONTAINER" > "$LOGS/failed-$rid-$(date +%Y%m%d-%H%M%S).log" 2>&1 || true
    return 1
  fi
  if ! curl -fsS -m 8 "http://127.0.0.1:${PORT}/" 2>/dev/null | grep -q 'app.js'; then
    log "首页探活失败"
    return 1
  fi
  return 0
}

snapshot_data() {
  local dir="$BACKUPS/$(date +%Y%m%d-%H%M%S)-preupdate"
  mkdir -p "$dir"
  if [ -d "$DATA_DIR" ] && [ -n "$(ls -A "$DATA_DIR" 2>/dev/null || true)" ]; then
    cp -a "$DATA_DIR" "$dir/data" 2>/dev/null || true
  fi
  echo "$dir"
}
prune_backups() {
  local list; list="$(ls -1dt "$BACKUPS"/*-preupdate "$BACKUPS"/*-preupdate-mot 2>/dev/null || true)"
  local n=0 d
  for d in $list; do
    n=$((n+1))
    if [ "$n" -gt "$KEEP_BACKUPS" ]; then rm -rf "$d" && log "已清理旧快照 $(basename "$d")"; fi
  done
}

health_summary() {
  local h; h="$(curl -fsS -m 5 "http://127.0.0.1:${PORT}/health" 2>/dev/null || true)"
  if [ -n "$h" ]; then echo "$h" | jq -c '{version,git:.git,pid,startedAt,users}' 2>/dev/null || echo "$h"; else echo '（无响应）'; fi
}

# ---------- 首次迁移：旧 workspace/data → data/ ----------
migrate_legacy() {
  local legacy="$DEPLOY_DIR/workspace/data"
  if [ -d "$legacy" ] && [ -z "$(ls -A "$DATA_DIR" 2>/dev/null || true)" ]; then
    log "检测到旧版数据目录 $legacy，停容器并迁移到 $DATA_DIR（保留原目录作备份）…"
    if [ -f "$COMPOSE_FILE" ]; then docker compose -p "$PROJECT" -f "$COMPOSE_FILE" down >/dev/null 2>&1 || docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; fi
    cp -a "$legacy/." "$DATA_DIR/"
    log "数据迁移完成（旧目录保留：$legacy）"
  fi
}

state_current_json() {
  local rid="$1" commit="$2" sha="$3" key="$4" ver="$5" tag="$6" when="$7"
  jq -n --arg version "$ver" --arg tag "$tag" --arg commit "$commit" --arg sha256 "$sha" \
        --arg runtimeKey "$key" --arg dir "$rid" --arg deployedAt "$when" \
        --arg image "credit-atlas-runtime:$key" \
        '{version:$version,tag:$tag,commit:$commit,sha256:$sha256,runtimeKey:$runtimeKey,dir:$dir,deployedAt:$deployedAt,image:$image}'
}

do_install_or_update() {  # $1=deploy|update
  local mode="$1" cur_tag cur_commit cur_ver
  cur_tag="$(state_get '.current.tag // empty')"
  cur_commit="$(state_get '.current.commit // empty')"
  cur_ver="$(state_get '.current.version // empty')"

  local target="$TO_TAG"
  if [ -z "$target" ]; then
    target="$(resolve_latest_tag)" || die "无法解析 GitHub 最新 Release（网络或仓库问题）"
  fi
  local tver="${target#v}"
  log "目标 Release：$target（当前：${cur_tag:-无}）"
  if [ "$mode" = "update" ] && [ "$FRESH" != "1" ] && [ -n "$cur_tag" ] && [ "$cur_tag" = "$target" ] && [ "$cur_commit" != "" ]; then
    log "已是最新版本 $target（commit ${cur_commit:0:12}），无需更新"
    return 0
  fi

  [ "$FRESH" = "1" ] && { snapshot_data >/dev/null || true; }
  migrate_legacy

  # 下载/校验/解压
  local meta rid commit sha key ver
  meta="$(install_release "$target" | tail -1)" || exit 1
  IFS='|' read -r rid commit sha key ver <<<"$meta"
  [ -n "$rid" ] && [ -n "$commit" ] || die "解析 release 元数据失败：$meta"

  # 已在运行的旧版本：升级前快照数据
  local snap="" prev_json=""
  if compose_project_running && [ -n "$cur_commit" ]; then
    snap="$(snapshot_data)"
    log "升级前数据快照：$snap"
    prev_json="$(state_current_json "$(state_get '.current.dir')" "$cur_commit" "$(state_get '.current.sha256')" "$(state_get '.current.runtimeKey')" "$cur_ver" "$cur_tag" "$(state_get '.current.deployedAt')")"
  elif [ -f "$STATE_FILE" ] && [ -n "$(state_get '.current.commit')" ]; then
    prev_json="$(state_get '.current')"
  fi

  local when; when="$(date -Iseconds)"
  if switch_to "$rid" "$commit" "$sha" "$key" "$ver" "$target"; then
    local new_json history
    new_json="$(state_current_json "$rid" "$commit" "$sha" "$key" "$ver" "$target" "$when")"
    history="$(jq -c --argjson c "$new_json" '[($c)] + ((.history // []) | map(select(.commit != $c.commit))) | .[0:5]' "$STATE_FILE" 2>/dev/null || echo "[$new_json]")"
    write_state "$(jq -n --argjson c "$new_json" --argjson p "${prev_json:-null}" --argjson h "$history" '{schema:1,current:$c,previous:(if $p == null then null else $p end),history:$h}')"
    prune_backups
    # 清理不在 history/current/previous 的旧 release 目录（保留最近 5 个）
    local keep; keep="$(jq -r '[.current.dir, (.previous.dir // empty)] + [.history[].dir] | unique | .[]' "$STATE_FILE" 2>/dev/null | tr '\n' ' ')"
    local d
    for d in "$RELEASES"/*/; do
      [ -d "$d" ] || continue
      case "$d" in */.tmp-*) rm -rf "$d"; continue ;; esac
      local b; b="$(basename "$d")"
      case " $keep " in *" $b "*) ;; *) chmod -R u+w "$d" 2>/dev/null || true; rm -rf "$d" && log "已清理旧 release $b" ;; esac
    done
    log "更新完成：${cur_tag:-（首次部署）} → $target（commit ${commit:0:12}，sha256 ${sha:0:16}…，runtime ${key}）"
    compose ps
    return 0
  fi

  # 失败：回滚到 previous
  log "新版本切换失败，尝试回滚 …"
  if [ -n "$prev_json" ]; then
    local p_dir p_commit p_sha p_key p_ver p_tag p_when
    p_dir="$(printf '%s' "$prev_json" | jq -r '.dir')"
    p_commit="$(printf '%s' "$prev_json" | jq -r '.commit')"
    p_sha="$(printf '%s' "$prev_json" | jq -r '.sha256 // ""')"
    p_key="$(printf '%s' "$prev_json" | jq -r '.runtimeKey')"
    p_ver="$(printf '%s' "$prev_json" | jq -r '.version')"
    p_tag="$(printf '%s' "$prev_json" | jq -r '.tag')"
    if [ -d "$RELEASES/$p_dir" ] && switch_to "$p_dir" "$p_commit" "$p_sha" "$p_key" "$p_ver" "$p_tag"; then
      write_state "$(jq -n --argjson c "$(state_current_json "$p_dir" "$p_commit" "$p_sha" "$p_key" "$p_ver" "$p_tag" "$(date -Iseconds)")" --argjson h "$(state_get '.history // []')" '{schema:1,current:$c,previous:null,history:$h}')"
      log "已自动回滚到 $p_tag（commit ${p_commit:0:12}），线上健康"
    else
      log "自动回滚也失败！请人工检查 docker logs $CONTAINER"
    fi
  else
    log "没有可回滚的旧版本（首次部署失败），保留失败日志供排查"
  fi
  exit 1
}

do_rollback() {
  local cur_commit prev_dir
  cur_commit="$(state_get '.current.commit // empty')"
  if [ -n "$TO_TAG" ]; then
    local rid
    rid="$(ls -1 "$RELEASES" 2>/dev/null | grep -E "^${TO_TAG#v}-" | head -1 || true)"
    [ -n "$rid" ] || die "本地没有 $TO_TAG 的 release（先 --update --to $TO_TAG 安装）"
    local m; m="$(cat "$RELEASES/$rid/.release-meta" 2>/dev/null || true)"
    m="$(printf '%s' "$m" | tail -1)"
    local r_id commit sha key ver
    IFS='|' read -r r_id commit sha key ver <<<"$m"
    [ -n "$commit" ] && [ -n "$key" ] || die "无法读取 $rid 的版本元数据"
    # tag 可能是 vX.Y.Z：ver 形如 X.Y.Z 正好一致
    local tag="$TO_TAG"
    if switch_to "$rid" "$commit" "$sha" "$key" "$ver" "$TO_TAG"; then
      local cj; cj="$(state_current_json "$rid" "$commit" "$sha" "$key" "$ver" "$TO_TAG" "$(date -Iseconds)")"
      write_state "$(jq -n --argjson c "$cj" --argjson h "$(state_get '.history // []')" '{schema:1,current:$c,previous:null,history:$h}')"
      log "已切换到 $TO_TAG（commit ${commit:0:12}）"
      compose ps; return 0
    fi
    die "切换到 $TO_TAG 失败（健康门禁未通过）"
  fi
  local p
  p="$(state_get '.previous // empty')"
  [ -n "$p" ] || die "没有可回滚的上一个版本（state.json.previous 为空）"
  local p_dir p_commit p_sha p_key p_ver p_tag p_when
  p_dir="$(state_get '.previous.dir')"; p_commit="$(state_get '.previous.commit')"; p_sha="$(state_get '.previous.sha256 // ""')"
  p_key="$(state_get '.previous.runtimeKey')"; p_ver="$(state_get '.previous.version')"; p_tag="$(state_get '.previous.tag')"
  [ -d "$RELEASES/$p_dir" ] || die "previous release 目录已不存在：$p_dir"
  snapshot_data >/dev/null || true
  if switch_to "$p_dir" "$p_commit" "$p_sha" "$p_key" "$p_ver" "$p_tag"; then
    local cj; cj="$(state_current_json "$p_dir" "$p_commit" "$p_sha" "$p_key" "$p_ver" "$p_tag" "$(date -Iseconds)")"
    write_state "$(jq -n --argjson c "$cj" --argjson h "$(state_get '.history // []')" '{schema:1,current:$c,previous:null,history:$h}')"
    log "已回滚到 $p_tag（commit ${p_commit:0:12}）"
    compose ps
  else
    die "回滚失败，请检查 docker logs $CONTAINER"
  fi
}

case "$ACTION" in
  list)
    echo "实例目录：$ROOT/deploys"
    for d in "$ROOT"/deploys/*/; do
      [ -d "$d" ] || continue
      n="$(basename "$d")"
      st="$(docker ps -a --filter "name=^credit-atlas-$n$" --format '{{.Status}}' 2>/dev/null | head -1)"
      pt="$(grep -oE '[0-9.]+:([0-9]+):3100' "$d/compose.yml" 2>/dev/null | head -1 | cut -d: -f2)"
      cv="$(jq -r '.current.tag // "-"' "$d/state.json" 2>/dev/null || echo '-')"
      printf '%-12s port=%-6s version=%-8s status=%s\n' "$n" "${pt:-?}" "$cv" "${st:-未部署}"
    done
    exit 0 ;;
  backup)
    B="$BACKUPS/$(date +%Y%m%d-%H%M%S)-manual"
    mkdir -p "$B"
    [ -d "$DATA_DIR" ] && cp -a "$DATA_DIR" "$B/data"
    [ -f "$ENV_FILE" ] && cp -a "$ENV_FILE" "$B/.env"
    log "已备份数据到 $B（$(du -sh "$B" | cut -f1)）"
    exit 0 ;;
  restore)
    [ -n "$RESTORE_FROM" ] || { echo "可用快照："; ls -1t "$BACKUPS" 2>/dev/null | head -10; exit 0; }
    B="$BACKUPS/$RESTORE_FROM"; [ -d "$B" ] || die "找不到快照：$B"
    log "停止容器并从 $B 恢复数据 …"
    if [ -f "$COMPOSE_FILE" ]; then compose down >/dev/null 2>&1 || true; fi
    rm -rf "$DATA_DIR"; mkdir -p "$DATA_DIR"; cp -a "$B/data/." "$DATA_DIR/"
    [ -f "$B/.env" ] && cp -a "$B/.env" "$ENV_FILE" && chmod 600 "$ENV_FILE"
    compose up -d >/dev/null 2>&1 || true
    log "数据已恢复并重启"
    exit 0 ;;
  stop)
    [ -f "$COMPOSE_FILE" ] && compose down || true
    log "实例 $NAME 已停止（数据保留在 $DATA_DIR）"
    exit 0 ;;
  logs)
    compose logs -f; exit 0 ;;
  status)
    if [ -f "$COMPOSE_FILE" ]; then compose ps; fi
    if [ -f "$STATE_FILE" ]; then
      echo "版本状态：$(jq -c '{current:{tag:.current.tag,dir:.current.dir,commit:.current.commit,runtimeKey:.current.runtimeKey},previous:(.previous|if .==null then null else {tag:.tag,dir:.dir} end)}' "$STATE_FILE" 2>/dev/null || echo '无法解析 state.json')"
    else
      echo "版本状态：无（尚未通过 Release 部署）"
    fi
    echo "健康摘要：$(health_summary)"
    exit 0 ;;
  check-update)
    cur="$(state_get '.current.tag // empty')"
    latest="$(resolve_latest_tag)" || die "无法解析最新 Release"
    if [ "$cur" = "$latest" ]; then log "已是最新：$cur"; exit 2; fi
    log "当前 ${cur:-无}，最新 $latest 可更新"
    exit 0 ;;
  rebuild-runtime)
    rid="$(state_get '.current.dir // empty')"; key="$(state_get '.current.runtimeKey // empty')"
    [ -n "$rid" ] || die "当前没有已部署版本"
    FORCE_RUNTIME=1
    ensure_runtime_image "$RELEASES/$rid" "$key"
    compose up -d --force-recreate >/dev/null
    log "运行时镜像已重建并重启（保留当前版本 ${rid}）"
    exit 0 ;;
  rollback)
    do_rollback; exit $? ;;
  update)
    do_install_or_update update; exit $? ;;
  deploy)
    do_install_or_update deploy; exit $? ;;
esac
