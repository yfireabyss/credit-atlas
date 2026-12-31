"""WorkBuddy 手动导入 accessToken 时的凭据落盘（由供应商插件提供）。"""
from __future__ import annotations
import json, os
from ._core import core


def save_manual_credential(account: str, account_id: str, token: str, body: dict | None = None, aid: str = "") -> dict:
    settings = core("config").settings
    vdir = os.path.join(settings.cred_dir, "workbuddy-vault/cn")
    os.makedirs(vdir, exist_ok=True)
    info = dict(body or {})
    refresh_tok = str(info.get("refreshToken") or info.get("refresh_token") or "")
    exp_ms = int(info.get("expiresAtMs") or 0)
    stored = False
    if refresh_tok:
        try:
            from . import token_store as _ts
            if _ts.enabled() and account_id:
                stored = _ts.put(account_id, token, refresh_tok, expires_at_ms=exp_ms,
                                 domain="www.codebuddy.cn", nickname=account)
        except Exception:
            stored = False
    exp_sec = int(exp_ms / 1000) if exp_ms > 10 ** 12 else exp_ms
    # DSH 同款 vault 文件名/accountId：sha256("workbuddy\0" + (uin ?? uid ?? nickname))[:24]
    from .login import workbuddy_account_id
    uin = str(info.get("uin") or "")
    vault_id = workbuddy_account_id({"uin": uin, "uid": account_id, "nickname": account})
    doc = {"version": 1, "accountId": vault_id,
           "auth": {"accessToken": token,
                    # 入库成功才清空文件里的明文；开关关闭或入库失败时回退明文，不能丢 refreshToken
                    "refreshToken": "" if stored else refresh_tok,
                    "expiresAt": exp_sec, "domain": "www.codebuddy.cn"},
           "account": {**({"uid": account_id, "nickname": account}), **({"uin": uin} if uin else {})}}
    with open(os.path.join(vdir, f"{vault_id}.json"), "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False)
    return {"ok": True, "refreshStored": stored, "vaultAccountId": vault_id}
