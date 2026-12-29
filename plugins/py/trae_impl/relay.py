"""Trae 协议适配钩子：核心 gateway 持有通用转发引擎，插件只提供单账号 attempt。"""
from __future__ import annotations
import json, time, uuid

from ._core import core
from . import direct


def prepare_account(acc: dict):
    settings = core("config").settings
    try:
        creds = {str(c.get("userId")): c for c in direct.read_credentials(settings.cred_dir)}
    except Exception:
        return None
    return creds.get(str(acc.get("accountId") or ""))


def _usage_out(usage: dict) -> dict:
    """Trae usage → OpenAI usage（cached_tokens 是 prompt_tokens 的子集；cacheWrite 一并透传）。"""
    usage = usage or {}
    prompt_tokens = int(usage.get("input") or 0)
    completion_tokens = int(usage.get("output") or 0)
    cache_read = int(usage.get("cacheRead") or 0)
    cache_write = int(usage.get("cacheWrite") or 0)
    return {"prompt_tokens": prompt_tokens, "completion_tokens": completion_tokens,
            "total_tokens": prompt_tokens + completion_tokens,
            "prompt_tokens_details": {"cached_tokens": cache_read, "cache_write_tokens": cache_write}}


def _to_openai(res: dict, model: str) -> dict:
    usage = res.get("usage") or {}
    message = {"role": "assistant", "content": res.get("content") or ""}
    if res.get("reasoning"):
        message["reasoning_content"] = res["reasoning"]
    if res.get("toolCalls"):
        message["tool_calls"] = res["toolCalls"]
    finish = "tool_calls" if res.get("toolCalls") else (res.get("finishReason") or "stop")
    cid = f"chatcmpl-trae-{uuid.uuid4().hex}"
    now = int(time.time())
    return {"id": cid, "object": "chat.completion", "created": now, "model": model,
            "choices": [{"index": 0, "message": message, "finish_reason": finish}], "usage": _usage_out(usage)}


async def complete_attempt(handle: dict, model_id: str, body: dict, timeout_ms: int):
    res = await direct.chat_direct(handle, model_id, body, timeout_ms)
    obj = _to_openai(res, model_id)
    return obj, obj["usage"]


def stream_attempt(handle: dict, model_id: str, body: dict, timeout_ms: int):
    """真流式：边读 Trae 上游 SSE 边吐 OpenAI chunk，不等整段回复结束。

    每个 chunk 带同一 id；正文/推理按事件增量转发；tool_call 事件一次给出完整参数（带 index）；
    用量在最后一条带 usage；finish_reason 缺省为 stop、有工具调用则为 tool_calls。
    """
    cid = f"chatcmpl-trae-{uuid.uuid4().hex}"
    created = int(time.time())

    def _chunk(delta: dict, finish=None, usage=None):
        obj = {"id": cid, "object": "chat.completion.chunk", "created": created, "model": model_id,
               "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
        if usage is not None:
            obj["usage"] = usage
        return obj

    async def gen():
        usage = {}
        finish = "stop"
        tool_index = 0
        saw_tool = False
        first = True
        async for ev in direct.chat_stream(handle, model_id, body, timeout_ms):
            kind = ev.get("kind")
            if kind == "text":
                delta = {}
                if first:
                    delta["role"] = "assistant"
                    first = False
                if ev.get("reasoning"):
                    delta["reasoning_content"] = ev["reasoning"]
                if ev.get("content"):
                    delta["content"] = ev["content"]
                if delta:
                    yield _chunk(delta)
            elif kind == "tool_call":
                tc = ev.get("tool_call") or {}
                tc = {**tc, "index": tool_index}
                tool_index += 1
                saw_tool = True
                delta = {"tool_calls": [tc]}
                if first:
                    delta["role"] = "assistant"
                    first = False
                yield _chunk(delta)
            elif kind == "usage":
                usage = ev.get("usage") or {}
            elif kind == "finish":
                finish = ev.get("finish_reason") or "stop"
        if saw_tool:
            finish = "tool_calls"
        yield _chunk({}, finish=finish, usage=_usage_out(usage))
    return gen()
