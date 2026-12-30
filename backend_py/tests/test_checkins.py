import asyncio, sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import checkins as ck
from app import provider_hub

provider_hub.register("workbuddy", {"platform": "WorkBuddy", "checkin": lambda a: {"ok": True, "status": "claimed"}})
provider_hub.register("trae", {"platform": "Trae", "checkin": lambda a: {"ok": True, "status": "claimed"}})

def test_pending_skips_today_done_and_respects_gap():
    import time
    now_ms = int(time.time() * 1000)
    import datetime
    today = ck._today_cn(datetime.datetime.now(datetime.timezone.utc))
    data = {"accounts": [
        {"id": "a1", "platform": "WorkBuddy", "enabled": True, "checkin": {"enabled": True, "lastStatus": "claimed", "lastRunAt": ck._now_iso()}},
        {"id": "a2", "platform": "WorkBuddy", "enabled": True, "checkin": {"enabled": True, "lastStatus": "failed", "lastRunAt": ck._now_iso()}},
        {"id": "a3", "platform": "Trae", "enabled": True, "checkin": {"enabled": True, "lastStatus": "never", "lastRunAt": None}},
    ]}
    pending = ck._pending_accounts(data, now_ms, 300000)
    ids = [a["id"] for a in pending]
    # a1 今天已领取跳过；a2 刚失败在间隔内跳过；a3 待签
    assert "a1" not in ids
    assert "a2" not in ids
    assert ids == ["a3"]

def test_automatic_tick_signs_one_account_per_tick(monkeypatch):
    store = {"accounts": [
        {"id": "a1", "platform": "WorkBuddy", "enabled": True, "present": True, "checkin": {"enabled": True, "lastStatus": "never", "lastRunAt": None}},
        {"id": "a2", "platform": "WorkBuddy", "enabled": True, "present": True, "checkin": {"enabled": True, "lastStatus": "never", "lastRunAt": None}},
    ], "settings": {"checkinEnabled": True, "checkinIntervalMs": 300000}, "checkins": []}
    monkeypatch.setattr(ck, "get_platform", lambda: store)
    monkeypatch.setattr(ck, "save_platform", lambda d: None)
    monkeypatch.setattr(ck, "update_platform", lambda fn: fn(store))
    called = []
    async def fake(account):
        called.append(account["id"])
        return {"ok": True, "status": "claimed", "credit": 100, "message": "ok"}
    monkeypatch.setattr(ck, "checkin_account", fake)
    r1 = asyncio.run(ck.automatic_checkin_tick())
    assert len(r1["results"]) == 1
    first = called[0]
    r2 = asyncio.run(ck.automatic_checkin_tick())
    assert len(r2["results"]) == 1
    assert called == [first, "a2" if first == "a1" else "a1"]


def test_parse_reset_ms_alignment(monkeypatch):
    from app import gateway
    import time
    ts = gateway._parse_reset_ms("使用量已超出频率限制，将在 2026-12-30 14:13:53 UTC+8 重置")
    # 若该时间已过去则返回 None；未过期时应返回 0 < x <= 6h
    if ts is not None:
        assert 0 < ts <= 6 * 3600
    assert gateway._parse_reset_ms("没有时间") is None
    assert gateway._cooldown_for("HTTP 429 频率限制", 300, 60) > 0
    assert gateway._cooldown_for("HTTP 500", 300, 60) == 60


def test_checkin_after_grant_runs_for_new_account(monkeypatch):
    store = {"accounts": [
        {"id": "new1", "platform": "WorkBuddy", "enabled": True, "present": True,
         "checkin": {"enabled": True, "lastStatus": "never", "lastRunAt": None}},
    ], "settings": {}, "checkins": []}
    monkeypatch.setattr(ck, "get_platform", lambda: store)
    monkeypatch.setattr(ck, "save_platform", lambda d: None)
    monkeypatch.setattr(ck, "update_platform", lambda fn: fn(store))
    called = []

    async def fake(account):
        called.append(account["id"])
        return {"ok": True, "status": "claimed", "message": "ok"}

    monkeypatch.setattr(ck, "checkin_account", fake)
    r = asyncio.run(ck.checkin_after_grant("new1", "WorkBuddy"))
    assert called == ["new1"] and r and r["ok"] is True


def test_checkin_after_grant_skips_platform_without_hook(monkeypatch):
    store = {"accounts": [{"id": "x1", "platform": "NoSuchPlatform", "enabled": True}], "settings": {}}
    monkeypatch.setattr(ck, "get_platform", lambda: store)
    assert asyncio.run(ck.checkin_after_grant("x1", "NoSuchPlatform")) is None


def _today_iso():
    """今天（北京时间）的一个 UTC ISO 时间戳。"""
    import datetime
    from zoneinfo import ZoneInfo
    cn = ZoneInfo("Asia/Shanghai")
    now = datetime.datetime.now(datetime.timezone.utc).astimezone(cn)
    return now.strftime("%Y-%m-%dT%H:%M:%S.000Z")


def test_pending_skips_account_already_claimed_today_even_if_last_status_failed():
    """今天已领到积分的账号，即使最后一条记录是 failed，也不能重新进待签队列。

    真实事故：账号「failed → claimed → failed」后，lastStatus 变回 failed，
    调度器把它重新排进待签队列；MiniMax 这类当天重复 claim 仍发积分的平台
    于是被反复领取同一份积分。
    """
    import time
    now_ms = int(time.time() * 1000)
    stamp = _today_iso()
    data = {"accounts": [
        {"id": "a1", "platform": "WorkBuddy", "enabled": True, "present": True,
         "checkin": {"enabled": True, "lastStatus": "failed", "lastRunAt": stamp}},
    ], "checkins": [
        {"accountId": "a1", "platform": "WorkBuddy", "ok": True, "status": "claimed",
         "finishedAt": stamp},
    ]}
    ids = [a["id"] for a in ck._pending_accounts(data, now_ms, 300000)]
    assert "a1" not in ids


def test_run_checkins_all_skips_accounts_done_today(monkeypatch):
    """手动「全部账号签到」默认跳过今天已签到过的账号，并把跳过项回传给调用方。"""
    stamp = _today_iso()
    store = {"accounts": [
        {"id": "a1", "platform": "WorkBuddy", "account": "u1", "enabled": True, "present": True,
         "checkin": {"enabled": True, "lastStatus": "claimed", "lastRunAt": stamp}},
        {"id": "a2", "platform": "WorkBuddy", "account": "u2", "enabled": True, "present": True,
         "checkin": {"enabled": True, "lastStatus": "never", "lastRunAt": None}},
    ], "settings": {}, "checkins": [
        {"accountId": "a1", "account": "u1", "platform": "WorkBuddy", "ok": True,
         "status": "claimed", "finishedAt": stamp},
    ]}
    monkeypatch.setattr(ck, "get_platform", lambda: store)
    monkeypatch.setattr(ck, "update_platform", lambda fn: fn(store))
    called = []

    async def fake(account):
        called.append(account["id"])
        return {"ok": True, "status": "claimed", "credit": 100, "message": "ok"}

    monkeypatch.setattr(ck, "checkin_account", fake)
    r = asyncio.run(ck.run_checkins())
    assert called == ["a2"], called
    assert [s["accountId"] for s in r["skipped"]] == ["a1"], r["skipped"]


def test_run_checkins_force_rechecks_today_done_accounts(monkeypatch):
    """force=True 时无视「今日已签到」跳过规则，显式重跑。"""
    stamp = _today_iso()
    store = {"accounts": [
        {"id": "a1", "platform": "WorkBuddy", "account": "u1", "enabled": True, "present": True,
         "checkin": {"enabled": True, "lastStatus": "claimed", "lastRunAt": stamp}},
    ], "settings": {}, "checkins": [
        {"accountId": "a1", "account": "u1", "platform": "WorkBuddy", "ok": True,
         "status": "claimed", "finishedAt": stamp},
    ]}
    monkeypatch.setattr(ck, "get_platform", lambda: store)
    monkeypatch.setattr(ck, "update_platform", lambda fn: fn(store))
    called = []

    async def fake(account):
        called.append(account["id"])
        return {"ok": True, "status": "claimed", "credit": 100, "message": "ok"}

    monkeypatch.setattr(ck, "checkin_account", fake)
    r = asyncio.run(ck.run_checkins(force=True))
    assert called == ["a1"], called
    assert r.get("skipped") == []
