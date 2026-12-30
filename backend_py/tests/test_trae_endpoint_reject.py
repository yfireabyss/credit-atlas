"""Trae 端点级拒绝（access_rejected [U002]）不得冻结账号+模型。

背景（2026-12-30 实测）：上游对 user_input 的真实上限是 256 KiB
（261964 字节通过、262164 字节起回 HTTP 403 code=4011 access_rejected [U002]）。
旧护栏按 1 MiB 放行，于是超限请求打到上游 → 回 403/4011 → 网关按「限流」给
每个账号+模型记一次 30 分钟冻结 → 该模型在所有账号上一起死掉，
后续请求一律「所有账号当前均在限流/冷却中」。

修复两处：
1. 插件护栏阈值对齐上游真实上限 256 KiB（超限在本地直接 400，不打上游）。
2. access_rejected 归类为 transient（端点级拒绝），不冻结、不冷却、不写不可用记录。
"""
import asyncio
import importlib.util
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import availability, gateway

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
REJECT = "Trae HTTP 403 · code=4011 access_rejected [U002]"


def _direct_mod():
    spec = importlib.util.spec_from_file_location(
        "trae_direct_limit", os.path.join(ROOT, "plugins", "py", "trae_impl", "direct.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_trae_guard_limit_matches_upstream_256kib():
    mod = _direct_mod()
    assert mod.TRAE_MAX_USER_INPUT_BYTES == 262_144
    body = {"user_input": {"messages": [{"type": "text", "text_content": "x" * 200000}], "query": "q" * 200000}}
    import pytest
    with pytest.raises(RuntimeError) as ei:
        mod.check_user_input_size(body)
    assert "TRAE_PROMPT_TOO_LARGE" in str(ei.value)
    # 边界内放行
    mod.check_user_input_size({"user_input": {"messages": [{"type": "text", "text_content": "hi"}]}})


def test_endpoint_reject_is_transient_not_rate_limit():
    assert gateway._is_endpoint_reject(REJECT) is True
    assert gateway._is_endpoint_reject("Trae HTTP 500 boom") is False
    assert availability.classify_failure(REJECT) == "transient"


def test_endpoint_reject_does_not_freeze_account_model(monkeypatch):
    """端点级拒绝：不冻结、不冷却、不写不可用记录，账号状态保持不变。"""
    monkeypatch.setattr(gateway, "get_platform", lambda: {
        "accounts": [{"id": "a1", "platform": "Trae", "enabled": True, "healthy": True, "status": "active"},
                     {"id": "a2", "platform": "Trae", "enabled": True, "healthy": True, "status": "active"}],
        "settings": {"accountMaxConcurrency": 2, "relayMaxConcurrency": 4, "webUpstreamTimeoutMs": 5000},
    })
    monkeypatch.setattr(gateway, "log_request", lambda *a, **k: None)
    touched = []
    monkeypatch.setattr(gateway, "_mark_account_invalid", lambda *a: touched.append("invalid"))
    monkeypatch.setattr(gateway, "_mark_cooldown", lambda *a: touched.append("cool"))
    monkeypatch.setattr(gateway, "_freeze_account_model", lambda *a: touched.append("freeze"))
    monkeypatch.setattr(gateway, "_note_unavailable", lambda *a, **k: touched.append("unavailable"))

    async def complete(handle, model_id, body, timeout_ms):
        raise RuntimeError(REJECT)

    hook = {"platform": "Trae", "stream_attempt": lambda *a: None, "complete_attempt": complete,
            "prepare_account": lambda acc: acc["id"]}
    try:
        asyncio.run(gateway._relay_provider(None, {"id": "k"},
                                            {"id": "m", "platform": "trae", "upstreamModel": "m", "binding": {}},
                                            "m", {"messages": [{"role": "user", "content": "hi"}]},
                                            "/v1/chat/completions", 0.0, hook))
        assert False, "应当抛 RelayError"
    except gateway.RelayError as e:
        assert e.status in (429, 503)
    assert touched == [], touched
