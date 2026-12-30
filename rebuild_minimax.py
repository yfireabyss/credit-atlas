#!/usr/bin/env python3
"""用「官方余额差分」重建 MiniMax 每日消耗。

原理
----
MiniMax 官方只给「额度包级」的累计消耗（credit/details），不区分哪天消耗。
但 balances 表里每轮轮询都记了每个账号的余额，而这个余额已验证等于
「该账号所有未到期额度包的剩余之和」：

    余额 = Σ(发放额 − 已消耗)  ⇔  累计消耗 = 总发放 − 余额

于是任意两个时点之间：

    期间消耗 = 期初余额 − 期末余额 + 期间发放量

用法：python3 rebuild_minimax.py --db usage.sqlite [--write]

注意：
  * 重建窗口内若某个额度包到期作废，余额会凭空下降而那不是消耗。
    本项目所有 MiniMax 额度包的到期日都在 2027-01 之后，正常窗口内不会发生。
  * 跨午夜的时段无法精确切分到某一天，脚本会按段中点归属并标注。
"""
import argparse
import collections
import datetime
import json
import os
import sqlite3

CST = 8 * 3600


def cst(iso):
    """ISO(UTC) → naive CST"""
    d = datetime.datetime.fromisoformat(iso.replace('Z', '+00:00'))
    if d.tzinfo is not None:
        d = d.astimezone(datetime.timezone.utc).replace(tzinfo=None)
    return d + datetime.timedelta(seconds=CST)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--db', required=True)
    ap.add_argument('--write', action='store_true')
    ap.add_argument('--baseline-out', default='', help='把 12-11 日基线写到这个文件')
    args = ap.parse_args()

    db = sqlite3.connect(args.db)

    # 账号级余额快照
    snaps = collections.defaultdict(list)
    for acc, poll_at, bal in db.execute(
            "SELECT account, poll_at, balance FROM balances WHERE platform='MiniMax' ORDER BY poll_at"):
        snaps[acc].append((cst(poll_at), float(bal or 0)))

    # 账号级发放事件（按 granted_at_ms）
    grants = collections.defaultdict(list)
    for acc, sess, granted in db.execute(
            "SELECT account, session, granted FROM usage "
            "WHERE platform='MiniMax' AND session LIKE 'lot-%'"):
        try:
            gid = int(sess.split('@')[0].replace('lot-', ''))
        except Exception:
            continue
        grants[acc].append((gid, float(granted or 0)))

    daily = collections.defaultdict(float)      # (date, account) -> 消耗
    per_day = collections.defaultdict(float)
    boundary = {}

    for acc, seq in snaps.items():
        if len(seq) < 2:
            continue
        gl = sorted(grants.get(acc, []))
        for i in range(len(seq) - 1):
            t0, b0 = seq[i]
            t1, b1 = seq[i + 1]
            if t1 <= t0:
                continue
            gsum = sum(a for gid, a in gl if t0 < datetime.datetime.utcfromtimestamp(gid / 1000 + CST) <= t1)
            consumed = b0 - b1 + gsum
            if consumed < -0.01:
                continue                      # 有作废/异常，不采信
            mid = t0 + (t1 - t0) / 2
            day = mid.strftime('%Y-%m-%d')
            daily[(day, acc)] += consumed
            per_day[day] += consumed
            # 记下 23:54 之类的日界快照 → 用作次日的日基线
            if t1.hour == 23 or (t1.hour == 0 and t1.minute < 10):
                boundary[acc] = t1

    print('=== 官方余额差分重建的 MiniMax 每日消耗 ===')
    for d in sorted(per_day):
        print(f'  {d}  {per_day[d]:10.2f}')
    print('\n=== 按账号 ===')
    for (d, acc), v in sorted(daily.items()):
        print(f'  {d}  {str(acc):<16} {v:10.2f}')

    # 日基线：日界快照时刻的「总发放 − 余额」
    if boundary:
        print('\n=== 可用作次日基线的日界快照 ===')
        base = {}
        for acc, t in boundary.items():
            b = dict(snaps[acc]).get(t)
            total_granted = sum(a for gid, a in grants.get(acc, [])
                                if datetime.datetime.utcfromtimestamp(gid / 1000 + CST) <= t)
            if b is None:
                continue
            base[acc] = round(total_granted - b, 3)
            print(f'  {acc}  时刻={t.strftime("%m-%d %H:%M")}  余额={b:.3f}  累计消耗={base[acc]}')
        print(f'  合计={round(sum(base.values()), 3)}')
        if args.baseline_out:
            json.dump({'date': datetime.datetime.now().strftime('%Y-%m-%d'),
                       'lots': base}, open(args.baseline_out, 'w'), ensure_ascii=False, indent=1)
            print(f'  已写入 {args.baseline_out}')

    if args.write:
        print('\n=== 写回 usage ===')
        for (d, acc), v in sorted(daily.items()):
            if v <= 0:
                continue
            sess = f'mm-acct-{acc}@{d}'
            row = db.execute("SELECT credit FROM usage WHERE platform='MiniMax' AND account=? AND session=?",
                             (acc, sess)).fetchone()
            have = float(row[0]) if row else 0.0
            gap = v - have
            if abs(gap) < 0.01:
                continue
            db.execute("""INSERT INTO usage (platform,account,account_id,ts,date,hour,credit,model,session,
                cache_read,cache_write,input_tokens,output_tokens,cost_money,granted,remaining,expire_at_ms,
                client,prompt,poll_at,calls)
                VALUES ('MiniMax',?,'',?,?,?,?,'',?,0,0,0,0,0,0,0,0,'官方重建',
                        '重建值：官方余额差分',?,0)
                ON CONFLICT(platform,account,session) DO UPDATE SET credit=usage.credit+excluded.credit""",
                (acc, datetime.datetime.now().timestamp(), d, 23, v, sess,
                 datetime.datetime.now().isoformat()))
            print(f'  {d} {acc}: 补 {gap:+.2f}')
        db.commit()
        print('  已提交')


if __name__ == '__main__':
    main()
