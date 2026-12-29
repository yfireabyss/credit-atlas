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
