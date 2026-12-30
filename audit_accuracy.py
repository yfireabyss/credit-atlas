#!/usr/bin/env python3
# 对账：MCP 服务数据库的数字 vs 平台官方接口直读的数字
# 在 T430 上运行（凭据在本地）
import json, urllib.request, sqlite3, datetime, sys, glob, os, uuid

DB = '/home/fireabyss/credit-mcp/data/archive/legacy/usage.sqlite'
CRED = '/home/fireabyss/.dsh'
TODAY = '2026-12-09'


def get(url, headers=None, data=None):
    req = urllib.request.Request(url, data=data, headers=headers or {},
                                 method='POST' if data is not None else 'GET')
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode())


print(f'=== 对账日期 {TODAY} ===\n')

# ---- 服务数据库 ----
db = sqlite3.connect(DB)
svc = {}
for plat in ('WorkBuddy', 'Trae', 'MiniMax'):
    row = db.execute("SELECT COUNT(*), ROUND(SUM(credit),4) FROM usage WHERE platform=? AND date=?", (plat, TODAY)).fetchone()
    svc[plat] = (row[0], row[1] or 0)
print('【服务数据库】')
for p, (n, c) in svc.items():
    print(f'  {p:<12} {n:>6} 行  {c:>12} 积分')

# ---- Trae 官方直读 ----
print('\n【Trae 官方接口直读】')
trae_svc = svc['Trae'][1]
trae_off = 0.0
trae_n = 0
pool = json.load(open(f'{CRED}/.trae-auth.cn.json'))
for c in pool['credentials']:
    rid = str(uuid.uuid4()).replace('-', '')
    H = {
        'Authorization': f"Cloud-IDE-JWT {c['accessToken']}",
        'X-Ide-Token': c['accessToken'],
        'x-plugin-channel': 'icube-ai', 'User-Agent': 'Trae/0.1.51',
        'x-app-id': '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8',
        'x-app-version-code': '0.1.51', 'x-ide-version-code': '0.1.51',
        'x-custom-trace-id': rid, 'request-traffic-type': 'prod',
        'Content-Type': 'application/json',
        'Origin': 'https://www.trae.cn', 'Referer': 'https://www.trae.cn/',
    }
    now = int(datetime.datetime.now().timestamp())
    start = now - 30 * 86400
    page = 1
    acct = 0.0
    total_rows = 0
    while page <= 30:
        j = get('https://api.trae.cn/trae/api/v1/pay/query_user_usage_group_by_session', H,
                json.dumps({'start_time': start, 'end_time': now, 'page_size': 50,
                            'page_num': page, 'usage_type': [7]}).encode())
        rows = j.get('user_usage_group_by_sessions') or []
        if not rows: break
        for r in rows:
            d = datetime.datetime.utcfromtimestamp(r['usage_time'] + 8*3600).strftime('%Y-%m-%d')
            if d == TODAY:
                acct += float(r.get('credits_float') or 0)
                trae_n += 1
        if total_rows >= (j.get('total') or 0): break
        total_rows += len(rows)
        page += 1
    trae_off += acct
    print(f'  {c["accountName"]:<12} {acct:>10.4f}')
print(f'  {"合计":<12} {trae_off:>10.4f}  ({trae_n} 条)')

# ---- WorkBuddy 官方直读 ----
print('\n【WorkBuddy 官方接口直读】')
wb_svc = svc['WorkBuddy'][1]
wb_off = 0.0
wb_n = 0
for f in glob.glob(f'{CRED}/workbuddy-vault/cn/*.json'):
    d = json.load(open(f))
    base = 'https://www.workbuddy.ai' if '.workbuddy.ai' in (d['auth'].get('domain') or '') else 'https://www.codebuddy.cn'
    H = {
        'Authorization': f"Bearer {d['auth']['accessToken']}", 'Accept': 'application/json',
        'Content-Type': 'application/json', 'X-User-Id': d['account'].get('uid', ''),
        'X-Domain': d['auth'].get('domain', ''), 'X-Client-Platform': 'web',
        'X-No-User-Id': '1', 'X-No-Enterprise-Id': '1', 'X-No-Department-Info': '1',
        'Origin': base, 'Referer': base + '/', 'User-Agent': 'WorkBuddy',
    }
    now = datetime.datetime.now()
    p2 = lambda ms: (datetime.datetime.utcfromtimestamp(ms + 8*3600)).strftime('%Y-%m-%d %H:%M:%S')
    acct = 0.0
    page = 1
    got = 0
    while page <= 40:
        try:
            j = get(f'{base}/billing/meter/get-user-request-usage', H, json.dumps({
                'startTime': p2((now - datetime.timedelta(days=30)).timestamp()),
                'endTime': p2(now.timestamp()),
                'pageNum': page, 'pageSize': 500, 'type': 'day'}).encode())
        except Exception as e:
            print('  ERR', e); break
        rows = (j.get('data') or {}).get('data') or []
        if not rows: break
        for r in rows:
            if str(r.get('requestTime', ''))[:10] == TODAY:
                acct += float(r.get('credit') or 0)
                wb_n += 1
        if got >= (j.get('data') or {}).get('total', 0): break
        got += len(rows)
        page += 1
    wb_off += acct
    print(f'  {d["account"].get("nickname", "?"):<12} {acct:>10.4f}')
print(f'  {"合计":<12} {wb_off:>10.4f}  ({wb_n} 条)')

# ---- 对比 ----
print('\n【对账结论】')
rows = [('Trae', svc['Trae'][1], trae_off, svc['Trae'][0], trae_n),
        ('WorkBuddy', svc['WorkBuddy'][1], wb_off, svc['WorkBuddy'][0], wb_n)]
ok = True
for name, s, o, sn, on in rows:
    diff = abs(s - o)
    rel = diff / o * 100 if o else 0
    status = '一致 ✓' if diff < 0.01 else f'差异 {diff:.4f} ({rel:.4f}%)'
    if diff >= 0.01: ok = False
    print(f'  {name:<12} 服务={s:<12} 官方={o:<12} 条数 服务={sn} 官方={on}  → {status}')
print(f'\n  总体: {"全部一致 ✓" if ok else "存在差异，需排查"}')
