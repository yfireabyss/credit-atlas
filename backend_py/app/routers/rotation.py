"""账号-模型冻结、免费配额、轮换策略与审计路由。"""
from __future__ import annotations

from fastapi import APIRouter, Request, Response
import os
import time

from ..api_deps import _require_admin, _body, _err
from ..config import settings
from ..accounts import find_account as _find_account
from ..platform_state import get_platform, save_platform
from .. import provider_hub
from ..model_catalog import _platform_models
from ..rotation_state import (
    _freeze_map, _freeze_list, _free_quota_list, _platform_display_name,
    ROTATION_PRIORITY_FIELDS, _rotation_settings, _rotation_state,
)

router = APIRouter()


@router.get("/api/platform/account-models")
@router.get("/v1/api/platform/account-models")
async def api_account_models(request: Request):
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    now = int(time.time() * 1000)
    accounts = [a for a in (data.get("accounts") or []) if a.get("present") is not False and a.get("enabled") is not False]
    fmap = _freeze_map(data)
    entries = []
    for e in _platform_models():
        if not isinstance(e, dict):
            continue
        for pkey, binding in (e.get("bindings") or {}).items():
            if not isinstance(binding, dict) or binding.get("enabled", True) is False:
                continue
            platform = _platform_display_name(pkey)
            plat_accounts = [a for a in accounts if str(a.get("platform")) == platform]
            if not plat_accounts:
                continue
            available, frozen = [], []
            for acc in plat_accounts:
                rec = fmap.get(f"{acc.get('id')}\x00{binding.get('modelId')}") or fmap.get(f"{acc.get('id')}\x00{e.get('id')}")
                if rec and float(rec.get("frozenUntil") or 0) > now:
                    frozen.append({"accountId": acc.get("id"), "account": acc.get("account"), "accountIdText": acc.get("accountId"),
                                   "reason": rec.get("reason"), "error": rec.get("error"), "frozenAt": rec.get("frozenAt"),
                                   "frozenUntil": rec.get("frozenUntil")})
                else:
                    available.append({"accountId": acc.get("id"), "account": acc.get("account"), "accountIdText": acc.get("accountId")})
            rate = binding.get("creditMultiplier")
            entries.append({"id": e.get("id"), "name": e.get("name") or e.get("id"), "platform": pkey, "platformName": platform,
                            "modelId": binding.get("modelId"), "creditMultiplier": float(rate or 0),
                            "isFree": rate is not None and float(rate) == 0, "exposed": e.get("exposed") is True,
                            "accounts": len(plat_accounts), "availableCount": len(available), "frozenCount": len(frozen),
                            "available": available, "frozen": frozen})
    return {"updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()), "lastProbe": data.get("modelProbe") or None,
            "entries": entries}


@router.get("/api/platform/account-model-freezes")
@router.get("/v1/api/platform/account-model-freezes")
async def api_account_model_freezes(request: Request):
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    active_only = request.query_params.get("active") == "1"
    return {"data": _freeze_list(data, active_only), "lastProbe": data.get("modelProbe") or None}


@router.post("/api/platform/free-quota/tick")
@router.post("/v1/api/platform/free-quota/tick")
async def api_platform_free_quota_tick(request: Request):
    _, err = _require_admin(request)
    if err: return err
    checked = activated = 0
    for hook in provider_hub.all().values():
        fn = hook.get("free_quota_tick")
        if callable(fn):
            try:
                r = await fn()
            except Exception:
                continue
            if isinstance(r, dict):
                checked += int(r.get("checked") or 0)
                activated += int(r.get("activated") or 0)
    return {"checked": checked, "activated": activated}


@router.get("/api/platform/free-quota")
@router.get("/v1/api/platform/free-quota")
async def api_platform_free_quota(request: Request):
    """平台免费模型配额窗口与倒计时（供前端展示）。"""
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    return {"data": _free_quota_list(data), "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())}


@router.post("/api/platform/account-model-freezes/unfreeze")
@router.post("/v1/api/platform/account-model-freezes/unfreeze")
async def api_account_model_unfreeze(request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    account_id = str(body.get("accountId") or "")
    model_id = str(body.get("modelId") or "")
    data = get_platform()
    fm = _freeze_map(data)
    removed = 0
    for k in list(fm.keys()):
        rec = fm[k]
        if isinstance(rec, dict) and str(rec.get("accountId")) == account_id and str(rec.get("modelId")) == model_id:
            del fm[k]; removed += 1
    if removed:
        data["accountModelFreeze"] = fm
        save_platform(data)
    return {"ok": removed > 0, "removed": removed}


@router.post("/api/platform/account-model-freezes/unfreeze-account")
@router.post("/v1/api/platform/account-model-freezes/unfreeze-account")
async def api_account_model_unfreeze_account(request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    account_id = str(body.get("accountId") or "")
    data = get_platform()
    fm = _freeze_map(data)
    removed = 0
    for k in list(fm.keys()):
        if isinstance(fm[k], dict) and str(fm[k].get("accountId")) == account_id:
            del fm[k]; removed += 1
    if removed:
        data["accountModelFreeze"] = fm
        save_platform(data)
    return {"ok": True, "removed": removed}


@router.post("/api/platform/account-model-freezes/freeze")
@router.post("/v1/api/platform/account-model-freezes/freeze")
async def api_account_model_freeze(request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    account_id = str(body.get("accountId") or "")
    model_id = str(body.get("modelId") or "")
    if not account_id or not model_id:
        return _err("缺少 accountId 或 modelId", 400)
    data = get_platform()
    fm = _freeze_map(data)
    key = f"{account_id}\x00{model_id}"
    prev = fm.get(key) or {}
    now_ms = int(time.time() * 1000)
    until = int(body.get("frozenUntilMs") or 0) or (now_ms + 1800000)
    rec = {"accountId": account_id, "modelId": model_id, "reason": body.get("reason") or "manual",
           "error": str(body.get("error") or "手动冻结")[:300], "frozenAt": prev.get("frozenAt") or time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
           "frozenUntil": until, "consecutiveFreezes": int(prev.get("consecutiveFreezes") or 0) + 1}
    acc = _find_account(data, account_id)
    if acc:
        rec.update({"platform": acc.get("platform"), "account": acc.get("account"), "accountIdText": acc.get("accountId"), "modelKey": model_id.lower()})
    fm[key] = rec
    data["accountModelFreeze"] = fm
    save_platform(data)
    return rec


@router.post("/api/platform/account-model-freezes/test")
@router.post("/v1/api/platform/account-model-freezes/test")
async def api_account_model_freeze_test(request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    account_id = str(body.get("accountId") or "")
    model_id = str(body.get("modelId") or "")
    data = get_platform()
    fm = _freeze_map(data)
    for k in list(fm.keys()):
        rec = fm[k]
        if isinstance(rec, dict) and str(rec.get("accountId")) == account_id and str(rec.get("modelId")) == model_id:
            rec["frozenUntil"] = 0
            data["accountModelFreeze"] = fm
            save_platform(data)
            return {"ok": True, "recovered": True, "message": "已解除冻结"}
    return {"ok": False, "recovered": False, "message": "该账号-模型当前未处于冻结状态"}


@router.get("/api/platform/audit")
@router.get("/v1/api/platform/audit")
async def api_platform_audit(request: Request):
    _, err = _require_admin(request)
    if err: return err
    try:
        from .. import data_paths
        lines = open(data_paths.resolve("audit.log"), encoding="utf-8").read().splitlines()[-200:]
    except Exception:
        lines = []
    return {"lines": lines, "data": lines}


@router.get("/api/platform/account-rotation")
@router.get("/v1/api/platform/account-rotation")
async def api_account_rotation(request: Request):
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    return {
        "settings": _rotation_settings(data),
        "state": _rotation_state(data),
        "profiles": data.get("rotationProfiles") or [],
        "customStrategies": data.get("customStrategies") or [],
        "priorityFields": ROTATION_PRIORITY_FIELDS,
    }


@router.patch("/api/platform/account-rotation")
@router.patch("/v1/api/platform/account-rotation")
async def api_account_rotation_patch(request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    data = get_platform()
    st = data.setdefault("settings", {})
    field_map = {
        "strategy": "accountRotationStrategy",
        "enabled": "accountRotationEnabled",
        "priorityLevels": "accountRotationPriorityLevels",
        "cooldownMs": "accountRotationCooldownMs",
        "failureThreshold": "accountRotationFailureThreshold",
    }
    for src, dst in field_map.items():
        if src in body:
            st[dst] = body[src]
    save_platform(data)
    return {"ok": True, "settings": _rotation_settings(data)}


@router.post("/api/platform/account-rotation/reset")
@router.post("/v1/api/platform/account-rotation/reset")
async def api_account_rotation_reset(request: Request):
    """重置全部账号冷却与失败计数（控制台「重置账号轮换」按钮）。"""
    _, err = _require_admin(request)
    if err: return err
    from .. import gateway as _gateway
    cleared = _gateway.reset_cooldowns(None)
    data = get_platform()
    stat = data.get("accountRuntime") or data.get("accountRotationState")
    if isinstance(stat, dict) and stat:
        data["accountRuntime"] = {}
        data["accountRotationState"] = {}
        save_platform(data)
    try:
        from .. import availability as _av
        _av.reset_all()
    except Exception:
        pass
    return {"ok": True, "cleared": cleared}


@router.post("/api/platform/accounts/{account_id}/rotation/reset")
@router.post("/v1/api/platform/accounts/{account_id}/rotation/reset")
async def api_account_rotation_reset_one(account_id: str, request: Request):
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    from .. import gateway as _gateway
    cleared = _gateway.reset_cooldowns(str(acc.get("id") or account_id))
    return {"ok": True, "cleared": cleared, "account": acc.get("id")}


@router.post("/api/platform/models/runtime/reset")
@router.post("/v1/api/platform/models/runtime/reset")
async def api_models_runtime_reset(request: Request):
    """清除模型运行态冷却与计数：清空 accountModelFreeze 与模型条目 runtime。"""
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    n = len(data.get("accountModelFreeze") or {})
    data["accountModelFreeze"] = {}
    entries = (data.get("models") or {}).get("entries") if isinstance(data.get("models"), dict) else None
    for e in entries or []:
        if isinstance(e, dict) and e.get("runtime"):
            e["runtime"] = {}
    save_platform(data)
    return {"ok": True, "clearedFreezes": n}


@router.get("/api/platform/rotation-profiles")
@router.get("/v1/api/platform/rotation-profiles")
async def api_rotation_profiles(request: Request):
    _, err = _require_admin(request)
    if err: return err
    profiles = get_platform().get("rotationProfiles") or []
    return {"profiles": profiles, "data": profiles,
            "activeId": get_platform().get("activeRotationProfileId") or ""}


@router.get("/api/platform/rotation-strategies")
@router.get("/v1/api/platform/rotation-strategies")
async def api_rotation_strategies(request: Request):
    _, err = _require_admin(request)
    if err: return err
    strategies = get_platform().get("customStrategies") or []
    return {"strategies": strategies, "data": strategies}


@router.get("/api/platform/web-search/status")
@router.get("/v1/api/platform/web-search/status")
async def api_web_search_status(request: Request):
    _, err = _require_admin(request)
    if err: return err
    st = get_platform().get("settings") or {}
    accounts = ready = 0
    for hook in provider_hub.all().values():
        fn = hook.get("search_status")
        if callable(fn):
            try:
                r = fn() or {}
            except Exception:
                continue
            accounts += int(r.get("accounts") or 0)
            ready += int(r.get("ready") or 0)
    return {"enabled": st.get("webSearchEnabled", True), "defaultLimit": st.get("webSearchDefaultLimit", 10),
            "defaultAgentic": st.get("webSearchDefaultAgentic") is True, "workbuddyAccounts": accounts, "workbuddyReady": ready,
            "searchAccounts": accounts, "searchReady": ready}


@router.get("/api/platform/account-availability")
@router.get("/v1/api/platform/account-availability")
async def api_account_availability(request: Request):
    """账号可用性列表：返回当前不可用（含原因与恢复时间）的 账号+模型 记录。"""
    _, err = _require_admin(request)
    if err:
        return err
    from .. import availability as _av
    rows = _av.list_rows()
    return {"ok": True, "unavailable": rows, "count": len(rows)}
