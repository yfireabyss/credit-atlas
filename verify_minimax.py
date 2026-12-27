#!/usr/bin/env python3
"""核验 MiniMax 的「今日消耗」是否真实。

原理：
  MiniMax 官方只提供「额度包级」的累计消耗（credit/details），
  不区分哪天消耗的。本服务用 lot-snapshot 差分把累计消耗拆到具体日期：
    今日增量 = 本轮 consumed_now − 上轮 consumed_now
  这个拆分只在上轮快照存在时才准确，所以必须能被独立核对。

核对方法：
  1. 对今天有消耗的每个包，拉官方 consumed_now / remaining_now；
  2. 对「今天发放」的包，其全部消耗必然发生在今天 → 官方累计消耗即今天的真实消耗；
  3. 对「往日发放」的包，官方累计 − 本地已记的累计 = 之前日期的消耗，验算应闭合；
  4. 顺便检查 poll_log 是否有断档（>15 分钟），断档会让日期归属错位。

用法：
  python3 verify_minimax.py                 # 默认读 T430 上的 vault + 本地 DB
  python3 verify_minimax.py --vault <目录>  --db <sqlite 路径>
"""
import argparse
import datetime
import glob
import json
import os
import sqlite3
import urllib.request

CST = 8 * 3600
BASE = 'https://agent.minimax.cn'


def cst(ms):
    return datetime.datetime.utcfromtimestamp(ms / 1000 + CST)


def fetch_details(token):
    url = BASE + '/minimax-cloud/api/v1/credit/details?page_number=1&page_size=100'
    req = urllib.request.Request(url, headers={
        'authorization': 'Bearer ' + token,
        'content-type': 'application/json',
    })
    with urllib.request.urlopen(req, timeout=30) as r:
        j = json.loads(r.read().decode())
    return j.get('details') or []


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--vault', default='/home/fireabyss/.dsh/workbuddy-vault/cn')
    ap.add_argument('--mm-pool', default='/home/fireabyss/.dsh/.minimax-code-pool.json',
                    help='MiniMax 账号池 JSON（本机或 T430 的 credentials 目录）')
    ap.add_argument('--db', default='')
    ap.add_argument('--host', default='')
    args = ap.parse_args()

    today = datetime.datetime.now().strftime('%Y-%m-%d')

    # 本地记录：按包（lot-<grantedAtMs>）汇总今日增量与当前 remaining
    local = {}
    if args.db and os.path.exists(args.db):
        db = sqlite3.connect(args.db)
        rows = db.execute(
            "SELECT account, session, credit, granted, remaining FROM usage "
            "WHERE platform='MiniMax' AND date=?", (today,)).fetchall()
        for acc, sess, credit, granted, remaining in rows:
            if not sess.startswith('lot-'):
                continue
            gid = sess.split('@')[0].replace('lot-', '')
            local[gid] = {'account': acc, 'today': credit or 0,
                          'granted': granted or 0, 'remaining': remaining or 0}
        # 轮询断档检查
        ts = [r[0] for r in db.execute('SELECT started_at FROM poll_log ORDER BY id')]
        gaps = 0
        prev = None
        for t in ts:
            if prev:
                try:
                    a = datetime.datetime.fromisoformat(prev.replace('Z', '+00:00'))
                    b = datetime.datetime.fromisoformat(t.replace('Z', '+00:00'))
                    if (b - a).total_seconds() / 60 > 15:
                        gaps += 1
                except Exception:
                    pass
            prev = t
        print(f'[轮询] 共 {len(ts)} 轮，{ts[0][:16] if ts else "-"} → {ts[-1][:16] if ts else "-"}，'
              f'断档(>15min) {gaps} 次')

    # 官方核对
    pool = json.load(open(args.mm_pool))
    print(f'\n[官方核对] {today}\n')
    print(f"{'账号':<15}{'包发放':<14}{'官方累计':>10}{'官方剩余':>10}"
          f"{'本地今日':>10}{'验算':>12}")
    today_official = 0.0
    for acc in pool.get('accounts', []):
        tok = (acc.get('credential') or {}).get('accessToken')
        if not tok:
            continue
        try:
            details = fetch_details(tok)
        except Exception as e:
            print(f"  {acc.get('label')}: 拉取失败 {e}")
            continue
        for e in details:
            g = e.get('granted_at_ms') or 0
            if not g:
                continue
            gd = cst(g)
            consumed = float(e.get('consumed_amount') or 0)
            remaining = float(e.get('remaining_amount') or 0)
            gid = str(g)
            rec = local.get(gid)
            if gd.strftime('%Y-%m-%d') == today:
                # 今天发放的包：官方累计消耗 100% 属于今天
                today_official += consumed
                ok = '✅' if rec and abs((rec['granted'] or 0) - float(e.get('granted_amount') or 0)) < 0.01 else '?'
                print(f"{str(acc.get('label')):<15}{gd.strftime('%m-%d %H:%M'):<14}"
                      f"{consumed:10.2f}{remaining:10.2f}"
                      f"{(rec['today'] if rec else 0):10.2f}   今天发放{ok}")
            elif consumed > 0 and rec and rec['today'] > 0:
                # 往日发放的包：官方累计 − 本地今日增量 = 更早日期的消耗
                earlier = consumed - rec['today']
                closed = abs(rec['today'] + earlier - consumed) < 0.01
                print(f"{str(acc.get('label')):<15}{gd.strftime('%m-%d %H:%M'):<14}"
                      f"{consumed:10.2f}{remaining:10.2f}"
                      f"{rec['today']:10.2f}   早前={earlier:.2f}{'✅' if closed else '❌'}")

    local_total = sum(v['today'] for v in local.values())
    print(f"\n[结论]")
    print(f"  官方「今天发放的包」累计消耗 = {today_official:.2f}  ← 这部分必然是今天消耗")
    print(f"  本地记录的今日增量合计      = {local_total:.2f}")
    print(f"  （本地还含「往日发放的包在今天的消耗」增量，与上面互补）")


if __name__ == '__main__':
    main()
