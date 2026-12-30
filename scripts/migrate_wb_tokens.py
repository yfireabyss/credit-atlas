#!/usr/bin/env python3
"""把 WorkBuddy vault 文件里的明文令牌迁移到加密库（MySQL ``wb_tokens``）并清空文件里的令牌。

前提：容器里已设置 ``WB_TOKEN_STORE=1`` 与 ``WB_TOKEN_KEY``（base64 32 字节）。
用法（容器内执行）：``python3 /app/scripts/migrate_wb_tokens.py``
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

from app import wb_token_store as store  # noqa: E402
from app.config import settings  # noqa: E402


def main() -> int:
    if not store.available():
        print("[migrate] 加密库不可用：检查 WB_TOKEN_KEY 与 MySQL 连通性")
        return 2
    vdir = os.path.join(settings.cred_dir, "workbuddy-vault", "cn")
    if not os.path.isdir(vdir):
        print("[migrate] vault 目录不存在:", vdir)
        return 1
    names = sorted(n for n in os.listdir(vdir) if n.endswith(".json"))
    moved = skipped = 0
    for name in names:
        path = os.path.join(vdir, name)
        try:
            with open(path, encoding="utf-8") as f:
                doc = json.load(f)
        except Exception as exc:
            print("[migrate] 读取失败", name, exc)
            continue
        au = doc.get("auth") if isinstance(doc.get("auth"), dict) else {}
        uid = str((doc.get("account") or {}).get("uid") or doc.get("accountId") or "")
        acc = str(au.get("accessToken") or "")
        ref = str(au.get("refreshToken") or "")
        if not uid or (not acc and not ref):
            skipped += 1
            continue
        exp = int(au.get("expiresAt") or 0)
        exp_ms = exp * 1000 if exp and exp < 10 ** 12 else exp
        ok = store.put_tokens(
            uid, acc, ref,
            expires_at_ms=exp_ms,
            refreshed_at_ms=int(doc.get("refreshedAtMs") or 0),
            domain=str(au.get("domain") or ""),
            nickname=str((doc.get("account") or {}).get("nickname") or ""),
        )
        if not ok:
            print("[migrate] 写库失败", name)
            continue
        shutil.copy2(path, path + ".bak-premigrate-" + time.strftime("%Y%m%d-%H%M%S"))
        au["accessToken"] = ""
        au["refreshToken"] = ""
        doc["auth"] = au
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False)
        os.replace(tmp, path)
        moved += 1
        print("[migrate] %s uid=%s 已入加密库" % (name, uid[:8]))
    print("[migrate] 完成：迁移 %d 份，跳过 %d 份（无令牌）" % (moved, skipped))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
