#!/usr/bin/env python3
"""构建「计费 session → 主机·会话名」映射

输入：各主机 scan_sessions.mjs 的输出 JSON + usage 表
输出：data/session-map.json — { platform: { session_id: "主机·会话标题" } }

匹配策略（按优先级）：
  1. 精确：provider + model 都一致
  2. 同 provider（模型名上游可能被归一化）
  3. 全局：同时间窗内的任意 DSH 模型调用（账单可能记到别的 provider 账号）
取时间最接近的一次；超过阈值不写（宁缺毋滥，避免误配）。
"""
import datetime
import json
import os
import re
import sqlite3
import sys
from collections import defaultdict

DB = os.environ.get('USAGE_DB', 'data/archive/legacy/usage.sqlite')
OUT = os.environ.get('SESSION_MAP_OUT', 'data/archive/analysis/session-map.json')
WIN_MS = 1_800_000
MAX_DIFF_EXACT = 900_000
MAX_DIFF_FALLBACK = 1_800_000

PLATFORM_PROVIDER = {'Trae': 'trae', 'WorkBuddy': 'workbuddy', 'MiniMax': 'minimax-cn'}


def norm(s):
    return re.sub(r'[-_\s]', '', (s or '').strip().lower())


def main():
    hosts = []
    for path in sys.argv[1:]:
        if not os.path.exists(path):
            continue
        try:
            d = json.load(open(path))
        except Exception:
            continue
        if not isinstance(d, dict) or 'sessions' not in d:
            continue          # 空结果/坏文件，跳过
        hosts.append(d)
        print(f'  主机 {d.get("host", "?")}: {len(d["sessions"])} 个会话有模型调用')

    # 统一索引：key -> [(t, host, title)]
    exact = defaultdict(list)
    by_provider = defaultdict(list)
    glob = []
    # MiniMax 官方只给「额度包消耗」账本，没有逐次调用记录，
    # 所以真实调用次数只能从 DSH 会话日志统计（provider 以 minimax 开头）。
    minimax_calls = defaultdict(int)      # 'YYYY-MM-DD' -> 调用次数
    minimax_by_session = defaultdict(lambda: defaultdict(int))
    for h in hosts:
        for s in h['sessions']:
            title = s.get('title') or ''
            for c in s.get('calls') or []:
                if not c.get('t') or not c.get('p'):
                    continue
                rec = (c['t'], h['host'], title)
                exact[(norm(c['p']), norm(c['m']))].append(rec)
                by_provider[norm(c['p'])].append(rec)
                glob.append(rec)
                # MiniMax 调用次数（按 CST 日期）
                if norm(c['p']).startswith('minimax'):
                    day = datetime.datetime.utcfromtimestamp(c['t'] / 1000 + 8 * 3600).strftime('%Y-%m-%d')
                    minimax_calls[day] += 1
                    label = f'{h["host"]}·{title[:38]}' if title else h['host']
                    minimax_by_session[day][label] += 1
    for k in exact:
        exact[k].sort()
    for k in by_provider:
        by_provider[k].sort()
    glob.sort()
    print('  索引: 精确', len(exact), '组 / provider', len(by_provider), '组 / 全局', len(glob), '条')

    db = sqlite3.connect(DB)
    out = defaultdict(dict)

    for platform, provider in PLATFORM_PROVIDER.items():
        # MiniMax 的 session 是「额度包@日期」（lot-<grantedAtMs>@<date>），
        # 不是一次真实会话调用 → 不参与会话匹配，否则消耗会被挂到
        # 某个毫不相干的会话名上（曾把 181 分记到「render-executor」头上）。
        if platform == 'MiniMax':
            continue
        rows = db.execute(
            'SELECT session, model, MIN(ts), MAX(ts) FROM usage '
            "WHERE platform=? AND session<>'' GROUP BY session", (platform,)).fetchall()
        hit = 0
        for sess, model, f, l in rows:
            f_ms = f * 1000 if f < 1e11 else f
            l_ms = l * 1000 if l < 1e11 else l
            key = None
            max_diff = 0
            for arr, limit in ((exact.get((norm(provider), norm(model)), []), MAX_DIFF_EXACT),
                               (by_provider.get(norm(provider), []), MAX_DIFF_FALLBACK),
                               (glob, MAX_DIFF_FALLBACK)):
                if not arr:
                    continue
                best = None
                for t, host, title in arr:
                    if f_ms - WIN_MS <= t <= l_ms + WIN_MS:
                        d = min(abs(t - f_ms), abs(t - l_ms))
                        if best is None or d < best[0]:
                            best = (d, host, title)
                if best and best[0] <= limit:
                    key = (best[1], best[2])
                    max_diff = best[0]
                    break
            if key:
                host, title = key
                out[platform][sess] = f'{host}·{title[:38]}' if title else host
                hit += 1
            elif platform == 'WorkBuddy':
                # 未匹配且凌晨时段的批量小额调用 = 自动探测（probe）留下的
                # 历史尾巴（autoRenew 已关停），不是真实对话。
                hh = datetime.datetime.utcfromtimestamp(f_ms / 1000 + 8 * 3600).hour
                if 0 <= hh < 7:
                    # 官方账单特征：client=WorkBuddy, appType=codebuddy,
                    # inputTrunc='-'（无提问内容），每分钟固定 2 次。
                    # 不是 DSH 的 probe（那有 quick brown fox 特征），
                    # 也不是本机任何 DSH 会话——是外部 WorkBuddy 客户端的自动请求。
                    out[platform][sess] = 'WorkBuddy客户端自动请求(非DSH)'
                    hit += 1
        print(f'  {platform}: 匹配 {hit}/{len(rows)} ({hit * 100 // max(1, len(rows))}%)')

    # MiniMax 每日真实调用次数（官方无逐次调用记录，只能由 DSH 会话日志统计）
    out['__MiniMaxCalls'] = {
        'byDay': dict(minimax_calls),
        'bySession': {d: dict(v) for d, v in minimax_by_session.items()},
    }
    if minimax_calls:
        print(f'  MiniMax 真实调用: {sum(minimax_calls.values())} 次 / {len(minimax_calls)} 天 '
              f'(最近 {max(minimax_calls)})')

    json.dump(dict(out), open(OUT, 'w'), ensure_ascii=False, indent=1)
    print('  已写入', OUT)
    db.close()


if __name__ == '__main__':
    main()
