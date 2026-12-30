#!/usr/bin/env python3
"""把 usage / balances / expire_lots / granted_lots 里的脱敏账号名换成完整手机号

映射来源：data/phone-map.json（由 T430 的 dsh_credentials.auth_store 导出）
用法：python3 migrate_phone.py
"""
import json
import sqlite3
from collections import defaultdict

DB = 'data/archive/legacy/usage.sqlite'
MAP = 'data/archive/reference/phone-map.json'

m = json.load(open(MAP, encoding='utf-8'))
PLATS = ('workbuddy', 'trae', 'minimax')


def digits(s):
    return ''.join(c for c in str(s) if c.isdigit())


def resolve(platform, account, account_id):
    """按 account_id 精确匹配 -> 账号名精确匹配 -> 尾号+前缀匹配 -> 尾号匹配"""
    order = [platform.lower()] if platform else []
    order += [p for p in PLATS if p not in order]
    for p in order:
        d = m.get(p) or {}
        if not d:
            continue
        if account_id and account_id in d:
            return d[account_id]
        if account in d:
            return d[account]
        dg = digits(account)
        if not dg:
            continue
        for k, phone in d.items():
            kd = digits(k)
            if not kd:
                continue
            if len(kd) >= 7 and kd[-4:] == dg[-4:] and kd[:3] == dg[:3]:
                return phone
            if len(dg) == 6 and len(kd) >= 7 and kd[-4:] == dg[-4:]:
                return phone
    return None


db = sqlite3.connect(DB)
cur = db.cursor()

# ---------- usage 表使用手机号明细统计 ----------
print('=== usage ===')
rows = cur.execute('SELECT id, platform, account, account_id FROM usage').fetchall()
plan = []
for rid, plat, acct, aid in rows:
    new = resolve(plat, acct, aid)
    if new and new != acct:
        plan.append((rid, acct, new))

# 第一步：先按 (platform, account_id, session) 去重，保留 id 最大（最新采集）
cur.execute('DELETE FROM usage WHERE id NOT IN '
            '(SELECT MAX(id) FROM usage GROUP BY platform, account_id, session)')
print('  清理重复行:', cur.rowcount)

# 第二步：改名（此时同一 account_id 下只剩一行，不会撞唯一约束）
for rid, old, new in plan:
    cur.execute('UPDATE usage SET account=? WHERE id=?', (new, rid))
print('  更新 %d/%d 行' % (len(plan), len(rows)))

# ---------- balances / expire_lots / granted_lots 三张余额相关表 ----------
for tbl in ('balances', 'expire_lots', 'granted_lots'):
    print('=== %s ===' % tbl)
    cols = [r[1] for r in cur.execute('PRAGMA table_info(%s)' % tbl)]
    if 'account' not in cols:
        print('  无 account 列，跳过')
        continue
    sel = ('SELECT account, account_id FROM %s' % tbl) if 'account_id' in cols \
        else ('SELECT account FROM %s' % tbl)
    rws = cur.execute(sel).fetchall()
    n = 0
    for row in rws:
        acct = row[0]
        aid = row[1] if len(row) > 1 else None
        new = resolve(None, acct, aid)
        if new and new != acct:
            cur.execute('UPDATE %s SET account=? WHERE account=?' % tbl, (new, acct))
            n += 1
    print('  更新 %d 行' % n)

db.commit()
print('\n=== 迁移后 usage 账号分布 ===')
for r in cur.execute('SELECT platform, account, COUNT(*) FROM usage '
                      'GROUP BY platform, account ORDER BY platform, account'):
    print('  %-11s %-14s %d' % r)
db.close()
