"""MiniMax 供应商插件转发 attempt 钩子测试：核心引擎通过钩子走插件转发（非核心直连）。"""
import asyncio, importlib.util, os, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend_py"))
sys.path.insert(0, str(ROOT / "plugins" / "py"))


def _load():
    spec = importlib.util.spec_from_file_location("mm_plugin_relay_test", ROOT / "plugins" / "py" / "minimax.py")
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    return mod


def _hooks(mod, monkeypatch):
    captured = {}
    class _Req:
        pass
    mod.on_load({"register_route": lambda *a, **k: None, "auth": None, "config": {"apiKey": "cfg-key"},
                 "register_provider": lambda pid, hooks: captured.update({"pid": pid, "hooks": hooks})})
    assert captured["pid"] == "minimax" and "complete_attempt" in captured["hooks"]
    return captured["hooks"]


def test_minimax_hooks_convert_response_and_usage(monkeypatch):
    mod = _load()
    hooks = _hooks(mod, monkeypatch)
    monkeypatch.setattr(mod.mm_pool, "find", lambda account_id="", label="": {"id": "acc1", "label": label,
                                                                             "credential": {"accessToken": "tok-1"}})
    seen = {}

    async def fake_call(cfg, token, payload):
        seen["token"] = token; seen["payload"] = payload
        return 200, {"id": "msg1", "model": payload.get("model"), "content": [{"type": "thinking", "thinking": "想"},
                   {"type": "text", "text": "OK"}], "stop_reason": "end_turn",
                   "usage": {"input_tokens": 10, "output_tokens": 2, "cache_read_input_tokens": 100,
                             "cache_creation_input_tokens": 5}}

    monkeypatch.setattr(mod, "_call_anthropic", fake_call)
    handle = hooks["prepare_account"]({"accountId": "acc1", "account": "18600000000"})
    assert handle == {"token": "tok-1"}
    obj, usage = asyncio.run(hooks["complete_attempt"](handle, "MiniMax-M4", {"messages": [{"role": "user", "content": "hi"}]}, 9000))
    assert seen["token"] == "tok-1" and seen["payload"]["model"] == "MiniMax-M4"
    msg = obj["choices"][0]["message"]
    assert msg["content"] == "OK" and msg["reasoning_content"] == "想"
    assert obj["choices"][0]["finish_reason"] == "stop"
    assert usage["prompt_tokens"] == 115 and usage["completion_tokens"] == 2
    assert usage["prompt_tokens_details"]["cached_tokens"] == 100
    assert usage["prompt_cache_hit_tokens"] == 100

    async def collect():
        gen = hooks["stream_attempt"](handle, "MiniMax-M4", {"messages": [{"role": "user", "content": "hi"}]}, 9000)
        out = []
        async for c in gen:
            out.append(c)
        return out
    chunks = asyncio.run(collect())
    assert chunks[0]["choices"][0]["delta"]["content"] == "OK"
    assert chunks[-1]["choices"][0]["finish_reason"] == "stop" and chunks[-1]["usage"]["prompt_tokens"] == 115


def test_minimax_prepare_account_uses_plugin_api_key_fallback(monkeypatch):
    mod = _load()
    hooks = _hooks(mod, monkeypatch)
    monkeypatch.setattr(mod.mm_pool, "find", lambda account_id="", label="": None)
    assert hooks["prepare_account"]({"accountId": "missing"}) == {"token": "cfg-key"}


def test_minimax_tool_roundtrip_payload_and_stream_chunks(monkeypatch):
    mod = _load()
    body = {
        "model": "MiniMax-M4",
        "tools": [{"type": "function", "function": {"name": "get_weather", "description": "天气",
                   "parameters": {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]}}}],
        "messages": [
            {"role": "user", "content": "北京天气"},
            {"role": "assistant", "content": "", "tool_calls": [
                {"id": "call_1", "type": "function", "function": {"name": "get_weather", "arguments": "{\"city\":\"北京\"}"}}]},
            {"role": "tool", "tool_call_id": "call_1", "content": "晴 20 度"},
        ],
    }
    payload = mod.to_anthropic_payload(body, {"model": "MiniMax-M4"})
    msgs = payload["messages"]
    assert msgs[1]["role"] == "assistant"
    tu = next(b for b in msgs[1]["content"] if b.get("type") == "tool_use")
    assert tu["name"] == "get_weather" and tu["input"] == {"city": "北京"} and tu["id"] == "call_1"
    assert msgs[2]["role"] == "user"
    tr = next(b for b in msgs[2]["content"] if b.get("type") == "tool_result")
    assert tr["tool_use_id"] == "call_1" and "晴" in tr["content"]
    assert payload["tools"][0]["name"] == "get_weather"

    async def fake_call(cfg, token, payload):
        return 200, {"id": "msg2", "model": "MiniMax-M4", "content": [
            {"type": "tool_use", "id": "call_2", "name": "get_weather", "input": {"city": "上海"}}],
            "stop_reason": "tool_use", "usage": {"input_tokens": 5, "output_tokens": 2}}
    monkeypatch.setattr(mod, "_call_anthropic", fake_call)
    hooks = _hooks(mod, monkeypatch)
    monkeypatch.setattr(mod.mm_pool, "find", lambda account_id="", label="": {"id": "acc1", "credential": {"accessToken": "tok"}})
    handle = hooks["prepare_account"]({"accountId": "acc1", "account": "18600000000"})

    async def collect():
        return [c async for c in hooks["stream_attempt"](handle, "MiniMax-M4", body, 9000)]
    chunks = asyncio.run(collect())
    tc = chunks[0]["choices"][0]["delta"]["tool_calls"][0]
    assert tc["index"] == 0 and tc["function"]["name"] == "get_weather"
    assert tc["function"]["arguments"] == '{"city": "上海"}'
    assert chunks[-1]["choices"][0]["finish_reason"] == "tool_calls"


def test_minimax_oauth_token_uses_bearer_header():
    mod = _load()
    assert mod._headers({"authMode": "apikey"}, "mmoat_abc")["authorization"] == "Bearer mmoat_abc"
    assert "x-api-key" not in mod._headers({"authMode": "apikey"}, "mmoat_abc")
    assert mod._headers({"authMode": "apikey"}, "sk-api-key")["x-api-key"] == "sk-api-key"
    assert mod._headers({"authMode": "oauth"}, "other-token")["authorization"] == "Bearer other-token"


def test_minimax_code_endpoint_headers_and_m31_thinking():
    mod = _load()
    h = mod._headers({"site": "cn", "authMode": "apikey"}, "mmoat_tok")
    assert h["authorization"] == "Bearer mmoat_tok" and "x-api-key" not in h and "anthropic-version" not in h
    p31 = mod.to_anthropic_payload({"model": "MiniMax-M3.1-Flash", "messages": [{"role": "user", "content": "hi"}]}, {"model": "MiniMax-M3.1-Flash"})
    assert p31["thinking"] == {"type": "adaptive"}
    p3 = mod.to_anthropic_payload({"model": "MiniMax-M3", "messages": [{"role": "user", "content": "hi"}]}, {"model": "MiniMax-M3"})
    assert "thinking" not in p3
    assert mod._site({"site": "cn"})["anthropicBase"] == "https://agent.minimax.cn/mavis/api/v1/llm"
