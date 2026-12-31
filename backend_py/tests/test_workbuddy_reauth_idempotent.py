"""WorkBuddy 重新授权幂等性单测（2026-12-30 事故回归守卫）。

事故：``workbuddy_impl.login.persist_account`` 每次授权都按 ``{uid}.json`` 新建凭据文件
并新增一条 platform.json 账号行 → 同一手机号在控制台出现多行；同时 ``workbuddy.py``
的 ``on_load`` 热重载清单漏了 ``login_mod``，修复部署后线上跑的仍是旧代码。

本文件守住三件事：
1. 同一 uid 连续两次授权 → 账号行仍只有 1 条，id 不变；
2. 授权时复用既有账号行的 vault 文件名，不新增第二份凭据文档；
3. ``on_load`` 必须 reload ``login_mod``（否则文件改了线上不生效）。
"""
from __future__ import annotations

import importlib
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
for p in (str(ROOT / "backend_py"), str(ROOT / "plugins" / "py")):
    if p not in sys.path:
        sys.path.insert(0, p)

import pytest  # noqa: E402

from workbuddy_impl import login as wb_login  # noqa: E402


@pytest.fixture()
def sandbox(tmp_path, monkeypatch):
    cred_dir = tmp_path / "credentials"
    cred_dir.mkdir()
    data_file = tmp_path / "platform.json"
    data_file.write_text(json.dumps({"version": 2, "settings": {}, "accounts": []}), encoding="utf-8")
    # 插件通过 core("config") = importlib.import_module("app.config") 取 settings；
    # 其它测试（test_security_plugins）会在夹具里 pop 掉 sys.modules["app.config"] 再重导入，
    # 因此这里必须取“当前”注册在 sys.modules 里的模块对象，不能模块级 import 后一直用旧的。
    cfg = importlib.import_module("app.config")
    monkeypatch.setattr(cfg.settings, "cred_dir", str(cred_dir))
    monkeypatch.setenv("PLATFORM_FILE", str(data_file))
    return cred_dir


def _platform():
    return json.loads(open(os.environ["PLATFORM_FILE"], encoding="utf-8").read())


def _rows():
    return [a for a in _platform()["accounts"] if a.get("platform") == "WorkBuddy"]


def _vault_files(cred_dir):
    vdir = cred_dir / "workbuddy-vault" / "cn"
    return sorted(p.name for p in vdir.glob("*.json")) if vdir.exists() else []


def _auth(uid="uid-a", nickname="152****0001", token="tok-a", rt="rt-a", exp=1800000000000):
    return {"uid": uid, "nickname": nickname, "accessToken": token, "refreshToken": rt, "expiresAtMs": exp}


def test_first_grant_creates_one_row_and_one_vault_file(sandbox):
    res = wb_login.persist_account(_auth())
    rows = _rows()
    assert len(rows) == 1
    assert rows[0]["id"] == res["id"]
    assert rows[0]["accountId"] == "uid-a"
    assert rows[0]["file"].startswith("workbuddy-vault/cn/")
    assert len(_vault_files(sandbox)) == 1


def test_reauth_same_uid_does_not_duplicate_account_row(sandbox):
    """同账号重新授权：复用原账号行，id 不变，行数不增。"""
    first = wb_login.persist_account(_auth(token="tok-1", rt="rt-1"))
    second = wb_login.persist_account(_auth(token="tok-2", rt="rt-2"))
    rows = _rows()
    assert len(rows) == 1, "重新授权不应新增重复账号行"
    assert second["id"] == first["id"]
    assert rows[0]["id"] == first["id"]


def test_reauth_reuses_existing_vault_file_name(sandbox):
    """重新授权覆盖原凭据文件，不新建第二份同 uid 文档。"""
    wb_login.persist_account(_auth())
    before = _vault_files(sandbox)
    wb_login.persist_account(_auth(token="tok-new"))
    after = _vault_files(sandbox)
    assert after == before, f"凭据文档不应新增：{before} -> {after}"
    doc = json.loads((sandbox / "workbuddy-vault" / "cn" / before[0]).read_text(encoding="utf-8"))
    assert doc["auth"]["accessToken"] == "tok-new"


def test_reauth_with_preexisting_row_of_other_id_does_not_duplicate(sandbox):
    """生产事故场景：账号行由更早的导入链路建出（id 与 {uid}.json 推出的 id 不同），
    重新授权后必须复用这条行，不能再新增一行 —— 这正是线上出现过两行的成因。"""
    data = _platform()
    data["accounts"].append({
        "id": "6d01af3b26" + "0" * 54, "platform": "WorkBuddy", "account": "152****0001",
        "accountId": "uid-a", "file": "workbuddy-vault/cn/e3087ad935392ee793a756ac.json",
        "present": True, "enabled": True, "healthy": True, "status": "active",
    })
    with open(os.environ["PLATFORM_FILE"], "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    res = wb_login.persist_account(_auth(token="tok-x"))
    rows = _rows()
    assert len(rows) == 1, "重新授权不应新增重复账号行"
    assert rows[0]["id"] == "6d01af3b26" + "0" * 54, "应复用既有账号行的 id"
    assert res["id"] == rows[0]["id"]


def test_reauth_does_not_leave_duplicate_rows_when_history_has_duplicates(sandbox):
    """历史遗留重复行（同一 uid 两行）时重新授权应收敛为一行。"""
    first = wb_login.persist_account(_auth())
    data = _platform()
    dup = dict(data["accounts"][0])
    dup["id"] = "e8dc0a53e5" + "0" * 54
    data["accounts"].append(dup)
    with open(os.environ["PLATFORM_FILE"], "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    wb_login.persist_account(_auth(token="tok-3"))
    rows = _rows()
    assert len(rows) == 1, "重复行应在重新授权时合并"
    assert rows[0]["id"] == first["id"]


def test_plugin_onload_reloads_login_module():
    """on_load 必须 reload login_mod：漏掉会导致 persist_account 修复部署后不生效。"""
    src = (ROOT / "plugins" / "workbuddy" / "backend" / "plugin.py").read_text(encoding="utf-8")
    assert "login_mod = importlib.reload(login_mod)" in src, "on_load 漏了 login_mod 的热重载"


def test_plugin_onload_reloads_all_submodules():
    """凡是被改过的子模块都要在热重载清单里出现。"""
    src = (ROOT / "plugins" / "workbuddy" / "backend" / "plugin.py").read_text(encoding="utf-8")
    for mod in ("login_mod", "direct_mod", "relay_mod", "refresh_mod", "credential_mod",
                "checkin_mod", "probe_mod", "rates_mod", "search_mod", "free_quota_mod",
                "collect_mod", "growth_mod", "busy_mod", "media_mod", "tokens_mod"):
        assert f"{mod} = importlib.reload({mod})" in src, f"on_load 漏了 {mod} 的热重载"
