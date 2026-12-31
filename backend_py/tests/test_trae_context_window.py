"""Trae 上下文窗口声明：插件从上游 context_window_tokens 采集，核心写回绑定，用户自定义值不被覆盖。"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))

from app import rate_refresh
from trae_impl import rates as trae_rates


def test_parse_trae_context_window():
    assert trae_rates.parse_trae_context_window({"dev": 350000, "max": 1000000}) == {"dev": 350000, "max": 1000000}
    assert trae_rates.parse_trae_context_window({"dev": 200000}) == {"dev": 200000}
    assert trae_rates.parse_trae_context_window(None) == {}
    assert trae_rates.parse_trae_context_window({"dev": 0, "max": -1}) == {}


def test_rate_refresh_writes_context_window_and_respects_custom(monkeypatch):
    store = {"models": {"entries": [
        {"id": "deepseek-v4.1-flash", "exposed": True,
         "bindings": {"trae": {"modelId": "deepseek-v4.1-flash", "creditMultiplier": 0.12}}},
        {"id": "glm-5.3", "exposed": True,
         "bindings": {"trae": {"modelId": "glm-5.3", "contextWindow": 123456, "contextWindowCustom": True}}},
    ]}, "settings": {}, "accounts": []}

    monkeypatch.setattr(rate_refresh, "get_platform", lambda: store)
    monkeypatch.setattr(rate_refresh, "save_platform", lambda data: None)

    class _Hub:
        def all(self):
            async def fetch():
                return {"ok": True, "rates": {"deepseek-v4.1-flash": 0.12, "glm-5.3": 0.1},
                        "contexts": {"deepseek-v4.1-flash": {"dev": 350000, "max": 1000000},
                                     "glm-5.3": {"dev": 350000, "max": 1000000}}}
            return {"trae": {"fetch_rates": fetch}}

    import app.provider_hub as ph
    monkeypatch.setattr(ph, "all", lambda: _Hub().all())

    out = asyncio.run(rate_refresh.refresh_platform_rates())
    assert out["ok"] is True
    flash = store["models"]["entries"][0]["bindings"]["trae"]
    assert flash["contextWindow"] == 1000000, "上游默认下发 __max 详情，对外窗口按 max 公布"
    assert flash["contextWindowMax"] == 1000000
    assert flash["contextOptions"] == [350000, 1000000]
    glm = store["models"]["entries"][1]["bindings"]["trae"]
    assert glm["contextWindow"] == 123456, "用户自定义上下文窗口不能被自动刷新覆盖"
