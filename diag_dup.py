import sqlite3
db = sqlite3.connect('/home/fireabyss/credit-mcp/data/archive/legacy/usage.sqlite')
day = '2026-12-10'
print('--- 同一 session 出现多行的情况 ---')
rows = db.execute(
    "SELECT session, COUNT(*) n, ROUND(SUM(credit),4) c, COUNT(DISTINCT ts) ts_n, COUNT(DISTINCT credit) cr_n "
    "FROM usage WHERE platform='WorkBuddy' AND date=? GROUP BY session HAVING n>1 LIMIT 8",
    (day,)).fetchall()
for s, n, c, tsn, crn in rows:
    print(f'  session {str(s)[:24]:<24} {n} 行  credit合计 {c}  不同ts {tsn}  不同credit {crn}')
tot_dup = db.execute(
    "SELECT COUNT(*) FROM (SELECT session FROM usage WHERE platform='WorkBuddy' AND date=? "
    "GROUP BY session HAVING COUNT(*)>1)", (day,)).fetchone()[0]
print(f'  重复 session 数: {tot_dup}')

print('--- 重复行的 credit 差值样例 ---')
for s, in db.execute(
        "SELECT session FROM usage WHERE platform='WorkBuddy' AND date=? "
        "GROUP BY session HAVING COUNT(*)>1 LIMIT 3", (day,)):
    for r in db.execute(
            "SELECT ts, credit, model, poll_at FROM usage WHERE session=? AND platform='WorkBuddy' AND date=?",
            (s, day)):
        print(f'   ts={r[0]} credit={r[1]} model={r[2]} poll={r[3]}')
    print('   ---')

print('--- 同 (session,ts) 不同 credit 的统计 ---')
n = db.execute(
    "SELECT COUNT(*) FROM (SELECT session, ts FROM usage WHERE platform='WorkBuddy' AND date=? "
    "GROUP BY session, ts HAVING COUNT(*)>1)", (day,)).fetchone()[0]
print(f'  {n} 组')
extra = db.execute(
    "SELECT ROUND(SUM(credit),4) FROM usage WHERE platform='WorkBuddy' AND date=? AND credit>0", (day,)).fetchone()[0]
print(f'  当日 credit>0 合计: {extra}')
