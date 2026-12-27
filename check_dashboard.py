import json, urllib.request

H = "http://192.168.188.11:3100"


def rq(p, tk=None, m="GET", b=None):
    r = urllib.request.Request(H + p, method=m)
    if tk:
        r.add_header("Authorization", "Bearer " + tk)
    d = None
    if b is not None:
        d = json.dumps(b).encode()
        r.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(r, d, timeout=60) as x:
        return json.loads(x.read().decode())


tok = rq("/api/login", m="POST", b={"user": "fireabyss", "pass": "yQ19841115."})["token"]
d = rq("/api/dashboard", tok)
print("日期:", d["date"])
print("今日合计:", d["total"], " 调用:", d["calls"])
print("昨日:", d["yesterday"])
print("平台构成:", [(x["platform"], x["credit"]) for x in d["byPlatform"]])
print("余额合计:", d["balanceTotal"], " 账号数:", d["accountCount"])
print("趋势点数:", len(d["trend"]), " 活跃天:", d["activeDays"])
print("日均:", d["avgPerActiveDay"], " 峰值:", d["peakDay"])
print("趋势样例（最后 5 天）:")
for t in d["trend"][-5:]:
    print("  ", t["date"], "总", t["total"], "WB", t["WorkBuddy"], "Trae", t["Trae"],
          "MM", t["MiniMax"], "调用", t["calls"])
print("时段分布点数:", len(d["byHour"]))
print("按模型:", [(m["key"], m["credit"]) for m in d["byModel"][:3]])
