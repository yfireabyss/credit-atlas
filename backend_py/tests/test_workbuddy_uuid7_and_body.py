"""WB 本地生成字段（UUIDv7）与 prepare_body 对齐官方口径的测试。"""
import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from workbuddy_impl import headers as wbh
from workbuddy_impl import direct as wbd


def test_uuid7_hex_shape_and_uniqueness():
    seen = set()
    for _ in range(200):
        v = wbh.uuid7_hex()
        assert re.match(r"^[0-9a-f]{32}$", v), v
        assert v[12] == "7"                      # version 7（第 13 个 hex 位）
        assert v[16] in "89ab"                   # variant 10
        assert v not in seen
        seen.add(v)


def test_uuid7_hex_time_ordered():
    a = wbh.uuid7_hex(1700000000000)
    b = wbh.uuid7_hex(1700000000001)
    assert a[:12] < b[:12]


def test_prepare_body_fills_reasoning_effort_like_dsh_host(monkeypatch):
    monkeypatch.setattr(wbd, "_model_default_effort", lambda mid: "high" if mid == "hy4.1-flash" else None)
    body = {"messages": [{"role": "system", "content": "s"}, {"role": "user", "content": "hi"}]}
    out = wbd.prepare_body(body, "hy4.1-flash")
    assert out["stream"] is True
    # DSH 宿主按模型 defaultEffort 补 reasoning_effort
    assert out["reasoning_effort"] == "high"
    # DSH 不发送 cache_retention
    assert "cache_retention" not in out
    # system 文本原样（普通内容不触发改写）
    assert out["messages"][0]["content"] == "s"


def test_prepare_body_does_not_override_explicit_effort(monkeypatch):
    monkeypatch.setattr(wbd, "_model_default_effort", lambda mid: "high")
    out = wbd.prepare_body({"messages": [{"role": "user", "content": "hi"}],
                            "reasoning_effort": "low"}, "hy4.1-flash")
    assert out["reasoning_effort"] == "low"


def test_prepare_body_inserts_system_head_like_dsh():
    # DSH ensureSystemHead：首条不是 system 时补 "You are a helpful assistant."
    out = wbd.prepare_body({"messages": [{"role": "user", "content": "hi"}]}, None)
    assert [m["role"] for m in out["messages"]] == ["system", "user"]
    assert out["messages"][0]["content"] == "You are a helpful assistant."


def test_prepare_body_keeps_developer_to_system_only():
    out = wbd.prepare_body({"messages": [{"role": "developer", "content": "x"}]}, None)
    assert out["messages"][0]["role"] == "system"


def test_prepare_body_no_neutralize_by_default():
    txt = "You are DeepSeek-V4.1-Flash-Wb, developed by DeepSeek."
    out = wbd.prepare_body({"messages": [{"role": "system", "content": txt}]}, None)
    assert out["messages"][0]["content"] == txt
    # 回退路径才改写
    fallback = wbd._neutralize_body(out)
    assert fallback["messages"][0]["content"] != txt


def test_conversation_id_matches_dsh_formula():
    # 与 DSH deriveStableConversationId 的 Node 实跑值逐字节一致
    body = {"messages": [{"role": "system", "content": "sys text"}, {"role": "user", "content": "hi there"}]}
    a = wbd._conversation_id({"account": {"uid": "u1"}}, "hy4.1-flash", body)
    b = wbd._conversation_id({"account": {"uid": "u2"}}, "hy4.1-flash", body)
    assert a == b == "0b47984c-7a57-443c-bd0b-02b87608fce8"
    # 追加历史不改变前缀键
    body2 = dict(body)
    body2["messages"] = body["messages"] + [{"role": "assistant", "content": "ok"}, {"role": "user", "content": "next"}]
    assert wbd._conversation_id({}, "hy4.1-flash", body2) == a


def test_stable_conversation_skips_injected_prefixes():
    # DSH 跳过注入的 user 上下文块，取首条真实 user
    body = {"model": "m", "messages": [
        {"role": "system", "content": "s"},
        {"role": "user", "content": "Current runtime context. x"},
        {"role": "user", "content": "real prompt"},
    ]}
    a = wbd.derive_stable_conversation_id(body)
    body2 = {"model": "m", "messages": [{"role": "system", "content": "s"}, {"role": "user", "content": "real prompt"}]}
    assert a == wbd.derive_stable_conversation_id(body2)
