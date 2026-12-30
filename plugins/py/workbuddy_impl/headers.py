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
    """读设备盐。

    权威来源是**核心的 `DATA_DIR/device-salt.json`**（核心 device.py 写、核心读，
    一次性生成、永不改写）；`.workbuddy-device.json`（DSH 插件自己的盐）只作后备。

    两边各有一份盐不是巧合而是要消除的隐患：核心的盐原本放在 platform.json 的
    `deviceSalt` 段里，那个文件会被整份重写，盐一旦被覆盖就会**静默重新生成**，
    于是全部账号的派生设备码同时翻新 —— 上游看到的是「这批账号集体换了新设备」。
    """
    for path in (os.path.join(data_dir or "", "device-salt.json"),
                 os.path.join(cred_dir or "", ".workbuddy-device.json"),
                 os.path.join(data_dir or "", ".workbuddy-device.json")):
        if not path or not os.path.isfile(path):
            continue
        try:
            doc = json.load(open(path, encoding="utf-8"))
            salt = str(doc.get("salt") or "")
            if len(salt) == 64 and all(c in "0123456789abcdef" for c in salt):
                return salt
        except Exception:
            continue
    return ""


def device_headers(doc: dict, salt: str = "") -> dict:
    """设备头：**恒定返回空**（与官方 WorkBuddy 桌面客户端一致）。

    官方客户端（v5.11.6）的 `app.asar` 里，`X-Machine-ID` / `X-Session-ID` 这两个头
    **出现 0 次**——它从不声明设备身份。它的设备身份是真机硬件指纹（腾讯 qimei SDK
    签发的 qimei36），而且**只进环境变量 `CODEBUDDY_QIMEI36` 与埋点上报，从不作为
    HTTP 头**。

    我们曾经在这里发一对「按 uid 派生的伪设备码」：那既不是官方形状，又是一个可被
    上游按「同一批账号在换设备」来归类的信号（本机 salt 一旦被覆盖而重生成，全部账号
    的设备码会同时翻新）。qimei36 需要官方 SDK + appKey + 原生 DLL，拿不到。

    因此按「所有环节与官方完全一致」这条要求：**不发**。少两个头总比多两个官方
    从不发的头好 —— 后者等于向网关声明「我自称有设备身份」，而真客户端从不这么声明。

    真设备档（`X-Device-Token`）本插件支持（`deviceToken.file` 文件源），那是官方
    真实形状，与这里的伪设备对互斥、不能叠加；需要时由该文件源提供，不走本函数。
    """
    return {}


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
    return {k: v for k, v in headers.items() if v not in ("", None)}


# ── 账号/计费头（官方 renderer 的 axios 层 + 账号拦截器）────────────────────
def billing_headers(doc: dict, device_token: str = "", accept_language: bool = True) -> dict:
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
    return {k: v for k, v in headers.items() if v not in ("", None)}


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
