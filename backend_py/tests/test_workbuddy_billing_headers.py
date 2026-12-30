"""WorkBuddy 探活/签到/账点头：必须与 dsh-connect-workbuddy billingHeaders（balanced 档）逐字段一致。

2026-12-30 事故：探活用裸 UA `WorkBuddy`、缺 Accept-Language / X-Agent-Purpose / X-IDE-* / X-Product /
X-Machine-ID / X-Session-ID，授权后同一秒就发出，账号随即被上游 401 吊销。
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from workbuddy_impl import direct as wb

SALT = "a" * 64
DOC = {
    "account": {"uid": "04d37153-c6ac-44a0-8466-b3bf59625bf9"},
    "auth": {"accessToken": "tok", "domain": "www.codebuddy.cn"},
}


def test_billing_headers_match_dsh_balanced_shape():
    h = wb.billing_headers(DOC, SALT)
    assert h["Authorization"] == "Bearer tok"
    assert h["Accept"] == "application/json"
    assert h["Content-Type"] == "application/json"
    assert h["User-Agent"] == f"WorkBuddy/{wb.APP_VERSION}"
    assert h["X-Requested-With"] == "XMLHttpRequest"
    assert h["X-CodeBuddy-Request"] == "1"
    assert h["Accept-Language"] == "zh-CN"
    assert h["Origin"] == "https://www.codebuddy.cn"
    assert h["Referer"] == "https://www.codebuddy.cn/"
    assert h["X-User-Id"] == DOC["account"]["uid"]
    assert h["X-Domain"] == "www.codebuddy.cn"
    assert h["X-Agent-Purpose"] == "conversation"
    assert h["X-IDE-Name"] == "WorkBuddy"
    assert h["X-IDE-Type"] == "WorkBuddy"
    assert h["X-IDE-Version"] == wb.APP_VERSION
    assert h["X-Product"] == "WorkBuddy"
    # 派生设备头：与 chat 同一派生口径
    assert h["X-Machine-ID"] == wb.derive_device_id(DOC["account"]["uid"], "machine", SALT)
    assert h["X-Session-ID"] == wb.derive_device_id(DOC["account"]["uid"], "session", SALT)
    # 账单接口不带 chat 专属头
    for absent in ("X-Private-Data", "X-Conversation-ID", "X-No-Enterprise-Id", "X-No-Department-Info"):
        assert absent not in h


def test_billing_headers_no_device_pair_without_salt():
    h = wb.billing_headers(DOC, "")
    assert "X-Machine-ID" not in h and "X-Session-ID" not in h
    assert h["User-Agent"] == f"WorkBuddy/{wb.APP_VERSION}"
