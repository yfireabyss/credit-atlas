"""MiniMax 设备码授权（OAuth 2.0 Device Authorization + PKCE S256）与账号落库。

官方端点（MiniMax Code 账号体系）：

- ``POST https://account.minimax.cn/oauth2/device/code``
  form: client_id=mcode-public, scope=agent.default, audience=agent-backend,
  code_challenge=S256(code_verifier), code_challenge_method=S256
- ``POST https://account.minimax.cn/oauth2/token``
  form: grant_type=urn:ietf:params:oauth:grant-type:device_code,
  device_code, client_id, code_verifier

⚠️ 轮询语义有两态都要认：HTTP 200 + ``status:"pending"`` 与
HTTP 4xx + ``error:"authorization_pending"``；只认其中一种会把「还没点授权」
误判成「拿到 token 了」。
⚠️ access_token 不是 JWT（``mmoat_`` 前缀、60 字符、0 个点），
过期时间只能用响应里的 ``expires_in`` 自算。

授权成功后必须把凭据写回 ``.minimax-code-pool.json`` 并同步 platform.json，
否则控制台里的账号仍然是旧的过期凭据 —— 这正是「浏览器已授权、控制台仍显示
账号异常」的根因。
"""
from __future__ import annotations

import base64
import hashlib
import os
import secrets
import time

import httpx

from . import pool
from . import identity as _identity
from ._core import core
from .profile import display_name, fetch_user_info as fetch_profile

CLIENT_ID = "mcode-public"
SCOPE = "agent.default"
AUDIENCE = "agent-backend"
DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"

ACCOUNT_HOST_CN = "https://account.minimax.cn"
ACCOUNT_HOST_GLOBAL = "https://account.minimax.io"

def _sessions() -> dict:
    """授权会话表：用核心的落盘会话表（多 worker 下轮询请求可能落到另一个 worker）。

    核心的 _SESSIONS 同时写内存与 DATA_DIR/login-sessions.json，且取用时会回落读盘，
    因此「起授权」与「轮询」落在不同 worker 也能对上；MiniMax 原先的纯内存字典不行。
    """
    return core("account_login")._SESSIONS


def _mm_accounts(data: dict) -> list[dict]:
    """取 platform.json 里的 MiniMax 账号行（走 accounts 模块，不内联遍历）。

    ARCHITECTURE 第五节：账号身份与查找的唯一实现是 core accounts.py，
    其它模块不得再内联「遍历 accounts 找 id」。
    """
    try:
        return list(core("accounts").accounts_for_platform(data, "MiniMax"))
    except Exception:
        want = "minimax"
        return [a for a in (data.get("accounts") or [])
                if isinstance(a, dict) and str(a.get("platform") or "").strip().lower() == want]


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def account_host(site: str = "cn") -> str:
    return ACCOUNT_HOST_GLOBAL if str(site or "cn").lower() == "global" else ACCOUNT_HOST_CN


async def start_login(site: str = "cn") -> dict:
    """申请设备码，返回授权页链接与用户码。"""
    verifier = _b64url(secrets.token_bytes(48))
    challenge = _b64url(hashlib.sha256(verifier.encode("ascii")).digest())
    form = {
        "client_id": CLIENT_ID,
        "scope": SCOPE,
        "audience": AUDIENCE,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(f"{account_host(site)}/oauth2/device/code", data=form,
                                     headers=_identity.oauth_headers())
    except Exception as exc:
        return {"ok": False, "error": f"设备码申请失败：{str(exc)[:120]}"}
    if resp.status_code != 200:
        return {"ok": False, "error": f"设备码申请失败 HTTP {resp.status_code}：{resp.text[:160]}"}
    try:
        data = resp.json()
    except Exception:
        data = {}
    device_code = str(data.get("device_code") or "")
    user_code = str(data.get("user_code") or "")
    verification = str(data.get("verification_uri") or data.get("verification_url") or "")
    if not device_code or not user_code or not verification:
        return {"ok": False, "error": "设备码响应缺少必要字段"}
    interval = int(data.get("interval") or 5)
    login_id = "mm_" + secrets.token_hex(12)
    _sessions()[login_id] = {
        # platform / loginId / done / error 是**核心会话表**要求的字段：
        # 核心的 poll 会按 session["platform"] 找插件钩子，看 session["done"] 判断是否已完成。
        # 缺了 platform，核心这边会取不到钩子直接报错，授权就永远 pending。
        "platform": "MiniMax",
        "loginId": login_id,
        "done": False,
        "error": "",
        "deviceCode": device_code,
        "codeVerifier": verifier,
        "intervalSec": interval,
        "nextPollMs": int(time.time() * 1000) + interval * 1000,
        "expiresAtMs": int(time.time() * 1000) + int(data.get("expires_in") or 600) * 1000,
        "userCode": user_code,
        "authUrl": str(data.get("verification_uri_complete") or verification),
    }
    return {
        "ok": True,
        "loginId": login_id,
        "platform": "MiniMax",
        "userCode": user_code,
        "authUrl": str(data.get("verification_uri_complete") or verification),
        "expiresInSec": int(data.get("expires_in") or 600),
        "instruction": f"请在浏览器打开 MiniMax 授权页并输入用户码 {user_code}，完成后回到这里点「我已完成授权」。",
    }


def get_session_info(login_id: str) -> dict | None:
    """授权会话摘要（控制台「刷新状态」用；会话不属于本插件时返回 None）。"""
    session = _sessions().get(login_id)
    if not session:
        return None
    return {
        "loginId": login_id,
        "platform": "MiniMax",
        "userCode": session.get("userCode") or "",
        "authUrl": session.get("authUrl") or "",
        "expiresAtMs": session.get("expiresAtMs"),
    }


async def poll_login(login_id, site: str = "cn") -> dict:
    """轮询一次授权状态；成功时把凭据写回凭据池与 platform.json。

    入参兼容两种：核心会话表里的**会话字典**（核心按 platform 找钩子时传这个）
    与**登录 id 字符串**（插件自持会话时传这个）。之前两种都存在，MiniMax 固定按
    字符串实现，会话挪进核心表后就取不到 id，表现为「授权后拿不到授权信息、写不进去」。
    """
    session = login_id if isinstance(login_id, dict) else _sessions().get(str(login_id))
    if not session:
        return {"state": "error", "error": "授权会话不存在或已过期，请重新发起"}
    # 会话自己的 id：入参可能是字典，不能拿它当 key 去 pop。
    sid = str(session.get("loginId") or (login_id if isinstance(login_id, str) else "") or "")
    now = int(time.time() * 1000)
    if now > session["expiresAtMs"]:
        _sessions().pop(sid, None)
        return {"state": "error", "error": "授权会话已过期，请重新发起"}
    if now < session["nextPollMs"]:
        return {"state": "pending", "pendingMessage": "等待 MiniMax 授权…"}

    form = {
        "grant_type": DEVICE_GRANT,
        "device_code": session["deviceCode"],
        "client_id": CLIENT_ID,
        "code_verifier": session["codeVerifier"],
    }
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(f"{account_host(site)}/oauth2/token", data=form,
                                     headers=_identity.oauth_headers())
    except Exception as exc:
        return {"state": "pending", "pendingMessage": f"网络抖动，稍后重试：{str(exc)[:80]}"}
    try:
        data = resp.json()
    except Exception:
        data = {}

    status = str(data.get("status") or "")
    err = str(data.get("error") or "")
    if status == "pending" or err == "authorization_pending":
        return {"state": "pending", "pendingMessage": "等待 MiniMax 授权…"}
    if status == "slow_down" or err == "slow_down":
        session["intervalSec"] += 5
        session["nextPollMs"] = int(time.time() * 1000) + session["intervalSec"] * 1000
        return {"state": "pending", "pendingMessage": "MiniMax 要求放慢轮询，继续等待…"}
    if status in ("denied", "access_denied") or err == "access_denied":
        _sessions().pop(sid, None)
        return {"state": "error", "error": "用户拒绝了 MiniMax 授权"}
    if resp.status_code != 200 or not data.get("access_token"):
        _sessions().pop(sid, None)
        return {"state": "error",
                "error": str(data.get("error_description") or data.get("error")
                             or f"token 交换失败 HTTP {resp.status_code}")[:200]}

    _sessions().pop(sid, None)
    expires_in = int(data.get("expires_in") or 0)
    access_token = str(data.get("access_token"))
    refresh_token = str(data.get("refresh_token") or "")

    # 账号展示名 = 手机号（官方 user/info 的 data.userInfo.phone）。
    # ⚠️ token 响应里只有 user_id，拿不到手机号；不查 user/info 的话，
    # 控制台上显示的就是 "MiniMax-" 这种占位名。
    profile = await fetch_profile(access_token, site)
    phone = str(profile.get("phone") or "")
    nickname = str(profile.get("name") or data.get("nickname") or data.get("account") or "")
    user_id = str(profile.get("userId") or data.get("user_id") or data.get("sub") or "")

    account = {
        "platform": "MiniMax",
        "account": display_name(phone, nickname, user_id),
        "phone": phone,
        "nickname": nickname,
        "accountId": user_id,
        "accessToken": access_token,
        "refreshToken": refresh_token,
        "expiresAtMs": int(time.time() * 1000) + expires_in * 1000 if expires_in else None,
        "refreshExpiresAtMs": (int(time.time() * 1000) + pool.REFRESH_TOKEN_TTL_MS) if refresh_token else 0,
    }
    persisted = persist_account(account)
    return {"state": "done", "account": account, "persisted": persisted}


def persist_account(acc: dict) -> dict:
    """把授权得到的账号写入凭据池与 platform.json（platform.json 记录不含明文 token）。

    ⚠️ 账号身份以**手机号**为准：同一手机号重新授权时，要复用凭据池里那条记录
    （保留它的 id），并在 platform.json 里更新同一条账号行 —— 否则会多出一条
    重复账号，旧行还会因为凭据过期变成 present=false 的孤儿。
    """
    ps = core("platform_state")
    now = int(time.time() * 1000)

    label = str(acc.get("account") or acc.get("label") or acc.get("accountId") or "").strip()
    account_id = str(acc.get("accountId") or acc.get("id") or "").strip()
    credential = {
        "accessToken": acc.get("accessToken"),
        "refreshToken": acc.get("refreshToken") or "",
        "expiresAtMs": acc.get("expiresAtMs"),
        "refreshExpiresAtMs": acc.get("refreshExpiresAtMs") or ((now + pool.REFRESH_TOKEN_TTL_MS) if acc.get("refreshToken") else 0),
        "obtainedAtMs": now,
    }
    entry = pool.upsert({"id": account_id, "label": label}, credential, allow_token_change=True)
    pool_id = str(entry.get("id") or account_id)

    file_rel = pool.POOL_NAME
    aid = hashlib.sha256(f"MiniMax:{pool_id}/{label}/{file_rel}".encode()).hexdigest()
    record = {
        "id": aid,
        "platform": "MiniMax",
        "account": label,
        "accountId": pool_id,
        "file": file_rel,
        "present": True,
        "enabled": True,
        "healthy": True,
        "status": "active",
        "expiresAtMs": credential.get("expiresAtMs"),
        "refreshExpiresAtMs": credential.get("refreshExpiresAtMs") or 0,
        "obtainedAtMs": credential.get("obtainedAtMs"),
        "refreshable": bool(credential.get("refreshToken")),
        "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
        "checkin": {"enabled": True, "intervalMs": 0, "lastRunAt": None,
                    "lastStatus": "never", "lastError": ""},
    }
    def _mut(data):
        accounts = data.setdefault("accounts", [])
        mine = _mm_accounts(data)
        # 先按 accountId 找（同一账号的稳定身份），再按账号行 id 找
        existing = next((a for a in mine
                         if str(a.get("accountId")) == pool_id),
                        None)
        if existing is None:
            existing = next((a for a in mine
                             if str(a.get("id")) == aid),
                            None)
        if existing is None:
            # 同名但 accountId 不同（历史遗留的重复账号）→ 就地合并，不新增行
            existing = next((a for a in mine
                             if str(a.get("account") or "") == label and label),
                            None)
        if existing:
            existing.update({k: v for k, v in record.items() if k != "createdAt"})
            # 重新授权成功：旧的吊销/失效标记必须清掉，否则界面上仍显示
            # 「refresh token 已被吊销」并拒绝发起续期。
            for k in ("refreshRevoked", "refreshRevokedAt", "lastError",
                      "lastProbeError", "invalidReason"):
                existing.pop(k, None)
        else:
            record["createdAt"] = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
            accounts.append(record)
        return True

    ps.update_platform(_mut)
    # 同号旧记录（凭据已过期）与新记录可能并存 → 立即去重，让控制台只留一条
    sync_accounts()
    return {"platform": "MiniMax", "account": label, "accountId": pool_id, "id": aid}


def save_credential(account: str, account_id: str, token: str, body: dict | None = None, aid: str = "") -> dict:
    """手动导入 accessToken（控制台「添加账号」入口）。"""
    info = dict(body or {})
    _now = int(time.time() * 1000)
    credential = {
        "accessToken": token,
        "refreshToken": str(info.get("refreshToken") or ""),
        "expiresAtMs": info.get("expiresAtMs"),
        "refreshExpiresAtMs": (int(info.get("refreshExpiresAtMs") or 0) or ((_now + pool.REFRESH_TOKEN_TTL_MS) if info.get("refreshToken") else 0)),
        "obtainedAtMs": _now,
    }
    entry = pool.upsert({"id": account_id, "label": account}, credential, allow_token_change=True)
    pool_id = str(entry.get("id") or account_id)
    ps = core("platform_state")
    row_id = hashlib.sha256(f"MiniMax:{pool_id}/{account}/{pool.POOL_NAME}".encode()).hexdigest()
    record = {
        "id": row_id,
        "platform": "MiniMax",
        "account": account or pool_id,
        "accountId": pool_id,
        "file": pool.POOL_NAME,
        "present": True,
        "enabled": True,
        "healthy": True,
        "status": "active",
        "expiresAtMs": credential.get("expiresAtMs"),
        "refreshExpiresAtMs": credential.get("refreshExpiresAtMs") or 0,
        "obtainedAtMs": credential.get("obtainedAtMs"),
        "refreshable": bool(credential.get("refreshToken")),
        "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
        "checkin": {"enabled": True, "intervalMs": 0, "lastRunAt": None,
                    "lastStatus": "never", "lastError": ""},
    }
    def _mut(data):
        accounts = data.setdefault("accounts", [])
        existing = next((a for a in _mm_accounts(data)
                         if str(a.get("id")) == row_id or str(a.get("accountId")) == pool_id),
                        None)
        if existing:
            existing.update({k: v for k, v in record.items() if k != "createdAt"})
            for k in ("refreshRevoked", "refreshRevokedAt", "lastError",
                      "lastProbeError", "invalidReason"):
                existing.pop(k, None)
        else:
            # createdAt 只在建行时写一次，之后任何 update 都不覆盖。
            # 缺了它，这条行就没有稳定创建时间，事后无法区分「新建」与「重复授权残留」。
            record["createdAt"] = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
            accounts.append(record)
        return True

    ps.update_platform(_mut)
    return {"ok": True, "account": record["account"], "accountId": pool_id, "id": row_id}


def read_pool_accounts() -> list[dict]:
    """凭据池快照（脱敏），供控制台「凭证与设备」与插件状态页展示。"""
    rows = []
    for a in pool.accounts():
        cred = a.get("credential") or {}
        token = str(cred.get("accessToken") or "")
        rows.append({
            "id": a.get("id"),
            "label": a.get("label"),
            "expiresAtMs": cred.get("expiresAtMs"),
            "refreshable": bool(cred.get("refreshToken")),
            "masked": (f"{token[:6]}…{token[-4:]}(len={len(token)})" if len(token) > 12 else ("****" if token else "")),
        })
    return rows


async def backfill_labels(site: str = "cn") -> dict:
    """把凭据池里「占位名」的账号补成手机号。

    背景：早先的授权链路不查 user/info，账号名落在 ``MiniMax-`` 这种占位串上，
    控制台看不出是哪个号。这里逐个用官方 user/info 查手机号并回写
    凭据池与 platform.json；已过期（401）的账号查不到，保持原样。

    返回 {"ok", "checked", "updated", "failed", "items": [...]}。
    """
    ps = core("platform_state")
    items: list[dict] = []
    updated = failed = 0

    for entry in pool.accounts():
        cred = entry.get("credential") or {}
        token = str(cred.get("accessToken") or "")
        label = str(entry.get("label") or "")
        # 已经是手机号（11 位数字）就不用查了
        if label.isdigit() and len(label) == 11:
            continue
        info = await fetch_profile(token, site)
        phone = str(info.get("phone") or "")
        if not info.get("ok") or not phone:
            failed += 1
            items.append({"id": entry.get("id"), "label": label, "ok": False,
                          "error": info.get("error") or "未取到手机号"})
            continue
        new_label = display_name(phone, str(info.get("name") or ""), str(info.get("userId") or ""))
        # 凭据池回写（保持原 id）
        pool.upsert({"id": entry.get("id"), "label": new_label}, {})
        # platform.json 账号行同步改名（每账号一次原子读改写，避免 await 后用旧快照覆盖）
        def _mut(d, _eid=str(entry.get("id")), _label=new_label):
            for row in _mm_accounts(d):
                if str(row.get("accountId")) != _eid:
                    continue
                row["account"] = _label
                row["id"] = hashlib.sha256(
                    f"MiniMax:{row.get('accountId')}/{_label}/{pool.POOL_NAME}".encode()).hexdigest()
                row["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
            return True

        ps.update_platform(_mut)
        updated += 1
        items.append({"id": entry.get("id"), "label": new_label, "ok": True, "error": ""})

    sync = sync_accounts()
    return {"ok": True, "checked": len(items), "updated": updated, "failed": failed,
            "items": items, "sync": sync}


#: platform.json 账号行里需要保留的用户可编辑字段（同步时不能被覆盖掉）
_KEEP_FIELDS = ("enabled", "priority", "weight", "checkin", "checkinEnabled",
                "rotation", "note", "accountModelFreeze",
                "healthy", "status", "lastProbeAt", "lastProbeError", "expiringSoon", "lastError")


def sync_accounts() -> dict:
    """凭据池 ↔ platform.json 的一一对应同步（去重 + 清孤儿行）。

    为什么要同步：同一手机号重新授权会拿到新的 user_id，凭据池里因此可能同时
    存在「旧记录（凭据已过期 401）」与「新记录（凭据有效）」两条；控制台就会
    出现两个同名账号，一个正常一个异常。

    规则：

    1. 凭据池按 label（手机号）分组，组内保留 **拿到凭据时间最新**的那条，
       其余合并掉（凭据一并迁移到留下的那条）；
    2. platform.json 的 MiniMax 账号行按凭据池重建：一条池记录对一行，
       行 id 用既有口径 ``sha256(MiniMax:<poolId>/<label>/<file>)``；
    3. 用户手动改过的字段（启用/优先级/权重/签到设置等）从旧行继承，不丢；
    4. 凭据池里已不存在的 MiniMax 行直接删除（不再留 present=false 的孤儿）。
    """
    ps = core("platform_state")
    file_rel = pool.POOL_NAME

    # ── 1. 按 label 分组去重 ──────────────────────────────────────────
    groups: dict[str, list[dict]] = {}
    for entry in pool.accounts():
        label = str(entry.get("label") or "").strip() or str(entry.get("id") or "")
        groups.setdefault(label, []).append(entry)

    merged: list[dict] = []
    for label, rows in groups.items():
        def _rank(e: dict) -> tuple[int, int]:
            cred = e.get("credential") or {}
            obtained = int(cred.get("obtainedAtMs") or 0)
            has_rt = 1 if cred.get("refreshToken") else 0
            return (obtained, has_rt)

        winner = max(rows, key=_rank)
        for loser in rows:
            if loser is winner:
                continue
            cred = winner.get("credential") or {}
            loser_cred = loser.get("credential") or {}
            # 赢的那条没有 refreshToken 时，把输的那条补上（续期链不能断）
            for key, value in loser_cred.items():
                if value and not cred.get(key):
                    cred[key] = value
            winner.setdefault("credential", cred)
        winner["label"] = label
        merged.append(winner)

    # 保留池文件其它顶层字段（如 currentId），只替换 accounts 列表
    pool_doc = pool.read_pool()
    pool_doc["schemaVersion"] = pool_doc.get("schemaVersion") or 1
    pool_doc["enabled"] = pool_doc.get("enabled", True)
    pool_doc["accounts"] = merged
    pool.write_pool(pool_doc)

    # ── 2. platform.json 账号行重建（原子读改写，只改 MiniMax 行） ──
    stats: dict[str, int] = {}

    def _mut(data):
        accounts = data.setdefault("accounts", [])
        mine = _mm_accounts(data)
        old_rows = {}
        for row in mine:
            old_rows[str(row.get("accountId"))] = row

        new_rows: list[dict] = []
        for entry in merged:
            pool_id = str(entry.get("id") or "")
            label = str(entry.get("label") or pool_id)
            cred = entry.get("credential") or {}
            aid = hashlib.sha256(f"MiniMax:{pool_id}/{label}/{file_rel}".encode()).hexdigest()
            # 旧行按 accountId 找；accountId 变了（合并后换了赢家）就按 label 找，
            # 这样用户在控制台改过的优先级/开关不会因为一次重新授权而丢失。
            previous = old_rows.get(pool_id) or {}
            if not previous:
                previous = next((r for r in old_rows.values()
                                 if str(r.get("account") or "") == label), {})
            record = {
                "id": aid,
                "platform": "MiniMax",
                "account": label,
                "accountId": pool_id,
                "file": file_rel,
                "present": True,
                "enabled": True,
                "healthy": True,
                "status": "active",
                "expiresAtMs": cred.get("expiresAtMs"),
                "refreshExpiresAtMs": cred.get("refreshExpiresAtMs") or 0,
                "obtainedAtMs": cred.get("obtainedAtMs") or 0,
                "refreshable": bool(cred.get("refreshToken")),
                "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
                "checkin": {"enabled": True, "intervalMs": 0, "lastRunAt": None,
                            "lastStatus": "never", "lastError": ""},
            }
            for key in _KEEP_FIELDS:
                if key in previous:
                    record[key] = previous[key]
            if "createdAt" in previous:
                record["createdAt"] = previous["createdAt"]
            new_rows.append(record)

        mine_ids = {id(a) for a in mine}
        kept = [a for a in accounts if id(a) not in mine_ids]
        data["accounts"] = kept + new_rows
        stats["platformRows"] = len(new_rows)
        stats["removedRows"] = len(old_rows) - len(new_rows)
        return True

    ps.update_platform(_mut)
    return {"ok": True, "poolAccounts": len(merged), "platformRows": stats.get("platformRows", 0),
            "removedRows": stats.get("removedRows", 0)}


_ = os  # 保留 os 引用（路径拼接在 pool 中统一处理）
