"""WorkBuddy 手动导入 accessToken 时的凭据落盘（由供应商插件提供）。"""
from __future__ import annotations
import json, os
from ._core import core


def save_manual_credential(account: str, account_id: str, token: str, body: dict | None = None, aid: str = "") -> dict:
    settings = core("config").settings
    vdir = os.path.join(settings.cred_dir, "workbuddy-vault/cn")
    os.makedirs(vdir, exist_ok=True)
    doc = {"version": 1, "accountId": account_id,
           "auth": {"accessToken": token, "domain": "www.codebuddy.cn"},
           "account": {"uid": account_id, "nickname": account}}
    safe_id = str(account_id).replace("/", "_") or (aid[:16] if aid else "unknown")
    json.dump(doc, open(os.path.join(vdir, f"{safe_id}.json"), "w", encoding="utf-8"), ensure_ascii=False)
    return {"ok": True}
