import os, sys, time
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app.config import settings
from app.db import Database
from app import store, gateway

def test_settings_defaults():
    assert settings.port == 3100
    assert settings.mysql_host == "credit-pool-service-mysql"
    assert "3100" in settings.public_base_url

def test_gateway_virtual_key_check(monkeypatch):
    monkeypatch.setattr(gateway.db, "one", lambda sql, args=None: None)
    assert gateway.verify_virtual_key("cp_test") is None
    assert gateway.verify_virtual_key("bad") is None

def test_store_monitor_snapshot(monkeypatch):
    monkeypatch.setattr(store.db, "query", lambda sql, args=None: [{"id": 1, "input_tokens": 10, "output_tokens": 5}])
    snap = store.monitor_snapshot()
    assert snap["callsPerMin"] == 1
    assert snap["inputTokensPerMin"] == 10


def test_model_item_defaults_vision_and_tools():
    from app import api
    # 绑定完全没有 input / tools → 默认识图 + 工具都可用
    item = api._model_item({"id": "m1", "name": "M1", "bindings": {"trae": {"modelId": "m1"}}}, "trae", "trae")
    assert item["input_modalities"] == ["text", "image"]
    assert item["capabilities"] == ["tools", "vision"]
    assert item["tools"] is True and item["supports_tools"] is True
    # 显式不含 image → 无 vision
    item2 = api._model_item({"id": "m2", "name": "M2", "bindings": {"trae": {"modelId": "m2", "input": ["text"]}}}, "trae", "trae")
    assert item2["capabilities"] == ["tools"]
    # 显式关闭工具 → 只有 vision
    item3 = api._model_item({"id": "m3", "name": "M3", "bindings": {"trae": {"modelId": "m3", "tools": False}}}, "trae", "trae")
    assert item3["capabilities"] == ["vision"]


def test_refresh_due_accounts_calls_plugin_hook(monkeypatch):
    import asyncio
    from app import api, provider_hub

    seen = {}

    async def fake_refresh(force=False, ahead_ms=None):
        seen["force"] = force
        seen["ahead_ms"] = ahead_ms
        return [{"platform": "MiniMax", "account": "152****0795", "ok": True,
                 "expiresAtMs": 1, "rotated": True}]

    provider_hub.clear()
    provider_hub.register("minimax", {"platform": "MiniMax", "refresh": fake_refresh})
    store = {"settings": {"refreshAheadMs": 604800000}, "accounts": []}
    monkeypatch.setattr(api, "get_platform", lambda: store)
    monkeypatch.setattr(api, "save_platform", lambda d: None)
    try:
        r = asyncio.run(api.refresh_due_accounts(force=False))
        assert seen["force"] is False and seen["ahead_ms"] == 604800000
        assert r["ok"] is True and r["platforms"]["minimax"]["refreshed"] == 1
        assert r["platforms"]["minimax"]["total"] == 1
    finally:
        provider_hub.clear()


def test_refresh_settings_defaults_enabled():
    from app import api
    s = api._refresh_settings()
    assert s["enabled"] is True and s["aheadMs"] == 604800000
    assert s["intervalMs"] >= 1000
