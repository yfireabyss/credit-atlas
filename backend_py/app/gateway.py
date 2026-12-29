"""模型网关转发核心：OpenAI/Anthropic 兼容、虚拟 Key 鉴权、账号轮换与日志记录。"""
from __future__ import annotations
import json, time, uuid, asyncio, os, queue, threading
from typing import Any
import httpx
from fastapi import Request
from fastapi.responses import JSONResponse, StreamingResponse
from .db import db
from .config import settings
from .platform_state import find_virtual_key, get_platform
from . import trae_direct, provider_hub

_ACCOUNT_COOLDOWN: dict[str, float] = {}
_ACCOUNT_COOLDOWN_UNTIL_FILE = None


def _platform_tag(platform: str) -> str:
    """平台模型 ID 后缀标签：优先取供应商插件注册的 tag，trae 兜底。"""
    p = str(platform or "")
    tag = provider_hub.tag_of(p, None)
    if tag:
        return str(tag)
    if p == "trae":
        return "trae"
    return p


def _cool_file():
    import os
    return os.path.join(settings.data_dir, "account-cooldown.json")


def _load_cool(_=None):
    # 冷却状态持久化，容器重启后不会立刻再打到刚被限流的账号
    if _ACCOUNT_COOLDOWN:
        return
    try:
        raw = json.load(open(_cool_file(), encoding="utf-8"))
        if isinstance(raw, dict):
            for k, v in raw.items():
                if isinstance(v, (int, float)) and v > time.time():
                    _ACCOUNT_COOLDOWN[str(k)] = float(v)
    except Exception:
        pass


def _save_cool():
    try:
        import os
        now = time.time()
        data = {k: v for k, v in _ACCOUNT_COOLDOWN.items() if v > now}
        _ACCOUNT_COOLDOWN.clear()
        _ACCOUNT_COOLDOWN.update(data)
        os.makedirs(settings.data_dir, exist_ok=True)
        json.dump(data, open(_cool_file(), "w", encoding="utf-8"))
    except Exception:
        pass


def _cooling(acc_id: str) -> bool:
    _load_cool()
    return _ACCOUNT_COOLDOWN.get(str(acc_id), 0) > time.time()


def _mark_cooldown(acc_id: str, seconds: float) -> None:
    _load_cool()
    _ACCOUNT_COOLDOWN[str(acc_id)] = time.time() + seconds
    _save_cool()


def _parse_reset_ms(message: str) -> float | None:
    """从上游 429 文案解析“重置于 2026-12-30 14:13:53 UTC+8”，对齐冷却时间。"""
    import re, datetime
    m = re.search(r"(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?", str(message or ""))
    if not m:
        return None
    try:
        y, mo, d, h, mi = (int(x) for x in m.groups()[:5])
        sec = int(m.group(6) or 0)
        # 上游显示 UTC+8
        dt = datetime.datetime(y, mo, d, h, mi, sec, tzinfo=datetime.timezone(datetime.timedelta(hours=8)))
        delta = dt.timestamp() - time.time()
        if 0 < delta < 7 * 86400:
            return min(delta + 30, 6 * 3600)
    except Exception:
        return None
    return None


def _cooldown_for(msg: str, default_429: float, default_other: float) -> float:
    if "429" in msg or "频率" in msg or "限流" in msg:
        parsed = _parse_reset_ms(msg)
        if parsed:
            return parsed
        return default_429
    if "401" in msg or "403" in msg or "invalid" in msg:
        return default_429
    return default_other


def _stream_timeout_ms() -> int:
    """上游读超时（空闲超时）：取平台设置 webUpstreamTimeoutMs，默认 300000（5 分钟），避免长思考被 45 秒掐断。"""
    try:
        v = int((get_platform().get("settings") or {}).get("webUpstreamTimeoutMs") or 0)
        if v > 0:
            return max(5000, min(900000, v))
    except Exception:
        pass
    return max(30000, int(settings.default_web_timeout_ms or 300000))


def _order_accounts(accounts: list[dict]) -> list[dict]:
    """可用账号排序：未冷却优先 → 健康优先 → 优先级；全部在冷却时仍按冷却最早结束的先试，避免全站 502。"""
    def key(a):
        cid = str(a.get("id") or a.get("accountId"))
        cool_until = _ACCOUNT_COOLDOWN.get(cid, 0)
        cooling = 1 if cool_until > time.time() else 0
        return (cooling, cool_until, 0 if a.get("healthy") else 1, a.get("priority") or 100)
    return sorted(accounts, key=key)


def _public_upstream_error(last_err: str) -> tuple[int, str, str]:
    """对外错误不暴露具体后台供应商与上游原文，只给中性提示（细节只写服务端日志/请求表）。"""
    msg = str(last_err or "")
    if "429" in msg or "频率" in msg or "限流" in msg:
        return 429, "请求过于频繁，请稍后重试", "rate_limited"
    if "401" in msg or "403" in msg or "invalid" in msg:
        return 503, "服务暂时不可用，请稍后重试", "upstream_unavailable"
    if "timeout" in msg.lower() or "timed out" in msg.lower():
        return 504, "请求超时，请稍后重试", "upstream_timeout"
    return 502, "服务暂时不可用，请稍后重试", "upstream_error"


class RelayError(Exception):
    def __init__(self, status: int, message: str, code: str = "relay_error"):
        super().__init__(message)
        self.status, self.message, self.code = status, message, code

def verify_virtual_key(key: str) -> dict | None:
    if not key:
        return None
    return find_virtual_key(key)

# 请求日志异步队列：高并发下不能把 MySQL 写入放在事件循环里同步执行
_LOG_Q: "queue.Queue[tuple]" = queue.Queue(maxsize=20000)
_LOG_WORKER: threading.Thread | None = None
_LOG_LOCK = threading.Lock()


def _write_request_log(row: tuple) -> None:
    try:
        db.execute(
            "INSERT INTO requests (key_id,provider,model,status,latency_ms,input_tokens,output_tokens,path,error,owner,credit,created_at) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)", row,
        )
    except Exception:
        pass


def _log_worker_loop() -> None:
    while True:
        row = _LOG_Q.get()
        try:
            if row is None:
                return
            _write_request_log(row)
        finally:
            _LOG_Q.task_done()


def _ensure_log_worker() -> None:
    global _LOG_WORKER
    if _LOG_WORKER is not None and _LOG_WORKER.is_alive():
        return
    with _LOG_LOCK:
        if _LOG_WORKER is None or not _LOG_WORKER.is_alive():
            _LOG_WORKER = threading.Thread(target=_log_worker_loop, name="relay-log-writer", daemon=True)
            _LOG_WORKER.start()


def log_request(key_id, provider, model, status, latency_ms, input_tokens=0, output_tokens=0, path="", error=None, owner=None, credit=0.0):
    row = (key_id, provider, model, status, latency_ms, input_tokens, output_tokens, path,
           (error or "")[:1000], owner, credit, time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()))
    try:
        _ensure_log_worker()
        _LOG_Q.put_nowait(row)
    except Exception:
        # 队列满/线程异常时不阻塞调用方（日志可丢，不影响转发）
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
        provider = provider_hub.get(platform)
        if provider and provider.get("stream_attempt") and provider.get("complete_attempt") and body.get("messages") is not None:
            return await _relay_provider(request, vkey, entry, model, body, path, started, provider)
        if provider and provider.get("relay") and body.get("messages") is not None:
            return await provider["relay"](request, vkey, entry, model, body, path, started)
        if platform == "trae" and body.get("messages") is not None:
            return await _relay_trae(request, vkey, entry, model, body, path, started)
        if platform == "deepseek-web" and body.get("messages") is not None:
            return await _relay_deepseek_web(request, vkey, entry, model, body, path, started)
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
                    raise RelayError(*_public_upstream_error(err or f"HTTP {status}"))
                async def gen():
                    try:
                        async for chunk in resp.aiter_raw():
                            yield chunk
                    finally:
                        await resp.aclose()
                        log_request(vkey.get("id"), platform, model, status, int((time.monotonic()-started)*1000), owner=vkey.get("owner"))
                return StreamingResponse(gen(), media_type="text/event-stream", headers={"cache-control": "no-cache, no-transform", "connection": "keep-alive", "x-accel-buffering": "no"})
            resp = await client.post(target, headers=headers, json=out_body)
            status = resp.status_code
            text = resp.text
            if status >= 400:
                err = text[:1000]
                raise RelayError(*_public_upstream_error(err or f"HTTP {status}"))
            j = resp.json()
            usage = j.get("usage") or {}
            log_request(vkey.get("id"), platform, model, status, int((time.monotonic()-started)*1000),
                        usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0), path, owner=vkey.get("owner"))
            return j
    except RelayError:
        log_request(vkey.get("id"), platform, model, status, int((time.monotonic()-started)*1000), path, error=err, owner=vkey.get("owner"))
        raise


# ---------- 通用供应商插件转发引擎（核心持有：账号轮换/冷却/并发限流/流式保活/日志） ----------
_SLOT_LOOP = None
_ACCOUNT_SLOTS: dict[str, asyncio.Semaphore] = {}
_GLOBAL_SLOT: asyncio.Semaphore | None = None


def _concurrency_limits() -> tuple[int, int]:
    st = get_platform().get("settings") or {}
    try:
        per = int(st.get("accountMaxConcurrency") or os.getenv("RELAY_ACCOUNT_MAX_CONCURRENCY", "8"))
    except Exception:
        per = 8
    try:
        glob = int(st.get("relayMaxConcurrency") or os.getenv("RELAY_GLOBAL_MAX_CONCURRENCY", "128"))
    except Exception:
        glob = 128
    return max(1, per), max(1, glob)


def _get_slots(acc_id: str) -> tuple[asyncio.Semaphore, asyncio.Semaphore]:
    global _SLOT_LOOP, _GLOBAL_SLOT
    loop = asyncio.get_running_loop()
    if _SLOT_LOOP is not loop:
        _SLOT_LOOP = loop
        _ACCOUNT_SLOTS.clear()
        _GLOBAL_SLOT = None
    per, glob = _concurrency_limits()
    if _GLOBAL_SLOT is None:
        _GLOBAL_SLOT = asyncio.Semaphore(glob)
    slot = _ACCOUNT_SLOTS.get(acc_id)
    if slot is None:
        slot = asyncio.Semaphore(per)
        _ACCOUNT_SLOTS[acc_id] = slot
    return slot, _GLOBAL_SLOT


async def _relay_provider(request: Request, vkey: dict, entry: dict, model: str, body: dict, path: str, started: float, hook: dict) -> Any:
    """通用转发引擎：供应商插件只提供协议级单账号 attempt 钩子，核心负责并发/轮换/流式/冷却/日志。"""
    platform_id = str(entry.get("platform") or "").lower()
    acc_platform = str(hook.get("platform") or platform_id).lower()
    data = get_platform()
    accounts = [a for a in data.get("accounts", []) if str(a.get("platform") or "").lower() == acc_platform
                and a.get("enabled", True) and a.get("status") != "disabled"]
    accounts = _order_accounts(accounts)
    timeout_ms = _stream_timeout_ms()
    model_id = entry.get("upstreamModel") or model
    last_err = f"没有可用的 {hook.get('platform') or platform_id} 账号"
    for acc in accounts:
        aid = str(acc.get("id") or acc.get("accountId") or "")
        try:
            handle = hook["prepare_account"](acc)
        except Exception as e:
            last_err = str(e)[:300]
            continue
        if not handle:
            continue
        slot, gslot = _get_slots(aid)
        got_global = got_slot = False
        try:
            await asyncio.wait_for(gslot.acquire(), timeout=max(1.0, timeout_ms / 1000.0))
            got_global = True
            await asyncio.wait_for(slot.acquire(), timeout=max(1.0, timeout_ms / 1000.0))
            got_slot = True
            if body.get("stream"):
                agen = hook["stream_attempt"](handle, model_id, body, timeout_ms)
                if hasattr(agen, "__await__"):
                    agen = await agen
                first = None
                try:
                    async for c in agen:
                        if c:
                            first = c
                            break
                    if first is None:
                        raise RuntimeError("上游流为空")
                except Exception as e:
                    try: await agen.aclose()
                    except Exception: pass
                    last_err = str(e)[:300]
                    if got_slot:
                        try: slot.release()
                        except Exception: pass
                        got_slot = False
                    if got_global:
                        try: gslot.release()
                        except Exception: pass
                        got_global = False
                    continue
                try:
                    if callable(hook.get("on_success")):
                        hook["on_success"](acc, entry, model_id)
                except Exception:
                    pass
                async def gen(_agen=agen, _first=first, _slot=slot, _gslot=gslot):
                    saw_finish = False
                    cid = _first.get("id") or "chatcmpl"
                    try:
                        if (_first.get("choices") or [{}])[0].get("finish_reason"):
                            saw_finish = True
                        yield f"data: {json.dumps(_first, ensure_ascii=False)}\n\n"
                        it = _agen.__aiter__()
                        while True:
                            try:
                                chunk = await asyncio.wait_for(it.__anext__(), timeout=15)
                            except asyncio.TimeoutError:
                                yield ": keep-alive\n\n"
                                continue
                            except StopAsyncIteration:
                                break
                            if not chunk:
                                continue
                            if (chunk.get("choices") or [{}])[0].get("finish_reason"):
                                saw_finish = True
                            yield f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n"
                        if not saw_finish:
                            tail = {"id": cid, "object": "chat.completion.chunk", "created": int(time.time()), "model": model,
                                    "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}
                            yield f"data: {json.dumps(tail, ensure_ascii=False)}\n\n"
                        yield "data: [DONE]\n\n"
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        pass
                    finally:
                        try:
                            await _agen.aclose()
                        except Exception:
                            pass
                        try:
                            _slot.release()
                        except Exception:
                            pass
                        try:
                            _gslot.release()
                        except Exception:
                            pass
                        log_request(vkey.get("id"), platform_id, model, 200, int((time.monotonic()-started)*1000), owner=vkey.get("owner"), path=path)
                return StreamingResponse(gen(), media_type="text/event-stream", headers={"cache-control": "no-cache, no-transform", "connection": "keep-alive", "x-accel-buffering": "no"})
            result, usage = await hook["complete_attempt"](handle, model_id, body, timeout_ms)
            if not (result.get("choices") or [{}])[0].get("message"):
                raise RuntimeError("上游返回空消息")
            try:
                if callable(hook.get("on_success")):
                    hook["on_success"](acc, entry, model_id)
            except Exception:
                pass
            log_request(vkey.get("id"), platform_id, model, 200, int((time.monotonic()-started)*1000),
                        usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0), path, owner=vkey.get("owner"))
            if got_slot: slot.release(); got_slot = False
            if got_global: gslot.release(); got_global = False
            return result
        except Exception as e:
            msg = str(e)
            last_err = msg[:300]
            _mark_cooldown(aid, _cooldown_for(msg, 300, 60))
            if "429" in msg:
                try:
                    _freeze_account_model(acc, model_id, "rate_limit", msg, _parse_reset_simple(msg))
                except Exception:
                    pass
                try:
                    if callable(hook.get("on_rate_limit")):
                        hook["on_rate_limit"](acc, entry, model_id, msg)
                except Exception:
                    pass
            if got_slot:
                try: slot.release()
                except Exception: pass
            if got_global:
                try: gslot.release()
                except Exception: pass
            continue
    log_request(vkey.get("id"), platform_id, model, 502, int((time.monotonic()-started)*1000), path, error=last_err, owner=vkey.get("owner"))
    raise RelayError(*_public_upstream_error(last_err))


AUTO_DEFAULT_ORDER = {
    "auto-free": ["hy4.1-flash", "hy4flash-free", "deepseek-v4.1-flash-trae"],
    "auto-speed": ["deepseek-v4.1-flash", "glm-5.3-flash"],
    "auto-performance": ["kimi-k3.1-pro-highspeed", "kimi-k3.1-pro"],
}


def auto_library(data: dict | None = None) -> dict:
    """读取用户自定义的三个自动档模型库；未配置时回退默认候选。"""
    data = data or get_platform()
    cfg = data.get("autoModeLibrary") or {}
    out = {}
    for aid in ("auto-free", "auto-speed", "auto-performance"):
        vals = cfg.get(aid)
        if isinstance(vals, list) and any(str(v).strip() for v in vals):
            out[aid] = [str(v).strip() for v in vals if str(v).strip()]
        else:
            out[aid] = list(AUTO_DEFAULT_ORDER[aid])
    return out


def _auto_candidates(model: str) -> list[dict]:
    """自动档候选：优先使用用户在 autoModeLibrary 中自定义的顺序，逐个尝试直到成功。"""
    data = get_platform()
    library = auto_library(data)
    if model not in library:
        return []
    cache = _load_catalog()
    out: list[dict] = []
    seen: set[str] = set()
    for raw in library[model]:
        rid = str(raw).strip()
        if not rid or rid in seen:
            continue
        seen.add(rid)
        if rid in cache:
            entry = cache[rid]
            if entry.get("alias"):
                # 带平台后缀的 ID 精确匹配（如 xxx-trae / xxx-wb）
                out.append(entry)
                continue
            # 基础 ID：展开为该模型在各平台上的别名候选（trae 优先）
            aliases = [e for k, e in cache.items() if k != rid and e.get("id") == rid and e.get("platform") and e.get("alias")]
            if aliases:
                aliases.sort(key=lambda e: (0 if e.get("platform") == "trae" else 1,))
                out.extend(aliases)
            else:
                out.append(entry)
            continue
        entry = cache.get(rid)
        if entry:
            out.append(entry)
    return out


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
                         "upstreamModel": first.get("modelId") or bid, "upstream": up,
                         "binding": first, "alias": False, "tag": ""}
        for p, b in (bindings.items() if isinstance(bindings, dict) else []):
            tag = _platform_tag(p)
            bup = b.get("upstream") or up
            if not bup.get("baseUrl"):
                for u in data.get("upstreams", []):
                    if u.get("enabled", True) and u.get("baseUrl"):
                        bup = {"baseUrl": u["baseUrl"], "apiKey": u.get("apiKey") or u.get("key") or ""}
                        break
            out[f"{bid}-{tag}"] = {"id": bid, "platform": p, "upstreamModel": b.get("modelId") or bid, "upstream": bup,
                                   "binding": b, "alias": True, "tag": tag}
    return out


async def _relay_trae(request: Request, vkey: dict, entry: dict, model: str, body: dict, path: str, started: float) -> Any:
    data = get_platform()
    accounts = [a for a in data.get("accounts", []) if str(a.get("platform") or "").lower() == "trae"
                and a.get("enabled", True) and a.get("status") != "disabled"]
    accounts = _order_accounts(accounts)
    timeout_ms = _stream_timeout_ms()
    creds = {str(c.get("userId")): c for c in trae_direct.read_credentials(settings.cred_dir)}
    model_id = entry.get("upstreamModel") or model
    last_err = "没有可用的 Trae 账号"
    streaming = bool(body.get("stream"))
    for acc in accounts:
        cred = creds.get(str(acc.get("accountId") or ""))
        if not cred:
            continue
        try:
            res = await trae_direct.chat_direct(cred, model_id, body, timeout_ms)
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
                return StreamingResponse(gen(), media_type="text/event-stream", headers={"cache-control": "no-cache, no-transform", "connection": "keep-alive", "x-accel-buffering": "no"})
            result = {"id": cid, "object": "chat.completion", "created": now, "model": model,
                      "choices": [{"index": 0, "message": message, "finish_reason": finish}], "usage": usage_out}
            log_request(vkey.get("id"), "trae", model, 200, int((time.monotonic()-started)*1000), prompt_tokens, completion_tokens, path, owner=vkey.get("owner"))
            return result
        except Exception as e:
            msg = str(e)
            last_err = msg[:300]
            _mark_cooldown(acc.get("id") or acc.get("accountId"), _cooldown_for(msg, 120, 30))
            continue
    log_request(vkey.get("id"), "trae", model, 502, int((time.monotonic()-started)*1000), path, error=last_err, owner=vkey.get("owner"))
    raise RelayError(*_public_upstream_error(last_err))


async def _relay_deepseek_web(request: Request, vkey: dict, entry: dict, model: str, body: dict, path: str, started: float) -> Any:
    """DeepSeek web 端直连（2026 协议）：账号池轮换 → 建会话 → PoW → SSE。"""
    from . import deepseek_web_direct as dsw

    def _is_dsw(platform: str) -> bool:
        p = str(platform or "").strip().lower()
        return p in ("deepseek-web", "deepseek web端", "deepseek_web", "deepseekweb")

    data = get_platform()
    accounts = [a for a in data.get("accounts", []) if _is_dsw(a.get("platform"))
                and a.get("enabled", True) and a.get("status") != "disabled"]
    accounts = _order_accounts(accounts)
    timeout_ms = _stream_timeout_ms()
    model_id = entry.get("upstreamModel") or entry.get("id") or model
    creds = {c["id"]: c for c in dsw.read_credentials(settings.cred_dir)}
    labels = {c["label"]: c for c in dsw.read_credentials(settings.cred_dir)}
    last_err = "没有可用的 DeepSeek web端 账号"
    streaming = bool(body.get("stream"))
    for acc in accounts:
        cred = creds.get(str(acc.get("accountId") or acc.get("id") or "")) \
            or labels.get(str(acc.get("account") or "")) \
            or labels.get(str(acc.get("account") or "").replace("DeepSeek web端 · ", "")) \
            or (list(creds.values())[0] if len(creds) == 1 else None)
        if not cred:
            continue
        try:
            # 带 tools 的流式请求：网页端工具调用是提示词工程 + 整段解析，无法边流边解析 → 先非流式聚合，再转 SSE 输出
            if streaming and isinstance(body.get("tools"), list) and body.get("tools"):
                result, usage = await dsw.chat_complete(cred, model_id, body, timeout_ms)
                msg = (result.get("choices") or [{}])[0].get("message") or {}
                cid = result.get("id") or "chatcmpl"
                now = int(time.time())

                async def sse_gen():
                    yield f"data: {json.dumps({'id': cid, 'object': 'chat.completion.chunk', 'created': now, 'model': model, 'choices': [{'index': 0, 'delta': {'role': 'assistant'}, 'finish_reason': None}]}, ensure_ascii=False)}\n\n"
                    if msg.get("reasoning_content"):
                        yield f"data: {json.dumps({'id': cid, 'object': 'chat.completion.chunk', 'created': now, 'model': model, 'choices': [{'index': 0, 'delta': {'reasoning_content': msg['reasoning_content']}, 'finish_reason': None}]}, ensure_ascii=False)}\n\n"
                    if msg.get("content"):
                        yield f"data: {json.dumps({'id': cid, 'object': 'chat.completion.chunk', 'created': now, 'model': model, 'choices': [{'index': 0, 'delta': {'content': msg['content']}, 'finish_reason': None}]}, ensure_ascii=False)}\n\n"
                    if msg.get("tool_calls"):
                        for i, tc in enumerate(msg["tool_calls"]):
                            tc.setdefault("index", i)
                        yield f"data: {json.dumps({'id': cid, 'object': 'chat.completion.chunk', 'created': now, 'model': model, 'choices': [{'index': 0, 'delta': {'tool_calls': msg['tool_calls']}, 'finish_reason': None}]}, ensure_ascii=False)}\n\n"
                    finish = (result.get("choices") or [{}])[0].get("finish_reason") or ("tool_calls" if msg.get("tool_calls") else "stop")
                    yield f"data: {json.dumps({'id': cid, 'object': 'chat.completion.chunk', 'created': now, 'model': model, 'choices': [{'index': 0, 'delta': {}, 'finish_reason': finish}], 'usage': result.get('usage')}, ensure_ascii=False)}\n\n"
                    yield "data: [DONE]\n\n"
                    log_request(vkey.get("id"), "deepseek-web", model, 200, int((time.monotonic()-started)*1000),
                                usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0), path,
                                owner=vkey.get("owner"))
                return StreamingResponse(sse_gen(), media_type="text/event-stream",
                                         headers={"cache-control": "no-cache, no-transform",
                                                  "connection": "keep-alive", "x-accel-buffering": "no"})
            if streaming:
                agen = dsw.chat_direct(cred, model_id, body, timeout_ms)
                first = None
                try:
                    async for c in agen:
                        if c:
                            first = c
                            break
                    if first is None:
                        raise RuntimeError("DeepSeek web端 流为空")
                except Exception:
                    try:
                        await agen.aclose()
                    except Exception:
                        pass
                    raise
                async def gen():
                    saw_finish = False
                    cid = first.get("id") or "chatcmpl"
                    try:
                        if (first.get("choices") or [{}])[0].get("finish_reason"):
                            saw_finish = True
                        yield f"data: {json.dumps(first, ensure_ascii=False)}\n\n"
                        async for chunk in agen:
                            if not chunk:
                                continue
                            if (chunk.get("choices") or [{}])[0].get("finish_reason"):
                                saw_finish = True
                            yield f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n"
                    except Exception:
                        pass
                    if not saw_finish:
                        tail = {"id": cid, "object": "chat.completion.chunk", "created": int(time.time()),
                                "model": model, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}
                        yield f"data: {json.dumps(tail, ensure_ascii=False)}\n\n"
                    yield "data: [DONE]\n\n"
                    try:
                        await agen.aclose()
                    except Exception:
                        pass
                    log_request(vkey.get("id"), "deepseek-web", model, 200, int((time.monotonic()-started)*1000),
                                owner=vkey.get("owner"), path=path)
                return StreamingResponse(gen(), media_type="text/event-stream",
                                         headers={"cache-control": "no-cache, no-transform",
                                                  "connection": "keep-alive", "x-accel-buffering": "no"})
            result, usage = await dsw.chat_complete(cred, model_id, body, timeout_ms)
            log_request(vkey.get("id"), "deepseek-web", model, 200, int((time.monotonic()-started)*1000),
                        usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0), path,
                        owner=vkey.get("owner"))
            return result
        except Exception as e:
            msg = str(e)
            last_err = msg[:300]
            kind = getattr(e, "kind", "other")
            # 鉴权失效 / 风控：冷却该账号，继续下一个
            _mark_cooldown(acc.get("id") or acc.get("accountId"),
                           _cooldown_for(msg, 300 if kind == "auth" else 600, 60))
            try:
                _freeze_account_model(acc, model_id, "auth_failed" if kind == "auth" else ("rate_limit" if kind == "risk" else "unavailable"),
                                      msg, _parse_reset_simple(msg))
            except Exception:
                pass
            continue
    log_request(vkey.get("id"), "deepseek-web", model, 502, int((time.monotonic()-started)*1000), path, error=last_err, owner=vkey.get("owner"))
    raise RelayError(*_public_upstream_error(last_err))


def _parse_reset_simple(msg: str) -> int | None:
    """从上游 429 文案解析“重置于 YYYY-MM-DD HH:MM:SS UTC+8”→ 绝对毫秒时间戳。"""
    import datetime, re as _re
    m = _re.search(r"(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?", str(msg or ""))
    if not m:
        return None
    try:
        y, mo, d, h, mi = (int(x) for x in m.groups()[:5])
        sec = int(m.group(6) or 0)
        dt = datetime.datetime(y, mo, d, h, mi, sec, tzinfo=datetime.timezone(datetime.timedelta(hours=8)))
        until = int(dt.timestamp() * 1000)
        return until if until > int(time.time() * 1000) else None
    except Exception:
        return None


def _freeze_account_model(acc: dict, model_id: str, reason: str, error: str, until_ms: int | None) -> None:
    """把「账号-模型」写入 platform.json 的 accountModelFreeze，供限流冻结看板与冷却倒计时展示。"""
    try:
        from .platform_state import get_platform, save_platform
        data = get_platform()
        fm = data.get("accountModelFreeze")
        if not isinstance(fm, dict):
            fm = {}
            data["accountModelFreeze"] = fm
        aid = acc.get("id") or acc.get("accountId")
        key = f"{aid}\x00{model_id}"
        prev = fm.get(key) if isinstance(fm.get(key), dict) else {}
        now = int(time.time() * 1000)
        until = until_ms if until_ms and until_ms > now else now + int((data.get("settings") or {}).get("accountModelCooldownMs") or 1800000)
        rec = {"accountId": aid, "platform": acc.get("platform") or "", "account": acc.get("account"),
               "accountIdText": acc.get("accountId"), "modelId": model_id, "modelKey": str(model_id).lower(),
               "reason": reason, "error": str(error or "")[:300],
               "consecutiveFreezes": int(prev.get("consecutiveFreezes") or 0) + 1,
               "frozenAt": prev.get("frozenAt") or time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
               "frozenUntil": int(until)}
        fm[key] = rec
        save_platform(data)
    except Exception:
        pass
