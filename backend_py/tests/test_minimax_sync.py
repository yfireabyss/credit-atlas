"""MiniMax 账号去重同步单测：同手机号只留一条，旧行不再残留孤儿。

场景：同一手机号重新授权会拿到新的 user_id，凭据池里因此可能同时存在
「旧记录（凭据 401 已过期）」与「新记录（凭据有效）」，控制台就会出现两个
同名账号，一个正常一个异常。
"""
import json
import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
for p in (os.path.join(ROOT, "backend_py"), os.path.join(ROOT, "plugins", "py")):
    if p not in sys.path:
        sys.path.insert(0, p)

from app import config as app_config  # noqa: E402
from minimax_impl import login as mm_login  # noqa: E402
from minimax_impl import pool as mm_pool  # noqa: E402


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


def _mm_rows():
    return [a for a in _platform()["accounts"] if a.get("platform") == "MiniMax"]


def test_same_phone_keeps_only_one_account(sandbox):
    # 旧记录：凭据已过期
    mm_pool.upsert({"id": "acc_old", "label": "13800138003"},
                   {"accessToken": "mmoat_old", "refreshToken": "mmort_old",
                    "expiresAtMs": 1798429054320, "obtainedAtMs": 1798385854320})
    # 新记录：同一手机号，凭据有效且更新
    mm_pool.upsert({"id": "acc_new", "label": "13800138003"},
                   {"accessToken": "mmoat_new", "refreshToken": "mmort_new",
                    "expiresAtMs": 1798586064765, "obtainedAtMs": 1798542864765})
    res = mm_login.sync_accounts()

    assert res["poolAccounts"] == 1
    assert res["platformRows"] == 1
    assert len(mm_pool.accounts()) == 1
    assert len(_mm_rows()) == 1
    # 保留的是凭据更新的那条；池 id 复用旧记录的稳定 id（只换凭据，不换账号身份）
    assert mm_pool.accounts()[0]["credential"]["accessToken"] == "mmoat_new"
    assert mm_pool.accounts()[0]["id"] == "acc_old"
    assert _mm_rows()[0]["account"] == "13800138003"
    assert _mm_rows()[0]["present"] is True


def test_sync_keeps_user_edited_fields(sandbox):
    mm_pool.upsert({"id": "acc_1", "label": "13800138001"}, {"accessToken": "mmoat_1"})
    mm_login.sync_accounts()
    # 模拟用户在控制台改过优先级与自动签到
    data = _platform()
    for row in data["accounts"]:
        if row.get("accountId") == "acc_1":
            row["priority"] = 42
            row["enabled"] = False
            row["checkin"] = {"enabled": False, "lastStatus": "claimed"}
    open(os.environ["PLATFORM_FILE"], "w", encoding="utf-8").write(json.dumps(data, ensure_ascii=False))

    mm_login.sync_accounts()
    row = _mm_rows()[0]
    assert row["priority"] == 42
    assert row["enabled"] is False
    assert row["checkin"]["lastStatus"] == "claimed"


def test_sync_removes_orphan_platform_rows(sandbox):
    mm_pool.upsert({"id": "acc_1", "label": "13800138001"}, {"accessToken": "mmoat_1"})
    mm_login.sync_accounts()
    # 手工塞一条凭据池里不存在的孤儿行
    data = _platform()
    data["accounts"].append({"id": "orphan", "platform": "MiniMax", "account": "MiniMax-",
                             "accountId": "mm-gone", "present": False, "healthy": False,
                             "status": "active"})
    open(os.environ["PLATFORM_FILE"], "w", encoding="utf-8").write(json.dumps(data, ensure_ascii=False))

    res = mm_login.sync_accounts()
    assert res["removedRows"] == 1
    assert len(_mm_rows()) == 1
    assert all(r.get("accountId") != "mm-gone" for r in _mm_rows())


def test_sync_preserves_refresh_token_chain(sandbox):
    """赢的记录没有 refreshToken 时，从输的记录补上（续期链不能断）。"""
    mm_pool.upsert({"id": "acc_old", "label": "13800138001"},
                   {"accessToken": "mmoat_old", "refreshToken": "mmort_old",
                    "expiresAtMs": 1, "obtainedAtMs": 1000})
    mm_pool.upsert({"id": "acc_new", "label": "13800138001"},
                   {"accessToken": "mmoat_new", "refreshToken": "",
                    "expiresAtMs": 2, "obtainedAtMs": 2000})
    mm_login.sync_accounts()
    cred = mm_pool.accounts()[0]["credential"]
    assert cred["accessToken"] == "mmoat_new"
    assert cred["refreshToken"] == "mmort_old"


def test_sync_keeps_other_platform_accounts(sandbox):
    data = _platform()
    data["accounts"].append({"id": "wb1", "platform": "WorkBuddy", "account": "152****0795",
                             "accountId": "wb-uid", "present": True, "healthy": True})
    open(os.environ["PLATFORM_FILE"], "w", encoding="utf-8").write(json.dumps(data, ensure_ascii=False))
    mm_pool.upsert({"id": "acc_1", "label": "13800138001"}, {"accessToken": "mmoat_1"})
    mm_login.sync_accounts()
    platforms = [a.get("platform") for a in _platform()["accounts"]]
    assert "WorkBuddy" in platforms
    assert platforms.count("MiniMax") == 1


def test_sync_keeps_previous_healthy_and_status(sandbox):
    """重新授权后 sync_accounts 重建全部 MiniMax 行时，不能把别家的异常状态冲成健康。"""
    data = _platform()
    data["accounts"].extend([
        {"id": "mm-bad", "platform": "MiniMax", "account": "13800138001",
         "accountId": "acc_bad", "present": True, "enabled": True,
         "healthy": False, "status": "invalid", "lastProbeAt": "2026-12-29T00:00:00.000Z",
         "lastProbeError": "鉴权失败 HTTP 401"},
        {"id": "mm-other", "platform": "MiniMax", "account": "13800138002",
         "accountId": "acc_other", "present": True, "enabled": True,
         "healthy": False, "status": "invalid", "lastProbeAt": "2026-12-29T00:00:00.000Z",
         "lastProbeError": "鉴权失败 HTTP 401"},
    ])
    open(os.environ["PLATFORM_FILE"], "w", encoding="utf-8").write(json.dumps(data, ensure_ascii=False))
    mm_pool.upsert({"id": "acc_bad", "label": "13800138001"}, {"accessToken": "mmoat_1"})
    mm_pool.upsert({"id": "acc_other", "label": "13800138002"}, {"accessToken": "mmoat_2"})
    mm_login.sync_accounts()

    by_id = {r["accountId"]: r for r in _mm_rows()}
    assert by_id["acc_bad"]["healthy"] is False and by_id["acc_bad"]["status"] == "invalid"
    assert by_id["acc_other"]["healthy"] is False and by_id["acc_other"]["status"] == "invalid"
    assert by_id["acc_bad"]["lastProbeAt"] == "2026-12-29T00:00:00.000Z"
    assert by_id["acc_bad"]["lastProbeError"] == "鉴权失败 HTTP 401"
