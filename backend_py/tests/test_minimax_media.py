"""MiniMax 官方多模态/资源接口单测（plugins/minimax/backend/minimax_impl/media.py）。

按 platform.minimax.cn/docs 的官方契约核验请求路径 / 方法 / 关键字段 / 错误判定：
- 视频 V2：POST /v2/video_generation、GET /v2/query/video_generation/{id}、GET 列表、
  DELETE /v2/video_generation/{id}、POST /v2/h3_context_ir、POST /v2/video_regeneration
- 图片：POST /v1/images/generations、POST /v1/images/edits、POST /v1/h3_image_context_ir
- 语音：POST /v1/t2a_v2、/v1/t2a_async_v2、GET /v1/query/t2a_async_query_v2、/v1/speech_to_text、
  /v1/get_voice、/v1/delete_voice、/v1/voice_design、/v1/voice_clone
- 文件：/v1/files/upload|list|retrieve|retrieve_content|delete
- Admin：/v1/admin/balance、/v1/admin/api_keys

关键校验（踩过的坑）：
- 视频 content 必须有非空 text；first_frame/last_frame 与 reference_* 互斥；
- 视频再生成 source_task_id 与 content(base_video) 必须且只能给一个；
- 图片 size 为 宽x高 时不能带 aspect_ratio/area；b64_json 不支持 stream；
- t2a_async 查询 task_id 是 query 参数；
- 中文错误：OAI 风格 error.message / base_resp.status_code 两种信封都要认。
"""
import asyncio
import sys
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for p in (str(ROOT / "backend_py"), str(ROOT / "plugins" / "py")):
    if p not in sys.path:
        sys.path.insert(0, p)


def _load():
    import importlib.util
    spec = importlib.util.spec_from_file_location(
        "minimax_media_test", ROOT / "plugins" / "minimax" / "backend" / "minimax_impl" / "media.py")
    mod = importlib.util.module_from_spec(spec)
    pkg = types.ModuleType("minimax_media_testpkg")
    pkg.__path__ = [str(ROOT / "plugins" / "minimax" / "backend" / "minimax_impl")]
    sys.modules["minimax_media_testpkg"] = pkg
    mod.__package__ = "minimax_media_testpkg"
    spec.loader.exec_module(mod)
    return mod


class _Resp:
    def __init__(self, data, status=200, ctype="application/json"):
        self._d = data
        self.status_code = status
        self.headers = {"content-type": ctype}
        self.content = data if isinstance(data, (bytes, bytearray)) else b"{}"
        self.text = data if isinstance(data, str) else "{}"

    def json(self):
        if isinstance(self._d, (dict, list)):
            return self._d
        raise ValueError("not json")


def _install(monkeypatch, m, resp):
    captured = {}

    class _Client:
        def __init__(self, **kw): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False

        async def request(self, method, url, headers=None, params=None, json=None,
                          data=None, files=None, content=None, **kw):
            captured.update({"method": method, "url": url, "headers": dict(headers or {}),
                             "params": params, "json": json, "data": data,
                             "has_files": files is not None})
            return _Resp(resp)

    monkeypatch.setattr(m.httpx, "AsyncClient", lambda **kw: _Client())
    return captured


# ---------------- 视频 V2 ----------------
def test_video_create_posts_and_returns_task(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"task_id": "424010985738629"})
    out = asyncio.run(m.video_create("sk-x", {
        "model": "MiniMax-H3",
        "content": [{"type": "text", "text": "一只猫"}],
        "resolution": "2K", "duration": 5, "ratio": "16:9"}))
    assert out["ok"] is True and out["taskId"] == "424010985738629"
    assert cap["method"] == "POST" and cap["url"].endswith("/v2/video_generation")
    assert cap["headers"]["authorization"] == "Bearer sk-x"


def test_video_create_rejects_missing_text_and_mixed_roles():
    m = _load()
    bad = asyncio.run(m.video_create("sk", {"model": "MiniMax-H3",
                                            "content": [{"type": "image_url", "image_url": {"url": "u"}}]}))
    assert bad["ok"] is False and "text" in bad["error"]
    mixed = asyncio.run(m.video_create("sk", {"model": "MiniMax-H3", "content": [
        {"type": "text", "text": "x"},
        {"type": "image_url", "image_url": {"url": ""}, "role": "first_frame"},
        {"type": "image_url", "image_url": {"url": ""}, "role": "reference_image"},
    ]}))
    assert mixed["ok"] is False and "互斥" in mixed["error"]
    assert asyncio.run(m.video_create("sk", {}))["ok"] is False


def test_video_query_path_and_status(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"task": {"id": "t1", "status": "succeeded",
                                            "content": {"url": "https://x/v.mp4"}}})
    out = asyncio.run(m.video_query("sk", "t1"))
    assert out["ok"] and out["status"] == "succeeded"
    assert cap["url"].endswith("/v2/query/video_generation/t1") and cap["method"] == "GET"
    assert asyncio.run(m.video_query("sk", ""))["ok"] is False


def test_video_list_uses_filter_params(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"items": [{"id": "a"}], "total": 1})
    out = asyncio.run(m.video_list("sk", page_num=2, page_size=10, status="succeeded",
                                  model="MiniMax-H3", task_type="generation"))
    assert out["ok"] and out["total"] == 1 and out["items"][0]["id"] == "a"
    assert cap["params"]["filter.status"] == "succeeded"
    assert cap["params"]["filter.model"] == "MiniMax-H3"
    assert cap["params"]["filter.task_type"] == "generation"
    assert cap["params"]["page_num"] == 2 and cap["params"]["page_size"] == 10


def test_video_delete_uses_delete_method(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"task_id": "t1", "action": "cancelled", "status": "cancelled"})
    out = asyncio.run(m.video_delete("sk", "t1"))
    assert out["ok"] and out["action"] == "cancelled"
    assert cap["method"] == "DELETE" and cap["url"].endswith("/v2/video_generation/t1")


def test_video_regeneration_exclusive_input(monkeypatch):
    m = _load()
    _install(monkeypatch, m, {"task_id": "r1"})
    # 两个都给 → 拒
    both = asyncio.run(m.video_regeneration("sk", {
        "model": "MiniMax-H3", "source_task_id": "t1", "resolution": "2K",
        "content": [{"type": "video_url", "video_url": {"url": "u"}, "role": "base_video"}]}))
    assert both["ok"] is False
    # 都不给 → 拒
    none = asyncio.run(m.video_regeneration("sk", {"model": "MiniMax-H3", "resolution": "2K"}))
    assert none["ok"] is False
    # 只给 source_task_id → 过
    ok = asyncio.run(m.video_regeneration("sk", {"model": "MiniMax-H3", "source_task_id": "t1", "resolution": "2K"}))
    assert ok["ok"] and ok["taskId"] == "r1"


def test_video_context_ir_posts_to_h3_context_ir(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"task_id": "ir1"})
    out = asyncio.run(m.video_context_ir("sk", {"model": "MiniMax-H3", "content": [{"type": "text", "text": "x"}]}))
    assert out["ok"] and out["taskId"] == "ir1"
    assert cap["url"].endswith("/v2/h3_context_ir")


# ---------------- 图片 ----------------
def test_image_generate_guard_and_success(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"created": 1, "data": [{"url": "https://img"}],
                                    "output_format": "jpeg", "usage": {"generated_images": 1}})
    ok = asyncio.run(m.image_generate("sk", {"model": "MiniMax-H3-Image", "prompt": "cat",
                                             "size": "2720x1536", "n": 1}))
    assert ok["ok"] and ok["data"][0]["url"] == "https://img"
    assert cap["url"].endswith("/v1/images/generations")
    # size=宽x高 时不能带 aspect_ratio
    bad = asyncio.run(m.image_generate("sk", {"model": "MiniMax-H3-Image", "prompt": "cat",
                                              "size": "1024x1024", "aspect_ratio": "1:1"}))
    assert bad["ok"] is False and "aspect_ratio" in bad["error"]
    # n 超范围
    assert asyncio.run(m.image_generate("sk", {"model": "MiniMax-H3-Image", "prompt": "cat", "n": 11}))["ok"] is False
    # b64_json + stream
    assert asyncio.run(m.image_generate("sk", {"model": "MiniMax-H3-Image", "prompt": "cat",
                                               "response_format": "b64_json", "stream": True}))["ok"] is False


def test_image_edit_requires_images(monkeypatch):
    m = _load()
    _install(monkeypatch, m, {"data": [{"url": "https://edited"}]})
    bad = asyncio.run(m.image_edit("sk", {"model": "MiniMax-H3-Image", "prompt": "改", "images": []}))
    assert bad["ok"] is False and "images" in bad["error"]
    ok = asyncio.run(m.image_edit("sk", {"model": "MiniMax-H3-Image", "prompt": "改",
                                         "images": [{"image_url": "https://a"}]}))
    assert ok["ok"] and ok["data"][0]["url"] == "https://edited"


def test_image_context_ir_endpoint(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"prompt": "增强后的提示词"})
    out = asyncio.run(m.image_context_ir("sk", {"model": "MiniMax-H3-Image", "prompt": "cat"}))
    assert out["ok"] and out["raw"]["prompt"] == "增强后的提示词"
    assert cap["url"].endswith("/v1/h3_image_context_ir")


# ---------------- 语音 ----------------
def test_t2a_sync_endpoint(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"data": {"audio": "00ff", "status": 2},
                                    "extra_info": {"audio_length": 1000}, "trace_id": "tr"})
    out = asyncio.run(m.t2a_sync("sk", {"model": "speech-2.8-hd", "text": "你好",
                                        "voice_setting": {"voice_id": "male-qn-qingse"}}))
    assert out["ok"] and out["data"]["audio"] == "00ff" and out["trace_id"] == "tr"
    assert cap["url"].endswith("/v1/t2a_v2")
    assert asyncio.run(m.t2a_sync("sk", {"model": "speech-2.8-hd"}))["ok"] is False


def test_t2a_async_create_and_query(monkeypatch):
    m = _load()
    _install(monkeypatch, m, {"task_id": 95157322514444, "status": "Processing"})
    out = asyncio.run(m.t2a_async_create("sk", {"model": "speech-2.8-hd", "text": "x"}))
    assert out["ok"] and out["taskId"] == "95157322514444"
    _install(monkeypatch, m, {"task_id": 95157322514444, "status": "Success", "file_id": 95157322514496})
    q = asyncio.run(m.t2a_async_query("sk", "95157322514444"))
    assert q["ok"] and q["status"] == "Success" and q["file_id"] == 95157322514496


def test_speech_to_text_is_multipart_with_language_header(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"text": "你好"})
    out = asyncio.run(m.speech_to_text("sk", filename="a.mp3", content=b"ID3data",
                                       language="zh", model="asr-1.0"))
    assert out["ok"] and cap["has_files"] is True
    assert cap["headers"].get("language") == "zh"
    assert cap["url"].endswith("/v1/speech_to_text")
    assert cap["data"]["model"] == "asr-1.0"
    assert asyncio.run(m.speech_to_text("sk", filename="a.mp3", content=b""))["ok"] is False


def test_voice_endpoints(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"system_voice": [{"voice_id": "male-qn-qingse"}],
                                    "base_resp": {"status_code": 0}})
    out = asyncio.run(m.get_voice("sk", {"voice_type": "system"}))
    assert out["ok"] and out["system_voice"][0]["voice_id"] == "male-qn-qingse"
    assert cap["url"].endswith("/v1/get_voice")

    _install(monkeypatch, m, {"base_resp": {"status_code": 0}})
    dv = asyncio.run(m.delete_voice("sk", "v1", "voice_cloning"))
    assert dv["ok"]
    assert asyncio.run(m.delete_voice("sk", "", "voice_cloning"))["ok"] is False

    _install(monkeypatch, m, {"voice_id": "vd1"})
    vd = asyncio.run(m.voice_design("sk", {"prompt": "温柔女声", "preview_text": "你好"}))
    assert vd["ok"]
    assert asyncio.run(m.voice_design("sk", {"prompt": "x"}))["ok"] is False

    _install(monkeypatch, m, {"demo_audio": "https://x/demo.mp3"})
    vc = asyncio.run(m.voice_clone("sk", {"file_id": 123, "voice_id": "MyVoice01"}))
    assert vc["ok"]
    assert asyncio.run(m.voice_clone("sk", {"voice_id": "MyVoice01"}))["ok"] is False


# ---------------- 文件 ----------------
def test_file_upload_validates_purpose(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"file": {"file_id": 111, "filename": "a.png"}})
    ok = asyncio.run(m.file_upload("sk", "a.png", b"png-bytes", "image_generation_input"))
    assert ok["ok"] and ok["file"]["file_id"] == 111
    assert cap["has_files"] is True and cap["data"]["purpose"] == "image_generation_input"
    bad = asyncio.run(m.file_upload("sk", "a.png", b"x", "not_a_purpose"))
    assert bad["ok"] is False and "purpose" in bad["error"]


def test_file_list_retrieve_delete(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"files": [{"file_id": 1}]})
    out = asyncio.run(m.file_list("sk", purpose="video_generation_input"))
    assert out["ok"] and out["files"][0]["file_id"] == 1
    assert cap["params"]["purpose"] == "video_generation_input"

    _install(monkeypatch, m, {"file": {"file_id": 1, "download_url": "https://dl"}})
    r = asyncio.run(m.file_retrieve("sk", "1"))
    assert r["ok"] and r["file"]["download_url"] == "https://dl"

    _install(monkeypatch, m, {"file_id": 1, "base_resp": {"status_code": 0}})
    d = asyncio.run(m.file_delete("sk", "1", "t2a_async_input"))
    assert d["ok"]
    assert asyncio.run(m.file_delete("sk", "1", ""))["ok"] is False


def test_file_content_returns_bytes(monkeypatch):
    m = _load()

    class _C:
        def __init__(self, **kw): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False

        async def get(self, url, headers=None, params=None):
            assert url.endswith("/v1/files/retrieve_content")
            assert params == {"file_id": "77"}
            return _Resp(b"bin", 200, "application/octet-stream")

    monkeypatch.setattr(m.httpx, "AsyncClient", lambda **kw: _C())
    code, content, ctype = asyncio.run(m.file_content("sk", "77"))
    assert code == 200 and content == b"bin" and ctype == "application/octet-stream"
    code2, _, _ = asyncio.run(m.file_content("sk", ""))
    assert code2 == 400


# ---------------- Admin ----------------
def test_admin_balance_and_keys(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"available_amount": "152.35", "currency": "CNY"})
    out = asyncio.run(m.admin_balance("admin-key"))
    assert out["ok"] and out["balance"]["available_amount"] == "152.35"
    assert cap["url"].endswith("/v1/admin/balance")

    _install(monkeypatch, m, {"data": [{"api_key_id": "k1", "redacted_value": "sk-***"}]})
    ks = asyncio.run(m.admin_api_keys("admin-key"))
    assert ks["ok"]

    _install(monkeypatch, m, {"api_key_id": "k1"})
    cr = asyncio.run(m.admin_api_key_create("admin-key", {"name": "n1"}))
    assert cr["ok"]
    assert asyncio.run(m.admin_api_key_get("admin-key", ""))["ok"] is False
    assert asyncio.run(m.admin_api_key_update("admin-key", "k1", {"name": "n2"}))["ok"]
    assert asyncio.run(m.admin_api_key_delete("admin-key", "k1"))["ok"]


# ---------------- 错误信封 ----------------
def test_oai_and_base_resp_errors_are_surfaced(monkeypatch):
    m = _load()
    _install(monkeypatch, m, {"type": "error", "error": {"message": "invalid params (2013)"}}, )
    out = asyncio.run(m.video_query("sk", "t1"))
    assert out["ok"] is False and "invalid params" in out["error"]
    # 200 但 base_resp 非 0（如 invalid timezone_id）也算失败
    m._install if False else None
    _install(monkeypatch, m, {"base_resp": {"status_code": 1004, "status_msg": "login fail"}})
    out2 = asyncio.run(m.get_voice("sk", {"voice_type": "system"}))
    assert out2["ok"] is False and "login fail" in out2["error"]


# ---------------- 插件路由层（/api/plugins/minimax/media 等） ----------------
def _plugin_with_routes():
    """按 on_load 契约加载插件并捕获注册的路由与钩子。"""
    import importlib.util
    spec = importlib.util.spec_from_file_location("mm_media_plugin_rt", ROOT / "plugins" / "minimax" / "backend" / "plugin.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    routes, hooks = {}, {}

    def reg(method, path, handler):
        routes[f"{method} {path}"] = handler

    mod.on_load({"register_route": reg, "auth": None, "config": {"apiKey": "sk-cfg", "site": "cn"},
                 "register_provider": lambda pid, h: hooks.update(h)})
    return mod, routes, hooks


class _FakeReq:
    def __init__(self, body=None, raw=b"", ctype="application/json", query=None):
        self._body = body if body is not None else {}
        self._raw = raw
        self.headers = {"content-type": ctype}
        self.query_params = query or {}
        self.method = "POST"

    async def json(self):
        return self._body

    async def body(self):
        return self._raw


def _plugin_with_empty_key():
    import importlib.util
    spec = importlib.util.spec_from_file_location("mm_media_plugin_rt2", ROOT / "plugins" / "minimax" / "backend" / "plugin.py")
    m3 = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m3)
    routes3 = {}

    def reg3(method, path, handler):
        routes3[f"{method} {path}"] = handler

    m3.on_load({"register_route": reg3, "auth": None, "config": {"apiKey": ""},
                "register_provider": lambda pid, h: None})
    return routes3


def test_plugin_registers_media_routes_and_admin_guard():
    mod, routes, hooks = _plugin_with_routes()
    assert "POST /api/plugins/minimax/media" in routes
    assert "POST /api/plugins/minimax/upload" in routes
    assert "GET /api/plugins/minimax/media/file-content" in routes
    assert "count-tokens" in " ".join(routes)
    # 无 apiKey 配置时明确报错（不静默用 OAuth token）
    routes3 = _plugin_with_empty_key()
    out3 = asyncio.run(routes3["POST /api/plugins/minimax/media"](_FakeReq(body={"action": "get-voice"})))
    assert out3["ok"] is False and "API Key" in out3["error"]


def test_plugin_media_admin_action_needs_admin_key(monkeypatch):
    mod, routes, _ = _plugin_with_routes()
    out = asyncio.run(routes["POST /api/plugins/minimax/media"](_FakeReq(body={"action": "admin-balance"})))
    assert out["ok"] is False and "Admin Key" in out["error"]


def test_plugin_media_dispatch_forwards_action_and_strips_control_keys(monkeypatch):
    mod, routes, _ = _plugin_with_routes()
    seen = {}

    async def fake_dispatch(action, token, payload, site):
        seen.update({"action": action, "token": token, "payload": payload, "site": site})
        return {"ok": True}

    monkeypatch.setattr(mod.mm_media, "dispatch", fake_dispatch)
    asyncio.run(routes["POST /api/plugins/minimax/media"](
        _FakeReq(body={"action": "image-generate", "apiKey": "sk-x", "model": "MiniMax-H3-Image",
                       "prompt": "cat"})))
    assert seen["action"] == "image-generate" and seen["token"] == "sk-x"
    assert "apiKey" not in seen["payload"] and seen["payload"]["prompt"] == "cat"


def test_plugin_multipart_parser_handles_fields_and_files(monkeypatch):
    mod, routes, _ = _plugin_with_routes()
    # 用插件内嵌的解析器行为间接验证：构造 multipart 体调用 upload 路由
    raw = (b"--BOUND\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nMiniMax-H3-Image\r\n"
           b"--BOUND\r\nContent-Disposition: form-data; name=\"prompt\"\r\n\r\ncat\r\n"
           b"--BOUND\r\nContent-Disposition: form-data; name=\"image[]\"; filename=\"a.png\"\r\n"
           b"Content-Type: image/png\r\n\r\nPNGDATA\r\n--BOUND--\r\n")
    seen = {}

    async def fake_edit(token, *, fields, images, site):
        seen.update({"token": token, "fields": fields, "images": images})
        return {"ok": True}

    monkeypatch.setattr(mod.mm_media, "image_edit_multipart", fake_edit)
    out = asyncio.run(routes["POST /api/plugins/minimax/upload"](
        _FakeReq(raw=raw, ctype="multipart/form-data; boundary=BOUND", query={})))
    assert out["ok"] is True
    assert seen["fields"]["model"] == "MiniMax-H3-Image" and seen["fields"]["prompt"] == "cat"
    assert seen["images"][0][0] == "a.png" and seen["images"][0][1] == b"PNGDATA"


# ---------------- 旧版视频/图片、音乐、模板、Responses、账单 ----------------
def test_video_v1_create_and_query(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"task_id": "106916112212032", "base_resp": {"status_code": 0}})
    out = asyncio.run(m.video_v1_create("sk", {"model": "MiniMax-Hailuo-2.3", "prompt": "x",
                                               "duration": 6, "resolution": "1080P"}))
    assert out["ok"] and out["taskId"] == "106916112212032"
    assert cap["url"].endswith("/v1/video_generation")
    assert asyncio.run(m.video_v1_create("sk", {}))["ok"] is False

    cap2 = _install(monkeypatch, m, {"task_id": "t", "status": "Success", "file_id": "f1"})
    q = asyncio.run(m.video_v1_query("sk", "t"))
    assert q["ok"] and q["status"] == "Success" and q["file_id"] == "f1"
    assert cap2["params"] == {"task_id": "t"}
    assert cap2["url"].endswith("/v1/query/video_generation")


def test_image_v1_generate(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"data": {"image_urls": ["https://i"]},
                                    "metadata": {"success_count": "1"}, "id": "img1"})
    out = asyncio.run(m.image_v1_generate("sk", {"model": "image-01", "prompt": "cat"}))
    assert out["ok"] and out["data"]["image_urls"] == ["https://i"] and out["id"] == "img1"
    assert cap["url"].endswith("/v1/image_generation")
    assert asyncio.run(m.image_v1_generate("sk", {"model": "image-01"}))["ok"] is False


def test_music_and_lyrics_endpoints(monkeypatch):
    m = _load()
    _install(monkeypatch, m, {"data": {"audio": "4855"}, "base_resp": {"status_code": 0}})
    out = asyncio.run(m.music_generate("sk", {"model": "music-3.0", "prompt": "pop", "lyrics": "la"}))
    assert out["ok"]
    bad = asyncio.run(m.music_generate("sk", {"model": "music-cover", "prompt": "x"}))
    assert bad["ok"] is False and "audio_url" in bad["error"]

    _install(monkeypatch, m, {"lyrics": "[Verse] la"})
    lg = asyncio.run(m.lyrics_generate("sk", {"mode": "write_full_song", "prompt": "x"}))
    assert lg["ok"]
    assert asyncio.run(m.lyrics_generate("sk", {}))["ok"] is False

    _install(monkeypatch, m, {"cover_feature_id": "cf1"})
    cp = asyncio.run(m.music_cover_preprocess("sk", {"audio_url": "https://a.mp3"}))
    assert cp["ok"] and cp["raw"]["cover_feature_id"] == "cf1"
    assert asyncio.run(m.music_cover_preprocess("sk", {}))["ok"] is False


def test_video_template_endpoints(monkeypatch):
    m = _load()
    _install(monkeypatch, m, {"task_id": "tt1"})
    out = asyncio.run(m.video_template_create("sk", {"template_id": "T1"}))
    assert out["ok"] and out["taskId"] == "tt1"
    assert asyncio.run(m.video_template_create("sk", {}))["ok"] is False
    _install(monkeypatch, m, {"task_id": "tt1", "status": "Success"})
    q = asyncio.run(m.video_template_query("sk", "tt1"))
    assert q["ok"]


def test_responses_and_input_tokens(monkeypatch):
    m = _load()
    _install(monkeypatch, m, {"id": "resp_1", "output": []})
    out = asyncio.run(m.responses_create("sk", {"model": "MiniMax-M4", "input": "hi"}))
    assert out["ok"]
    assert asyncio.run(m.responses_create("sk", {"model": "MiniMax-M4"}))["ok"] is False
    _install(monkeypatch, m, {"object": "response.input_tokens", "input_tokens": 12})
    t = asyncio.run(m.responses_input_tokens("sk", {"model": "MiniMax-M4", "input": "hi"}))
    assert t["ok"] and t["raw"]["input_tokens"] == 12


def test_admin_billing_costs_requires_start_time(monkeypatch):
    m = _load()
    assert asyncio.run(m.admin_billing_costs("adm", {}))["ok"] is False
    cap = _install(monkeypatch, m, {"data": [{"start_time": 1, "results": []}]})
    out = asyncio.run(m.admin_billing_costs("adm", {"start_time": 1, "bucket_width": "1d",
                                                    "group_by": ["fee_id"]}))
    assert out["ok"] and cap["url"].endswith("/v1/admin/billing/costs")
    assert cap["params"]["group_by"] == ["fee_id"]
    assert cap["params"]["bucket_width"] == "1d"


def test_dispatch_routes_new_actions(monkeypatch):
    m = _load()
    _install(monkeypatch, m, {"task_id": "a"})
    assert asyncio.run(m.dispatch("video-v1-create", "sk", {"model": "MiniMax-Hailuo-2.3", "prompt": "x"}))["ok"]
    _install(monkeypatch, m, {"lyrics": "l"})
    assert asyncio.run(m.dispatch("lyrics-generate", "sk", {"mode": "write_full_song"}))["ok"]
    assert asyncio.run(m.dispatch("nope", "sk", {}))["ok"] is False


def test_models_list_openai_and_anthropic(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"object": "list", "data": [{"id": "MiniMax-M4"}]})
    out = asyncio.run(m.models_list("sk"))
    assert out["ok"] and out["models"][0]["id"] == "MiniMax-M4"
    assert cap["url"].endswith("/v1/models")
    cap2 = _install(monkeypatch, m, {"data": [{"id": "MiniMax-M4"}]})
    out2 = asyncio.run(m.models_list("sk", style="anthropic", limit=5))
    assert out2["ok"] and cap2["url"].endswith("/anthropic/v1/models")
    assert cap2["params"] == {"limit": 5}
    assert asyncio.run(m.dispatch("models-list", "sk", {}))["ok"]


def test_model_get(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"id": "MiniMax-M4"})
    out = asyncio.run(m.model_get("sk", "MiniMax-M4"))
    assert out["ok"] and cap["url"].endswith("/v1/models/MiniMax-M4")
    assert asyncio.run(m.model_get("sk", ""))["ok"] is False


def test_text_chat_v2(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"choices": [{"message": {"content": "hi"}}]})
    out = asyncio.run(m.text_chat_v2("sk", {"model": "MiniMax-M4", "messages": [{"role": "user", "content": "hi"}]}))
    assert out["ok"] and cap["url"].endswith("/v1/text/chatcompletion_v2")
    assert asyncio.run(m.text_chat_v2("sk", {"model": "MiniMax-M4"}))["ok"] is False
    assert asyncio.run(m.text_chat_v2("sk", {"messages": []}))["ok"] is False


def test_t2a_websocket_collects_segments(monkeypatch):
    """用假的 websockets 模块验证 task_start → task_continue → task_finish 流程。"""
    m = _load()
    sent = []

    class _WS:
        def __init__(self): self.n = 0
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def send(self, x): sent.append(x)
        async def recv(self):
            self.n += 1
            if self.n == 1:
                return '{"event":"task_started"}'
            if self.n == 2:
                return '{"data":{"audio":"aa"}}'
            if self.n == 3:
                return '{"data":{"audio":"bb"},"is_final":true}'
            return '{}'

    class _WMod:
        @staticmethod
        def connect(*a, **k): return _WS()

    monkeypatch.setitem(sys.modules, "websockets", _WMod)
    out = asyncio.run(m.t2a_websocket("sk", {"text": "你好", "voice_setting": {"voice_id": "v"}}))
    assert out["ok"] and out["audioHex"] == "aabb" and out["bytes"] == 2 and out["segments"] == 2
    assert '"task_start"' in sent[0] and '"task_continue"' in sent[1]
    assert asyncio.run(m.t2a_websocket("sk", {"voice_setting": {}}))["ok"] is False


def test_t2a_websocket_bidi_exists():
    m = _load()
    assert hasattr(m, "t2a_websocket_bidi")
    assert asyncio.run(m.t2a_websocket_bidi("sk", {}))["ok"] is False


def test_image_stream_returns_sse(monkeypatch):
    m = _load()
    _install(monkeypatch, m, {"sse": "data: {\"type\":\"image_generation.completed\"}\n\n"},
             )
    out = asyncio.run(m.image_generate("sk", {"model": "MiniMax-H3-Image", "prompt": "cat", "stream": True}))
    assert out["ok"] and out.get("stream") is True and "completed" in out["sse"]
    out2 = asyncio.run(m.image_edit("sk", {"model": "MiniMax-H3-Image", "prompt": "cat",
                                           "images": [{"image_url": "u"}], "stream": True}))
    assert out2["ok"] and out2.get("stream") is True


def test_official_openai_and_anthropic_endpoints(monkeypatch):
    m = _load()
    cap = _install(monkeypatch, m, {"choices": [{"message": {"content": "hi"}}]})
    out = asyncio.run(m.chat_openai("sk", {"model": "MiniMax-M4", "messages": [{"role": "user", "content": "x"}]}))
    assert out["ok"] and cap["url"].endswith("/v1/chat/completions")
    cap2 = _install(monkeypatch, m, {"content": [{"type": "text", "text": "hi"}],
                                     "usage": {"input_tokens": 5, "output_tokens": 2}})
    out2 = asyncio.run(m.chat_anthropic("sk", {"model": "MiniMax-M4", "messages": [{"role": "user", "content": "x"}]}))
    assert out2["ok"] and out2["usage"]["input_tokens"] == 5
    assert cap2["url"].endswith("/anthropic/v1/messages")
    _install(monkeypatch, m, {"input_tokens": 12})
    out3 = asyncio.run(m.chat_anthropic_count_tokens("sk", {"model": "MiniMax-M4", "messages": []}))
    assert out3["ok"] and out3["input_tokens"] == 12


# ---------------- 2026-12-30 官方文档更新后的参数校验 ----------------

def test_video_create_validates_model_tier_resolution_duration(monkeypatch):
    """官方《创建视频生成任务》分档：H3 才支持 2K，H3-Max 5~15 秒，其余 4~15。"""
    m = _load()
    import asyncio as _a
    base = {"content": [{"type": "text", "text": "cat"}], "ratio": "16:9"}
    # 缺 resolution / duration 必填
    assert _a.run(m.video_create("sk", {"model": "MiniMax-H3", **base}))["ok"] is False
    assert _a.run(m.video_create("sk", {"model": "MiniMax-H3", "resolution": "768P", **base}))["ok"] is False
    # H3-Highspeed 不支持 2K
    bad = _a.run(m.video_create("sk", {"model": "MiniMax-H3-Highspeed", "resolution": "2K",
                                       "duration": 5, **base}))
    assert bad["ok"] is False and "resolution" in bad["error"]
    # H3-Max 不支持 4 秒
    bad2 = _a.run(m.video_create("sk", {"model": "MiniMax-H3-Max", "resolution": "768P",
                                        "duration": 4, **base}))
    assert bad2["ok"] is False and "duration" in bad2["error"]
    # 未知模型
    assert _a.run(m.video_create("sk", {"model": "MiniMax-H3-Pro", "resolution": "768P",
                                        "duration": 5, **base}))["ok"] is False
    # 文生视频必须给非 adaptive 的 ratio
    bad3 = _a.run(m.video_create("sk", {"model": "MiniMax-H3", "resolution": "768P",
                                        "duration": 5, "content": [{"type": "text", "text": "cat"}]}))
    assert bad3["ok"] is False and "ratio" in bad3["error"]
    # extra 只有 H3-Max 支持，且只认 prompt_expansion_mode
    bad4 = _a.run(m.video_create("sk", {"model": "MiniMax-H3", "resolution": "768P", "duration": 5,
                                        "ratio": "16:9", "extra": {"prompt_expansion_mode": "balanced"},
                                        "content": [{"type": "text", "text": "cat"}]}))
    assert bad4["ok"] is False and "extra" in bad4["error"]
    bad5 = _a.run(m.video_create("sk", {"model": "MiniMax-H3-Max", "resolution": "768P", "duration": 5,
                                        "ratio": "16:9", "extra": {"bogus": 1},
                                        "content": [{"type": "text", "text": "cat"}]}))
    assert bad5["ok"] is False
    bad6 = _a.run(m.video_create("sk", {"model": "MiniMax-H3", "resolution": "768P", "duration": 5,
                                        "ratio": "16:9", "generate_audio": "yes",
                                        "content": [{"type": "text", "text": "cat"}]}))
    assert bad6["ok"] is False and "generate_audio" in bad6["error"]
    # 新文档的 H3-Max 合法用例
    _install(monkeypatch, m, {"task_id": "t1"})
    ok = _a.run(m.video_create("sk", {"model": "MiniMax-H3-Max", "resolution": "768P", "duration": 5,
                                      "ratio": "16:9", "generate_audio": False,
                                      "content": [{"type": "text", "text": "cat"}]}))
    assert ok["ok"] is True


def test_image_generate_validates_new_doc_fields(monkeypatch):
    m = _load()
    _install(monkeypatch, m, {"data": [{"url": "https://img"}]})
    base = {"model": "MiniMax-H3-Image", "prompt": "cat"}
    # 未知模型
    assert asyncio.run(m.image_generate("sk", {**base, "model": "MiniMax-H3-Image-Pro"}))["ok"] is False
    # output_format 枚举
    assert asyncio.run(m.image_generate("sk", {**base, "output_format": "gif"}))["ok"] is False
    # output_compression 范围
    assert asyncio.run(m.image_generate("sk", {**base, "output_compression": 101}))["ok"] is False
    # aigc_watermark 类型
    assert asyncio.run(m.image_generate("sk", {**base, "aigc_watermark": "yes"}))["ok"] is False
    # stream 仅支持 url
    assert asyncio.run(m.image_generate("sk", {**base, "stream": True,
                                               "response_format": "b64_json"}))["ok"] is False
    # area 枚举
    assert asyncio.run(m.image_generate("sk", {**base, "area": "8K"}))["ok"] is False
    # 合法组合
    ok = asyncio.run(m.image_generate("sk", {**base, "area": "4K", "output_format": "webp"}))
    assert ok["ok"] is True


def test_t2a_sync_validates_model_and_text_length(monkeypatch):
    m = _load()
    _install(monkeypatch, m, {"data": {"audio": "00ff"}})
    assert asyncio.run(m.t2a_sync("sk", {"model": "speech-unknown", "text": "hi"}))["ok"] is False
    long_text = "字" * 10000
    bad = asyncio.run(m.t2a_sync("sk", {"model": "speech-2.8-hd", "text": long_text}))
    assert bad["ok"] is False and "10000" in bad["error"]
    ok = asyncio.run(m.t2a_sync("sk", {"model": "speech-2.8-hd", "text": "你好"}))
    assert ok["ok"] is True
