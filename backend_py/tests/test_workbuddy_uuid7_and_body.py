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


def test_prepare_body_fills_reasoning_effort_and_cache_retention(monkeypatch):
    monkeypatch.setattr(wbd, "_model_default_effort", lambda mid: "high" if mid == "hy4.1-flash" else None)
    body = {"messages": [{"role": "system", "content": "s"}, {"role": "user", "content": "hi"}]}
    out = wbd.prepare_body(body, "hy4.1-flash")
    assert out["stream"] is True
    assert out["reasoning_effort"] == "high"
    assert out["cache_retention"] == "long"
    # 不篡改 system 文本（官方原样发送）
    assert out["messages"][0]["content"] == "s"


def test_prepare_body_does_not_override_explicit_effort(monkeypatch):
    monkeypatch.setattr(wbd, "_model_default_effort", lambda mid: "high")
    out = wbd.prepare_body({"messages": [{"role": "user", "content": "hi"}],
                            "reasoning_effort": "low"}, "hy4.1-flash")
    assert out["reasoning_effort"] == "low"


def test_prepare_body_does_not_insert_system():
    out = wbd.prepare_body({"messages": [{"role": "user", "content": "hi"}]}, None)
    assert [m["role"] for m in out["messages"]] == ["user"]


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


def test_conversation_id_stable_and_random(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    doc = {"account": {"uid": "u1"}, "auth": {}}
    body = {"messages": [{"role": "system", "content": "s"}, {"role": "user", "content": "first"}]}
    a = wbd._conversation_id(doc, "hy4.1-flash", body)
    b = wbd._conversation_id(doc, "hy4.1-flash", body)
    assert a == b and len(a) == 36
    # 换账号 -> 换 id
    doc2 = {"account": {"uid": "u2"}, "auth": {}}
    c = wbd._conversation_id(doc2, "hy4.1-flash", body)
    assert c != a
    # 不是内容哈希：id 形态是 uuid v4，且与指纹无关
    import uuid as _uuid
    _uuid.UUID(a)
    assert a[14] == "4"
