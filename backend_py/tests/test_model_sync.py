"""插件模型自动注册测试：插件 manifest.models 自动写入平台目录绑定。"""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import model_sync


def test_sync_plugin_models_adds_and_preserves(monkeypatch):
    store = {"models": {"entries": [
        {"id": "minimax-m4", "name": "MiniMax-M4", "exposed": True,
         "bindings": {"trae": {"modelId": "MiniMax-M4", "enabled": True}}},
    ]}}
    saved = []
    monkeypatch.setattr(model_sync, "get_platform", lambda: store)
    monkeypatch.setattr(model_sync, "save_platform", lambda d: saved.append(d))
    result = {"manifests": [{"id": "minimax", "tag": "mm", "capabilities": ["provider"], "models": [
        {"id": "minimax-m4", "name": "MiniMax-M4", "modelId": "MiniMax-M4"},
        {"id": "minimax-m4-highspeed", "name": "MiniMax-M4-Highspeed", "modelId": "MiniMax-M4-Highspeed",
         "contextWindow": 200000, "maxTokens": 8192},
    ]}]}
    n = model_sync.sync_plugin_models(result)
    assert n >= 2 and len(saved) == 1
    entries = {e["id"]: e for e in store["models"]["entries"]}
    assert entries["minimax-m4"]["bindings"]["minimax"]["modelId"] == "MiniMax-M4"
    assert entries["minimax-m4"]["bindings"]["minimax"]["enabled"] is True
    assert entries["minimax-m4"]["bindings"]["minimax"]["pluginManaged"] == "minimax"
    assert entries["minimax-m4"]["exposed"] is True
    hs = entries["minimax-m4-highspeed"]
    assert hs["exposed"] is True and hs["bindings"]["minimax"]["modelId"] == "MiniMax-M4-Highspeed"
    assert hs["bindings"]["minimax"]["maxTokens"] == 8192

    # 幂等：再次同步无新增保存
    saved.clear()
    assert model_sync.sync_plugin_models(result) == 0 and saved == []

    # 用户手动禁用的绑定不被覆盖
    entries["minimax-m4"]["bindings"]["minimax"]["enabled"] = False
    entries["minimax-m4"]["bindings"]["minimax"]["modelId"] = "custom-upstream"
    model_sync.sync_plugin_models(result)
    assert entries["minimax-m4"]["bindings"]["minimax"]["enabled"] is False
    assert entries["minimax-m4"]["bindings"]["minimax"]["modelId"] == "custom-upstream"
