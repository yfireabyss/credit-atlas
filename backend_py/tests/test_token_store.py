"""平台令牌加密存储单测（2026-12-30 掉号事故后的安全边界）。"""
from __future__ import annotations

import base64
import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


@pytest.fixture()
def store(monkeypatch):
    if ROOT not in sys.path:
        sys.path.insert(0, ROOT)
    if os.path.join(ROOT, "backend_py") not in sys.path:
        sys.path.insert(0, os.path.join(ROOT, "backend_py"))
    from app import token_store
    monkeypatch.setenv("TOKEN_KEY", base64.b64encode(os.urandom(32)).decode())
    monkeypatch.setattr(token_store, "_settings_key", lambda: os.environ["TOKEN_KEY"])
    return token_store


def test_encrypt_decrypt_roundtrip(store):
    blob = store._enc("WorkBuddy", "uid-a", "secret-token-123")
    assert blob and "secret-token-123" not in blob
    assert store._dec("WorkBuddy", "uid-a", blob) == "secret-token-123"


def test_ciphertext_is_bound_to_account(store):
    blob = store._enc("WorkBuddy", "uid-a", "secret-token-123")
    with pytest.raises(Exception):
        store._dec("WorkBuddy", "uid-b", blob)


def test_same_plaintext_produces_different_ciphertext(store):
    a = store._enc("WorkBuddy", "uid-a", "secret-token-123")
    b = store._enc("WorkBuddy", "uid-a", "secret-token-123")
    assert a != b


def test_empty_value_returns_empty(store):
    assert store._enc("WorkBuddy", "uid-a", "") == ""
    assert store._dec("WorkBuddy", "uid-a", "") == ""


def test_key_file_existing_invalid_is_not_overwritten(monkeypatch, tmp_path):
    """事故回归：密钥文件存在但内容非法时，绝不能生成新密钥覆盖它（否则旧密文永久不可解）。"""
    if ROOT not in sys.path:
        sys.path.insert(0, ROOT)
    if os.path.join(ROOT, "backend_py") not in sys.path:
        sys.path.insert(0, os.path.join(ROOT, "backend_py"))
    from app import token_store
    kp = tmp_path / ".token_key"
    kp.write_text("this-is-not-base64!!!", encoding="ascii")
    monkeypatch.setattr(token_store.settings, "data_dir", str(tmp_path))
    monkeypatch.delenv("TOKEN_KEY", raising=False)
    monkeypatch.delenv("WB_TOKEN_KEY", raising=False)
    monkeypatch.setattr(token_store, "_settings_key", lambda: "")
    got = token_store._key_from_file(create=True)
    assert got is None
    assert kp.read_text(encoding="ascii") == "this-is-not-base64!!!", "损坏的密钥文件不得被覆盖"


def test_key_file_without_padding_still_decodes(monkeypatch, tmp_path):
    """密钥文件少了尾部 '=' 填充时仍应能解出（曾被 cut 切掉尾字符）。"""
    if ROOT not in sys.path:
        sys.path.insert(0, ROOT)
    if os.path.join(ROOT, "backend_py") not in sys.path:
        sys.path.insert(0, os.path.join(ROOT, "backend_py"))
    from app import token_store
    raw = os.urandom(32)
    enc = base64.b64encode(raw).decode()
    kp = tmp_path / ".token_key"
    kp.write_text(enc.rstrip("="), encoding="ascii")
    monkeypatch.setattr(token_store.settings, "data_dir", str(tmp_path))
    monkeypatch.delenv("TOKEN_KEY", raising=False)
    monkeypatch.delenv("WB_TOKEN_KEY", raising=False)
    monkeypatch.setattr(token_store, "_settings_key", lambda: "")
    assert token_store._key_from_file(create=True) == raw


def test_key_file_missing_is_created(monkeypatch, tmp_path):
    if ROOT not in sys.path:
        sys.path.insert(0, ROOT)
    if os.path.join(ROOT, "backend_py") not in sys.path:
        sys.path.insert(0, os.path.join(ROOT, "backend_py"))
    from app import token_store
    monkeypatch.setattr(token_store.settings, "data_dir", str(tmp_path))
    monkeypatch.delenv("TOKEN_KEY", raising=False)
    monkeypatch.delenv("WB_TOKEN_KEY", raising=False)
    monkeypatch.setattr(token_store, "_settings_key", lambda: "")
    key = token_store._key_from_file(create=True)
    assert key is not None and len(key) == 32
    assert (tmp_path / ".token_key").exists()
