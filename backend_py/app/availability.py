"""账号可用性列表（可用 / 不可用）：
- 粒度：账号+模型（key = platform:accountId:modelKey），鉴权失效为账号级（modelKey="*"）。
- 不可用原因：rate_limit（429 限流等待）、auth（401 鉴权拒绝，不自动重试）、
  balance（余额/积分不足，仅对收费模型生效，免费模型不受影响）、muted（平台禁言）、transient（临时失败）。
- 状态写入 platform.json 的 accountAvailability，跨 worker 共享；后台探测与成功请求负责恢复。
"""
from __future__ import annotations

import time

from .platform_state import get_platform, update_platform

REASON_FREE_UNSUPPORTED = ("rate_limit", "transient")

# 恢复时间默认值（毫秒）
DEFAULT_BALANCE_MS = 30 * 60 * 1000
DEFAULT_TRANSIENT_MS = 60 * 1000


def _norm_plat(platform) -> str:
    return str(platform or "").strip().lower()


def _aid(acc: dict) -> str:
    return str(acc.get("id") or acc.get("accountId") or "")


def make_key(acc: dict, model_id: str | None, scope: str = "model") -> str:
    plat = _norm_plat(acc.get("platform"))
    aid = _aid(acc)
    if scope == "account":
        return f"{plat}:{aid}:*"
    mk = str(model_id or "").strip().lower() or "*"
    return f"{plat}:{aid}:{mk}"


def _now_ms() -> int:
    return int(time.time() * 1000)


def availability_map(data: dict | None = None) -> dict:
    data = data if isinstance(data, dict) else get_platform()
    box = data.get("accountAvailability")
    return box if isinstance(box, dict) else {}


def list_rows(data: dict | None = None) -> list[dict]:
    """不可用列表（只返回仍在生效或需要人工处理的记录）。"""
    now = _now_ms()
    out = []
    for key, rec in availability_map(data).items():
        if not isinstance(rec, dict):
            continue
        until = int(rec.get("recoverAtMs") or 0)
        reason = str(rec.get("reason") or "")
        if until and until <= now and reason != "auth":
            continue
        row = dict(rec)
        row["key"] = key
        row["remainingMs"] = max(0, until - now) if until else None
        out.append(row)
    out.sort(key=lambda x: (x.get("platform") or "", x.get("accountId") or "", x.get("modelKey") or ""))
    return out


def blocked(data: dict, acc: dict, model_id: str, is_free: bool = False) -> dict | None:
    """该账号在该模型上是否处于不可用状态；返回不可用记录或 None。"""
    amap = availability_map(data)
    now = _now_ms()
    for key in (make_key(acc, model_id), make_key(acc, None, "account")):
        rec = amap.get(key)
        if not isinstance(rec, dict):
            continue
        reason = str(rec.get("reason") or "")
        if reason == "balance" and is_free:
            continue
        until = int(rec.get("recoverAtMs") or 0)
        if reason == "auth":
            return rec
        if until == 0 or until > now:
            return rec
    return None


def mark_unavailable(acc: dict, model_id: str | None, reason: str, error: str = "",
                     recover_at_ms: int | None = None, scope: str = "model",
                     extra: dict | None = None) -> dict | None:
    """把账号（+模型）写入不可用列表；返回记录。recover_at_ms=0 表示不自动恢复（401）。"""
    try:
        key = make_key(acc, model_id, scope)
        now = _now_ms()
        rec_base = {
            "platform": acc.get("platform") or "", "accountId": _aid(acc),
            "account": acc.get("account") or acc.get("accountIdText") or acc.get("accountId") or "",
            "modelId": model_id or "", "modelKey": "*" if scope == "account" else str(model_id or "").lower(),
            "reason": reason, "error": str(error or "")[:300],
            "unavailableAtMs": now,
            "recoverAtMs": int(recover_at_ms) if recover_at_ms is not None else 0,
        }
        if extra:
            rec_base.update(extra)

        def mutate(d: dict) -> dict:
            box = d.get("accountAvailability")
            if not isinstance(box, dict):
                box = {}
                d["accountAvailability"] = box
            prev = box.get(key) if isinstance(box.get(key), dict) else {}
            rec = dict(prev)
            rec.update(rec_base)
            rec["failCount"] = int(prev.get("failCount") or 0) + 1
            box[key] = rec
            return rec

        return update_platform(mutate)
    except Exception:
        return None


def clear(acc: dict, model_id: str | None = None) -> int:
    """请求成功/探测恢复：清除该账号该模型（及账号级临时记录）的不可用记录。"""
    try:
        keys = [make_key(acc, model_id), make_key(acc, None, "account")]
        removed = [0]

        def mutate(d: dict) -> int:
            box = d.get("accountAvailability")
            if not isinstance(box, dict):
                return 0
            n = 0
            for k in keys:
                rec = box.get(k)
                if isinstance(rec, dict):
                    reason = str(rec.get("reason") or "")
                    if k.endswith(":*") and reason == "auth":
                        continue
                    box.pop(k, None)
                    n += 1
            if n:
                removed[0] = n
            return n

        update_platform(mutate)
        return removed[0]
    except Exception:
        return 0


def recoverable_rows(data: dict | None = None) -> list[dict]:
    """可被后台探测尝试恢复的记录（限流/余额/临时/禁言到期，及可探测的 401）。"""
    now = _now_ms()
    out = []
    for key, rec in availability_map(data).items():
        if not isinstance(rec, dict):
            continue
        reason = str(rec.get("reason") or "")
        until = int(rec.get("recoverAtMs") or 0)
        if reason == "auth":
            out.append(dict(rec, key=key))
        elif until and until <= now:
            out.append(dict(rec, key=key))
    return out


def clear_key(key: str) -> bool:
    removed = [False]

    def mutate(d: dict) -> bool:
        box = d.get("accountAvailability")
        if isinstance(box, dict) and key in box:
            box.pop(key, None)
            removed[0] = True
        return removed[0]

    try:
        update_platform(mutate)
    except Exception:
        pass
    return removed[0]


def clear_on_success(acc: dict, model_id: str | None = None) -> int:
    """请求成功：清除该账号该模型的不可用记录（账号级 auth 记录仅在探测通过后清除）。"""
    try:
        keys = [make_key(acc, model_id), make_key(acc, None, "account")]
        removed = [0]

        def mutate(d: dict) -> int:
            box = d.get("accountAvailability")
            if not isinstance(box, dict):
                return 0
            n = 0
            for k in keys:
                rec = box.get(k)
                if isinstance(rec, dict) and str(rec.get("reason") or "") != "auth":
                    box.pop(k, None)
                    n += 1
            if n:
                removed[0] = n
            return n

        update_platform(mutate)
        return removed[0]
    except Exception:
        return 0


def on_probe_ok(acc: dict) -> int:
    """账号探测通过：清除账号级 auth 记录与已到期记录；限流/余额由到期或请求成功恢复。"""
    try:
        key_acct = make_key(acc, None, "account")
        now = _now_ms()
        removed = [0]

        def mutate(d: dict) -> int:
            box = d.get("accountAvailability")
            if not isinstance(box, dict):
                return 0
            n = 0
            rec = box.get(key_acct)
            if isinstance(rec, dict):
                box.pop(key_acct, None)
                n += 1
            for k in list(box.keys()):
                r = box.get(k)
                if not isinstance(r, dict):
                    continue
                if str(r.get("accountId") or "") != _aid(acc):
                    continue
                if str(r.get("platform") or "").lower() != _norm_plat(acc.get("platform")):
                    continue
                until = int(r.get("recoverAtMs") or 0)
                if until and until <= now and str(r.get("reason") or "") != "auth":
                    box.pop(k, None)
                    n += 1
            if n:
                removed[0] = n
            return n

        update_platform(mutate)
        return removed[0]
    except Exception:
        return 0


def prune_expired() -> int:
    try:
        now = _now_ms()
        removed = [0]

        def mutate(d: dict) -> int:
            box = d.get("accountAvailability")
            if not isinstance(box, dict):
                return 0
            n = 0
            for k in list(box.keys()):
                r = box.get(k)
                if not isinstance(r, dict):
                    continue
                until = int(r.get("recoverAtMs") or 0)
                if until and until <= now and str(r.get("reason") or "") != "auth":
                    box.pop(k, None)
                    n += 1
            if n:
                removed[0] = n
            return n

        update_platform(mutate)
        return removed[0]
    except Exception:
        return 0


def reset_all() -> int:
    n = [0]

    def mutate(d: dict) -> int:
        box = d.get("accountAvailability")
        n[0] = len(box) if isinstance(box, dict) else 0
        d["accountAvailability"] = {}
        return n[0]

    try:
        update_platform(mutate)
    except Exception:
        pass
    return n[0]


def classify_failure(msg: str) -> str:
    """把上游失败归类：rate_limit / auth / balance / muted / transient。"""
    text = str(msg or "")
    lower = text.lower()
    # 先判限流：Trae 4011 / access_rejected 带 401/403 但属限流
    if ("4011" in text or "access_rejected" in lower or "429" in text
            or "频率" in text or "限流" in text or "rate limit" in lower
            or "too many requests" in lower or "ratelimit" in lower):
        return "rate_limit"
    if "禁言" in text or "muted" in lower:
        return "muted"
    if ("402" in text or "insufficient_balance" in lower or "insufficient balance" in lower
            or "1008" in text or "额度不足" in text or "余额不足" in text):
        return "balance"
    if ("401" in text or "403" in text or "unauthorized" in lower or "invalid token" in lower
            or "invalid access token" in lower or "invalid_grant" in lower or "invalid api key" in lower
            or "authentication failed" in lower or "凭据失效" in text or "登录失效" in text
            or "未登录" in text or "please login" in lower or "forbidden" in lower):
        return "auth"
    return "transient"


def auth_is_account_scope(msg: str) -> bool:
    """401 鉴权是否账号级（凭据失效）；仅模型权限/套餐受限则按账号+模型粒度。"""
    lower = str(msg or "").lower()
    return any(k in lower for k in ("invalid token", "invalid access token", "unauthorized",
                                   "invalid_grant", "invalid api key", "authentication failed",
                                   "token 已失效", "登录失效", "凭据失效", "未登录", "please login"))
