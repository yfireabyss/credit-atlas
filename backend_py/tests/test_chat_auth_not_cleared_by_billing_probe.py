"""billing 探活 200 不能把「对话通道已死」的号放回轮换。

2026-12-30 晚：152****0795 的对话被上游拒绝（账号级 auth 记录），随后一次 billing
探活返回 200 —— 探活把那条记录清掉，账号重新参与轮换，随即 402/503。
上游对「计费能用、对话被拒」的令牌（风控标记）同样在 billing 端点回 200。
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import availability as av

ACC = {"id": "row-1", "accountId": "uid-1", "platform": "WorkBuddy", "account": "152****0795"}


def _state():
    return {"platform": "WorkBuddy", "accountId": "row-1", "account": "152****0795",
            "modelId": "", "modelKey": "*", "reason": "auth", "source": "chat",
            "unavailableAtMs": 1, "recoverAtMs": 0}


def _setup(monkeypatch):
    box = {}
    data = {"version": 2, "settings": {}, "accounts": [], "accountAvailability": box}

    def _fake_update(mutate):
        return mutate(data)

    monkeypatch.setattr(av, "update_platform", _fake_update)
    key = av.make_key(ACC, None, "account")
    box[key] = _state()
    return data, key


def test_billing_probe_does_not_clear_chat_source_auth(monkeypatch):
    data, key = _setup(monkeypatch)
    av.on_probe_ok(ACC)
    assert key in data["accountAvailability"], "计费探活不应清掉 chat 来源的失效记录"
    assert av.blocked(data, ACC, "hy4flash-free-wb") is not None


def test_reauth_clears_chat_source_auth(monkeypatch):
    data, key = _setup(monkeypatch)
    av.clear_chat_auth_on_reauth(ACC)
    assert key not in data["accountAvailability"], "重新授权应清掉 chat 来源的失效记录"


def test_reauth_keeps_non_chat_source_auth(monkeypatch):
    """探活来源的 auth 记录不由重新授权清（那是计费端点自己的问题）。"""
    data, key = _setup(monkeypatch)
    data["accountAvailability"][key]["source"] = "billing"
    av.clear_chat_auth_on_reauth(ACC)
    assert key in data["accountAvailability"]
