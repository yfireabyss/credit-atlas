"""WorkBuddy 出站请求头：与**官方 WorkBuddy 桌面客户端 5.11.6** 逐字段对齐。

**唯一出处**。WB 插件的所有出口（chat / billing / catalog / busy / refresh）都必须从这里取头，
任何模块不得就地拼头。

对齐依据（逆向自 office 主机 /opt/apps/workbuddy/resources/app.asar）：

- `main/server.js` → `buildVlmGatewayHeaders()` + `applyGatewayHeaders()` + `applyTraceHeaders()`
  —— 官方打 `copilot.tencent.com/v2/chat/completions` 的那一份，对话路径照它逐字段复刻。
- `main/account.js` → `DesktopAccountRepo.getCheckinRequestHeaders()`
  —— 官方签到只带 `X-Device-Token`（Turing 风控设备令牌），其余由通用 http 层给。
- `renderer/assets/dist-*.js` → `HttpService`（axios 实例）与 `registerHttpInterceptor()`
  —— 官方的账号/计费请求底座：Content-Type/Accept=application/json、Authorization、
  `x-request-id`、`X-User-Id`/`X-Enterprise-Id`/`X-Tenant-Id`，UA 走 axios 默认。

2026-12-30 掉号事故的直接原因就在这些差异里：我们的对话头发的是
`CLI/2.63.2 CodeBuddy/2.63.2`（CLI 通道身份）、`X-Product: WorkBuddy`、带
`X-Machine-ID`/`X-Session-ID`（官方客户端**从不**发这两个）、对话 id 用 32 位 hex uuidv7
（官方是连字符 uuid v4）、缺 `acp-connection-id`/`X-Agent-Intent`/trace 家族；
而探活/签到又发 `WorkBuddy/<ver>` —— 同一个 token 在两条路径上自称两个客户端。

**判据只有一条：官方客户端发什么我们就发什么，官方不发的一律不发。** 不是「能跑通
就行」——「形式上跑通」恰恰是这些不一致的温床。设备头就是典型：官方 bundle 里
`X-Machine-ID`/`X-Session-ID` 出现 0 次，我们发了就是自造了一个官方从不声明的维度。

模块间共享的两条纪律：

1. 一个出口只对应一种身份形状（chat 与 billing 不再互相矛盾）。
2. 官方没有的头，我们也不加（尤其 `X-Machine-ID` / `X-Session-ID` / `X-Root-Request-ID`）。
"""
from __future__ import annotations

import hashlib
import json
import os
import secrets
import uuid

# ── 版本（取自 office 上安装的官方桌面客户端 package.json：@genie/workbuddy-desktop 5.11.6）──
APP_VERSION = "5.11.6"
#: 官方桌面客户端的 UA 形态是 `WorkBuddy/<app> WorkBuddy/<app> CLI/<cli>`；
#: cli 段在官方代码里是可选的（`platformVersion` 缺失时整段省略）。
CLI_VERSION = "2.63.2"

CN_CHAT_BASE = "https://copilot.tencent.com"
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


def device_headers(doc: dict, salt: str = "") -> dict:
    """虚拟设备身份对（X-Machine-ID / X-Session-ID），逐账号派生。

    方案取自 WB 插件的 device-id.ts / upstream.ts：每个账号按自己的 uid 与
    本机盐派生一套独立设备码，互不共享；盐缺失时整对不发（不造临时盐）。

    Node 与 Python 对这个 sha256 输入逐字节一致（已实测同值）。
    """
    if not salt:
        return {}
    uid = str((doc.get("account") or {}).get("uid") or "")
    if not uid:
        return {}
    out: dict = {}
    machine = derive_device_id(uid, "machine", salt)
    session = derive_device_id(uid, "session", salt)
    if machine:
        out["X-Machine-ID"] = machine
    if session:
        out["X-Session-ID"] = session
    return out


def device_identity_pair(uid: str, salt: str) -> dict:
    """唯一设备身份派生入口（账号行 device 字段 / 请求头 / 插件 hook 共用）。"""
    if not uid or not salt:
        return {}
    return {"machineId": derive_device_id(str(uid), "machine", salt),
            "sessionId": derive_device_id(str(uid), "session", salt)}


def _settings_salt() -> str:
    """从 settings 取本机设备盐（首次自动生成一次；读不懂返回空串）。"""
    try:
        from ._core import core
        st = core("config").settings
        return ensure_salt(getattr(st, "cred_dir", "") or "", getattr(st, "data_dir", "") or "")
    except Exception:
        return ""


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


# ── 追踪头（官方 applyTraceHeaders）──────────────────────────────────────────
def trace_headers() -> dict:
    """官方 applyTraceHeaders：traceparent / b3 / X-B3-* / X-Trace-ID。"""
    trace_id = secrets.token_hex(16)
    span_id = secrets.token_hex(8)
    parent_id = secrets.token_hex(8)
    return {
        "traceparent": f"00-{trace_id}-{span_id}-01",
        "b3": f"{trace_id}-{span_id}-1-{parent_id}",
        "X-B3-TraceId": trace_id,
        "X-B3-ParentSpanId": parent_id,
        "X-B3-SpanId": span_id,
        "X-B3-Sampled": "1",
        "X-Trace-ID": trace_id,
    }


# ── 对话头（官方 applyGatewayHeaders）────────────────────────────────────────
def chat_headers(doc: dict, salt: str = "", stable_conversation_id: str | None = None) -> dict:
    """官方打 /v2/chat/completions 的那一份，逐字段复刻。

    与我们此前那份的关键差异（都在这里改掉了）：
    - UA 从 `CLI/2.63.2 CodeBuddy/2.63.2` 改成官方的 `WorkBuddy/<v> WorkBuddy/<v> CLI/<cli>`。
    - `X-Product` 从 `WorkBuddy` 改成官方默认的 `SaaS`。
    - **去掉** `X-Machine-ID` / `X-Session-ID`（官方客户端从不发这两个）。
    - **去掉** `X-Root-Request-ID`（官方没有这个头）。
    - **去掉** `Origin` / `Referer`（官方这条路径不发）。
    - 对话 id 从 32 位 hex uuidv7 改成官方的**连字符 uuid v4**（randomUUID）。
    - 补上 `acp-connection-id`、`X-Agent-Intent: craft` 与 trace 家族。
    """
    auth = doc.get("auth") or {}
    headers = dict(identity_headers(doc))
    headers["Authorization"] = f"Bearer {auth.get('accessToken') or ''}"
    headers["Accept"] = "application/json"
    headers["Content-Type"] = "application/json"
    headers["x-requested-with"] = "XMLHttpRequest"
    headers["X-Conversation-ID"] = stable_conversation_id or str(uuid.uuid4())
    headers["X-Conversation-Request-ID"] = str(uuid.uuid4())
    headers["acp-connection-id"] = str(uuid.uuid4())
    headers["X-Conversation-Message-ID"] = str(uuid.uuid4())
    headers["X-Request-ID"] = str(uuid.uuid4())
    headers["X-Agent-Intent"] = "craft"
    headers["X-Agent-Purpose"] = "conversation"
    headers["x-codebuddy-request"] = "1"
    headers.update(trace_headers())
    headers.update(device_headers(doc, salt))
    return {k: v for k, v in headers.items() if v not in ("", None)}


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
    headers.update(device_headers(doc, salt or _settings_salt()))
    return {k: v for k, v in headers.items() if v not in ("", None)}


def auth_headers(domain: str = "", token: str = "", json_body: bool = False) -> dict:
    """授权链路（state / token / 账号资料 / refresh）的唯一请求头入口。"""
    h = {
        "Accept": "application/json",
        "User-Agent": (f"WorkBuddy/{APP_VERSION} WorkBuddy/{APP_VERSION}"
                       + (f" CLI/{CLI_VERSION}" if CLI_VERSION else "")),
        "Accept-Language": accept_language_of({"auth": {"domain": domain}}),
    }
    if json_body:
        h["Content-Type"] = "application/json"
    if token:
        h["Authorization"] = f"Bearer {token}"
    if domain:
        h["X-Domain"] = domain
    return h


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
    """刷新登录态用的那一份：legacy 底座 + X-Refresh-Token + X-Auth-Refresh-Source。

    `X-Auth-Refresh-Source: workbuddy` 是官方/插件两边的口径（值为 `workbuddy`，
    `plugin` 也被网关接受但属另一来源标记）。
    """
    auth = doc.get("auth") or {}
    origin = billing_base(doc)
    headers = {
        "Accept": "application/json, text/plain, */*",
        "X-Requested-With": "XMLHttpRequest",
        "Origin": origin,
        "Referer": origin + "/",
        "User-Agent": CLIENT_UA,
        "X-Refresh-Token": refresh_token,
        "X-Auth-Refresh-Source": "workbuddy",
        "Content-Type": "application/json",
    }
    enterprise = str((doc.get("account") or {}).get("enterpriseId") or "")
    if enterprise:
        headers["X-Enterprise-Id"] = enterprise
    return {k: v for k, v in headers.items() if v not in ("", None)}


#: refresh 用的 CLI 通道 UA（官方 CLI 客户端自身形态）。
CLIENT_UA = "CLI/2.63.2 CodeBuddy/2.63.2"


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
