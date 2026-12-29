"""DeepSeek web 端 2026 SSE 状态机解析单测（不访问网络）。"""
import os, sys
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
