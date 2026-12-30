#!/usr/bin/env python3
"""把各平台 vault 文件里的明文 refreshToken 迁移到加密库（MySQL platform_tokens）并清空文件。

覆盖：
- WorkBuddy：vault 文件 / 旧表 wb_tokens → platform_tokens（platform=WorkBuddy）
- Trae：.trae-auth.cn.json 的 credentials[].refreshToken → platform=Trae / accountId=userId
- MiniMax：.minimax-code-pool.json 的 accounts[].credential.refreshToken → platform=MiniMax / accountId=id

前提：容器里已设置 TOKEN_STORE=1（兼容 WB_TOKEN_STORE=1）与可用的密钥（TOKEN_KEY 或密钥文件）。
用法（容器内执行）：``python3 /app/scripts/migrate_token_store.py``
幂等：已迁移的文件令牌为空，再跑只会跳过；库里已有记录时以文件为准覆盖一次。
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import time

sys.path.insert(0, "/app")
sys.path.insert(0, "/app/plugins/py")

from app import token_store as store  # noqa: E402
from app.config import settings  # noqa: E402
from app.db import db  # noqa: E402


def migrate_legacy_wb_table() -> tuple[int, int]:
    """旧 wb_tokens 表的密文搬到 platform_tokens（同一密钥，AAD 兼容旧 account_id）。"""
    moved = skipped = 0
    try:
        rows = db.query(
            "SELECT account_id, access_token_enc, refresh_token_enc, expires_at_ms, "
            "refresh_expires_at_ms, refreshed_at_ms, domain, nickname, refresh_revoked, "
            "refresh_revoked_at FROM wb_tokens"
        )
    except Exception as exc:
        print("[migrate] 读旧表 wb_tokens 失败：", exc)
        return 0, 0
    for row in rows:
        uid = str(row.get("account_id") or "")
        if not uid:
            skipped += 1
            continue
        # 逐列解密旧 AAD（_dec 对 WorkBuddy 自动兼容旧 AAD=account_id）；解不开的置空
        def _sd(blob) -> str:
            try:
                return store._dec("WorkBuddy", uid, str(blob or ""))
            except Exception:
                return ""
        acc = _sd(row.get("access_token_enc"))
        ref = _sd(row.get("refresh_token_enc"))
        if not acc and not ref:
            skipped += 1
            continue
        ok = store.put_tokens(
            "WorkBuddy", uid, acc, ref,
            expires_at_ms=int(row.get("expires_at_ms") or 0),
            refresh_expires_at_ms=int(row.get("refresh_expires_at_ms") or 0),
            refreshed_at_ms=int(row.get("refreshed_at_ms") or 0),
            domain=str(row.get("domain") or ""),
            nickname=str(row.get("nickname") or ""),
        )
        if not ok:
            print("[migrate] 写 platform_tokens 失败", uid[:8])
            continue
        if row.get("refresh_revoked"):
            store.mark_revoked("WorkBuddy", uid, str(row.get("refresh_revoked_at") or ""))
        moved += 1
    return moved, skipped


def _atomic_write(path: str, doc: dict) -> None:
    tmp = path + ".tmp-migrate"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=2)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def migrate_trae() -> tuple[int, int]:
    path = os.path.join(settings.cred_dir, ".trae-auth.cn.json")
    if not os.path.isfile(path):
        return 0, 0
    try:
        doc = json.load(open(path, encoding="utf-8"))
    except Exception as exc:
        print("[migrate] 读 Trae 凭据失败：", exc)
        return 0, 0
    creds = doc.get("credentials") or []
    moved = skipped = 0
    changed = False
    for c in creds:
        uid = str(c.get("userId") or c.get("accountName") or "")
        ref = str(c.get("refreshToken") or "")
        if not uid or not ref:
            skipped += 1
            continue
        ok = store.put_refresh("Trae", uid, ref, expires_at_ms=int(c.get("expiresAtMs") or 0))
        if not ok:
            print("[migrate] 写 Trae 加密库失败", uid[:8])
            continue
        c["refreshToken"] = ""
        changed = True
        moved += 1
    if changed:
        shutil.copy2(path, path + ".bak-premigrate-" + time.strftime("%Y%m%d-%H%M%S"))
        _atomic_write(path, doc)
    return moved, skipped


def migrate_minimax() -> tuple[int, int]:
    path = os.path.join(settings.cred_dir, ".minimax-code-pool.json")
    if not os.path.isfile(path):
        return 0, 0
    try:
        doc = json.load(open(path, encoding="utf-8"))
    except Exception as exc:
        print("[migrate] 读 MiniMax 凭据池失败：", exc)
        return 0, 0
    accounts = doc.get("accounts") or []
    moved = skipped = 0
    changed = False
    for a in accounts:
        uid = str(a.get("id") or a.get("label") or "")
        cred = a.get("credential") or {}
        ref = str(cred.get("refreshToken") or "")
        if not uid or not ref:
            skipped += 1
            continue
        ok = store.put_refresh("MiniMax", uid, ref, expires_at_ms=int(cred.get("expiresAtMs") or 0))
        if not ok:
            print("[migrate] 写 MiniMax 加密库失败", uid[:8])
            continue
        cred["refreshToken"] = ""
        a["credential"] = cred
        changed = True
        moved += 1
    if changed:
        shutil.copy2(path, path + ".bak-premigrate-" + time.strftime("%Y%m%d-%H%M%S"))
        _atomic_write(path, doc)
    return moved, skipped


def main() -> int:
    if not store.available():
        print("[migrate] 加密库不可用：检查 TOKEN_STORE 与 MySQL 连通性")
        return 2
    wb_moved, wb_skip = migrate_legacy_wb_table()
    tr_moved, tr_skip = migrate_trae()
    mm_moved, mm_skip = migrate_minimax()
    print("[migrate] 完成：WorkBuddy 旧表 %d 条（跳过 %d）；Trae %d 条（跳过 %d）；MiniMax %d 条（跳过 %d）"
          % (wb_moved, wb_skip, tr_moved, tr_skip, mm_moved, mm_skip))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
