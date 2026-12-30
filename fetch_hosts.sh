#!/bin/bash
# 从各主机 SSH 抓取「token 小时数据」与「会话扫描」，落到 data/ 供看板容器读取。
#
# 设计：
#   - 每小时跑一次；T430 用免密 SSH 连各主机，远端执行扫描脚本，tar 打包回传
#   - 抓到的东西是「替换式」的（每次覆盖同名文件），不会随时间累积
#   - 存储上限：token/会话只保留最近 KEEP_DAYS 天；两个目录总量超过
#     MAX_MB 时再按天数往前裁；每次运行打印当前占用
#   - 看板容器负责合并与全部计算（720h 窗口系数、加权天数），本脚本只搬数据
#
# 用法: bash fetch_hosts.sh
set -u

BASE="${BASE:-/home/fireabyss/credit-mcp}"
DATA="$BASE/data"
# 归档后：主机快照统一落 data/archive/hosts/{tokens,sessions}/（见 backend_py/app/data_paths.py）
HOSTS_DATA="$DATA/archive/hosts"
SSH_OPTS="-o BatchMode=yes -o ConnectTimeout=12 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR"
KEEP_DAYS="${KEEP_DAYS:-45}"
MAX_MB="${MAX_MB:-100}"
# 主机名:展示名
HOSTS="${HOSTS:-office:kylin-pc dev:dev ubun-serv:ubun-serv r9000p:r9000p}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$HOSTS_DATA/tokens" "$HOSTS_DATA/sessions" || exit 1

ok=0; fail=0
for pair in $HOSTS; do
  h="${pair%%:*}"; label="${pair##*:}"
  if ! ssh $SSH_OPTS "$h" 'echo ok' </dev/null >/dev/null 2>&1; then
    echo "[skip] $h 不可达"
    fail=$((fail+1)); continue
  fi
  # 确保远端有扫描脚本（首次或更新时自动补齐）
  ssh $SSH_OPTS "$h" 'mkdir -p ~/.dsh/credit-push' </dev/null >/dev/null 2>&1
  ssh $SSH_OPTS "$h" 'cat > ~/.dsh/credit-push/scan_tokens.mjs' < "$BASE/scan_tokens.mjs" 2>/dev/null
  ssh $SSH_OPTS "$h" 'cat > ~/.dsh/credit-push/scan_sessions.mjs' < "$BASE/scan_sessions.mjs" 2>/dev/null
  # 远端扫描 → 打包 → 回传
  # node 路径：非交互 SSH 的 PATH 很窄，要兜底常见安装位置
  rm -rf "$TMP/$h"; mkdir -p "$TMP/$h"
  ssh $SSH_OPTS "$h" \
    'NODE=$(command -v node || ls /opt/node24/bin/node /usr/local/bin/node /usr/bin/node 2>/dev/null | head -1); [ -x "$NODE" ] || exit 3; cd ~/.dsh/credit-push && "$NODE" scan_tokens.mjs ~/.dsh/sessions > /tmp/tok.json 2>/dev/null; "$NODE" scan_sessions.mjs ~/.dsh/sessions '"$label"' > /tmp/sess.json 2>/dev/null; tar czf /tmp/out.tgz -C /tmp tok.json sess.json 2>/dev/null && cat /tmp/out.tgz' \
    < /dev/null > "$TMP/$h.tgz" 2>/dev/null
  if [ ! -s "$TMP/$h.tgz" ]; then
    echo "[fail] $h 抓取失败"
    fail=$((fail+1)); continue
  fi
  tar xzf "$TMP/$h.tgz" -C "$TMP/$h" 2>/dev/null || { echo "[fail] $h 解包失败"; fail=$((fail+1)); continue; }
  [ -f "$TMP/$h/tok.json" ] || echo '{"hours":{}}' > "$TMP/$h/tok.json"
  [ -f "$TMP/$h/sess.json" ] || echo '{"sessions":[]}' > "$TMP/$h/sess.json"

  NOW="$(date -Iseconds)"
  python3 - "$TMP/$h/tok.json" "$HOSTS_DATA/tokens/$label.json" "$label" "$NOW" <<'PY'
import json, os, sys
src, dst, host, now = sys.argv[1:5]
try: j = json.load(open(src))
except Exception: j = {}
tmp = dst + ".tmp"
json.dump({"host": host, "receivedAt": now, "hours": j.get("hours", {})}, open(tmp, "w"))
os.replace(tmp, dst)          # 原子替换，避开旧文件属主导致的写失败
PY
  python3 - "$TMP/$h/sess.json" "$HOSTS_DATA/sessions/$label.json" "$label" "$NOW" <<'PY'
import json, os, sys
src, dst, host, now = sys.argv[1:5]
try: j = json.load(open(src))
except Exception: j = {}
tmp = dst + ".tmp"
json.dump({"host": host, "receivedAt": now, "sessions": j.get("sessions", [])}, open(tmp, "w"))
os.replace(tmp, dst)
PY
  echo "[ok] $h -> $label"
  ok=$((ok+1))
done

# ---- 存储上限：只保留最近 KEEP_DAYS 天 ----
python3 - "$HOSTS_DATA" "$KEEP_DAYS" <<'PY'
import json, sys, glob, os, time
data, keep = sys.argv[1], int(sys.argv[2])
cut = time.time() - keep * 86400
for path in glob.glob(os.path.join(data, "tokens", "*.json")):
    try: j = json.load(open(path))
    except Exception: continue
    h = j.get("hours", {})
    new = {}
    for k, v in h.items():
        p = k.split("|")
        if len(p) < 3: continue
        try: t = time.mktime(time.strptime(p[1] + " " + p[2].zfill(2), "%Y-%m-%d %H"))
        except Exception: continue
        if t >= cut: new[k] = v
    if len(new) != len(h):
        j["hours"] = new
        json.dump(j, open(path, "w"))
for path in glob.glob(os.path.join(data, "sessions", "*.json")):
    try: j = json.load(open(path))
    except Exception: continue
    s = j.get("sessions", [])
    keep_s = []
    for x in s:
        calls = x.get("calls") or []
        t = max([c.get("t", 0) for c in calls] or [0])
        if t / 1000 >= cut: keep_s.append(x)
    if len(keep_s) != len(s):
        j["sessions"] = keep_s
        json.dump(j, open(path, "w"))
PY

# ---- 超限再裁：总量 > MAX_MB 时按天数从旧到新砍 ----
CUR_MB=$(du -sm "$HOSTS_DATA/tokens" "$HOSTS_DATA/sessions" 2>/dev/null | awk '{s+=$1} END {print s+0}')
if [ "${CUR_MB:-0}" -gt "$MAX_MB" ]; then
  echo "[cap] 占用 ${CUR_MB}MB > ${MAX_MB}MB，裁到 30 天"
  python3 - "$HOSTS_DATA" 30 <<'PY'
import json, sys, glob, os, time
data, keep = sys.argv[1], int(sys.argv[2])
cut = time.time() - keep * 86400
for path in glob.glob(os.path.join(data, "tokens", "*.json")):
    try: j = json.load(open(path))
    except Exception: continue
    h = j.get("hours", {})
    j["hours"] = {k: v for k, v in h.items()
                  if (lambda p: len(p) >= 3 and time.mktime(time.strptime(p[1] + " " + p[2].zfill(2), "%Y-%m-%d %H")) >= cut)(k.split("|"))}
    json.dump(j, open(path, "w"))
for path in glob.glob(os.path.join(data, "sessions", "*.json")):
    try: j = json.load(open(path))
    except Exception: continue
    j["sessions"] = [x for x in j.get("sessions", [])
                      if max([c.get("t", 0) for c in (x.get("calls") or [])] or [0]) / 1000 >= cut]
    json.dump(j, open(path, "w"))
PY
  CUR_MB=$(du -sm "$HOSTS_DATA/tokens" "$HOSTS_DATA/sessions" 2>/dev/null | awk '{s+=$1} END {print s+0}')
fi

# ---- 各主机会话日志软上限 ----
# 真正的存储增长点是各主机的 ~/.dsh/sessions（DSH 自己的会话日志）。
# 这里设一个上限：超过 MAX_LOG_MB 才动手，从最旧的文件开始删，删到阈值以下。
# 每次运行都打印占用，便于观察增长；未超限绝不删任何东西。
MAX_LOG_MB="${MAX_LOG_MB:-800}"
for pair in $HOSTS; do
  h="${pair%%:*}"
  ssh $SSH_OPTS "$h" "MAX_LOG_MB=$MAX_LOG_MB HOSTLBL=$h bash -s" <<'REMOTE' 2>/dev/null
set -u
DIR="$HOME/.dsh/sessions"
[ -d "$DIR" ] || exit 0
CUR=$(du -sm "$DIR" 2>/dev/null | cut -f1)
CUR=${CUR:-0}
if [ "$CUR" -gt "$MAX_LOG_MB" ]; then
  # 按修改时间从旧到新删 .zstd 会话文件
  find "$DIR" -name 'session.v4.jsonl.zstd' -type f -printf '%T@ %p\n' 2>/dev/null | sort -n | cut -d' ' -f2- \
    | while IFS= read -r f; do
        du -sm "$DIR" 2>/dev/null | cut -f1 | grep -qx "$MAX_LOG_MB" && break
        N=$(du -sm "$DIR" 2>/dev/null | cut -f1); N=${N:-0}
        [ "$N" -le "$MAX_LOG_MB" ] && break
        rm -f "$f"
      done
  echo "[logcap] $HOSTLBL: 会话日志 ${CUR}MB → $(du -sm "$DIR" | cut -f1)MB (上限 ${MAX_LOG_MB}MB, 已删最旧)"
else
  echo "[log] $HOSTLBL: 会话日志 ${CUR}MB (上限 ${MAX_LOG_MB}MB)"
fi
REMOTE
done

# ---- 重建「计费 session → 主机·会话名」映射（容器内读取该文件）----
if [ -f "$BASE/build_session_map.py" ]; then
  cd "$BASE" || exit 1
  USAGE_DB="$DATA/archive/legacy/usage.sqlite" SESSION_MAP_OUT="$DATA/archive/analysis/session-map.json" \
    python3 build_session_map.py "$HOSTS_DATA"/sessions/*.json >/tmp/build_map.log 2>&1 \
    && echo "[map] 映射已重建: $(grep -o '匹配 [0-9]*/[0-9]*' /tmp/build_map.log | tr '\n' ' ')" \
    || echo "[map] 重建失败: $(tail -2 /tmp/build_map.log | tr '\n' ' ')"
fi

echo "[done] 成功 $ok / 失败 $fail · token+session 占用 ${CUR_MB}MB (上限 ${MAX_MB}MB, 保留 ${KEEP_DAYS} 天)"
