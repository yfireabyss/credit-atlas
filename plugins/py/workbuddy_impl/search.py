"""WorkBuddy 联网搜索（由供应商插件提供）：按账号轮换调用官方搜索接口。"""
from __future__ import annotations
from ._core import core
from . import direct


async def search_workbuddy(query: str, max_results: int = 10, agentic: bool = False) -> dict:
    ps = core("platform_state")
    settings = core("config").settings
    data = ps.get_platform()
    accounts = [a for a in (data.get("accounts") or []) if str(a.get("platform")) == "WorkBuddy" and a.get("enabled", True)]
    accounts.sort(key=lambda a: (0 if a.get("healthy") else 1, a.get("priority") or 100))
    last = "没有可用的 WorkBuddy 账号"
    for acc in accounts[:5]:
        found = direct.read_vault_document(settings.cred_dir, acc.get("accountId") or "")
        if not found:
            continue
        r = await direct.search_with_account(found["doc"], query, int(max_results or 10), bool(agentic))
        if r.get("ok"):
            return r
        last = r.get("error") or last
    return {"ok": False, "error": last}


def search_status() -> dict:
    ps = core("platform_state")
    data = ps.get_platform() or {}
    accounts = [a for a in (data.get("accounts") or []) if str(a.get("platform")) == "WorkBuddy" and a.get("enabled", True)]
    ready = [a for a in accounts if a.get("healthy")]
    return {"accounts": len(accounts), "ready": len(ready)}
