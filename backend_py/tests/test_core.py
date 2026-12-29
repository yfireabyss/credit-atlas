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
