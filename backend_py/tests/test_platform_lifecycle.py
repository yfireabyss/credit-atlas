"""插件卸载的平台级联清理：账号/模型绑定/不可用/签到/钩子全清，幂等。"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend_py"))

from app import provider_hub  # noqa: E402
from app.platform_lifecycle import cleanup_platform_state  # noqa: E402


def _install_memory_platform(monkeypatch, data: dict):
    """update_platform 走内存拷贝，避免测试写真实 platform.json。"""
    import copy
    cur = copy.deepcopy(data)

    def fake_get():
        return copy.deepcopy(cur)

    def fake_update(mutate):
        nonlocal cur
        d = copy.deepcopy(cur)
        out = mutate(d)
        cur = d
        return out

    monkeypatch.setattr("app.platform_lifecycle.get_platform", fake_get)
    monkeypatch.setattr("app.platform_lifecycle.update_platform", fake_update)


def _snapshot(data: dict) -> dict:
    return {
        "bindings": [p for e in (data.get("models") or {}).get("entries", [])
                     for p in (e.get("bindings") or {})],
        "entries": len((data.get("models") or {}).get("entries", [])),
        "accounts": [a.get("platform") for a in data.get("accounts", [])],
        "availability": [v.get("platform") for v in (data.get("accountAvailability") or {}).values()],
        "checkins": [c.get("platform") for c in data.get("checkins", [])],
        "hooks": sorted(provider_hub.all().keys()),
    }


def test_cleanup_removes_all_traces(monkeypatch):
    provider_hub.register("ghost", {"platform": "Ghost"})
    data = {
        "models": {"entries": [
            {"id": "m-ghost", "bindings": {"ghost": {"modelId": "g", "enabled": True}}},
            {"id": "m-keep", "bindings": {"ghost": {"modelId": "k"}, "minimax": {"modelId": "k2"}}},
        ]},
        "accounts": [
            {"id": "a1", "platform": "Ghost", "account": "g1"},
            {"id": "a2", "platform": "MiniMax", "account": "m1"},
        ],
        "accountAvailability": {
            "k1": {"platform": "Ghost", "accountId": "a1", "reason": "rate_limit"},
            "k2": {"platform": "minimax", "accountId": "a2", "reason": "balance"},
        },
        "checkins": [
            {"platform": "Ghost", "accountId": "a1"},
            {"platform": "minimax", "accountId": "a2"},
        ],
    }
    _install_memory_platform(monkeypatch, data)
    removed = cleanup_platform_state({"ghost"})
    assert removed["bindings"] == 2   # m-ghost 整条 + m-keep 的 ghost binding
    assert removed["entries"] == 1    # m-ghost binding 清空 → 整条移除
    assert removed["accounts"] == 1
    assert removed["availability"] == 1
    assert removed["checkins"] == 1
    assert removed["hooks"] == 1
    assert "ghost" not in provider_hub.all()


def test_cleanup_idempotent(monkeypatch):
    provider_hub.register("ghost2", {"platform": "Ghost2"})
    data = {"accounts": [{"id": "a", "platform": "ghost2"}], "checkins": [], "models": {}}
    _install_memory_platform(monkeypatch, data)
    r1 = cleanup_platform_state({"ghost2"})
    r2 = cleanup_platform_state({"ghost2"})
    assert r1["accounts"] == 1 and r2["accounts"] == 0
    assert provider_hub.get("ghost2") is None


def test_platform_name_variants_match(monkeypatch):
    """providerName 与插件 id 两种写法都要能清。"""
    data = {"accounts": [{"id": "a", "platform": "WorkBuddy"}],
            "checkins": [{"platform": "workbuddy"}], "models": {}}
    _install_memory_platform(monkeypatch, data)
    r = cleanup_platform_state({"workbuddy", "workbuddy"})
    assert r["accounts"] == 1 and r["checkins"] == 1
