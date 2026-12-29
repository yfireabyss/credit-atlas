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
from . import provider_hub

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
    acc.update({"healthy": healthy, "status": "active" if healthy else status,
                "expiringSoon": expiring, "lastProbeAt": at, "lastProbeError": error})
    return {"id": acc.get("id"), "platform": acc.get("platform"), "account": acc.get("account"),
            "ok": healthy, "status": status, "error": error, "expiringSoon": expiring, "probeAt": at}
