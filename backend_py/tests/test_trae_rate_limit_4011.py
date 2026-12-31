"""Trae 4011/access_rejected 是限流不是鉴权失败：不能把账号打成 invalid。"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import gateway

MSG = "Trae HTTP 403 · code=4011 access_rejected [U002]"
# 纯 4011（今日用量上限）文案；access_rejected 属端点级拒绝，另见 test_trae_endpoint_reject.py
RATE_MSG = "Trae HTTP 403 · code=4011 操作过于频繁啦，请稍候再试。"


def test_4011_is_classified_as_rate_limit_not_auth():
    assert gateway._is_rate_limit_body(RATE_MSG) is True
    assert gateway._is_rate_limit_body('{"code":4011,"message":"access_rejected [U002]"}') is True
    assert gateway._is_rate_limit_body("HTTP 403 access_rejected") is True
    assert gateway._is_rate_limit_body("MiniMax HTTP 401 · invalid access token") is False
    # 4011 带 HTTP 401/403，但不能被鉴权分支吃掉
    assert gateway._is_auth_error(RATE_MSG) is False
    assert gateway._is_auth_error("MiniMax HTTP 401 · invalid access token") is True


def test_4011_cooldown_and_public_error_are_429():
    assert gateway._cooldown_for(RATE_MSG, 300, 60) == 300
    st, _msg, code = gateway._public_upstream_error(RATE_MSG)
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
        raise RuntimeError(RATE_MSG)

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
    # 限流是「账号-模型」级：只冻结该账号该模型，不整体冷却账号（否则一次限流会拖垮整池）
    assert cooled == []
    assert frozen and frozen[0] == ("a1", "rate_limit")


def test_trae_prompt_too_large_is_client_error_not_account_fault(monkeypatch):
    """超长 prompt 在插件端预检拒绝 → 网关直接 400，不轮换、不冷却、不冻结。"""
    import importlib.util
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    spec = importlib.util.spec_from_file_location("trae_direct_sz", os.path.join(root, "plugins", "trae", "backend", "trae_impl", "direct.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    body = {"user_input": {"messages": [{"type": "text", "text_content": "x" * 600000}], "query": "q" * 600000}}
    import pytest
    with pytest.raises(RuntimeError) as ei:
        mod.check_user_input_size(body)
    assert "TRAE_PROMPT_TOO_LARGE" in str(ei.value)

    small = {"user_input": {"messages": [{"type": "text", "text_content": "hi"}]}}
    mod.check_user_input_size(small)  # 不抛

    assert gateway._is_context_too_large(str(ei.value)) is True
    assert gateway._is_context_too_large("HTTP 500 boom") is False

    monkeypatch.setattr(gateway, "get_platform", lambda: {
        "accounts": [{"id": "a1", "platform": "Trae", "enabled": True, "healthy": True, "status": "active"}],
        "settings": {"accountMaxConcurrency": 2, "relayMaxConcurrency": 4, "webUpstreamTimeoutMs": 5000},
    })
    monkeypatch.setattr(gateway, "log_request", lambda *a, **k: None)
    touched = []
    monkeypatch.setattr(gateway, "_mark_account_invalid", lambda *a: touched.append("invalid"))
    monkeypatch.setattr(gateway, "_mark_cooldown", lambda *a: touched.append("cool"))
    monkeypatch.setattr(gateway, "_freeze_account_model", lambda *a: touched.append("freeze"))

    async def complete(handle, model_id, body_, timeout_ms):
        raise RuntimeError("TRAE_PROMPT_TOO_LARGE 123 >= 1048576")

    hook = {"platform": "Trae", "stream_attempt": lambda *a: None, "complete_attempt": complete,
            "prepare_account": lambda acc: acc["id"]}
    try:
        asyncio.run(gateway._relay_provider(None, {"id": "k"},
                                            {"id": "m", "platform": "trae", "upstreamModel": "m", "binding": {}},
                                            "m", {"messages": [{"role": "user", "content": "hi"}]},
                                            "/v1/chat/completions", 0.0, hook))
        assert False
    except gateway.RelayError as e:
        assert e.status == 400 and e.code == "context_length_exceeded"
    assert touched == []


def test_stream_context_too_large_returns_400_not_502_and_no_cooldown(monkeypatch):
    """流式：首块前发现超长，必须原样 400 上抛，不能被外层 except 变成 502 或去冷却账号。"""
    monkeypatch.setattr(gateway, "get_platform", lambda: {
        "accounts": [{"id": "a1", "platform": "Trae", "enabled": True, "healthy": True, "status": "active"},
                     {"id": "a2", "platform": "Trae", "enabled": True, "healthy": True, "status": "active"}],
        "settings": {"accountMaxConcurrency": 2, "relayMaxConcurrency": 4, "webUpstreamTimeoutMs": 5000},
    })
    monkeypatch.setattr(gateway, "log_request", lambda *a, **k: None)
    touched = []
    monkeypatch.setattr(gateway, "_mark_account_invalid", lambda *a: touched.append("invalid"))
    monkeypatch.setattr(gateway, "_mark_cooldown", lambda *a: touched.append("cool"))
    monkeypatch.setattr(gateway, "_freeze_account_model", lambda *a: touched.append("freeze"))

    made = []

    async def stream_attempt(handle, model_id, body, timeout_ms):
        made.append(handle)
        raise RuntimeError("TRAE_PROMPT_TOO_LARGE 4269144 >= 1048576")
        yield  # noqa

    hook = {"platform": "Trae", "stream_attempt": stream_attempt, "complete_attempt": None,
            "prepare_account": lambda acc: acc["id"]}
    try:
        asyncio.run(gateway._relay_provider(None, {"id": "k"},
                                            {"id": "m", "platform": "trae", "upstreamModel": "m", "binding": {}},
                                            "m", {"messages": [{"role": "user", "content": "hi"}], "stream": True},
                                            "/v1/chat/completions", 0.0, hook))
        assert False, "应当抛 RelayError"
    except gateway.RelayError as e:
        assert e.status == 400 and e.code == "context_length_exceeded"
    # 只试了 1 个账号（没有换号重试），没有任何账号状态被改
    assert len(made) == 1, made
    assert touched == []
