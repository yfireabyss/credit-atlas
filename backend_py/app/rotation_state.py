"""账号-模型冻结与轮换状态（核心）：accountModelFreeze / accountRotation 辅助。"""
from __future__ import annotations

import time

from .platform_state import get_platform
from . import provider_hub
from . import plugin_runtime


def _freeze_map(data: dict | None = None) -> dict:
    data = data or get_platform()
    fm = data.get("accountModelFreeze")
    return fm if isinstance(fm, dict) else {}


def _freeze_list(data: dict, active_only: bool = False) -> list[dict]:
    now = int(time.time() * 1000)
    out = []
    for key, rec in _freeze_map(data).items():
        if not isinstance(rec, dict):
            continue
        until = float(rec.get("frozenUntil") or 0)
        active = until > now
        if active_only and not active:
            continue
        item = dict(rec)
        item["key"] = key
        item["active"] = active
        item["remainingMs"] = max(0, int(until - now))
        out.append(item)
    out.sort(key=lambda x: float(x.get("frozenUntil") or 0))
    return out


def _free_quota_list(data: dict) -> list[dict]:
    """平台免费模型 24h 配额窗口：下次可激活/重置倒计时。"""
    now = int(time.time() * 1000)
    out = []
    for key, w in (data.get("freeQuotaWindows") or {}).items():
        if not isinstance(w, dict):
            continue
        next_at = float(w.get("nextAt") or 0)
        out.append({"key": key, "accountId": w.get("accountId"), "platform": w.get("platform") or "",
                    "modelId": w.get("modelId"), "startedAt": w.get("startedAt"), "nextAt": next_at,
                    "remainingMs": max(0, int(next_at - now)), "updatedAt": w.get("updatedAt"),
                    "lastResult": w.get("lastResult"), "activatedCount": w.get("activatedCount") or 0})
    out.sort(key=lambda x: x["nextAt"])
    return out


def _platform_display_name(pkey: str) -> str:
    hook = provider_hub.get(pkey)
    if hook and hook.get("platform"):
        return str(hook["platform"])
    for m in (plugin_runtime.PLUGIN_RESULT.get("manifests") or []):
        if str(m.get("id")) == str(pkey) and m.get("name"):
            return str(m["name"])
    return str(pkey)


ROTATION_PRIORITY_FIELDS = [
    {"id": "packageExpiry", "label": "积分包最近到期时间", "hint": "剩余积分包中最早到期的先用（升序=越早到期越优先）"},
    {"id": "balance", "label": "剩余积分余额", "hint": "账号剩余积分（升序=少优先，降序=多优先）"},
    {"id": "priority", "label": "账号优先级数值", "hint": "账号编辑里的优先级，数值越小越优先"},
    {"id": "weight", "label": "账号权重", "hint": "账号编辑里的权重"},
    {"id": "lastUsedAt", "label": "最近使用时间", "hint": "最久未用的先上（同层内轮转）"},
    {"id": "tokenExpiry", "label": "凭据到期时间", "hint": "凭据到期早的先用，避免被迫续期"},
    {"id": "consecutiveFailures", "label": "连续失败次数", "hint": "连续失败少的优先"},
    {"id": "failureCount", "label": "累计失败次数", "hint": "累计失败少的优先"},
    {"id": "successCount", "label": "成功次数", "hint": "成功多的优先"},
    {"id": "createdAt", "label": "加入账号池时间", "hint": "先加入的优先"},
]


def _rotation_settings(data: dict) -> dict:
    """global 轮换设置（存于 settings.accountRotation*）→ 前端 rotSet 形状。"""
    st = data.get("settings") or {}
    return {
        "enabled": st.get("accountRotationEnabled", True) is not False,
        "strategy": st.get("accountRotationStrategy") or "priority",
        "priorityLevels": st.get("accountRotationPriorityLevels") or [{"field": "priority", "direction": "asc"}],
        "cooldownMs": st.get("accountRotationCooldownMs", 1800000),
        "failureThreshold": st.get("accountRotationFailureThreshold", 3),
    }


def _rotation_state(data: dict) -> list[dict]:
    """accountRotation 的 dict（key "platform:accountId"）→ [{key, ...state}]。"""
    out = []
    for key, rec in (data.get("accountRotation") or {}).items():
        if isinstance(rec, dict):
            row = dict(rec)
            row["key"] = key
            out.append(row)
    return out



# ===================== 轮换策略：排序与运行态 =====================

STRATEGY_IDS = ("priority", "weighted", "round-robin", "least-recently-used")

_LAST_WRITE: dict[str, float] = {}
_RUNTIME_MEM: dict[str, dict] = {}


def _field_value(acc: dict, field: str, state: dict):
    """取账号比较字段值；缺失返回 None（排序时缺失值始终排最后）。"""
    if field == "priority":
        return acc.get("priority") if acc.get("priority") is not None else 100
    if field == "weight":
        return acc.get("weight") if acc.get("weight") is not None else 1
    if field == "lastUsedAt":
        return state.get("lastUsedAt")
    if field == "tokenExpiry":
        return acc.get("expiresAtMs")
    if field == "consecutiveFailures":
        return state.get("consecutiveFailures", 0)
    if field == "failureCount":
        return state.get("failureCount", 0)
    if field == "successCount":
        return state.get("successCount", 0)
    if field == "createdAt":
        return acc.get("createdAt")
    if field == "balance":
        v = acc.get("balance")
        return v if isinstance(v, (int, float)) else None
    if field == "packageExpiry":
        v = acc.get("packageExpiryMs")
        return v if isinstance(v, (int, float)) else None
    return acc.get(field)


def _compare_by_levels(a: dict, b: dict, levels: list[dict], states: dict) -> int:
    sa, sb = states.get(_rt_key(a), {}), states.get(_rt_key(b), {})
    for lv in levels:
        field = str((lv or {}).get("field") or "priority")
        direction = str((lv or {}).get("direction") or "asc").lower()
        va, vb = _field_value(a, field, sa), _field_value(b, field, sb)
        if va is None and vb is None:
            continue
        if va is None:
            return 1
        if vb is None:
            return -1
        if va == vb:
            continue
        desc = direction == "desc"
        if desc:
            return -1 if va > vb else 1
        return -1 if va < vb else 1
    return 0


def _rt_key(acc: dict) -> str:
    return f"{acc.get('platform') or ''}:{acc.get('id') or acc.get('accountId') or ''}"


def resolve_rotation_policy(data: dict, entry: dict | None = None) -> dict:
    """解析生效的轮换策略：模型级 rotation.strategy 优先（inherit 跟随全局），否则全局设置。"""
    st = (data or {}).get("settings") or {}
    strategy = str(st.get("accountRotationStrategy") or "priority")
    rot = (entry or {}).get("rotation") if isinstance(entry, dict) else None
    if isinstance(rot, dict) and rot.get("strategy") and rot.get("strategy") != "inherit":
        strategy = str(rot["strategy"])
    levels = st.get("accountRotationPriorityLevels") or [{"field": "priority", "direction": "asc"}]
    if strategy not in STRATEGY_IDS:
        for cs in (data or {}).get("customStrategies") or []:
            if isinstance(cs, dict) and str(cs.get("id")) == strategy:
                lv = cs.get("levels") or cs.get("priorityLevels")
                if isinstance(lv, list) and lv:
                    levels = lv
                break
        else:
            strategy = "priority"
    return {
        "enabled": st.get("accountRotationEnabled", True) is not False,
        "strategy": strategy,
        "levels": levels,
        "cooldownMs": int(st.get("accountRotationCooldownMs") or 1800000),
        "failureThreshold": int(st.get("accountRotationFailureThreshold") or 3),
    }


def order_accounts(accounts: list[dict], data: dict | None = None, entry: dict | None = None) -> list[dict]:
    """按轮换策略排序候选账号：冷却/健康优先，其后按策略条件逐级比较。"""
    import functools
    import random

    accounts = [a for a in (accounts or []) if isinstance(a, dict)]
    data = data if isinstance(data, dict) else (get_platform() or {})
    policy = resolve_rotation_policy(data, entry)
    states = runtime_state_map(data)

    def tier(a: dict):
        cid = str(a.get("id") or a.get("accountId"))
        row_cd = float(a.get("cooldownUntil") or 0) / 1000.0
        cool = 1 if row_cd > time.time() else 0
        return (cool, row_cd, 0 if a.get("healthy") is not False else 1)

    tiers = [(tier(a), idx, a) for idx, a in enumerate(accounts)]
    tiers.sort(key=lambda t: (t[0], t[1]))
    out: list[dict] = []
    i = 0
    while i < len(tiers):
        j = i
        while j < len(tiers) and tiers[j][0] == tiers[i][0]:
            j += 1
        group = [t[2] for t in tiers[i:j]]
        strategy = policy["strategy"]
        if strategy == "weighted":
            def w(a):
                v = a.get("weight")
                try:
                    v = float(v) if v is not None else 1.0
                except Exception:
                    v = 1.0
                return v if v > 0 else 1.0
            group = sorted(group, key=lambda a: random.random() ** (1.0 / w(a)), reverse=True)
        elif strategy in ("round-robin", "least-recently-used"):
            def last_used(a):
                s = states.get(_rt_key(a)) or {}
                v = s.get("lastUsedAt")
                return (0, 0) if v is None else (1, float(v))
            group.sort(key=last_used)
        else:
            group.sort(key=functools.cmp_to_key(lambda a, b: _compare_by_levels(a, b, policy["levels"], states)))
        out.extend(group)
        i = j
    return out


def record_rotation(acc: dict, ok: bool, error: str = "", maybe_persist: bool = True) -> None:
    """记录一次选号结果到 accountRotation（内存实时，写盘节流）：成功/失败计数与最近使用时间。"""
    try:
        aid = str(acc.get("id") or acc.get("accountId") or "")
        plat = str(acc.get("platform") or "")
        if not aid:
            return
        key = f"{plat}:{aid}"
        now_ms = int(time.time() * 1000)
        rec = dict(_RUNTIME_MEM.get(key) or {})
        rec["platform"] = plat
        rec["accountId"] = aid
        rec["account"] = acc.get("account") or rec.get("account") or ""
        rec["lastUsedAt"] = now_ms
        if ok:
            rec["successCount"] = int(rec.get("successCount") or 0) + 1
            rec["consecutiveFailures"] = 0
        else:
            rec["failureCount"] = int(rec.get("failureCount") or 0) + 1
            rec["consecutiveFailures"] = int(rec.get("consecutiveFailures") or 0) + 1
            rec["lastError"] = str(error or "")[:300]
        _RUNTIME_MEM[key] = rec

        last = _LAST_WRITE.get(key, 0.0)
        if ok and maybe_persist and (now_ms / 1000.0 - last) < 30.0:
            return
        _LAST_WRITE[key] = now_ms / 1000.0
        try:
            import os
            from .platform_state import platform_path, update_platform
            if platform_path() and os.path.isfile(platform_path()):
                base = dict(rec)

                def mutate(d: dict):
                    box = d.get("accountRotation")
                    if not isinstance(box, dict):
                        box = {}
                        d["accountRotation"] = box
                    prev = box.get(key) if isinstance(box.get(key), dict) else {}
                    merged = dict(prev)
                    merged.update(base)
                    box[key] = merged
                    return merged

                update_platform(mutate)
        except Exception:
            pass
    except Exception:
        pass


def runtime_state_map(data: dict | None = None) -> dict:
    """合并磁盘 accountRotation 与进程内运行态（内存优先）。"""
    out: dict = {}
    for key, rec in ((data or {}).get("accountRotation") or {}).items():
        if isinstance(rec, dict):
            out[key] = dict(rec)
    for key, rec in _RUNTIME_MEM.items():
        if isinstance(rec, dict):
            merged = dict(out.get(key) or {})
            merged.update(rec)
            out[key] = merged
    return out
