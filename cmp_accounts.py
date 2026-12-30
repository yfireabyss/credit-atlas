import sqlite3, sys
db = sqlite3.connect('/home/fireabyss/credit-mcp/data/archive/legacy/usage.sqlite')
day = sys.argv[1] if len(sys.argv) > 1 else '2026-12-10'
print(f'--- 服务库 WorkBuddy {day} 按账号 ---')
tot = 0
for a, n, c in db.execute(
        "SELECT account, COUNT(*), ROUND(SUM(credit),4) FROM usage "
        "WHERE platform='WorkBuddy' AND date=? GROUP BY account ORDER BY 3 DESC", (day,)):
    print(f'  {a:<14} {n:>5} 行  {c}')
    tot += c
print(f'  合计 {round(tot,4)}')
print(f'--- 零积分行数（免费模型调用）---')
z = db.execute("SELECT COUNT(*) FROM usage WHERE platform='WorkBuddy' AND date=? AND credit=0", (day,)).fetchone()[0]
print(f'  {z} 行 credit=0')
