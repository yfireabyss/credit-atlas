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


def write_pool(pool: dict) -> str:
    path = pool_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    # 落文件前：refreshToken 先入加密库，再从内存 JSON 里清掉，文件永不出现明文
    ts = _token_store()
    if ts:
        for a in pool.get("accounts") or []:
            if not isinstance(a, dict):
                continue
            cred = a.get("credential")
            if not isinstance(cred, dict):
                continue
            uid = str(a.get("id") or a.get("label") or "")
            rt = str(cred.get("refreshToken") or "")
            if uid and rt:
                try:
                    ts.put_refresh(uid, rt, expires_at_ms=int(cred.get("expiresAtMs") or 0))
                except Exception:
                    pass
            if "refreshToken" in cred and cred.get("refreshToken"):
                cred["refreshToken"] = ""
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".minimax-pool-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(pool, f, ensure_ascii=False, indent=2)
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


def upsert(account: dict, credential: dict) -> dict:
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
    write_pool(pool)
    return entry
