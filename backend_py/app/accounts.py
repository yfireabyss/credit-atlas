"""账号服务（核心统一收口）：账号身份键、查找、去重/合并、账号行定位。

「同类任务用同一个模块执行」：所有与「账号身份与查找」相关的逻辑都只在这里实现一次，
api.py / gateway.py / checkins.py / keepalive.py 等都调用本模块，不再各自写一份。
"""
from __future__ import annotations

import json
import os
import re
import time

from .config import settings
from .platform_state import get_platform, save_platform
from . import provider_hub


def find_account(data: dict, aid: str) -> dict | None:
    """按 id / accountId 找账号行。"""
    for a in data.get("accounts") or []:
        if str(a.get("id")) == str(aid) or str(a.get("accountId")) == str(aid):
            return a
    return None


def find_account_by_any(data: dict, *keys: str) -> dict | None:
    """按任意标识（id / accountId / account / nickname / uid…）找账号行。"""
    cand = {str(k) for k in keys if k}
    if not cand:
        return None
    for a in data.get("accounts") or []:
        for f in ("id", "accountId", "account", "uid", "userId", "nickname", "accountName"):
            if str(a.get(f) or "") in cand:
                return a
    return None


def account_identity_keys(acc: dict) -> set[str]:
    """账号的稳定身份键集合：同一平台内任一键相同即视为同一账号。

    通用键 + 插件 `identity_keys(acc)` 钩子补充的平台专有键（WorkBuddy uid、
    Trae userId、MiniMax 手机号等）。
    """
    src = acc if isinstance(acc, dict) else {}
    keys: set[str] = set()
    for k in ("accountId", "id", "credentialPhone", "phone", "upstreamId"):
        v = str(src.get(k) or "").strip()
        if v and v.lower() not in ("unknown", "none", "null"):
            keys.add(v)
    acct = str(src.get("account") or "").strip()
    if re.fullmatch(r"1\d{10}", acct):
        keys.add(acct)
    # 手机号是跨 UID 的稳定身份锚点：平台迁移/重新授权换了 UID 时，靠 phone-map 解析出的手机号
    # 仍能把新旧两条账号归并成同一身份（Trae UIDFusion 迁移就是这种情况）。
    try:
        phone = _account_phone(src, _load_phone_map())
        if phone:
            keys.add(phone)
    except Exception:
        pass
    plat = str(src.get("platform") or "").strip().lower()
    hook = provider_hub.get(plat)
    if hook and callable(hook.get("identity_keys")):
        try:
            for v in hook["identity_keys"](src) or []:
                v = str(v or "").strip()
                if v and v.lower() not in ("unknown", "none", "null"):
                    keys.add(v)
        except Exception as exc:
            try:
                from . import error_log as _el
                _el.error("identity_keys_failed", exc, component="accounts", origin="plugin",
                          plugin_id=plat, account=acct)
            except Exception:
                pass
    return keys


def find_duplicate_accounts(data: dict | None = None) -> list[dict]:
    """检测同平台重复账号；占位账号（present=False / account=unknown）不参与。"""
    data = data if data is not None else get_platform()
    groups: dict[tuple[str, str], list[dict]] = {}
    for acc in data.get("accounts") or []:
        if not isinstance(acc, dict) or acc.get("present") is False:
            continue
        plat = str(acc.get("platform") or "").strip()
        if not plat or str(acc.get("account") or "").strip().lower() == "unknown":
            continue
        for key in account_identity_keys(acc):
            groups.setdefault((plat.lower(), key), []).append(acc)
    seen: set[tuple] = set()
    out: list[dict] = []
    for (plat_l, key), rows in groups.items():
        if len(rows) < 2:
            continue
        ids = tuple(sorted(str(r.get("id") or "") for r in rows))
        if ids in seen:
            continue
        seen.add(ids)
        out.append({"platform": rows[0].get("platform"), "identityKey": key, "count": len(rows),
                    "accounts": [{"id": r.get("id"), "account": r.get("account"),
                                  "accountId": r.get("accountId"), "status": r.get("status"),
                                  "healthy": r.get("healthy"), "createdAt": r.get("createdAt")}
                                 for r in rows]})
    return out


def deduplicate_accounts(data: dict | None = None) -> dict:
    """合并同平台重复账号：保留「健康 → 信息全 → 最早创建」的一条。"""
    data = data if data is not None else get_platform()
    dups = find_duplicate_accounts(data)
    removed: list[dict] = []
    to_remove: set[str] = set()
    for group in dups:
        rows = [a for a in (data.get("accounts") or [])
                if a.get("id") in {x["id"] for x in group["accounts"]}]
        if len(rows) < 2:
            continue

        def rank(a):
            healthy = 1 if a.get("healthy") and a.get("status") == "active" else 0
            present = 1 if a.get("present") is not False else 0
            info = sum(1 for k in ("credentialPhone", "accountId", "device", "expiresAtMs") if a.get(k))
            return (healthy, present, info)

        rows.sort(key=rank, reverse=True)
        rows.sort(key=lambda a: str(a.get("createdAt") or ""))
        keeper = rows[0]
        for loser in rows[1:]:
            lid = str(loser.get("id") or "")
            if not lid or lid in to_remove:
                continue
            for k, v in loser.items():
                if k not in keeper or keeper.get(k) in (None, "", False):
                    keeper[k] = v
            to_remove.add(lid)
            removed.append({"id": lid, "platform": loser.get("platform"),
                            "account": loser.get("account"), "mergedInto": keeper.get("id")})
    if to_remove:
        data["accounts"] = [a for a in (data.get("accounts") or []) if str(a.get("id") or "") not in to_remove]
        save_platform(data)
        try:
            from . import gateway as _gw
            for rid in to_remove:
                _gw.reset_cooldowns(rid)
        except Exception:
            pass
    return {"ok": True, "duplicateGroups": len(dups), "removed": removed}


def grant_account_keys(acc: dict, platform: str = "") -> list[str]:
    """授权返回体 → 命中 platform.json 的账号行 id 列表（按 uid/nickname 等全字段）。"""
    src = acc if isinstance(acc, dict) else {}
    candidates = [str(src.get(k) or "") for k in
                  ("id", "accountId", "uid", "userId", "account", "nickname", "accountName")]
    candidates = [c for c in candidates if c]
    data = get_platform()
    hits: list[str] = []
    for a in data.get("accounts") or []:
        if not isinstance(a, dict):
            continue
        if platform and str(a.get("platform") or "").strip().lower() != str(platform).strip().lower():
            continue
        own = [str(a.get(k) or "") for k in ("id", "accountId", "account", "accountIdText")]
        if any(c in own for c in candidates):
            hits.append(str(a.get("id") or ""))
    return [h for h in hits if h]


def accounts_for_platform(data: dict, platform: str) -> list[dict]:
    """按平台筛账号（平台名大小写不敏感）——所有「按平台取账号池」的统一入口。"""
    want = str(platform or "").strip().lower()
    return [a for a in (data.get("accounts") or []) if str(a.get("platform") or "").strip().lower() == want]


def _load_phone_map() -> dict:
    """账号 → 手机号映射：DATA_DIR/archive/reference/phone-map.json（旧路径 data/phone-map.json 兼容读）。"""
    try:
        from . import data_paths
        with open(data_paths.resolve("phone-map.json"), encoding="utf-8") as f:
            doc = json.load(f)
        return doc if isinstance(doc, dict) else {}
    except Exception:
        return {}


def _account_phone(acc: dict, pmap: dict) -> str:
    """旧 Node #phoneOf 口径：映射表 → 凭据自带手机号 → 11 位账号名本身。"""
    m = pmap.get(str(acc.get("platform") or "").lower()) or {}
    if isinstance(m, dict):
        if acc.get("accountId") and m.get(acc.get("accountId")):
            return str(m[acc["accountId"]])
        if acc.get("account") and m.get(acc.get("account")):
            return str(m[acc["account"]])
    if acc.get("credentialPhone"):
        return str(acc["credentialPhone"])
    acct = str(acc.get("account") or "")
    if re.fullmatch(r"\d{11}", acct):
        return acct
    return ""


def account_health(acc: dict, data: dict | None = None, now_ms: int | None = None) -> dict:
    """账号「健康度」的唯一计算处（前端只读结果）。

    **健康度回答的是账号本身是否被上游封控/失效，与「账号-模型不可用清单」是两回事**：
    - 模型级记录（某账号某个模型额度用尽/限流/模型门禁）不影响账号健康度，账号仍是健康的；
    - 账号级余额用尽（balance）只进不可用清单（整账号除免费模型外不可用），不改变健康度；
    - 只有账号本身被上游封控/失效才算不健康：凭据缺失、已停用、凭据过期、
      账号级凭据失效（401）、平台禁言/账号受限（muted/blocked）。

    轮换失败阈值冷却（cooldownReason=failure）只是调度层的临时让位，不是账号不健康：
    此时 `healthy` 仍为 True，但 `usable` 为 False（暂时不参与轮换）。

    返回 {"state": healthy|unprobed|invalid|expired|disabled|absent|unknown,
          "healthy": bool, "usable": bool, "reason": str}
    """
    now = int(now_ms if now_ms is not None else time.time() * 1000)
    if not isinstance(acc, dict):
        return {"state": "unknown", "healthy": False, "usable": False, "reason": ""}
    if acc.get("present") is False:
        return {"state": "absent", "healthy": False, "usable": False, "reason": "凭据缺失"}
    if acc.get("enabled", True) is False:
        return {"state": "disabled", "healthy": False, "usable": False, "reason": "已停用"}
    try:
        exp = int(acc.get("expiresAtMs") or 0)
    except Exception:
        exp = 0
    if exp and exp <= now:
        return {"state": "expired", "healthy": False, "usable": False, "reason": "凭据已过期"}
    # 账号级不可用记录（modelKey="*"）：只有账号级记录才影响健康度。
    # 模型级记录（该账号某个模型不可用）只影响那个模型的轮换，账号本身仍然健康。
    if isinstance(data, dict):
        try:
            from . import availability as _av
            box = data.get("accountAvailability")
            rec = box.get(_av.make_key(acc, None, "account")) if isinstance(box, dict) else None
            if isinstance(rec, dict):
                reason = str(rec.get("reason") or "")
                until = int(rec.get("recoverAtMs") or 0)
                # balance（积分用尽）是「不可用清单」的账号级条目，不是账号被上游封控：
                # 账号本身仍健康（凭据/权限都在），只是额度没了。健康度口径不含额度。
                if reason != "balance" and (until == 0 or until > now):
                    label = {"auth": "凭据或账号失效", "muted": "平台禁言",
                             "blocked": "账号受限"}.get(reason, reason or "不可用")
                    detail = str(rec.get("error") or "").strip()
                    return {"state": "invalid", "healthy": False, "usable": False,
                            "reason": label + (("：" + detail[:160]) if detail else "")}
        except Exception:
            pass
    # 账号级冷却：平台禁言（muted）属于被封控 → 不健康；轮换失败阈值冷却（failure）只是
    # 调度让位，账号本身健康。
    try:
        cd = int(acc.get("cooldownUntil") or 0)
    except Exception:
        cd = 0
    cd_reason = str(acc.get("cooldownReason") or "")
    if cd > now and cd_reason == "muted":
        return {"state": "invalid", "healthy": False, "usable": False,
                "reason": "平台禁言：" + str(acc.get("lastProbeError") or "")[:160]}
    status = str(acc.get("status") or "").strip().lower()
    if acc.get("healthy") is False or status in ("invalid", "expired", "disabled"):
        return {"state": "invalid", "healthy": False, "usable": False,
                "reason": str(acc.get("lastProbeError") or acc.get("lastError") or "账号状态异常")[:200]}
    if acc.get("healthy") is True:
        if not acc.get("lastProbeAt"):
            return {"state": "unprobed", "healthy": False, "usable": False, "reason": "尚未检测"}
        cooling = cd > now
        return {"state": "healthy", "healthy": True, "usable": not cooling,
                "reason": ("轮换冷却中" if cooling else "")}
    return {"state": "unknown", "healthy": False, "usable": False,
            "reason": str(acc.get("status") or "")}


def _decorate_accounts(accounts: list, data: dict | None = None) -> list:
    """为账号补充 phone / displayPhone / displayName，供前端账号显示与一键复制手机号使用。

    present=false 的占位记录（凭据缺失的旧行）不进接口返回，与旧 Node listAccounts 一致：
    它们留在 platform.json 里以便账号恢复后沿用配置，但不出现在界面统计与列表里。
    """
    pmap = _load_phone_map()
    if data is None:
        try:
            data = get_platform()
        except Exception:
            data = None
    now_ms = int(time.time() * 1000)
    out = []
    for a in accounts or []:
        if isinstance(a, dict) and a.get("present") is False:
            continue
        row = dict(a)
        phone = _account_phone(row, pmap)
        row["phone"] = phone
        row["displayPhone"] = phone
        row["displayName"] = phone or row.get("account") or row.get("accountId") or row.get("id") or ""
        h = account_health(row, data, now_ms)
        row["healthState"] = h["state"]
        row["accountHealthy"] = h["healthy"]   # 账号本身是否健康（稳态，不受轮换冷却影响）
        row["usable"] = h["usable"]            # 此刻能否参与轮换（含冷却让位）
        row["healthReason"] = h["reason"]
        out.append(row)
    return out
