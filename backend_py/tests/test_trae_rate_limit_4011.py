"""Trae 4011/access_rejected 是限流不是鉴权失败：不能把账号打成 invalid。"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import gateway

MSG = "Trae HTTP 403 · code=4011 access_rejected [U002]"


def test_4011_is_classified_as_rate_limit_not_auth():
    assert gateway._is_rate_limit_body(MSG) is True
    assert gateway._is_rate_limit_body('{"code":4011,"message":"access_rejected [U002]"}') is True
    assert gateway._is_rate_limit_body("HTTP 403 access_rejected") is True
    assert gateway._is_rate_limit_body("MiniMax HTTP 401 · invalid access token") is False
    # 4011 带 HTTP 401/403，但不能被鉴权分支吃掉
    assert gateway._is_auth_error(MSG) is False
    assert gateway._is_auth_error("MiniMax HTTP 401 · invalid access token") is True


def test_4011_cooldown_and_public_error_are_429():
    assert gateway._cooldown_for(MSG, 300, 60) == 300
    st, _msg, code = gateway._public_upstream_error(MSG)
    assert st == 429 and code == "rate_limited"


def test_4011_freezes_account_model_not_marks_invalid(monkeypatch):
    marked = []
    frozen = []
    cooled = []
    monkeypatch.setattr(gateway, "get_platform", lambda: {
        "accounts": [{"id": "a1", "platform": "Trae", "enabled": True, "healthy": True, "status": "active"}],
        "settings": {"accountMaxConcurrency": 2, "relayMaxConcurrency": 4, "webUpstreamTimeoutMs": 5000},
    })
    monkeypatch.setattr(gateway, "log_request", lambda *a, **k: None)
    monkeypatch.setattr(gateway, "_mark_account_invalid", lambda acc, reason, err: marked.append(acc["id"]))
    monkeypatch.setattr(gateway, "_mark_cooldown", lambda aid, sec: cooled.append((aid, sec)))
    monkeypatch.setattr(gateway, "_freeze_account_model", lambda acc, mid, reason, err, until: frozen.append((acc["id"], reason)))

    async def complete(handle, model_id, body, timeout_ms):
        raise RuntimeError(MSG)

    hook = {"platform": "Trae", "stream_attempt": lambda *a: None, "complete_attempt": complete,
            "prepare_account": lambda acc: acc["id"]}
    try:
        asyncio.run(gateway._relay_provider(None, {"id": "k"},
                                             {"id": "m", "platform": "trae", "upstreamModel": "m", "binding": {}},
                                             "m", {"messages": [{"role": "user", "content": "hi"}]},
                                             "/v1/chat/completions", 0.0, hook))
        assert False, "应当抛 RelayError"
    except gateway.RelayError as e:
        assert e.code == "rate_limited" and e.status == 429
    assert marked == [], "4011 不应把账号标成 invalid"
    assert cooled and cooled[0][0] == "a1" and cooled[0][1] == 300
    assert frozen and frozen[0] == ("a1", "rate_limit")
