"""WorkBuddy 出站头必须与官方 WorkBuddy 桌面客户端 5.11.6 逐字段一致。

依据：逆向 office 主机 /opt/apps/workbuddy/resources/app.asar
- main/server.js: buildVlmGatewayHeaders() / applyGatewayHeaders() / applyTraceHeaders()
- main/account.js: DesktopAccountRepo.getCheckinRequestHeaders()
- renderer/assets/dist-*.js: HttpService(axios) + registerHttpInterceptor()

2026-12-30 掉号事故：我们此前用 CLI 通道 UA + X-Product:WorkBuddy + 自造设备对
+ 32 位 hex 对话 id，且探活/签到与对话自称两个客户端 —— 上游把账号标记了。
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from workbuddy_impl import headers as wbh

DOC = {
    "account": {"uid": "04d37153-c6ac-44a0-8466-b3bf59625bf9"},
    "auth": {"accessToken": "tok", "domain": "www.codebuddy.cn"},
}


def test_chat_headers_match_official_client():
    h = wbh.chat_headers(DOC)
    # 官方 UA 形态：WorkBuddy/<app> WorkBuddy/<app> CLI/<cli>
    assert h["User-Agent"] == f"WorkBuddy/{wbh.APP_VERSION} WorkBuddy/{wbh.APP_VERSION} CLI/{wbh.CLI_VERSION}"
    # 官方 X-Product 取 deploymentType || 'SaaS'
    assert h["X-Product"] == "SaaS"
    assert h["X-IDE-Type"] == "WorkBuddy" and h["X-IDE-Name"] == "WorkBuddy"
    assert h["X-IDE-Version"] == wbh.APP_VERSION
    assert h["X-Private-Data"] == "true"
    assert h["X-Agent-Purpose"] == "conversation"
    assert h["X-Agent-Intent"] == "craft"
    assert h["X-User-Id"] == DOC["account"]["uid"]
    assert h["X-Domain"] == "www.codebuddy.cn"
    assert h["Accept"] == "application/json"
    assert h["Content-Type"] == "application/json"
    assert h["x-requested-with"] == "XMLHttpRequest"
    assert h["x-codebuddy-request"] == "1"
    assert "acp-connection-id" in h
    # 官方 trace 家族
    for k in ("traceparent", "b3", "X-B3-TraceId", "X-B3-ParentSpanId", "X-B3-SpanId", "X-B3-Sampled", "X-Trace-ID"):
        assert k in h, k
    assert h["traceparent"].startswith("00-") and h["traceparent"].endswith("-01")
    # 官方对话 id 是连字符 uuid v4
    import uuid
    for k in ("X-Conversation-Message-ID", "X-Request-ID", "acp-connection-id"):
        uuid.UUID(h[k])          # 必须是合法 uuid
        assert len(h[k]) == 36   # 连字符形态，不是 32 位 hex
    # 官方客户端从不发这些头
    for absent in ("X-Machine-ID", "X-Session-ID", "X-Root-Request-ID", "Origin", "Referer"):
        assert absent not in h, absent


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
    # 官方客户端这条路径不发归属头，也不发设备对
    for absent in ("X-Product", "X-IDE-Name", "X-Agent-Purpose", "X-Machine-ID", "X-Session-ID"):
        assert absent not in h, absent


def test_billing_headers_include_device_token_when_available():
    h = wbh.billing_headers(DOC, device_token="tok-turing")
    assert h["X-Device-Token"] == "tok-turing"


def test_refresh_headers_carry_auth_refresh_source():
    h = wbh.refresh_headers(DOC, "rt-123")
    assert h["X-Refresh-Token"] == "rt-123"
    assert h["X-Auth-Refresh-Source"] == "workbuddy"
    assert h["X-Requested-With"] == "XMLHttpRequest"
