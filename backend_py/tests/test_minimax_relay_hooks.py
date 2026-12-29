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
