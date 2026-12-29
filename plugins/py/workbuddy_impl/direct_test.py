"""WorkBuddy 直连测试（由供应商插件路由调用）。"""
from __future__ import annotations
from ._core import core
from . import direct


async def direct_test(body: dict | None = None) -> dict:
    body = body or {}
    ps = core("platform_state")
    settings = core("config").settings
    model_id = str(body.get("modelId") or "hy4.1-flash")
    data = ps.get_platform()
    salt = direct.read_workbuddy_salt(settings.cred_dir, settings.data_dir)
    if not salt:
        return {"ok": False, "error": "WorkBuddy 设备盐缺失", "results": []}
    accounts = [a for a in (data.get("accounts") or []) if str(a.get("platform")) == "WorkBuddy" and a.get("enabled", True)]
    accounts.sort(key=lambda a: (0 if a.get("healthy") else 1, a.get("priority") or 100))
    results = []
    ok_any = False
    for acc in accounts[:5]:
        found = direct.read_vault_document(settings.cred_dir, acc.get("accountId") or "")
        if not found:
            continue
        try:
            r, u = await direct.chat_complete(found["doc"], salt, model_id,
                                              {"messages": [{"role": "user", "content": "reply OK"}], "stream": False}, 20000)
            content = ((r.get("choices") or [{}])[0].get("message") or {}).get("content", "")
            results.append({"account": acc.get("account"), "ok": True, "content": str(content)[:80]})
            ok_any = True
            break
        except Exception as exc:
            results.append({"account": acc.get("account"), "ok": False, "error": str(exc)[:160]})
    return {"ok": ok_any, "modelId": model_id, "results": results}
