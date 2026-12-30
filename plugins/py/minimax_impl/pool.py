"""MiniMax 凭据池读写（data/credentials/.minimax-code-pool.json）。

凭据池结构（沿用既有格式，不重建、不覆盖其它平台的凭据）::

    {
      "schemaVersion": 1,
      "enabled": true,
      "currentId": "acc_xxx",
      "accounts": [
        {"id": "acc_xxx", "label": "13800138001", "lastClaimDay": null,
         "credential": {"clientId": "mcode-public", "scopes": ["agent.default"],
                        "audience": "agent-backend", "accessToken": "mmoat_…",
                        "refreshToken": "mmort_…", "expiresAtMs": 1798145211878,
                        "obtainedAtMs": 1798102011878}}
      ]
    }

写入一律「先写临时文件再 rename」，避免读到半截 JSON。
"""
from __future__ import annotations

import json
import os
import tempfile

from ._core import core

POOL_NAME = ".minimax-code-pool.json"

CLIENT_ID = "mcode-public"
SCOPES = ["agent.default"]
AUDIENCE = "agent-backend"

# 官方 /oauth2/token 响应只回 expires_in=43200（access_token 12h），不回 refresh_token 到期字段；
# refresh_token 一次性轮换（每次 refresh 会发新的令牌），有效期按 **12 小时口径**（与 access 一致）：
# 保守估计使续期落在它失效之前，而不是等它真过期才动。落库为
# refreshExpiresAtMs = 签发/刷新时刻 + 12h，供核心在「到期前 12h 口径」内提前刷新，避免链断。
try:
    _REFRESH_TTL_H = max(1, min(72, int(os.getenv("MINIMAX_REFRESH_TTL_HOURS", "12"))))
except Exception:
    _REFRESH_TTL_H = 12
REFRESH_TOKEN_TTL_MS = _REFRESH_TTL_H * 3600 * 1000


def pool_path() -> str:
    return os.path.join(core("config").settings.cred_dir, POOL_NAME)


def _token_store():
    try:
        from . import token_store as _ts
        return _ts if _ts.enabled() else None
    except Exception:
        return None


def _hydrate_accounts(data: dict) -> dict:
    """把加密库里的 refreshToken 解出来补进内存账号（文件里不存 refreshToken）。"""
    ts = _token_store()
    if not ts:
        return data
    rows = data.get("accounts")
    if not isinstance(rows, list):
        return data
    for a in rows:
        if not isinstance(a, dict):
            continue
        cred = a.get("credential")
        if not isinstance(cred, dict):
            continue
        uid = str(a.get("id") or a.get("label") or "")
        if not uid:
            continue
        try:
            ts.hydrate(uid, cred)
        except Exception:
            pass
    return data


def read_pool() -> dict:
    try:
        with open(pool_path(), encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return {"accounts": []}
    return _hydrate_accounts(data if isinstance(data, dict) else {"accounts": []})


# 受写保护的 token 字段：只有授权落盘 / 刷新成功 / 手动换凭据（allow_token_change=True）能改，
# 其它写池（同步、回填、清理明文等）一律保留原文件中的值，杜绝误覆盖。
PROTECTED_TOKEN_FIELDS = ("refreshToken", "refreshExpiresAtMs", "obtainedAtMs", "expiresAtMs",
                          "refreshedAtMs", "refreshRevoked", "refreshRevokedAt")


def _raw_accounts(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return {}
    out = {}
    for a in (data.get("accounts") or []):
        if isinstance(a, dict):
            out[str(a.get("id") or a.get("label") or "")] = a.get("credential") or {}
    return out


def write_pool(pool: dict, allow_token_change: bool = False) -> str:
    path = pool_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    # 落文件前：refreshToken 先入加密库，再写入「去掉明文 refreshToken 的副本」。
    # ⚠️ 不能原地清空调用方传进来的 pool：upsert 返回的 entry 与 sync_accounts 的
    # merged 列表都引用同一批 credential 字典，原地清空会让紧随其后的
    # refreshable 计算全变成 False（重新授权后账号行显示「没有 refreshToken」）。
    ts = _token_store()
    old_creds = _raw_accounts(path) if not allow_token_change else {}
    out = dict(pool)
    accounts_out: list = []
    for a in pool.get("accounts") or []:
        if not isinstance(a, dict):
            accounts_out.append(a)
            continue
        item = dict(a)
        cred = a.get("credential")
        if isinstance(cred, dict):
            cred_out = dict(cred)
            uid = str(a.get("id") or a.get("label") or "")
            if not allow_token_change:
                old = old_creds.get(uid)
                if old is not None:
                    for k in PROTECTED_TOKEN_FIELDS:
                        if k in old:
                            cred_out[k] = old.get(k)
                        else:
                            cred_out.pop(k, None)
                item["credential"] = cred_out
                accounts_out.append(item)
                continue
            rt = str(cred.get("refreshToken") or "")
            if rt and uid:
                stored = False
                if ts is not None:
                    # 库里已经是同一枚 refreshToken 时不再重写：put_refresh 会顺带
                    # 把 refresh_revoked 清零、覆盖到期时间，不能由另一次普通写池触发。
                    same = False
                    try:
                        cur = ts.get_refresh(uid)
                        same = bool(cur) and cur == rt
                    except Exception:
                        same = False
                    if same:
                        stored = True
                    else:
                        try:
                            stored = bool(ts.put_refresh(
                                uid, rt,
                                expires_at_ms=int(cred.get("expiresAtMs") or 0),
                                refresh_expires_at_ms=int(cred.get("refreshExpiresAtMs") or 0),
                                refreshed_at_ms=int(cred.get("refreshedAtMs") or 0),
                            ))
                        except Exception:
                            stored = False
                # 开关关闭或入库失败：保留明文回退（凭据文件 0600），绝不能把令牌丢掉
                if stored:
                    cred_out["refreshToken"] = ""
            item["credential"] = cred_out
        accounts_out.append(item)
    out["accounts"] = accounts_out
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".minimax-pool-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, indent=2)
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except Exception:
            pass
        raise
    return path


def accounts() -> list[dict]:
    rows = read_pool().get("accounts")
    return [a for a in rows if isinstance(a, dict)] if isinstance(rows, list) else []


def find(account_id: str = "", label: str = "") -> dict | None:
    for a in accounts():
        if account_id and str(a.get("id")) == str(account_id):
            return a
        if label and str(a.get("label")) == str(label):
            return a
    return None


def access_token(account_id: str = "", label: str = "") -> str:
    rec = find(account_id, label) or {}
    return str((rec.get("credential") or {}).get("accessToken") or "")


def upsert(account: dict, credential: dict, allow_token_change: bool = True) -> dict:
    """按 id 优先、label 次之合并写入账号凭据；两条同号记录命中后立即合并成一条。

    ⚠️ 命中顺序必须是 id 先于 label：给占位条目补全账号名时（label 由 ``MiniMax-``
    改成手机号），新 label 与另一条已有记录的 label 相同。先按 label 匹配就会改到
    那条正确记录上，占位条目原封不动留在池里，控制台因此多出一个账号。
    命中两条时保留 id 命中的那条，另一条凭据补齐后删除 —— 同号重复只能有一条。
    """
    pool = read_pool()
    pool.setdefault("schemaVersion", 1)
    rows = pool.setdefault("accounts", [])
    label = str(account.get("label") or account.get("account") or "").strip()
    account_id = str(account.get("id") or account.get("accountId") or "").strip()

    idx_id = idx_label = -1
    for i, a in enumerate(rows):
        if not isinstance(a, dict):
            continue
        if account_id and str(a.get("id")) == account_id:
            idx_id = i
        if label and idx_label < 0 and str(a.get("label")) == label:
            idx_label = i

    idx = idx_id if idx_id >= 0 else idx_label
    dup = rows[idx_label] if (idx_id >= 0 and idx_label >= 0 and idx_label != idx_id) else None
    entry = dict(rows[idx]) if idx >= 0 and isinstance(rows[idx], dict) else {}
    if idx < 0:
        entry["id"] = account_id or f"acc_{os.urandom(4).hex()}"
    entry["label"] = label or entry.get("label") or entry["id"]

    cred = dict(entry.get("credential") or {})
    # 被合并那条的凭据先垫底，只在 entry 缺该字段时补齐；entry 自己的值永远优先
    if isinstance(dup, dict):
        for key, value in (dup.get("credential") or {}).items():
            if value and not cred.get(key):
                cred[key] = value
    for key, value in (credential or {}).items():
        if value is None:
            continue
        # ⚠️ 空字符串不覆盖已有值：refreshToken 一旦被空值覆盖，
        # 续期链就断了（旧 refresh token 也已被官方轮换作废）。
        if value == "" and cred.get(key):
            continue
        cred[key] = value
    cred.setdefault("clientId", CLIENT_ID)
    cred.setdefault("scopes", list(SCOPES))
    cred.setdefault("audience", AUDIENCE)
    entry["credential"] = cred
    entry.setdefault("lastClaimDay", None)

    if idx >= 0:
        rows[idx] = entry
        if idx_label >= 0 and idx_label != idx:
            rows.pop(idx_label)
    else:
        rows.append(entry)
    write_pool(pool, allow_token_change=allow_token_change)
    return entry
