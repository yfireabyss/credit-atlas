"""WorkBuddy count_tokens 钩子（本地估算）单测，不访问网络。"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins"))
from workbuddy_impl import tokens


def test_text_estimate_grows_with_content():
    a = tokens.estimate_input_tokens({"messages": [{"role": "user", "content": "hi"}]})
    b = tokens.estimate_input_tokens({"messages": [{"role": "user", "content": "hi " * 200}]})
    assert a >= 1 and b > a


def test_blocks_and_tools_counted():
    base = {"messages": [{"role": "user", "content": [{"type": "text", "text": "abc"}]}]}
    with_tool = {**base, "tools": [{"name": "get_weather", "description": "lookup",
                                    "input_schema": {"type": "object"}}]}
    assert tokens.estimate_input_tokens(with_tool) > tokens.estimate_input_tokens(base)
    img = {"messages": [{"role": "user", "content": [{"type": "image", "source": {}},
                                                      {"type": "text", "text": "x"}]}]}
    assert tokens.estimate_input_tokens(img) >= 1600


def test_returns_input_tokens_dict_and_never_zero():
    assert tokens.count_tokens({}, None)["input_tokens"] >= 1
    assert isinstance(tokens.count_tokens({"messages": []}, {})["input_tokens"], int)


def test_plugin_registers_count_tokens_hook():
    """PLUGIN_SPEC 8.3：count_tokens 挂在 provider_hub 钩子上。"""
    import importlib.util
    from pathlib import Path
    root = Path(__file__).resolve().parents[2]
    spec = importlib.util.spec_from_file_location("wb_ct_under_test", root / "plugins" / "workbuddy" / "backend" / "plugin.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    box = {}
    mod.on_load({"register_route": lambda *a, **k: None, "auth": None, "config": {},
                 "register_provider": lambda pid, h: box.update({"pid": pid, "hooks": h})})
    assert box["pid"] == "workbuddy"
    fn = box["hooks"].get("count_tokens")
    assert callable(fn)
    out = fn({"messages": [{"role": "user", "content": "hello"}]}, {})
    assert isinstance(out, dict) and out["input_tokens"] >= 1
