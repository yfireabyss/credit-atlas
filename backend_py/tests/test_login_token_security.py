"""授权响应脱敏与 refreshToken 加密写入回归测试。"""
import os
import sys
import json

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app.routers.account_login import _sanitize_login_result
from plugins.py.workbuddy_impl import credential as wb_cred
from plugins.py.trae_impl import login as trae_login
from app import config as app_config


class _FakeTS:
    enabled = True
    def __init__(self):
        self.put_calls = []
        self.put_refresh_calls = []
    def put(self, uid, access, refresh, **kw):
        self.put_calls.append((uid, access, refresh, kw)); return True
    def put_refresh(self, uid, refresh, **kw):
        self.put_refresh_calls.append((uid, refresh, kw)); return True


def test_sanitize_login_result_strips_tokens():
    r = {"state": "done", "account": {"accountId": "u1", "accessToken": "at", "refreshToken": "rt", "refresh_token": "rt2", "nickname": "n"}, "persisted": {"id": "a1", "accessToken": "x"}}
    out = _sanitize_login_result(r)
    assert "refreshToken" not in out["account"] and "accessToken" not in out["account"]
    assert "refresh_token" not in out["account"] and out["account"]["nickname"] == "n"
    assert "accessToken" not in out["persisted"] and out["persisted"]["id"] == "a1"


def test_workbuddy_manual_import_encrypts_refresh(tmp_path, monkeypatch):
    monkeypatch.setattr(app_config.settings, "cred_dir", str(tmp_path))
    fake = _FakeTS()
    monkeypatch.setattr(wb_cred, "core", lambda name: type("C", (), {"settings": app_config.settings})() if name == "config" else None)
    import plugins.py.workbuddy_impl.token_store as wb_ts
    monkeypatch.setattr(wb_ts, "enabled", lambda: True)
    # inject fake via sys.modules? credential module does `from . import token_store as _ts`
    monkeypatch.setattr(wb_ts, "put", fake.put)
    out = wb_cred.save_manual_credential("u1", "uid1", "at1", {"refreshToken": "rt1", "expiresAtMs": 1234}, "aid1")
    assert out.get("ok") is True and out.get("refreshStored") is True
    assert fake.put_calls and fake.put_calls[0][2] == "rt1"
    files = list((tmp_path / "workbuddy-vault/cn").glob("*.json"))
    assert files and "rt1" not in files[0].read_text(encoding="utf-8")


def test_trae_manual_import_encrypts_refresh(tmp_path, monkeypatch):
    monkeypatch.setattr(app_config.settings, "cred_dir", str(tmp_path))
    fake = _FakeTS()
    monkeypatch.setattr(trae_login, "core", lambda name: type("C", (), {"settings": app_config.settings})() if name == "config" else None)
    import plugins.py.trae_impl.token_store as trae_ts
    monkeypatch.setattr(trae_ts, "enabled", lambda: True)
    monkeypatch.setattr(trae_ts, "put_refresh", fake.put_refresh)
    out = trae_login.save_credential("u1", "uid2", "at2", {"refreshToken": "rt2"}, "aid2")
    assert out.get("ok") is True and out.get("refreshStored") is True
    assert fake.put_refresh_calls and fake.put_refresh_calls[0][1] == "rt2"
    pool = json.loads((tmp_path / ".trae-auth.cn.json").read_text(encoding="utf-8"))
    assert "rt2" not in json.dumps(pool)
