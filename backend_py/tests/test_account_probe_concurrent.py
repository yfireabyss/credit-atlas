"""可用性探测并发规约测试：
- 账号之间并发（一个账号一个并发任务，账号数 = 并发数）；
- 同一账号下的不可用模型清单在账号任务内串行（轮流）探测；
- 模型级探测成功 → 清除该账号该模型的不可用记录；失败 → 续期记录。
"""
import asyncio
import json
import os
import sys
import time

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import account_probe as ap
from app import availability as av
from app import provider_hub


@pytest.fixture(autouse=True)
def _clean_hub():
    snapshot = provider_hub.all()
    yield
    provider_hub.clear()
    for k, v in snapshot.items():
        provider_hub.register(k, v)


def _write_platform(tmp_path, monkeypatch, data):
    p = tmp_path / "platform.json"
    p.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    monkeypatch.setenv("PLATFORM_FILE", str(p))
    return p


def _accounts(n=4):
    return [{"id": f"a{i}", "accountId": f"a{i}", "account": f"acc{i}", "platform": "P",
             "enabled": True, "present": True, "healthy": True, "status": "active"} for i in range(n)]


def test_accounts_are_probed_concurrently_and_models_serially_within_account(tmp_path, monkeypatch):
    now = int(time.time() * 1000)
    accounts = _accounts(4)
    avail = {}
    # 每个账号有 3 个不可用模型
    for a in accounts:
        for m in ("m1", "m2", "m3"):
            key = f"p:{a['id']}:{m}"
            avail[key] = {"platform": "P", "accountId": a["id"], "modelKey": m, "modelId": m,
                          "reason": "rate_limit", "error": "429", "recoverAtMs": now + 60000}
    _write_platform(tmp_path, monkeypatch, {"version": 2, "settings": {}, "accounts": accounts,
                                            "accountAvailability": avail})
    active = {"probe": 0, "max_probe": 0}
    model_active_per_acc = {}
    model_max_per_acc = {}
    account_probe_calls = []
    model_calls = []

    async def fake_probe(acc):
        account_probe_calls.append(acc["id"])
        active["probe"] += 1
        active["max_probe"] = max(active["max_probe"], active["probe"])
        await asyncio.sleep(0.05)
        active["probe"] -= 1
        return {"ok": True, "status": "active", "error": ""}

    async def fake_probe_model(acc, model_id):
        model_calls.append((acc["id"], model_id))
        aid = acc["id"]
        model_active_per_acc[aid] = model_active_per_acc.get(aid, 0) + 1
        model_max_per_acc[aid] = max(model_max_per_acc.get(aid, 0), model_active_per_acc[aid])
        await asyncio.sleep(0.01)
        model_active_per_acc[aid] -= 1
        return {"ok": model_id == "m1", "reason": "rate_limit", "error": "still limited"}

    provider_hub.register("P", {"platform": "P", "probe": fake_probe, "probe_model": fake_probe_model})
    res = asyncio.run(ap._run_model_probe_once())

    assert res["ok"] is True and res["checked"] == 4
    # 账号之间并发：4 个账号同时在跑
    assert active["max_probe"] == 4, active
    # 同一账号内模型串行：每个账号同一时刻至多 1 个模型探测
    assert model_max_per_acc and all(v == 1 for v in model_max_per_acc.values()), model_max_per_acc
    # 每个账号的模型按清单顺序轮流探测
    assert len(model_calls) == 12
    per = {}
    for aid, mid in model_calls:
        per.setdefault(aid, []).append(mid)
    for aid in per:
        assert per[aid] == ["m1", "m2", "m3"], per[aid]
    # m1 恢复 → 清记录；m2/m3 仍不可用 → 保留记录
    rows = av.account_model_rows(av.get_platform(), "P", "a0")
    keys = {r["modelKey"] for r in rows}
    assert keys == {"m2", "m3"}


def test_probe_model_hook_absent_only_prunes_expired(tmp_path, monkeypatch):
    now = int(time.time() * 1000)
    accounts = _accounts(2)
    avail = {
        "p:a0:gone": {"platform": "P", "accountId": "a0", "modelKey": "gone", "modelId": "gone",
                      "reason": "transient", "recoverAtMs": now - 1000},
        "p:a0:live": {"platform": "P", "accountId": "a0", "modelKey": "live", "modelId": "live",
                      "reason": "rate_limit", "recoverAtMs": now + 600000},
    }
    _write_platform(tmp_path, monkeypatch, {"version": 2, "settings": {}, "accounts": accounts,
                                            "accountAvailability": avail})

    async def fake_probe(acc):
        return {"ok": True, "status": "active", "error": ""}

    provider_hub.register("P", {"platform": "P", "probe": fake_probe})
    asyncio.run(ap._run_model_probe_once())
    keys = {r["modelKey"] for r in av.account_model_rows(av.get_platform(), "P", "a0")}
    # 到期记录被清，未到期记录保留（没有模型级钩子不会误放行）
    assert keys == {"live"}


def test_probe_model_failure_keeps_record(tmp_path, monkeypatch):
    now = int(time.time() * 1000)
    accounts = _accounts(1)
    avail = {"p:a0:m1": {"platform": "P", "accountId": "a0", "modelKey": "m1", "modelId": "m1",
                         "reason": "rate_limit", "error": "429", "recoverAtMs": now + 60000}}
    _write_platform(tmp_path, monkeypatch, {"version": 2, "settings": {}, "accounts": accounts,
                                            "accountAvailability": avail})

    async def fake_probe(acc):
        return {"ok": True, "status": "active", "error": ""}

    async def fake_probe_model(acc, model_id):
        return {"ok": False, "reason": "rate_limit", "error": "still 429", "recoverAtMs": now + 120000}

    provider_hub.register("P", {"platform": "P", "probe": fake_probe, "probe_model": fake_probe_model})
    asyncio.run(ap._run_model_probe_once())
    rows = av.account_model_rows(av.get_platform(), "P", "a0")
    assert len(rows) == 1 and rows[0]["reason"] == "rate_limit"
    assert rows[0]["recoverAtMs"] >= now + 120000


def test_probe_model_never_clears_quota_exhausted_record(tmp_path, monkeypatch):
    """免费模型 14018「额度已用尽」记录不能被负载探测清掉（busy 探针只反映负载，不看配额）。"""
    now = int(time.time() * 1000)
    accounts = _accounts(1)
    avail = {"p:a0:m1": {"platform": "P", "accountId": "a0", "modelKey": "m1", "modelId": "m1",
                         "reason": "rate_limit",
                         "error": 'WorkBuddy HTTP 429 · {"code":14018,"msg":"额度已用尽"}',
                         "recoverAtMs": now + 3600000}}
    _write_platform(tmp_path, monkeypatch, {"version": 2, "settings": {}, "accounts": accounts,
                                            "accountAvailability": avail})
    called = []

    async def fake_probe(acc):
        return {"ok": True, "status": "active", "error": ""}

    async def fake_probe_model(acc, model_id):
        called.append(model_id)
        return {"ok": True, "reason": "", "error": ""}

    provider_hub.register("P", {"platform": "P", "probe": fake_probe, "probe_model": fake_probe_model})
    asyncio.run(ap._run_model_probe_once())
    assert called == []  # 额度型记录根本没去探测
    rows = av.account_model_rows(av.get_platform(), "P", "a0")
    assert len(rows) == 1 and rows[0]["reason"] == "rate_limit"
