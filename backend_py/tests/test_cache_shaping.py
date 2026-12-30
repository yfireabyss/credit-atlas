"""Prompt 缓存整形单测（对应 MiniMax 官方缓存口径）。

官方口径出处（platform.minimax.cn/docs）：
- 《Prompt 缓存》：自动缓存、前缀顺序「系统提示词 → 工具定义 → 历史对话」、
  命中 token 字段（Anthropic: usage.cache_read_input_tokens /
  OpenAI: usage.prompt_tokens_details.cached_tokens）；
- 《Anthropic 主动缓存》：显式 cache_control={"type":"ephemeral"}、
  最多 4 个断点、TTL 5 分钟、命中读 0.1×、写入 1.25×、断点覆盖其之前全部内容。
"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if os.path.join(ROOT, "plugins", "py") not in sys.path:
    sys.path.insert(0, os.path.join(ROOT, "plugins", "py"))

from minimax_impl.cache_shaping import (  # noqa: E402
    DEFAULT_MAX_BREAKPOINTS,
    apply_cache_breakpoints,
    cache_hit_rate,
    estimate_tokens,
    looks_anthropic,
    normalize_cache_usage,
)


def _big(text: str = "x") -> str:
    """约 2000 token（ASCII 4 字符/token）的静态前缀。"""
    return text * 8000


def test_estimate_tokens_ascii_and_cjk():
    assert estimate_tokens("") == 0
    assert estimate_tokens("a" * 400) == 100
    assert estimate_tokens("中" * 100) == 100


def test_auto_mode_leaves_openai_shape_untouched():
    body = {"model": "MiniMax-M4", "messages": [{"role": "user", "content": "hi"}]}
    out = apply_cache_breakpoints(body, mode="auto")
    assert out["messages"][0]["content"] == "hi"
    assert "cache_control" not in out["messages"][0]


def test_off_mode_never_touches_body():
    body = {"system": [{"type": "text", "text": _big()}],
            "messages": [{"role": "user", "content": [{"type": "text", "text": "hi"}]}]}
    out = apply_cache_breakpoints(body, mode="off")
    assert out["system"][0].get("cache_control") is None


def test_explicit_mode_marks_system_tools_and_last_user():
    body = {
        "system": [{"type": "text", "text": _big()}],
        "tools": [{"name": "a", "input_schema": {}}, {"name": "b", "input_schema": {}}],
        "messages": [
            {"role": "user", "content": [{"type": "text", "text": "q1"}]},
            {"role": "assistant", "content": [{"type": "text", "text": "a1"}]},
            {"role": "user", "content": [{"type": "text", "text": "q2"}]},
        ],
    }
    out = apply_cache_breakpoints(body, mode="explicit")
    assert out["system"][-1]["cache_control"] == {"type": "ephemeral"}
    assert out["tools"][-1]["cache_control"] == {"type": "ephemeral"}
    assert "cache_control" not in out["tools"][0]
    assert out["messages"][-1]["content"][-1]["cache_control"] == {"type": "ephemeral"}
    assert "cache_control" not in out["messages"][0]["content"][0]


def test_breakpoint_budget_never_exceeds_four():
    body = {
        "system": [{"type": "text", "text": _big()}],
        "tools": [{"name": "t", "input_schema": {}}],
        "messages": [{"role": "user", "content": [{"type": "text", "text": "hi"}]}],
    }
    out = apply_cache_breakpoints(body, mode="explicit", max_breakpoints=99)
    total = 0
    total += sum(1 for b in out["system"] if isinstance(b, dict) and b.get("cache_control"))
    total += sum(1 for t in out["tools"] if isinstance(t, dict) and t.get("cache_control"))
    for m in out["messages"]:
        for b in m.get("content") or []:
            if isinstance(b, dict) and b.get("cache_control"):
                total += 1
    assert total <= DEFAULT_MAX_BREAKPOINTS


def test_small_prefix_does_not_spend_breakpoint_budget():
    body = {
        "system": [{"type": "text", "text": "short"}],
        "tools": [{"name": "t", "input_schema": {}}],
        "messages": [{"role": "user", "content": [{"type": "text", "text": "hi"}]}],
    }
    out = apply_cache_breakpoints(body, mode="explicit", min_tokens=1024)
    assert "cache_control" not in out["system"][0]
    # 额度没被小 system 吃掉，tools 与 user 仍可打点
    assert out["tools"][-1]["cache_control"] == {"type": "ephemeral"}


def test_string_system_is_promoted_to_blocks():
    body = {"system": _big(), "messages": [{"role": "user", "content": [{"type": "text", "text": "hi"}]}]}
    out = apply_cache_breakpoints(body, mode="explicit")
    assert isinstance(out["system"], list)
    assert out["system"][-1]["cache_control"] == {"type": "ephemeral"}


def test_original_body_not_mutated():
    body = {"system": [{"type": "text", "text": _big()}],
            "messages": [{"role": "user", "content": [{"type": "text", "text": "hi"}]}]}
    apply_cache_breakpoints(body, mode="explicit")
    assert "cache_control" not in body["system"][0]
    assert "cache_control" not in body["messages"][0]["content"][0]


def test_normalize_cache_usage_anthropic_shape():
    usage = normalize_cache_usage({"input_tokens": 108, "output_tokens": 91,
                                   "cache_creation_input_tokens": 0, "cache_read_input_tokens": 14813})
    assert usage["cache_read_input_tokens"] == 14813
    assert usage["prompt_tokens_details"]["cached_tokens"] == 14813
    assert usage["prompt_cache_hit_tokens"] == 14813


def test_normalize_cache_usage_openai_shape():
    usage = normalize_cache_usage({"prompt_tokens": 1200, "completion_tokens": 300,
                                   "prompt_tokens_details": {"cached_tokens": 800}})
    assert usage["prompt_tokens_details"]["cached_tokens"] == 800
    assert usage["cache_read_input_tokens"] == 800


def test_cache_hit_rate_both_shapes():
    assert cache_hit_rate({"prompt_tokens": 1200, "cache_read_input_tokens": 800}) == 0.6667
    # Anthropic 口径：input_tokens 是新增部分，总数 = 新增 + 命中
    assert cache_hit_rate({"input_tokens": 400, "cache_read_input_tokens": 800}) == 0.6667
    assert cache_hit_rate({}) == 0.0


def test_looks_anthropic():
    assert looks_anthropic({"system": [{"type": "text", "text": "x"}]}) is True
    assert looks_anthropic({"messages": [{"role": "user", "content": [{"type": "text", "text": "x"}]}]}) is True
    assert looks_anthropic({"messages": [{"role": "user", "content": "x"}]}) is False
