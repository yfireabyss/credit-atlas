"""模型目录接口契约：``/api/platform/models`` 必须同时返回 entries 与 summary。

控制台「平台模型目录」表格只读 ``catalog.entries`` 与 ``catalog.summary``；
后端只返回 ``models`` 时整张表恒显示「目录为空」——这就是「模型页看不到
MiniMax 模型」的根因，本测试锁死该契约。
"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import model_catalog
from app.routers import platform_settings


STORE = {
    "models": {"entries": [
        {"id": "minimax-m4", "name": "MiniMax-M4", "exposed": True,
         "bindings": {"minimax": {"modelId": "MiniMax-M4", "enabled": True},
                      "trae": {"modelId": "MiniMax-M4", "enabled": False}}},
        {"id": "wb-only", "name": "WorkBuddy-Only", "exposed": False,
         "bindings": {"workbuddy": {"modelId": "wb-only", "enabled": True}}},
    ]},
    "upstreams": [{"id": "u1", "name": "上游一"}],
}


def test_catalog_summary_counts_bindings(monkeypatch):
    monkeypatch.setattr(model_catalog, "get_platform", lambda: STORE)
    entries = model_catalog._platform_models()
    s = model_catalog.catalog_summary(entries)
    assert s["total"] == 2
    assert s["exposed"] == 1
    assert s["merged"] == 1
    assert s["byPlatform"]["minimax"] == {"total": 1, "enabled": 1}
    assert s["byPlatform"]["trae"] == {"total": 1, "enabled": 0}
    assert s["byPlatform"]["workbuddy"] == {"total": 1, "enabled": 1}
    assert s["platforms"] == ["minimax", "trae", "workbuddy"]


def test_platform_catalog_exposes_entries_and_summary(monkeypatch):
    monkeypatch.setattr(model_catalog, "get_platform", lambda: STORE)
    cat = model_catalog.platform_catalog()
    assert len(cat["entries"]) == 2
    assert cat["summary"]["total"] == len(cat["entries"])


def test_platform_models_route_returns_entries_and_summary(monkeypatch):
    monkeypatch.setattr(platform_settings, "_require_admin", lambda request: ({"name": "admin"}, None))
    monkeypatch.setattr(platform_settings, "platform_catalog",
                        lambda: model_catalog.platform_catalog())
    monkeypatch.setattr(model_catalog, "get_platform", lambda: STORE)
    monkeypatch.setattr(platform_settings, "get_platform", lambda: STORE)
    out = asyncio.run(platform_settings.api_platform_models(None))
    assert {"entries", "summary", "models", "upstreams"} <= set(out)
    assert len(out["entries"]) == 2
    assert out["summary"]["total"] == len(out["entries"])
    # models 保留给旧调用方，必须与 entries 是同一批条目
    assert out["models"] == out["entries"]
    assert out["upstreams"] == STORE["upstreams"]


def test_limited_free_models_get_minus_free_suffix():
    """限时免费模型（binding.promos 里有生效的 discountMultiplier==0）公开 id 带 -free 后缀。"""
    import time
    now = int(time.time() * 1000)
    def _entry(mid, promos):
        return {"id": mid, "name": mid, "exposed": True,
                "bindings": {"workbuddy": {"modelId": mid, "enabled": True, "creditMultiplier": 0.0,
                                           "input": ["text", "image"], "promos": promos}}}
    free = _entry("hy4.1-flash", [{"id": "hy4-flash-free-trial-202612", "label": "限时免费",
                                   "discountMultiplier": 0,
                                   "schedule": {"validFrom": now - 1000, "validUntil": now + 86400000}}])
    it = model_catalog._model_item(free, "workbuddy", "wb")
    assert it["id"] == "hy4.1-flash-wb-free"
    assert "限时免费" in it["name"]
    # 窗口过期后不再带后缀（限时）
    expired = dict(free, bindings={"workbuddy": dict(free["bindings"]["workbuddy"],
              promos=[{"id": "x", "discountMultiplier": 0,
                       "schedule": {"validFrom": now - 2000, "validUntil": now - 1000}}])})
    assert model_catalog._model_item(expired, "workbuddy", "wb")["id"] == "hy4.1-flash-wb"
    # 非限时免费（无 promo / 只是折扣）不带 -free
    plain = _entry("hy4.1-flash", [{"id": "d", "discountMultiplier": 0.5}])
    assert model_catalog._model_item(plain, "workbuddy", "wb")["id"] == "hy4.1-flash-wb"
