"""Trae 工具调用转换测试：run_mcp 包装还原成原始工具名与参数。"""
import asyncio, importlib.util, json, sys, types
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "plugins" / "py"))


def _load_direct():
    spec = importlib.util.spec_from_file_location("trae_direct_test", ROOT / "plugins" / "py" / "trae_impl" / "direct.py")
    mod = importlib.util.module_from_spec(spec)
    pkg = types.ModuleType("trae_impl_test"); pkg.__path__ = [str(ROOT / "plugins" / "py" / "trae_impl")]
    sys.modules["trae_impl_test"] = pkg
    mod.__package__ = "trae_impl_test"
    spec.loader.exec_module(mod)
    return mod


def test_chat_direct_unwraps_run_mcp(monkeypatch):
    direct = _load_direct()
    sse = "event: tool_call\ndata: " + json.dumps({"toolcall_id": "call_1", "tool_name": "run_mcp",
        "arguments": json.dumps({"server_name": "client", "tool_name": "get_weather", "args": {"city": "北京"}}, ensure_ascii=False)}, ensure_ascii=False) + "\n\n"
    sse += "event: turn_completion\ndata: {\"finish_reason\":\"tool_calls\"}\n\n"
    class FakeResp:
        status_code = 200
        text = sse
    class FakeClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def post(self, *a, **k): return FakeResp()
    monkeypatch.setattr(direct.httpx, "AsyncClient", lambda **kw: FakeClient())
    monkeypatch.setattr(direct, "build_headers", lambda *a, **k: {})
    monkeypatch.setattr(direct, "encrypt_body", lambda s: {"body": "enc"})
    res = asyncio.run(direct.chat_direct({"userId": "u"}, "m", {"messages": [{"role": "user", "content": "x"}]}, 5000))
    tc = res["toolCalls"][0]
    assert tc["id"] == "call_1"
    assert tc["function"]["name"] == "get_weather"
    assert json.loads(tc["function"]["arguments"]) == {"city": "北京"}
    assert res["finishReason"] == "tool_calls"


def test_build_body_keeps_all_client_tools():
    direct = _load_direct()
    tools = [{"type": "function", "function": {"name": f"tool_{i}", "description": "d", "parameters": {"type": "object", "properties": {}}}} for i in range(24)]
    body = direct.build_body({"messages": [{"role": "user", "content": "hi"}], "tools": tools}, "m", {"userId": "u"}, "dev")
    names = [n for n in body["available_tool_list"] if n]
    assert len(names) == 24 and "client_tool_23" in names


def test_build_body_strips_duplicate_user_input_query_and_handles_context_length():
    direct = _load_direct()
    ctx = {"userId": "u"}
    # 长对话：历史进 variables，user_input 只放本轮 → 256 KiB 校验不再被历史撑爆
    history = "旧消息 " * 60000
    body = direct.build_body({"messages": [
        {"role": "user", "content": history},
        {"role": "assistant", "content": "收到"},
        {"role": "user", "content": "本轮问题"},
    ]}, "m", ctx, "dev")
    assert direct.user_input_bytes(body) < direct.TRAE_MAX_USER_INPUT_BYTES
    direct.check_user_input_size(body)
    assert body["user_input"]["messages"][0]["text_content"] == "本轮问题", "user_input 只放本轮"
    vars_ = json.loads(body["render_context"]["variables"])
    assert "旧消息" in vars_["raw_input"], "历史留在 variables 里"
    assert "本轮问题" in vars_["raw_input"]
    # context_length 命中 max 档时带 v2_max_mode_enabled，dev 档不带
    mx = direct.build_body({"messages": [{"role": "user", "content": "hi"}], "context_length": 1000000},
                           "m", ctx, "dev")
    assert mx["extra_config"].get("v2_max_mode_enabled") is True
    dev = direct.build_body({"messages": [{"role": "user", "content": "hi"}], "context_length": 350000},
                            "m", ctx, "dev")
    assert "v2_max_mode_enabled" not in dev["extra_config"]
