"""模型网关路由：/models、/chat/completions、/responses、/messages、/search、/web_search、/audio 等。"""
from __future__ import annotations

from fastapi import APIRouter, Request, Response
import json

from fastapi.responses import StreamingResponse

from ..api_deps import _json, _set_cors
from ..config import settings
from ..platform_state import get_platform, find_virtual_key
from ..gateway import RelayError, relay_chat, auto_library, _auto_candidates, _load_catalog, _platform_tag
from .. import provider_hub
from ..model_catalog import (
    EFFORT_ORDER, DEFAULT_INPUT_MODALITIES, DEFAULT_OUTPUT_MODALITIES,
    _binding_modalities, _binding_capabilities, _entry_reasoning, _reasoning_fields, _model_item, _platform_models,
    model_item_sort_key, provider_rank_map,
)

router = APIRouter()


def _relay_identity(request: Request) -> dict:
    auth = request.headers.get("authorization", "") or request.headers.get("x-api-key", "")
    key = auth[7:].strip() if auth.lower().startswith("bearer ") else auth.strip()
    vkey = find_virtual_key(key)
    if not vkey:
        raise RelayError(401, "虚拟 Key 无效或已冻结", "invalid_api_key")
    return vkey


@router.get("/models")
@router.get("/v1/models")
async def relay_models(request: Request):
    _relay_identity(request)
    data = get_platform()
    settings = data.get("settings") or {}
    items: list[dict] = []
    entries = [e for e in _platform_models() if isinstance(e, dict)]
    if settings.get("autoModesEnabled", True) is not False:
        by_id = {e.get("id"): e for e in entries}
        for mid, mname, mid_mode in (("auto-free", "免费优先", "free"), ("auto-speed", "速度优先", "speed"), ("auto-performance", "性能优先", "performance")):
            auto_item = {"id": mid, "object": "model", "created": 1700000000, "owned_by": "Credit Atlas",
                         "name": mname, "display_name": mname, "auto": True, "autoMode": mid_mode, "available": True}
            # 自动档的思考档位：取候选模型（用户自定义库或默认）共同支持的档位
            try:
                from ..gateway import _auto_candidates
                cands = _auto_candidates(mid)
            except Exception:
                cands = []
            efforts: list[str] = []
            default_effort = None
            allow_off = True
            any_reason = False
            for c in cands:
                ent = by_id.get(c.get("id"))
                r = _entry_reasoning(ent or {}, c.get("platform"))
                if not r or not r["supported"]:
                    allow_off = False
                    continue
                any_reason = True
                for e in r["efforts"]:
                    if e not in efforts:
                        efforts.append(e)
                if default_effort is None and r["defaultEffort"]:
                    default_effort = r["defaultEffort"]
                allow_off = allow_off and bool(r["allowOff"])
            if any_reason and efforts:
                efforts = sorted(efforts, key=lambda x: (EFFORT_ORDER.index(x) if x in EFFORT_ORDER else 99, x))
                labels = {"low": "低", "medium": "中", "high": "高", "xhigh": "超高", "max": "最大"}
                auto_item["reasoning"] = {"supported": True, "efforts": [{"id": e, "label": labels.get(e, e)} for e in efforts],
                                          "default_effort": default_effort, "allow_off": allow_off}
                auto_item["reasoning_effort"] = {"supported": True, "efforts": efforts,
                                                 "default": default_effort, "allow_off": allow_off}
            # 自动档能力取自候选模型：任一候选支持识图/工具，即对自动档声明可用
            caps_tools = False
            caps_vision = False
            for c in cands:
                ent = by_id.get(c.get("id")) or {}
                bb = (ent.get("bindings") or {}).get(c.get("platform")) or {}
                inp = bb.get("input") if isinstance(bb.get("input"), list) and bb.get("input") else list(DEFAULT_INPUT_MODALITIES)
                if bb.get("tools") is not False:
                    caps_tools = True
                if "image" in inp:
                    caps_vision = True
            if cands:
                auto_item["input_modalities"] = list(DEFAULT_INPUT_MODALITIES)
                auto_item["input"] = list(DEFAULT_INPUT_MODALITIES)
                auto_item["output_modalities"] = list(DEFAULT_OUTPUT_MODALITIES)
                auto_item["output"] = list(DEFAULT_OUTPUT_MODALITIES)
                auto_item["tools"] = caps_tools
                auto_item["supports_tools"] = caps_tools
                auto_item["capabilities"] = (["tools"] if caps_tools else []) + (["vision"] if caps_vision else [])
            items.append(auto_item)
    auto_items = [it for it in items if it.get("auto")]
    model_items = [it for it in items if not it.get("auto")]
    for e in entries:
        if not e.get("exposed"):
            continue
        bindings = e.get("bindings") or {}
        for p in bindings:
            if not isinstance(bindings.get(p), dict) or bindings[p].get("enabled", True) is False:
                continue
            tag = _platform_tag(p)
            model_items.append(_model_item(e, p, tag))
    # 稳定排序：上游供应商顺序 → 模型名称 a-z → 模型版本；自动档固定排在最前
    rank = provider_rank_map(data)
    model_items.sort(key=lambda it: model_item_sort_key(it, rank))
    return {"object": "list", "data": auto_items + model_items}


@router.post("/chat/completions")
@router.post("/v1/chat/completions")
@router.post("/responses")
@router.post("/v1/responses")
@router.post("/messages")
@router.post("/v1/messages")
@router.post("/messages/count_tokens")
@router.post("/v1/messages/count_tokens")
@router.post("/search")
@router.post("/v1/search")
@router.get("/search")
@router.get("/v1/search")
@router.post("/web_search")
@router.post("/v1/web_search")
@router.get("/web_search")
@router.get("/v1/web_search")
@router.post("/audio/speech")
@router.post("/v1/audio/speech")
@router.post("/audio/transcriptions")
@router.post("/v1/audio/transcriptions")
async def relay_dispatch(request: Request):
    path = request.url.path
    if path.endswith("/search") or path.endswith("/web_search"):
        return await _relay_search(request)
    if path.endswith("/messages"):
        return await _relay_anthropic_messages(request)
    if path.endswith("/messages/count_tokens"):
        return await _relay_anthropic_count_tokens(request)
    if path.endswith("/responses"):
        return await _relay_responses(request)
    if path.endswith("/audio/speech"):
        return await _relay_audio_speech(request)
    if path.endswith("/audio/transcriptions"):
        return await _relay_audio_transcriptions(request)
    return await relay_chat(request, path)


def _relay_vkey(request: Request) -> dict:
    auth = request.headers.get("authorization", "") or request.headers.get("x-api-key", "")
    key = auth[7:].strip() if auth.lower().startswith("bearer ") else auth.strip()
    vkey = find_virtual_key(key)
    if not vkey:
        raise RelayError(401, "虚拟 Key 无效或已冻结", "invalid_api_key")
    return vkey


async def _relay_anthropic_messages(request: Request) -> Any:
    """Anthropic Messages API：请求转 OpenAI 形状后复用 gateway 的路由/轮换，响应再转回 Anthropic。

    错误响应按 Anthropic 形状 {"type":"error","error":{...}} 返回。
    """
    from .. import protocols as _protocols
    try:
        raw = await request.json()
    except Exception:
        raise RelayError(400, "请求体必须是合法 JSON", "invalid_json")
    if not isinstance(raw, dict) or not str(raw.get("model") or "").strip():
        raise RelayError(400, "缺少 model 字段", "missing_model")
    chat_body = _protocols.anthropic_to_openai_request(raw)
    stream = bool(raw.get("stream")) and not raw.get("_no_stream")
    chat_body["stream"] = stream
    try:
        resp = await relay_chat(request, request.url.path, body=chat_body)
    except RelayError as exc:
        out = _json(_protocols.anthropic_error(exc.status, exc.message), exc.status)
        return _set_cors(out, request)
    if stream and isinstance(resp, StreamingResponse):
        model = str(chat_body.get("model") or "")
        orig_iter = resp.body_iterator

        async def gen():
            writer = _protocols.AnthropicStreamWriter(model)
            buf = b""
            try:
                async for chunk in orig_iter:
                    if isinstance(chunk, str):
                        chunk = chunk.encode("utf-8")
                    buf += chunk
                    while b"\n" in buf:
                        line, buf = buf.split(b"\n", 1)
                        text = line.decode("utf-8", "replace").strip()
                        if not text.startswith("data:"):
                            continue
                        payload = text[5:].strip()
                        if not payload or payload == "[DONE]":
                            continue
                        try:
                            j = json.loads(payload)
                        except Exception:
                            continue
                        writer.push_chunk(j)
            except Exception:
                pass
            yield writer.finish()
        return StreamingResponse(gen(), media_type="text/event-stream",
                                 headers={"cache-control": "no-cache, no-transform",
                                          "connection": "keep-alive", "x-accel-buffering": "no"})
    if isinstance(resp, StreamingResponse):
        return resp
    msg = _protocols.openai_to_anthropic_message(resp if isinstance(resp, dict) else {}, chat_body.get("model"))
    return _json(msg)


async def _relay_anthropic_count_tokens(request: Request) -> Any:
    """Anthropic count_tokens：优先插件 count_tokens 钩子（官方接口），否则本地估算。"""
    from .. import protocols as _protocols
    _relay_vkey(request)
    try:
        body = await request.json()
    except Exception:
        raise RelayError(400, "请求体必须是合法 JSON", "invalid_json")
    model = str(body.get("model") or "").strip()
    entry = _load_catalog().get(model) if model else None
    if entry:
        platform = str(entry.get("platform") or "").lower()
        hook = provider_hub.get(platform) or {}
        fn = hook.get("count_tokens")
        if callable(fn):
            try:
                r = fn(body, entry)
                if hasattr(r, "__await__"):
                    r = await r
                if isinstance(r, dict) and r.get("input_tokens") is not None:
                    return {"input_tokens": int(r["input_tokens"])}
            except Exception:
                pass
    return {"input_tokens": _protocols.estimate_anthropic_tokens(body)}


async def _relay_responses(request: Request) -> Any:
    """OpenAI Responses API：请求转 Chat 后复用 gateway，响应转回 Responses 对象。"""
    from .. import protocols as _protocols
    try:
        raw = await request.json()
    except Exception:
        raise RelayError(400, "请求体必须是合法 JSON", "invalid_json")
    if not isinstance(raw, dict) or not str(raw.get("model") or "").strip():
        raise RelayError(400, "缺少 model 字段", "missing_model")
    want_stream = bool(raw.get("stream"))
    chat_body = _protocols.responses_request_to_chat(raw)
    try:
        resp = await relay_chat(request, request.url.path, body=chat_body)
    except RelayError as exc:
        raise
    if isinstance(resp, StreamingResponse):
        return resp
    out = _protocols.chat_completion_to_responses(resp if isinstance(resp, dict) else {}, raw.get("model"))
    if want_stream:
        return StreamingResponse(iter([_protocols.responses_sse_events(out).encode("utf-8")]),
                                 media_type="text/event-stream",
                                 headers={"cache-control": "no-cache, no-transform",
                                          "connection": "keep-alive", "x-accel-buffering": "no"})
    return _json(out)


async def _relay_audio_speech(request: Request) -> Any:
    """OpenAI /v1/audio/speech：经 音频队列服务 调度 TTS（默认夏一可声纹），返回音频字节。"""
    from .. import audio as _audio
    _relay_vkey(request)
    try:
        body = await request.json()
    except Exception:
        raise RelayError(400, "请求体必须是合法 JSON", "invalid_json")
    text = str(body.get("input") or body.get("text") or "").strip()
    if not text:
        raise RelayError(400, "缺少 input 文本", "invalid_request")
    try:
        res = await _audio.synthesize_speech(text, body.get("voice"), body.get("speed", body.get("duration_factor")))
    except _audio.AudioError as exc:
        raise RelayError(exc.status, exc.message, exc.code)
    return Response(content=res["audio"], media_type=res.get("content_type") or "audio/wav",
                    headers={"content-disposition": f'inline; filename={res.get("filename") or "speech.wav"}'})


async def _relay_audio_transcriptions(request: Request) -> Any:
    """OpenAI /v1/audio/transcriptions：multipart 或 JSON(base64) 音频 → ASR 文本。"""
    from .. import audio as _audio
    _relay_vkey(request)
    ctype = str(request.headers.get("content-type") or "")
    audio_bytes = b""
    filename = "audio.wav"
    language = "zh"
    if "multipart/form-data" in ctype:
        form = await request.form()
        f = form.get("file") or form.get("audio")
        if f is None:
            raise RelayError(400, "缺少 file 字段", "invalid_request")
        try:
            audio_bytes = await f.read()
        except Exception:
            audio_bytes = getattr(f, "file", None).read() if hasattr(f, "file") else b""
        filename = str(getattr(f, "filename", None) or "audio.wav")
        language = str(form.get("language") or "zh")
    else:
        try:
            body = await request.json()
        except Exception:
            raise RelayError(400, "请求体必须是合法 JSON", "invalid_json")
        b64 = body.get("audio_base64") or body.get("audio") or ""
        import base64 as _b64
        try:
            audio_bytes = _b64.b64decode(b64) if b64 else b""
        except Exception:
            audio_bytes = b""
        filename = str(body.get("filename") or "audio.wav")
        language = str(body.get("language") or "zh")
    if not audio_bytes:
        raise RelayError(400, "缺少音频数据", "invalid_request")
    try:
        res = await _audio.transcribe_audio(audio_bytes, filename, language)
    except _audio.AudioError as exc:
        raise RelayError(exc.status, exc.message, exc.code)
    return _json({"text": res.get("text") or "", "task_no": res.get("task_no")})


async def _relay_search(request: Request) -> Any:
    """虚拟 Key 联网搜索：/search、/web_search 与 /v1 别名。"""
    auth = request.headers.get("authorization", "") or request.headers.get("x-api-key", "")
    key = auth[7:].strip() if auth.lower().startswith("bearer ") else auth.strip()
    vkey = find_virtual_key(key)
    if not vkey:
        raise RelayError(401, "虚拟 Key 无效或已冻结", "invalid_api_key")
    data = get_platform()
    if (data.get("settings") or {}).get("webSearchEnabled") is False:
        raise RelayError(403, "联网搜索未启用", "web_search_disabled")
    body = {}
    if request.method == "POST":
        try: body = await request.json()
        except Exception: body = {}
    query = str(body.get("query") or body.get("q") or request.query_params.get("query") or request.query_params.get("q") or "").strip()
    if not query:
        raise RelayError(400, "缺少 query 参数", "missing_query")
    last = "没有可用的搜索账号"
    for _hook in provider_hub.all().values():
        fn = _hook.get("search")
        if callable(fn):
            try:
                r = await fn(query, int(body.get("max_results") or body.get("limit") or 10), bool(body.get("agentic")))
            except Exception as exc:
                last = str(exc)[:160]
                continue
            if isinstance(r, dict) and r.get("ok"):
                return r
            last = (r or {}).get("error") or last
    return _json({"error": {"message": "服务暂时不可用，请稍后重试", "type": "server_error", "code": "upstream_unavailable"}}, 502)

