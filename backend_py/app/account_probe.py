"""账号凭据只读探测与账号-模型巡检（Python 版，对应旧 Node #probeOne / probeAccountModels）。

- 供应商插件平台：由插件注册的 probe 钩子探测（WorkBuddy/Trae/MiniMax/DeepSeek web端）
- 其他：按账号 healthy 字段兜底
"""
from __future__ import annotations

import json
import os
import time

import httpx

from .config import settings
from .platform_state import get_platform, save_platform
from . import provider_hub
from . import error_log as _error_log
from .rotation_state import _freeze_map

import asyncio

SEVEN_DAYS_MS = 7 * 86400000


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())


async def probe_account(acc: dict) -> dict:
    """只读探测一个账号，返回 {ok, status, error}。"""
    plat = str(acc.get("platform") or "").strip().lower()
    try:
        hook = provider_hub.get(plat)
        if hook and hook.get("probe"):
            return await hook["probe"](acc)
    except Exception as exc:  # 任何异常都记为探测失败，不抛出到接口层
        return {"ok": False, "status": "error", "error": str(exc)[:160]}
    ok = acc.get("healthy") is True and acc.get("present") is not False
    return {"ok": ok, "status": "active" if ok else "invalid",
            "error": "" if ok else (acc.get("lastError") or "账号状态异常")}


def apply_probe(acc: dict, res: dict) -> dict:
    """把探测结果写回账号记录，返回对外结果。"""
    now_ms = int(time.time() * 1000)
    at = _now_iso()
    healthy = bool(res.get("ok")) and acc.get("present") is not False
    status = str(res.get("status") or ("active" if healthy else "error"))
    error = str(res.get("error") or "")
    exp = int(acc.get("expiresAtMs") or 0)
    if healthy and exp and exp < now_ms:
        healthy, status, error = False, "expired", "凭据已过期"
    expiring = bool(healthy and exp and exp > now_ms and exp - now_ms <= SEVEN_DAYS_MS)
    if expiring and not error:
        error = "凭据将在 7 天内到期，请及时续期"
    # 平台禁言 → 账号冷却到解封时间（前端与接口统一读 cooldownUntil）
    mute_ms = int(res.get("mutedUntilMs") or 0)
    if mute_ms > now_ms:
        acc["cooldownUntil"] = mute_ms
        acc["cooldownReason"] = "muted"
    elif mute_ms and str(acc.get("cooldownReason") or "") == "muted":
        acc["cooldownUntil"] = 0
        acc.pop("cooldownReason", None)
    acc.update({"healthy": healthy, "status": "active" if healthy else status,
                "expiringSoon": expiring, "lastProbeAt": at, "lastProbeError": error})
    return {"id": acc.get("id"), "platform": acc.get("platform"), "account": acc.get("account"),
            "ok": healthy, "status": status, "error": error, "expiringSoon": expiring, "probeAt": at,
            "cooldownUntil": acc.get("cooldownUntil"), "cooldownReason": acc.get("cooldownReason")}


def _model_probe_settings() -> tuple[bool, int]:
    st = get_platform().get("settings") or {}
    enabled = st.get("modelProbeEnabled") is not False
    try:
        interval = int(st.get("modelProbeIntervalMs") or 5 * 60 * 1000)
    except Exception:
        interval = 5 * 60 * 1000
    # 规约：可用/不可用账号列表刷新最多 5 分钟一轮（低于 1 分钟太频，高于 5 分钟不允许）
    return enabled, max(60000, min(interval, 5 * 60 * 1000))


async def _model_probe_scheduler_loop():
    """后台账号-模型巡检（只读探测 + 到期冻结恢复）：启动后 8 秒先跑一次，之后按 modelProbeIntervalMs。"""
    try:
        await asyncio.sleep(8)
    except asyncio.CancelledError:
        return
    while True:
        try:
            enabled, _interval = _model_probe_settings()
            if enabled:
                await _run_model_probe_once()
        except Exception as exc:
            try:
                from . import error_log as _el
                _el.error("model_probe_scheduler_tick_failed", exc, component="model_probe", origin="core")
            except Exception:
                pass
        try:
            _, interval = _model_probe_settings()
            await asyncio.sleep(max(1.0, interval / 1000.0))
        except asyncio.CancelledError:
            return


async def _run_model_probe_once() -> dict:
    """单轮账号-模型巡检（HTTP 接口与后台调度共用）。"""
    data = get_platform()
    if (data.get("settings") or {}).get("modelProbeEnabled") is False:
        return {"ok": True, "skipped": True, "reason": "modelProbeEnabled=false",
                "checked": 0, "frozen": 0, "recovered": 0}
    started = time.time()
    now_ms = int(started * 1000)
    accounts = [a for a in (data.get("accounts") or []) if a.get("present") is not False and a.get("enabled") is not False]
    fm = _freeze_map(data)
    frozen = recovered = unavailable = 0
    details = []
    for acc in accounts:
        res = await probe_account(acc)
        out = apply_probe(acc, res)
        try:
            from . import availability as _av
            if out.get("ok"):
                _av.on_probe_ok(acc)
        except Exception:
            pass
        if not out.get("ok"):
            unavailable += 1
            details.append({"accountId": acc.get("id"), "account": acc.get("account"),
                            "platform": acc.get("platform"), "ok": False, "error": out.get("error") or "不可用"})
            continue
        for key in list(fm.keys()):
            rec = fm.get(key)
            if isinstance(rec, dict) and str(rec.get("accountId")) == str(acc.get("id")) and float(rec.get("frozenUntil") or 0) <= now_ms:
                del fm[key]
                recovered += 1
        details.append({"accountId": acc.get("id"), "account": acc.get("account"),
                        "platform": acc.get("platform"), "ok": True})
    data["accountModelFreeze"] = fm
    try:
        from . import availability as _av
        _av.prune_expired()
    except Exception:
        pass
    last = {"lastRunAt": _now_iso(), "durationMs": int((time.time() - started) * 1000),
            "accounts": len(accounts), "frozen": frozen, "recovered": recovered, "unavailableAccounts": unavailable}
    data["modelProbe"] = last
    save_platform(data)
    return {"ok": True, "checked": len(accounts), "frozen": frozen, "recovered": recovered,
            "unavailableAccounts": unavailable, "lastRunAt": last["lastRunAt"], "details": details}
