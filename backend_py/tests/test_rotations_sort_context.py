"""三项产品需求回归测试：轮换策略、模型稳定排序、上下文长度选择。"""
import asyncio
import importlib.util
import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import model_catalog, gateway, rotation_hub, rotation_fallback
from app.routers import gateway as gateway_router

_PLUGIN_PATH = Path(__file__).resolve().parents[2] / "plugins" / "account-rotation" / "backend" / "plugin.py"
_spec = importlib.util.spec_from_file_location("account_rotation_under_test", _PLUGIN_PATH)
rotation_state = importlib.util.module_from_spec(_spec)
assert _spec and _spec.loader
_spec.loader.exec_module(rotation_state)


def _acc(aid, **kw):
    base = {"id": aid, "platform": "WorkBuddy", "healthy": True, "priority": 100, "weight": 1}
    base.update(kw)
    return base


def test_rotation_priority_levels_and_missing_last():
    data = {"settings": {"accountRotationEnabled": True, "accountRotationStrategy": "priority",
                         "accountRotationPriorityLevels": [{"field": "priority", "direction": "asc"}]},
            "accounts": []}
    accs = [_acc("a", priority=50), _acc("b", priority=10), _acc("c")]
    out = rotation_state.order_accounts(accs, data, None)
    assert [a["id"] for a in out] == ["b", "a", "c"]


def test_rotation_desc_and_custom_strategy():
    data = {"settings": {"accountRotationStrategy": "cs_1"},
            "customStrategies": [{"id": "cs_1", "name": "余额多优先",
                                  "levels": [{"field": "balance", "direction": "desc"}]}],
            "accounts": []}
    accs = [_acc("a", balance=10), _acc("b", balance=50), _acc("c", balance=None)]
    out = rotation_state.order_accounts(accs, data, None)
    assert [a["id"] for a in out][:2] == ["b", "a"] and out[-1]["id"] == "c"


def test_rotation_model_level_strategy_overrides_global():
    data = {"settings": {"accountRotationStrategy": "priority"}, "accounts": []}
    accs = [_acc("a", priority=1), _acc("b", priority=100)]
    entry = {"rotation": {"strategy": "least-recently-used"}}
    # 没有任何 lastUsedAt，两者同层；顺序按原顺序稳定
    out = rotation_state.order_accounts(accs, data, entry)
    assert {a["id"] for a in out} == {"a", "b"}
    data2 = {"settings": {"accountRotationEnabled": False, "accountRotationStrategy": "priority"}, "accounts": []}
    out2 = rotation_state.order_accounts([_acc("a", healthy=False), _acc("b", healthy=True)], data2, None)
    assert len(out2) == 2


def test_rotation_runtime_round_robin_and_weighted():
    data = {"settings": {"accountRotationStrategy": "round-robin"}, "accounts": []}
    accs = [_acc("a"), _acc("b")]
    rotation_state.record_rotation(accs[0], True)
    out = rotation_state.order_accounts(accs, data, None)
    assert out[0]["id"] == "b"  # 最久未用的先上
    data_w = {"settings": {"accountRotationStrategy": "weighted"}, "accounts": []}
    out_w = rotation_state.order_accounts(accs, data_w, None)
    assert {a["id"] for a in out_w} == {"a", "b"}


def test_rotation_gateway_uses_strategy(monkeypatch):
    data = {"accounts": [_acc("a", priority=100, platform="WorkBuddy"),
                         _acc("b", priority=1, platform="WorkBuddy")],
            "settings": {"accountRotationStrategy": "priority",
                         "accountRotationPriorityLevels": [{"field": "priority", "direction": "asc"}]}}
    monkeypatch.setattr(gateway, "get_platform", lambda: data)
    rotation_hub.clear()
    rotation_hub.register("account-rotation-test", {
        "order_accounts": rotation_state.order_accounts,
        "record_rotation": rotation_state.record_rotation,
    })
    try:
        out = gateway._order_accounts(data["accounts"], data, None)
    finally:
        rotation_hub.clear()
    assert [a["id"] for a in out] == ["b", "a"]


def test_fallback_order_highest_balance_first_without_plugin(monkeypatch):
    """核心兜底：没有轮换插件时，同模型候选里积分余额最多的账号排第一。"""
    rotation_hub.clear()
    data = {"accounts": [], "settings": {}}
    accs = [_acc("a", balance=10), _acc("b", balance=50), _acc("c", balance=None), _acc("d", balance=30)]
    out = rotation_fallback.order_accounts(accs, data, None)
    assert [a["id"] for a in out] == ["b", "d", "a", "c"]
    # 冷却中的账号排到最后，不抢占积分正常的账号
    accs2 = [_acc("x", balance=999, cooldownUntil=int((__import__("time").time() + 600) * 1000)),
             _acc("y", balance=5)]
    out2 = rotation_fallback.order_accounts(accs2, data, None)
    assert [a["id"] for a in out2] == ["y", "x"]


def test_gateway_fallback_used_when_plugin_absent(monkeypatch):
    rotation_hub.clear()
    data = {"accounts": [_acc("low", balance=1), _acc("high", balance=99)], "settings": {}}
    monkeypatch.setattr(gateway, "get_platform", lambda: data)
    out = gateway._order_accounts(data["accounts"], data, None)
    assert [a["id"] for a in out] == ["high", "low"]


def test_rotation_plugin_load_registers_engine_and_routes():
    routes = {}

    class _Ctx:
        def register_route(self, method, path, handler):
            routes[(method.upper(), path)] = handler

    rotation_hub.clear()
    try:
        rotation_state.on_load(_Ctx())
        assert rotation_hub.plugins() == ["account-rotation"]
        assert callable((rotation_hub.get("account-rotation") or {}).get("order_accounts"))
        assert ("GET", "/api/platform/account-rotation") in routes
        assert ("PATCH", "/api/platform/account-rotation") in routes
        assert ("POST", "/api/platform/account-rotation/reset") in routes
        assert ("POST", "/api/platform/accounts/{account_id}/rotation/reset") in routes
    finally:
        rotation_hub.clear()


def test_model_entry_and_item_stable_sort():
    entries = [
        {"id": "zeta-v2", "name": "Zeta", "bindings": {"trae": {}}},
        {"id": "alpha-v1.10", "name": "Alpha", "bindings": {"workbuddy": {}}},
        {"id": "alpha-v1.2", "name": "Alpha", "bindings": {"workbuddy": {}}},
    ]
    out = model_catalog.sorted_entries(entries)
    assert [e["id"] for e in out] == ["alpha-v1.2", "alpha-v1.10", "zeta-v2"]
    items = [model_catalog._model_item(e, list(e["bindings"])[0], "t") for e in entries]
    items.sort(key=model_catalog.model_item_sort_key)
    assert [i["platform"] for i in items] == ["workbuddy", "workbuddy", "trae"]


def test_context_options_exposed_and_validated():
    entry = {"id": "m", "name": "M", "bindings": {"workbuddy": {
        "contextWindow": 1000000, "contextOptions": [200000, 1000000, 2000000]}}}
    item = model_catalog._model_item(entry, "workbuddy", "tag")
    assert item["context_length"] == 1000000
    assert item["context_length_options"] == [200000, 1000000, 2000000]
    assert item["default_context_length"] == 1000000
    b = entry["bindings"]["workbuddy"]
    assert model_catalog.validate_context_length({"context_length": 2000000}, b) == (2000000, "")
    val, err = model_catalog.validate_context_length({"context_length": 123}, b)
    assert val is None and "200000" in err
    assert model_catalog.validate_context_length({"context_length": "abc"}, b)[1]
    assert model_catalog.validate_context_length({}, b) == (None, "")
    # 未声明选项时不限制
    assert model_catalog.validate_context_length({"context_length": 500}, {"contextWindow": 1000000}) == (500, "")


def test_relay_models_sorted_and_auto_first(monkeypatch):
    from app.routers import gateway as gr
    store = {"settings": {"autoModesEnabled": False}, "models": {"entries": [
        {"id": "z-model", "name": "Zed", "exposed": True, "bindings": {"trae": {"enabled": True}}},
        {"id": "a-model", "name": "Alpha", "exposed": True, "bindings": {"workbuddy": {"enabled": True}}},
    ]}}
    monkeypatch.setattr(gr, "get_platform", lambda: store)
    monkeypatch.setattr(gr, "_platform_models", lambda: store["models"]["entries"])
    monkeypatch.setattr(gr, "_relay_identity", lambda request: {"id": "k"})
    monkeypatch.setattr(gr, "_platform_tag", lambda p: p)
    res = asyncio.run(gr.relay_models(None))
    assert [m["id"] for m in res["data"]] == ["a-model-workbuddy", "z-model-trae"]


def test_platform_catalog_sorted(monkeypatch):
    store = {"models": {"entries": [
        {"id": "b", "name": "Beta", "bindings": {"workbuddy": {}}},
        {"id": "a", "name": "Alpha", "bindings": {"workbuddy": {}}},
    ]}}
    monkeypatch.setattr(model_catalog, "get_platform", lambda: store)
    cat = model_catalog.platform_catalog()
    assert [e["id"] for e in cat["entries"]] == ["a", "b"]


def test_dispatch_validates_context_length(monkeypatch):
    entry = {"id": "m", "platform": "workbuddy", "upstreamModel": "m",
             "binding": {"contextOptions": [100000, 200000]}}
    calls = []
    seen_bodies = []

    async def fake_provider(request, vkey, entry, model, body, path, started, provider=None, context_length=None):
        # 新契约：context_length 不进 body，走独立关键字参数；body 已被网关剥离
        calls.append(context_length if context_length is not None else body.get("context_length"))
        seen_bodies.append(dict(body))
        return {"choices": [{"message": {"content": "ok"}}]}

    from app import provider_hub
    monkeypatch.setattr(provider_hub, "get", lambda p: {"relay": fake_provider})
    res = asyncio.run(gateway._dispatch_entry(None, {"id": "k"}, entry, "m",
                                              {"messages": [{"role": "user", "content": "hi"}], "context_length": 200000},
                                              "/v1/chat/completions", 0.0))
    assert res["choices"][0]["message"]["content"] == "ok" and calls == [200000]
    assert seen_bodies and "context_length" not in seen_bodies[0]
    try:
        asyncio.run(gateway._dispatch_entry(None, {"id": "k"}, entry, "m",
                                            {"messages": [{"role": "user", "content": "hi"}], "context_length": 999},
                                            "/v1/chat/completions", 0.0))
        assert False, "应抛出 invalid_context_length"
    except gateway.RelayError as exc:
        assert exc.status == 400 and exc.code == "invalid_context_length"

def test_provider_order_from_config_and_defaults(monkeypatch):
    store = {"settings": {"providerOrder": ["trae", "workbuddy"]}, "models": {"entries": []}}
    monkeypatch.setattr(model_catalog, "get_platform", lambda: store)
    assert model_catalog.provider_order(store)[:2] == ["trae", "workbuddy"]
    # 默认顺序：workbuddy → trae
    store2 = {"settings": {}, "models": {"entries": []}}
    assert model_catalog.provider_order(store2)[:2] == ["workbuddy", "trae"]
    # settings.rotation.platformOrder 也作为供应商顺序来源
    store3 = {"settings": {"rotation": {"platformOrder": ["trae", "workbuddy"]}}, "models": {"entries": []}}
    assert model_catalog.provider_order(store3)[:2] == ["trae", "workbuddy"]
    # 默认顺序覆盖全部平台：WorkBuddy → Trae → MiniMax → DeepSeek web
    store4 = {"settings": {}, "models": {"entries": []}}
    assert model_catalog.provider_order(store4)[:4] == ["workbuddy", "trae", "minimax"]


def test_same_name_sorted_by_version():
    data = {"settings": {"providerOrder": ["workbuddy", "trae"]}, "models": {"entries": []}}
    rank = model_catalog.provider_rank_map(data)
    items = [
        {"id": "glm-5.10-workbuddy", "platform": "workbuddy", "base_name": "GLM-5.10"},
        {"id": "glm-5.1-workbuddy", "platform": "workbuddy", "base_name": "GLM-5.1"},
        {"id": "glm-5.2-workbuddy", "platform": "workbuddy", "base_name": "GLM-5.2"},
    ]
    out = sorted(items, key=lambda it: model_catalog.model_item_sort_key(it, rank))
    assert [i["id"] for i in out] == ["glm-5.1-workbuddy", "glm-5.2-workbuddy", "glm-5.10-workbuddy"]


def test_provider_order_items_grouped_before_name():
    data = {"settings": {"providerOrder": ["trae", "workbuddy"]}, "models": {"entries": []}}
    rank = model_catalog.provider_rank_map(data)
    items = [
        {"id": "aaa-workbuddy", "platform": "workbuddy", "base_name": "AAA"},
        {"id": "zzz-trae", "platform": "trae", "base_name": "ZZZ"},
    ]
    out = sorted(items, key=lambda it: model_catalog.model_item_sort_key(it, rank))
    assert [i["platform"] for i in out] == ["trae", "workbuddy"]
