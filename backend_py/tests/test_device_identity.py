"""账号库里的设备身份（X-Device-Token 等）必须被出站请求用上。

官方客户端（v5.11.6）在签到路径由 Turing Shield SDK 签出 `X-Device-Token`
（DesktopAccountRepo.getCheckinRequestHeaders()）；拿到后存一次、之后每次请求复用。
不留存 → 每个请求都是「陌生人」；官方 chat 路径则**不带**任何设备头。
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from workbuddy_impl import headers as wb_headers


def _doc(**ident):
    return {
        "auth": {"accessToken": "tok", "domain": "www.codebuddy.cn"},
        "account": {"uid": "353ff152-81c6-48e9-90de-8f45f9023d79"},
        "deviceIdentity": ident,
    }


def test_billing_headers_carries_stored_device_token():
    doc = _doc(xDeviceToken="dt-abc123")
    h = wb_headers.billing_headers(doc)
    assert h.get("X-Device-Token") == "dt-abc123"


def test_billing_headers_carries_device_token_error():
    doc = _doc(xDeviceTokenError="Turing SDK native binding unavailable: unsupported platform linux")
    h = wb_headers.billing_headers(doc)
    assert "X-Device-Token" not in h
    assert "X-Device-Token-Error" in h


def test_billing_headers_without_identity_has_no_device_token():
    doc = {"auth": {"accessToken": "tok", "domain": "www.codebuddy.cn"}, "account": {"uid": "u1"}}
    h = wb_headers.billing_headers(doc)
    assert "X-Device-Token" not in h
    assert "X-Device-Token-Error" not in h


def test_chat_headers_never_carry_device_headers():
    """官方 chat 路径不发任何设备头（X-Machine-ID / X-Session-ID / X-Device-Token 都不发）。"""
    doc = _doc(xDeviceToken="dt-abc123")
    h = wb_headers.chat_headers(doc)
    for bad in ("X-Machine-ID", "X-Session-ID", "X-Device-Token", "X-Device-Token-Error"):
        assert bad not in h, bad
