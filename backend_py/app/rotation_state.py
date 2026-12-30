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

