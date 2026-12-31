"""WorkBuddy 授权链路的请求头必须是 DSH 同款「插件身份」UA（明确不是官方桌面端）。

httpx 默认发 `User-Agent: python-httpx/x.y.z` 且与 chat/refresh 自称不一致；
现在统一用 DSH `CLIENT_UA`（CLI/2.63.2 CodeBuddy/2.63.2）。
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from workbuddy_impl import login as wb_login


def test_auth_user_agent_is_plugin_shape():
    ua = wb_login.AUTH_UA
    assert ua == "CLI/2.63.2 CodeBuddy/2.63.2"
    assert "python-httpx" not in ua
    assert not ua.startswith("WorkBuddy/")


def test_login_module_exposes_auth_ua():
    assert hasattr(wb_login, "AUTH_UA")
