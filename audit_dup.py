#!/usr/bin/env python3
"""检查 WorkBuddy 官方数据里是否存在重复 requestId（跨天分桶）"""
import json, urllib.request, urllib.error, glob, datetime, collections, sqlite3, time

CRED = '/home/fireabyss/.dsh/credentials'
DB = '/home/fireabyss/credit-mcp/data/archive/legacy/usage.sqlite'
CUT = '2026-12-10 08:43:20'
TODAY = '2026-12-10'


def get(url, headers, body, tries=3):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, data=body, headers=headers, method='POST')
            with urllib.request.urlopen(req, timeout=90) as r:
                return json.loads(r.read().decode())
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(2)


p2 = lambda ms: datetime.datetime.utcfromtimestamp(ms + 8 * 3600).strftime('%Y-%m-%d %H:%M:%S')
now = datetime.datetime.now()

grand_rows, grand_ids, dup_rows, dup_credit = [], collections.Counter(), 0, 0.0
for f in sorted(glob.glob(CRED + '/workbuddy-vault/cn/*.json')):
    d = json.load(open(f))
    domain = d['auth'].get('domain') or ''
    base = 'https://www.workbuddy.ai' if '.workbuddy.ai' in domain else 'https://www.codebuddy.cn'
    H = {'Authorization': 'Bearer ' + d['auth']['accessToken'], 'Accept': 'application/json',
         'Content-Type': 'application/json', 'X-User-Id': d['account'].get('uid', ''),
         'X-Domain': domain, 'X-Client-Platform': 'web', 'X-No-User-Id': '1',
         'X-No-Enterprise-Id': '1', 'X-No-Department-Info': '1',
         'Origin': base, 'Referer': base + '/', 'User-Agent': 'WorkBuddy'}
    page, total_pages, rows_all = 1, 1, []
    while page <= total_pages:
        j = get(f'{base}/billing/meter/get-user-request-usage', H, json.dumps({
            'startTime': p2((now - datetime.timedelta(days=30)).timestamp()),
            'endTime': p2(now.timestamp()),
            'pageNum': page, 'pageSize': 500, 'type': 'day'}).encode())
        rows = (j.get('data') or {}).get('data') or []
        claimed = (j.get('data') or {}).get('total') or 0
        total_pages = max(1, -(-claimed // 500))
        if not rows:
            break
        rows_all += rows
        page += 1
    today = [r for r in rows_all
             if str(r.get('requestTime', ''))[:10] == TODAY and str(r.get('requestTime', '')) <= CUT]
    ids = collections.Counter(r.get('requestId') for r in today)
    dups = {k: v for k, v in ids.items() if v > 1}
    dc = sum(float(r.get('credit') or 0) for r in today if ids[r.get('requestId')] > 1)
    grand_rows += today
    grand_ids.update(ids)
    dup_rows += sum(v - 1 for v in dups.values())
    dup_credit += dc
    print(f"  {d['account'].get('nickname','?'):<12} 今日行 {len(today):>5}  不同id {len(ids):>5}  "
          f"重复id {len(dups):>3}  重复多出的行 {sum(v-1 for v in dups.values()):>3}  重复积分 {dc:.4f}")

db = sqlite3.connect(DB)
svc_n, svc_c = db.execute(
    "SELECT COUNT(*), ROUND(SUM(credit),4) FROM usage WHERE platform='WorkBuddy' AND date=?",
    (TODAY,)).fetchone()
print(f"\n官方(截断后)  行数 {len(grand_rows)}  不同requestId {len(grand_ids)}  "
      f"重复多出的行 {dup_rows}  重复积分 {dup_credit:.4f}")
print(f"服务库        行数 {svc_n}  积分 {svc_c}")
print(f"\n官方按行合计积分 {sum(float(r.get('credit') or 0) for r in grand_rows):.4f}")
print(f"官方按 requestId 去重后合计 {sum(float(r.get('credit') or 0) for r in grand_rows) - dup_credit:.4f}")
