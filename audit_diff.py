#!/usr/bin/env python3
"""逐个 requestId diff：官方今日 vs 服务库，定位到底漏了哪些行、为什么"""
import json, urllib.request, glob, datetime, sqlite3, time, collections

CRED = '/home/fireabyss/.dsh/credentials'
DB = '/home/fireabyss/credit-mcp/data/archive/legacy/usage.sqlite'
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
db = sqlite3.connect(DB)
db_rows = collections.defaultdict(dict)   # account -> requestId -> (credit, ts, model)
for acc, sess, c, ts, mdl in db.execute(
        "SELECT account, session, credit, ts, model FROM usage WHERE platform='WorkBuddy' AND date=?",
        (TODAY,)):
    db_rows[acc][sess] = (c, ts, mdl)

for f in sorted(glob.glob(CRED + '/workbuddy-vault/cn/*.json')):
    d = json.load(open(f))
    nick = d['account'].get('nickname', '?')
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
    today = [r for r in rows_all if str(r.get('requestTime', ''))[:10] == TODAY]
    have = db_rows.get(nick, {})
    missing = [r for r in today if (r.get('requestId') or '') not in have]
    extra = set(have) - {(r.get('requestId') or '') for r in today}
    if missing or extra:
        print(f'=== {nick} ===')
        print(f'  官方今日 {len(today)} 行，服务库 {len(have)} 行')
        print(f'  官方有但库里没有: {len(missing)} 行  积分 {sum(float(r.get("credit") or 0) for r in missing):.4f}')
        print(f'  库里有但官方没有: {len(extra)} 行')
        for r in missing[:8]:
            print(f'     缺: id={str(r.get("requestId"))[:22]} t={r.get("requestTime")} '
                  f'credit={r.get("credit")} model={r.get("model")} client={r.get("client")}')
        for s in list(extra)[:5]:
            print(f'     多: id={str(s)[:22]} {have[s]}')
    else:
        print(f'=== {nick} === 完全一致 {len(today)} 行')
