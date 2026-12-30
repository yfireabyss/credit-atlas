"""WorkBuddy 媒体生成 / 负载探针的纯逻辑形状单测（不访问网络）。"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from workbuddy_impl import media, busy


def test_image_body_prefix_branches():
    b = media.build_image_body("hunyuan-image-alpha", "cat")
    assert b["n"] == 1 and "response_format" not in b
    b = media.build_image_body("gemini-x", "cat")
    assert "n" not in b and "response_format" not in b
    b = media.build_image_body("hy-image-3.5", "cat", size="512x512", n=2)
    assert b["response_format"] == "b64_json" and b["n"] == 2
    b = media.build_image_body("hy-image-3.5", "cat", images=["data:x"])
    assert b["image"] == ["data:x"]


def test_video_body_has_task_params():
    b = media.build_video_body("a dog", "kling-video-v3", seconds=8, resolution="1080P")
    assert b["seconds"] == 8 and b["extra_parameters"]["resolution"] == "1080P"
    assert b["extra_parameters"]["aspect_ratio"] == "16:9"
    b2 = media.build_video_body("a dog", "kling-video-v3", image="https://x/y.png")
    assert "aspect_ratio" not in b2["extra_parameters"] and b2["image_url"].endswith(".png")


def test_busy_normalize_unknown_levels():
    assert busy._normalize("idle") == "idle"
    assert busy._normalize("weird") == "unknown"
    assert busy._parse([{"model": "a", "busy_level": "busy"}, {"model": "b"}]) == {"a": "busy", "b": "unknown"}
