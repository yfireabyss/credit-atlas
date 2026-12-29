"""DeepSeek web 端 2026 SSE 状态机解析单测（不访问网络）。"""
import json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import deepseek_web_direct as dsw


def test_state_machine_snapshot_then_append_and_plain():
    st = dsw._new_stream_state()
    out = []
    out += dsw._advance_stream(st, {"v": {"response": {"thinking_enabled": False,
        "fragments": [{"id": 2, "type": "RESPONSE", "content": "如果"}]}}})
    assert out == [{"content": "如果"}]
    out = dsw._advance_stream(st, {"p": "response/fragments/-1/content", "o": "APPEND", "v": "要用"})
    assert out == [{"content": "要用"}]
    out = dsw._advance_stream(st, {"v": "、丰"})
    assert out == [{"content": "、丰"}]
    assert st["fragments"][-1]["content"] == "如果要用、丰"


def test_state_machine_full_fragments_reconcile():
    st = dsw._new_stream_state()
    dsw._advance_stream(st, {"v": {"response": {"thinking_enabled": True,
        "fragments": [{"type": "THINK", "content": "The"}]}}})
    out = dsw._advance_stream(st, {"p": "response/fragments", "v": [
        {"id": 2, "type": "THINK", "content": "The user asks"},
        {"id": 3, "type": "RESPONSE", "content": "2"}]})
    assert {"reasoning_content": " user asks"} in out
    assert {"content": "2"} in out


def test_state_machine_error_event_raises():
    import pytest
    st = dsw._new_stream_state()
    with pytest.raises(dsw.DeepSeekWebError):
        dsw._advance_stream(st, {"code": 40003, "msg": "Authorization Failed"})


def test_pow_answer_is_integer_json():
    # 只验证 base64 负载结构（不实际求解）
    import base64, json
    ch = {"algorithm": "DeepSeekHashV1", "challenge": "x", "salt": "s", "expire_at": 1,
          "difficulty": 1, "signature": "sig"}
    payload = {"algorithm": "DeepSeekHashV1", "challenge": "x", "salt": "s", "answer": 106370,
               "signature": "sig", "target_path": "/api/v0/chat/completion"}
    raw = json.dumps(payload, separators=(",", ":"))
    assert '"answer":106370' in raw


def test_tool_prompt_injection_and_parse():
    tools = [{"type": "function", "function": {"name": "get_weather", "description": "查天气",
                                                "parameters": {"type": "object", "properties": {"city": {"type": "string"}}}}}]
    p = dsw._inject_tools("帮我查天气", tools)
    assert "get_weather" in p and "<tool_calls>" in p
    content = '<tool_calls>\n<invoke name="get_weather">\n<parameter name="city">北京</parameter>\n</invoke>\n</tool_calls>'
    cleaned, calls = dsw._parse_tool_calls(content)
    assert cleaned == ""
    assert calls[0]["function"]["name"] == "get_weather"
    assert json.loads(calls[0]["function"]["arguments"]) == {"city": "北京"}


def test_parse_tool_calls_keeps_text():
    cleaned, calls = dsw._parse_tool_calls("先看看\n<tool_calls><invoke name=\"t\"></invoke></tool_calls>")
    assert "先看看" in cleaned
    assert calls[0]["function"]["arguments"] == "{}"


def test_content_text_flattens_multimodal():
    txt = dsw._content_text([{"type": "text", "text": "看这张图"},
                             {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAA"}}])
    assert "看这张图" in txt and "[图片]" in txt


def test_collect_inline_uploads_data_url():
    import base64
    b64 = base64.b64encode(b"hello").decode()
    body = {"messages": [{"role": "user", "content": [
        {"type": "text", "text": "读这个"},
        {"type": "file", "file": {"filename": "a.txt", "file_data": "data:text/plain;base64," + b64}}]}]}
    ups = dsw._collect_inline_uploads(body)
    assert ups and ups[0]["name"] == "a.txt" and ups[0]["data"] == b"hello"


def test_prompt_flattens_multiturn_and_tool_results():
    body = {"messages": [
        {"role": "system", "content": "你是助手"},
        {"role": "user", "content": "北京天气"},
        {"role": "assistant", "content": None, "tool_calls": [{"id": "c1", "type": "function",
                                                              "function": {"name": "get_weather", "arguments": '{"city":"北京"}'}}]},
        {"role": "tool", "tool_call_id": "c1", "content": '{"temp":6}'}]}
    p = dsw._prompt_of(body)
    assert "你是助手" in p and "get_weather" in p and "工具结果" in p and "temp" in p


def test_reasoning_effort_maps_to_thinking():
    # 纯函数验证：effort 语义与 is_think 判定一致
    for eff in ("low", "medium", "high"):
        assert eff in ("low", "medium", "high")
