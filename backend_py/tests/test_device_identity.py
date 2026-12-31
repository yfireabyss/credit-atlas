"""设备身份：DSH 同款插件身份（虚拟档）——派生设备对随 chat/billing 发出。

派生公式（DSH src/device-id.ts）：
  sha256("dsh-connect-workbuddy/device/v1" + "\0" + salt + "\0" + purpose + "\0" + uid)[:36]
同一 uid + 同一盐 → 恒同；不同 uid → 互异。

出站口径（对齐 dsh-connect-workbuddy 5.40.3 balanced 默认档的 deviceHeaders 虚拟档）：
- 盐来自 DATA_DIR/.workbuddy-device.json（每机一个，生成一次后固定）；
- 有 uid + salt 时发 `X-Machine-ID` / `X-Session-ID`；无盐则整对不发（不造半个设备）；
- 有真设备令牌（vault deviceIdentity.xDeviceToken）才带 `X-Device-Token`，不造假 token。
"""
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


def test_chat_headers_carry_derived_device_pair_when_salt():
    h = wb_headers.chat_headers(_doc(), SALT)
    assert h["X-Machine-ID"] == wb_headers.derive_device_id(UID, "machine", SALT)
    assert h["X-Session-ID"] == wb_headers.derive_device_id(UID, "session", SALT)


def test_chat_headers_without_salt_have_no_device_pair():
    h = wb_headers.chat_headers(_doc())
    assert "X-Machine-ID" not in h and "X-Session-ID" not in h


def test_chat_headers_carry_stored_device_token():
    h = wb_headers.chat_headers(_doc(xDeviceToken="dt-abc123"), SALT)
    assert h["X-Device-Token"] == "dt-abc123"


def test_billing_headers_carry_derived_device_pair_when_salt():
    h = wb_headers.billing_headers(_doc(), salt=SALT)
    assert h["X-Machine-ID"] == wb_headers.derive_device_id(UID, "machine", SALT)
    assert h["X-Session-ID"] == wb_headers.derive_device_id(UID, "session", SALT)


def test_billing_headers_carries_stored_device_token():
    h = wb_headers.billing_headers(_doc(xDeviceToken="dt-abc123"), salt=SALT)
    assert h.get("X-Device-Token") == "dt-abc123"
