"""核心协议层测试：Anthropic Messages / Responses / Audio / 设备身份路由。"""
import asyncio, json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import protocols, audio, api


def test_anthropic_request_to_openai_basic_and_tools():
    body = {"model": "m1", "max_tokens": 128, "system": "s",
            "messages": [{"role": "user", "content": [{"type": "text", "text": "hi"}]}],
            "tools": [{"name": "get_weather", "description": "d", "input_schema": {"type": "object"}}],
            "tool_choice": {"type": "any"}}
    out = protocols.anthropic_to_openai_request(body)
    assert out["messages"][0] == {"role": "system", "content": "s"}
    assert out["messages"][1]["content"] == "hi"
    assert out["tools"][0]["function"]["name"] == "get_weather"
    assert out["tool_choice"] == "required"


def test_anthropic_tool_result_becomes_tool_role():
    body = {"model": "m1", "messages": [{"role": "user", "content": [
        {"type": "tool_result", "tool_use_id": "call_1", "content": "结果"}]}]}
    out = protocols.anthropic_to_openai_request(body)
    assert out["messages"][0] == {"role": "tool", "tool_call_id": "call_1", "content": "结果"}


def test_openai_to_anthropic_message_tool_calls():
    j = {"id": "chatcmpl-1", "choices": [{"message": {"content": "", "tool_calls": [
        {"id": "call_1", "function": {"name": "get_weather", "arguments": '{"city":"北京"}'}}]},
        "finish_reason": "tool_calls"}],
        "usage": {"prompt_tokens": 5, "completion_tokens": 3}}
    msg = protocols.openai_to_anthropic_message(j, "m1")
    assert msg["stop_reason"] == "tool_use"
    assert msg["content"][0]["type"] == "tool_use" and msg["content"][0]["input"] == {"city": "北京"}
    assert msg["usage"]["input_tokens"] == 5


def test_anthropic_stream_writer_events():
    w = protocols.AnthropicStreamWriter("m1")
    w.push_chunk({"choices": [{"delta": {"content": "你好"}}]})
    w.push_chunk({"choices": [{"delta": {"content": "世界"}, "finish_reason": "stop"}],
                  "usage": {"prompt_tokens": 1, "completion_tokens": 2}})
    text = w.finish()
    assert "event: message_start" in text
    assert "text_delta" in text and "你好" in text
    assert "event: message_delta" in text and "event: message_stop" in text
    assert '"stop_reason": "end_turn"' in text


def test_anthropic_from_sse_aggregates():
    sse = ("data: {\"choices\":[{\"delta\":{\"content\":\"A\"}}]}\n\n"
           "data: {\"choices\":[{\"delta\":{\"content\":\"B\"},\"finish_reason\":\"stop\"}]}\n\n"
           "data: [DONE]\n\n")
    msg = protocols.openai_to_anthropic_from_sse(sse, "m1")
    assert msg["content"][0]["text"] == "AB"


def test_responses_request_and_response_roundtrip():
    body = {"model": "m1", "instructions": "sys", "input": "hello", "max_output_tokens": 64,
            "reasoning": {"effort": "high"}}
    chat = protocols.responses_request_to_chat(body)
    assert chat["messages"][0] == {"role": "system", "content": "sys"}
    assert chat["messages"][1] == {"role": "user", "content": "hello"}
    assert chat["max_tokens"] == 64 and chat["reasoning_effort"] == "high"
    chat_resp = {"id": "c1", "choices": [{"message": {"content": "超"}}],
                 "usage": {"prompt_tokens": 2, "completion_tokens": 1, "total_tokens": 3}}
    r = protocols.chat_completion_to_responses(chat_resp, "m1")
    assert r["output"][0]["type"] == "message" and r["output_text"] == "超"
    sse = protocols.responses_sse_events(r)
    assert "response.created" in sse and "response.completed" in sse


def test_estimate_anthropic_tokens_positive():
    assert protocols.estimate_anthropic_tokens({"a": "你好"}) >= 1


def test_audio_not_configured_raises_503(monkeypatch):
    monkeypatch.setattr(audio, "_cfg", lambda: {"base_url": "", "token": "", "sign_key": ""})
    try:
        asyncio.run(audio.synthesize_speech("hi"))
        assert False
    except audio.AudioError as exc:
        assert exc.status == 503 and exc.code == "audio_not_configured"


def test_device_route_set_and_rotate(monkeypatch):
    """设备派生只走平台插件的 device_identity hook（核心不再有通用派生）。"""
    store = {"deviceSalt": "a" * 64, "accounts": [
        {"id": "acc1", "accountId": "u1", "platform": "Trae", "account": "t1", "enabled": True}]}
    from app.routers import accounts as accounts_router
    from app import provider_hub
    monkeypatch.setitem(provider_hub._HOOKS, "trae", {
        "platform": "Trae",
        "device_identity": lambda acc: {"machineId": "b" * 64, "sessionId": "123456789012345"},
    })
    monkeypatch.setattr(accounts_router, "get_platform", lambda: store)
    monkeypatch.setattr(accounts_router, "save_platform", lambda d: None)
    monkeypatch.setattr(accounts_router, "_require_admin", lambda request: ({"user": "admin"}, None))

    class _Req:
        headers = {}

    async def run():
        return await api.api_platform_account_device("acc1", _Req())
    r = asyncio.run(run())
    assert r["ok"] is True and r["device"]["mode"] == "derived"
    assert len(r["device"]["machineId"]) == 64

    r2 = asyncio.run(api.api_platform_account_device_rotate("acc1", _Req()))
    assert r2["ok"] is True and r2["device"]["generation"] == 1
    assert r2["device"]["sessionMode"] == "rotate"


def test_device_route_requires_plugin_hook(monkeypatch):
    store = {"accounts": [{"id": "acc1", "accountId": "u1", "platform": "Nope", "account": "n1"}]}
    from app.routers import accounts as accounts_router
    monkeypatch.setattr(accounts_router, "get_platform", lambda: store)
    monkeypatch.setattr(accounts_router, "save_platform", lambda d: None)
    monkeypatch.setattr(accounts_router, "_require_admin", lambda request: ({"user": "admin"}, None))

    class _Req:
        headers = {}
    r = asyncio.run(api.api_platform_account_device("acc1", _Req()))
    # 该平台没有 device_identity hook → 400
    assert r.status_code == 400
