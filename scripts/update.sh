#!/usr/bin/env bash
# Credit Atlas 手动更新（已部署环境的版本升级）
#
# 做的事：比对目标版本 → 下载并校验发布包（SHA256 + 源码指纹）→ 备份当前代码 →
#         原子替换源码（不动 data/、credentials/、.env、MySQL 卷）→ 重建启动 →
#         健康闸门核对版本，失败自动回滚到上一版。
# 安全边界：只改代码目录与镜像，**永不触碰运行数据**；任何一步失败都会回滚。
#
# 用法：
#   ./scripts/update.sh                 # 更新到 GitHub 最新 Release
#   ./scripts/update.sh --check         # 只检查：最新 Release / main / release 三条通道（不安装）
#   ./scripts/update.sh --version 0.2.2 # 更新到指定版本
#   ./scripts/update.sh --source DIR    # 用本地已解压的发布包目录（离线更新）
#   ./scripts/update.sh --ref main      # 部署任意分支最新提交（未发布改动：版本号不变，按提交编号指代）
#   ./scripts/update.sh --channel dev      # 开发通道：等价 --ref main
#   ./scripts/update.sh --channel release  # 发行通道：等价 --ref release
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

say() { printf '\033[1;36m[update]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[update] %s\033[0m\n' "$*" >&2; exit 1; }

REPO="${UPDATE_REPO:-yfireabyss/credit-atlas}"
API="https://api.github.com/repos/$REPO"
CURRENT="$(head -1 VERSION 2>/dev/null | tr -d '[:space:]' || echo 0.0.0)"
# 版本号只在发版时变化；日常改动一律以提交编号指代（COMMIT 文件或源码清单哈希）
CURRENT_COMMIT="$(head -1 COMMIT 2>/dev/null | tr -d '[:space:]' || true)"
[ -z "$CURRENT_COMMIT" ] && CURRENT_COMMIT="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || true)"
TARGET=""
REF=""
CHANNEL=""
MODE="update"
SOURCE_DIR=""
SRC=""
_health_default="http://127.0.0.1:3100/health"
if [ -z "${HEALTH_URL:-}" ] && [ -f .env ]; then
  _pub="$(grep -E '^PUBLIC_BASE_URL=' .env | head -1 | cut -d= -f2- | tr -d '\r')"
  [ -n "$_pub" ] && _health_default="${_pub%/}/health"
fi
HEALTH_URL="${HEALTH_URL:-$_health_default}"

while [ $# -gt 0 ]; do
  case "$1" in
    --check) MODE="check"; shift ;;
    --version) TARGET="${2:-}"; shift 2 ;;
    --source) SOURCE_DIR="${2:-}"; shift 2 ;;
    --ref) REF="${2:-}"; shift 2 ;;
    --channel) CHANNEL="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) die "未知参数：$1" ;;
  esac
done

if [ -n "$CHANNEL" ]; then
  case "$CHANNEL" in
    dev) REF="${REF:-main}" ;;
    release) REF="${REF:-release}" ;;
    *) die "未知通道：$CHANNEL（可选 dev / release）" ;;
  esac
fi

_branch_sha() {
  curl -fsSL -m 15 "$API/commits/$1" 2>/dev/null \
    | python3 -c 'import json,sys;print((json.load(sys.stdin) or {}).get("sha","")[:7])' 2>/dev/null || true
}

# --check：只读，报告「最新 Release / main / release 分支」三条通道
if [ "$MODE" = "check" ]; then
  say "当前部署：${CURRENT}.${CURRENT_COMMIT:0:7}"
  _rel="$(curl -fsSL -m 15 "$API/releases/latest" 2>/dev/null \
    | python3 -c 'import json,sys;print(json.load(sys.stdin).get("tag_name","").lstrip("v"))' 2>/dev/null || true)"
  if [ -n "$_rel" ]; then say "发布通道：最新 Release v$_rel（update.sh --version $_rel）"
  else say "发布通道：查询失败（接口限流或网络不通）"; fi
  for _b in main release; do
    _sha="$(_branch_sha "$_b")"
    if [ -z "$_sha" ]; then say "分支 $_b：查询失败（接口限流或分支不存在）"
    elif [ "$_sha" = "${CURRENT_COMMIT:0:7}" ]; then say "分支 $_b：已是最新 $_sha"
    else say "分支 $_b：有新提交 $_sha（update.sh --ref $_b）"; fi
  done
  exit 0
fi

# 1) 解析目标版本
if [ -n "$REF" ]; then
  case "$REF" in
    main) say "目标来源：开发通道 main（未发布改动按提交编号指代，不改版本号）" ;;
    release) say "目标来源：发行通道 release" ;;
    *) say "目标来源：分支 $REF（未发布改动按提交编号指代，不改版本号）" ;;
  esac
  # 提交号来源①：API（匿名接口可能被限流，取不到不致命）
  REF_SHA="$(curl -fsSL -m 15 "$API/commits/$REF" 2>/dev/null | python3 -c 'import json,sys;print((json.load(sys.stdin) or {}).get("sha","") or "")' 2>/dev/null || true)"
  TARGET="dev"
elif [ -z "$TARGET" ] && [ -z "$SOURCE_DIR" ]; then
  say "查询最新 Release：$REPO"
  json="$(curl -fsSL -m 15 "$API/releases/latest" 2>/dev/null || true)"
  [ -n "$json" ] || die "无法访问 $API（检查网络或 UPDATE_REPO）"
  TARGET="$(printf '%s' "$json" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("tag_name","").lstrip("v"))' 2>/dev/null || true)"
  [ -n "$TARGET" ] || die "未能解析最新版本号"
  NOTES="$(printf '%s' "$json" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("body",""))' 2>/dev/null || true)"
else
  NOTES=""
fi

if [ -n "$SOURCE_DIR" ]; then
  [ -f "$SOURCE_DIR/VERSION" ] || die "本地发布包缺少 VERSION：$SOURCE_DIR"
  TARGET="$(head -1 "$SOURCE_DIR/VERSION" | tr -d '[:space:]')"
fi

NEWER=0
python3 - "$CURRENT" "$TARGET" "${REF:-}" <<'PY' || NEWER=$?
import sys, re
def v(s):
    nums = re.findall(r"\d+", s or "")
    return tuple(int(x) for x in nums[:3]) or (0,)
cur, tgt = v(sys.argv[1]), v(sys.argv[2])
ref = sys.argv[3] if len(sys.argv) > 3 else ""
label = f"{sys.argv[1]}+{ref}" if ref else sys.argv[2]
print(f"[update] 当前 {sys.argv[1]} → 目标 {label}")
sys.exit(0 if tgt > cur else (3 if tgt == cur else 4))
PY
# 2) 取发布包（Release 资产优先，其次 git archive 的 tag 源码包）
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
if [ -n "$SOURCE_DIR" ]; then
  SRC="$SOURCE_DIR"
else
  PKG="credit-atlas-$TARGET.tar.gz"
  URL="$API/releases/tags/v$TARGET"
  rel="$(curl -fsSL -m 20 "$URL" 2>/dev/null || true)"
  asset="$(printf '%s' "$rel" | python3 -c '
import json,sys
try:
    d=json.load(sys.stdin)
    for a in d.get("assets") or []:
        if a.get("name")=="credit-atlas-'"$TARGET"'.tar.gz":
            print(a.get("browser_download_url","")); break
except Exception: pass' 2>/dev/null || true)"
  if [ -n "$asset" ]; then
    say "下载发布资产：$PKG"
    curl -fsSL -m 120 -o "$WORK/$PKG" "$asset"
    sums="$(printf '%s' "$rel" | python3 -c '
import json,sys
try:
    d=json.load(sys.stdin)
    for a in d.get("assets") or []:
        if a.get("name")=="SHA256SUMS":
            print(a.get("browser_download_url","")); break
except Exception: pass' 2>/dev/null || true)"
    if [ -n "$sums" ]; then
      curl -fsSL -m 30 -o "$WORK/SHA256SUMS" "$sums"
      want="$(grep -E "  $PKG\$" "$WORK/SHA256SUMS" | awk '{print $1}' | head -1)"
      got="$(sha256sum "$WORK/$PKG" | awk '{print $1}')"
      [ -n "$want" ] && [ "$want" = "$got" ] || die "SHA256 校验失败（发布包坏了或被改过）"
      say "SHA256 校验通过"
    fi
  else
    if [ -n "$REF" ]; then
      say "下载源码包：$REF（${REF_SHA:0:12}）"
    else
      say "Release 未附资产，改用源码包 v$TARGET"
    fi
    curl -fsSL -m 120 -o "$WORK/src.tar.gz" "$API/tarball/${REF:-v$TARGET}"
    mkdir -p "$WORK/src"
    tar tzf "$WORK/src.tar.gz" > "$WORK/list.txt" 2>/dev/null || true
    if grep -qx 'VERSION' "$WORK/list.txt"; then
      tar xzf "$WORK/src.tar.gz" -C "$WORK/src"
    else
      tar xzf "$WORK/src.tar.gz" -C "$WORK/src" --strip-components=1
    fi
    SRC="$WORK/src"
  fi
  if [ -z "$SRC" ]; then
    mkdir -p "$WORK/src"
    # 发布资产可能是平铺 tar（顶层直接是 VERSION/backend_py）或带一个顶层目录（GitHub tarball）。
    tar tzf "$WORK/$PKG" > "$WORK/list.txt" 2>/dev/null || true
    top="$(head -1 "$WORK/list.txt" | cut -d/ -f1)"
    if [ "$top" = "VERSION" ] || grep -qx 'VERSION' "$WORK/list.txt"; then
      tar xzf "$WORK/$PKG" -C "$WORK/src"
    else
      tar xzf "$WORK/$PKG" -C "$WORK/src" --strip-components=1
    fi
    SRC="$WORK/src"
  fi
fi

# 2.5) 内容身份比对：版本号相同但提交不同，也要更新；两者都同则无需更新
if [ -n "$REF" ]; then
  # 提交号来源②：tarball 顶层目录名（形如 yfireabyss-credit-atlas-1dea05e），不依赖 API
  if [ -z "$REF_SHA" ]; then
    _tar_root="$(head -1 "$WORK/list.txt" 2>/dev/null | cut -d/ -f1)"
    REF_SHA="$(printf '%s' "$_tar_root" | grep -oE '[0-9a-f]{7,40}$' || true)"
  fi
  [ -n "$REF_SHA" ] || die "无法确定分支 $REF 的提交编号"
  printf '%s\n' "$REF_SHA" > "$SRC/COMMIT"
fi
_cur_id="$(head -1 COMMIT 2>/dev/null | tr -d '[:space:]' || true)"
[ -z "$_cur_id" ] && _cur_id="$(sha256sum deploy/manifest.json 2>/dev/null | cut -c1-40)"
_tgt_commit="$(head -1 "$SRC/COMMIT" 2>/dev/null | tr -d '[:space:]' || true)"
_tgt_id="$_tgt_commit"
[ -z "$_tgt_id" ] && _tgt_id="$(sha256sum "$SRC/deploy/manifest.json" 2>/dev/null | cut -c1-40)"
_TGT_VER="$(head -1 "$SRC/VERSION" 2>/dev/null | tr -d '[:space:]' || echo "$TARGET")"
[ -n "$REF" ] && TARGET="$_TGT_VER"
if [ "$CURRENT" = "$_TGT_VER" ] && [ -n "$_cur_id" ] && [ "${_cur_id:0:7}" = "${_tgt_id:0:7}" ]; then
  say "当前已是最新（$CURRENT.${_cur_id:0:7}）"
  exit 0
fi
say "目标：${_TGT_VER}.${_tgt_id:0:7}｜当前：${CURRENT}.${_cur_id:0:7}"

# 3) 指纹校验：新包内所有文件必须与 manifest 逐一匹配，且版本号一致
say "校验发布包指纹…"
[ "$(head -1 "$SRC/VERSION" | tr -d '[:space:]')" = "$_TGT_VER" ] || die "发布包版本与目标不符"
# 用新包自带的 gen_manifest 校验（新版本可能新增了要跳过的源文件，如 _token_crypto.py）
VERIFY_PY="$ROOT/scripts/gen_manifest.py"
if [ -f "$SRC/scripts/gen_manifest.py" ]; then VERIFY_PY="$SRC/scripts/gen_manifest.py"; fi
python3 "$VERIFY_PY" --verify --root "$SRC" >/dev/null || {
  python3 "$VERIFY_PY" --verify --root "$SRC" || true
  die "发布包源码指纹校验失败，拒绝更新"
}

# 4) 备份当前代码（只备份代码，不动 data/）
BACKUP="$ROOT/.update-backups/$(date +%Y%m%d-%H%M%S)-$CURRENT"
mkdir -p "$BACKUP"
for d in backend_py frontend plugins scripts deploy; do
  [ -d "$d" ] && cp -a "$d" "$BACKUP/"
done
for f in VERSION Dockerfile docker-compose.yml CHANGELOG.md .env.example COMMIT; do
  [ -f "$f" ] && cp -a "$f" "$BACKUP/"
done
say "已备份当前代码到 $BACKUP（不含 data/）"

# 5) 替换源码（逐项原子替换；data/credentials/.env/MySQL 卷不在范围内）
replace_dir() {  # $1=相对路径
  # ⚠️ 绝不能 rm -rf 掉 $ROOT/$rel 本身：plugins/ 与 frontend/ 是容器的 bind mount 挂载点，
  # 删掉目录会让容器里的挂载变成已删除 inode，容器内目录瞬间为空、插件全灭。
  # 必须保留目录 inode，只原地替换它下面的一级内容。
  local rel="$1"
  [ -d "$SRC/$rel" ] || return 0
  mkdir -p "$ROOT/$rel"
  find "$ROOT/$rel" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
  cp -a "$SRC/$rel/." "$ROOT/$rel/"
}
replace_file() {
  local rel="$1"
  [ -f "$SRC/$rel" ] || return 0
  cp -a "$SRC/$rel" "$ROOT/$rel.new"
  mv "$ROOT/$rel.new" "$ROOT/$rel"
}
for d in backend_py frontend plugins scripts deploy; do replace_dir "$d"; done
for f in VERSION Dockerfile CHANGELOG.md .env.example; do replace_file "$f"; done
if [ -f docker-compose.yml ]; then
  say "保留现有 docker-compose.yml（部署定制版不覆盖；需要更新 compose 请手动对比）"
else
  replace_file docker-compose.yml
fi
say "源码已替换为 $TARGET"

# 提交编号先落地：容器通过 /app/COMMIT、/app/release-src/COMMIT 回报它，
# 健康闸门要靠它判断「已经是新内容」（同版本不同提交）。
if [ -n "$_tgt_commit" ]; then
  printf '%s\n' "$_tgt_commit" > "$ROOT/COMMIT"
  if [ -d "$ROOT/release-src" ]; then printf '%s\n' "$_tgt_commit" > "$ROOT/release-src/COMMIT" || true; fi
fi

# 6) 按变更范围决定是否重建/重启容器
# plugins/ 与 frontend/ 是容器的 bind mount；只改这两处（以及 deploy、scripts）时，
# 调 /api/hot-reload/apply 让插件热加载，前端 server.py 每次请求读盘，无需重启。
# 只有镜像内 COPY 的内容（backend_py/app、Dockerfile、requirements.txt、VERSION 等）变化时才重建。
DC="docker compose"
docker compose version >/dev/null 2>&1 || DC="docker-compose"
COMMIT="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
restore_dir() {
  local rel="$1"
  if [ -d "$BACKUP/$rel" ]; then
    mkdir -p "$ROOT/$rel"
    find "$ROOT/$rel" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
    cp -a "$BACKUP/$rel/." "$ROOT/$rel/"
  fi
}
NEED_REBUILD=0
if [ -f "$BACKUP/Dockerfile" ] && ! cmp -s "$ROOT/Dockerfile" "$BACKUP/Dockerfile"; then NEED_REBUILD=1; fi
if [ -f "$BACKUP/backend_py/Dockerfile" ] && ! cmp -s "$ROOT/backend_py/Dockerfile" "$BACKUP/backend_py/Dockerfile"; then NEED_REBUILD=1; fi
if [ -f "$BACKUP/backend_py/requirements.txt" ] && ! cmp -s "$ROOT/backend_py/requirements.txt" "$BACKUP/backend_py/requirements.txt"; then NEED_REBUILD=1; fi
if [ -f "$BACKUP/VERSION" ] && ! cmp -s "$ROOT/VERSION" "$BACKUP/VERSION"; then NEED_REBUILD=1; fi
if [ -d "$BACKUP/backend_py/app" ] && ! diff -rq "$ROOT/backend_py/app" "$BACKUP/backend_py/app" >/dev/null 2>&1; then NEED_REBUILD=1; fi
if [ "$NEED_REBUILD" = "1" ]; then
  say "检测到镜像内代码变化：重建后端镜像并重启服务容器"
  APP_VERSION="$TARGET" APP_COMMIT="$COMMIT" APP_BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    $DC up -d --build || {
      say "构建失败，回滚到 $CURRENT"
      for d in backend_py frontend plugins scripts deploy; do restore_dir "$d"; done
      for f in VERSION Dockerfile docker-compose.yml CHANGELOG.md .env.example; do if [ -f "$BACKUP/$f" ]; then cp -a "$BACKUP/$f" "$ROOT/$f"; fi; done
      if [ -f "$BACKUP/COMMIT" ]; then cp -a "$BACKUP/COMMIT" "$ROOT/COMMIT"; fi
      $DC up -d --build || true
      die "更新失败，已回滚到 $CURRENT"
    }
else
  say "仅挂载目录/静态资源变化：不重建镜像、不重启容器"
  python3 - "$HEALTH_URL" "$ROOT" <<'PYEOF' || true
import json, os, sys, urllib.request
base, root = sys.argv[1].rsplit("/health", 1)[0], sys.argv[2]
au = ap = ""
try:
    for line in open(os.path.join(root, ".env"), encoding="utf-8"):
        if line.startswith("ADMIN_USER="): au = line.split("=", 1)[1].strip()
        if line.startswith("ADMIN_PASS="): ap = line.split("=", 1)[1].strip()
except Exception:
    pass
def post(path, obj, token=""):
    hdr = {"Content-Type": "application/json"}
    if token: hdr["Authorization"] = "Bearer " + token
    req = urllib.request.Request(base + path, data=json.dumps(obj).encode(), headers=hdr, method="POST")
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode())
try:
    tok = post("/api/login", {"username": au, "password": ap}).get("token", "")
    if tok:
        d = post("/api/hot-reload/apply", {}, tok)
        print("[update] 插件热加载：plugins=%s errors=%s" % (d.get("plugins"), len(d.get("errors") or {})))
except Exception as e:
    print("[update] 插件热加载失败：%s" % e)
PYEOF
fi

say "等待新版本就绪…"
OK=0
for i in $(seq 1 60); do
  body="$(curl -fsS -m 3 "$HEALTH_URL" 2>/dev/null || true)"
  if [ -n "$body" ]; then
    ver="$(printf '%s' "$body" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("version",""))' 2>/dev/null || true)"
    hcommit="$(printf '%s' "$body" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("commit","") or "")' 2>/dev/null || true)"
    if [ -n "$REF" ]; then
      if [ -n "$hcommit" ] && [ "${_tgt_commit:0:7}" = "${hcommit:0:7}" ]; then OK=1; break; fi
    elif [ "$ver" = "$TARGET" ]; then
      # 目标提交已知且线上回报了提交编号时，两者必须一致（同版本不同提交也算内容变化）
      if [ -n "$_tgt_commit" ] && [ -n "$hcommit" ] && [ "${_tgt_commit:0:7}" != "${hcommit:0:7}" ]; then
        sleep 2; continue
      fi
      OK=1; break
    fi
  fi
  sleep 2
done
if [ "$OK" != "1" ]; then
  say "新版本未就绪，回滚到 $CURRENT"
  for d in backend_py frontend plugins scripts deploy; do restore_dir "$d"; done
  for f in VERSION Dockerfile docker-compose.yml CHANGELOG.md .env.example; do if [ -f "$BACKUP/$f" ]; then cp -a "$BACKUP/$f" "$ROOT/$f"; fi; done
  if [ -f "$BACKUP/COMMIT" ]; then cp -a "$BACKUP/COMMIT" "$ROOT/COMMIT"; fi
  APP_VERSION="$CURRENT" $DC up -d --build || true
  die "健康检查未通过，已回滚到 $CURRENT"
fi

say "更新完成：${CURRENT}.${_cur_id:0:7} → ${_TGT_VER}.${_tgt_id:0:7} ✔"
if [ -n "${NOTES:-}" ]; then printf '\n===== 本次更新内容 =====\n%s\n' "$NOTES"; fi
