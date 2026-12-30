"""探活成功后必须清掉账号级 auth 不可用记录（同一份快照内清）。

2026-12-30 事故：重新授权成功、探活 200，但账号级 auth 记录仍留在
accountAvailability 里，blocked() 按 auth 永久把它挡在轮换外 → 402/503。
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import account_probe as ap
from app import availability as av


def _data():
    return {
        "version": 2, "settings": {}, "accounts": [], "virtualKeys": [],
        "accountAvailability": {},
    }


def _acc():
    return {"id": "row-1", "accountId": "uid-1", "platform": "WorkBuddy",
            "account": "152****0001", "healthy": False, "status": "invalid"}


def test_apply_probe_clears_account_level_auth_record_in_same_snapshot():
    data = _data()
    acc = _acc()
    key = av.make_key(acc, None, "account")
    data["accountAvailability"][key] = {
        "platform": "WorkBuddy", "accountId": "row-1", "account": "152****0001",
        "modelId": "", "modelKey": "*", "reason": "auth",
        "unavailableAtMs": 1, "recoverAtMs": 0,
    }
    out = ap.apply_probe(acc, {"ok": True, "status": "active", "error": ""}, data)
    assert out["ok"] is True
    assert key not in data["accountAvailability"]
    assert av.blocked(data, acc, "hy4.1-flash-wb") is None


def test_failed_probe_keeps_auth_record():
    data = _data()
    acc = _acc()
    key = av.make_key(acc, None, "account")
    data["accountAvailability"][key] = {
        "platform": "WorkBuddy", "accountId": "row-1", "account": "152****0001",
        "modelId": "", "modelKey": "*", "reason": "auth",
        "unavailableAtMs": 1, "recoverAtMs": 0,
    }
    ap.apply_probe(acc, {"ok": False, "status": "invalid", "error": "鉴权失败 HTTP 401"}, data)
    assert key in data["accountAvailability"]
