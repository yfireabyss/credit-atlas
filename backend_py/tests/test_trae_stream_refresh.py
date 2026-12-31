"""Trae 真流式 + 续期测试：stream_attempt 必须逐事件转发（不是等完整响应）；refresh 必须轮换写回。"""
import asyncio, importlib.util, json, sys, types
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def _load_pkg(name="trae_impl"):
    """按真实包方式加载 plugins/trae/backend/trae_impl（让相对 import 生效）。"""
    import importlib
    p = str(ROOT.parent / "plugins" / "py")
    if p not in sys.path:
        sys.path.insert(0, p)
    for k in list(sys.modules):
        if k == name or k.startswith(name + "."):
            del sys.modules[k]
    return importlib.import_module(name)


def test_usage_out_passes_cache_write():
    relay = _load_pkg("trae_impl").relay if hasattr(_load_pkg("trae_impl"), "relay") else __import__("trae_impl.relay", fromlist=["_usage_out"])
    out = relay._usage_out({"input": 100, "output": 20, "cacheRead": 30, "cacheWrite": 40})
    assert out["prompt_tokens"] == 100 and out["completion_tokens"] == 20
    assert out["prompt_tokens_details"]["cached_tokens"] == 30
    assert out["prompt_tokens_details"]["cache_write_tokens"] == 40


def test_chat_stream_yields_incrementally(monkeypatch):
    import trae_impl.direct as direct

    seen = []

    async def fake_stream(self, method, url, **kw):
        raise AssertionError("不应调用非流式 client.post")

    # 直接测 chat_stream 的 SSE 逐行解析：用假 client.stream 喂事件
    class FakeResp:
        status_code = 200
        async def aiter_lines(self):
            yield "id:1"
            yield "event:thought"
            yield 'data:{"thought":"","reasoning_content":"想"}'
            yield ""
            yield "id:2"
            yield "event:output"
            yield 'data:{"content":"你好"}'
            yield ""
            yield "id:3"
            yield "event:token_usage"
            yield 'data:{"prompt_tokens":10,"completion_tokens":2,"cache_read_input_tokens":5}'
            yield ""
            yield "id:4"
            yield "event:turn_completion"
            yield 'data:{"finish_reason":"stop"}'
            yield ""
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False

    class FakeClient:
        def __init__(self, **kw): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        def stream(self, *a, **k): return FakeResp()

    monkeypatch.setattr(direct.httpx, "AsyncClient", lambda **kw: FakeClient())
    monkeypatch.setattr(direct, "build_body", lambda *a, **k: {"x": 1})
    monkeypatch.setattr(direct, "encrypt_body", lambda s: {"body": "b", "pin": "p", "requestedAt": "1"})
    monkeypatch.setattr(direct, "build_headers", lambda *a, **k: {})

    async def run():
        out = []
        async for ev in direct.chat_stream({"userId": "u"}, "m", {"messages": []}, 5000):
            out.append(ev)
        return out

    evs = asyncio.run(run())
    kinds = [e["kind"] for e in evs]
    assert kinds.count("text") == 2
    assert any(e.get("reasoning") == "想" for e in evs if e["kind"] == "text")
    assert any(e.get("content") == "你好" for e in evs if e["kind"] == "text")
    assert [e for e in evs if e["kind"] == "usage"][0]["usage"]["cacheRead"] == 5
    assert evs[-1] == {"kind": "finish", "finish_reason": "stop"}


def test_stream_attempt_emits_chunk_per_event(monkeypatch):
    import trae_impl.relay as relay
    import trae_impl.direct as direct

    async def fake_stream(handle, model, body, timeout_ms):
        yield {"kind": "text", "content": "", "reasoning": "想"}
        yield {"kind": "text", "content": "你好", "reasoning": ""}
        yield {"kind": "tool_call", "tool_call": {"id": "c1", "type": "function", "function": {"name": "f", "arguments": "{}"}}}
        yield {"kind": "usage", "usage": {"input": 10, "output": 2, "cacheRead": 5, "cacheWrite": 1}}
        yield {"kind": "finish", "finish_reason": "stop"}

    monkeypatch.setattr(direct, "chat_stream", fake_stream)

    async def run():
        gen = relay.stream_attempt({}, "m", {"messages": []}, 5000)
        return [c async for c in gen]

    chunks = asyncio.run(run())
    assert len(chunks) >= 4
    # 第一个 chunk 就带 reasoning，而不是等完整回复
    assert chunks[0]["choices"][0]["delta"].get("reasoning_content") == "想"
    assert chunks[0]["choices"][0]["delta"].get("role") == "assistant"
    text = [c for c in chunks if c["choices"][0]["delta"].get("content")]
    assert text and text[0]["choices"][0]["delta"]["content"] == "你好"
    tc = [c for c in chunks if c["choices"][0]["delta"].get("tool_calls")]
    assert tc and tc[0]["choices"][0]["delta"]["tool_calls"][0]["index"] == 0
    last = chunks[-1]
    assert last["choices"][0]["finish_reason"] == "tool_calls"
    assert last["usage"]["prompt_tokens_details"]["cache_write_tokens"] == 1


def test_refresh_trae_rotates_and_writes_back(monkeypatch, tmp_path):
    import trae_impl.refresh as refresh

    cred = {"userId": "1000000000000003", "accountName": "u1", "refreshToken": "rt-old",
            "accessToken": "at-old", "expiresAtMs": 1, "host": "https://api.trae.cn"}
    pool = {"credentials": [cred]}
    cred_file = tmp_path / ".trae-auth.cn.json"
    cred_file.write_text(json.dumps(pool), encoding="utf-8")

    class FakeResp:
        status_code = 200
        def json(self):
            return {"Result": {"Token": "at-new", "RefreshToken": "rt-new", "TokenExpireAt": 1799999999000}}

    class FakeClient:
        def __init__(self, *a, **k): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def post(self, url, **kw):
            assert url.endswith("/cloudide/api/v3/trae/oauth/ExchangeToken")
            assert kw["json"]["RefreshToken"] == "rt-old"
            return FakeResp()

    monkeypatch.setattr(refresh.httpx, "AsyncClient", lambda *a, **k: FakeClient())
    fake_settings = types.SimpleNamespace(cred_dir=str(tmp_path))
    monkeypatch.setattr(refresh, "core", lambda name: types.SimpleNamespace(settings=fake_settings))

    res = asyncio.run(refresh.refresh_trae(force=True))
    assert res and res[0]["ok"] is True
    doc = json.loads(cred_file.read_text(encoding="utf-8"))
    c = doc["credentials"][0]
    assert c["accessToken"] == "at-new" and c["refreshToken"] == "rt-new"
    assert c["expiresAtMs"] == 1799999999000
    assert "refreshRevoked" not in c


def test_refresh_trae_marks_revoked_on_20101(monkeypatch, tmp_path):
    import trae_impl.refresh as refresh
    cred = {"userId": "1", "accountName": "u", "refreshToken": "rt", "accessToken": "at",
            "expiresAtMs": 1, "host": "https://api.trae.cn"}
    cred_file = tmp_path / ".trae-auth.cn.json"
    cred_file.write_text(json.dumps({"credentials": [cred]}), encoding="utf-8")

    class FakeResp:
        status_code = 401
        def json(self):
            return {"ResponseMetadata": {"Error": {"Code": "20101", "Message": "refresh token is invalid"}}}

    class FakeClient:
        def __init__(self, *a, **k): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def post(self, *a, **k): return FakeResp()

    monkeypatch.setattr(refresh.httpx, "AsyncClient", lambda *a, **k: FakeClient())
    monkeypatch.setattr(refresh, "core", lambda name: types.SimpleNamespace(settings=types.SimpleNamespace(cred_dir=str(tmp_path))))
    res = asyncio.run(refresh.refresh_trae(force=True))
    assert res and res[0]["ok"] is False and "失效" in res[0]["error"]
    doc = json.loads(cred_file.read_text(encoding="utf-8"))
    assert doc["credentials"][0].get("refreshRevoked") is True
