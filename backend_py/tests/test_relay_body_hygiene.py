"""网关 → 供应商钩子的出站体字段卫生。

context_length 是中转的「选档」参数：DSH 原版 prepareChatBody 的出站体从不含它。
写进 body 会让出站体多一个上游不认识的字段（出站指纹偏差，有 11140 类风控风险），
因此网关必须在调用 provider 钩子前剥离，选档值走独立参数；旧签名钩子不收该参数
也要照常工作。
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend_py"))

from app import gateway  # noqa: E402
from app import provider_hub  # noqa: E402


class _FakeRequest:
    headers = {}


def _fake_acc() -> dict:
    return {"id": "acc-1", "platform": "FakeWB", "account": "n1", "enabled": True,
            "healthy": True, "status": "active", "priority": 1, "weight": 1}


def _capture_hook(captured: dict) -> dict:
    def prepare_account(acc):
        return {"ok": True}

    def stream_attempt(handle, model_id, body, timeout_ms, context_length=None):
        captured["stream_body"] = dict(body)
        captured["stream_context_length"] = context_length

        async def _gen():
            yield {"id": "c", "choices": [{"index": 0, "delta": {"content": "x"},
                                           "finish_reason": "stop"}],
                   "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}
        return _gen()

    async def complete_attempt(handle, model_id, body, timeout_ms, context_length=None):
        captured["complete_body"] = dict(body)
        captured["complete_context_length"] = context_length
        return {"id": "c", "object": "chat.completion", "created": 0, "model": model_id,
                "choices": [{"index": 0, "message": {"role": "assistant", "content": "x"},
                             "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}, {}

    return {"platform": "FakeWB", "prepare_account": prepare_account,
            "stream_attempt": stream_attempt, "complete_attempt": complete_attempt,
            "on_success": lambda *a, **k: None}


@pytest.fixture()
def wired_hub(monkeypatch):
    captured: dict = {}
    provider_hub.register("fakewb", _capture_hook(captured))
    monkeypatch.setattr(gateway, "get_platform", lambda: {"accounts": [_fake_acc()]})
    entry = {"id": "m", "platform": "fakewb", "upstreamModel": "m",
             "binding": {"modelId": "m", "enabled": True}, "tag": "wb", "alias": False,
             "rotation": {}, "upstream": {}}
    return captured, entry


def _dispatch(entry: dict, body: dict):
    vkey = {"id": "vk", "owner": "tester"}
    return gateway._dispatch_entry(_FakeRequest(), vkey, entry, "m", body,
                                   "/v1/chat/completions", 0.0)


def test_stream_body_has_no_context_length(wired_hub):
    captured, entry = wired_hub
    body = {"model": "m", "messages": [{"role": "user", "content": "hi"}],
            "stream": True, "context_length": 128000}

    async def _run():
        agen = await _dispatch(entry, body)
        # 消费第一个 chunk 触发钩子内的捕获（_dispatch 已在内部先取 first）
        try:
            async for _ in agen.body_iterator:
                break
        finally:
            try:
                await agen.body_iterator.aclose()
            except Exception:
                pass

    asyncio.run(_run())
    assert "context_length" not in captured.get("stream_body", {}), captured
    assert captured.get("stream_context_length") == 128000


def test_nonstream_body_has_no_context_length(wired_hub):
    captured, entry = wired_hub
    body = {"model": "m", "messages": [{"role": "user", "content": "hi"}],
            "stream": False, "context_length": 128000}
    asyncio.run(_dispatch(entry, body))
    assert "context_length" not in captured.get("complete_body", {}), captured
    assert captured.get("complete_context_length") == 128000


def test_old_signature_hook_still_works():
    """旧插件钩子（不收 context_length 形参）不被破坏，且 body 已被网关剥离。"""
    got: dict = {}

    def old_stream(handle, model_id, body, timeout_ms):
        got["stream"] = dict(body)

        async def _gen():
            yield {"id": "c", "choices": [{"index": 0, "delta": {"content": "x"},
                                           "finish_reason": "stop"}], "usage": {}}
        return _gen()

    hook = {"platform": "OldWB", "prepare_account": lambda acc: {"ok": True},
            "stream_attempt": old_stream, "on_success": lambda *a, **k: None}
    provider_hub.register("oldwb", hook)
    body = {"model": "m", "messages": [{"role": "user", "content": "hi"}],
            "context_length": 64000}
    body.pop("context_length", None)  # 网关剥离后的形态
    gateway._attempt_call(hook["stream_attempt"], {}, "m", body, 1000, 64000)
    assert "context_length" not in got["stream"]


def test_wb_prepare_body_still_strips_context_length():
    """WB 插件侧兜底剥离（双保险）。"""
    sys.path.insert(0, str(ROOT / "plugins" / "workbuddy" / "backend"))
    from workbuddy_impl import direct
    out = direct.prepare_body({"model": "m", "messages": [{"role": "user", "content": "hi"}],
                               "context_length": 128000}, "m")
    assert "context_length" not in out
