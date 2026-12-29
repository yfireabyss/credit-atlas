"""WorkBuddy 流式/非流式 usage 透传：缓存命中字段不能丢（cached_tokens / prompt_cache_hit_tokens）。"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from workbuddy_impl import direct as wb


def test_openai_chunk_preserves_cache_fields_from_prompt_tokens_details():
    chunk = {
        "id": "cmpl-1", "created": 1700000000,
        "choices": [{"index": 0, "delta": {"content": "hi"}, "finish_reason": None}],
        "usage": {"prompt_tokens": 1208, "completion_tokens": 8, "total_tokens": 1216,
                  "prompt_tokens_details": {"cached_tokens": 1024},
                  "prompt_cache_hit_tokens": 1024, "prompt_cache_miss_tokens": 184},
    }
    out = wb._openai_chunk(chunk, "deepseek-v4.1-flash")
    assert out["choices"][0]["delta"]["content"] == "hi"
    u = out["usage"]
    assert u["prompt_tokens"] == 1208 and u["completion_tokens"] == 8
    assert u["prompt_tokens_details"]["cached_tokens"] == 1024
    assert u["prompt_cache_hit_tokens"] == 1024
    assert u["prompt_cache_miss_tokens"] == 184


def test_openai_chunk_normalizes_top_level_cache_fields():
    chunk = {"choices": [{"index": 0, "delta": {"content": "x"}, "finish_reason": "stop"}],
             "usage": {"prompt_tokens": 500, "completion_tokens": 5, "total_tokens": 505,
                       "prompt_cache_hit_tokens": 300, "prompt_cache_miss_tokens": 200}}
    u = wb._openai_chunk(chunk, "m")["usage"]
    assert u["completion_tokens"] == 5
    assert u["prompt_tokens_details"]["cached_tokens"] == 300
    assert u["prompt_cache_hit_tokens"] == 300


def test_openai_chunk_keeps_usage_only_frame_with_empty_choices():
    chunk = {"id": "cmpl-2", "choices": [],
             "usage": {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12,
                       "prompt_tokens_details": {"cached_tokens": 7}}}
    out = wb._openai_chunk(chunk, "m")
    assert out["choices"] == []
    assert out["usage"]["prompt_tokens_details"]["cached_tokens"] == 7
    assert out["usage"]["prompt_cache_hit_tokens"] == 7


def test_openai_chunk_no_cache_fields_still_valid():
    chunk = {"choices": [{"index": 0, "delta": {"content": "ok"}, "finish_reason": None}],
             "usage": {"prompt_tokens": 5, "completion_tokens": 1, "total_tokens": 6}}
    u = wb._openai_chunk(chunk, "m")["usage"]
    assert u["prompt_tokens"] == 5 and "prompt_tokens_details" not in u


def test_chat_complete_keeps_cached_tokens(monkeypatch):
    async def fake_direct(doc, salt, model_id, body, timeout_ms=0):
        yield wb._openai_chunk({"choices": [{"index": 0, "delta": {"content": "a"}, "finish_reason": None}]}, model_id)
        yield wb._openai_chunk({"choices": [], "usage": {"prompt_tokens": 1000, "completion_tokens": 3,
                                                          "total_tokens": 1003, "prompt_cache_hit_tokens": 900}}, model_id)
        yield wb._openai_chunk({"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}, model_id)

    monkeypatch.setattr(wb, "chat_direct", fake_direct)
    result, usage = asyncio.run(wb.chat_complete({}, "salt", "m", {"messages": []}, 1000))
    assert usage["prompt_cache_hit_tokens"] == 900
    assert result["usage"]["prompt_tokens_details"]["cached_tokens"] == 900
    assert result["choices"][0]["message"]["content"] == "a"


def test_chat_direct_passes_usage_chunk(monkeypatch):
    import httpx, json

    sse = "\n".join([
        'data: {"id":"c1","choices":[{"index":0,"delta":{"content":"x"},"finish_reason":null}]}',
        'data: {"id":"c1","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12,"prompt_tokens_details":{"cached_tokens":8}}}',
        'data: [DONE]',
        '',
    ]).encode()

    class FakeResp:
        status_code = 200
        async def aiter_bytes(self):
            yield sse
        async def aread(self):
            return sse
        async def __aenter__(self):
            return self
        async def __aexit__(self, *a):
            return False

    class FakeClient:
        def __init__(self, *a, **kw):
            pass
        def stream(self, *a, **kw):
            return FakeResp()
        async def __aenter__(self):
            return self
        async def __aexit__(self, *a):
            return False

    monkeypatch.setattr(httpx, "AsyncClient", FakeClient)

    async def collect():
        out = []
        async for c in wb.chat_direct({"auth": {"accessToken": "t", "domain": "www.codebuddy.cn"}, "account": {"uid": "u"}},
                                      "salt", "deepseek-v4.1-flash", {"messages": [{"role": "user", "content": "hi"}]}):
            out.append(c)
        return out

    chunks = asyncio.run(collect())
    usages = [c.get("usage") for c in chunks if c.get("usage")]
    assert usages and usages[-1]["prompt_tokens_details"]["cached_tokens"] == 8
    assert usages[-1]["prompt_cache_hit_tokens"] == 8
