"""授权落库后的立即探测必须定位到账号行（否则账号停在前端「待检测」）。

根因链路：插件在 persist_account / sync_accounts 里按自己的口径重建账号行，
行 id = sha256(MiniMax:<poolId>/<label>/<file>)。核心 _probe_saved_account 若只用
授权返回体里的旧 id 定位，就会落空并静默返回 {}，账号因此停在
healthy=true 且无 lastProbeAt 的状态，前端徽章显示「待检测」，最长要等一轮
后台巡检（默认 10 分钟）才自愈。
"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import account_login as al


ROW_ID = "a" * 64


def _store():
    return {
        "accounts": [
            {"id": ROW_ID, "platform": "MiniMax", "account": "13800138001",
             "accountId": "acc_minimax_1", "present": True, "enabled": True,
             "healthy": True, "status": "active"},
            {"id": "other-row", "platform": "Trae", "account": "13800000000",
             "accountId": "trae_1", "present": True, "enabled": True,
             "healthy": True, "status": "active"},
        ]
    }


def test_probe_finds_rebuilt_row_by_identity_keys(monkeypatch):
    """插件换了行 id 后，立即探测仍要命中同一平台的那一行。"""
    store = _store()
    saved = []
    monkeypatch.setattr(al, "get_platform", lambda: store)

    def _fake_update(mutate):
        # 原子读-改-写接口的打桩：就地改 store 并返回 mutate 的返回值。
        r = mutate(store)
        saved.append(store)
        return r

    monkeypatch.setattr(al, "update_platform", _fake_update)

    async def fake_probe(acc):
        return {"ok": True, "status": "active", "error": ""}

    monkeypatch.setattr(al._probe, "probe_account", fake_probe)

    # 授权返回体里是插件重建前的旧 id，但带着真实 accountId / 手机号
    acc = {"id": "stale-id", "platform": "MiniMax",
           "account": "13800138001", "accountId": "acc_minimax_1", "phone": "13800138001"}
    out = asyncio.run(al._probe_saved_account("MiniMax", acc))

    assert out.get("lastProbeAt"), "立即探测必须写回 lastProbeAt，否则前端显示「待检测」"
    assert out.get("healthy") is True
    row = next(a for a in store["accounts"] if a["id"] == ROW_ID)
    assert row.get("lastProbeAt")
    assert len(saved) == 1


def test_probe_ignores_cross_platform_hit(monkeypatch):
    """身份键只命中别的平台的账号行时不能误探（限定平台）。"""
    store = _store()
    saved = []
    monkeypatch.setattr(al, "get_platform", lambda: store)

    def _fake_update(mutate):
        # 原子读-改-写接口的打桩：就地改 store 并返回 mutate 的返回值。
        r = mutate(store)
        saved.append(store)
        return r

    monkeypatch.setattr(al, "update_platform", _fake_update)

    async def fake_probe(acc):  # 不应被调用
        raise AssertionError("跨平台误探")

    monkeypatch.setattr(al._probe, "probe_account", fake_probe)

    acc = {"id": "stale-id", "platform": "MiniMax", "accountId": "trae_1"}
    out = asyncio.run(al._probe_saved_account("MiniMax", acc))
    assert out == {}
    assert saved == []


def test_probe_returns_empty_when_row_missing(monkeypatch):
    """完全定位不到时保持静默返回，不写盘、不抛异常。"""
    store = {"accounts": []}
    saved = []
    monkeypatch.setattr(al, "get_platform", lambda: store)
    monkeypatch.setattr(al, "save_platform", lambda d: saved.append(d))
    acc = {"id": "nope", "platform": "MiniMax", "accountId": "absent"}
    assert asyncio.run(al._probe_saved_account("MiniMax", acc)) == {}
    assert saved == []
