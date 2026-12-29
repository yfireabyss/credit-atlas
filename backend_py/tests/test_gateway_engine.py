"""核心通用转发引擎测试：协议插件只提供 attempt 钩子，核心负责并发槽位、账号轮换与流式。"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import gateway


def _entry():
    return {"id": "m", "platform": "workbuddy", "upstreamModel": "m", "binding": {}}


def test_relay_provider_complete_and_rotation(monkeypatch):
    monkeypatch.setattr(gateway, "get_platform", lambda: {
        "accounts": [{"id": "a1", "platform": "WorkBuddy", "enabled": True, "healthy": True},
                     {"id": "a2", "platform": "WorkBuddy", "enabled": True, "healthy": True}],
        "settings": {"accountMaxConcurrency": 2, "relayMaxConcurrency": 4, "webUpstreamTimeoutMs": 5000},
    })
    monkeypatch.setattr(gateway, "log_request", lambda *a, **k: None)
    calls = []

    async def complete(handle, model_id, body, timeout_ms):
        calls.append(handle)
        if handle == "a1":
            raise RuntimeError("HTTP 500 upstream boom")
        return {"choices": [{"message": {"role": "assistant", "content": "ok"}}], "usage": {"prompt_tokens": 3, "completion_tokens": 1}}, {"prompt_tokens": 3, "completion_tokens": 1}

    hook = {"platform": "WorkBuddy", "stream_attempt": lambda *a: None, "complete_attempt": complete,
            "prepare_account": lambda acc: acc["id"]}
    res = asyncio.run(gateway._relay_provider(None, {"id": "k"}, _entry(), "m", {"messages": [{"role": "user", "content": "hi"}]}, "/chat/completions", 0.0, hook))
    assert res["choices"][0]["message"]["content"] == "ok"
    assert calls == ["a1", "a2"]


def test_relay_provider_account_concurrency_slots(monkeypatch):
    monkeypatch.setattr(gateway, "get_platform", lambda: {
        "accounts": [{"id": "a1", "platform": "WorkBuddy", "enabled": True, "healthy": True}],
        "settings": {"accountMaxConcurrency": 2, "relayMaxConcurrency": 10, "webUpstreamTimeoutMs": 5000},
    })
    monkeypatch.setattr(gateway, "log_request", lambda *a, **k: None)
    active = 0
    peak = 0

    async def complete(handle, model_id, body, timeout_ms):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0.03)
        active -= 1
        return {"choices": [{"message": {"role": "assistant", "content": "ok"}}]}, {"prompt_tokens": 1, "completion_tokens": 1}

    hook = {"platform": "WorkBuddy", "stream_attempt": lambda *a: None, "complete_attempt": complete,
            "prepare_account": lambda acc: acc["id"]}

    async def run_all():
        body = {"messages": [{"role": "user", "content": "hi"}]}
        return await asyncio.gather(*[gateway._relay_provider(None, {"id": "k"}, _entry(), "m", body, "/chat/completions", 0.0, hook) for _ in range(6)])

    results = asyncio.run(run_all())
    assert len(results) == 6 and all(r["choices"][0]["message"]["content"] == "ok" for r in results)
    assert peak == 2, f"per-account concurrency cap failed: peak={peak}"


def test_relay_provider_stream_prefetch_failure_falls_back(monkeypatch):
    monkeypatch.setattr(gateway, "get_platform", lambda: {
        "accounts": [{"id": "a1", "platform": "WorkBuddy", "enabled": True, "healthy": True},
                     {"id": "a2", "platform": "WorkBuddy", "enabled": True, "healthy": True}],
        "settings": {"accountMaxConcurrency": 1, "relayMaxConcurrency": 2, "webUpstreamTimeoutMs": 5000},
    })
    monkeypatch.setattr(gateway, "log_request", lambda *a, **k: None)

    async def good_stream(handle, model_id, body, timeout_ms):
        yield {"id": "c1", "choices": [{"index": 0, "delta": {"content": "ok"}, "finish_reason": "stop"}]}

    async def bad_stream(handle, model_id, body, timeout_ms):
        raise RuntimeError("HTTP 502 upstream boom")
        yield {}

    def stream_attempt(handle, model_id, body, timeout_ms):
        return bad_stream(handle, model_id, body, timeout_ms) if handle == "a1" else good_stream(handle, model_id, body, timeout_ms)

    hook = {"platform": "WorkBuddy", "stream_attempt": stream_attempt, "prepare_account": lambda acc: acc["id"],
            "complete_attempt": lambda *a: None}
    resp = asyncio.run(gateway._relay_provider(None, {"id": "k"}, _entry(), "m", {"stream": True, "messages": [{"role": "user", "content": "hi"}]}, "/chat/completions", 0.0, hook))

    async def read():
        chunks = []
        async for c in resp.body_iterator:
            chunks.append(c)
        return "".join(chunks)
    text = asyncio.run(read())
    assert "ok" in text and "[DONE]" in text
    # 槽位应已释放（下一轮还能立即再取满）
    async def acquire_again():
        s1, g1 = gateway._get_slots("a1")
        await g1.acquire(); await s1.acquire()  # 若上一轮泄漏容量，此处会超时
        s1.release(); g1.release()
    asyncio.run(asyncio.wait_for(acquire_again(), timeout=1.0))


def test_normalize_stream_chunk_adds_tool_call_index():
    chunk = {"id": "c1", "choices": [{"index": 0, "delta": {"tool_calls": [
        {"id": "call_1", "type": "function", "function": {"name": "get_weather", "arguments": "{}"}},
        {"id": "call_2", "type": "function", "function": {"name": "other", "arguments": "{}"}},
    ]}, "finish_reason": None}]}
    out = gateway._normalize_stream_chunk(chunk)
    tcs = out["choices"][0]["delta"]["tool_calls"]
    assert [t["index"] for t in tcs] == [0, 1]
    # 已有 index 不覆盖
    chunk2 = {"choices": [{"delta": {"tool_calls": [{"index": 3, "id": "x"}]}}]}
    assert gateway._normalize_stream_chunk(chunk2)["choices"][0]["delta"]["tool_calls"][0]["index"] == 3


def test_upstream_gate_code_recognises_trae_codes():
    assert gateway._upstream_gate_code(
        'Trae agent-v3 流内错误：{"code": 1005, "message": "", "extra": "{\\"plan\\":5}"}') == 1005
    assert gateway._upstream_gate_code(
        'Trae agent-v3 流内错误：{"code": 4023, "message": "model qwen-3.5 is unavailable for current mode"}') == 4023
    assert gateway._upstream_gate_code("Trae HTTP 401 · code=1001 not able to authenticate") is None
    assert gateway._upstream_gate_code("HTTP 429 限流") is None
    st, _, code = gateway._public_upstream_error(
        'Trae agent-v3 流内错误：{"code": 1005, "message": ""}')
    assert st == 403 and code == "model_plan_required"
    st2, _, code2 = gateway._public_upstream_error(
        'Trae agent-v3 流内错误：{"code": 4023, "message": "model config not found for doubao_1_8"}')
    assert st2 == 400 and code2 == "model_unavailable"


def test_relay_provider_plan_gate_not_account_fault(monkeypatch):
    monkeypatch.setattr(gateway, "get_platform", lambda: {
        "accounts": [{"id": "a1", "platform": "Trae", "enabled": True, "healthy": True},
                     {"id": "a2", "platform": "Trae", "enabled": True, "healthy": True}],
        "settings": {"accountMaxConcurrency": 2, "relayMaxConcurrency": 4, "webUpstreamTimeoutMs": 5000},
    })
    captured = {}

    def fake_log(*args, **kwargs):
        captured["args"] = args
        captured["kwargs"] = kwargs

    monkeypatch.setattr(gateway, "log_request", fake_log)
    gateway._ACCOUNT_COOLDOWN.clear()
    calls = []

    async def complete(handle, model_id, body, timeout_ms):
        calls.append(handle)
        if handle == "a1":
            raise RuntimeError('Trae agent-v3 流内错误：{"code": 1005, "message": "", "extra": "{\\"plan\\":5}"}')
        return {"choices": [{"message": {"role": "assistant", "content": "ok"}}]}, {"prompt_tokens": 1, "completion_tokens": 1}

    hook = {"platform": "Trae", "stream_attempt": lambda *a: None, "complete_attempt": complete,
            "prepare_account": lambda acc: acc["id"]}
    entry = {"id": "m", "platform": "trae", "upstreamModel": "glm-5.4"}
    res = asyncio.run(gateway._relay_provider(
        None, {"id": "k"}, entry, "glm-5.4-trae",
        {"messages": [{"role": "user", "content": "hi"}]}, "/v1/chat/completions", 0.0, hook))
    assert res["choices"][0]["message"]["content"] == "ok"
    assert calls == ["a1", "a2"]
    # 套餐门禁不算账号故障：a1 不应被冷却
    assert gateway._ACCOUNT_COOLDOWN.get("a1", 0) <= gateway.time.time()
    # 成功请求的日志带 path（第 8 个位置参数是 path，不是 input_tokens）
    path_arg = captured["kwargs"].get("path")
    if path_arg is None and len(captured["args"]) > 7:
        path_arg = captured["args"][7]
    assert path_arg == "/v1/chat/completions"
    assert captured["args"][3] == 200


def test_relay_provider_plan_gate_all_accounts_clear_error(monkeypatch):
    monkeypatch.setattr(gateway, "get_platform", lambda: {
        "accounts": [{"id": "b1", "platform": "Trae", "enabled": True, "healthy": True},
                     {"id": "b2", "platform": "Trae", "enabled": True, "healthy": True}],
        "settings": {"accountMaxConcurrency": 2, "relayMaxConcurrency": 4, "webUpstreamTimeoutMs": 5000},
    })
    captured = {}

    def fake_log(*args, **kwargs):
        captured["args"] = args
        captured["kwargs"] = kwargs

    monkeypatch.setattr(gateway, "log_request", fake_log)
    gateway._ACCOUNT_COOLDOWN.clear()
    invalidated = []
    monkeypatch.setattr(gateway, "_mark_account_invalid", lambda acc, reason, error: invalidated.append(acc["id"]))

    async def complete(handle, model_id, body, timeout_ms):
        if handle == "b1":
            raise RuntimeError('Trae agent-v3 流内错误：{"code": 4023, "message": "model qwen-3.5 is unavailable for current mode"}')
        # 失效凭据的 401 噪声不能盖过模型级错误
        raise RuntimeError("Trae HTTP 401 · code=1001 not able to authenticate")

    hook = {"platform": "Trae", "stream_attempt": lambda *a: None, "complete_attempt": complete,
            "prepare_account": lambda acc: acc["id"]}
    entry = {"id": "qwen-3.5", "platform": "trae", "upstreamModel": "qwen-3.5"}
    try:
        asyncio.run(gateway._relay_provider(
            None, {"id": "k"}, entry, "qwen-3.5-trae",
            {"messages": [{"role": "user", "content": "hi"}]}, "/v1/chat/completions", 0.0, hook))
        assert False, "应抛出 RelayError"
    except gateway.RelayError as exc:
        assert exc.status == 400
        assert exc.code == "model_unavailable"
    assert gateway._ACCOUNT_COOLDOWN.get("b1", 0) <= gateway.time.time()
    # b2 是 401 凭据被拒 → 账号确定失效，核心直接标记失效（不再冷却，也不再进轮换）
    assert invalidated == ["b2"]
    assert gateway._ACCOUNT_COOLDOWN.get("b2", 0) <= gateway.time.time()
    # 失败请求也要能落库：path 必须是关键字参数（不能顶到 input_tokens）
    assert captured["kwargs"].get("path") == "/v1/chat/completions"
    assert captured["args"][3] == 400


def test_load_catalog_respects_binding_enabled(monkeypatch):
    monkeypatch.setattr(gateway, "get_platform", lambda: {
        "models": {"entries": [
            {"id": "m1", "exposed": True, "bindings": {
                "workbuddy": {"modelId": "wb-m1"},
                "trae": {"modelId": "trae-m1", "enabled": False},
            }},
            {"id": "m2", "exposed": True, "bindings": {"trae": {"modelId": "t2", "enabled": False}}},
        ]},
        "upstreams": [],
    })
    cat = gateway._load_catalog()
    assert "m1" in cat and cat["m1"]["platform"] == "workbuddy"
    assert "m1-trae" not in cat
    assert "m2" not in cat and "m2-trae" not in cat


def test_public_error_maps_minimax_insufficient_balance():
    st, msg, code = gateway._public_upstream_error('MiniMax HTTP 402 · {"type":"insufficient_balance_error"}')
    assert st == 402 and code == "insufficient_balance" and "额度不足" in msg


def test_relay_provider_balance_error_beats_later_401(monkeypatch):
    monkeypatch.setattr(gateway, "get_platform", lambda: {
        "accounts": [{"id": "b1", "platform": "MiniMax", "enabled": True, "healthy": True},
                     {"id": "b2", "platform": "MiniMax", "enabled": True, "healthy": True}],
        "settings": {"accountMaxConcurrency": 1, "relayMaxConcurrency": 2, "webUpstreamTimeoutMs": 5000},
    })
    monkeypatch.setattr(gateway, "log_request", lambda *a, **k: None)

    async def complete(handle, model_id, body, timeout_ms):
        if handle == "b1":
            raise RuntimeError('MiniMax HTTP 402 · insufficient balance (1008)')
        raise RuntimeError('MiniMax HTTP 401 · invalid access token')
    hook = {"platform": "MiniMax", "stream_attempt": lambda *a: None, "complete_attempt": complete,
            "prepare_account": lambda acc: acc["id"]}
    entry = {"id": "m", "platform": "minimax", "upstreamModel": "MiniMax-M4"}
    try:
        asyncio.run(gateway._relay_provider(None, {"id": "k"}, entry, "m", {"messages": [{"role": "user", "content": "hi"}]}, "/v1/chat/completions", 0.0, hook))
        assert False
    except gateway.RelayError as exc:
        assert exc.status == 402 and exc.code == "insufficient_balance"


def test_account_dead_filters_invalid_expired_disabled():
    now = 1799128552751
    assert gateway._account_dead({"id": "a", "status": "invalid"}, now) is True
    assert gateway._account_dead({"id": "a", "healthy": False}, now) is True
    assert gateway._account_dead({"id": "a", "enabled": False}, now) is True
    assert gateway._account_dead({"id": "a", "expiresAtMs": now - 1}, now) is True
    assert gateway._account_dead({"id": "a", "healthy": True, "status": "active"}, now) is False


def test_is_auth_error_detects_token_failures():
    assert gateway._is_auth_error("MiniMax HTTP 401 · invalid access token") is True
    assert gateway._is_auth_error("HTTP 500 upstream boom") is False


def test_relay_provider_skips_invalid_accounts(monkeypatch):
    monkeypatch.setattr(gateway, "get_platform", lambda: {
        "accounts": [{"id": "bad", "platform": "Trae", "enabled": True, "healthy": False, "status": "invalid"},
                     {"id": "good", "platform": "Trae", "enabled": True, "healthy": True, "status": "active"}],
        "settings": {"accountMaxConcurrency": 2, "relayMaxConcurrency": 4, "webUpstreamTimeoutMs": 5000},
    })
    monkeypatch.setattr(gateway, "log_request", lambda *a, **k: None)
    calls = []

    async def complete(handle, model_id, body, timeout_ms):
        calls.append(handle)
        return {"choices": [{"message": {"role": "assistant", "content": "ok"}}]}, {}

    hook = {"platform": "Trae", "stream_attempt": lambda *a: None, "complete_attempt": complete,
            "prepare_account": lambda acc: acc["id"]}
    asyncio.run(gateway._relay_provider(None, {"id": "k"}, _entry(), "m", {"messages": [{"role": "user", "content": "hi"}]}, "/v1/chat/completions", 0.0, hook))
    assert calls == ["good"]


def test_relay_provider_no_account_available(monkeypatch):
    monkeypatch.setattr(gateway, "get_platform", lambda: {
        "accounts": [{"id": "bad", "platform": "Trae", "enabled": True, "healthy": False, "status": "invalid"}],
        "settings": {"accountMaxConcurrency": 2, "relayMaxConcurrency": 4, "webUpstreamTimeoutMs": 5000},
    })
    monkeypatch.setattr(gateway, "log_request", lambda *a, **k: None)
    hook = {"platform": "Trae", "stream_attempt": lambda *a: None, "complete_attempt": None,
            "prepare_account": lambda acc: acc["id"]}
    try:
        asyncio.run(gateway._relay_provider(None, {"id": "k"}, _entry(), "m", {"messages": [{"role": "user", "content": "hi"}]}, "/v1/chat/completions", 0.0, hook))
        assert False
    except gateway.RelayError as exc:
        assert exc.status == 503 and exc.code == "no_available_account"


def test_rate_limit_429_freezes_account_model_not_whole_account(monkeypatch):
    """429 是账号-模型级限流：只冻结该账号该模型，不把整个账号放进 6 小时冷却。"""
    monkeypatch.setattr(gateway, "get_platform", lambda: {
        "accounts": [{"id": "a1", "platform": "WorkBuddy", "enabled": True, "healthy": True},
                     {"id": "a2", "platform": "WorkBuddy", "enabled": True, "healthy": True}],
        "settings": {"accountMaxConcurrency": 2, "relayMaxConcurrency": 4, "webUpstreamTimeoutMs": 5000},
    })
    monkeypatch.setattr(gateway, "log_request", lambda *a, **k: None)
    monkeypatch.setattr(gateway, "_freeze_account_model", lambda *a, **k: None)
    gateway._ACCOUNT_COOLDOWN.clear()
    calls = []

    async def complete(handle, model_id, body, timeout_ms):
        calls.append(handle)
        if handle == "a1":
            raise RuntimeError("WorkBuddy HTTP 429 · 您的使用量已超出频率限制，将在 2026-12-30 15:46:41 UTC+8 重置，您也可以切换其他模型继续使用。")
        return {"choices": [{"message": {"role": "assistant", "content": "ok"}}]}, {}

    hook = {"platform": "WorkBuddy", "stream_attempt": lambda *a: None, "complete_attempt": complete,
            "prepare_account": lambda acc: acc["id"]}
    entry = {"id": "m", "platform": "workbuddy", "upstreamModel": "m"}
    res = asyncio.run(gateway._relay_provider(None, {"id": "k"}, entry, "m", {"messages": [{"role": "user", "content": "hi"}]}, "/v1/chat/completions", 0.0, hook))
    assert res["choices"][0]["message"]["content"] == "ok"
    assert calls == ["a1", "a2"]
    assert gateway._ACCOUNT_COOLDOWN.get("a1", 0) <= gateway.time.time()
