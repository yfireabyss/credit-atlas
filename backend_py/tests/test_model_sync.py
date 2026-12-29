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


def test_sync_fills_capability_defaults_even_without_models(monkeypatch):
    store = {"models": {"entries": [
        {"id": "trae-only", "name": "TraeOnly", "exposed": True,
         "bindings": {"trae": {"modelId": "trae-only", "enabled": True}}},
        {"id": "with-caps", "name": "WithCaps", "exposed": True,
         "bindings": {"trae": {"modelId": "with-caps", "enabled": True,
                               "input": ["text"], "tools": False}}},
    ]}}
    monkeypatch.setattr(model_sync, "get_platform", lambda: store)
    monkeypatch.setattr(model_sync, "save_platform", lambda d: None)
    # 插件没有声明任何 models（Trae 现状）：已有绑定也要补齐默认能力
    model_sync.sync_plugin_models({"manifests": [{"id": "trae", "models": []}]})
    entries = {e["id"]: e for e in store["models"]["entries"]}
    b = entries["trae-only"]["bindings"]["trae"]
    assert b["input"] == ["text", "image"] and b["tools"] is True
    # 显式配置过的能力不被覆盖
    c = entries["with-caps"]["bindings"]["trae"]
    assert c["input"] == ["text"] and c["tools"] is False


def test_sync_refreshes_plugin_owned_capabilities(monkeypatch):
    """插件自己声明的绑定（pluginManaged）能力字段随清单刷新：改了上下文窗口/思考档位能自动生效。"""
    store = {"models": {"entries": [
        {"id": "deepseek-web-chat", "name": "DeepSeek web端 · 对话", "exposed": True,
         "bindings": {"deepseek-web": {"modelId": "deepseek-chat", "enabled": True,
                                       "pluginManaged": "deepseek-web",
                                       "contextWindow": 128000,
                                       "reasoning": {"supportedEfforts": ["low", "medium", "high"]}}}},
    ]}}
    monkeypatch.setattr(model_sync, "get_platform", lambda: store)
    monkeypatch.setattr(model_sync, "save_platform", lambda d: None)
    result = {"manifests": [{"id": "deepseek-web", "models": [
        {"id": "deepseek-web-chat", "modelId": "deepseek-chat", "contextWindow": 1000000,
         "reasoning": {"supportedEfforts": ["high"]}},
    ]}]}
    model_sync.sync_plugin_models(result)
    b = store["models"]["entries"][0]["bindings"]["deepseek-web"]
    assert b["contextWindow"] == 1000000
    assert b["reasoning"]["supportedEfforts"] == ["high"]
    # 用户可改字段（启用状态）不被覆盖
    assert b["enabled"] is True and b["modelId"] == "deepseek-chat"
