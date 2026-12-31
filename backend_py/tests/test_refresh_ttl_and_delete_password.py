"""MiniMax refreshToken 1 天口径排期 + 删除账号需登录密码。"""
import asyncio
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import refresh_scheduler as rs


def test_refresh_token_expiry_triggers_due_before_expiry():
    now = int(time.time() * 1000)
    h = 3600 * 1000
    data = {"accounts": [{
        "id": "acc_1", "accountId": "acc_1", "account": "18600000000", "platform": "MiniMax",
        "enabled": True, "present": True, "refreshable": True,
        "expiresAtMs": now + 10 * h,        # accessToken 10h 后到期，尚未进 25% 窗口
        "obtainedAtMs": now,
        "refreshExpiresAtMs": now + 20 * h,  # refreshToken 寿命 20h，还剩 20h → 未进窗口
    }]}
    due = rs._due_account_ids(data, force=False)
    assert "acc_1" not in due.get("minimax", set())
    # refreshToken 12h 寿命、已过 9h（剩 3h ≤ 25% 窗口）→ 必须续期
    data2 = {"accounts": [{
        "id": "acc_1", "accountId": "acc_1", "account": "18600000000", "platform": "MiniMax",
        "enabled": True, "present": True, "refreshable": True,
        "expiresAtMs": now + 3 * h, "obtainedAtMs": now - 9 * h,
        "refreshExpiresAtMs": now + 3 * h,
    }]}
    due2 = rs._due_account_ids(data2, force=False)
    assert "minimax" in due2 and "acc_1" in due2["minimax"]


def test_minimax_12h_access_token_window_is_3h():
    """MiniMax access 12h 寿命 → 续期窗口 3h（不是旧口径的 1h），已过 9h 即进入窗口。"""
    from app import refresh_scheduler as rs2
    now = int(time.time() * 1000)
    h = 3600 * 1000
    data = {"accounts": [{
        "id": "acc_2", "accountId": "acc_2", "account": "18600000000", "platform": "MiniMax",
        "enabled": True, "present": True, "refreshable": True,
        "expiresAtMs": now + 3 * h, "obtainedAtMs": now - 9 * h,
        "refreshExpiresAtMs": now + 15 * h,
    }]}
    due = rs2._due_account_ids(data, force=False)
    assert "acc_2" in due.get("minimax", set())


def test_refresh_token_expiry_far_away_not_due():
    now = int(time.time() * 1000)
    data = {"accounts": [{
        "id": "acc_1", "accountId": "acc_1", "account": "18600000000", "platform": "MiniMax",
        "enabled": True, "present": True, "refreshable": True,
        "expiresAtMs": now + 20 * 3600 * 1000,
        "obtainedAtMs": now,
        "refreshExpiresAtMs": now + 20 * 3600 * 1000,
    }]}
    due = rs._due_account_ids(data, force=False)
    assert "minimax" not in due or "acc_1" not in due.get("minimax", set())


class _Req:
    def __init__(self, body):
        self._body = body

    async def json(self):
        return self._body


def test_delete_account_requires_login_password(monkeypatch):
    from app.routers import accounts as acc_r
    from app import platform_state
    from app import security

    store = {"accounts": [{"id": "a1", "account": "acc1", "platform": "MiniMax"}]}
    monkeypatch.setattr(acc_r, "_require_admin", lambda req: ({"username": "fireabyss"}, None))
    monkeypatch.setattr(acc_r, "get_platform", lambda: store)
    saved = {}
    monkeypatch.setattr(acc_r, "save_platform", lambda d: saved.update(d))

    # 缺密码 → 400，不删
    res = asyncio.run(acc_r.api_platform_account_delete("a1", _Req({})))
    assert getattr(res, "status_code", 200) == 400
    assert len(store["accounts"]) == 1

    # 密码错 → 403，不删
    monkeypatch.setattr(security, "check_user_password", lambda u, p: False)
    res = asyncio.run(acc_r.api_platform_account_delete("a1", _Req({"password": "wrong"})))
    assert getattr(res, "status_code", 200) == 403
    assert len(store["accounts"]) == 1

    # 密码对 → 删除
    monkeypatch.setattr(security, "check_user_password", lambda u, p: u == "fireabyss" and p == "right")
    res = asyncio.run(acc_r.api_platform_account_delete("a1", _Req({"password": "right"})))
    assert res.get("ok") is True
    assert store["accounts"] == []


def test_plugin_token_store_wrapper_passes_refreshed_at_ms():
    """插件 token_store.put_refresh 必须接受并透传 refreshed_at_ms（曾因缺参导致刷新回写失败）。"""
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    for pid, sub in (("minimax", "minimax_impl"), ("trae", "trae_impl")):
        src = open(os.path.join(root, "plugins", pid, "backend", sub, "token_store.py"), encoding="utf-8").read()
        assert "refreshed_at_ms: int = 0" in src, sub
        assert "refreshed_at_ms=refreshed_at_ms" in src, sub


def test_minimax_pool_protects_token_fields(tmp_path, monkeypatch):
    """token 字段写保护：非授权写入（清理/同步等）不得改动 refreshToken 等字段。"""
    from minimax_impl import pool
    p = tmp_path / "pool.json"
    monkeypatch.setattr(pool, "pool_path", lambda: str(p))
    monkeypatch.setattr(pool, "_token_store", lambda: None)
    base = {"accounts": [{"id": "a1", "label": "186", "credential": {
        "accessToken": "at1", "refreshToken": "rt1", "expiresAtMs": 111,
        "refreshExpiresAtMs": 222, "obtainedAtMs": 333}}]}
    pool.write_pool(base, allow_token_change=True)
    # 非授权写入（默认）带着改过的 token 字段 → 应被还原
    bad = {"accounts": [{"id": "a1", "label": "186", "credential": {
        "accessToken": "at2", "refreshToken": "rt2", "expiresAtMs": 999,
        "refreshExpiresAtMs": 888, "obtainedAtMs": 777}}]}
    pool.write_pool(bad)
    import json
    got = json.load(open(str(p), encoding="utf-8"))["accounts"][0]["credential"]
    assert got["refreshToken"] == "rt1" and got["expiresAtMs"] == 111
    assert got["refreshExpiresAtMs"] == 222 and got["obtainedAtMs"] == 333
    assert got["accessToken"] == "at2"  # accessToken 不在保护集（每次请求都会用它，无需保护）
    # 授权写入才能改
    pool.write_pool(bad, allow_token_change=True)
    got2 = json.load(open(str(p), encoding="utf-8"))["accounts"][0]["credential"]
    assert got2["refreshToken"] == "rt2" and got2["expiresAtMs"] == 999
