"""模型网关转发核心：OpenAI/Anthropic 兼容、虚拟 Key 鉴权、账号轮换与日志记录。"""
from __future__ import annotations
import json, time, uuid, asyncio
from typing import Any
import httpx
from fastapi import Request
from fastapi.responses import JSONResponse, StreamingResponse
from .db import db
from .config import settings
from .platform_state import find_virtual_key, get_platform
from . import workbuddy_direct, trae_direct

class RelayError(Exception):
    def __init__(self, status: int, message: str, code: str = "relay_error"):
        super().__init__(message)
        self.status, self.message, self.code = status, message, code

def verify_virtual_key(key: str) -> dict | None:
    if not key:
        return None
    return find_virtual_key(key)

def log_request(key_id, provider, model, status, latency_ms, input_tokens=0, output_tokens=0, path="", error=None, owner=None, credit=0.0):
    try:
        db.execute(
            "INSERT INTO requests (key_id,provider,model,status,latency_ms,input_tokens,output_tokens,path,error,owner,credit,created_at) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
            (key_id, provider, model, status, latency_ms, input_tokens, output_tokens, path,
             (error or "")[:1000], owner, credit, time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())),
        )
    except Exception:
        pass

async def relay_chat(request: Request, path: str) -> Any:
    """OpenAI 兼容聊天转发：虚拟 Key 鉴权 → 解析模型绑定 → 平台直连/上游转发 → 记录请求。"""
    auth = request.headers.get("authorization", "") or request.headers.get("x-api-key", "")
    key = auth[7:].strip() if auth.lower().startswith("bearer ") else auth.strip()
    vkey = verify_virtual_key(key)
    if not vkey:
        raise RelayError(401, "虚拟 Key 无效或已冻结", "invalid_api_key")
    try:
        body = await request.json()
    except Exception:
        raise RelayError(400, "请求体必须是合法 JSON", "invalid_json")
    model = str(body.get("model") or "").strip()
    if not model:
        raise RelayError(400, "缺少 model 字段", "missing_model")
    started = time.monotonic()
    if model.startswith("auto-"):
        candidates = _auto_candidates(model)
        if not candidates:
            raise RelayError(404, f"自动模式无可用候选: {model}", "model_not_found")
        last_err: RelayError | None = None
        for entry in candidates:
            try:
                return await _dispatch_entry(request, vkey, entry, model, body, path, started)
            except RelayError as exc:
                last_err = exc
                continue
        if last_err:
            raise last_err
        raise RelayError(502, "自动模式没有可用上游", "upstream_error")
    entry = _load_catalog().get(model)
    if not entry:
        raise RelayError(404, f"模型不存在或未暴露: {model}", "model_not_found")
    return await _dispatch_entry(request, vkey, entry, model, body, path, started)


async def _dispatch_entry(request: Request, vkey: dict, entry: dict, model: str, body: dict, path: str, started: float) -> Any:
    platform = str(entry.get("platform") or "").lower()
    status = 200
    err = None
    streaming = bool(body.get("stream"))
    try:
        if platform == "workbuddy" and body.get("messages") is not None:
            return await _relay_workbuddy(request, vkey, entry, model, body, path, started)
        if platform == "trae" and body.get("messages") is not None:
            return await _relay_trae(request, vkey, entry, model, body, path, started)
        upstream = entry.get("upstream") or {}
        base_url = upstream.get("baseUrl") or "http://127.0.0.1:3100/v1"
        api_key = upstream.get("apiKey") or ""
        target = base_url.rstrip("/") + "/chat/completions"
        headers = {"content-type": "application/json", "accept": "text/event-stream" if streaming else "application/json"}
        if api_key:
            headers["authorization"] = f"Bearer {api_key}"
        timeout = httpx.Timeout(connect=15.0, read=settings.default_web_timeout_ms / 1000.0, write=30.0, pool=30.0)
        async with httpx.AsyncClient(timeout=timeout) as client:
            out_body = {**body, "model": entry.get("upstreamModel", model)}
            if streaming:
                req = client.build_request("POST", target, headers=headers, json=out_body)
                resp = await client.send(req, stream=True)
                status = resp.status_code
                if status >= 400:
                    err = (await resp.aread()).decode("utf-8", "replace")[:1000]
                    raise RelayError(status, err or f"上游 HTTP {status}", "upstream_error")
                async def gen():
                    try:
                        async for chunk in resp.aiter_raw():
                            yield chunk
                    finally:
                        await resp.aclose()
                        log_request(vkey.get("id"), platform, model, status, int((time.monotonic()-started)*1000), owner=vkey.get("owner"))
                return StreamingResponse(gen(), media_type="text/event-stream", headers={"cache-control": "no-cache"})
            resp = await client.post(target, headers=headers, json=out_body)
            status = resp.status_code
            text = resp.text
            if status >= 400:
                err = text[:1000]
                raise RelayError(status, err or f"上游 HTTP {status}", "upstream_error")
            j = resp.json()
            usage = j.get("usage") or {}
            log_request(vkey.get("id"), platform, model, status, int((time.monotonic()-started)*1000),
                        usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0), path, owner=vkey.get("owner"))
            return j
    except RelayError:
        log_request(vkey.get("id"), platform, model, status, int((time.monotonic()-started)*1000), path, error=err, owner=vkey.get("owner"))
        raise


def _auto_candidates(model: str) -> list[dict]:
    """自动模式候选：免费优先取 0 倍率，速度优先按费率升序，性能优先按费率降序；Trae 优先尝试。"""
    data = get_platform()
    models = data.get("models") or {}
    entries = models.get("entries", []) if isinstance(models, dict) else []
    cache = _load_catalog()
    cands: list[tuple[float, dict]] = []
    for e in entries:
        if not isinstance(e, dict) or not e.get("exposed") or not e.get("id"):
            continue
        bindings = e.get("bindings") or {}
        rates = [float(b.get("creditMultiplier") or 0) for p, b in bindings.items() if b.get("enabled", True) is not False]
        if not rates:
            continue
        rate = min(rates)
        if model == "auto-free" and rate != 0:
            continue
        for p in ("trae", "workbuddy"):
            if p in bindings and bindings[p].get("enabled", True) is not False:
                tag = "trae" if p == "trae" else "wb"
                ent = cache.get(f"{e['id']}-{tag}")
                if ent:
                    cands.append((rate, ent))
    if model == "auto-free":
        cands.sort(key=lambda x: x[0])
    elif model == "auto-speed":
        cands.sort(key=lambda x: x[0])
    elif model == "auto-performance":
        cands.sort(key=lambda x: -x[0])
    else:
        return []
    return [c for _, c in cands]


def _load_catalog() -> dict:
    data = get_platform()
    models = data.get("models") or {}
    entries = models.get("entries", []) if isinstance(models, dict) else (models if isinstance(models, list) else [])
    out: dict[str, dict] = {}
    for e in entries:
        if not isinstance(e, dict) or not e.get("exposed"):
            continue
        bid = e.get("id") or e.get("modelId")
        if not bid:
            continue
        bindings = e.get("bindings") or {}
        first = next(iter(bindings.values()), {}) if isinstance(bindings, dict) else {}
        up = first.get("upstream") or {}
        if not up.get("baseUrl"):
            for u in data.get("upstreams", []):
                if u.get("enabled", True) and u.get("baseUrl"):
                    up = {"baseUrl": u["baseUrl"], "apiKey": u.get("apiKey") or u.get("key") or ""}
                    break
        out[str(bid)] = {"id": bid, "platform": next(iter(bindings), "") if isinstance(bindings, dict) else "",
                         "upstreamModel": first.get("modelId") or bid, "upstream": up}
        for p, b in (bindings.items() if isinstance(bindings, dict) else []):
            tag = "wb" if p == "workbuddy" else ("trae" if p == "trae" else p)
            bup = b.get("upstream") or up
            if not bup.get("baseUrl"):
                for u in data.get("upstreams", []):
                    if u.get("enabled", True) and u.get("baseUrl"):
                        bup = {"baseUrl": u["baseUrl"], "apiKey": u.get("apiKey") or u.get("key") or ""}
                        break
            out[f"{bid}-{tag}"] = {"id": bid, "platform": p, "upstreamModel": b.get("modelId") or bid, "upstream": bup}
    return out


async def _relay_workbuddy(request: Request, vkey: dict, entry: dict, model: str, body: dict, path: str, started: float) -> Any:
    data = get_platform()
    accounts = [a for a in data.get("accounts", []) if str(a.get("platform") or "").lower() == "workbuddy"
                and a.get("enabled", True) and a.get("status") != "disabled"]
    accounts.sort(key=lambda a: (0 if a.get("healthy") else 1, a.get("priority") or 100))
    salt = workbuddy_direct.read_workbuddy_salt(settings.cred_dir, settings.data_dir)
    if not salt:
        raise RelayError(503, "WorkBuddy 设备盐缺失", "wb_salt_missing")
    model_id = entry.get("upstreamModel") or model
    last_err = "没有可用的 WorkBuddy 账号"
    for acc in accounts:
        found = workbuddy_direct.read_vault_document(settings.cred_dir, acc.get("accountId") or "")
        if not found:
            continue
        try:
            if body.get("stream"):
                async def gen():
                    try:
                        async for chunk in workbuddy_direct.chat_direct(found["doc"], salt, model_id, body):
                            if chunk:
                                yield f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n"
                        yield "data: [DONE]\n\n"
                    finally:
                        log_request(vkey.get("id"), "workbuddy", model, 200, int((time.monotonic()-started)*1000), owner=vkey.get("owner"), path=path)
                return StreamingResponse(gen(), media_type="text/event-stream", headers={"cache-control": "no-cache"})
            result, usage = await workbuddy_direct.chat_complete(found["doc"], salt, model_id, body, int(settings.default_web_timeout_ms))
            log_request(vkey.get("id"), "workbuddy", model, 200, int((time.monotonic()-started)*1000),
                        usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0), path, owner=vkey.get("owner"))
            return result
        except Exception as e:
            last_err = str(e)[:300]
            continue
    raise RelayError(502, f"WorkBuddy 直连失败：{last_err}", "upstream_error")


async def _relay_trae(request: Request, vkey: dict, entry: dict, model: str, body: dict, path: str, started: float) -> Any:
    data = get_platform()
    accounts = [a for a in data.get("accounts", []) if str(a.get("platform") or "").lower() == "trae"
                and a.get("enabled", True) and a.get("status") != "disabled"]
    accounts.sort(key=lambda a: (0 if a.get("healthy") else 1, a.get("priority") or 100))
    creds = {str(c.get("userId")): c for c in trae_direct.read_credentials(settings.cred_dir)}
    model_id = entry.get("upstreamModel") or model
    last_err = "没有可用的 Trae 账号"
    streaming = bool(body.get("stream"))
    for acc in accounts:
        cred = creds.get(str(acc.get("accountId") or ""))
        if not cred:
            continue
        try:
            res = await trae_direct.chat_direct(cred, model_id, body, int(settings.default_web_timeout_ms))
            usage = res.get("usage") or {}
            message = {"role": "assistant", "content": res.get("content") or ""}
            if res.get("reasoning"):
                message["reasoning_content"] = res["reasoning"]
            if res.get("toolCalls"):
                message["tool_calls"] = res["toolCalls"]
            finish = "tool_calls" if res.get("toolCalls") else (res.get("finishReason") or "stop")
            cid = f"chatcmpl-trae-{uuid.uuid4().hex}"
            now = int(time.time())
            prompt_tokens = int(usage.get("input") or 0)
            completion_tokens = int(usage.get("output") or 0)
            usage_out = {"prompt_tokens": prompt_tokens, "completion_tokens": completion_tokens,
                         "total_tokens": prompt_tokens + completion_tokens,
                         "prompt_tokens_details": {"cached_tokens": int(usage.get("cacheRead") or 0)}}
            if streaming:
                async def gen():
                    try:
                        yield f"data: {json.dumps({'id': cid, 'object': 'chat.completion.chunk', 'created': now, 'model': model, 'choices': [{'index': 0, 'delta': {'role': 'assistant', 'content': message['content']}, 'finish_reason': None}]}, ensure_ascii=False)}\n\n"
                        yield f"data: {json.dumps({'id': cid, 'object': 'chat.completion.chunk', 'created': now, 'model': model, 'choices': [{'index': 0, 'delta': {}, 'finish_reason': finish}], 'usage': usage_out}, ensure_ascii=False)}\n\n"
                        yield "data: [DONE]\n\n"
                    finally:
                        log_request(vkey.get("id"), "trae", model, 200, int((time.monotonic()-started)*1000), prompt_tokens, completion_tokens, path, owner=vkey.get("owner"))
                return StreamingResponse(gen(), media_type="text/event-stream", headers={"cache-control": "no-cache"})
            result = {"id": cid, "object": "chat.completion", "created": now, "model": model,
                      "choices": [{"index": 0, "message": message, "finish_reason": finish}], "usage": usage_out}
            log_request(vkey.get("id"), "trae", model, 200, int((time.monotonic()-started)*1000), prompt_tokens, completion_tokens, path, owner=vkey.get("owner"))
            return result
        except Exception as e:
            last_err = str(e)[:300]
            continue
    raise RelayError(502, f"Trae 直连失败：{last_err}", "upstream_error")
