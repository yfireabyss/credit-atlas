"""WorkBuddy 出站请求头：与**官方 WorkBuddy 桌面客户端 5.11.6 + CLI 2.176.0** 逐字段对齐。

**唯一出处**。WB 插件的所有出口（chat / billing / catalog / busy / refresh）都必须从这里取头，
任何模块不得就地拼头。

对齐依据（逆向自 office 主机）：

- `/opt/apps/workbuddy/resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs`
  —— 桌面端真正发模型请求的是随附 CLI（日志 pid 实测 `Sending request … url=https://www.workbuddy.cn/v2/chat/completions`）。
  头构造在 `axiosToFetchAdapter()`：
    `Q[CONVERSATION_ID_HEADER]=Z.id`（会话 id，UUID v4 带连字符，整会话恒定）
    `Q[CONVERSATION_REQUEST_ID_HEADER]=es`（`generateConversationRequestId()` = UUIDv7 去连字符，32 位小写 hex）
    `Q[CONVERSATION_MESSAGE_ID_HEADER]=Z.messageId`、`Q[REQUEST_ID_HEADER]=Z.messageId`（**同一个值**，UUIDv7 去连字符）
    `Q[AGENT_INTENT]=Z.meta["codebuddy.ai/mode"] ?? "craft"`
    `Q[AGENT_RUNTIME]=resolveSessionAgentRuntime(Z)`（`local-agent`/`cloud-agent`/`agent-agent`/`other`，缺省 `other`）
    `Q[AGENT_PURPOSE]=purpose`（主对话 `conversation`）
    `Q[AGENT_TYPE_HEADER]=resolveModelCallAgentType(Z)`（主会话 `main`）
    `X-Request-ID == X-Conversation-Message-ID`；`X-Conversation-Request-ID` 是另一个 UUIDv7 hex。
  trace 头由 `injectOtelSpanHeaders` 注入：
    `traceparent = 00-{traceId}-{spanId}-{01|00}`，`b3 = {traceId}-{spanId}-{1|0}[-{parentSpanId}]`，
    `X-B3-ParentSpanId` **只在有 parentSpanId 时**才设。
  官方 CLI 的模型请求**不设** `acp-connection-id`、`x-codebuddy-request`（它们只用于本地 ACP/代理通道）。
  `X-Machine-ID`/`X-Session-ID` 只有常量定义，**没有任何写入点**。
- `/opt/apps/workbuddy/resources/app.asar` 主进程 → `buildVlmGatewayHeaders()` + `applyGatewayHeaders()` + `applyTraceHeaders()`
  —— 主进程 VLM 桥的口径（身份头、X-Product/X-IDE-*）；`main/account.js` → `getCheckinRequestHeaders()`（签到 X-Device-Token）。
- 官方实测日志（`~/.workbuddy/logs/…/2026-12-31-13-59-14__*.log`）：
  `user-agent: WorkBuddy/5.11.6 WorkBuddy/5.11.6 CLI/2.176.0`、`x-domain: www.workbuddy.cn`、`x-product: SaaS`。

**判据只有一条：官方客户端发什么我们就发什么，官方不发的一律不发。**

模块间共享的两条纪律：

1. 一个出口只对应一种身份形状（chat 与 billing 不再互相矛盾）。
2. 官方没有的头，我们也不加（尤其 `X-Machine-ID` / `X-Session-ID`）。
"""
from __future__ import annotations

import hashlib
import json
import os
import secrets
import time
import uuid

# ── UUID 工具（官方算法）────────────────────────────────────────────────────────
#: 官方 `uuidv7()` = uuid v7：48 位毫秒时间戳 + 版本位 0111 + 变体位 10 + 其余随机；
#: 拼头时 `.replace(/-/g,"")` → 32 位小写 hex。
#: `conversationRequestId` 另有断言：`must be a lowercase UUIDv7 encoded as 32 hexadecimal characters`。


def uuid7_hex(now_ms: int | None = None) -> str:
    """生成官方同形态的 UUIDv7（32 位小写 hex，无连字符）。"""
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
    """生成官方会话 id 同形态的 UUID v4（带连字符 36 字符，小写）。"""
    return str(uuid.uuid4())


#: 官方 model request 的 agent 头默认值（主会话）
AGENT_INTENT_DEFAULT = "craft"
AGENT_RUNTIME_DEFAULT = "other"
AGENT_TYPE_DEFAULT = "main"
AGENT_PURPOSE_DEFAULT = "conversation"

# ── 版本（取自 office 上安装的官方桌面客户端 package.json：@genie/workbuddy-desktop 5.11.6）──
APP_VERSION = "5.11.6"
#: 官方桌面客户端的 UA 形态是 `WorkBuddy/<app> WorkBuddy/<app> CLI/<cli>`；
#: cli 段在官方代码里是可选的（`platformVersion` 缺失时整段省略）。
CLI_VERSION = "2.176.0"

CN_CHAT_BASE = "https://www.workbuddy.cn"
CN_BILLING_BASE = "https://www.codebuddy.cn"

DEVICE_NAMESPACE = "dsh-connect-workbuddy/device/v1"
ATTRIBUTION_CLIENT_NAME = "WorkBuddy"

#: 官方客户端的 http 层用 axios，账号/计费请求默认带这个 UA。
AXIOS_UA = "axios/1.16.1"


# ── 区域与基址 ────────────────────────────────────────────────────────────────
def region_of(domain: str) -> str:
    return "global" if ".workbuddy.ai" in str(domain or "") else "cn"


def chat_base(doc: dict) -> str:
    return "https://www.workbuddy.ai" if region_of((doc.get("auth") or {}).get("domain")) == "global" else CN_CHAT_BASE


def billing_base(doc: dict) -> str:
    """官方 billing 主机：CN 固定 www.codebuddy.cn，国际版走账号自己的域。"""
    return "https://www.workbuddy.ai" if region_of((doc.get("auth") or {}).get("domain")) == "global" else CN_BILLING_BASE


def accept_language_of(doc: dict) -> str:
    return "en-US" if region_of((doc.get("auth") or {}).get("domain")) == "global" else "zh-CN"


# ── 设备身份（保留读盐能力，但**官方客户端不发设备对**，故默认不启用）────────────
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
    """读设备盐；首次（文件不存在）按 WB 插件 ensureDeviceSalt 同口径生成一次。

    规则（与 dsh-connect-workbuddy `device-salt.ts` 一致）：
      - 文件存在且合法 → 用它，永不改写；
      - 文件不存在 → `secrets.token_hex(32)` 生成 64 位小写 hex 并落盘
        （`.workbuddy-device.json`，version=1，0600）；
      - 文件存在但读不懂 → 返回空串，**不重新生成**（那等于静默换设备）。

    盐是**每台机器一个**（不是每个账号一个）；账号级隔离由 uid 进入哈希输入实现。
    """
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
    """按 WB 插件（dsh-connect-workbuddy device-id.ts）逐字节同式派生虚拟设备码。

        sha256( "dsh-connect-workbuddy/device/v1" + "\0" + salt + "\0" + purpose + "\0" + uid )
        .hexdigest()[:36]

    - 每个账号（uid）独立一个设备码：同 uid + 同 salt + 同 purpose 恒同，异 uid 互异；
    - 结果 36 位小写 hex，与官方 36 字符 UUID 去连字符同形；
    - 盐为 64 位 hex 本机盐（见 read_salt / .workbuddy-device.json），只生成一次。
    """
    if not uid or not salt:
        return ""
    return hashlib.sha256(
        f"{DEVICE_NAMESPACE}\0{salt}\0{purpose}\0{uid}".encode("utf-8")
    ).hexdigest()[:36]


#: 官方客户端**从不发送**的设备类请求头。任何出站路径都不得再注入它们。
#: 依据：office 主机官方 CLI 源码 —— `X-Machine-ID`/`X-Session-ID` 只有常量定义、无写入点；
#: 主进程 `buildVlmGatewayHeaders()` 字段清单里也没有。
#: 我方曾按账号 uid 哈希造出一对同形 36 位 hex 塞进对话/计费头，等于在「自称官方桌面端」
#: 的同时附带一个官方从不声明的维度。
#: 注：官方 CLI **有** `X-Root-Request-ID`（`meta.rootRequestId` 存在时才发，主会话一般没有），
#: 因此它不在禁头列表里，改为 chat_headers 的可选参数。
FORBIDDEN_DEVICE_HEADERS = ("X-Machine-ID", "X-Session-ID")


def device_identity_pair(uid: str, salt: str) -> dict:
    """唯一设备身份派生入口（账号行 device 字段 / 请求头 / 插件 hook 共用）。"""
    if not uid or not salt:
        return {}
    return {"machineId": derive_device_id(str(uid), "machine", salt),
            "sessionId": derive_device_id(str(uid), "session", salt)}


# ── 身份头（官方 buildVlmGatewayHeaders）─────────────────────────────────────
def identity_headers(doc: dict) -> dict:
    """官方 buildVlmGatewayHeaders 的那一份：账号身份 + 客户端自称。

    - `X-Product` 官方取 `deploymentType || 'SaaS'`，我们没有该部署形态，用默认 'SaaS'。
    - `X-Private-Data` 官方固定 'true'（体验优化计划关闭 = 这段对话不用于改进模型）。
    """
    auth = doc.get("auth") or {}
    acct = doc.get("account") or {}
    uid = str(acct.get("uid") or "")
    enterprise = str(acct.get("enterpriseId") or "")
    domain = str(auth.get("domain") or "")
    headers: dict = {}
    if uid:
        headers["X-User-Id"] = uid
    if enterprise:
        headers["X-Enterprise-Id"] = enterprise
        headers["X-Tenant-Id"] = enterprise
    if domain:
        headers["X-Domain"] = domain
    headers["X-Product"] = "SaaS"
    headers["X-IDE-Type"] = ATTRIBUTION_CLIENT_NAME
    headers["X-IDE-Name"] = ATTRIBUTION_CLIENT_NAME
    headers["X-IDE-Version"] = APP_VERSION
    headers["X-Private-Data"] = "true"
    headers["User-Agent"] = (f"WorkBuddy/{APP_VERSION} WorkBuddy/{APP_VERSION}"
                             + (f" CLI/{CLI_VERSION}" if CLI_VERSION else ""))
    return headers


# ── 追踪头（官方 injectOtelSpanHeaders）──────────────────────────────────────
def trace_headers(parent_span_id: str | None = None, sampled: bool = True) -> dict:
    """官方 injectOtelSpanHeaders：traceparent / b3 / X-B3-* / X-Trace-ID。

    - `traceparent = 00-{traceId}-{spanId}-{01|00}`（traceId 32 位 hex，spanId 16 位 hex）
    - `b3 = {traceId}-{spanId}-{1|0}`，有 parentSpanId 时再拼 `-{parentSpanId}`
    - `X-B3-ParentSpanId` **只在有 parentSpanId 时**才设
    """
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


# ── 对话头（官方 CLI axiosToFetchAdapter 那一份）───────────────────────────────
def chat_headers(doc: dict, salt: str = "", stable_conversation_id: str | None = None,
                 *, conversation_id: str | None = None, message_id: str | None = None,
                 request_id: str | None = None,
                 agent_intent: str | None = None, agent_runtime: str | None = None,
                 agent_type: str | None = None, agent_purpose: str | None = None,
                 root_request_id: str | None = None,
                 parent_conversation_id: str | None = None,
                 compaction: str | None = None, context_compacted: str | None = None) -> dict:
    """官方打 `https://www.workbuddy.cn/v2/chat/completions` 的那一份，逐字段复刻。

    本地生成字段（算法与官方一致，见模块头注释）：
    - `X-Conversation-ID` = 会话 id（UUID v4，带连字符），整会话恒定；
    - `X-Conversation-Request-ID` = UUIDv7 去连字符（32 位小写 hex），每轮换；
    - `X-Conversation-Message-ID` = UUIDv7 去连字符，每请求换；
    - `X-Request-ID` = **与 `X-Conversation-Message-ID` 同一个值**（官方 `Z.messageId`）。

    头集合：官方 CLI 模型请求**不设** `acp-connection-id` / `x-codebuddy-request`，所以这里也不设。
    `X-Root-Request-ID` / `X-Parent-Conversation-ID` / `X-Compaction` / `X-Context-Compacted` 只在传值时发。
    """
    auth = doc.get("auth") or {}
    headers = dict(identity_headers(doc))
    headers["Authorization"] = f"Bearer {auth.get('accessToken') or ''}"
    headers["Accept"] = "application/json"
    headers["Content-Type"] = "application/json"
    headers["x-requested-with"] = "XMLHttpRequest"
    conv_id = conversation_id or stable_conversation_id or uuid4_dash()
    msg_id = message_id or uuid7_hex()
    req_id = request_id or uuid7_hex()
    headers["X-Conversation-ID"] = conv_id
    headers["X-Conversation-Request-ID"] = req_id
    headers["X-Conversation-Message-ID"] = msg_id
    headers["X-Request-ID"] = msg_id
    headers["X-Agent-Intent"] = agent_intent or AGENT_INTENT_DEFAULT
    headers["X-Agent-Runtime"] = agent_runtime or AGENT_RUNTIME_DEFAULT
    headers["X-Agent-Type"] = agent_type or AGENT_TYPE_DEFAULT
    headers["X-Agent-Purpose"] = agent_purpose or AGENT_PURPOSE_DEFAULT
    if root_request_id:
        headers["X-Root-Request-ID"] = root_request_id
    if parent_conversation_id:
        headers["X-Parent-Conversation-ID"] = parent_conversation_id
    if compaction:
        headers["X-Compaction"] = compaction
    if context_compacted:
        headers["X-Context-Compacted"] = context_compacted
    headers.update(trace_headers())
    return {k: v for k, v in headers.items()
            if v not in ("", None) and k not in FORBIDDEN_DEVICE_HEADERS}


# ── 账号/计费头（官方 renderer 的 axios 层 + 账号拦截器）────────────────────
def billing_headers(doc: dict, device_token: str = "", accept_language: bool = True, salt: str = "") -> dict:
    """官方签到/额度/套餐查询用的那一份。

    官方桌面客户端这条路径走 axios：
    - 实例默认 `Content-Type: application/json`、`Accept: application/json`；
    - 请求拦截器注入 `Authorization`、`x-request-id`；
    - 账号拦截器注入 `X-User-Id` / `X-Enterprise-Id` / `X-Tenant-Id`；
    - UA 走 axios 默认 `axios/1.16.1`；
    - 签到额外带 `X-Device-Token`（Turing 风控设备令牌，取不到就不带）；
    - 额度/套餐查询额外带 `Accept-Language`。
    """
    auth = doc.get("auth") or {}
    acct = doc.get("account") or {}
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Authorization": f"Bearer {auth.get('accessToken') or ''}",
        "x-request-id": str(uuid.uuid4()),
        "User-Agent": AXIOS_UA,
    }
    uid = str(acct.get("uid") or "")
    enterprise = str(acct.get("enterpriseId") or "")
    domain = str(auth.get("domain") or "")
    if uid:
        headers["X-User-Id"] = uid
    if enterprise:
        headers["X-Enterprise-Id"] = enterprise
        headers["X-Tenant-Id"] = enterprise
    if domain:
        headers["X-Domain"] = domain
    if accept_language:
        headers["Accept-Language"] = accept_language_of(doc)
    # 官方签到路径：DesktopAccountRepo.getCheckinRequestHeaders()
    #   const r = await getTuringDeviceTokenResult?.()
    #   if (r?.token) return { "X-Device-Token": r.token }
    #   if (r?.error) return { "X-Device-Token-Error": r.error }
    # 设备令牌存账号库（doc.deviceIdentity），由官方客户端/采集端写一次、之后复用。
    ident = doc.get("deviceIdentity") or {}
    token = device_token or str(ident.get("xDeviceToken") or "")
    if token:
        headers["X-Device-Token"] = token
    elif str(ident.get("xDeviceTokenError") or ""):
        headers["X-Device-Token-Error"] = str(ident["xDeviceTokenError"])
    return {k: v for k, v in headers.items()
            if v not in ("", None) and k not in FORBIDDEN_DEVICE_HEADERS}


def auth_headers(domain: str = "", token: str = "", json_body: bool = False) -> dict:
    """授权链路（账号资料等带 Authorization 的请求）的唯一请求头入口。"""
    h = {
        "Accept": "application/json",
        "User-Agent": CLIENT_UA,
        "Accept-Language": accept_language_of({"auth": {"domain": domain}}),
    }
    if json_body:
        h["Content-Type"] = "application/json"
    if token:
        h["Authorization"] = f"Bearer {token}"
    if domain:
        h["X-Domain"] = domain
    h.update(trace_headers())
    return h


#: 官方授权链路（state / token 轮询）显式声明的「无身份」头：告诉网关这段请求不携带账号身份。
AUTH_STATE_NO_HEADERS = {
    "X-No-Authorization": "true",
    "X-No-User-Id": "true",
    "X-No-Enterprise-Id": "true",
    "X-No-Department-Info": "true",
}


def auth_state_headers(domain: str = "", json_body: bool = False,
                       device_token: str = "", qimei36: str = "") -> dict:
    """官方 `auth/state` 与 `auth/token` 轮询用的请求头。

    官方 `fetchAuthState` / `loopGetToken`：`enterpriseHeaders()`（X-Domain 取端点 host）+
    `authStateHeaderComposer.compose()`（`X-Custom-Channel-Id: unknown`；有 Turing 设备令牌就带
    `X-Device-Token`；有 qimei36 就带 `X-Device-Id-List: {"qimei36": "..."}`）+ trace 头 +
    `X-No-Authorization` / `X-No-User-Id` / `X-No-Enterprise-Id` / `X-No-Department-Info` = true。
    """
    h = {
        "Accept": "application/json",
        "User-Agent": CLIENT_UA,
        "Accept-Language": accept_language_of({"auth": {"domain": domain}}),
        "X-Custom-Channel-Id": "unknown",
    }
    if json_body:
        h["Content-Type"] = "application/json"
    if domain:
        h["X-Domain"] = domain
    if device_token:
        h["X-Device-Token"] = device_token
    if qimei36:
        h["X-Device-Id-List"] = json.dumps({"qimei36": str(qimei36)}, ensure_ascii=False)
    h.update(AUTH_STATE_NO_HEADERS)
    h.update(trace_headers())
    return {k: v for k, v in h.items() if v not in ("", None)}


def search_headers(doc: dict, agentic: bool = False) -> dict:
    """联网搜索的唯一请求头入口（Authorization/Accept 由请求类型决定）。"""
    auth = doc.get("auth") or {}
    return {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {auth.get('accessToken') or ''}",
        "Accept": "text/event-stream" if agentic else "application/json",
        "User-Agent": (f"WorkBuddy/{APP_VERSION} WorkBuddy/{APP_VERSION}"
                       + (f" CLI/{CLI_VERSION}" if CLI_VERSION else "")),
    }


def refresh_headers(doc: dict, refresh_token: str) -> dict:
    """刷新登录态用的那一份（官方 `refreshSession`）：X-Domain + X-Refresh-Token +
    `X-Auth-Refresh-Source: plugin` + trace 头。"""
    auth = doc.get("auth") or {}
    domain = str(auth.get("domain") or "")
    if not domain:
        domain = billing_base(doc).split("//", 1)[-1]
    headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "User-Agent": CLIENT_UA,
        "X-Refresh-Token": refresh_token,
        "X-Auth-Refresh-Source": "plugin",
        "X-Domain": domain,
    }
    headers.update(trace_headers())
    return {k: v for k, v in headers.items() if v not in ("", None)}


#: 官方桌面端/CLI 的统一 UA（WorkBuddy 三段式）。
CLIENT_UA = (f"WorkBuddy/{APP_VERSION} WorkBuddy/{APP_VERSION}"
             + (f" CLI/{CLI_VERSION}" if CLI_VERSION else ""))


# ── 模型目录头（官方 /v3/config 走同一个 axios 层）──────────────────────────
def catalog_headers(doc: dict) -> dict:
    """官方读产品配置用的那一份：axios 底座 + 账号身份头。"""
    headers = billing_headers(doc, accept_language=False)
    headers["Accept"] = "application/json"
    return headers


# ── 模型负载探针头（官方客户端无此端点，沿用其身份 + legacy 读取形态）────────
def busy_headers(doc: dict) -> dict:
    """`/v2/chat/busy` 是插件侧探针端点，官方客户端不发这个请求。

    这里给的是「与其它路径同一身份」的读取形态：官方身份头 + Accept 宽格式。
    """
    auth = doc.get("auth") or {}
    headers = dict(identity_headers(doc))
    headers["Authorization"] = f"Bearer {auth.get('accessToken') or ''}"
    headers["Accept"] = "application/json, text/plain, */*"
    headers["Content-Type"] = "application/json"
    headers["x-requested-with"] = "XMLHttpRequest"
    headers["x-request-id"] = str(uuid.uuid4())
    return {k: v for k, v in headers.items() if v not in ("", None)}


# ── 成长中心（官方桌面客户端不走这些端点，沿用同一身份以免两条路径自称不同客户端）──
def growth_desktop_headers(doc: dict) -> dict:
    """成长中心「桌面」族：官方身份头 + 桌面 UA + 账号身份。"""
    auth = doc.get("auth") or {}
    acct = doc.get("account") or {}
    headers = dict(identity_headers(doc))
    headers["Authorization"] = f"Bearer {auth.get('accessToken') or ''}"
    headers["Content-Type"] = "application/json"
    headers["Accept"] = "application/json"
    headers["x-requested-with"] = "XMLHttpRequest"
    headers["x-request-id"] = str(uuid.uuid4())
    headers["X-Domain"] = "copilot.tencent.com"
    uid = str(acct.get("uid") or "")
    if uid:
        headers["X-User-Id"] = uid
    return {k: v for k, v in headers.items() if v not in ("", None)}


def growth_web_headers(doc: dict) -> dict:
    """成长中心「网页端」族：浏览器形状 + x-client-platform: web（官网前端口径）。"""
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
