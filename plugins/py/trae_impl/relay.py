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
    prompt_tokens = int(usage.get("input") or 0)
    completion_tokens = int(usage.get("output") or 0)
    usage_out = {"prompt_tokens": prompt_tokens, "completion_tokens": completion_tokens,
                 "total_tokens": prompt_tokens + completion_tokens,
                 "prompt_tokens_details": {"cached_tokens": int(usage.get("cacheRead") or 0)}}
    return {"id": cid, "object": "chat.completion", "created": now, "model": model,
            "choices": [{"index": 0, "message": message, "finish_reason": finish}], "usage": usage_out}


async def complete_attempt(handle: dict, model_id: str, body: dict, timeout_ms: int):
    res = await direct.chat_direct(handle, model_id, body, timeout_ms)
    obj = _to_openai(res, model_id)
    return obj, obj["usage"]


def stream_attempt(handle: dict, model_id: str, body: dict, timeout_ms: int):
    async def gen():
        res = await direct.chat_direct(handle, model_id, body, timeout_ms)
        obj = _to_openai(res, model_id)
        msg = obj["choices"][0]["message"]
        finish = obj["choices"][0]["finish_reason"]
        delta = {"role": "assistant"}
        if msg.get("content"):
            delta["content"] = msg["content"]
        if msg.get("reasoning_content"):
            delta["reasoning_content"] = msg["reasoning_content"]
        if msg.get("tool_calls"):
            delta["tool_calls"] = [{**tc, "index": i} for i, tc in enumerate(msg["tool_calls"])]
        yield {"id": obj["id"], "object": "chat.completion.chunk", "created": obj["created"], "model": model_id,
               "choices": [{"index": 0, "delta": delta, "finish_reason": None}]}
        yield {"id": obj["id"], "object": "chat.completion.chunk", "created": obj["created"], "model": model_id,
               "choices": [{"index": 0, "delta": {}, "finish_reason": finish}], "usage": obj["usage"]}
    return gen()
