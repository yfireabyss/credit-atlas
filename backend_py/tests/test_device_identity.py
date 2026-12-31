"""设备身份：账号级派生仍在，但**绝不进任何出站请求头**。

派生公式（src/device-id.ts）：
  sha256("dsh-connect-workbuddy/device/v1" + "\0" + salt + "\0" + purpose + "\0" + uid)[:36]
同一 uid + 同一盐 → 恒同；不同 uid → 互异。

出站纪律：官方桌面客户端 asar 全文计数 `X-Machine-ID` / `X-Session-ID` /
`X-Root-Request-ID` 各 0 次，`buildVlmGatewayHeaders()` + `applyGatewayHeaders()`
的字段清单里也没有。我方曾把这对自造设备码塞进对话/计费头，等于在「自称官方桌面端」
的同时附带官方从不声明的维度（2026-12-31 两个重授权账号秒回 code=11140 的嫌疑）。
现在 chat/billing 出口统一按 FORBIDDEN_DEVICE_HEADERS 过滤，派生只服务账号行展示。

Node 与 Python 对这个 sha256 输入逐字节一致（test_vector_matches_node）。
"""
import hashlib
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from workbuddy_impl import headers as wb_headers

SALT = "a" * 64
UID = "353ff152-81c6-48e9-90de-8f45f9023d79"


def _doc(uid=UID, **ident):
    return {
        "auth": {"accessToken": "tok", "domain": "www.codebuddy.cn"},
        "account": {"uid": uid},
        "deviceIdentity": ident,
    }


def test_vector_matches_node():
    """与 Node（createHash('sha256').update(...).digest('hex').slice(0,36)）同值。"""
    assert wb_headers.derive_device_id(UID, "machine", SALT) == "15eca8f22de0fb359817ab21bc5188a50c82"
    assert wb_headers.derive_device_id(UID, "session", SALT) == "de6f3abe771a2cb990d677aef4047269215e"


def test_per_account_distinct_and_stable():
    a = wb_headers.derive_device_id("uid-1", "machine", SALT)
    b = wb_headers.derive_device_id("uid-2", "machine", SALT)
    assert a != b
    assert a == wb_headers.derive_device_id("uid-1", "machine", SALT)
    assert len(a) == 36 and all(c in "0123456789abcdef" for c in a)


def test_device_identity_pair_requires_salt_and_uid():
    assert wb_headers.device_identity_pair("", SALT) == {}
    assert wb_headers.device_identity_pair(UID, "") == {}
    pair = wb_headers.device_identity_pair(UID, SALT)
    assert pair == {"machineId": wb_headers.derive_device_id(UID, "machine", SALT),
                    "sessionId": wb_headers.derive_device_id(UID, "session", SALT)}


def test_chat_headers_never_carry_device_pair():
    h = wb_headers.chat_headers(_doc(), SALT)
    for absent in wb_headers.FORBIDDEN_DEVICE_HEADERS:
        assert absent not in h, absent


def test_billing_headers_never_carry_device_pair():
    h = wb_headers.billing_headers(_doc(), salt=SALT)
    for absent in wb_headers.FORBIDDEN_DEVICE_HEADERS:
        assert absent not in h, absent


def test_forbidden_headers_are_stripped_even_if_injected():
    """任何路径把禁头塞进来，出口过滤都要摘掉（防回归）。"""
    doc = _doc()
    doc["deviceIdentity"] = {"X-Machine-ID": "deadbeef", "X-Session-ID": "cafebabe"}
    for fn in (lambda: wb_headers.chat_headers(doc, SALT),
               lambda: wb_headers.billing_headers(doc, salt=SALT)):
        h = fn()
        for absent in wb_headers.FORBIDDEN_DEVICE_HEADERS:
            assert absent not in h, absent


def test_billing_headers_carries_stored_device_token():
    h = wb_headers.billing_headers(_doc(xDeviceToken="dt-abc123"), salt=SALT)
    assert h.get("X-Device-Token") == "dt-abc123"


def test_billing_headers_carries_device_token_error():
    h = wb_headers.billing_headers(_doc(xDeviceTokenError="unsupported platform linux"), salt=SALT)
    assert "X-Device-Token" not in h
    assert "X-Device-Token-Error" in h
