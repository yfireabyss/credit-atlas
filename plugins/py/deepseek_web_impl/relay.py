"""DeepSeek web 端转发钩子：核心 gateway 持有通用引擎（账号轮换/冷却/并发/亲和/流式），
插件只提供单账号协议级 attempt，协议细节在 backend_py/app/deepseek_web_direct.py。"""
from __future__ import annotations

from ._core import core

dsw = core("deepseek_web_direct")


def _cred_for(acc: dict) -> dict | None:
    """按账号记录（accountId / account 名）在凭据池里找到对应的 DeepSeek web 凭据。"""
    pool = dsw.read_credentials()
    if not pool:
        return None
    aid = str(acc.get("accountId") or "")
    name = str(acc.get("account") or "")
    for c in pool:
        if aid and str(c.get("id")) == aid:
            return c
    for c in pool:
        if name and (str(c.get("label")) == name
                     or str(c.get("label")) == name.replace("DeepSeek web端 · ", "")):
            return c
    return pool[0] if len(pool) == 1 else None


def prepare_account(acc: dict) -> dict | None:
    cred = _cred_for(acc)
    if not cred:
        return None
    return {"credential": cred, "accountId": str(acc.get("id") or "")}


async def _stream_with_tools(cred: dict, model_id: str, body: dict, timeout_ms: int):
    """带 tools 的流式：网页端工具调用是提示词工程 + 整段解析，无法边流边解析 →
    先非流式聚合，再把结果拆成 OpenAI SSE chunk 序列。"""
    import json as _json
    import time as _time
    result, usage = await dsw.chat_complete(cred, model_id, body, timeout_ms)
    msg = (result.get("choices") or [{}])[0].get("message") or {}
    cid = result.get("id") or "chatcmpl"
    now = int(_time.time())
    model = str(body.get("model") or model_id)

    def _chunk(delta: dict, finish=None, usage_=None):
        c = {"id": cid, "object": "chat.completion.chunk", "created": now, "model": model,
             "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
        if usage_ is not None:
            c["usage"] = usage_
        return c

    yield _chunk({"role": "assistant"})
    if msg.get("reasoning_content"):
        yield _chunk({"reasoning_content": msg["reasoning_content"]})
    if msg.get("content"):
        yield _chunk({"content": msg["content"]})
    if msg.get("tool_calls"):
        for i, tc in enumerate(msg["tool_calls"]):
            tc.setdefault("index", i)
        yield _chunk({"tool_calls": msg["tool_calls"]})
    finish = (result.get("choices") or [{}])[0].get("finish_reason") or ("tool_calls" if msg.get("tool_calls") else "stop")
    yield _chunk({}, finish, result.get("usage") or usage)


def stream_attempt(handle: dict, model_id: str, body: dict, timeout_ms: int):
    """返回 async iterator，产出归一化后的 OpenAI chunk（dict）。"""
    cred = handle.get("credential") or {}
    if isinstance(body.get("tools"), list) and body.get("tools"):
        return _stream_with_tools(cred, model_id, body, timeout_ms)
    return dsw.chat_direct(cred, model_id, body, timeout_ms)


async def complete_attempt(handle: dict, model_id: str, body: dict, timeout_ms: int):
    cred = handle.get("credential") or {}
    return await dsw.chat_complete(cred, model_id, body, timeout_ms)
