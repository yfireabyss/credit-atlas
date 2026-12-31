"""WorkBuddy 成长中心 growth 模块的形状单测（不访问网络）。"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from workbuddy_impl import growth


def _load_growth():
    return growth


def test_norm_tasks_reads_nested_and_flat_progress():
    g = _load_growth()
    payload = {"data": {"tasks": [
        {"task_code": "a", "title": "A", "reward_credit": 50, "reward_energy": 5,
         "accept_status": "completed", "progress": {"current": 1, "target": 1}},
        {"task_code": "b", "title": "B", "reward_credit": 10, "accept_status": "not_accepted"},
        {"task_code": "", "title": "no code"},
        None,
    ]}}
    out = g._norm_tasks(payload)
    assert [t["taskCode"] for t in out] == ["a", "b"]
    assert out[0]["claimable"] is True and out[0]["claimed"] is False
    assert out[1]["claimable"] is False and out[1]["current"] == 0


def test_desktop_and_web_header_families():
    g = _load_growth()
    doc = {"auth": {"accessToken": "tok", "domain": "www.codebuddy.cn"},
           "account": {"uid": "u1"}}
    dh = g._desktop_headers(doc)
    wh = g._web_headers(doc)
    assert dh["X-Product"] == "WorkBuddy" and dh["X-User-Id"] == "u1"
    assert dh["Authorization"] == "Bearer tok"
    assert wh["x-client-platform"] == "web"
    assert g._bases(doc)[0] == g.CHAT_BASE_CN


def test_intl_bases():
    g = _load_growth()
    doc = {"auth": {"domain": "www.workbuddy.ai"}}
    assert g._bases(doc) == (g.CHAT_BASE_INTL, g.WEB_BASE_INTL)
