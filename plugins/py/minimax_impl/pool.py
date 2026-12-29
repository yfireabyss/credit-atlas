"""MiniMax 凭据池读写（data/credentials/.minimax-code-pool.json）。

凭据池结构（沿用既有格式，不重建、不覆盖其它平台的凭据）::

    {
      "schemaVersion": 1,
      "enabled": true,
      "currentId": "acc_xxx",
      "accounts": [
        {"id": "acc_xxx", "label": "18653762913", "lastClaimDay": null,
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


def read_pool() -> dict:
    try:
        with open(pool_path(), encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return {"accounts": []}
    return data if isinstance(data, dict) else {"accounts": []}


def write_pool(pool: dict) -> str:
    path = pool_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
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
    """按 id/label 合并写入账号凭据；命中已有条目（同 id 或同手机号 label）时保留原 id，
    只更新凭据等字段（同手机号重新授权不换池 id，避免 platform.json 账号行变孤儿）。"""
    pool = read_pool()
    pool.setdefault("schemaVersion", 1)
    rows = pool.setdefault("accounts", [])
    label = str(account.get("label") or account.get("account") or "").strip()
    account_id = str(account.get("id") or account.get("accountId") or "").strip()

    idx = -1
    for i, a in enumerate(rows):
        if not isinstance(a, dict):
            continue
        if (account_id and str(a.get("id")) == account_id) or (label and str(a.get("label")) == label):
            idx = i
            break

    entry = dict(rows[idx]) if idx >= 0 and isinstance(rows[idx], dict) else {}
    if idx < 0:
        entry["id"] = account_id or f"acc_{os.urandom(4).hex()}"
    entry["label"] = label or entry.get("label") or entry["id"]

    cred = dict(entry.get("credential") or {})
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
    else:
        rows.append(entry)
    write_pool(pool)
    return entry
