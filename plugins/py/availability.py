"""可用性列表插件（Python 契约 v1）：可用/不可用 账号与模型列表 + 立即检测。

把原先只能在核心路由/页面看到的「可用账号列表 / 不可用账号列表 / 可用模型列表 /
不可用模型列表」与检测入口做成插件：后端路由 + 前端 UI 模块，可热插拔。
"""
from __future__ import annotations

import time

DEAD_STATUS = ("disabled", "invalid", "expired")


def _get(ctx, key, default=None):
    if isinstance(ctx, dict):
        return ctx.get(key, default)
    return getattr(ctx, key, default)


def _acc_state(acc: dict, now_ms: int) -> tuple[bool, str]:
    if acc.get("present") is False:
        return False, "凭据缺失"
    if acc.get("enabled") is False:
        return False, "已停用"
    status = str(acc.get("status") or "").lower()
    if acc.get("healthy") is False or status in DEAD_STATUS:
        return False, str(acc.get("lastProbeError") or acc.get("lastError") or status or "不可用")[:200]
    exp = int(acc.get("expiresAtMs") or 0)
    if exp and exp < now_ms:
        return False, "凭据已过期"
    return True, ""


def build_overview() -> dict:
    """按「账号」与「模型」两个维度给出可用/不可用列表。"""
    from app.platform_state import get_platform
    from app import availability as _av
    from app.provider_hub import display_name as _platform_display_name

    data = get_platform() or {}
    now_ms = int(time.time() * 1000)
    accounts = [a for a in (data.get("accounts") or []) if isinstance(a, dict)]
    avail_accounts: list[dict] = []
    unavail_accounts: list[dict] = []
    for a in accounts:
        ok, why = _acc_state(a, now_ms)
        row = {"id": a.get("id"), "platform": a.get("platform"), "account": a.get("account"),
               "accountId": a.get("accountId"), "healthy": a.get("healthy"),
               "status": a.get("status"), "expiresAtMs": a.get("expiresAtMs"),
               "refreshExpiresAtMs": a.get("refreshExpiresAtMs"),
               "lastProbeAt": a.get("lastProbeAt"), "refreshable": a.get("refreshable"),
               "reason": why}
        (avail_accounts if ok else unavail_accounts).append(row)

    models = (data.get("models") or {})
    entries = models.get("entries", []) if isinstance(models, dict) else (models if isinstance(models, list) else [])
    avail_models: list[dict] = []
    unavail_models: list[dict] = []
    for e in entries:
        if not isinstance(e, dict):
            continue
        for pkey, binding in (e.get("bindings") or {}).items():
            if not isinstance(binding, dict) or binding.get("enabled", True) is False:
                continue
            platform = _platform_display_name(pkey)
            plat_accounts = [a for a in accounts
                             if str(a.get("platform") or "").lower() == str(platform or "").lower()
                             and a.get("present") is not False and a.get("enabled") is not False]
            model_id = binding.get("modelId") or e.get("id")
            try:
                is_free = float(binding.get("creditMultiplier") or 0) == 0.0 and binding.get("creditMultiplier") is not None
            except Exception:
                is_free = False
            usable, blocked = [], []
            for acc in plat_accounts:
                ok, why = _acc_state(acc, now_ms)
                if not ok:
                    blocked.append({"accountId": acc.get("id"), "account": acc.get("account"),
                                    "reason": "account_unavailable", "error": why})
                    continue
                rec = _av.blocked(data, acc, str(model_id), is_free)
                if rec is None:
                    usable.append({"accountId": acc.get("id"), "account": acc.get("account")})
                else:
                    blocked.append({"accountId": acc.get("id"), "account": acc.get("account"),
                                    "reason": rec.get("reason") or "unavailable",
                                    "error": str(rec.get("error") or "")[:200],
                                    "recoverAtMs": int(rec.get("recoverAtMs") or 0)})
            row = {"id": e.get("id"), "name": e.get("name") or e.get("id"), "exposed": e.get("exposed") is True,
                   "platform": pkey, "platformName": platform, "modelId": model_id,
                   "isFree": is_free, "creditMultiplier": binding.get("creditMultiplier"),
                   "accounts": len(plat_accounts), "availableCount": len(usable),
                   "available": usable, "blocked": blocked}
            if usable:
                avail_models.append(row)
            else:
                if not plat_accounts:
                    row["reason"] = "no_account"
                    row["error"] = "该平台没有可用账号"
                elif blocked:
                    reasons = []
                    for b in blocked:
                        r = str(b.get("reason") or "")
                        if r and r not in reasons:
                            reasons.append(r)
                    row["reason"] = ",".join(reasons)
                    row["error"] = str(blocked[0].get("error") or "全部账号不可用")[:200]
                    row["recoverAtMs"] = blocked[0].get("recoverAtMs") or 0
                unavail_models.append(row)

    return {
        "ok": True, "plugin": "availability",
        "generatedAtMs": now_ms,
        "lastProbe": data.get("modelProbe") or None,
        "accounts": {"available": avail_accounts, "unavailable": unavail_accounts,
                     "availableCount": len(avail_accounts), "unavailableCount": len(unavail_accounts)},
        "models": {"available": avail_models, "unavailable": unavail_models,
                   "availableCount": len(avail_models), "unavailableCount": len(unavail_models)},
    }


def on_load(ctx):
    register_route = _get(ctx, "register_route")

    def overview(request):
        try:
            return build_overview()
        except Exception as exc:
            return {"ok": False, "error": f"可用性列表生成失败: {str(exc)[:200]}"}

    async def probe(request):
        try:
            from app import account_probe as _ap
            res = await _ap._run_model_probe_once()
            return {"ok": True, "probe": res}
        except Exception as exc:
            return {"ok": False, "error": f"检测失败: {str(exc)[:200]}"}

    def reset(request):
        try:
            from app import availability as _av
            n = _av.reset_all()
            return {"ok": True, "cleared": n}
        except Exception as exc:
            return {"ok": False, "error": f"重置失败: {str(exc)[:200]}"}

    if callable(register_route):
        register_route("GET", "/api/plugins/availability", overview)
        register_route("GET", "/api/plugins/availability/overview", overview)
        register_route("POST", "/api/plugins/availability/probe", probe)
        register_route("POST", "/api/plugins/availability/reset", reset)
    return overview


plugin = {
    "id": "availability",
    "name": "可用性列表插件",
    "version": "1.0.0",
    "apiVersion": 1,
    "description": "可用账号列表 / 不可用账号列表 / 可用模型列表 / 不可用模型列表 + 立即检测",
    "capabilities": ["availability", "accounts", "models"],
    "ui": {
        "id": "availability",
        "title": "可用性列表",
        "description": "按账号与模型两个维度展示可用/不可用清单、不可用原因与恢复时间，可一键检测。",
        "module": "/api/ui/plugins/availability/module",
        "icon": "shield",
    },
    "on_load": on_load,
}
