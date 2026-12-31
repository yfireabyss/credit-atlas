"""Prompt 缓存断点整形与 usage 缓存字段归一。

官方口径（MiniMax 开放平台文档中心 platform.minimax.cn/docs）：

- 《Prompt 缓存》(api-reference/text-prompt-caching)
  - 自动缓存：自动识别重复上下文，**无需更改调用方式**；
  - 前缀匹配顺序固定为「系统提示词 → 工具定义 → 历史对话内容」，
    任意模块内容发生变更都会影响缓存效果；
  - 命中 token：Anthropic 兼容接口取 ``usage.cache_read_input_tokens``，
    OpenAI 兼容接口取 ``usage.prompt_tokens_details.cached_tokens``；
  - 最佳实践：静态内容（系统提示词、工具定义、历史对话）放开头，
    动态用户信息放最后。

- 《Anthropic 主动缓存》(api-reference/anthropic-api-compatible-cache)
  - 显式断点 ``cache_control={"type":"ephemeral"}``；
  - 断点数量上限 4 个，超出会被上游拒绝；
  - TTL 5 分钟，命中即刷新；命中读价 0.1×、写入 1.25×；
  - 断点覆盖**该断点之前的全部内容**（前缀式）。

本模块只做两件事：

1. :func:`apply_cache_breakpoints` —— 把请求整形成「静态前缀在前、动态内容在后 +
   显式缓存断点」；
2. :func:`normalize_cache_usage` —— 把各上游的缓存字段归一成统一口径，
   供计费与看板直接使用。
"""
from __future__ import annotations

import copy
from typing import Any

#: Anthropic 协议的显式缓存断点
CACHE_CONTROL: dict[str, str] = {"type": "ephemeral"}

#: 断点数量硬上限（官方协议：最多 4 个 cache_control）
DEFAULT_MAX_BREAKPOINTS = 4

#: 小于该体量的前缀不值得占用断点额度
DEFAULT_MIN_TOKENS = 1024


def estimate_tokens(text: str) -> int:
    """粗估 token 数：ASCII 按 4 字符 1 token，中文按 1 字 1 token。"""
    if not text:
        return 0
    ascii_count = sum(1 for ch in text if ord(ch) < 128)
    cjk_count = len(text) - ascii_count
    return int(ascii_count / 4) + cjk_count


def text_of(content: Any) -> str:
    """把 OpenAI / Anthropic 两种 content 形状都抽成纯文本。"""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for part in content:
            if isinstance(part, dict):
                parts.append(str(part.get("text") or ""))
            elif isinstance(part, str):
                parts.append(part)
        return "".join(parts)
    return ""


def as_blocks(content: Any) -> list[dict]:
    """把 content 归一成 Anthropic 文本块数组（字符串内容语义不变）。"""
    if isinstance(content, list):
        return [p for p in content if isinstance(p, dict)]
    if isinstance(content, str):
        return [{"type": "text", "text": content}]
    return []


def looks_anthropic(body: Any) -> bool:
    """判断请求是否已是 Anthropic 形状（有顶层 system 或块式 content）。"""
    if not isinstance(body, dict):
        return False
    if isinstance(body.get("system"), (list, dict)):
        return True
    msgs = body.get("messages")
    if isinstance(msgs, list):
        for m in msgs:
            if isinstance(m, dict) and isinstance(m.get("content"), list):
                return True
    return False


def apply_cache_breakpoints(body: dict, *, mode: str = "auto",
                            max_breakpoints: int = DEFAULT_MAX_BREAKPOINTS,
                            min_tokens: int = DEFAULT_MIN_TOKENS) -> dict:
    """按官方口径整形请求，让缓存前缀尽可能被复用。

    mode:

    - ``"off"``      —— 不做任何改动；
    - ``"auto"``     —— 仅当请求已是 Anthropic 形状时才注入（默认，
      避免破坏 OpenAI 形状上游——那边是自动缓存，不需要显式断点）；
    - ``"explicit"`` —— 无条件按 Anthropic 形状注入。

    断点打在三处，合计不超过 ``max_breakpoints``（协议上限 4）：

    ① ``system`` 最后一个块 —— 覆盖 system 本身；
    ② ``tools`` 最后一个定义 —— 断点覆盖其之前的全部内容，
    等于把「system + 全部 tools」整段纳入缓存；
    ③ 最后一条 user 消息 —— 覆盖到该轮为止的整段对话，
    下一轮只需追加新消息即可命中。
    """
    if not isinstance(body, dict) or mode == "off":
        return body
    if mode == "auto" and not looks_anthropic(body):
        return body

    out = copy.deepcopy(body)
    budget = max(0, min(int(max_breakpoints or 0), DEFAULT_MAX_BREAKPOINTS))
    if budget <= 0:
        return out
    used = 0

    def take() -> bool:
        nonlocal used
        if used >= budget:
            return False
        used += 1
        return True

    # ① system
    system = out.get("system")
    if isinstance(system, str):
        system = [{"type": "text", "text": system}]
    if isinstance(system, list) and system:
        out["system"] = system
        idx = max((i for i, b in enumerate(system) if isinstance(b, dict)), default=-1)
        if idx >= 0 and estimate_tokens(text_of(system)) >= min_tokens and take():
            system[idx] = {**system[idx], "cache_control": dict(CACHE_CONTROL)}

    # ② tools：断点覆盖其之前全部内容 → system + 全部 tools 整段入缓存
    tools = out.get("tools")
    if isinstance(tools, list) and tools:
        last = tools[-1]
        if isinstance(last, dict) and take():
            tools[-1] = {**last, "cache_control": dict(CACHE_CONTROL)}

    # ③ 最后一条 user 消息
    msgs = out.get("messages")
    if isinstance(msgs, list):
        for m in reversed(msgs):
            if not isinstance(m, dict) or m.get("role") != "user":
                continue
            blocks = as_blocks(m.get("content"))
            if not blocks:
                break
            if take():
                blocks[-1] = {**blocks[-1], "cache_control": dict(CACHE_CONTROL)}
                m["content"] = blocks
            break
    return out


def normalize_cache_usage(usage: Any) -> dict:
    """把上游 usage 的缓存字段归一成统一口径。

    统一输出：

    - ``prompt_tokens_details.cached_tokens`` —— 命中缓存的输入 token（OpenAI 形状口径）；
    - ``cache_read_input_tokens``              —— 同值（Anthropic 形状口径）；
    - ``cache_creation_input_tokens``          —— 本次写入缓存的 token（Anthropic 形状口径）。
    """
    u = usage if isinstance(usage, dict) else {}
    details = u.get("prompt_tokens_details")
    details = dict(details) if isinstance(details, dict) else {}

    cached = details.get("cached_tokens")
    if cached is None:
        for key in ("prompt_cache_hit_tokens", "cache_read_input_tokens", "cached_tokens"):
            if u.get(key) is not None:
                cached = u.get(key)
                break
    try:
        cached_int = max(0, int(cached or 0))
    except (TypeError, ValueError):
        cached_int = 0
    try:
        write_int = max(0, int(u.get("cache_creation_input_tokens") or 0))
    except (TypeError, ValueError):
        write_int = 0

    details["cached_tokens"] = cached_int
    u["prompt_tokens_details"] = details
    if u.get("prompt_cache_hit_tokens") is None:
        u["prompt_cache_hit_tokens"] = cached_int
    u["cache_read_input_tokens"] = cached_int
    u["cache_creation_input_tokens"] = write_int
    return u


def cache_hit_rate(usage: Any) -> float:
    """缓存命中率 = 命中 token / 总输入 token（无数据返回 0.0）。

    两种口径：

    - OpenAI 形状：``prompt_tokens`` 已是总输入 token；
    - Anthropic 形状：``input_tokens`` 只是**新增**输入 token，
      总数 = ``input_tokens + cache_read_input_tokens``（官方《Prompt 缓存》口径）。
    """
    u = usage if isinstance(usage, dict) else {}
    try:
        cached = int(u.get("cache_read_input_tokens") or 0)
    except (TypeError, ValueError):
        cached = 0
    total = 0
    try:
        total = int(u.get("prompt_tokens") or 0)
    except (TypeError, ValueError):
        total = 0
    if total <= 0:
        try:
            fresh = int(u.get("input_tokens") or 0)
        except (TypeError, ValueError):
            fresh = 0
        total = fresh + cached
    if total <= 0:
        return 0.0
    return round(min(1.0, cached / total), 4)
