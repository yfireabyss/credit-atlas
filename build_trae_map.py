#!/usr/bin/env python3
"""构建 Trae session → (主机·会话名) 映射

输入：
  - 各主机 scan_trae_sessions.mjs 的输出 JSON（{host, sessions:[{title,cwd,calls:[{t,m}]}]}）
  - usage 表里 Trae 的 session 聚合（session, account, model, first_ts, last_ts, credit）

输出：
  data/trae-map.json  ——  { "<trae-session-id>": "主机·会话标题", ... }

匹配算法（时间窗 + 模型）：
  对每个 Trae session，取 [first_ts-W, last_ts+W] 窗口（W=180s）内
  模型相同的 DSH 调用，统计每个 DSH 会话命中次数；命中最多者即归属。
  只有唯一候选时才写入（避免误判）。
"""
import json
import os
import sqlite3
import sys
from collections import defaultdict

DB = 'data/archive/legacy/usage.sqlite'
OUT = 'data/trae-map.json'
WIN_MS = 180_000

# ---------- 1) 读各主机扫描结果 ----------
hosts = []   # [{host, sessions:[{title,cwd,calls}]}]
for path in sys.argv[1:]:
    if not os.path.exists(path):
        print('  跳过（不存在）:', path)
        continue
    d = json.load(open(path))
    hosts.append(d)
    print(f'  主机 {d["host"]}: {len(d["sessions"])} 个会话用过 trae')

# 把所有主机的调用摊平成时间索引
#   (t, model) → [dshSessionKey...] 按时间与模型索引的会话键列表
call_index = defaultdict(list)   # model -> [(t, dshKey, host, title)]
for h in hosts:
    for s in h['sessions']:
        key = f"{h['host']}::{s['dsh']}"
        for c in s.get('calls') or []:
            if c.get('t'):
                call_index[c.get('m') or ''].append((c['t'], key, h['host'], s.get('title') or ''))

print('  模型索引:', {k: len(v) for k, v in call_index.items()})

# ---------- 2) 读 Trae session 聚合 ----------
db = sqlite3.connect(DB)
cur = db.cursor()
rows = cur.execute("""
    SELECT session, account, model, MIN(ts), MAX(ts), SUM(credit), COUNT(*)
    FROM usage WHERE platform='Trae' AND session<>''
    GROUP BY session ORDER BY MIN(ts)
""").fetchall()
print('  Trae session 数:', len(rows))

# ---------- 3) 匹配 ----------
out = {}
ambiguous = 0
for sess, acct, model, first_ts, last_ts, credit, calls in rows:
    lo = first_ts - WIN_MS
    hi = last_ts + WIN_MS
    cands = defaultdict(int)
    info = {}
    for t, key, host, title in call_index.get(model, ()):
        if lo <= t <= hi:
            cands[key] += 1
            info[key] = (host, title)
    if not cands:
        continue
    best_n = max(cands.values())
    winners = [k for k, n in cands.items() if n == best_n]
    if len(winners) > 1:
        ambiguous += 1
        continue          # 多个候选打平 → 不写，避免误判
    key = winners[0]
    host, title = info[key]
    out[sess] = f'{host}·{title[:40]}' if title else host

print(f'  匹配成功: {len(out)} / {len(rows)}  (打平跳过 {ambiguous})')
json.dump(out, open(OUT, 'w'), ensure_ascii=False, indent=1)
print('  已写入', OUT)

for sess, label in list(out.items())[:8]:
    print(f'    {sess[:26]} -> {label}')
db.close()
