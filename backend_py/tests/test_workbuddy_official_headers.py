"""WorkBuddy 出站头必须与官方桌面客户端 5.11.6 + CLI 2.176.0 逐字段一致。

依据：office 主机官方 CLI 源码 `codebuddy-lite-wb.mjs` + 官方运行日志
- `axiosToFetchAdapter()`：本地生成字段（conversation id / request id / message id）
- `injectOtelSpanHeaders()`：trace 家族
- 官方日志实测：UA `WorkBuddy/5.11.6 WorkBuddy/5.11.6 CLI/2.176.0`，
  url `https://www.workbuddy.cn/v2/chat/completions`
"""
import os
import re
import sys
import uuid

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from workbuddy_impl import headers as wbh

DOC = {
    "account": {"uid": "04d37153-c6ac-44a0-8466-b3bf59625bf9"},
    "auth": {"accessToken": "tok", "domain": "www.codebuddy.cn"},
}

HEX32 = re.compile(r"^[0-9a-f]{32}$")


def test_chat_headers_match_official_cli_request():
    h = wbh.chat_headers(DOC)
    # 官方 UA 形态：WorkBuddy/<app> WorkBuddy/<app> CLI/<cli>
    assert h["User-Agent"] == "WorkBuddy/5.11.6 WorkBuddy/5.11.6 CLI/2.176.0"
    assert h["X-Product"] == "SaaS"
    assert h["X-IDE-Type"] == "WorkBuddy" and h["X-IDE-Name"] == "WorkBuddy"
    assert h["X-IDE-Version"] == wbh.APP_VERSION
    assert h["X-Private-Data"] == "true"
    assert h["X-Agent-Purpose"] == "conversation"
    assert h["X-Agent-Intent"] == "craft"
    assert h["X-Agent-Runtime"] == "other"   # 官方缺省（meta/env 未设）
    assert h["X-Agent-Type"] == "main"
    assert h["X-User-Id"] == DOC["account"]["uid"]
    assert h["X-Domain"] == "www.codebuddy.cn"
    assert h["Accept"] == "application/json"
    assert h["Content-Type"] == "application/json"


def test_chat_headers_local_generated_ids_follow_official_algorithm():
    h = wbh.chat_headers(DOC, conversation_id="6c9a7dfe-a19e-4a07-987b-957998cc45de",
                         message_id="01a2caae9f6a71ddb8243c48fcc9d13a",
                         request_id="01a2caae8f6f7c3288f8e5ae69e1d234")
    # 官方：X-Request-ID 与 X-Conversation-Message-ID 同值（都取 Z.messageId）
    assert h["X-Request-ID"] == h["X-Conversation-Message-ID"] == "01a2caae9f6a71ddb8243c48fcc9d13a"
    # conversationRequestId 另值，也是 32 位小写 hex（UUIDv7 去连字符）
    assert h["X-Conversation-Request-ID"] == "01a2caae8f6f7c3288f8e5ae69e1d234"
    # conversation id 是带连字符的 UUID v4
    assert h["X-Conversation-ID"] == "6c9a7dfe-a19e-4a07-987b-957998cc45de"
    uuid.UUID(h["X-Conversation-ID"])


def test_chat_headers_generated_ids_by_default():
    h = wbh.chat_headers(DOC)
    assert HEX32.match(h["X-Conversation-Request-ID"]), h["X-Conversation-Request-ID"]
    assert HEX32.match(h["X-Conversation-Message-ID"]), h["X-Conversation-Message-ID"]
    assert h["X-Request-ID"] == h["X-Conversation-Message-ID"]
    assert HEX32.match(h["X-Conversation-ID"].replace("-", ""))
    assert len(h["X-Conversation-ID"]) == 36
    uuid.UUID(h["X-Conversation-ID"])


def test_chat_headers_absent_official_unused_headers():
    h = wbh.chat_headers(DOC)
    # 官方 CLI 模型请求不设这些（只在本地 ACP/代理通道出现）
    for absent in ("acp-connection-id", "x-codebuddy-request",
                   "X-Machine-ID", "X-Session-ID",
                   "X-Root-Request-ID", "X-Parent-Conversation-ID",
                   "X-Compaction", "X-Context-Compacted",
                   "Origin", "Referer"):
        assert absent not in h, absent


def test_chat_headers_optional_headers_only_when_provided():
    h = wbh.chat_headers(DOC, root_request_id="r1", parent_conversation_id="p1",
                         compaction="compaction", context_compacted="true")
    assert h["X-Root-Request-ID"] == "r1"
    assert h["X-Parent-Conversation-ID"] == "p1"
    assert h["X-Compaction"] == "compaction"
    assert h["X-Context-Compacted"] == "true"


def test_chat_headers_trace_family_matches_official_otel_injection():
    h = wbh.chat_headers(DOC)
    for k in ("traceparent", "b3", "X-B3-TraceId", "X-B3-SpanId", "X-B3-Sampled", "X-Trace-ID"):
        assert k in h, k
    m = re.match(r"^00-([0-9a-f]{32})-([0-9a-f]{16})-(01|00)$", h["traceparent"])
    assert m, h["traceparent"]
    # 无 parentSpanId 时：b3 三段、且不发 X-B3-ParentSpanId
    assert h["b3"] == f"{m.group(1)}-{m.group(2)}-1"
    assert "X-B3-ParentSpanId" not in h
    assert h["X-B3-TraceId"] == h["X-Trace-ID"] == m.group(1)
    assert h["X-B3-SpanId"] == m.group(2)
    assert h["X-B3-Sampled"] == "1"


def test_chat_base_cn_is_official_endpoint():
    assert wbh.CN_CHAT_BASE == "https://www.workbuddy.cn"
    assert wbh.chat_base(DOC) == "https://www.workbuddy.cn"
    assert wbh.chat_base({"auth": {"domain": "www.workbuddy.ai"}}) == "https://www.workbuddy.ai"


def test_billing_headers_match_official_axios_layer():
    h = wbh.billing_headers(DOC)
    assert h["Authorization"] == "Bearer tok"
    assert h["Content-Type"] == "application/json"
    assert h["Accept"] == "application/json"
    assert h["User-Agent"] == wbh.AXIOS_UA
    assert "x-request-id" in h
    assert h["X-User-Id"] == DOC["account"]["uid"]
    assert h["X-Domain"] == "www.codebuddy.cn"
    assert h["Accept-Language"] == "zh-CN"
    for absent in ("X-Product", "X-IDE-Name", "X-Agent-Purpose", "X-Machine-ID", "X-Session-ID"):
        assert absent not in h, absent


def test_billing_headers_include_device_token_when_available():
    h = wbh.billing_headers(DOC, device_token="tok-turing")
    assert h["X-Device-Token"] == "tok-turing"


def test_refresh_headers_carry_auth_refresh_source():
    h = wbh.refresh_headers(DOC, "rt-123")
    assert h["X-Refresh-Token"] == "rt-123"
    # 官方 refreshSession 用的是 plugin
    assert h["X-Auth-Refresh-Source"] == "plugin"
    assert h["X-Domain"] == "www.codebuddy.cn"
    assert "traceparent" in h


def test_auth_state_headers_match_official_external_link_flow():
    h = wbh.auth_state_headers(domain="www.workbuddy.cn", json_body=True)
    assert h["X-No-Authorization"] == "true"
    assert h["X-No-User-Id"] == "true"
    assert h["X-No-Enterprise-Id"] == "true"
    assert h["X-No-Department-Info"] == "true"
    assert h["X-Custom-Channel-Id"] == "unknown"
    assert h["X-Domain"] == "www.workbuddy.cn"
    assert h["Content-Type"] == "application/json"
    assert h["User-Agent"] == "WorkBuddy/5.11.6 WorkBuddy/5.11.6 CLI/2.176.0"
    assert "traceparent" in h
    # 有设备令牌/qimei36 才带
    h2 = wbh.auth_state_headers(device_token="dt-1", qimei36="q-1")
    assert h2["X-Device-Token"] == "dt-1"
    assert h2["X-Device-Id-List"] == '{"qimei36": "q-1"}'
