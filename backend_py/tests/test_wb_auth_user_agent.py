"""WorkBuddy 授权链路的请求头必须自称官方客户端。

httpx 默认发 `User-Agent: python-httpx/x.y.z` —— 那是「一个脚本客户端」的信号，
且与计费/对话路径上的自称矛盾（同一枚 token 两条路径两种身份）。
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from workbuddy_impl import login as wb_login


def test_auth_user_agent_is_official_shape():
    ua = wb_login.AUTH_UA
    assert ua.startswith("WorkBuddy/")
    assert "WorkBuddy/" in ua and "CLI/" in ua
    assert "python-httpx" not in ua


def test_login_module_exposes_auth_ua():
    assert hasattr(wb_login, "AUTH_UA")
