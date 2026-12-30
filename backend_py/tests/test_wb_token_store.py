"""WorkBuddy 令牌加密存储单测（2026-12-30 掉号事故后的安全边界）。"""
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
    from app import wb_token_store
    monkeypatch.setenv("WB_TOKEN_KEY", base64.b64encode(os.urandom(32)).decode())
    monkeypatch.setattr(wb_token_store, "_settings_key", lambda: os.environ["WB_TOKEN_KEY"])
    return wb_token_store


def test_encrypt_decrypt_roundtrip(store):
    blob = store._enc("uid-a", "secret-token-123")
    assert blob and "secret-token-123" not in blob
    assert store._dec("uid-a", blob) == "secret-token-123"


def test_ciphertext_is_bound_to_account(store):
    blob = store._enc("uid-a", "secret-token-123")
    with pytest.raises(Exception):
        store._dec("uid-b", blob)


def test_same_plaintext_produces_different_ciphertext(store):
    a = store._enc("uid-a", "secret-token-123")
    b = store._enc("uid-a", "secret-token-123")
    assert a != b


def test_empty_value_returns_empty(store):
    assert store._enc("uid-a", "") == ""
    assert store._dec("uid-a", "") == ""
