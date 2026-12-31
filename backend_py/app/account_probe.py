"""账号凭据只读探测与账号-模型巡检（Python 版，对应旧 Node #probeOne / probeAccountModels）。

- 供应商插件平台：由插件注册的 probe 钩子探测（WorkBuddy/Trae/MiniMax/DeepSeek web端）
- 其他：按账号 healthy 字段兜底
- 并发规约：**按账号并发**（一个账号一个并发任务，账号之间并行）；
  **同一个账号下面的不可用模型清单，任务内轮流（串行）探测**。
  账号数量有多少，就并发多少。
"""
from __future__ import annotations

import json
import os
import time

import httpx

from .config import settings
from .platform_state import get_platform, save_platform, update_platform
from . import provider_hub
from . import error_log as _error_log
from .availability import freeze_map as _freeze_map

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


def apply_probe(acc: dict, res: dict, data: dict | None = None) -> dict:
    """把探测结果写回账号记录，返回对外结果。

    `data` 是调用方手上的 platform.json 快照：探测通过时在**同一份快照**里清掉该账号的
    账号级不可用记录（尤其 reason=auth），随后调用方一次 save_platform 把两处改动
    一起落盘。若在这里用原子写清记录，调用方随后的 save_platform(旧快照) 会把它写回来。
    """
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
    # 探活通过 → 立刻清掉该账号的「账号级不可用」记录（尤其是 reason=auth）。
    # 旧口径只在后台 model-probe 一条路径上清：手动探活、授权后探活都不清，
    # 于是「重新授权成功、探活 200」的号仍被 blocked() 按 auth 永久挡在轮换外，
    # 对外表现为 402/503「无可轮换账号」——2026-12-30 重新授权后立刻死的直接原因。
    if healthy:
        try:
            from . import availability as _av
            if data is not None:
                _av.clear_in_snapshot(data, acc)
            else:
                _av.on_probe_ok(acc)
        except Exception:
            pass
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


def _account_key(acc: dict) -> str:
    """账号唯一键：平台 + 账号 ID（同一手机号在不同供应商算不同账号）。"""
    plat = str(acc.get("platform") or "").strip().lower()
    aid = str(acc.get("id") or acc.get("accountId") or "")
    return f"{plat}:{aid}"


_QUOTA_MARKERS = ("额度已用尽", "额度用尽", "积分已用尽", "余额已用尽", "14018", "购买加量包",
                  "使用量已超出频率限制", "code=6004")


def _is_quota_exhausted_record(row: dict) -> bool:
    """该不可用记录是不是「额度用尽」型：负载探测无法判断，不能由巡检清掉。"""
    text = str((row or {}).get("error") or "")
    return any(m in text for m in _QUOTA_MARKERS)


async def _probe_models_of_account(acc: dict, rows: list[dict]) -> dict:
    """在**同一个账号任务内**，把该账号的不可用模型清单**逐个（串行）**探测。

    - 只在供应商提供 probe_model 只读钩子时才发请求；没有钩子就只按到期清理。
    - 探测成功 → 清除该账号该模型的不可用记录（availability.clear_model）。
    - 探测失败 → 按探测给出的原因续期该记录。
    """
    from . import availability as _av
    out = {"probed": 0, "recovered": 0, "failed": 0, "details": []}
    if not rows:
        return out
    probe_fn = provider_hub.get_model_probe(str(acc.get("platform") or ""))
    now_ms = int(time.time() * 1000)
    for row in rows:
        model_id = str(row.get("modelId") or row.get("modelKey") or "")
        if not model_id:
            continue
        # 「额度用尽」这类记录不能由负载/可用性探测清掉：免费模型 14018（额度用尽）时
        # 负载接口 busy_levels 仍回 idle/normal，probe 会误判 ok → 清记录 → 立刻再打一次 429。
        # 额度类的恢复只能等免费窗口/重置时间到期（prune_expired / free_quota_tick）。
        if _is_quota_exhausted_record(row):
            out.setdefault("skippedQuota", 0)
            out["skippedQuota"] += 1
            out["details"].append({"modelId": model_id, "ok": False, "skipped": "quota_exhausted"})
            continue
        out["probed"] += 1
        if not probe_fn:
            # 无模型级只读探测能力：仅在记录已到期时清掉（到期恢复由 prune_expired 负责）
            continue
        try:
            res = await probe_fn(acc, model_id)
        except Exception as exc:
            res = {"ok": False, "error": str(exc)[:160], "reason": "transient"}
        ok = bool(isinstance(res, dict) and res.get("ok"))
        if ok:
            _av.clear_model(acc, model_id)
            out["recovered"] += 1
            out["details"].append({"modelId": model_id, "ok": True})
            continue
        reason = str((res or {}).get("reason") or "transient")
        error = str((res or {}).get("error") or "")[:300]
        recover = (res or {}).get("recoverAtMs")
        try:
            recover_ms = int(recover) if recover else (now_ms + 60 * 1000)
        except Exception:
            recover_ms = now_ms + 60 * 1000
        _av.update_model(acc, model_id, reason, error, recover_ms)
        out["failed"] += 1
        out["details"].append({"modelId": model_id, "ok": False, "reason": reason, "error": error[:120]})
    return out


async def _probe_one_account(acc: dict, rows: list[dict]) -> dict:
    """单个账号的完整探测任务：凭据探活 → 账号级清理 → 该账号不可用模型清单（串行）探测。"""
    res = await probe_account(acc)
    # 并发探测时偶发网络抖动（status=error 且无有效凭据结论）→ 稍等重试一次，避免误标不健康。
    if not res.get("ok") and str(res.get("status") or "") == "error":
        await asyncio.sleep(0.4)
        res = await probe_account(acc)
    out = apply_probe(acc, res)
    result = {"accountId": acc.get("id"), "account": acc.get("account"),
              "platform": acc.get("platform"), "ok": bool(out.get("ok")),
              "status": out.get("status"), "error": out.get("error") or "", "probeAt": out.get("probeAt"),
              "cooldownUntil": out.get("cooldownUntil"), "cooldownReason": out.get("cooldownReason"),
              "models": {"probed": 0, "recovered": 0, "failed": 0}}
    if not out.get("ok"):
        result["models"]["skipped"] = "账号不可用，跳过模型级探测"
        return result
    try:
        from . import availability as _av
        _av.on_probe_ok(acc)
    except Exception:
        pass
    try:
        mres = await _probe_models_of_account(acc, rows)
    except Exception as exc:
        try:
            _error_log.error("model_probe_account_failed", exc, component="model_probe", origin="core",
                             accountId=acc.get("id"), platform=acc.get("platform"))
        except Exception:
            pass
        mres = {"probed": 0, "recovered": 0, "failed": 0, "details": []}
    result["models"] = mres
    return result


def _persist_account_states(states: list[dict]) -> None:
    """把各账号的探测结果写回 platform.json 的账号行（一次读改写，避免并发覆盖）。"""
    if not states:
        return
    by_id = {}
    for st in states:
        aid = str(st.get("accountId") or "")
        if aid:
            by_id[aid] = st

    def mutate(d: dict) -> int:
        n = 0
        for row in d.get("accounts") or []:
            aid = str(row.get("id") or row.get("accountId") or "")
            st = by_id.get(aid)
            if not st:
                continue
            ok = bool(st.get("ok"))
            row.update({"healthy": ok, "status": "active" if ok else (st.get("status") or "error"),
                        "lastProbeAt": st.get("probeAt") or row.get("lastProbeAt"),
                        "lastProbeError": str(st.get("error") or "")[:300]})
            if "cooldownUntil" in st:
                row["cooldownUntil"] = st.get("cooldownUntil") or 0
            if st.get("cooldownReason"):
                row["cooldownReason"] = st.get("cooldownReason")
            elif "cooldownReason" in st:
                row.pop("cooldownReason", None)
            n += 1
        return n

    try:
        update_platform(mutate)
    except Exception:
        pass


async def _run_model_probe_once() -> dict:
    """单轮账号-模型巡检（HTTP 接口与后台调度共用）。

    并发口径：按账号分组，**每个账号一个并发任务**（账号之间并行）；
    同一账号内的不可用模型清单在任务内**串行**轮流探测。
    """
    data = get_platform()
    if (data.get("settings") or {}).get("modelProbeEnabled") is False:
        return {"ok": True, "skipped": True, "reason": "modelProbeEnabled=false",
                "checked": 0, "frozen": 0, "recovered": 0}
    started = time.time()
    now_ms = int(started * 1000)
    accounts = [a for a in (data.get("accounts") or [])
                if a.get("present") is not False and a.get("enabled") is not False]
    fm = _freeze_map(data)
    frozen = recovered = unavailable = 0

    # 按账号分组（同一账号行去重；不同供应商的同一手机号算不同账号）
    groups: dict[str, dict] = {}
    for acc in accounts:
        key = _account_key(acc)
        g = groups.setdefault(key, {"acc": acc, "rows": []})
        g["rows"].append(acc)
    try:
        from . import availability as _av
        avail_rows = _av.availability_map(data)
    except Exception:
        avail_rows = {}

    # 每个账号的不可用模型清单（账号级记录 modelKey="*" 不算模型级）
    from . import availability as _av
    model_rows_by_acc: dict[str, list[dict]] = {}
    for key, rec in (avail_rows or {}).items():
        if not isinstance(rec, dict):
            continue
        mk = str(rec.get("modelKey") or "")
        if not mk or mk == "*":
            continue
        akey = f"{str(rec.get('platform') or '').strip().lower()}:{rec.get('accountId') or ''}"
        model_rows_by_acc.setdefault(akey, []).append(
            {"key": key, "modelId": rec.get("modelId") or mk, "modelKey": mk,
             "reason": rec.get("reason") or "", "recoverAtMs": int(rec.get("recoverAtMs") or 0),
             "error": str(rec.get("error") or "")})

    async def _task(key: str, g: dict):
        acc = g["acc"]
        rows = model_rows_by_acc.get(key) or []
        try:
            return await _probe_one_account(acc, rows)
        except Exception as exc:
            try:
                _error_log.error("model_probe_account_failed", exc, component="model_probe", origin="core",
                                 accountId=acc.get("id"), platform=acc.get("platform"))
            except Exception:
                pass
            return {"accountId": acc.get("id"), "account": acc.get("account"),
                    "platform": acc.get("platform"), "ok": False, "status": "error",
                    "error": str(exc)[:160], "models": {"probed": 0, "recovered": 0, "failed": 0}}

    # 账号之间并行：账号数有多少就并发多少
    results = await asyncio.gather(*[_task(k, g) for k, g in groups.items()])

    details = []
    states = []
    model_recovered = model_probed = model_failed = 0
    for st in results:
        states.append(st)
        if not st.get("ok"):
            unavailable += 1
        m = st.get("models") or {}
        model_probed += int(m.get("probed") or 0)
        model_recovered += int(m.get("recovered") or 0)
        model_failed += int(m.get("failed") or 0)
        details.append({"accountId": st.get("accountId"), "account": st.get("account"),
                        "platform": st.get("platform"), "ok": bool(st.get("ok")),
                        "error": st.get("error") or "",
                        "models": {"probed": m.get("probed", 0), "recovered": m.get("recovered", 0),
                                   "failed": m.get("failed", 0)}})

    # 账号状态统一落盘（一次读改写）
    _persist_account_states(states)

    # 到期冻结清理（账号级）
    def _mutate(d: dict) -> int:
        box = d.get("accountModelFreeze")
        if not isinstance(box, dict):
            return 0
        n = 0
        for k in list(box.keys()):
            rec = box.get(k)
            if isinstance(rec, dict) and float(rec.get("frozenUntil") or 0) <= now_ms:
                del box[k]
                n += 1
        return n

    try:
        frozen = update_platform(_mutate) or 0
    except Exception:
        frozen = 0
    try:
        from . import availability as _av
        _av.prune_expired()
    except Exception:
        pass
    last = {"lastRunAt": _now_iso(), "durationMs": int((time.time() - started) * 1000),
            "accounts": len(groups), "frozen": frozen, "recovered": model_recovered,
            "unavailableAccounts": unavailable, "modelsProbed": model_probed,
            "modelsFailed": model_failed}

    def _save_last(d: dict) -> bool:
        d["modelProbe"] = last
        return True

    try:
        update_platform(_save_last)
    except Exception:
        pass
    return {"ok": True, "checked": len(groups), "frozen": frozen, "recovered": model_recovered,
            "unavailableAccounts": unavailable, "lastRunAt": last["lastRunAt"],
            "modelsProbed": model_probed, "modelsFailed": model_failed, "details": details}
