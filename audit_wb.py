#!/usr/bin/env python3
"""WorkBuddy 官方对账：服务库 vs 平台官方接口（按账号逐个重试，不漏数据）"""
import json, urllib.request, urllib.error, sqlite3, datetime, glob, sys, time

CRED = '/home/fireabyss/.dsh/credentials'
DB = '/home/fireabyss/credit-mcp/data/archive/legacy/usage.sqlite'
TODAY = datetime.datetime.now()
TODAY_S = TODAY.strftime('%Y-%m-%d')


def get(url, headers, body, tries=3):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, data=body, headers=headers, method='POST')
            with urllib.request.urlopen(req, timeout=90) as r:
                return json.loads(r.read().decode())
        except Exception as e:
            if i == tries - 1:
                raise
            time.sleep(1.5 * (i + 1))


p2 = lambda ms: datetime.datetime.utcfromtimestamp(ms + 8 * 3600).strftime('%Y-%m-%d %H:%M:%S')

db = sqlite3.connect(DB)
# 以「服务库最后一次轮询完成时刻」为截断点：官方数据只取该时刻之前的，
# 这样两边是同一瞬间的快照，差异才为 0（否则审计期间的新调用会造成假差异）。
_last = db.execute("SELECT started_at FROM poll_log WHERE started_at IS NOT NULL "
                   "ORDER BY id DESC LIMIT 1").fetchone()
LAST_POLL_CST = p2((datetime.datetime.strptime(_last[0][:19], '%Y-%m-%dT%H:%M:%S')
                    .replace(tzinfo=datetime.timezone.utc).timestamp())) if _last else None
print(f'截断点(最后一次轮询, CST): {LAST_POLL_CST}')
svc_n, svc_c = db.execute(
    "SELECT COUNT(*), ROUND(SUM(credit),4) FROM usage WHERE platform='WorkBuddy' AND date=?",
    (TODAY_S,)).fetchone()
print(f'【服务库】WorkBuddy {TODAY_S}: {svc_n} 行 / {svc_c} 积分\n')

off_total, off_n = 0.0, 0
for f in sorted(glob.glob(CRED + '/workbuddy-vault/cn/*.json')):
    d = json.load(open(f))
    base = ('https://www.workbuddy.ai' if '.workbuddy.ai' in (d['auth'].get('domain') or '')
            else 'https://www.codebuddy.cn')
    H = {'Authorization': 'Bearer ' + d['auth']['accessToken'], 'Accept': 'application/json',
         'Content-Type': 'application/json', 'X-User-Id': d['account'].get('uid', ''),
         'X-Domain': d['auth'].get('domain', ''), 'X-Client-Platform': 'web',
         'X-No-User-Id': '1', 'X-No-Enterprise-Id': '1', 'X-No-Department-Info': '1',
         'Origin': base, 'Referer': base + '/', 'User-Agent': 'WorkBuddy'}
    now = datetime.datetime.now()          # 本地时间(=CST)，与服务端 Date.now() 同口径
    acct, cnt, page, total_pages = 0.0, 0, 1, 1
    try:
        while page <= total_pages:
            j = get(f'{base}/billing/meter/get-user-request-usage', H, json.dumps({
                'startTime': p2((now - datetime.timedelta(days=30)).timestamp()),
                'endTime': p2(now.timestamp()),
                'pageNum': page, 'pageSize': 500, 'type': 'day'}).encode())
            rows = (j.get('data') or {}).get('data') or []
            claimed = (j.get('data') or {}).get('total') or 0
            if claimed:
                total_pages = max(1, -(-claimed // 500))
            if not rows:
                break
            for r in rows:
                rt = str(r.get('requestTime', ''))
                if rt[:10] == TODAY_S and (LAST_POLL_CST is None or rt <= LAST_POLL_CST):
                    acct += float(r.get('credit') or 0)
                    cnt += 1
            page += 1
            if cnt and page > 1 and page % 4 == 0:
                time.sleep(0.4)
    except Exception as e:
        print(f"  {d['account'].get('nickname','?')}: 采集出错 {str(e)[:60]}")
    off_total += acct
    off_n += cnt
    print(f"  {d['account'].get('nickname','?'):<12} {acct:>9.4f}  ({cnt} 条)")

print(f"\n  官方合计        {off_total:>9.4f}  ({off_n} 条)")
print(f"  服务库          {svc_c:>9.4f}  ({svc_n} 条)")
diff = abs(off_total - svc_c)
print(f"\n结论: 差异 {diff:.6f}  ->  {'完全一致 OK' if diff < 0.01 else '存在差异'}")
