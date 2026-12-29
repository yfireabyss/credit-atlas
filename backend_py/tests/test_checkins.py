import asyncio, sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import checkins as ck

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
