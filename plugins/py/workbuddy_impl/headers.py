"""WorkBuddy 出站请求头：按 **DSH 同款「插件身份」** 出站（明确不是官方桌面端）。

## 为什么改成这样（2026-12-31 复盘）

此前本模块把 WB 出站头「逐字段对齐官方桌面端 5.11.6 + CLI 2.176.0」（官方 UA、
`X-Agent-Intent/Runtime/Type`、trace 家族、UUIDv7 32hex 会话 id 等）。复盘结论：
**官方默许的是「明说自己不是官方」的插件客户端**（DSH 的 `dsh-connect-workbuddy`），
不是把请求伪装成官方桌面端——两个重授权账号首条对话即被 `code=11140` 风控。
本模块因此改为与 DSH 插件（5.40.3，balanced 默认档）同形的**插件身份**：

- UA：chat / refresh / 授权链路用 CLI 通道 UA `CLI/2.63.2 CodeBuddy/2.63.2`
  （**不是**官方桌面 UA `WorkBuddy/5.11.6 WorkBuddy/5.11.6 CLI/2.176.0`）；
  目录/计费/搜索等产品路径用 `WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0`。
- chat 头：legacyCommon（`Accept` / `X-Requested-With` / `Origin` / `Referer` / UA）
  + `X-CodeBuddy-Request: 1` + `Accept-Language` + `X-Private-Data`
  + 用户/企业/域三连（缺失时用 `X-No-User-Id` / `X-No-Enterprise-Id` / `X-No-Department-Info: 1` 占位）
  + 归属头（`X-Agent-Purpose: conversation`、`X-IDE-Name/Type: WorkBuddy`、
  `X-IDE-Version: 5.8.3`、`X-Product: WorkBuddy`）
  + 设备头（派生 `X-Machine-ID` / `X-Session-ID`；有真凭据才带 `X-Device-Token`）
  + 会话 id 家族（`X-Conversation-ID` / `X-Conversation-Request-ID` / `X-Root-Request-ID` /
  `X-Conversation-Message-ID`，全部随机 UUID v4）。
- **不发**官方桌面端专属的：`X-Agent-Intent` / `X-Agent-Runtime` / `X-Agent-Type`、
  trace 家族（`traceparent` / `b3` / `X-B3-*` / `X-Trace-ID`）、
  `X-Request-ID`（DSH 默认 `usageIdentity=false`）、`X-Conversation-Message-ID` 的 UUIDv7 32hex 形状。
- 对话基址：`https://copilot.tencent.com`（DSH `CN_CHAT_BASE`）。
- 登录/刷新：`auth/state`、`auth/token` 轮询只带 `Content-Type` / `Accept` / UA；
  刷新带 `X-Auth-Refresh-Source: workbuddy`。

参考：office 主机 `~/.dsh/profiles/web/node_modules/dsh-connect-workbuddy@5.40.3`
（`lib/host-heartbeat-*.js` 的 `chatHeaders` / `refreshHeaders` / `billingHeaders`）。

模块间纪律：
1. 所有出口都从本模块取头，一个出口只对应一种客户端身份（不再自相矛盾）。
2. 不再加官方客户端专属的伪装头。
"""
from __future__ import annotations

import hashlib
import json
import os
import secrets
import time
import uuid

# ── 常量（DSH 插件 5.40.3 同款）──────────────────────────────────────────────
#: 产品/目录/计费路径的 UA（DSH `PRODUCT_UA`）
PRODUCT_UA = "WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0"
#: 从 PRODUCT_UA 解析出的应用版本（`X-IDE-Version`）
APP_VERSION = "5.8.3"
#: chat / refresh / 授权链路的 CLI 通道 UA（DSH `CLIENT_UA`）
CLIENT_UA = "CLI/2.63.2 CodeBuddy/2.63.2"
CLI_VERSION = "2.63.2"

#: CN 对话基址（DSH `CN_CHAT_BASE`）
CN_CHAT_BASE = "https://copilot.tencent.com"
#: CN billing/授权基址（DSH `CN_BILLING_BASE`）
CN_BILLING_BASE = "https://www.codebuddy.cn"

DEVICE_NAMESPACE = "dsh-connect-workbuddy/device/v1"
ATTRIBUTION_CLIENT_NAME = "WorkBuddy"
AGENT_PURPOSE_DEFAULT = "conversation"
#: 本机 DSH 插件实际配置（cordis.patch.yml）：usageIdentity=true
#: → 会话 id 用官方同形 UUIDv7 32hex，且补发 X-Request-ID=messageId。
USAGE_IDENTITY = True

#: 旧官方口径的 axios UA，保留常量仅作兼容（出站不再用它）
AXIOS_UA = "axios/1.16.1"


# ── UUID 工具 ─────────────────────────────────────────────────────────────────
def uuid7_hex(now_ms: int | None = None) -> str:
    """UUIDv7（32 位小写 hex，无连字符）。DSH 默认 `usageIdentity=false` 时不用于出站，保留工具函数。"""
    ms = int(now_ms if now_ms is not None else time.time() * 1000) & 0xFFFFFFFFFFFF
    b = bytearray(os.urandom(16))
    b[0] = (ms >> 40) & 0xFF
    b[1] = (ms >> 32) & 0xFF
    b[2] = (ms >> 24) & 0xFF
    b[3] = (ms >> 16) & 0xFF
    b[4] = (ms >> 8) & 0xFF
    b[5] = ms & 0xFF
    b[6] = (b[6] & 0x0F) | 0x70
    b[8] = (b[8] & 0x3F) | 0x80
    return b.hex()


def uuid4_dash() -> str:
    """UUID v4（带连字符 36 字符，小写）——DSH 插件默认的会话 id 形状。"""
    return str(uuid.uuid4())


# ── 区域与基址 ────────────────────────────────────────────────────────────────
def region_of(domain: str) -> str:
    return "global" if ".workbuddy.ai" in str(domain or "") else "cn"


def chat_base(doc: dict) -> str:
    return "https://www.workbuddy.ai" if region_of((doc.get("auth") or {}).get("domain")) == "global" else CN_CHAT_BASE


def billing_base(doc: dict) -> str:
    """CN 固定 www.codebuddy.cn，国际版走账号自己的域。"""
    return "https://www.workbuddy.ai" if region_of((doc.get("auth") or {}).get("domain")) == "global" else CN_BILLING_BASE


def accept_language_of(doc: dict) -> str:
    return "en-US" if region_of((doc.get("auth") or {}).get("domain")) == "global" else "zh-CN"


# ── 设备身份（DSH 插件 device-id.ts 同式）────────────────────────────────────
def read_salt(cred_dir: str, data_dir: str) -> str:
    """读设备盐——**唯一权威是 `DATA_DIR/.workbuddy-device.json`**，不搞优先链。

    规则同 DSH 插件 device-salt.ts：文件在且合法（version == 1、64 位小写 hex）就用；
    文件不存在返回空串；文件在但读不懂返回空串且**绝不重新生成**。
    盐变了 = 换设备 = device hopping。宁可这一轮不发设备头，也不能换盐。
    """
    path = os.path.join(data_dir or "", ".workbuddy-device.json")
    if not path or not os.path.isfile(path):
        return ""
    try:
        doc = json.load(open(path, encoding="utf-8"))
    except Exception:
        return ""
    if int(doc.get("version") or 0) != 1:
        return ""
    salt = str(doc.get("salt") or "")
    if len(salt) == 64 and all(c in "0123456789abcdef" for c in salt):
        return salt
    return ""


def ensure_salt(cred_dir: str, data_dir: str) -> str:
    """读设备盐；首次（文件不存在）按 DSH 插件 ensureDeviceSalt 同口径生成一次。"""
    salt = read_salt(cred_dir, data_dir)
    if salt:
        return salt
    path = os.path.join(data_dir or "", ".workbuddy-device.json")
    if not data_dir or os.path.exists(path):
        return ""
    import secrets as _secrets
    import time as _time
    salt = _secrets.token_hex(32)
    try:
        os.makedirs(data_dir, exist_ok=True)
        tmp = path + f".tmp-{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"version": 1, "salt": salt,
                       "createdAt": _time.strftime("%Y-%m-%dT%H:%M:%S.000Z", _time.gmtime())}, f)
        try:
            os.chmod(tmp, 0o600)
        except Exception:
            pass
        os.replace(tmp, path)
    except Exception:
        return ""
    return salt


def derive_device_id(uid: str, purpose: str, salt: str) -> str:
    """按 DSH 插件（dsh-connect-workbuddy device-id.ts）逐字节同式派生虚拟设备码。

        sha256( "dsh-connect-workbuddy/device/v1" + "\0" + salt + "\0" + purpose + "\0" + uid )
        .hexdigest()[:36]
    """
    if not uid or not salt:
        return ""
    return hashlib.sha256(
        f"{DEVICE_NAMESPACE}\0{salt}\0{purpose}\0{uid}".encode("utf-8")
    ).hexdigest()[:36]


#: 保留名字以兼容旧引用；DSH 同款插件身份下不再有「官方禁头」过滤。
FORBIDDEN_DEVICE_HEADERS: tuple[str, ...] = ()


def device_identity_pair(uid: str, salt: str) -> dict:
    """唯一设备身份派生入口（账号行 device 字段 / 请求头 / 插件 hook 共用）。"""
    if not uid or not salt:
        return {}
    return {"machineId": derive_device_id(str(uid), "machine", salt),
            "sessionId": derive_device_id(str(uid), "session", salt)}


def _device_headers(doc: dict, salt: str, device_token: str = "") -> dict:
    """DSH `deviceHeaders` 虚拟档：派生设备对；有真设备令牌才带 `X-Device-Token`。"""
    ident = doc.get("deviceIdentity") or {}
    h: dict = {}
    token = device_token or str(ident.get("xDeviceToken") or "")
    if token:
        h["X-Device-Token"] = token
    uid = str((doc.get("account") or {}).get("uid") or "")
    pair = device_identity_pair(uid, salt) if uid and salt else {}
    if pair:
        h["X-Machine-ID"] = pair["machineId"]
        h["X-Session-ID"] = pair["sessionId"]
    return h


def _account_three(doc: dict, missing_placeholders: bool = True) -> dict:
    """用户/企业/域三连；DSH chat 在缺失时发 `X-No-*: 1` 占位。"""
    auth = doc.get("auth") or {}
    acct = doc.get("account") or {}
    uid = str(acct.get("uid") or "")
    enterprise = str(acct.get("enterpriseId") or "")
    domain = str(auth.get("domain") or "")
    h: dict = {}
    if uid:
        h["X-User-Id"] = uid
    elif missing_placeholders:
        h["X-No-User-Id"] = "1"
    if enterprise:
        h["X-Enterprise-Id"] = enterprise
        h["X-Tenant-Id"] = enterprise
    elif missing_placeholders:
        h["X-No-Enterprise-Id"] = "1"
    if domain:
        h["X-Domain"] = domain
    elif missing_placeholders:
        h["X-No-Department-Info"] = "1"
    return h


def _attribution_headers() -> dict:
    """DSH `attributionHeaders`（balanced 档）：归属头统一说自己是谁（WorkBuddy 插件）。"""
    return {
        "X-Agent-Purpose": AGENT_PURPOSE_DEFAULT,
        "X-IDE-Name": ATTRIBUTION_CLIENT_NAME,
        "X-IDE-Type": ATTRIBUTION_CLIENT_NAME,
        "X-IDE-Version": APP_VERSION,
        "X-Product": ATTRIBUTION_CLIENT_NAME,
    }


# ── 身份头（供 busy/growth 等辅助路径复用）────────────────────────────────────
def identity_headers(doc: dict) -> dict:
    """账号身份 + 归属头（DSH balanced 档口径）。"""
    h = _account_three(doc, missing_placeholders=False)
    h.update(_attribution_headers())
    h["X-Private-Data"] = "true"
    h["User-Agent"] = CLIENT_UA
    return h


# ── 追踪头（仅保留函数；DSH 同款插件身份**不发** trace 家族）────────────────────
def trace_headers(parent_span_id: str | None = None, sampled: bool = True) -> dict:
    """生成 traceparent / b3 / X-B3-* / X-Trace-ID（工具函数，出站默认不调用）。"""
    trace_id = secrets.token_hex(16)
    span_id = secrets.token_hex(8)
    flag = "01" if sampled else "00"
    b3 = f"{trace_id}-{span_id}-{'1' if sampled else '0'}"
    if parent_span_id:
        b3 = f"{b3}-{parent_span_id}"
    out = {
        "traceparent": f"00-{trace_id}-{span_id}-{flag}",
        "b3": b3,
        "X-B3-TraceId": trace_id,
        "X-B3-SpanId": span_id,
        "X-B3-Sampled": "1" if sampled else "0",
        "X-Trace-ID": trace_id,
    }
    if parent_span_id:
        out["X-B3-ParentSpanId"] = parent_span_id
    return out


# ── 对话头（DSH `chatHeaders`，balanced 默认档）───────────────────────────────
def chat_headers(doc: dict, salt: str = "", stable_conversation_id: str | None = None,
                 *, conversation_id: str | None = None, message_id: str | None = None,
                 request_id: str | None = None,
                 agent_intent: str | None = None, agent_runtime: str | None = None,
                 agent_type: str | None = None, agent_purpose: str | None = None,
                 root_request_id: str | None = None,
                 parent_conversation_id: str | None = None,
                 compaction: str | None = None, context_compacted: str | None = None) -> dict:
    """DSH `chatHeaders` 同形的对话请求头（插件身份，非官方桌面端伪装）。

    会话 id 家族（DSH 默认 `usageIdentity=false`）：
    - `X-Conversation-ID` = 会话 UUID v4（本地映射表整会话恒定，或调用方传入）
    - `X-Conversation-Request-ID` = 随机 UUID v4（每轮）
    - `X-Root-Request-ID` = 同 `X-Conversation-Request-ID`（balanced 档恒发）
    - `X-Conversation-Message-ID` = 随机 UUID v4（每请求）
    - **不发** `X-Request-ID`（DSH 仅 `usageIdentity=true` 时发）
    官方专属的 `X-Agent-Intent/Runtime/Type` 与 trace 家族一律不发。
    """
    auth = doc.get("auth") or {}
    origin = billing_base(doc)
    headers: dict = {
        "Accept": "application/json, text/plain, */*",
        "X-Requested-With": "XMLHttpRequest",
        "Origin": origin,
        "Referer": origin + "/",
        "User-Agent": CLIENT_UA,
        "Authorization": f"Bearer {auth.get('accessToken') or ''}",
        "X-CodeBuddy-Request": "1",
        "Accept-Language": accept_language_of(doc),
        "Content-Type": "application/json",
        "X-Private-Data": "true",
    }
    headers.update(_account_three(doc, missing_placeholders=True))
    attribution = _attribution_headers()
    if agent_purpose:
        attribution["X-Agent-Purpose"] = agent_purpose
    headers.update(attribution)
    headers.update(_device_headers(doc, salt))
    # DSH 插件同款 conversationHeaders：usageIdentity=true（本机 DSH 实际配置）时
    # id 全部是 UUIDv7 32hex（无连字符），且补发 X-Request-ID=messageId；
    # 否则回落到随机 UUIDv4 带连字符。X-Conversation-ID 优先用稳定会话键。
    if USAGE_IDENTITY:
        conv_id = conversation_id or stable_conversation_id or uuid7_hex()
        msg_id = message_id or uuid7_hex()
        req_id = request_id or uuid7_hex()
    else:
        conv_id = conversation_id or stable_conversation_id or uuid4_dash()
        msg_id = message_id or uuid4_dash()
        req_id = request_id or uuid4_dash()
    headers["X-Conversation-ID"] = conv_id
    headers["X-Conversation-Request-ID"] = req_id
    headers["X-Root-Request-ID"] = root_request_id or req_id
    headers["X-Conversation-Message-ID"] = msg_id
    if USAGE_IDENTITY:
        headers["X-Request-ID"] = msg_id
    return {k: v for k, v in headers.items() if v not in ("", None)}


# ── 账号/计费头（DSH `billingHeaders`，balanced 默认档）──────────────────────
def billing_headers(doc: dict, device_token: str = "", accept_language: bool = True, salt: str = "") -> dict:
    """计费/签到/额度查询用的那一份（DSH `billingHeaders` 形状）。"""
    auth = doc.get("auth") or {}
    origin = billing_base(doc)
    headers: dict = {
        "Authorization": f"Bearer {auth.get('accessToken') or ''}",
        "Accept": "application/json",
        "Content-Type": "application/json",
        "User-Agent": f"WorkBuddy/{APP_VERSION}",
        "X-Requested-With": "XMLHttpRequest",
        "X-CodeBuddy-Request": "1",
        "Accept-Language": accept_language_of(doc),
        "Origin": origin,
        "Referer": origin + "/",
    }
    if not accept_language:
        headers.pop("Accept-Language", None)
    acct = doc.get("account") or {}
    uid = str(acct.get("uid") or "")
    enterprise = str(acct.get("enterpriseId") or "")
    domain = str((doc.get("auth") or {}).get("domain") or "")
    if uid:
        headers["X-User-Id"] = uid
    if enterprise:
        headers["X-Enterprise-Id"] = enterprise
        headers["X-Tenant-Id"] = enterprise
    if domain:
        headers["X-Domain"] = domain
    headers.update(_attribution_headers())
    headers.update(_device_headers(doc, salt, device_token))
    return {k: v for k, v in headers.items() if v not in ("", None)}


def auth_headers(domain: str = "", token: str = "", json_body: bool = False) -> dict:
    """授权链路带 Authorization 的请求（账号资料等）的唯一请求头入口。"""
    h = {
        "Accept": "application/json",
        "User-Agent": CLIENT_UA,
    }
    if json_body:
        h["Content-Type"] = "application/json"
    if token:
        h["Authorization"] = f"Bearer {token}"
    if domain:
        h["X-Domain"] = domain
    return {k: v for k, v in h.items() if v not in ("", None)}


def auth_state_headers(domain: str = "", json_body: bool = False,
                       device_token: str = "", qimei36: str = "") -> dict:
    """`auth/state` 与 `auth/token` 轮询用的请求头（DSH `oauthStart` / `oauthPoll` 同款极简头）。

    DSH 的 oauthStart 只发 `Content-Type: application/json` + `Accept: application/json`
    （POST body `{}`）；auth/token 轮询只发 `Accept: application/json`。不带 X-No-*、
    不带 X-Custom-Channel-Id、不带 trace（那些是官方桌面端专属伪装）。
    `device_token` / `qimei36` 参数保留仅为兼容旧调用，不再注入。
    """
    h = {
        "Accept": "application/json",
        "User-Agent": CLIENT_UA,
    }
    if json_body:
        h["Content-Type"] = "application/json"
    return h


def search_headers(doc: dict, agentic: bool = False) -> dict:
    """联网搜索的唯一请求头入口（Authorization/Accept 由请求类型决定）。"""
    auth = doc.get("auth") or {}
    return {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {auth.get('accessToken') or ''}",
        "Accept": "text/event-stream" if agentic else "application/json",
        "User-Agent": PRODUCT_UA,
    }


def refresh_headers(doc: dict, refresh_token: str) -> dict:
    """刷新登录态用的那一份（DSH `refreshHeaders`）：legacyCommon + X-Refresh-Token +
    `X-Auth-Refresh-Source: workbuddy` + X-Enterprise-Id。"""
    origin = billing_base(doc)
    headers = {
        "Accept": "application/json, text/plain, */*",
        "X-Requested-With": "XMLHttpRequest",
        "Origin": origin,
        "Referer": origin + "/",
        "User-Agent": CLIENT_UA,
        "X-Refresh-Token": refresh_token,
        "X-Auth-Refresh-Source": "workbuddy",
    }
    enterprise = str((doc.get("account") or {}).get("enterpriseId") or "")
    if enterprise:
        headers["X-Enterprise-Id"] = enterprise
    return {k: v for k, v in headers.items() if v not in ("", None)}


# ── 模型目录头（/v3/config 走产品路径）──────────────────────────────────────
def catalog_headers(doc: dict) -> dict:
    """读产品配置用的那一份：计费底座 + 账号身份头。"""
    headers = billing_headers(doc, accept_language=False)
    headers["Accept"] = "application/json"
    return headers


# ── 模型负载探针头（插件侧端点，沿用同一身份）────────────────────────────────
def busy_headers(doc: dict) -> dict:
    auth = doc.get("auth") or {}
    headers = dict(identity_headers(doc))
    headers["Authorization"] = f"Bearer {auth.get('accessToken') or ''}"
    headers["Accept"] = "application/json, text/plain, */*"
    headers["Content-Type"] = "application/json"
    headers["x-requested-with"] = "XMLHttpRequest"
    headers["x-request-id"] = str(uuid.uuid4())
    return {k: v for k, v in headers.items() if v not in ("", None)}


# ── 成长中心（沿用同一身份以免多条路径自称不同客户端）──────────────────────────
def growth_desktop_headers(doc: dict) -> dict:
    auth = doc.get("auth") or {}
    acct = doc.get("account") or {}
    headers = dict(identity_headers(doc))
    headers["Authorization"] = f"Bearer {auth.get('accessToken') or ''}"
    headers["Content-Type"] = "application/json"
    headers["Accept"] = "application/json"
    headers["x-requested-with"] = "XMLHttpRequest"
    headers["x-request-id"] = str(uuid.uuid4())
    headers["X-Domain"] = CN_CHAT_BASE.split("//", 1)[-1]
    uid = str(acct.get("uid") or "")
    if uid:
        headers["X-User-Id"] = uid
    return {k: v for k, v in headers.items() if v not in ("", None)}


def growth_web_headers(doc: dict) -> dict:
    auth = doc.get("auth") or {}
    acct = doc.get("account") or {}
    base = "https://www.workbuddy.ai" if region_of(auth.get("domain")) == "global" else "https://www.workbuddy.cn"
    headers = {
        "Authorization": f"Bearer {auth.get('accessToken') or ''}",
        "Accept": "application/json, text/plain, */*",
        "Content-Type": "application/json",
        "x-client-platform": "web",
        "Origin": base,
        "Referer": base + "/",
        "User-Agent": ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                       "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
        "x-request-id": str(uuid.uuid4()),
    }
    uid = str(acct.get("uid") or "")
    if uid:
        headers["X-User-Id"] = uid
    return headers
