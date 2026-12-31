"""WorkBuddy / MiniMax 前端重新授权：token 与 refreshToken 落盘回归测试。

覆盖三类事故：
1. WorkBuddy token_store.get_refresh 引用未定义 PLATFORM → 永远读不到 refreshToken；
2. MiniMax write_pool 原地清空内存凭据 → sync_accounts 重建账号行时 refreshable=False；
3. WB 手动导入（/ 入库失败回退）把 refreshToken 写丢；
4. 插件自持会话轮询被其它插件的 login_poll 返回值提前截断。
"""
from __future__ import annotations

import asyncio
import json
import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
for p in (os.path.join(ROOT, "backend_py"), os.path.join(ROOT, "plugins")):
    if p not in sys.path:
        sys.path.insert(0, p)

from app import config as app_config  # noqa: E402

from minimax_impl import login as mm_login  # noqa: E402
from minimax_impl import pool as mm_pool  # noqa: E402
from minimax_impl import token_store as mm_ts  # noqa: E402
from workbuddy_impl import credential as wb_cred  # noqa: E402
from workbuddy_impl import login as wb_login  # noqa: E402
from workbuddy_impl import token_store as wb_ts  # noqa: E402


@pytest.fixture()
def sandbox(tmp_path, monkeypatch):
    cred_dir = tmp_path / "credentials"
    cred_dir.mkdir()
    data_file = tmp_path / "platform.json"
    data_file.write_text(json.dumps({"version": 2, "settings": {}, "accounts": []}), encoding="utf-8")
    monkeypatch.setattr(app_config.settings, "cred_dir", str(cred_dir))
    monkeypatch.setenv("PLATFORM_FILE", str(data_file))
    return cred_dir


def _platform():
    return json.loads(open(os.environ["PLATFORM_FILE"], encoding="utf-8").read())


# ---------------- MiniMax ----------------

def test_minimax_persist_account_keeps_refreshable_true_and_current_id(sandbox, monkeypatch):
    store: dict[str, str] = {}

    def fake_enabled():
        return True

    def fake_get_refresh(uid):
        return store.get(uid, "")

    def fake_put_refresh(uid, rt, **kw):
        store[uid] = rt
        return True

    def fake_hydrate(uid, cred):
        if store.get(uid):
            cred["refreshToken"] = store[uid]
        return cred

    monkeypatch.setattr(mm_ts, "enabled", fake_enabled)
    monkeypatch.setattr(mm_ts, "get_refresh", fake_get_refresh)
    monkeypatch.setattr(mm_ts, "put_refresh", fake_put_refresh)
    monkeypatch.setattr(mm_ts, "hydrate", fake_hydrate)

    # 生产态：池里已有同手机号账号（旧 id），文件里 refreshToken 为空、令牌在库里
    pool_file = sandbox / ".minimax-code-pool.json"
    pool_file.write_text(json.dumps({
        "schemaVersion": 1, "enabled": True, "currentId": "acc_old",
        "accounts": [{
            "id": "acc_old", "label": "18653762913",
            "credential": {"accessToken": "old-at", "refreshToken": "",
                           "expiresAtMs": 1, "obtainedAtMs": 1},
        }],
    }), encoding="utf-8")
    store["acc_old"] = "rt-old"

    res = mm_login.persist_account({
        "account": "18653762913", "accountId": "GqLZQqAv5xmK",
        "accessToken": "new-at", "refreshToken": "rt-new", "expiresAtMs": 1799999999999,
    })
    assert res["accountId"] == "acc_old", "同手机号重授权应复用池里稳定 id"
    assert store["acc_old"] == "rt-new", "新 refreshToken 必须写入加密库"

    pool_doc = json.loads(pool_file.read_text(encoding="utf-8"))
    assert pool_doc["currentId"] == "acc_old", "sync_accounts 不得丢池顶层字段"
    assert len(pool_doc["accounts"]) == 1
    assert pool_doc["accounts"][0]["credential"]["refreshToken"] == "", "池文件不得落明文 refreshToken"
    assert pool_doc["accounts"][0]["credential"]["accessToken"] == "new-at"

    rows = [a for a in _platform()["accounts"] if a.get("platform") == "MiniMax"]
    assert len(rows) == 1
    assert rows[0]["refreshable"] is True, "重授权后账号行应可续期（refreshable=True）"
    assert rows[0]["accountId"] == "acc_old"


def test_minimax_write_pool_falls_back_to_plaintext_when_store_fails(sandbox, monkeypatch):
    """令牌库写入失败时不能把 refreshToken 从文件里清掉（否则令牌彻底丢失）。"""
    monkeypatch.setattr(mm_ts, "enabled", lambda: True)
    monkeypatch.setattr(mm_ts, "get_refresh", lambda uid: "")
    monkeypatch.setattr(mm_ts, "put_refresh", lambda uid, rt, **kw: False)

    mm_pool.upsert({"id": "acc_x", "label": "18600000000"},
                   {"accessToken": "at", "refreshToken": "rt-1", "expiresAtMs": 5})
    doc = json.loads((sandbox / ".minimax-code-pool.json").read_text(encoding="utf-8"))
    assert doc["accounts"][0]["credential"]["refreshToken"] == "rt-1"


def test_minimax_write_pool_does_not_mutate_caller_credential(sandbox, monkeypatch):
    monkeypatch.setattr(mm_ts, "enabled", lambda: True)
    monkeypatch.setattr(mm_ts, "get_refresh", lambda uid: "")
    monkeypatch.setattr(mm_ts, "put_refresh", lambda uid, rt, **kw: True)
    entry = mm_pool.upsert({"id": "acc_y", "label": "18600000001"},
                           {"accessToken": "at", "refreshToken": "rt-2", "expiresAtMs": 6})
    assert entry["credential"]["refreshToken"] == "rt-2"
    doc = json.loads((sandbox / ".minimax-code-pool.json").read_text(encoding="utf-8"))
    assert doc["accounts"][0]["credential"]["refreshToken"] == ""


# ---------------- WorkBuddy ----------------

def _wb_core(monkeypatch):
    class _Cfg:
        settings = app_config.settings
    monkeypatch.setattr(wb_cred, "core", lambda name: _Cfg() if name == "config" else None)


def test_workbuddy_manual_import_keeps_refresh_when_store_fails(tmp_path, monkeypatch):
    monkeypatch.setattr(app_config.settings, "cred_dir", str(tmp_path))
    _wb_core(monkeypatch)
    monkeypatch.setattr(wb_ts, "enabled", lambda: True)
    monkeypatch.setattr(wb_ts, "put", lambda *a, **k: False)

    out = wb_cred.save_manual_credential(
        "152****0001", "uid1", "at1",
        {"refreshToken": "rt1", "expiresAtMs": 1800000000000}, "aid1")
    assert out["ok"] is True and out["refreshStored"] is False
    # DSH 同款：vault 文件名 = sha256("workbuddy\0" + (uin ?? uid ?? nickname))[:24]
    from workbuddy_impl.login import workbuddy_account_id
    vid = workbuddy_account_id({"uid": "uid1", "nickname": "152****0001"})
    assert out["vaultAccountId"] == vid
    doc = json.loads((tmp_path / f"workbuddy-vault/cn/{vid}.json").read_text(encoding="utf-8"))
    assert doc["auth"]["refreshToken"] == "rt1", "入库失败必须回退文件明文，不能丢 refreshToken"
    assert doc["auth"]["expiresAt"] == 1800000000


def test_workbuddy_manual_import_clears_file_refresh_when_stored(tmp_path, monkeypatch):
    monkeypatch.setattr(app_config.settings, "cred_dir", str(tmp_path))
    _wb_core(monkeypatch)
    monkeypatch.setattr(wb_ts, "enabled", lambda: True)
    monkeypatch.setattr(wb_ts, "put", lambda *a, **k: True)

    out = wb_cred.save_manual_credential(
        "152****0001", "uid2", "at2",
        {"refreshToken": "rt2", "expiresAtMs": 1800000000000}, "aid2")
    assert out["refreshStored"] is True
    from workbuddy_impl.login import workbuddy_account_id
    vid = workbuddy_account_id({"uid": "uid2", "nickname": "152****0001"})
    doc = json.loads((tmp_path / f"workbuddy-vault/cn/{vid}.json").read_text(encoding="utf-8"))
    assert doc["auth"]["refreshToken"] == ""
    assert "rt2" not in json.dumps(doc)


def test_workbuddy_get_refresh_uses_platform_constant(monkeypatch):
    monkeypatch.setattr(wb_ts, "enabled", lambda: True)
    import app._token_crypto as crypto
    calls = []

    def fake_get_refresh(platform, uid):
        calls.append((platform, uid))
        return "rt-wb"

    monkeypatch.setattr(crypto, "get_refresh", fake_get_refresh)
    assert wb_ts.PLATFORM == "WorkBuddy"
    assert wb_ts.get_refresh("uid-wb") == "rt-wb"
    assert calls == [("WorkBuddy", "uid-wb")]


def test_workbuddy_hydrate_clears_stale_revoked(monkeypatch):
    monkeypatch.setattr(wb_ts, "enabled", lambda: True)
    monkeypatch.setattr(wb_ts, "get_refresh", lambda uid: "rt-x")
    monkeypatch.setattr(wb_ts, "load", lambda uid: {"refreshRevoked": False, "refreshRevokedAt": ""})
    auth = {"refreshToken": "", "refreshRevoked": True, "refreshRevokedAt": "2026-12-01T00:00:00.000Z"}
    out = wb_ts.hydrate("uid-x", auth)
    assert out["refreshToken"] == "rt-x"
    assert "refreshRevoked" not in out and "refreshRevokedAt" not in out


def test_workbuddy_reauth_stores_refresh_in_token_store_and_keeps_access_in_vault(sandbox, monkeypatch):
    calls = []
    monkeypatch.setattr(wb_ts, "enabled", lambda: True)
    monkeypatch.setattr(wb_ts, "put", lambda uid, access, refresh, **kw: (
        calls.append((uid, access, refresh, kw)) or True))
    res = wb_login.persist_account({
        "uid": "wb-uid-1", "nickname": "152****0001",
        "accessToken": "wb-at-new", "refreshToken": "wb-rt-new",
        "expiresAtMs": 1800000000000, "domain": "www.codebuddy.cn",
    })
    assert calls and calls[0][0] == "wb-uid-1"
    assert calls[0][1] == "" and calls[0][2] == "wb-rt-new"
    vdir = sandbox / "workbuddy-vault" / "cn"
    doc = json.loads(next(vdir.glob("*.json")).read_text(encoding="utf-8"))
    assert doc["auth"]["accessToken"] == "wb-at-new"
    assert doc["auth"]["refreshToken"] == "", "refreshToken 入库后 vault 文件不得留明文"
    rows = [a for a in _platform()["accounts"] if a.get("platform") == "WorkBuddy"]
    assert len(rows) == 1 and rows[0]["refreshable"] is True
    assert rows[0]["id"] == res["id"]


# ---------------- 插件轮询分发 ----------------

def test_plugin_login_poll_skips_non_state_results(monkeypatch):
    from app import account_login, provider_hub

    async def wb_poll(login_id):
        return {"done": False}  # 传字符串给核心会话 poll 的返回，不是自持会话契约

    async def mm_poll(login_id):
        return {"state": "done", "account": {"id": "mm-1"}}

    monkeypatch.setattr(provider_hub, "all", lambda: {
        "workbuddy": {"login_poll": wb_poll},
        "minimax": {"login_poll": mm_poll},
    })
    out = asyncio.run(account_login._plugin_login_poll("mm_test"))
    assert out["state"] == "done"
    assert out["account"]["id"] == "mm-1"


# ---------------- 热重载 ----------------

def test_token_store_reload_in_hot_reload_lists():
    wb_src = open(os.path.join(ROOT, "plugins", "workbuddy", "backend", "plugin.py"), encoding="utf-8").read()
    assert "token_store_mod = importlib.reload(token_store_mod)" in wb_src
    mm_src = open(os.path.join(ROOT, "plugins", "minimax", "backend", "plugin.py"), encoding="utf-8").read()
    assert "mm_token_store = importlib.reload(_mm_token_store)" in mm_src
