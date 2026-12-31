"""账号轮换策略插件（Python 契约 v1）。

把原先位于核心 rotation_state.py 的「账号轮换策略」整体迁出为可热插拔插件：
多级优先级 / 权重 / 轮询 / 最久未用 / 自定义策略排序、选号运行态计数与阈值冷却、
账号轮换设置读写路由。核心（gateway）只保留兜底：同模型候选里积分余额最多的账号优先。
"""
from __future__ import annotations

import functools
import random
import time


def _get(ctx, key, default=None):
    if isinstance(ctx, dict):
        return ctx.get(key, default)
    return getattr(ctx, key, default)


def _platform_state():
    from app import platform_state
    return platform_state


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

STRATEGY_IDS = ("priority", "weighted", "round-robin", "least-recently-used")

_LAST_WRITE: dict[str, float] = {}
_RUNTIME_MEM: dict[str, dict] = {}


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
    for key, rec in runtime_state_map(data).items():
        if isinstance(rec, dict):
            row = dict(rec)
            row["key"] = key
            out.append(row)
    return out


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


def order_accounts(accounts: list[dict], data: dict | None = None, entry: dict | None = None) -> list[dict]:
    """按轮换策略排序候选账号：冷却/健康优先，其后按策略条件逐级比较。

    策略字段 balance / packageExpiry 需要账号上的余额/到期数据：从核心余额快照补齐到候选副本。
    """
    accounts = [a for a in (accounts or []) if isinstance(a, dict)]
    data = data if isinstance(data, dict) else (_platform_state().get_platform() or {})
    policy = resolve_rotation_policy(data, entry)
    states = runtime_state_map(data)
    try:
        from app import rotation_fallback as _rf
        accounts = _rf.with_balances(accounts)
    except Exception:
        pass

    enabled = policy.get("enabled", True) is not False
    now = time.time()

    def tier(a: dict) -> tuple:
        """分层只按（是否冷却中，是否不健康）两个布尔量。

        旧实现把 cooldownUntil 的原始时间戳也塞进 tier：从未冷却/冷却已过期但残留旧时间戳的
        账号会落进不同层，`tiers[j][0] == tiers[i][0]` 的整层比较让策略排序（优先级/权重/轮询）
        在层间失效。时间戳只用于冷却层内部按到期先后排，不参与分层。
        """
        if not enabled:
            return (0, 0)
        cd = float(a.get("cooldownUntil") or 0) / 1000.0
        cool = 1 if cd > now else 0
        unhealthy = 0 if a.get("healthy") is not False else 1
        return (cool, unhealthy)

    tiers = [(tier(a), idx, a) for idx, a in enumerate(accounts)]
    tiers.sort(key=lambda t: (t[0], t[1]))
    out: list[dict] = []
    i = 0
    while i < len(tiers):
        j = i
        while j < len(tiers) and tiers[j][0] == tiers[i][0]:
            j += 1
        group = [t[2] for t in tiers[i:j]]
        if enabled and tiers[i][0][0] == 1:
            # 冷却中的账号按解冻时间先到先排，不再走策略比较
            group.sort(key=lambda a: float(a.get("cooldownUntil") or 0))
            out.extend(group)
            i = j
            continue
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
        # 以磁盘账号状态为底：多 worker（uvicorn --workers 2）与重启后只读内存会把计数从 0 重来，
        # 随后写回还会把别的 worker 的结果覆盖成更小的数字。
        prev_disk = {}
        try:
            disk = (_platform_state().get_platform() or {}).get("accountRotation")
            if isinstance(disk, dict) and isinstance(disk.get(key), dict):
                prev_disk = dict(disk[key])
        except Exception:
            prev_disk = {}
        rec = dict(prev_disk)
        rec.update(_RUNTIME_MEM.get(key) or {})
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
            ps = _platform_state()

            def mutate(d: dict):
                box = d.get("accountRotation")
                if not isinstance(box, dict):
                    box = {}
                    d["accountRotation"] = box
                prev = box.get(key) if isinstance(box.get(key), dict) else {}
                merged = dict(prev)
                merged.update(rec)
                # 计数在最新磁盘值上增量，避免两 worker 互相覆盖
                if ok:
                    merged["successCount"] = int(prev.get("successCount") or 0) + 1
                    merged["consecutiveFailures"] = 0
                else:
                    merged["failureCount"] = int(prev.get("failureCount") or 0) + 1
                    merged["consecutiveFailures"] = int(prev.get("consecutiveFailures") or 0) + 1
                    merged["lastError"] = str(error or "")[:300]
                box[key] = merged
                _RUNTIME_MEM[key] = dict(merged)
                return merged

            ps.update_platform(mutate)
        except Exception:
            pass
    except Exception:
        pass


def _hook_record_rotation(acc: dict, ok: bool, error: str = "") -> None:
    """注册给核心的选号结果记录：计数 + 连续失败达到阈值时按策略冷却账号。"""
    record_rotation(acc, ok, error)
    if ok:
        return
    try:
        data = _platform_state().get_platform() or {}
        policy = resolve_rotation_policy(data, None)
        rec = runtime_state_map(data).get(_rt_key(acc)) or {}
        threshold = max(1, int(policy.get("failureThreshold") or 3))
        if policy.get("enabled", True) is not False and int(rec.get("consecutiveFailures") or 0) >= threshold:
            aid = str(acc.get("id") or acc.get("accountId") or "")
            if aid:
                from app import gateway as _gw
                # 必须在账号行写 cooldownUntil：网关/排序读的是账号行，单写内存冷却表不会
                # 影响选号（此前阈值冷却实际不生效的直接原因）。
                until_ms = int(time.time() * 1000) + max(1, int(policy.get("cooldownMs") or 1800000))
                _gw._mark_account_cooldown(acc, until_ms, "failure")
    except Exception:
        pass


# ---------- 路由（与原核心路由同路径，前端无需改动；管理员鉴权在处理器内） ----------
def _require_admin(request):
    from app.api_deps import _require_admin as _ra
    _, err = _ra(request)
    return err


async def _api_account_rotation_get(request):
    err = _require_admin(request)
    if err:
        return err
    data = _platform_state().get_platform() or {}
    return {
        "settings": _rotation_settings(data),
        "state": _rotation_state(data),
        "profiles": data.get("rotationProfiles") or [],
        "customStrategies": data.get("customStrategies") or [],
        "priorityFields": ROTATION_PRIORITY_FIELDS,
    }


async def _api_account_rotation_patch(request):
    err = _require_admin(request)
    if err:
        return err
    from app.api_deps import _body
    body = await _body(request)
    if not isinstance(body, dict):
        body = {}
    field_map = {
        "strategy": "accountRotationStrategy",
        "enabled": "accountRotationEnabled",
        "priorityLevels": "accountRotationPriorityLevels",
        "cooldownMs": "accountRotationCooldownMs",
        "failureThreshold": "accountRotationFailureThreshold",
    }
    patch = {dst: body[src] for src, dst in field_map.items() if src in body}

    def mutate(d: dict):
        st = d.get("settings")
        if not isinstance(st, dict):
            st = {}
            d["settings"] = st
        st.update(patch)
        return True

    _platform_state().update_platform(mutate)
    return {"ok": True, "settings": _rotation_settings(_platform_state().get_platform() or {})}


async def _api_account_rotation_reset(request):
    err = _require_admin(request)
    if err:
        return err
    from app import gateway as _gateway
    cleared = _gateway.reset_cooldowns(None)

    def mutate(d: dict):
        # 真正的运行态键是 accountRotation（旧代码清的是 accountRuntime/accountRotationState 两个不存在的键，
        # 且没清插件内存 _RUNTIME_MEM，所以「重置冷却」后失败计数仍原样保留）。
        if isinstance(d.get("accountRotation"), dict):
            d["accountRotation"] = {}
        if isinstance(d.get("accountRuntime"), dict) and d.get("accountRuntime"):
            d["accountRuntime"] = {}
        if isinstance(d.get("accountRotationState"), dict) and d.get("accountRotationState"):
            d["accountRotationState"] = {}
        for row in d.get("accounts") or []:
            if isinstance(row, dict):
                row.pop("cooldownUntil", None)
                row.pop("cooldownReason", None)
        return True

    _platform_state().update_platform(mutate)
    _RUNTIME_MEM.clear()
    _LAST_WRITE.clear()
    try:
        from app import availability as _av
        _av.reset_all()
    except Exception:
        pass
    return {"ok": True, "cleared": cleared}


async def _api_account_rotation_reset_one(request):
    err = _require_admin(request)
    if err:
        return err
    from app.api_deps import _err
    ps = _platform_state()
    data = ps.get_platform() or {}
    aid = str((request.path_params or {}).get("account_id") or "")
    acc = None
    for row in data.get("accounts") or []:
        if str(row.get("id") or row.get("accountId") or "") == aid or (
                row.get("accountId") and str(row.get("accountId")) == aid):
            acc = row
            break
    if not acc:
        return _err("账号不存在", 404)
    from app import gateway as _gateway
    rid = str(acc.get("id") or aid)
    cleared = _gateway.reset_cooldowns(rid)
    key = _rt_key(acc)
    _RUNTIME_MEM.pop(key, None)
    _LAST_WRITE.pop(key, None)

    def mutate(d: dict):
        box = d.get("accountRotation")
        if isinstance(box, dict):
            box.pop(key, None)
        for row in d.get("accounts") or []:
            if not isinstance(row, dict):
                continue
            if str(row.get("id") or row.get("accountId") or "") == rid or str(row.get("accountId") or "") == aid:
                row.pop("cooldownUntil", None)
                row.pop("cooldownReason", None)
                break
        return True

    _platform_state().update_platform(mutate)
    try:
        from app import availability as _av
        box = _av.availability_map()
        for k, rec in list(box.items()):
            if not isinstance(rec, dict):
                continue
            if str(rec.get("accountId") or "") in (rid, aid):
                _av.clear_key(k)
    except Exception:
        pass
    return {"ok": True, "cleared": cleared, "account": acc.get("id")}


async def _api_rotation_profiles(request):
    err = _require_admin(request)
    if err:
        return err
    data = _platform_state().get_platform() or {}
    profiles = data.get("rotationProfiles") or []
    return {"profiles": profiles, "data": profiles, "activeId": data.get("activeRotationProfileId") or ""}


async def _api_rotation_strategies(request):
    err = _require_admin(request)
    if err:
        return err
    strategies = _platform_state().get_platform().get("customStrategies") or []
    return {"strategies": strategies, "data": strategies}


def _api_plugin_info(request):
    """插件自述（契约要求：GET /api/plugins/<id> 返回 ok + plugin 字段）。"""
    return {
        "ok": True,
        "plugin": "account-rotation",
        "strategies": list(STRATEGY_IDS),
        "priorityFields": len(ROTATION_PRIORITY_FIELDS),
        "engine": "plugin",
        "fallback": "highest_balance_first",
    }


def on_load(ctx):
    from app import rotation_hub
    register_route = _get(ctx, "register_route")
    if callable(register_route):
        register_route("GET", "/api/plugins/account-rotation", _api_plugin_info)
        register_route("GET", "/api/platform/account-rotation", _api_account_rotation_get)
        register_route("GET", "/v1/api/platform/account-rotation", _api_account_rotation_get)
        register_route("PATCH", "/api/platform/account-rotation", _api_account_rotation_patch)
        register_route("PATCH", "/v1/api/platform/account-rotation", _api_account_rotation_patch)
        register_route("POST", "/api/platform/account-rotation/reset", _api_account_rotation_reset)
        register_route("POST", "/v1/api/platform/account-rotation/reset", _api_account_rotation_reset)
        register_route("POST", "/api/platform/accounts/{account_id}/rotation/reset", _api_account_rotation_reset_one)
        register_route("POST", "/v1/api/platform/accounts/{account_id}/rotation/reset", _api_account_rotation_reset_one)
        register_route("GET", "/api/platform/rotation-profiles", _api_rotation_profiles)
        register_route("GET", "/v1/api/platform/rotation-profiles", _api_rotation_profiles)
        register_route("GET", "/api/platform/rotation-strategies", _api_rotation_strategies)
        register_route("GET", "/v1/api/platform/rotation-strategies", _api_rotation_strategies)
    # 兜底：把策略排序与选号记录注册进核心扩展点；插件停用/失败时核心自动回退「积分最多优先」
    rotation_hub.register("account-rotation", {
        "order_accounts": order_accounts,
        "record_rotation": _hook_record_rotation,
        "resolve_rotation_policy": resolve_rotation_policy,
        "runtime_state_map": runtime_state_map,
    })
    return {
        "ok": True,
        "plugin": "account-rotation",
        "strategies": list(STRATEGY_IDS),
        "priorityFields": len(ROTATION_PRIORITY_FIELDS),
    }


plugin = {
    "id": "account-rotation",
    "name": "账号轮换策略插件",
    "version": "1.0.0",
    "apiVersion": 1,
    "description": "账号轮换策略（多级优先级/权重/轮询/最久未用/自定义策略）、冷却阈值与轮换运行态；停用后核心回退「同模型积分最多账号优先」",
    "capabilities": ["rotation", "accounts", "strategies"],
    "on_load": on_load,
}
