"""WorkBuddy 出站头必须与 DSH 的 WB 插件（dsh-connect-workbuddy 5.40.3）逐字段完全一致。

本机 DSH 实际配置（cordis.patch.yml）：usageIdentity=true、stableConversationId=true、
keepPromptLast=true。因此出站头与体按 DSH 实跑口径：
- chat UA = CLI/2.63.2 CodeBuddy/2.63.2；产品路径 UA = WorkBuddy/5.8.3 ...
- X-Conversation-ID = DSH deriveStableConversationId(前缀派生亲和键)；
  其余 Request/Root/Message/Request-ID = UUIDv7 32hex（去连字符），X-Request-ID=messageId；
- X-Machine-ID/X-Session-ID = 派生设备对（sha256(uid+salt)）+ 归属头。

2026-12-31 复盘：模仿官方桌面端 UA / X-Agent-* / trace / UUIDv7 32hex 会话 id 的请求
在两个重授权账号上首条即 `code=11140`；官方默许的是明说自己不是官方的插件客户端
（dsh-connect-workbuddy 5.40.3）。因此出站头按 DSH `chatHeaders` / `refreshHeaders` /
`billingHeaders` 的 balanced 默认档出站：

- UA = `CLI/2.63.2 CodeBuddy/2.63.2`（chat/refresh/授权），产品路径 = `WorkBuddy/5.8.3 ...`
- chat 头带 legacyCommon + X-CodeBuddy-Request + 归属头 + 设备派生对 + UUIDv4 会话 id 家族
- **不发** X-Agent-Intent/Runtime/Type、trace 家族、X-Request-ID
"""
import os
import re
import sys
import uuid

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from workbuddy_impl import headers as wbh

SALT = "a" * 64
DOC = {
    "account": {"uid": "04d37153-c6ac-44a0-8466-b3bf59625bf9"},
    "auth": {"accessToken": "tok", "domain": "www.codebuddy.cn"},
}
HEX32 = re.compile(r"^[0-9a-f]{32}$")


def _is_uuid4_dash(v: str) -> bool:
    if len(v) != 36 or v.count("-") != 4:
        return False
    try:
        uuid.UUID(v)
    except Exception:
        return False
    return v[14] == "4" and v[19] in "89ab"


def test_chat_headers_match_dsh_plugin_identity():
    h = wbh.chat_headers(DOC, SALT)
    assert h["User-Agent"] == "CLI/2.63.2 CodeBuddy/2.63.2"
    assert h["X-Product"] == "WorkBuddy"
    assert h["X-IDE-Type"] == "WorkBuddy" and h["X-IDE-Name"] == "WorkBuddy"
    assert h["X-IDE-Version"] == "5.8.3"
    assert h["X-Private-Data"] == "true"
    assert h["X-Agent-Purpose"] == "conversation"
    assert h["X-CodeBuddy-Request"] == "1"
    assert h["Accept-Language"] == "zh-CN"
    assert h["Origin"] == "https://www.codebuddy.cn"
    assert h["Referer"] == "https://www.codebuddy.cn/"
    assert h["Accept"] == "application/json, text/plain, */*"
    assert h["Content-Type"] == "application/json"
    assert h["X-User-Id"] == DOC["account"]["uid"]
    assert h["X-Domain"] == "www.codebuddy.cn"


def test_chat_headers_ids_are_uuidv7_hex_when_usage_identity_enabled():
    h = wbh.chat_headers(DOC)
    # 本机 DSH usageIdentity=true：四个 id 全是 UUIDv7 32hex（去连字符）
    for k in ("X-Conversation-ID", "X-Conversation-Request-ID", "X-Conversation-Message-ID", "X-Root-Request-ID"):
        assert HEX32.match(h[k]), (k, h[k])
        assert h[k][12] == "7", (k, h[k])
    # balanced 档：X-Root-Request-ID 恒等于 Conversation-Request-ID
    assert h["X-Root-Request-ID"] == h["X-Conversation-Request-ID"]
    # usageIdentity=true 时补发 X-Request-ID = messageId
    assert h["X-Request-ID"] == h["X-Conversation-Message-ID"]
    # 官方专属头一律不发
    for absent in ("X-Agent-Intent", "X-Agent-Runtime", "X-Agent-Type",
                   "traceparent", "b3", "X-B3-TraceId", "X-B3-SpanId", "X-B3-Sampled", "X-Trace-ID",
                   "acp-connection-id", "x-codebuddy-request", "X-Parent-Conversation-ID",
                   "X-Compaction", "X-Context-Compacted"):
        assert absent not in h, absent


def test_chat_headers_callers_can_override_ids():
    cid = "11111111111141118111111111111111"
    mid = "22222222222242228222222222222222"
    rid = "33333333333343338333333333333333"
    h = wbh.chat_headers(DOC, conversation_id=cid, message_id=mid, request_id=rid)
    assert h["X-Conversation-ID"] == cid
    assert h["X-Conversation-Message-ID"] == mid
    assert h["X-Conversation-Request-ID"] == rid
    assert h["X-Root-Request-ID"] == rid


def test_chat_headers_derived_device_pair_requires_salt():
    h = wbh.chat_headers(DOC, SALT)
    assert h["X-Machine-ID"] == wbh.derive_device_id(DOC["account"]["uid"], "machine", SALT)
    assert h["X-Session-ID"] == wbh.derive_device_id(DOC["account"]["uid"], "session", SALT)
    h2 = wbh.chat_headers(DOC)
    assert "X-Machine-ID" not in h2 and "X-Session-ID" not in h2


def test_chat_headers_missing_identity_uses_no_placeholders():
    doc = {"account": {}, "auth": {"accessToken": "tok", "domain": ""}}
    h = wbh.chat_headers(doc)
    assert h["X-No-User-Id"] == "1"
    assert h["X-No-Enterprise-Id"] == "1"
    assert h["X-No-Department-Info"] == "1"
    assert "X-User-Id" not in h and "X-Enterprise-Id" not in h and "X-Domain" not in h


def test_chat_base_is_dsh_cn_base():
    assert wbh.CN_CHAT_BASE == "https://copilot.tencent.com"
    assert wbh.chat_base(DOC) == "https://copilot.tencent.com"
    assert wbh.chat_base({"auth": {"domain": "www.workbuddy.ai"}}) == "https://www.workbuddy.ai"
    assert wbh.CN_BILLING_BASE == "https://www.codebuddy.cn"


def test_refresh_headers_match_dsh_refresh():
    h = wbh.refresh_headers(DOC, "rt-123")
    assert h["X-Refresh-Token"] == "rt-123"
    assert h["X-Auth-Refresh-Source"] == "workbuddy"
    assert h["User-Agent"] == "CLI/2.63.2 CodeBuddy/2.63.2"
    assert h["Origin"] == "https://www.codebuddy.cn"
    assert h["Referer"] == "https://www.codebuddy.cn/"
    assert h["X-Requested-With"] == "XMLHttpRequest"
    assert "traceparent" not in h and "X-Domain" not in h


def test_auth_state_headers_match_dsh_oauth_once():
    h = wbh.auth_state_headers(json_body=True)
    assert h == {"Accept": "application/json", "User-Agent": "CLI/2.63.2 CodeBuddy/2.63.2",
                 "Content-Type": "application/json"}
    h2 = wbh.auth_state_headers()
    assert h2 == {"Accept": "application/json", "User-Agent": "CLI/2.63.2 CodeBuddy/2.63.2"}


def test_billing_headers_match_dsh_billing():
    h = wbh.billing_headers(DOC, salt=SALT)
    assert h["Authorization"] == "Bearer tok"
    assert h["Content-Type"] == "application/json"
    assert h["Accept"] == "application/json"
    assert h["User-Agent"] == "WorkBuddy/5.8.3"
    assert h["X-Requested-With"] == "XMLHttpRequest"
    assert h["X-CodeBuddy-Request"] == "1"
    assert h["Accept-Language"] == "zh-CN"
    assert h["Origin"] == "https://www.codebuddy.cn"
    assert h["Referer"] == "https://www.codebuddy.cn/"
    assert h["X-User-Id"] == DOC["account"]["uid"]
    assert h["X-Domain"] == "www.codebuddy.cn"
    assert h["X-Agent-Purpose"] == "conversation"
    assert h["X-Product"] == "WorkBuddy"
    assert h["X-Machine-ID"] == wbh.derive_device_id(DOC["account"]["uid"], "machine", SALT)
