import json, urllib.request, uuid, datetime, sqlite3
CRED = "/home/fireabyss/.dsh"
TODAY = (datetime.datetime.now() + datetime.timedelta(hours=8)).strftime("%Y-%m-%d")

def get(url, h=None, data=None):
    req = urllib.request.Request(url, data=data, headers=h or {},
                                 method="POST" if data is not None else "GET")
    with urllib.request.urlopen(req, timeout=90) as r:
        return json.loads(r.read().decode())

db = sqlite3.connect("/home/fireabyss/credit-mcp/data/archive/legacy/usage.sqlite")
_last = db.execute("SELECT started_at FROM poll_log WHERE started_at IS NOT NULL "
                   "ORDER BY id DESC LIMIT 1").fetchone()
LAST_POLL_TS = int(datetime.datetime.strptime(_last[0][:19], '%Y-%m-%dT%H:%M:%S')
                    .replace(tzinfo=datetime.timezone.utc).timestamp()) if _last else None
print(f'截断点(最后一次轮询): {LAST_POLL_TS}')
svc = db.execute("SELECT COUNT(*), ROUND(SUM(credit),4) FROM usage WHERE platform=? AND date=?",
                 ("Trae", TODAY)).fetchone()
print(f"服务库 Trae 今日: {svc[0]} 行 {svc[1]} 积分")

pool = json.load(open(CRED + "/.trae-auth.cn.json"))
seen = set()
tot = 0.0
n = 0
for c in pool["credentials"]:
    name = c.get("accountName")
    if name in seen:
        continue
    seen.add(name)
    t = str(uuid.uuid4()).replace("-", "")
    H = {"Authorization": "Cloud-IDE-JWT " + c["accessToken"], "X-Ide-Token": c["accessToken"],
         "x-plugin-channel": "icube-ai", "User-Agent": "Trae/0.1.51",
         "x-app-id": "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8", "x-app-version-code": "0.1.51",
         "x-ide-version-code": "0.1.51", "x-custom-trace-id": t, "request-traffic-type": "prod",
         "Content-Type": "application/json", "Origin": "https://www.trae.cn", "Referer": "https://www.trae.cn/"}
    now = int(datetime.datetime.now().timestamp())
    start = now - 30 * 86400
    page = 1
    got = 0
    acct = 0.0
    cn = 0
    while page <= 60:
        j = get("https://api.trae.cn/trae/api/v1/pay/query_user_usage_group_by_session", H,
                json.dumps({"start_time": start, "end_time": now, "page_size": 50,
                            "page_num": page, "usage_type": [7]}).encode())
        rs = j.get("user_usage_group_by_sessions") or []
        if not rs:
            break
        for x in rs:
            d = datetime.datetime.utcfromtimestamp(x["usage_time"] + 8 * 3600).strftime("%Y-%m-%d")
            if d == TODAY and (LAST_POLL_TS is None or x["usage_time"] <= LAST_POLL_TS):
                acct += float(x.get("credits_float") or 0)
                cn += 1
        got += len(rs)
        if got >= (j.get("total") or 0):
            break
        page += 1
    tot += acct
    n += cn
    print(f"  {name:<12} {acct:>9.4f}  ({cn} 条)")

print(f"  官方合计        {tot:>9.4f}  ({n} 条)")
print(f"  服务库          {svc[1]:>9.4f}  ({svc[0]} 条)")
diff = abs(tot - svc[1])
print(f"\n结论: 差异 {diff:.6f}  ->  {'完全一致 OK' if diff < 0.01 else '仍有差异'}")
