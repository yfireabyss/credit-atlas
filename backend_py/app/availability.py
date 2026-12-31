"""账号可用性列表（可用 / 不可用）：
- 粒度：账号+模型（key = platform:accountId:modelKey）；账号整体失效/没积分为账号级（modelKey="*"）。
- 不可用原因：rate_limit（429 限流，只影响该账号该模型）、
  auth（401：只有凭据级失效才是账号级；单个模型的 401 只影响该模型）、
  balance（账号整体额度/积分用尽：账号级，除免费模型外全部不可用）、
  muted（平台禁言：账号级）、transient（临时失败：账号+模型）。
- 状态写入 platform.json 的 accountAvailability，跨 worker 共享；后台探测与成功请求负责恢复。
- 后台巡检（modelProbeIntervalMs）最长 5 分钟一轮，可用/不可用列表随之刷新。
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
        if until and until <= now:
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
        # recoverAtMs == 0 才是「不自动恢复」（账号级 401 凭据失效）；
        # 模型级 auth 记录带 recoverAtMs（如单模型 403 只冻结该模型），到期后自动放行。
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


def account_model_rows(data: dict | None, platform: str, account_id: str) -> list[dict]:
    """某个账号下的「模型级」不可用记录（modelKey != "*"）。账号级记录不在此列。"""
    out = []
    pkey = _norm_plat(platform)
    aid = str(account_id or "")
    for key, rec in availability_map(data).items():
        if not isinstance(rec, dict):
            continue
        if _norm_plat(rec.get("platform")) != pkey:
            continue
        if str(rec.get("accountId") or "") != aid:
            continue
        mk = str(rec.get("modelKey") or "")
        if not mk or mk == "*":
            continue
        out.append({"key": key, "modelId": rec.get("modelId") or mk, "modelKey": mk,
                    "reason": rec.get("reason") or "", "error": rec.get("error") or "",
                    "recoverAtMs": int(rec.get("recoverAtMs") or 0)})
    return out


def clear_model(acc: dict, model_id: str) -> int:
    """只清除该账号该模型的不可用记录（不动账号级记录）。"""
    try:
        key = make_key(acc, model_id)
        removed = [0]

        def mutate(d: dict) -> int:
            box = d.get("accountAvailability")
            if not isinstance(box, dict):
                return 0
            rec = box.get(key)
            if isinstance(rec, dict):
                box.pop(key, None)
                removed[0] = 1
            return removed[0]

        update_platform(mutate)
        return removed[0]
    except Exception:
        return 0


def update_model(acc: dict, model_id: str, reason: str, error: str = "",
                 recover_at_ms: int | None = None) -> None:
    """模型级不可用记录的续期/改因（探测后仍不可用时用）。"""
    try:
        mark_unavailable(acc, model_id, reason, error, recover_at_ms, scope="model")
    except Exception:
        pass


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


def clear_on_success(acc: dict, model_id: str | None = None, is_free: bool = False) -> int:
    """请求成功：清除该账号该模型的不可用记录。

    - 账号级 auth 记录仅在探测通过后清除；
    - 账号级 balance（整体没积分）记录：免费模型成功不得清除（免费额度与付费余额互不影响），
      只有收费模型成功才说明积分已恢复。
    """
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
                if not isinstance(rec, dict):
                    continue
                reason = str(rec.get("reason") or "")
                if reason == "auth":
                    continue
                if reason == "balance" and is_free:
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


def clear_in_snapshot(data: dict, acc: dict) -> int:
    """在**给定的 platform 快照**里清除该账号的账号级不可用记录（探活通过时调用）。

    与 {@link on_probe_ok} 的区别：这里不落盘，只改内存里的那份快照。

    为什么需要它：调用方（探活接口 / 授权完成后的探测）拿到的是一份 platform.json
    快照，探测成功后若用 update_platform 原子清记录，随后的 save_platform(data)
    又会把**旧快照整份写回**，auth 记录当场复活——账号明明探活 200，却仍被
    blocked() 按 auth 永久挡在轮换外。清理与账号行写必须落在同一份快照上。
    """
    try:
        box = data.get("accountAvailability")
        if not isinstance(box, dict):
            return 0
        key_acct = make_key(acc, None, "account")
        now = _now_ms()
        n = 0
        rec = box.get(key_acct)
        if isinstance(rec, dict):
            # 与 on_probe_ok 同口径：chat 来源的失效记录不由计费探活清除。
            if str(rec.get("source") or "") != "chat":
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
        return n
    except Exception:
        return 0


def clear_chat_auth_on_reauth(acc: dict) -> int:
    """重新授权成功后清掉该账号 **chat 来源** 的账号级失效记录。

    新令牌是一次新机会：上游若只是把这枚旧令牌标了风控，换新令牌后应当重新参与轮换；
    若新令牌也立刻被拒，chat 路径会再写一条新的 chat 来源记录（failCount 继续累加）。
    """
    try:
        key_acct = make_key(acc, None, "account")
        removed = [0]

        def mutate(d: dict) -> int:
            box = d.get("accountAvailability")
            if not isinstance(box, dict):
                return 0
            rec = box.get(key_acct)
            if isinstance(rec, dict) and str(rec.get("source") or "") == "chat":
                box.pop(key_acct, None)
                removed[0] = 1
            return removed[0]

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
                # **只清非 chat 来源的失效记录**：billing 探活 200 只能证明计费端点认这枚令牌，
                # 不能证明对话通道可用。上游对「计费能用、对话被拒」的令牌（风控标记）也返回 200
                # —— 2026-12-30 晚 0795 就是被 billing 探活「探活通过」后又放回轮换，随即 402/503。
                # chat 来源的记录要等重新授权（新令牌给新机会）才清。
                if str(rec.get("source") or "") != "chat":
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


def has_model_gate_code(msg: str) -> bool:
    """模型级门禁码（套餐未覆盖 1005 / 模型不可用 4023 / 该路由不支持 4001）。

    这类错误只说明「这个账号不能用这个模型」，与账号本身是否健康、是否有积分无关：
    只把该账号该模型记入不可用清单，绝不能把整个账号踢出轮换。
    """
    import re as _re
    text = str(msg or "")
    if _re.search(r"(?:Trae\s+)?code\s*[:=]?\s*(1005|4023|4001)\b", text, _re.I):
        return True
    if _re.search(r'["\']code["\']\s*:\s*(1005|4023|4001)\b', text):
        return True
    if "model config not found" in text or "is unavailable for current mode" in text:
        return True
    if "requires a paid plan for this model" in text or "plan does not cover it" in text:
        return True
    return False


def classify_failure(msg: str) -> str:
    """把上游失败归类：rate_limit / auth / balance / muted / transient / model_gate。

    粒度规则（用户硬要求）：
    - 只有上游明确说「账号积分/余额用尽」才把整个账号记入不可用清单（balance → 账号级）；
    - 其余任何错误（单模型额度用尽、限流、模型门禁、临时失败）都只影响「该账号+该模型」；
    - 账号被上游封控（WorkBuddy 11140）属于账号级。
    """
    text = str(msg or "")
    lower = text.lower()
    # 1) 模型级门禁（1005 套餐不覆盖 / 4023 模型不可用 / 4001 路由不支持）：
    #    必须最先判，否则 402 会被下面的 balance 关键词吞掉，把整个账号踢出轮换。
    if has_model_gate_code(text):
        return "model_gate"
    # 2) WorkBuddy 账号级风控：HTTP 403 + code=11140 + 「账号存在异常行为，已被限制使用」。
    if is_account_restricted(text):
        return "auth"
    # 3) 账号整体没积分（余额不足 / 积分用尽）→ 账号级 balance。
    #    至少要有明确的余额/积分语义；不能光凭 HTTP 402 就判（Trae 1005 也返回 402）。
    if ("insufficient_balance" in lower or "insufficient balance" in lower
            or "insufficient_quota" in lower
            or "余额不足" in text or "额度不足" in text or "积分不足" in text
            or "积分已用尽" in text or "余额已用尽" in text
            or "insufficient credit" in lower
            or '"code":14018' in text or '"code": 14018' in text or "购买加量包" in text
            or "1008" in text):
        return "balance"
    # 4) 免费模型的口径「额度已用尽」＝该模型今日额度用完（模型级），不是账号没积分。
    if "额度已用尽" in text or "额度用尽" in text:
        return "rate_limit"
    # 5) 端点级拒绝 access_rejected [U002]：请求级问题，不冻结、不写不可用。
    if "access_rejected" in lower:
        return "transient"
    # 6) 频率限制（429 / 6004 / 4011）。
    if ("4011" in text or "429" in text or "频率" in text or "限流" in text
            or "rate limit" in lower or "too many requests" in lower or "ratelimit" in lower):
        return "rate_limit"
    # 7) 平台禁言（账号级处罚）。
    if "禁言" in text or "muted" in lower:
        return "muted"
    # 8) 凭据失效（401 / invalid token / invalid_token / 1001）。
    if ("401" in text or "403" in text or "unauthorized" in lower or "invalid token" in lower
            or "invalid_token" in lower or "invalid access token" in lower or "invalid_grant" in lower
            or "invalid api key" in lower or "authentication failed" in lower
            or "凭据失效" in text or "登录失效" in text or "未登录" in text
            or "please login" in lower or "forbidden" in lower or "code=1001" in lower
            or "not able to authenticate" in lower):
        return "auth"
    return "transient"


def auth_is_account_scope(msg: str) -> bool:
    """401 鉴权是否账号级（凭据失效）；仅模型权限/套餐受限则按账号+模型粒度。"""
    if is_account_restricted(msg):
        return True
    lower = str(msg or "").lower()
    # 网关层 401 HTML（APISIX/openresty「401 Authorization Required」）：凭据/会话被上游整体拒绝，
    # 属于账号级失效，不是某个模型的权限问题。
    if "401 authorization required" in lower or (
            "<html" in lower and ("401" in lower or "authorization required" in lower)):
        return True
    return any(k in lower for k in ("invalid token", "invalid_token", "invalid access token",
                                   "unauthorized", "invalid_grant", "invalid api key",
                                   "authentication failed", "not able to authenticate",
                                   "code=1001", "token 已失效", "登录失效", "凭据失效", "未登录",
                                   "please login"))


_RESTRICTED_MARKERS = ("账号存在异常行为", "帳號存在異常行為", "restricted due to unusual activity")


def is_account_restricted(msg: str) -> bool:
    """WorkBuddy 11140 账号限制（DSH 原生 account_restricted 同口径）。

    必须同时有 code=11140 与明确的限制文案；单独的 request illegal 是内容风控
    （policy_reject），不能据此把账号判死。
    """
    import re as _re
    text = str(msg or "")
    if not _re.search(r'(?:["\']?code["\']?\s*[:=]\s*)11140\b', text):
        return False
    low = text.lower()
    return any(m.lower() in low for m in _RESTRICTED_MARKERS)


# ---------- 账号-模型冻结 / 免费配额窗口只读视图（原 rotation_state 的基础状态辅助） ----------
def freeze_map(data: dict | None = None) -> dict:
    data = data or get_platform()
    fm = data.get("accountModelFreeze")
    return fm if isinstance(fm, dict) else {}


def freeze_list(data: dict, active_only: bool = False) -> list[dict]:
    now = int(time.time() * 1000)
    out = []
    for key, rec in freeze_map(data).items():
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


def free_quota_list(data: dict) -> list[dict]:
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
