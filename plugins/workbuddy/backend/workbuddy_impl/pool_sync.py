"""vault → 中转账号池同步：把 CRED_DIR/workbuddy-vault/cn/*.json 里的凭据登记成账号行。

中转容器里 WB 凭据来自宿主 DSH 的 vault 目录（只读/读写挂载），而账号池
（platform.json.accounts）由本模块维护：凭据在、账号行也在，网关的
`accounts_for_platform(data, "WorkBuddy")` 才能挑到账号，轮换与转发才有对象。

账号行字段与 `login.persist_account` 完全一致：
- accountId = vault 文档的 `account.uid`（`read_vault_document` 按 uid 匹配）
- file      = `workbuddy-vault/cn/<文件名>`（相对 CRED_DIR）
- id        = sha256("WorkBuddy:<uid>/<nickname>/<file>")[:64]
"""
from __future__ import annotations

import hashlib
import json
import os
import time

from . import direct


def vault_dir(cred_dir: str) -> str:
    return os.path.join(cred_dir or "", "workbuddy-vault", "cn")


def _account_id(uid: str, nickname: str, file_rel: str) -> str:
    return hashlib.sha256(f"WorkBuddy:{uid}/{nickname}/{file_rel}".encode()).hexdigest()


def _row(doc: dict, file_rel: str) -> dict | None:
    acct = doc.get("account") if isinstance(doc.get("account"), dict) else {}
    auth = doc.get("auth") if isinstance(doc.get("auth"), dict) else {}
    uid = str(acct.get("uid") or "")
    if not uid:
        return None
    nickname = str(acct.get("nickname") or "")
    entry: dict = {
        "id": _account_id(uid, nickname, file_rel),
        "platform": "WorkBuddy",
        "account": nickname,
        "accountId": uid,
        "file": file_rel,
        "present": True,
        "enabled": True,
        "healthy": True,
        "status": "active",
        "refreshable": True,
        "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
        "checkin": {"enabled": True, "intervalMs": 0, "lastRunAt": None,
                    "lastStatus": "never", "lastError": ""},
    }
    if acct.get("uin"):
        entry["uin"] = str(acct["uin"])
    if acct.get("enterpriseId"):
        entry["enterpriseId"] = str(acct["enterpriseId"])
    exp = auth.get("expiresAt")
    try:
        exp = int(exp)
    except Exception:
        exp = 0
    if exp:
        # vault 里是秒；账号行用毫秒（与 login.persist_account 的 expiresAtMs 同口径）
        entry["expiresAtMs"] = exp * 1000 if exp < 10 ** 12 else exp
    if auth.get("refreshExpiresAt"):
        try:
            entry["refreshExpiresAtMs"] = int(auth["refreshExpiresAt"]) * 1000
        except Exception:
            pass
    return entry


def sync_vault_accounts(cred_dir: str, data: dict | None = None) -> dict:
    """把 vault 里的凭据登记进 platform.json 的账号池（幂等）。

    返回 {"ok": bool, "added": int, "updated": int, "accounts": int, "reason": str}。
    已存在的账号行只补齐缺失字段（file/accountId/expiresAtMs 等），不覆盖
    用户在控制台改过的 enabled / priority / weight / checkin。
    """
    from ._core import core
    ps = core("platform_state")
    directory = vault_dir(cred_dir)
    try:
        names = sorted(n for n in os.listdir(directory) if n.endswith(".json") and not n.startswith("."))
    except OSError as exc:
        return {"ok": False, "added": 0, "updated": 0, "accounts": 0, "reason": str(exc)[:200]}
    added = updated = 0
    seen_ids: set[str] = set()

    def _mut(cur: dict) -> bool:
        nonlocal added, updated
        rows = cur.get("accounts")
        if not isinstance(rows, list):
            rows = []
            cur["accounts"] = rows
        by_id = {str(a.get("id")): a for a in rows if isinstance(a, dict)}
        for name in names:
            try:
                with open(os.path.join(directory, name), encoding="utf-8") as f:
                    doc = json.load(f)
            except Exception:
                continue
            if not isinstance(doc, dict):
                continue
            file_rel = f"workbuddy-vault/cn/{name}"
            row = _row(doc, file_rel)
            if row is None:
                continue
            seen_ids.add(row["id"])
            old = by_id.get(row["id"])
            if old is None:
                rows.append(row)
                by_id[row["id"]] = row
                added += 1
                continue
            changed = False
            for k, v in row.items():
                if k in ("enabled", "priority", "weight", "checkin", "createdAt"):
                    continue
                if old.get(k) in (None, "", False) and old.get(k) != v:
                    old[k] = v
                    changed = True
            if changed:
                updated += 1
        return True

    try:
        ps.update_platform(_mut)
    except Exception as exc:
        return {"ok": False, "added": 0, "updated": 0, "accounts": 0, "reason": str(exc)[:200]}
    cur = ps.get_platform()
    total = len([a for a in (cur.get("accounts") or [])
                 if isinstance(a, dict) and str(a.get("platform") or "").strip().lower() == "workbuddy"])
    return {"ok": True, "added": added, "updated": updated, "accounts": total, "reason": ""}
