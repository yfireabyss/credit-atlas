"""账号可用/不可用列表测试：失败归类、账号+模型粒度、余额与免费模型、恢复。"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import availability as av
from app import gateway


def _setup(tmp_path, monkeypatch):
    p = tmp_path / "platform.json"
    p.write_text(json.dumps({"version": 2, "settings": {}, "accounts": [], "models": {"entries": []}}), encoding="utf-8")
    monkeypatch.setenv("PLATFORM_FILE", str(p))
    return p


def _acc(aid="a1", platform="workbuddy"):
    return {"id": aid, "platform": platform, "account": "acc-" + aid}


def test_classify_failure_distinguishes_401_429_balance_muted():
    assert av.classify_failure("HTTP 429 Too Many Requests") == "rate_limit"
    assert av.classify_failure('{"code":4011,"message":"access_rejected"}') == "rate_limit"
    assert av.classify_failure("HTTP 401 Unauthorized invalid token") == "auth"
    assert av.classify_failure("403 Forbidden") == "auth"
    assert av.classify_failure("402 insufficient_balance 额度不足") == "balance"
    assert av.classify_failure("账号已被禁言，重置于 2026-12-30 14:00:00 UTC+8") == "muted"
    assert av.classify_failure("upstream timeout") == "transient"


def test_rate_limit_is_per_account_model(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    a = _acc()
    rec = av.mark_unavailable(a, "deepseek-v4", "rate_limit", "429", int(time.time() * 1000) + 60000)
    assert rec and rec["reason"] == "rate_limit"
    data = {"accountAvailability": av.availability_map()}
    assert av.blocked(data, a, "deepseek-v4") is not None
    assert av.blocked(data, a, "other-model") is None  # 同账号别的模型不受影响
    b = _acc("a2")
    assert av.blocked(data, b, "deepseek-v4") is None  # 同模型别的账号不受影响


def test_balance_does_not_block_free_model(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    a = _acc()
    av.mark_unavailable(a, "paid-model", "balance", "insufficient_balance", int(time.time() * 1000) + 60000)
    data = {"accountAvailability": av.availability_map()}
    assert av.blocked(data, a, "paid-model", is_free=False) is not None
    assert av.blocked(data, a, "paid-model", is_free=True) is None


def test_auth_account_scope_blocks_all_models_until_probe_ok(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    a = _acc()
    av.mark_unavailable(a, None, "auth", "invalid access token", 0, scope="account")
    data = {"accountAvailability": av.availability_map()}
    assert av.blocked(data, a, "m1") is not None
    assert av.blocked(data, a, "m2") is not None
    removed = av.on_probe_ok(a)
    assert removed >= 1
    data2 = {"accountAvailability": av.availability_map()}
    assert av.blocked(data2, a, "m1") is None


def test_clear_on_success_recovers_model_record(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    a = _acc()
    av.mark_unavailable(a, "m1", "rate_limit", "429", int(time.time() * 1000) + 60000)
    assert av.blocked({"accountAvailability": av.availability_map()}, a, "m1") is not None
    av.clear_on_success(a, "m1")
    assert av.blocked({"accountAvailability": av.availability_map()}, a, "m1") is None


def test_gateway_prefers_available_account(monkeypatch):
    # 账号 a1 在 m1 上不可用，轮换必须跳过它选 a2
    from app.routers import gateway as gr  # noqa: F401
    store = {"settings": {"accountRotationStrategy": "priority"}, "accounts": [], "models": {"entries": []}}
    a1 = {"id": "a1", "platform": "workbuddy", "healthy": True, "priority": 1}
    a2 = {"id": "a2", "platform": "workbuddy", "healthy": True, "priority": 100}
    data = dict(store)
    data["accountAvailability"] = {
        "workbuddy:a1:m1": {"platform": "workbuddy", "accountId": "a1", "modelKey": "m1",
                            "reason": "rate_limit", "recoverAtMs": int(time.time() * 1000) + 60000}
    }
    monkeypatch.setattr(gateway, "get_platform", lambda: data)
    usable = [a for a in (a1, a2) if av.blocked(data, a, "m1") is None]
    out = gateway._order_accounts(usable, data, None)
    assert [a["id"] for a in out] == ["a2"]


def test_list_rows_exposes_unavailable(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    a = _acc()
    av.mark_unavailable(a, "m1", "rate_limit", "429", int(time.time() * 1000) + 60000)
    rows = av.list_rows()
    assert len(rows) == 1 and rows[0]["accountId"] == "a1" and rows[0]["modelKey"] == "m1"
    assert av.reset_all() == 1
    assert av.list_rows() == []
