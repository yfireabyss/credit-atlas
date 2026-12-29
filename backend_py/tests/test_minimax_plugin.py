"""MiniMax 插件单测：凭据池合并、授权落库与 platform.json 记录（不触网）。

覆盖「浏览器已授权但控制台仍显示账号异常」的根因修复：
授权成功后必须把凭据写回 ``.minimax-code-pool.json`` 并在 platform.json
登记账号行（且 platform.json 里不得出现明文 token）。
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
from app import platform_state  # noqa: E402
from minimax_impl import login as mm_login  # noqa: E402
from minimax_impl import pool as mm_pool  # noqa: E402


@pytest.fixture()
def sandbox(tmp_path, monkeypatch):
    """把凭据目录与 platform.json 指到临时目录，避免污染真实数据。"""
    cred_dir = tmp_path / "credentials"
    cred_dir.mkdir()
    data_file = tmp_path / "platform.json"
    data_file.write_text(json.dumps({"version": 2, "settings": {}, "accounts": []}), encoding="utf-8")
    monkeypatch.setattr(app_config.settings, "cred_dir", str(cred_dir))
    monkeypatch.setenv("PLATFORM_FILE", str(data_file))
    return cred_dir


def test_pool_upsert_merges_by_label_and_keeps_id(sandbox):
    first = mm_pool.upsert({"id": "acc_1", "label": "18653762913"},
                           {"accessToken": "mmoat_a", "expiresAtMs": 1000})
    assert first["id"] == "acc_1"
    second = mm_pool.upsert({"id": "acc_1", "label": "18653762913"},
                            {"accessToken": "mmoat_b", "refreshToken": "mmort_b"})
    assert second["id"] == "acc_1"
    assert len(mm_pool.accounts()) == 1
    assert second["credential"]["accessToken"] == "mmoat_b"
    assert second["credential"]["refreshToken"] == "mmort_b"
    # OAuth 客户端参数必须保留（续期时要用）
    assert second["credential"]["clientId"] == "mcode-public"
    assert second["credential"]["scopes"] == ["agent.default"]
    assert second["credential"]["audience"] == "agent-backend"


def test_pool_file_is_json_and_mode_600(sandbox):
    mm_pool.upsert({"id": "acc_x", "label": "18600000000"}, {"accessToken": "mmoat_x"})
    path = sandbox / ".minimax-code-pool.json"
    assert path.exists()
    data = json.loads(path.read_text(encoding="utf-8"))
    assert data["accounts"][0]["label"] == "18600000000"
    assert oct(os.stat(path).st_mode)[-3:] == "600"


def test_save_credential_writes_pool_and_platform_record(sandbox):
    res = mm_login.save_credential("18653762913", "acc_f6542151", "mmoat_secret",
                                   {"refreshToken": "mmort_secret", "expiresAtMs": 1798233402215})
    assert res.get("ok") is True
    # 凭据池里有明文 token（凭据文件本身就是密钥文件）
    pool_data = json.loads((sandbox / ".minimax-code-pool.json").read_text(encoding="utf-8"))
    assert pool_data["accounts"][0]["credential"]["accessToken"] == "mmoat_secret"
    # platform.json 里有账号行，但没有明文 token
    platform = json.loads(open(os.environ["PLATFORM_FILE"], encoding="utf-8").read())
    row = next(a for a in platform["accounts"] if a["platform"] == "MiniMax")
    assert row["account"] == "18653762913"
    assert row["accountId"] == "acc_f6542151"
    assert row["present"] is True and row["healthy"] is True
    assert row["file"] == ".minimax-code-pool.json"
    assert row["refreshable"] is True
    assert "mmoat_secret" not in json.dumps(platform, ensure_ascii=False)
    assert "mmort_secret" not in json.dumps(platform, ensure_ascii=False)


def test_persist_account_is_idempotent_and_keeps_account_id(sandbox):
    mm_login.persist_account({"account": "18205478791", "accountId": "acc_d80d1731",
                              "accessToken": "mmoat_1", "refreshToken": "mmort_1",
                              "expiresAtMs": 1798429054320})
    again = mm_login.persist_account({"account": "18205478791", "accountId": "acc_d80d1731",
                                      "accessToken": "mmoat_2", "refreshToken": "mmort_2",
                                      "expiresAtMs": 1798439054320})
    platform = json.loads(open(os.environ["PLATFORM_FILE"], encoding="utf-8").read())
    rows = [a for a in platform["accounts"] if a["platform"] == "MiniMax"]
    assert len(rows) == 1
    assert rows[0]["id"] == again["id"]
    assert rows[0]["accountId"] == "acc_d80d1731"
    assert mm_pool.access_token("acc_d80d1731") == "mmoat_2"


def test_platform_id_matches_legacy_hash_scheme(sandbox):
    """与既有 Node 版写入的账号行 id 口径一致（sha256(platform:accountId/account/file)）。"""
    import hashlib
    res = mm_login.persist_account({"account": "18653762913", "accountId": "acc_f6542151",
                                    "accessToken": "mmoat_1", "refreshToken": "mmort_1",
                                    "expiresAtMs": 1798233402215})
    expected = hashlib.sha256(
        "MiniMax:acc_f6542151/18653762913/.minimax-code-pool.json".encode()).hexdigest()
    assert res["id"] == expected


def test_read_pool_accounts_is_masked(sandbox):
    mm_pool.upsert({"id": "acc_1", "label": "18653762913"}, {"accessToken": "mmoat_abcdefghijklmnop"})
    rows = mm_login.read_pool_accounts()
    assert rows[0]["masked"].startswith("mmoat_")
    assert "abcdefghijklmnop" not in rows[0]["masked"]
