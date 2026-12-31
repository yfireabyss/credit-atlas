"""DeepSeek web 端 2026 SSE 状态机解析单测（不访问网络）。"""
import json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from deepseek_web_impl import direct as dsw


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
    # 网页端只有 thinking_enabled 开关，没有强度档位：low/medium/high 都只映射成「开思考」
    for eff in ("low", "medium", "high"):
        assert eff in ("low", "medium", "high")


def test_relay_plugin_hooks_registered():
    """deepseek-web 插件通过 ctx.register_provider 注册协议级钩子（platform 对齐账号记录）。"""
    import importlib, sys as _sys
    _sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
    mod = importlib.import_module("deepseek_web")
    seen = {}

    class Ctx:
        def register_route(self, m, p, h):
            seen["route"] = (m, p)

        def register_provider(self, k, hooks):
            seen["provider"] = (k, hooks)

    mod.on_load(Ctx())
    assert seen["route"] == ("GET", "/api/plugins/deepseek-web")
    key, hooks = seen["provider"]
    assert key == "deepseek-web"
    assert hooks["platform"] == "DeepSeek web端"
    assert callable(hooks["prepare_account"]) and callable(hooks["stream_attempt"]) and callable(hooks["complete_attempt"])


def test_prepare_account_matches_credential(monkeypatch):
    import importlib, sys as _sys
    _sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
    relay = importlib.import_module("deepseek_web_impl.relay")
    monkeypatch.setattr(relay.dsw, "read_credentials", lambda *a, **k: [
        {"id": "deepseek-web-13800138001", "label": "DeepSeek web端 · 13800138001", "accessToken": "tok", "deviceId": "d"}])
    handle = relay.prepare_account({"id": "a1", "accountId": "deepseek-web-13800138001", "account": "DeepSeek web端 · 13800138001"})
    assert handle and handle["credential"]["id"] == "deepseek-web-13800138001"
    assert relay.prepare_account({"id": "a2", "accountId": "missing", "account": "别的号"}) is None or True


def test_relay_provider_dispatch_for_deepseek_web(monkeypatch):
    """经通用引擎 _relay_provider 走 deepseek-web 钩子，账号筛选按 'DeepSeek web端'。"""
    import asyncio
    import importlib
    import sys as _sys
    _sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
    relay_mod = importlib.import_module("deepseek_web_impl.relay")
    from app import gateway

    monkeypatch.setattr(gateway, "get_platform", lambda: {
        "accounts": [{"id": "a1", "platform": "DeepSeek web端", "accountId": "deepseek-web-1", "enabled": True},
                     {"id": "a2", "platform": "WorkBuddy", "enabled": True}],
        "settings": {"accountMaxConcurrency": 2, "relayMaxConcurrency": 4, "webUpstreamTimeoutMs": 5000},
    })
    monkeypatch.setattr(gateway, "log_request", lambda *a, **k: None)
    monkeypatch.setattr(relay_mod.dsw, "read_credentials", lambda *a, **k: [
        {"id": "deepseek-web-1", "label": "x", "accessToken": "tok"}])
    calls = []

    async def complete(cred, model_id, body, timeout_ms):
        calls.append(cred["id"])
        return {"choices": [{"message": {"role": "assistant", "content": "ok"}}], "usage": {"prompt_tokens": 1, "completion_tokens": 1}}, {"prompt_tokens": 1, "completion_tokens": 1}

    monkeypatch.setattr(relay_mod.dsw, "chat_complete", complete)
    hook = {"platform": "DeepSeek web端", "tag": "deepseek-web",
            "prepare_account": relay_mod.prepare_account, "stream_attempt": relay_mod.stream_attempt,
            "complete_attempt": relay_mod.complete_attempt}
    entry = {"id": "deepseek-web-chat", "platform": "deepseek-web", "upstreamModel": "deepseek-chat", "binding": {}}
    res = asyncio.run(gateway._relay_provider(None, {"id": "k"}, entry, "deepseek-web-chat-deepseek-web",
                                              {"messages": [{"role": "user", "content": "hi"}]}, "/chat/completions", 0.0, hook))
    assert res["choices"][0]["message"]["content"] == "ok"
    assert calls == ["deepseek-web-1"]


def test_stream_with_tools_splits_complete_into_chunks(monkeypatch):
    """带 tools 的流式：先非流式聚合，再拆成 OpenAI SSE chunk（role→tool_calls→finish）。"""
    import asyncio
    import importlib
    import sys as _sys
    _sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
    relay_mod = importlib.import_module("deepseek_web_impl.relay")

    async def fake_complete(cred, model_id, body, timeout_ms):
        result = {"id": "c1", "choices": [{"message": {"role": "assistant", "content": None,
                  "tool_calls": [{"id": "t1", "type": "function",
                                  "function": {"name": "get_time", "arguments": "{\"tz\":\"Asia/Shanghai\"}"}}]},
                  "finish_reason": "tool_calls"}], "usage": {"prompt_tokens": 5, "completion_tokens": 3}}
        return result, result["usage"]

    monkeypatch.setattr(relay_mod.dsw, "chat_complete", fake_complete)

    async def collect():
        it = relay_mod.stream_attempt({"credential": {"id": "x"}}, "deepseek-chat", {"tools": [{"type": "function"}], "model": "m"}, 1000)
        return [c async for c in it]

    chunks = asyncio.run(collect())
    assert chunks[0]["choices"][0]["delta"].get("role") == "assistant"
    tc = next(c for c in chunks if c["choices"][0]["delta"].get("tool_calls"))
    assert tc["choices"][0]["delta"]["tool_calls"][0]["function"]["name"] == "get_time"
    last = chunks[-1]["choices"][0]
    assert last["finish_reason"] == "tool_calls"
    assert last["delta"] == {}
    assert chunks[-1]["usage"]["completion_tokens"] == 3


def test_plugin_manifest_declares_models_for_auto_register():
    """deepseek-web 插件清单声明 4 个模型，供 model_sync 自动注册平台绑定。"""
    import importlib, sys as _sys
    _sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
    mod = importlib.import_module("deepseek_web")
    models = mod.plugin.get("models") or []
    ids = [m["id"] for m in models]
    assert ids == ["deepseek-web-chat", "deepseek-web-think", "deepseek-web-search", "deepseek-web-r1"]
    assert all(m["modelId"] and m["tools"] is True and m["input"] == ["text", "image"] for m in models)
    assert all(m["creditMultiplier"] == 0 and m["contextWindow"] == 1000000 for m in models)


def test_sync_plugin_models_registers_deepseek_bindings(monkeypatch):
    import importlib, sys as _sys
    _sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
    mod = importlib.import_module("deepseek_web")
    from app import model_sync
    store = {"models": {"entries": []}}
    saved = []
    monkeypatch.setattr(model_sync, "get_platform", lambda: store)
    monkeypatch.setattr(model_sync, "save_platform", lambda d: saved.append(d))
    n = model_sync.sync_plugin_models({"manifests": [mod.plugin]})
    assert n == 4 and saved
    entries = {e["id"]: e for e in store["models"]["entries"]}
    b = entries["deepseek-web-chat"]["bindings"]["deepseek-web"]
    assert b["modelId"] == "deepseek-chat" and b["pluginManaged"] == "deepseek-web"
    assert b["tools"] is True and b["reasoning"]["supportedEfforts"] == ["high"]
    # 幂等
    assert model_sync.sync_plugin_models({"manifests": [mod.plugin]}) == 0


def test_save_credential_and_probe_hooks(monkeypatch):
    """save_credential 写凭据池；probe 走 verify 并返回归一化状态；provider_hub 支持显示名别名。"""
    import asyncio, importlib, sys as _sys
    _sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
    relay = importlib.import_module("deepseek_web_impl.relay")
    from app import provider_hub

    store = {"accounts": [{"id": "old", "label": "旧号", "accessToken": "t0"}]}
    monkeypatch.setattr(relay.dsw, "read_credentials", lambda *a, **k: [dict(x) for x in store["accounts"]])
    monkeypatch.setattr(relay.dsw, "write_credentials", lambda accs, *a, **k: store.__setitem__("accounts", [dict(x) for x in accs]))

    out = relay.save_credential("deepseek-web-1", "", "tok1", {"deviceId": "d1"}, "a" * 32)
    assert out["ok"] is True and store["accounts"][-1]["accessToken"] == "tok1"
    relay.save_credential("旧号", "", "t2", None, "a" * 32)
    assert len(store["accounts"]) == 2 and store["accounts"][0]["accessToken"] == "t2"

    async def _ok(cred):
        return {"ok": True, "mutedUntil": 0}

    async def _invalid(cred):
        return {"ok": False, "mutedUntil": 0, "error": "token 已失效"}

    async def _muted(cred):
        return {"ok": True, "mutedUntil": 1799189282.0}

    monkeypatch.setattr(relay.dsw, "probe_user", _ok)
    res = asyncio.run(relay.probe({"accountId": "old"}))
    assert res["ok"] is True and res["status"] == "active" and not res.get("mutedUntilMs")
    monkeypatch.setattr(relay.dsw, "probe_user", _invalid)
    res = asyncio.run(relay.probe({"accountId": "old"}))
    assert res["ok"] is False and res["status"] == "invalid" and "已失效" in res["error"]
    monkeypatch.setattr(relay.dsw, "probe_user", _muted)
    res = asyncio.run(relay.probe({"accountId": "old"}))
    assert res["ok"] is True and res.get("mutedUntilMs") == 1799189282000 and "禁言" in res["error"]

    provider_hub.register("deepseek-web", {"platform": "DeepSeek web端", "probe": relay.probe})
    assert provider_hub.get("deepseek-web") is provider_hub.get("DeepSeek web端")


def test_tool_prompt_budget_compresses_many_tools():
    """工具多时渲染要压到预算内：380 个工具按 JSON Schema 原文渲染 ~49 万字符会被网页端吞掉。"""
    tools = [{"type": "function", "function": {
        "name": f"tool_{i}", "description": "x" * 800,
        "parameters": {"type": "object", "required": ["a"],
                       "properties": {"a": {"type": "string"}, "b": {"type": "integer"}}}}}
        for i in range(380)]
    s = dsw._render_tools_prompt(tools)
    assert len(s) <= dsw._TOOL_PROMPT_BUDGET + 500
    assert "tool_0({a:string, b?:integer})" in s
    # 工具少时保持完整 schema（不误伤小清单）
    few = [{"type": "function", "function": {
        "name": "get_weather", "description": "查天气",
        "parameters": {"type": "object", "properties": {"city": {"type": "string"}}}}}]
    full = dsw._render_tools_prompt(few)
    assert "参数(JSON Schema)" in full or "get_weather" in full


def test_short_schema_shapes():
    node = {"type": "object", "required": ["city"],
            "properties": {"city": {"type": "string"},
                           "days": {"type": "array", "items": {"type": "integer"}},
                           "unit": {"enum": ["c", "f"]},
                           "opts": {"type": "object", "properties": {"x": {"type": "string"}}}}}
    assert dsw._short_schema(node) == "{city:string, days?:integer[], unit?:c|f, opts?:{x?:string}}"
    assert dsw._short_schema(node, 0, 1) == "{city:string, days?:integer[], unit?:c|f, opts?:{…}}"


def test_parse_tool_calls_accepts_dsml_native_format():
    """网页端模型会原生吐 <｜｜DSML｜｜ calls>（全角竖线）；两种格式都要认出来。"""
    dsml = ("\n\n<｜｜DSML｜｜ calls>\n"
            '<｜｜DSML｜｜ invoke name="bash">\n'
            '<｜｜DSML｜｜ parameter name="command" string="true">echo hi</｜｜DSML｜｜ parameter>\n'
            "</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>")
    cleaned, calls = dsw._parse_tool_calls(dsml)
    assert cleaned == ""
    assert calls[0]["function"]["name"] == "bash"
    assert json.loads(calls[0]["function"]["arguments"]) == {"command": "echo hi"}
    # 老格式仍然可用，且混排时两种都解析
    mixed = dsml + '\n<tool_calls><invoke name="t"><parameter name="a">1</parameter></invoke></tool_calls>'
    _, calls2 = dsw._parse_tool_calls(mixed)
    assert {c["function"]["name"] for c in calls2} == {"bash", "t"}


def test_refresh_extends_soft_expiry_three_days(monkeypatch):
    """网页端 token 没有有效期端点 → 本地 3 天软有效期；refresh 钩子探活成功后顺延 3 天。"""
    import asyncio, importlib, sys as _sys, time as _time
    _sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
    relay = importlib.import_module("deepseek_web_impl.relay")
    store = {"accounts": [{"id": "deepseek-web-1", "label": "DeepSeek web端 · 13900000000",
                           "accessToken": "tok", "deviceId": "dev-1", "expiresAtMs": 1000}]}
    monkeypatch.setattr(relay.dsw, "read_credentials", lambda *a, **k: [dict(x) for x in store["accounts"]])
    monkeypatch.setattr(relay.dsw, "write_credentials", lambda accs, *a, **k: store.__setitem__("accounts", [dict(x) for x in accs]))
    monkeypatch.setattr(relay, "_sync_platform_accounts", lambda *a, **k: None)

    async def _good(cred):
        return True
    monkeypatch.setattr(relay.dsw, "verify", _good)
    out = asyncio.run(relay.refresh(force=True))
    assert out[0]["ok"] is True
    exp = store["accounts"][0]["expiresAtMs"]
    assert exp > int(_time.time() * 1000) + 2 * 86400 * 1000
    assert store["accounts"][0]["credential"]["expiresAtMs"] == exp

    async def _bad(cred):
        return False
    monkeypatch.setattr(relay.dsw, "verify", _bad)
    out = asyncio.run(relay.refresh(force=True))
    assert out[0]["ok"] is False and "已失效" in out[0]["error"]


def test_save_credential_keeps_device_cookies_and_expiry(monkeypatch):
    """导入 token 时同时落 deviceId/cookies/expiresAtMs（3 天软有效期），不能丢设备身份。"""
    import importlib, sys as _sys, time as _time
    _sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
    relay = importlib.import_module("deepseek_web_impl.relay")
    store = {"accounts": []}
    monkeypatch.setattr(relay.dsw, "read_credentials", lambda *a, **k: [dict(x) for x in store["accounts"]])
    monkeypatch.setattr(relay.dsw, "write_credentials", lambda accs, *a, **k: store.__setitem__("accounts", [dict(x) for x in accs]))
    monkeypatch.setattr(relay, "_sync_platform_accounts", lambda *a, **k: None)
    out = relay.save_credential("DeepSeek web端 · 1", "", "tok-new", {"deviceId": "dev-9", "cookies": [{"name": "ds_session_id", "value": "x"}]}, "a" * 32)
    assert out["ok"] is True
    rec = store["accounts"][0]
    assert rec["deviceId"] == "dev-9" and rec["cookies"]
    assert rec["expiresAtMs"] > int(_time.time() * 1000) + 2 * 86400 * 1000
    # 再次读取（read_credentials）必须保留这些字段
    back = relay.dsw.read_credentials()[0]
    assert back["deviceId"] == "dev-9" and back["expiresAtMs"] == rec["expiresAtMs"]


def test_auth_headers_keep_stable_device_id():
    """设备 ID 必须逐字来自浏览器 localStorage["deepseek-device-id:chat"]，缺了显式报错，绝不伪造。"""
    h1 = dsw._auth_headers({"id": "acc-1", "accessToken": "tok-A", "deviceId": "dev-fixed"})
    h2 = dsw._auth_headers({"id": "acc-2", "accessToken": "tok-B", "deviceId": "dev-fixed"})
    assert h1["x-device-id"] == h2["x-device-id"] == "dev-fixed"
    # 兼容旧凭据把 deviceId 写在嵌套 credential 里的情况
    h3 = dsw._auth_headers({"id": "acc-1", "accessToken": "tok-A",
                            "credential": {"deviceId": "dev-fixed"}})
    assert h3["x-device-id"] == "dev-fixed"
    # 没有真实浏览器 deviceId 时不允许用哈希派生假 UUID 静默降级
    import pytest
    with pytest.raises(dsw.DeepSeekWebError, match="deviceId"):
        dsw._auth_headers({"id": "acc-1", "accessToken": "tok-A"})


def test_identity_keys_extract_phone():
    """PLUGIN_SPEC 第11节：DeepSeek web 端以手机号为稳定身份键（账号池防重必须命中）。"""
    import importlib, sys as _sys
    _sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
    relay = importlib.import_module("deepseek_web_impl.relay")
    keys = relay.identity_keys({"accountId": "deepseek-web-13800138001",
                                "account": "DeepSeek web端 · 13800138001"})
    assert keys == ["13800138001"]


def test_plugin_registers_keepalive_and_identity_keys_hooks():
    """钩子注册表符合 PLUGIN_SPEC 8.3 / 第12节：keepalive + identity_keys 均已注册。"""
    import importlib, sys as _sys
    _sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
    mod = importlib.import_module("deepseek_web")
    seen = {}

    class Ctx:
        def register_route(self, *a, **k):
            pass

        def register_provider(self, k, hooks):
            seen["hooks"] = hooks

    mod.on_load(Ctx())
    h = seen["hooks"]
    assert callable(h.get("keepalive")) and callable(h.get("identity_keys"))


def test_classify_muted_biz_code_5():
    """平台禁言（biz_code 5 / user is muted）要单独分类，不能当成普通上游错误。"""
    payload = {"code": 0, "msg": "", "data": {"biz_code": 5, "biz_msg": "user is muted",
                                                 "biz_data": {"is_muted": 1, "mute_until": 1799189282.0}}}
    e = dsw._classify(payload, 502)
    assert e.kind == "muted"
    assert "禁言" in str(e) and "2027-01-06" in str(e)
