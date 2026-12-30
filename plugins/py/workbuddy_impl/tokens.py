"""WorkBuddy token 计数钩子（PLUGIN_SPEC 8.3 `count_tokens`）。

WorkBuddy 上游没有官方 token 计数接口（实测 2026-12-30：copilot.tencent.com 对
`/v1/messages/count_tokens`、`/v2/chat/count_tokens`、`/v2/count_tokens` 等 13 个候选路径全部 404；
第三方桥 workbuddy-bridge / better-ccflare 同样用本地估算），因此本钩子做本地估算，
把核心兜底的「整份 JSON 串长度 ÷ 2」换成按 Anthropic Messages 字段的估算：

- 文本：CJK 每字 1 token；其它 ASCII 约 4 字符 1 token；
- 每条 message / 每个 content 块 / 每个 tool 有固定开销；
- image 块按固定 1600 token；tool_use / tool_result / thinking 都计；
- tools 定义按 name + description + schema 的 JSON 长度计。

返回 `{input_tokens: int}`；核心 `/v1/messages/count_tokens` 优先调本钩子。
"""
from __future__ import annotations

import json

_IMAGE_TOKENS = 1600
_BLOCK_TOKENS = 4
_MESSAGE_TOKENS = 4
_TOOL_TOKENS = 8


def _text_tokens(text: str) -> int:
    if not text:
        return 0
    cjk = sum(1 for ch in text if ord(ch) > 0x2E7F)
    other = len(text) - cjk
    return cjk + (other + 3) // 4


def _content_tokens(content) -> int:
    if content is None:
        return 0
    if isinstance(content, str):
        return _text_tokens(content)
    if not isinstance(content, list):
        try:
            return _text_tokens(json.dumps(content, ensure_ascii=False))
        except Exception:
            return _text_tokens(str(content))
    total = 0
    for block in content:
        if isinstance(block, str):
            total += _text_tokens(block)
            continue
        if not isinstance(block, dict):
            continue
        btype = str(block.get("type") or "")
        if btype == "text":
            total += _BLOCK_TOKENS + _text_tokens(str(block.get("text") or ""))
        elif btype == "thinking":
            total += _BLOCK_TOKENS + _text_tokens(str(block.get("thinking") or ""))
        elif btype == "image":
            total += _IMAGE_TOKENS
        elif btype == "tool_use":
            inp = block.get("input")
            try:
                raw = json.dumps(inp, ensure_ascii=False) if not isinstance(inp, str) else inp
            except Exception:
                raw = str(inp)
            total += _BLOCK_TOKENS + _text_tokens(str(block.get("name") or "")) + _text_tokens(raw)
        elif btype == "tool_result":
            total += _BLOCK_TOKENS + _content_tokens(block.get("content"))
        elif btype == "document":
            total += _BLOCK_TOKENS + _text_tokens(str(block.get("text") or ""))
        else:
            total += _BLOCK_TOKENS
    return total


def estimate_input_tokens(body) -> int:
    """按 Anthropic Messages 请求体估算 input_tokens（>=1）。"""
    if not isinstance(body, dict):
        return 1
    total = 0
    system = body.get("system")
    if isinstance(system, str):
        total += _text_tokens(system)
    elif isinstance(system, list):
        total += _content_tokens(system)
    for msg in body.get("messages") or []:
        if not isinstance(msg, dict):
            continue
        total += _MESSAGE_TOKENS
        total += _content_tokens(msg.get("content"))
    tools = body.get("tools")
    if isinstance(tools, list):
        for t in tools:
            if isinstance(t, dict):
                total += _TOOL_TOKENS
                total += _text_tokens(str(t.get("name") or ""))
                total += _text_tokens(str(t.get("description") or ""))
                try:
                    total += _text_tokens(json.dumps(t.get("input_schema") or t.get("parameters") or {}, ensure_ascii=False))
                except Exception:
                    pass
    return max(1, int(total))


def count_tokens(body, entry=None) -> dict:
    """`count_tokens` 钩子：`(body, entry) -> {input_tokens}`。"""
    return {"input_tokens": estimate_input_tokens(body or {})}
