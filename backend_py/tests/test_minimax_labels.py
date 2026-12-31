"""MiniMax 账号手机号标签单测：授权落库用手机号、占位名回填、同号不新增重复行。

背景：MiniMax 的 token 响应里只有 user_id，没有手机号；手机号在官方只读接口
``GET agent.minimax.cn/v1/api/user/info?device_platform=web&biz_id=3`` 的
``data.userInfo.phone`` 里。早期授权链路不查这个接口，控制台上账号名就是
``MiniMax-`` 这种占位串。
"""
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
from minimax_impl import profile as mm_profile  # noqa: E402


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


# ---------------- profile 模块 ----------------
def test_display_name_priority():
    assert mm_profile.display_name("13800138003", "MiniMax318390", "GqLZQqAv5xmK") == "13800138003"
    assert mm_profile.display_name("", "MiniMax318390", "GqLZQqAv5xmK") == "MiniMax318390"
    assert mm_profile.display_name("", "", "GqLZQqAv5xmK") == "GqLZQqAv5xmK"
    assert mm_profile.display_name("", "", "") == "MiniMax"


def test_userinfo_path_carries_required_query():
    # 不带 device_platform=web&biz_id=3 时上游返回 code=1200019 而不是 401
    assert "device_platform=web" in mm_profile.USERINFO_PATH
    assert "biz_id=3" in mm_profile.USERINFO_PATH


# ---------------- 授权落库 ----------------
def test_persist_account_uses_phone_as_account_name(sandbox):
    res = mm_login.persist_account({
        "account": "13800138003", "phone": "13800138003",
        "accountId": "GqLZQqAv5xmK",
        "accessToken": "mmoat_a", "refreshToken": "mmort_a", "expiresAtMs": 1798429054320,
    })
    assert res["account"] == "13800138003"
    rows = [a for a in _platform()["accounts"] if a["platform"] == "MiniMax"]
    assert len(rows) == 1
    assert rows[0]["account"] == "13800138003"
    assert rows[0]["healthy"] is True and rows[0]["present"] is True


def test_reauth_same_phone_does_not_duplicate_account(sandbox):
    """同一手机号重新授权：复用原记录，不新增行，id 保持不变。"""
    first = mm_login.persist_account({
        "account": "13800138001", "accountId": "acc_f6542151",
        "accessToken": "mmoat_old", "refreshToken": "mmort_old", "expiresAtMs": 1,
    })
    second = mm_login.persist_account({
        "account": "13800138001", "accountId": "GqLZQqAv5xmK",
        "accessToken": "mmoat_new", "refreshToken": "mmort_new", "expiresAtMs": 2,
    })
    rows = [a for a in _platform()["accounts"] if a["platform"] == "MiniMax"]
    assert len(rows) == 1, "重新授权不应新增重复账号行"
    assert second["id"] == first["id"]
    assert rows[0]["healthy"] is True
    # 凭据池里 token 也已换成新的，且复用了原来的池 id
    assert mm_pool.access_token("acc_f6542151") == "mmoat_new"
    assert len(mm_pool.accounts()) == 1


def test_pool_upsert_keeps_existing_id_when_matched_by_label(sandbox):
    mm_pool.upsert({"id": "acc_x", "label": "13800138002"}, {"accessToken": "mmoat_1"})
    entry = mm_pool.upsert({"id": "mm_other", "label": "13800138002"}, {"accessToken": "mmoat_2"})
    assert entry["id"] == "acc_x"
    assert len(mm_pool.accounts()) == 1


# ---------------- 占位名回填 ----------------
def test_backfill_labels_renames_placeholder_to_phone(sandbox, monkeypatch):
    mm_pool.upsert({"id": "acc_p", "label": "MiniMax-"}, {"accessToken": "mmoat_p"})
    mm_login.persist_account({"account": "MiniMax-", "accountId": "acc_p",
                              "accessToken": "mmoat_p", "refreshToken": "mmort_p",
                              "expiresAtMs": 1798586064765})

    async def fake_fetch(token, site="cn"):
        assert token == "mmoat_p"
        return {"ok": True, "phone": "13800138003", "name": "MiniMax318390",
                "userId": "GqLZQqAv5xmK", "error": ""}

    monkeypatch.setattr(mm_login, "fetch_profile", fake_fetch)
    res = _run(mm_login.backfill_labels("cn"))

    assert res["ok"] is True
    assert res["updated"] == 1
    assert res["failed"] == 0
    rows = [a for a in _platform()["accounts"] if a["platform"] == "MiniMax"]
    assert len(rows) == 1
    assert rows[0]["account"] == "13800138003"
    # 凭据池标签也同步了
    assert mm_pool.accounts()[0]["label"] == "13800138003"


def test_backfill_labels_skips_phone_labeled_and_records_failure(sandbox, monkeypatch):
    mm_pool.upsert({"id": "acc_ok", "label": "13800138001"}, {"accessToken": "mmoat_ok"})
    mm_pool.upsert({"id": "acc_bad", "label": "MiniMax-"}, {"accessToken": "mmoat_bad"})

    async def fake_fetch(token, site="cn"):
        if token == "mmoat_bad":
            return {"ok": False, "phone": "", "name": "", "userId": "", "error": "鉴权失败 HTTP 401"}
        return {"ok": True, "phone": "13800138001", "name": "n", "userId": "u", "error": ""}

    monkeypatch.setattr(mm_login, "fetch_profile", fake_fetch)
    res = _run(mm_login.backfill_labels("cn"))

    assert res["updated"] == 0          # 已是手机号的不动
    assert res["failed"] == 1           # 过期账号查不到，保持原样
    assert res["items"][0]["error"] == "鉴权失败 HTTP 401"


def _run(coro):
    import asyncio
    return asyncio.run(coro)


# ---------------- 签到（MiniMax 官方接口口径） ----------------
def _make_signin(body_status, claim_result=None, points=400):
    """构造 signin/status 与 claim 的假响应。"""
    days = [{"day_no": 1, "points": 400, "status": body_status, "is_today": True, "bonus_points": 0}]
    return days, claim_result, points


def test_checkin_minimax_registered_as_capability():
    import importlib.util
    spec = importlib.util.spec_from_file_location("mmplug", os.path.join(ROOT, "plugins", "minimax", "backend", "plugin.py"))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    assert "checkin" in m.plugin["capabilities"]
