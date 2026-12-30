"""协议转换层（核心）：Anthropic Messages API ⇄ OpenAI Chat Completions，以及 OpenAI Responses API ⇄ Chat。

- 让 /v1/messages（Claude Code / Anthropic SDK）与 /v1/responses 客户端直接调用本服务的
  模型目录、自动模式与账号轮换；内部一律走 OpenAI 形状的网关转发。
- 只覆盖文本/图片/工具调用/思考块/流式事件这些常用能力，未知块降级为文本，不丢内容。
"""
from __future__ import annotations

import json
import uuid


def _mid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:24]}"


# ===================== Anthropic Messages → OpenAI Chat =====================

def _content_to_text(content) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for b in content:
            if isinstance(b, str):
                parts.append(b)
            elif isinstance(b, dict):
                parts.append(str(b.get("text") or ""))
        return "\n".join(p for p in parts if p)
    return str(content)


def _openai_content(blocks: list) -> object:
    """Anthropic content 块数组 → OpenAI content（纯文本时用字符串，带图时用 part 数组）。"""
    parts: list = []
    has_image = False
    for b in blocks:
        if not isinstance(b, dict):
            continue
        t = b.get("type")
        if t == "text":
            parts.append(str(b.get("text") or ""))
            continue
        if t == "image":
            src = b.get("source") or {}
            if src.get("type") == "base64":
                url = f"data:{src.get('media_type') or 'image/png'};base64,{src.get('data') or ''}"
            else:
                url = str(src.get("url") or "")
            if url:
                has_image = True
                parts.append({"__image": url})
            continue
        if t == "tool_use":
            parts.append(f"[tool_use {b.get('name') or ''}]")
            continue
        if t == "thinking":
            parts.append(str(b.get("thinking") or ""))
            continue
        if t == "document":
            parts.append(str(b.get("title") or b.get("name") or ""))
            continue
        if isinstance(b.get("text"), str):
            parts.append(b["text"])
    if not has_image:
        return "".join(parts)
    return [({"type": "text", "text": p} if isinstance(p, str)
             else {"type": "image_url", "image_url": {"url": p["__image"]}}) for p in parts]


def anthropic_to_openai_request(body: dict, model_override: str | None = None) -> dict:
    """Anthropic Messages 请求 → OpenAI Chat Completions 请求体。"""
    src = body if isinstance(body, dict) else {}
    out: dict = {
        "model": str(model_override or src.get("model") or ""),
        "messages": [],
        "stream": src.get("stream") is True,
    }
    if src.get("max_tokens") is not None:
        out["max_tokens"] = int(src["max_tokens"])
    if src.get("temperature") is not None:
        out["temperature"] = float(src["temperature"])
    if src.get("top_p") is not None:
        out["top_p"] = float(src["top_p"])
    if src.get("stop_sequences") is not None:
        out["stop"] = src["stop_sequences"]
    if src.get("metadata") is not None:
        out["metadata"] = src["metadata"]
    if isinstance(src.get("thinking"), dict):
        out["thinking"] = src["thinking"]
    if src.get("reasoning_effort") is not None:
        out["reasoning_effort"] = src["reasoning_effort"]
    if src.get("context_length") is not None:
        out["context_length"] = src["context_length"]

    if src.get("system") is not None:
        text = _content_to_text(src.get("system"))
        if text:
            out["messages"].append({"role": "system", "content": text})

    for msg in src.get("messages") or []:
        if not isinstance(msg, dict):
            continue
        role = "assistant" if msg.get("role") == "assistant" else "user"
        content = msg.get("content")
        blocks = content if isinstance(content, list) else [{"type": "text", "text": str(content or "")}]
        # tool_result → 独立 tool 消息（OpenAI 用 role=tool + tool_call_id）
        for tr in [b for b in blocks if isinstance(b, dict) and b.get("type") == "tool_result"]:
            c = tr.get("content")
            text = c if isinstance(c, str) else _content_to_text(c)
            out["messages"].append({"role": "tool", "tool_call_id": str(tr.get("tool_use_id") or ""),
                                    "content": text or ""})
        rest = [b for b in blocks if not (isinstance(b, dict) and b.get("type") == "tool_result")]
        if rest:
            out["messages"].append({"role": role, "content": _openai_content(rest)})

    tools = src.get("tools")
    if isinstance(tools, list) and tools:
        out["tools"] = [{"type": "function", "function": {
            "name": str(t.get("name") or ""),
            **({"description": str(t["description"])} if t.get("description") else {}),
            "parameters": t.get("input_schema") or {"type": "object", "properties": {}},
        }} for t in tools if isinstance(t, dict)]
    tc = src.get("tool_choice")
    if isinstance(tc, dict):
        t = tc.get("type")
        if t == "auto":
            out["tool_choice"] = "auto"
        elif t == "any":
            out["tool_choice"] = "required"
        elif t == "tool":
            out["tool_choice"] = {"type": "function", "function": {"name": str(tc.get("name") or "")}}
        elif t == "none":
            out["tool_choice"] = "none"
    return out


def openai_to_anthropic_message(j: dict, model: str | None = None) -> dict:
    """OpenAI Chat Completions 非流式响应 → Anthropic Message。"""
    choice = (j.get("choices") or [{}])[0] if isinstance(j, dict) else {}
    msg = choice.get("message") or {}
    content: list = []
    if isinstance(msg.get("reasoning_content"), str) and msg["reasoning_content"]:
        content.append({"type": "thinking", "thinking": msg["reasoning_content"]})
    if isinstance(msg.get("content"), str) and msg["content"]:
        content.append({"type": "text", "text": msg["content"]})
    for call in msg.get("tool_calls") or []:
        fn = call.get("function") or {}
        raw = fn.get("arguments") or ""
        try:
            inp = json.loads(raw) if raw else {}
        except Exception:
            inp = {"raw": raw}
        content.append({"type": "tool_use", "id": str(call.get("id") or _mid("toolu")),
                        "name": str(fn.get("name") or ""), "input": inp})
    if not content:
        content.append({"type": "text", "text": ""})
    finish = choice.get("finish_reason")
    stop_reason = "tool_use" if finish == "tool_calls" else ("max_tokens" if finish == "length" else "end_turn")
    usage = j.get("usage") or {}
    return {
        "id": str(j.get("id") or _mid("msg")), "type": "message", "role": "assistant",
        "model": str(model or j.get("model") or ""), "content": content,
        "stop_reason": stop_reason, "stop_sequence": None,
        "usage": {"input_tokens": int(usage.get("prompt_tokens") or 0),
                  "output_tokens": int(usage.get("completion_tokens") or 0),
                  "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0},
    }


class AnthropicStreamWriter:
    """OpenAI SSE chunk → Anthropic SSE 事件文本（message_start/content_block_*/message_delta/message_stop）。"""

    def __init__(self, model: str):
        self.model = model
        self.started = False
        self.block_index = -1
        self.text_open = False
        self.thinking_open = False
        self.tool_open = False
        self.usage = {"input": 0, "output": 0}
        self._events: list[str] = []
        self._finish_reason = None
        self._msg_id = _mid("msg")

    def _emit(self, event: str, data: dict) -> None:
        self._events.append(f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n")

    def _start(self) -> None:
        if self.started:
            return
        self.started = True
        self._emit("message_start", {"type": "message_start", "message": {
            "id": self._msg_id, "type": "message", "role": "assistant", "model": self.model,
            "content": [], "stop_reason": None, "stop_sequence": None,
            "usage": {"input_tokens": 0, "output_tokens": 0}}})

    def _close_open(self) -> None:
        if self.text_open:
            self._emit("content_block_stop", {"type": "content_block_stop", "index": self.block_index})
            self.text_open = False
        if self.thinking_open:
            self._emit("content_block_stop", {"type": "content_block_stop", "index": self.block_index})
            self.thinking_open = False
        if self.tool_open:
            self._emit("content_block_stop", {"type": "content_block_stop", "index": self.block_index})
            self.tool_open = False

    def _open_text(self) -> None:
        if self.text_open:
            return
        if self.thinking_open:
            self._emit("content_block_stop", {"type": "content_block_stop", "index": self.block_index})
            self.thinking_open = False
        self.block_index += 1
        self.text_open = True
        self._emit("content_block_start", {"type": "content_block_start", "index": self.block_index,
                                           "content_block": {"type": "text", "text": ""}})

    def _open_thinking(self) -> None:
        if self.thinking_open:
            return
        if self.text_open:
            self._emit("content_block_stop", {"type": "content_block_stop", "index": self.block_index})
            self.text_open = False
        self.block_index += 1
        self.thinking_open = True
        self._emit("content_block_start", {"type": "content_block_start", "index": self.block_index,
                                           "content_block": {"type": "thinking", "thinking": ""}})

    def push_chunk(self, chunk: dict) -> None:
        if not isinstance(chunk, dict):
            return
        self._start()
        if chunk.get("usage"):
            u = chunk["usage"]
            self.usage = {"input": int(u.get("prompt_tokens") or self.usage["input"]),
                          "output": int(u.get("completion_tokens") or self.usage["output"])}
        choice = (chunk.get("choices") or [None])[0]
        if not choice:
            return
        delta = choice.get("delta") or {}
        if isinstance(delta.get("reasoning_content"), str) and delta["reasoning_content"]:
            self._open_thinking()
            self._emit("content_block_delta", {"type": "content_block_delta", "index": self.block_index,
                                               "delta": {"type": "thinking_delta", "thinking": delta["reasoning_content"]}})
        if isinstance(delta.get("content"), str) and delta["content"]:
            self._open_text()
            self._emit("content_block_delta", {"type": "content_block_delta", "index": self.block_index,
                                               "delta": {"type": "text_delta", "text": delta["content"]}})
        for call in delta.get("tool_calls") or []:
            if not self.tool_open:
                if self.text_open:
                    self._emit("content_block_stop", {"type": "content_block_stop", "index": self.block_index})
                    self.text_open = False
                if self.thinking_open:
                    self._emit("content_block_stop", {"type": "content_block_stop", "index": self.block_index})
                    self.thinking_open = False
                self.block_index += 1
                self.tool_open = True
                fn = call.get("function") or {}
                self._emit("content_block_start", {"type": "content_block_start", "index": self.block_index,
                                                   "content_block": {"type": "tool_use",
                                                                     "id": str(call.get("id") or _mid("toolu")),
                                                                     "name": str(fn.get("name") or ""),
                                                                     "input": {}}})
            args = (call.get("function") or {}).get("arguments")
            if isinstance(args, str) and args:
                self._emit("content_block_delta", {"type": "content_block_delta", "index": self.block_index,
                                                   "delta": {"type": "input_json_delta", "partial_json": args}})
        if choice.get("finish_reason"):
            self._finish_reason = choice["finish_reason"]

    def finish(self) -> str:
        self._start()
        had_tool = self.tool_open
        self._close_open()
        finish = self._finish_reason
        stop_reason = "tool_use" if (finish == "tool_calls" or had_tool) else ("max_tokens" if finish == "length" else "end_turn")
        self._emit("message_delta", {"type": "message_delta",
                                     "delta": {"stop_reason": stop_reason, "stop_sequence": None},
                                     "usage": {"output_tokens": self.usage["output"]}})
        self._emit("message_stop", {"type": "message_stop"})
        return self.flush()

    def flush(self) -> str:
        out, self._events = "".join(self._events), []
        return out


def openai_to_anthropic_from_sse(sse_text: str, model: str) -> dict:
    """兜底：无法增量解析时，从完整 SSE 文本聚合出 Anthropic 非流式 Message。"""
    content = ""
    reasoning = ""
    tool_calls: list = []
    finish = None
    usage = {"prompt_tokens": 0, "completion_tokens": 0}
    for line in str(sse_text or "").splitlines():
        t = line.strip()
        if not t.startswith("data:"):
            continue
        payload = t[5:].strip()
        if not payload or payload == "[DONE]":
            continue
        try:
            chunk = json.loads(payload)
        except Exception:
            continue
        if chunk.get("usage"):
            usage = {"prompt_tokens": chunk["usage"].get("prompt_tokens", 0),
                     "completion_tokens": chunk["usage"].get("completion_tokens", 0)}
        choice = (chunk.get("choices") or [None])[0]
        if not choice:
            continue
        if choice.get("finish_reason"):
            finish = choice["finish_reason"]
        delta = choice.get("delta") or choice.get("message") or {}
        if isinstance(delta.get("content"), str):
            content += delta["content"]
        if isinstance(delta.get("reasoning_content"), str):
            reasoning += delta["reasoning_content"]
        for call in delta.get("tool_calls") or []:
            idx = int(call.get("index") or 0)
            while len(tool_calls) <= idx:
                tool_calls.append({"id": "", "name": "", "arguments": ""})
            if call.get("id"):
                tool_calls[idx]["id"] = call["id"]
            fn = call.get("function") or {}
            if fn.get("name"):
                tool_calls[idx]["name"] += fn["name"]
            if fn.get("arguments"):
                tool_calls[idx]["arguments"] += fn["arguments"]
    message = {"role": "assistant", "content": content}
    if reasoning:
        message["reasoning_content"] = reasoning
    if tool_calls:
        message["tool_calls"] = [{"id": c["id"] or _mid("toolu"), "type": "function",
                                  "function": {"name": c["name"], "arguments": c["arguments"]}}
                                 for c in tool_calls]
    return openai_to_anthropic_message({
        "id": _mid("msg"), "object": "chat.completion",
        "choices": [{"index": 0, "message": message, "finish_reason": finish or "stop"}],
        "usage": usage}, model)


def estimate_anthropic_tokens(body) -> int:
    """估算 Messages 请求的 input_tokens（无官方端点时的兜底）。"""
    try:
        text = json.dumps(body or {}, ensure_ascii=False)
    except Exception:
        text = str(body)
    return max(1, (len(text) + 1) // 2)


def anthropic_error(status: int, message: str, code: str = "invalid_request_error") -> dict:
    """Anthropic 风格错误体。"""
    return {"type": "error", "error": {"type": code, "message": message}}


# ===================== OpenAI Responses API ⇄ Chat =====================

def responses_request_to_chat(body: dict) -> dict:
    """Responses 请求体 → Chat Completions 请求体。"""
    src = body if isinstance(body, dict) else {}
    messages: list = []
    if isinstance(src.get("instructions"), str) and src["instructions"]:
        messages.append({"role": "system", "content": src["instructions"]})
    inp = src.get("input")
    if isinstance(inp, str):
        messages.append({"role": "user", "content": inp})
    elif isinstance(inp, list):
        for it in inp:
            if isinstance(it, str):
                messages.append({"role": "user", "content": it})
                continue
            if not isinstance(it, dict):
                continue
            role = it.get("role")
            if role in ("system", "developer", "user", "assistant"):
                messages.append({"role": "system" if role == "developer" else role,
                                 "content": _content_to_text(it.get("content"))})
            elif it.get("type") == "function_call":
                args = it.get("arguments")
                messages.append({"role": "assistant", "content": "", "tool_calls": [{
                    "id": str(it.get("call_id") or it.get("id") or ""), "type": "function",
                    "function": {"name": str(it.get("name") or ""),
                                 "arguments": args if isinstance(args, str) else json.dumps(args if args is not None else {})}}]})
            elif it.get("type") == "function_call_output":
                out = it.get("output")
                messages.append({"role": "tool", "tool_call_id": str(it.get("call_id") or ""),
                                 "content": out if isinstance(out, str) else json.dumps(out if out is not None else "")})
            elif it.get("type") == "message" and it.get("role"):
                messages.append({"role": "system" if it["role"] == "developer" else it["role"],
                                 "content": _content_to_text(it.get("content"))})

    chat: dict = {"model": src.get("model"), "messages": messages}
    tools = src.get("tools")
    if isinstance(tools, list) and tools:
        chat["tools"] = [t if (isinstance(t, dict) and t.get("type") == "function" and t.get("function")) else
                         {"type": "function", "function": {"name": str((t or {}).get("name") or ""),
                                                           "description": str((t or {}).get("description") or ""),
                                                           "parameters": (t or {}).get("parameters") or {"type": "object", "properties": {}}}}
                         for t in tools]
    if src.get("tool_choice") is not None:
        tc = src["tool_choice"]
        if isinstance(tc, str):
            chat["tool_choice"] = tc
        elif isinstance(tc, dict) and tc.get("type") == "function" and tc.get("name"):
            chat["tool_choice"] = {"type": "function", "function": {"name": tc["name"]}}
    if src.get("max_output_tokens") is not None:
        chat["max_tokens"] = src["max_output_tokens"]
    if src.get("temperature") is not None:
        chat["temperature"] = src["temperature"]
    if src.get("top_p") is not None:
        chat["top_p"] = src["top_p"]
    if src.get("context_length") is not None:
        chat["context_length"] = src["context_length"]
    if isinstance(src.get("reasoning"), dict) and isinstance(src["reasoning"].get("effort"), str):
        chat["reasoning_effort"] = src["reasoning"]["effort"]
    chat["stream"] = False
    return chat


def chat_completion_to_responses(chat: dict, model: str | None = None) -> dict:
    """Chat Completions 响应 → Responses 响应对象。"""
    import time as _time
    now = int(_time.time())
    choice = (chat.get("choices") or [{}])[0] if isinstance(chat, dict) else {}
    msg = choice.get("message") or {}
    output: list = []
    if msg.get("reasoning_content"):
        output.append({"type": "reasoning", "id": _mid("rs"), "status": "completed",
                       "summary": [{"type": "summary_text", "text": str(msg["reasoning_content"])}]})
    if msg.get("content"):
        output.append({"type": "message", "id": _mid("msg"), "status": "completed", "role": "assistant",
                       "content": [{"type": "output_text", "text": str(msg["content"]), "annotations": []}]})
    for c in msg.get("tool_calls") or []:
        fn = c.get("function") or {}
        args = fn.get("arguments")
        output.append({"type": "function_call", "id": _mid("fc"), "status": "completed",
                       "call_id": c.get("id") or _mid("call"), "name": fn.get("name") or "",
                       "arguments": args if isinstance(args, str) else json.dumps(args if args is not None else {})})
    text = msg.get("content") if isinstance(msg.get("content"), str) else ""
    usage = chat.get("usage") or {}
    return {"id": _mid("resp"), "object": "response", "created_at": chat.get("created") or now,
            "status": "completed", "model": model or chat.get("model") or "",
            "output": output, "output_text": text,
            "usage": {"input_tokens": int(usage.get("prompt_tokens") or 0),
                      "output_tokens": int(usage.get("completion_tokens") or 0),
                      "total_tokens": int(usage.get("total_tokens") or 0)}}


def responses_sse_events(resp: dict) -> str:
    """把 Responses 响应对象写为 OpenAI Responses 风格 SSE 事件序列。"""
    out: list[str] = []

    def emit(event: str, payload: dict) -> None:
        out.append(f"event: {event}\ndata: {json.dumps({'type': event, **payload}, ensure_ascii=False)}\n\n")

    emit("response.created", {"response": {**resp, "status": "in_progress", "output": [], "output_text": ""}})
    idx = 0
    for item in resp.get("output") or []:
        if item.get("type") == "reasoning":
            emit("response.output_item.added", {"output_index": idx, "item": {**item, "summary": []}})
            emit("response.reasoning_text.delta", {"item_id": item["id"], "output_index": idx, "content_index": 0,
                                                    "delta": (item.get("summary") or [{}])[0].get("text", "")})
            emit("response.output_item.done", {"output_index": idx, "item": item})
            idx += 1
        elif item.get("type") == "message":
            text = ((item.get("content") or [{}])[0]).get("text", "")
            emit("response.output_item.added", {"output_index": idx, "item": {**item, "content": []}})
            emit("response.content_part.added", {"item_id": item["id"], "output_index": idx, "content_index": 0,
                                                  "part": {"type": "output_text", "text": "", "annotations": []}})
            if text:
                emit("response.output_text.delta", {"item_id": item["id"], "output_index": idx, "content_index": 0, "delta": text})
            emit("response.output_text.done", {"item_id": item["id"], "output_index": idx, "content_index": 0, "text": text})
            emit("response.content_part.done", {"item_id": item["id"], "output_index": idx, "content_index": 0,
                                                 "part": {"type": "output_text", "text": text, "annotations": []}})
            emit("response.output_item.done", {"output_index": idx, "item": item})
            idx += 1
        elif item.get("type") == "function_call":
            emit("response.output_item.added", {"output_index": idx, "item": {**item, "arguments": ""}})
            emit("response.function_call_arguments.delta", {"item_id": item["id"], "output_index": idx,
                                                              "delta": item.get("arguments") or ""})
            emit("response.function_call_arguments.done", {"item_id": item["id"], "output_index": idx,
                                                            "arguments": item.get("arguments") or ""})
            emit("response.output_item.done", {"output_index": idx, "item": item})
            idx += 1
    emit("response.completed", {"response": resp})
    return "".join(out)
