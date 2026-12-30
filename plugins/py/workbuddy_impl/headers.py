"""WorkBuddy 出站请求头：与 dsh-connect-workbuddy 的四个头家族逐字段一一对应。

**唯一出处**。WB 插件的所有出口（chat / billing / catalog / busy）都必须从这里取头，
任何模块不得就地拼头——2026-12-30 的掉号事故就是这么来的：探活用了裸 `WorkBuddy`
加缺一半归属头的形状，与 chat 的形状对不上，上游把整批会话吊销。

与 DSH（src/upstream.ts）的对应关系：

| 本模块            | DSH                       | 用在哪                        |
| ----------------- | ------------------------- | ----------------------------- |
| legacy_common     | legacyCommonHeaders       | busy（模型负载探针）          |
| common            | commonHeaders             | chat 家族（common 部分）      |
| chat              | chatHeaders               | /v2/chat/completions          |
| billing           | billingHeaders            | 签到/探活/账单/成长中心读      |
| catalog           | fetchModels 的 readCatalog| /v3/config 模型目录            |

DSH 的 balanced 档是默认档（`wireProfile` 默认 'balanced'），本模块按 balanced 实现。
"""
from __future__ import annotations

import hashlib
import os
import uuid

# ── 常量（与 DSH upstream.ts 同值） ────────────────────────────────────────────
CLIENT_UA = "CLI/2.63.2 CodeBuddy/2.63.2"
PRODUCT_UA = "WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0"
APP_CHANNEL_UA = "WorkBuddy/5.8.3"
APP_VERSION = "5.8.3"

CN_CHAT_BASE = "https://copilot.tencent.com"
CN_BILLING_BASE = "https://www.codebuddy.cn"

DEVICE_NAMESPACE = "dsh-connect-workbuddy/device/v1"
ATTRIBUTION_CLIENT_NAME = "WorkBuddy"

#: DSH `usageIdentity=true` 时对话 id 用官方客户端的 32 位小写 UUIDv7 形状，
#: 并额外发一个与 message id 相同的 `X-Request-ID`（网关把它回显成 SSE id）。
#: 本服务固定按这一档实现（与 DSH 该配置一致）。
USAGE_IDENTITY = True


# ── 区域与基址 ────────────────────────────────────────────────────────────────
def region_of(domain: str) -> str:
    return "global" if ".workbuddy.ai" in str(domain or "") else "cn"


def chat_base(doc: dict) -> str:
    return "https://www.workbuddy.ai" if region_of((doc.get("auth") or {}).get("domain")) == "global" else CN_CHAT_BASE


def billing_base(doc: dict) -> str:
    """DSH billingBase：账单主机跟区域走，CN 固定 www.codebuddy.cn。"""
    return "https://www.workbuddy.ai" if region_of((doc.get("auth") or {}).get("domain")) == "global" else CN_BILLING_BASE


def origin_of(doc: dict) -> str:
    """DSH originReferer：CN 是 www.codebuddy.cn，国际版是账号自己的域。"""
    return billing_base(doc)


def accept_language_of(doc: dict) -> str:
    return "en-US" if region_of((doc.get("auth") or {}).get("domain")) == "global" else "zh-CN"


# ── 设备身份 ──────────────────────────────────────────────────────────────────
def read_salt(cred_dir: str, data_dir: str) -> str:
    """读设备盐（DSH device-salt.ts 同口径）：取不到返回空串。"""
    for path in (os.path.join(cred_dir or "", ".workbuddy-device.json"),
                 os.path.join(data_dir or "", ".workbuddy-device.json")):
        if not path or not os.path.isfile(path):
            continue
        try:
            import json
            doc = json.load(open(path, encoding="utf-8"))
            salt = str(doc.get("salt") or "")
            if doc.get("version") == 1 and len(salt) == 64 and all(c in "0123456789abcdef" for c in salt):
                return salt
        except Exception:
            continue
    return ""


def derive_device_id(uid: str, purpose: str, salt: str) -> str:
    if not uid or not salt:
        return ""
    return hashlib.sha256(f"{DEVICE_NAMESPACE}\0{salt}\0{purpose}\0{uid}".encode("utf-8")).hexdigest()[:36]


def device_headers(doc: dict, salt: str) -> dict:
    """DSH deviceHeaders（派生档）：盐缺席则整对不发——只发一个设备头不是真实客户端形状。"""
    uid = str((doc.get("account") or {}).get("uid") or "")
    if not uid or not salt:
        return {}
    out = {}
    machine = derive_device_id(uid, "machine", salt)
    session = derive_device_id(uid, "session", salt)
    if machine:
        out["X-Machine-ID"] = machine
    if session:
        out["X-Session-ID"] = session
    return out


# ── 头家族 ────────────────────────────────────────────────────────────────────
def legacy_common_headers(doc: dict) -> dict:
    """DSH legacyCommonHeaders：元数据读的底座，不带归属头。"""
    origin = origin_of(doc)
    return {
        "Accept": "application/json, text/plain, */*",
        "X-Requested-With": "XMLHttpRequest",
        "Origin": origin,
        "Referer": origin + "/",
        "User-Agent": CLIENT_UA,
    }


def common_headers(doc: dict) -> dict:
    """DSH commonHeaders = legacyCommonHeaders + balanced 增补（风控闸门头 + 语言 + 隐私声明）。"""
    headers = legacy_common_headers(doc)
    headers["X-CodeBuddy-Request"] = "1"
    headers["Accept-Language"] = accept_language_of(doc)
    # 隐私声明：读不到设置发 true（fail-closed，与 DSH private-data.ts 同义）。
    headers["X-Private-Data"] = "true"
    return headers


def attribution_headers() -> dict:
    """DSH attributionHeaders（balanced 档）：这台客户端「是谁」。"""
    return {
        "X-Agent-Purpose": "conversation",
        "X-IDE-Name": ATTRIBUTION_CLIENT_NAME,
        "X-IDE-Type": ATTRIBUTION_CLIENT_NAME,
        "X-IDE-Version": APP_VERSION,
        "X-Product": ATTRIBUTION_CLIENT_NAME,
    }


def conversation_headers(stable_conversation_id: str | None = None) -> dict:
    """DSH conversationHeaders：对话身份三元组（+ X-Root-Request-ID + X-Request-ID）。

    值只需是合法 UUID，网关不校验来源；这里用官方形状的 32 位小写 UUIDv7。
    """
    message_id = uuid.uuid4().hex
    conversation_request_id = uuid.uuid4().hex
    out = {
        "X-Conversation-ID": stable_conversation_id or uuid.uuid4().hex,
        "X-Conversation-Request-ID": conversation_request_id,
        "X-Root-Request-ID": conversation_request_id,
        "X-Conversation-Message-ID": message_id,
    }
    if USAGE_IDENTITY:
        out["X-Request-ID"] = message_id
    return out


def chat_headers(doc: dict, salt: str, stable_conversation_id: str | None = None) -> dict:
    """DSH chatHeaders：对话家族唯一的头集合。"""
    auth = doc.get("auth") or {}
    acct = doc.get("account") or {}
    uid = str(acct.get("uid") or "")
    domain = str(auth.get("domain") or "")
    headers = dict(common_headers(doc))
    headers["Content-Type"] = "application/json"
    headers["Authorization"] = f"Bearer {auth.get('accessToken') or ''}"
    if uid:
        headers["X-User-Id"] = uid
    else:
        headers["X-No-User-Id"] = "1"
    enterprise = str(acct.get("enterpriseId") or "")
    if enterprise:
        headers["X-Enterprise-Id"] = enterprise
        headers["X-Tenant-Id"] = enterprise
    else:
        headers["X-No-Enterprise-Id"] = "1"
    # DSH：domain 非空发 X-Domain，为空才发 X-No-Department-Info——两者互斥。
    if domain:
        headers["X-Domain"] = domain
    else:
        headers["X-No-Department-Info"] = "1"
    headers.update(attribution_headers())
    headers.update(device_headers(doc, salt))
    headers.update(conversation_headers(stable_conversation_id))
    return {k: v for k, v in headers.items() if v not in ("", None)}


def billing_headers(doc: dict, salt: str) -> dict:
    """DSH billingHeaders：账单/签到/探活家族。"""
    auth = doc.get("auth") or {}
    acct = doc.get("account") or {}
    uid = str(acct.get("uid") or "")
    domain = str(auth.get("domain") or "")
    origin = origin_of(doc)
    headers = {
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
    if uid:
        headers["X-User-Id"] = uid
    enterprise = str(acct.get("enterpriseId") or "")
    if enterprise:
        headers["X-Enterprise-Id"] = enterprise
        headers["X-Tenant-Id"] = enterprise
    if domain:
        headers["X-Domain"] = domain
    headers.update(attribution_headers())
    headers.update(device_headers(doc, salt))
    return {k: v for k, v in headers.items() if v not in ("", None)}


def catalog_identity_headers(doc: dict) -> dict:
    """DSH catalogIdentityHeaders：目录按账号作答，缺这套头企业账号会被答成个人名册。"""
    acct = doc.get("account") or {}
    auth = doc.get("auth") or {}
    uid = str(acct.get("uid") or "")
    enterprise = str(acct.get("enterpriseId") or "")
    domain = str(auth.get("domain") or "")
    out: dict = {}
    if uid:
        out["X-User-Id"] = uid
    if enterprise:
        out["X-Enterprise-Id"] = enterprise
        out["X-Tenant-Id"] = enterprise
    if domain:
        out["X-Domain"] = domain
    return out


def catalog_headers(doc: dict) -> dict:
    """DSH fetchModels 的 readCatalog 头：读产品配置，不带归属头。"""
    auth = doc.get("auth") or {}
    origin = origin_of(doc)
    headers = {
        "Authorization": f"Bearer {auth.get('accessToken') or ''}",
        "Accept": "application/json",
        "Origin": origin,
        "Referer": origin + "/",
        "User-Agent": PRODUCT_UA,
    }
    headers.update(catalog_identity_headers(doc))
    return {k: v for k, v in headers.items() if v not in ("", None)}


def busy_headers(doc: dict) -> dict:
    """DSH fetchModelBusy 头：legacyCommonHeaders + 凭据与内容类型。"""
    auth = doc.get("auth") or {}
    headers = dict(legacy_common_headers(doc))
    headers["Authorization"] = f"Bearer {auth.get('accessToken') or ''}"
    headers["Content-Type"] = "application/json"
    return headers


def growth_desktop_headers(doc: dict) -> dict:
    """成长中心「桌面」家族：legacy 底座 + 账号身份头 + App 通道 UA。

    与 DSH 的 PRODUCT_UA 通道同一族（官方 App 形状）；X-Product: SaaS 是 DSH
    conservative 档在目录读上用的归属值，成长中心沿用。
    """
    auth = doc.get("auth") or {}
    acct = doc.get("account") or {}
    uid = str(acct.get("uid") or "")
    headers = {
        "Authorization": f"Bearer {auth.get('accessToken') or ''}",
        "Accept": "application/json",
        "Content-Type": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        "X-CodeBuddy-Request": "1",
        "Origin": CN_CHAT_BASE,
        "Referer": CN_CHAT_BASE + "/",
        "User-Agent": PRODUCT_UA,
        "X-Domain": "copilot.tencent.com",
        "X-Product": "SaaS",
    }
    if uid:
        headers["X-User-Id"] = uid
    enterprise = str(acct.get("enterpriseId") or "")
    if enterprise:
        headers["X-Enterprise-Id"] = enterprise
        headers["X-Tenant-Id"] = enterprise
    else:
        headers["X-No-Enterprise-Id"] = "1"
    return {k: v for k, v in headers.items() if v not in ("", None)}


def growth_web_headers(doc: dict) -> dict:
    """成长中心「网页端」家族：浏览器形状 + x-client-platform: web。

    只有这一族带 x-client-platform——它是官网前端的口径，不是插件口径。
    """
    auth = doc.get("auth") or {}
    acct = doc.get("account") or {}
    uid = str(acct.get("uid") or "")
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
    }
    if uid:
        headers["X-User-Id"] = uid
    return headers
