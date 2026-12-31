"""模型网关转发核心：OpenAI/Anthropic 兼容、虚拟 Key 鉴权、账号轮换与日志记录。"""
from __future__ import annotations
import json, time, uuid, asyncio, os, queue, threading
from typing import Any
import httpx
from fastapi import Request
from fastapi.responses import JSONResponse, StreamingResponse
from .db import db
from .config import settings
from .platform_state import find_virtual_key, get_platform
from . import provider_hub

_ACCOUNT_COOLDOWN: dict[str, float] = {}
_ACCOUNT_COOLDOWN_UNTIL_FILE = None


def _platform_tag(platform: str) -> str:
    """平台模型 ID 后缀标签：优先取供应商插件注册的 tag，trae 兜底。"""
    p = str(platform or "")
    tag = provider_hub.tag_of(p, None)
    if tag:
        return str(tag)
    if p == "trae":
        return "trae"
    return p


def _cool_file():
    import os
    return os.path.join(settings.data_dir, "account-cooldown.json")


_COOL_MTIME = None


def _load_cool(_=None):
    # 冷却状态持久化，跨 worker 共享：文件变化时重新合并（避免重启后/另一 worker 写入后看不到）
    global _COOL_MTIME
    try:
        import os
        mtime = os.stat(_cool_file()).st_mtime_ns
    except Exception:
        mtime = None
    if _ACCOUNT_COOLDOWN and mtime == _COOL_MTIME:
        return
    try:
        raw = json.load(open(_cool_file(), encoding="utf-8"))
        if isinstance(raw, dict):
            now = time.time()
            for k, v in raw.items():
                if isinstance(v, (int, float)) and v > now:
                    _ACCOUNT_COOLDOWN[str(k)] = max(_ACCOUNT_COOLDOWN.get(str(k), 0.0), float(v))
    except Exception:
        pass
    _COOL_MTIME = mtime


def _save_cool():
    try:
        import os
        now = time.time()
        merged = {}
        try:
            raw = json.load(open(_cool_file(), encoding="utf-8"))
            if isinstance(raw, dict):
                for k, v in raw.items():
                    if isinstance(v, (int, float)) and v > now:
                        merged[str(k)] = max(merged.get(str(k), 0.0), float(v))
        except Exception:
            pass
        for k, v in _ACCOUNT_COOLDOWN.items():
            if v > now:
                merged[str(k)] = max(merged.get(str(k), 0.0), float(v))
        _ACCOUNT_COOLDOWN.clear()
        _ACCOUNT_COOLDOWN.update(merged)
        os.makedirs(settings.data_dir, exist_ok=True)
        json.dump(merged, open(_cool_file(), "w", encoding="utf-8"))
    except Exception:
        pass


def _cooling(acc_id: str) -> bool:
    _load_cool()
    return _ACCOUNT_COOLDOWN.get(str(acc_id), 0) > time.time()


def _mark_cooldown(acc_id: str, seconds: float) -> None:
    _load_cool()
    _ACCOUNT_COOLDOWN[str(acc_id)] = time.time() + seconds
    _save_cool()


def reset_cooldowns(account_id: str | None = None) -> int:
    """清除账号冷却（全部或指定账号），返回被清除的条数，并同步落盘。"""
    _load_cool()
    if account_id:
        keys = [k for k in list(_ACCOUNT_COOLDOWN.keys()) if k == str(account_id)]
    else:
        keys = list(_ACCOUNT_COOLDOWN.keys())
    for k in keys:
        _ACCOUNT_COOLDOWN.pop(k, None)
    try:
        import os
        raw = json.load(open(_cool_file(), encoding="utf-8"))
        disk = raw if isinstance(raw, dict) else {}
        for k in keys:
            disk.pop(str(k), None)
        os.makedirs(settings.data_dir, exist_ok=True)
        json.dump({k: v for k, v in disk.items() if isinstance(v, (int, float)) and v > time.time()},
                  open(_cool_file(), "w", encoding="utf-8"))
        global _COOL_MTIME
        try:
            _COOL_MTIME = os.stat(_cool_file()).st_mtime_ns
        except Exception:
            pass
    except Exception:
        _save_cool()
    return len(keys)


def _parse_reset_ms(message: str) -> float | None:
    """从上游 429 文案解析“重置于 2026-12-30 14:13:53 UTC+8”，对齐冷却时间。"""
    import re, datetime
    m = re.search(r"(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?", str(message or ""))
    if not m:
        return None
    try:
        y, mo, d, h, mi = (int(x) for x in m.groups()[:5])
        sec = int(m.group(6) or 0)
        # 上游显示 UTC+8
        dt = datetime.datetime(y, mo, d, h, mi, sec, tzinfo=datetime.timezone(datetime.timedelta(hours=8)))
        delta = dt.timestamp() - time.time()
        if 0 < delta < 7 * 86400:
            return min(delta + 30, 6 * 3600)
    except Exception:
        return None
    return None


def _exc_text(exc: BaseException) -> str:
    """异常转文本：空消息异常（如 httpx.ReadTimeout("")）用类名兜底，避免报错文案为空。"""
    text = str(exc).strip()
    return text or type(exc).__name__


def _is_context_too_large(msg: str) -> bool:
    """请求本身过长（插件端已按 Trae 1 MiB user_input 硬上限预检）：不该轮换账号，也不该冻账号。"""
    text = str(msg or "")
    return "TRAE_PROMPT_TOO_LARGE" in text or "context_length_exceeded" in text


def _is_rate_limit_body(msg: str) -> bool:
    """Trae 的 4011 / access_rejected 是限流（临时），不是鉴权失败。

    新网关会把 4011 配 HTTP 401/403 返回；若按 HTTP 状态判「凭据失效」，整个号池会被
    一次限流打成全 invalid。只要看到 4011 或 access_rejected，一律按限流处理。
    """
    import re
    text = str(msg or "")
    if re.search(r'"code"\s*:\s*4011\b', text) or re.search(r"\bcode\s*[:=]\s*'?4011'?\b", text, re.I):
        return True
    return "access_rejected" in text.lower()


def _is_endpoint_reject(msg: str) -> bool:
    """上游端点级拒绝（access_rejected [U002]）：请求级问题，不是账号/模型的额度或限流。

    这类错误冻结「账号+模型」30 分钟会把该模型在所有账号上一起打死（同一请求打遍全池，
    每个账号各记一次冻结），恢复要等 30 分钟——与上游约 1 分钟自愈的实际行为完全不符。
    """
    return "access_rejected" in str(msg or "").lower()


def _is_muted_body(msg: str) -> bool:
    """平台禁言（DeepSeek web 的 biz_code 5 / user is muted / is_muted）——不是限流也不是凭据失效。

    禁言是账号级处罚，解除前这个账号哪个模型都调不了；文案里带解除时间（mute_until）。
    """
    text = str(msg or "")
    low = text.lower()
    return "user is muted" in low or "\"is_muted\":1" in text.replace(" ", "") or "平台禁言" in text


def _cooldown_for(msg: str, default_429: float, default_other: float) -> float:
    if "429" in msg or "频率" in msg or "限流" in msg or _is_rate_limit_body(msg):
        parsed = _parse_reset_ms(msg)
        if parsed:
            return parsed
        return default_429
    if "401" in msg or "403" in msg or "invalid" in msg:
        return default_429
    return default_other


def _upstream_gate_code(msg: str) -> int | None:
    """识别上游「模型级门禁」——套餐未覆盖 / 模型在所选路由不可用 / 该路由不认这个模型名。

    这类错误与账号凭据、并发、限流无关：等待不会恢复，换一个健康账号往往也一样。
    返回原始错误码（1005 套餐门禁、4023 模型不可用/不存在、4001 路由不支持），无法识别返回 None。
    """
    import re
    text = str(msg or "")
    m = re.search(r'"code"\s*:\s*(1005|4023|4001)\b', text)
    if m:
        return int(m.group(1))
    if re.search(r'\bcode\s*[:=]\s*(1005|4023|4001)\b', text, re.I):
        return int(re.search(r'\bcode\s*[:=]\s*(1005|4023|4001)\b', text, re.I).group(1))
    if "model config not found" in text or "is unavailable for current mode" in text:
        return 4023
    if "requires a paid plan for this model" in text or "plan does not cover it" in text:
        return 1005
    return None


def _stream_timeout_ms() -> int:
    """上游读超时（空闲超时）：取平台设置 webUpstreamTimeoutMs，默认 300000（5 分钟），避免长思考被 45 秒掐断。"""
    try:
        v = int((get_platform().get("settings") or {}).get("webUpstreamTimeoutMs") or 0)
        if v > 0:
            return max(5000, min(900000, v))
    except Exception:
        pass
    return max(30000, int(settings.default_web_timeout_ms or 300000))


def _order_accounts(accounts: list[dict], data: dict | None = None, entry: dict | None = None) -> list[dict]:
    """可用账号排序：优先交给轮换插件（rotation_hub）的策略排序；

    插件缺失、被停用或抛错时走核心兜底 rotation_fallback：同模型候选里积分余额最多的账号优先。
    """
    data = data if isinstance(data, dict) else get_platform()
    try:
        from . import rotation_hub as _rh
        ordered = _rh.order_accounts(accounts, data, entry)
        if ordered is not None:
            return ordered
    except Exception:
        try:
            from . import error_log as _el
            _el.error("rotation_plugin_order_failed", None, component="gateway", origin="core")
        except Exception:
            pass
    from . import rotation_fallback as _rf
    return _rf.order_accounts(accounts, data, entry)




def _note_rotation(acc: dict, ok: bool, error: str = "", entry: dict | None = None) -> None:
    """记录一次选号结果（成功/失败）：交给轮换插件（计数 + 阈值冷却）；无插件时核心兜底不计数。

    只有「账号级」失败（凭据失效、积分用尽、禁言、账号受限）才计入连续失败；
    模型级失败（单模型限流、免费模型额度用尽、套餐门禁）不计入 —— 否则一个免费模型
    额度用完就会把账号整体冷却 30 分钟，其它模型也被一起拖下水（用户 2026-12-31 反馈）。
    """
    if not ok and not _failure_counts_for_account(error, entry):
        return
    try:
        from . import rotation_hub as _rh
        _rh.record_rotation(acc, ok, error)
    except Exception:
        pass


def _failure_counts_for_account(error: str, entry: dict | None = None) -> bool:
    """该失败是否算账号级（计入轮换连续失败阈值冷却）。模型级错误一律不算。"""
    try:
        from . import availability as _av
        kind = _av.classify_failure(error)
        if kind in ("rate_limit", "model_gate"):
            return False
        if kind == "balance" and _entry_is_free(entry):
            return False
        if kind == "transient":
            # 「模型当前暂不可用：服务额度或资源暂时耗尽」等模型级提示，不算账号失败
            if "服务额度或资源暂时耗尽" in str(error or "") or "模型「" in str(error or ""):
                return False
        return True
    except Exception:
        return True




def _note_unavailable(acc: dict, model_id: str, msg: str, entry: dict | None = None) -> None:
    """失败分类后写入不可用列表。

    - rate_limit（429 限流）：只写「账号+模型」，同一账号的其它模型不受影响；
    - balance（账号整体额度/积分用尽）：写账号级（modelKey="*"），除免费模型外全部不可用；
    - auth（401）：凭据级失效写账号级（不自动重试，等探测通过恢复）；单模型权限类 401 只写该模型；
    - muted/transient：账号+模型。
    """
    try:
        from . import availability as _av
        from .platform_state import get_platform as _gp
        kind = _av.classify_failure(msg)
        settings = (_gp() or {}).get("settings") or {}
        now_ms = int(time.time() * 1000)
        scope = "model"
        if kind == "model_gate":
            # 模型级门禁（套餐不覆盖 / 该模型对本账号不可用）：只影响该账号+该模型，
            # 账号本身仍健康、其它模型照常轮换。冻结 6 小时（不会自动变好，等套餐/目录变化）。
            scope = "model"
            recover_ms = now_ms + int(settings.get("modelGateCooldownMs") or 6 * 3600 * 1000)
        elif kind == "rate_limit":
            recover_ms = _parse_reset_simple(msg) or (now_ms + int(settings.get("accountModelCooldownMs") or 1800000))
        elif kind == "muted":
            scope = "account"
            recover_ms = _parse_reset_simple(msg) or (now_ms + int(settings.get("accountRotationCooldownMs") or 1800000))
        elif kind == "balance":
            if _entry_is_free(entry):
                # 免费模型的额度用尽只影响「该账号+该模型」，绝不能写成账号级 balance
                # 把整个账号（其它模型/其它账号轮换）一起踢出可用列表。
                kind = "rate_limit"
                scope = "model"
                recover_ms = _free_quota_recover_ms(msg, now_ms)
            else:
                scope = "account"
                recover_ms = now_ms + int(settings.get("accountModelCooldownMs") or 1800000)
        elif kind == "auth":
            if _av.auth_is_account_scope(msg):
                scope, recover_ms = "account", 0
            else:
                recover_ms = now_ms + int(settings.get("accountModelCooldownMs") or 1800000)
        else:
            recover_ms = now_ms + 60 * 1000
        # source="chat"：这条失效记录来自**对话通道**。计费探活 200 不能证明对话可用，
        # 所以它不由探活清除，只由重新授权清除（见 availability.clear_chat_auth_on_reauth）。
        extra = {"source": "chat"} if kind == "auth" else None
        _av.mark_unavailable(acc, None if scope == "account" else model_id, kind, msg, recover_ms,
                             scope=scope, extra=extra)
    except Exception:
        pass


def _mark_account_cooldown(acc: dict, until_ms: int | None, reason: str = "muted") -> None:
    """账号级冷却：写入 platform.json 账号行 cooldownUntil（毫秒），并同步内存冷却，供轮换排序与接口返回。"""
    if not until_ms:
        return
    now_ms = int(time.time() * 1000)
    if int(until_ms) <= now_ms:
        return
    aid = str(acc.get("id") or acc.get("accountId") or "")
    if not aid:
        return
    try:
        _mark_cooldown(aid, (int(until_ms) - now_ms) / 1000.0)
    except Exception:
        pass
    try:
        from .platform_state import update_platform

        def _mut(d):
            hit = None
            for row in d.get("accounts") or []:
                if str(row.get("id") or "") == aid or (
                        acc.get("accountId") and str(row.get("accountId") or "") == str(acc.get("accountId"))):
                    hit = row
                    break
            if hit is None:
                return None
            hit["cooldownUntil"] = int(until_ms)
            hit["cooldownReason"] = reason
            return True

        update_platform(_mut)
    except Exception:
        pass


def _is_balance_error(msg: str) -> bool:
    """上游返回「账号积分/余额用尽」（402 insufficient_balance / 1008 / 积分已用尽）。

    注意：**不能只凭 HTTP 402 判定**——Trae 1005「套餐不覆盖该模型」也是 402，
    那是模型级门禁不是余额不足；免费模型的「额度已用尽」是该模型今日额度用完（模型级）。
    """
    m = str(msg or "")
    lower = m.lower()
    if _model_gate_error(m):
        return False
    return ("insufficient_balance" in lower or "insufficient balance" in lower
            or "insufficient_quota" in lower or "insufficient credit" in lower
            or "余额不足" in m or "额度不足" in m or "积分不足" in m
            or "积分已用尽" in m or "余额已用尽" in m
            or '"code":14018' in m or '"code": 14018' in m or "购买加量包" in m
            or "1008" in m)


def _model_gate_error(msg: str) -> bool:
    """模型级门禁（套餐未覆盖 / 该模型对本账号不可用）：只算该账号该模型不可用，不是账号没积分。"""
    try:
        from . import availability as _av
        return _av.has_model_gate_code(msg)
    except Exception:
        return False


_DEAD_STATUS = {"disabled", "invalid", "expired"}


def _account_dead(acc: dict, now_ms: int) -> bool:
    """账号是否已确定不可用：停用、缺失、状态失效/过期、显式不健康、凭据已过有效期。

    账号可用性判定是核心职责：插件只提供协议级 attempt，是否值得打这个账号由核心统一裁决。
    """
    if acc.get("enabled", True) is False or acc.get("present", True) is False:
        return True
    # 账号级冷却（平台禁言 / 轮换阈值冷却）未到期前不再参与轮换。
    try:
        if int(acc.get("cooldownUntil") or 0) > now_ms:
            return True
    except Exception:
        pass
    if str(acc.get("status") or "").strip().lower() in _DEAD_STATUS:
        return True
    if acc.get("healthy") is False:
        return True
    exp = int(acc.get("expiresAtMs") or 0)
    return bool(exp and exp < now_ms)


def _is_auth_error(msg: str) -> bool:
    """鉴权类失败：401 / token 失效 / 未授权。这类错误重试同账号不会恢复，应移出轮换。

    先排除 Trae 的 4011/access_rejected：它带 HTTP 401/403 但属于限流，不是凭据失效。
    """
    if _is_rate_limit_body(msg):
        return False
    try:
        from . import availability as _av
        if _av.is_account_restricted(msg):
            return True
    except Exception:
        pass
    text = str(msg or "")
    lower = text.lower()
    if "401" in text:
        return True
    return any(k in lower for k in ("invalid access token", "invalid token", "invalid_token",
                                    "unauthorized", "invalid_grant", "invalid api key",
                                    "authentication failed", "not able to authenticate",
                                    "code=1001", "token 已失效", "登录失效", "凭据失效", "未登录",
                                    "please login"))


def _auth_is_account_scope(msg: str) -> bool:
    """401 是否为账号级凭据失效；单个模型权限/网关 401 只按「账号+模型」粒度记录。"""
    try:
        from . import availability as _av
        return _av.auth_is_account_scope(msg)
    except Exception:
        return False


def _model_frozen(data: dict, acc: dict, model_id: str) -> bool:
    """「账号-模型」冻结是否仍在生效（限流/额度耗尽写入 accountModelFreeze）。"""
    fm = data.get("accountModelFreeze")
    if not isinstance(fm, dict) or not fm:
        return False
    aid = str(acc.get("id") or acc.get("accountId") or "")
    now_ms = int(time.time() * 1000)
    want = str(model_id or "").lower()
    for rec in fm.values():
        if not isinstance(rec, dict):
            continue
        if str(rec.get("accountId") or "") != aid:
            continue
        if str(rec.get("modelKey") or rec.get("modelId") or "").lower() != want:
            continue
        if int(rec.get("frozenUntil") or 0) > now_ms:
            return True
    return False


def _mark_account_invalid(acc: dict, reason: str, error: str) -> None:
    """把确定失效的账号写回 platform.json：核心持有账号状态，后续轮换直接跳过。

    只在状态确有变化时落盘，避免每次 401 都整文件重写。
    """
    aid = str(acc.get("id") or acc.get("accountId") or "")
    if not aid:
        return
    try:
        from .platform_state import update_platform
        plat = str(acc.get("platform") or "").lower()
        now_iso = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())

        def _apply(data: dict) -> int:
            changed = False
            for row in data.get("accounts") or []:
                if str(row.get("id") or row.get("accountId") or "") != aid:
                    continue
                if plat and str(row.get("platform") or "").lower() != plat:
                    continue
                if row.get("healthy") is False and str(row.get("status") or "") == "invalid":
                    break
                row.update({"healthy": False, "status": "invalid",
                            "lastError": str(error or "")[:300], "lastProbeError": str(error or "")[:300],
                            "lastProbeAt": now_iso, "invalidReason": reason, "updatedAt": now_iso})
                changed = True
                break
            return changed

        # 原子读-改-写：整份 save_platform(旧快照) 会把期间别人改的设置覆盖回去。
        update_platform(_apply)
    except Exception:
        pass


def _entry_is_free(entry: dict | None) -> bool:
    """该模型绑定是否免费（creditMultiplier == 0）。"""
    if not isinstance(entry, dict):
        return False
    b = entry.get("binding")
    if not isinstance(b, dict):
        return False
    try:
        return float(b.get("creditMultiplier") or 0) == 0.0
    except Exception:
        return False


FREE_QUOTA_COOLDOWN_MS = 24 * 3600 * 1000


def _free_quota_recover_ms(msg: str, now_ms: int | None = None) -> int:
    """免费模型额度耗尽后的恢复时间：优先用上游给的重置时间，否则按 24 小时免费窗口计。"""
    now = int(now_ms if now_ms is not None else time.time() * 1000)
    until = _parse_reset_simple(msg)
    if until and until > now:
        return until
    return now + FREE_QUOTA_COOLDOWN_MS


def _reset_time_cst(msg: str) -> str:
    """把上游 429 文案里的重置时间（UTC+8）转成 HH:MM 展示文本。"""
    until_ms = _parse_reset_simple(msg)
    if not until_ms:
        return ""
    try:
        import datetime
        return datetime.datetime.fromtimestamp(until_ms / 1000,
                                               datetime.timezone(datetime.timedelta(hours=8))).strftime("%H:%M")
    except Exception:
        return ""


def _public_upstream_error(last_err: str, entry: dict | None = None) -> tuple[int, str, str]:
    """对外错误不暴露具体后台供应商与上游原文，只给中性提示（细节只写服务端日志/请求表）。"""
    msg = str(last_err or "")
    lower = msg.lower()
    gate = _upstream_gate_code(msg)
    if gate == 1005:
        return 403, "该模型当前账号套餐不可用，请更换模型后重试", "model_plan_required"
    if gate in (4023, 4001):
        return 400, "该模型在当前模式下不可用，请更换模型后重试", "model_unavailable"
    if _is_balance_error(msg):
        if _entry_is_free(entry):
            when = _reset_time_cst(msg)
            if when:
                return 429, f"该免费模型今日额度已用尽，将于 {when} 重置，或改用其他模型", "free_quota_exhausted"
            return 429, "该免费模型今日额度已用尽，请改用其他模型或稍后重试", "free_quota_exhausted"
        return 402, "上游账号额度不足，请充值或切换账号", "insufficient_balance"
    if _is_muted_body(msg):
        # 禁言可能是几天后解封，展示到分钟不够：带完整日期（UTC+8）
        until_ms = _parse_reset_simple(msg)
        when = ""
        if until_ms:
            try:
                import datetime
                when = datetime.datetime.fromtimestamp(
                    until_ms / 1000, datetime.timezone(datetime.timedelta(hours=8))).strftime("%Y-%m-%d %H:%M")
            except Exception:
                when = ""
        return 429, ("该账号已被平台禁言，将于 " + when + " 解除，请更换账号或稍后重试" if when
                     else "该账号已被平台禁言，请更换账号"), "account_muted"
    if "429" in msg or "频率" in msg or "限流" in msg or _is_rate_limit_body(msg):
        if _entry_is_free(entry):
            when = _reset_time_cst(msg)
            if when:
                return 429, f"该免费模型今日额度已用尽，将于 {when} 重置，或改用其他模型", "free_quota_exhausted"
        return 429, "请求过于频繁，请稍后重试", "rate_limited"
    if _is_auth_error(msg):
        return 503, "上游账号凭据已失效，请重新授权或更换账号", "upstream_auth_invalid"
    if "401" in msg or "403" in msg or "invalid" in lower:
        return 503, "服务暂时不可用，请稍后重试", "upstream_unavailable"
    if "timeout" in msg.lower() or "timed out" in msg.lower():
        return 504, "请求超时，请稍后重试", "upstream_timeout"
    return 502, "服务暂时不可用，请稍后重试", "upstream_error"


def _usage_cache_tokens(usage: Any) -> tuple[int, int, int, int]:
    """从 usage 提取 (input_tokens, output_tokens, cache_read, cache_write)。

    兼容字段：OpenAI prompt_tokens_details.cached_tokens / cache_write_tokens、
    DeepSeek prompt_cache_hit_tokens、Anthropic cache_read_input_tokens /
    cache_creation_input_tokens、Trae cacheRead / cacheWrite。
    """
    u = usage if isinstance(usage, dict) else {}

    def _int(v) -> int:
        try:
            return max(0, int(v or 0))
        except Exception:
            return 0

    details = u.get("prompt_tokens_details")
    details = details if isinstance(details, dict) else {}
    cache_read = details.get("cached_tokens")
    if cache_read is None:
        for k in ("prompt_cache_hit_tokens", "cache_read_input_tokens", "cached_tokens", "cacheRead"):
            if u.get(k) is not None:
                cache_read = u.get(k)
                break
    cache_write = details.get("cache_write_tokens")
    if cache_write is None:
        for k in ("cache_creation_input_tokens", "cache_write_tokens", "cacheWrite"):
            if u.get(k) is not None:
                cache_write = u.get(k)
                break
    inp = u.get("prompt_tokens")
    if inp is None:
        inp = u.get("input_tokens")
    out = u.get("completion_tokens")
    if out is None:
        out = u.get("output_tokens")
    return _int(inp), _int(out), _int(cache_read), _int(cache_write)


class RelayError(Exception):
    def __init__(self, status: int, message: str, code: str = "relay_error"):
        super().__init__(message)
        self.status, self.message, self.code = status, message, code

def verify_virtual_key(key: str) -> dict | None:
    if not key:
        return None
    return find_virtual_key(key)

# 请求日志异步队列：高并发下不能把 MySQL 写入放在事件循环里同步执行
_LOG_Q: "queue.Queue[tuple]" = queue.Queue(maxsize=20000)
_LOG_WORKER: threading.Thread | None = None
_LOG_LOCK = threading.Lock()


def _write_request_log(row: tuple) -> None:
    try:
        db.execute(
            "INSERT INTO requests (key_id,provider,model,status,latency_ms,input_tokens,output_tokens,path,error,owner,credit,created_at,cache_read,cache_write) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)", row,
        )
    except Exception as exc:
        try:
            from . import error_log as _el
            _el.error("request_log_write_failed", exc, component="gateway", origin="core",
                      key_id=row[0], provider=row[1], model=row[2], status=row[3])
        except Exception:
            pass


def _log_worker_loop() -> None:
    while True:
        row = _LOG_Q.get()
        try:
            if row is None:
                return
            _write_request_log(row)
        finally:
            _LOG_Q.task_done()


def _ensure_log_worker() -> None:
    global _LOG_WORKER
    if _LOG_WORKER is not None and _LOG_WORKER.is_alive():
        return
    with _LOG_LOCK:
        if _LOG_WORKER is None or not _LOG_WORKER.is_alive():
            _LOG_WORKER = threading.Thread(target=_log_worker_loop, name="relay-log-writer", daemon=True)
            _LOG_WORKER.start()


def log_request(key_id, provider, model, status, latency_ms, input_tokens=0, output_tokens=0, path="", error=None, owner=None, credit=0.0, cache_read=0, cache_write=0):
    row = (key_id, provider, model, status, latency_ms, input_tokens, output_tokens, path,
           (error or "")[:1000], owner, credit, time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
           int(cache_read or 0), int(cache_write or 0))
    try:
        _ensure_log_worker()
        _LOG_Q.put_nowait(row)
    except Exception:
        # 队列满/线程异常时不阻塞调用方（日志可丢，不影响转发）
        pass

async def relay_chat(request: Request, path: str, body: dict | None = None) -> Any:
    """OpenAI 兼容聊天转发：虚拟 Key 鉴权 → 解析模型绑定 → 平台直连/上游转发 → 记录请求。

    body 不为 None 时直接使用调用方给的 OpenAI 形状请求体（协议转换层 /v1/messages、
    /v1/responses 复用同一套路由、轮换与日志）。
    """
    auth = request.headers.get("authorization", "") or request.headers.get("x-api-key", "")
    key = auth[7:].strip() if auth.lower().startswith("bearer ") else auth.strip()
    vkey = verify_virtual_key(key)
    if not vkey:
        raise RelayError(401, "虚拟 Key 无效或已冻结", "invalid_api_key")
    if body is None:
        try:
            body = await request.json()
        except Exception:
            raise RelayError(400, "请求体必须是合法 JSON", "invalid_json")
    try:
        from .dsh_compat import normalize_openai_body
        body = normalize_openai_body(body)
    except Exception:
        pass
    model = str(body.get("model") or "").strip()
    if not model:
        raise RelayError(400, "缺少 model 字段", "missing_model")
    started = time.monotonic()
    if model.startswith("auto-"):
        candidates = _auto_candidates(model)
        if not candidates:
            raise RelayError(404, f"自动模式无可用候选: {model}", "model_not_found")
        last_err: RelayError | None = None
        for entry in candidates:
            try:
                return await _dispatch_entry(request, vkey, entry, model, body, path, started)
            except RelayError as exc:
                last_err = exc
                continue
        if last_err:
            raise last_err
        raise RelayError(502, "自动模式没有可用上游", "upstream_error")
    entry = _load_catalog().get(model)
    if not entry:
        raise RelayError(404, f"模型不存在或未暴露: {model}", "model_not_found")
    return await _dispatch_entry(request, vkey, entry, model, body, path, started)


async def _dispatch_entry(request: Request, vkey: dict, entry: dict, model: str, body: dict, path: str, started: float) -> Any:
    platform = str(entry.get("platform") or "").lower()
    # 中转专有选档参数：只做校验，不写进 body。
    # DSH 原版 prepareChatBody 的出站体从不含 context_length；写进去会让出站体
    # 多一个上游不认识的字段（出站指纹偏差，有 11140 类风控风险）。转发给
    # provider 钩子前统一剥离，钩子需要选档值时走独立参数。
    context_length_value = None
    try:
        from .model_catalog import validate_context_length
        value, err = validate_context_length(body, entry.get("binding") or {})
        if err:
            raise RelayError(400, err, "invalid_context_length")
        context_length_value = value
        body.pop("context_length", None)
    except RelayError:
        raise
    except Exception:
        pass
    status = 200
    err = None
    streaming = bool(body.get("stream"))
    provider_logged = False
    try:
        provider = provider_hub.get(platform)
        if provider and provider.get("stream_attempt") and provider.get("complete_attempt") and body.get("messages") is not None:
            # 通用引擎内部已按最终结果记一条请求日志，这里不再重复记
            provider_logged = True
            return await _relay_provider(request, vkey, entry, model, body, path, started, provider,
                                         context_length=context_length_value)
        if provider and provider.get("relay") and body.get("messages") is not None:
            fn = provider["relay"]
            try:
                import inspect as _inspect
                if context_length_value is not None and \
                        "context_length" in _inspect.signature(fn).parameters:
                    return await fn(request, vkey, entry, model, body, path, started,
                                    context_length=context_length_value)
            except (TypeError, ValueError):
                pass
            return await fn(request, vkey, entry, model, body, path, started)
        upstream = entry.get("upstream") or {}
        base_url = upstream.get("baseUrl") or "http://127.0.0.1:3100/v1"
        api_key = upstream.get("apiKey") or ""
        target = base_url.rstrip("/") + "/chat/completions"
        headers = {"content-type": "application/json", "accept": "text/event-stream" if streaming else "application/json"}
        if api_key:
            headers["authorization"] = f"Bearer {api_key}"
        timeout = httpx.Timeout(connect=15.0, read=settings.default_web_timeout_ms / 1000.0, write=30.0, pool=30.0)
        async with httpx.AsyncClient(timeout=timeout) as client:
            out_body = {**body, "model": entry.get("upstreamModel", model)}
            if streaming:
                req = client.build_request("POST", target, headers=headers, json=out_body)
                resp = await client.send(req, stream=True)
                status = resp.status_code
                if status >= 400:
                    err = (await resp.aread()).decode("utf-8", "replace")[:1000]
                    raise RelayError(*_public_upstream_error(err or f"HTTP {status}", entry))
                async def gen():
                    try:
                        async for chunk in resp.aiter_raw():
                            yield chunk
                    finally:
                        await resp.aclose()
                        log_request(vkey.get("id"), platform, model, status, int((time.monotonic()-started)*1000), owner=vkey.get("owner"))
                return StreamingResponse(gen(), media_type="text/event-stream", headers={"cache-control": "no-cache, no-transform", "connection": "keep-alive", "x-accel-buffering": "no"})
            resp = await client.post(target, headers=headers, json=out_body)
            status = resp.status_code
            text = resp.text
            if status >= 400:
                err = text[:1000]
                raise RelayError(*_public_upstream_error(err or f"HTTP {status}", entry))
            j = resp.json()
            usage = j.get("usage") or {}
            _in, _out, _cr, _cw = _usage_cache_tokens(usage)
            log_request(vkey.get("id"), platform, model, status, int((time.monotonic()-started)*1000),
                        _in, _out, path, owner=vkey.get("owner"), cache_read=_cr, cache_write=_cw)
            return j
    except RelayError as exc:
        if not provider_logged:
            log_request(vkey.get("id"), platform, model, exc.status, int((time.monotonic()-started)*1000),
                        path=path, error=(err or exc.message), owner=vkey.get("owner"))
        raise


# ---------- 会话 ↔ 账号亲和（提高上游 prompt 缓存命中：同会话固定优先使用同一账号） ----------
_AFFINITY: dict[str, tuple[str, float]] = {}
_AFFINITY_TTL_SEC = 1800


def _cache_affinity_key(model_id: str, body: dict) -> str | None:
    msgs = body.get("messages") if isinstance(body, dict) else None
    if not isinstance(msgs, list):
        return None
    system = ""
    first_user = ""
    for m in msgs:
        if not isinstance(m, dict):
            continue
        role = m.get("role")
        content = m.get("content")
        text = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False, sort_keys=True)
        if role == "system" and not system:
            system = text
        elif role == "user" and not first_user:
            s = text.lstrip()
            if s.startswith(("Time sampled while preparing turn", "Current runtime context.", "<system-reminder>")):
                continue
            first_user = text
        if system and first_user:
            break
    if not first_user:
        return None
    import hashlib
    return hashlib.sha256(f"{model_id}\x00{system}\x00{first_user}".encode()).hexdigest()[:32]


def _affinity_prefer(accounts: list[dict], key: str | None) -> list[dict]:
    if not key:
        return accounts
    rec = _AFFINITY.get(key)
    if not rec or rec[1] <= time.time():
        return accounts
    aid = rec[0]
    if _cooling(aid):
        return accounts
    first = [a for a in accounts if str(a.get("id") or a.get("accountId")) == aid]
    if not first:
        return accounts
    return first + [a for a in accounts if str(a.get("id") or a.get("accountId")) != aid]


def _remember_affinity(key: str | None, acc_id: str) -> None:
    if not key:
        return
    now = time.time()
    if len(_AFFINITY) > 20000:
        for k, v in list(_AFFINITY.items()):
            if v[1] <= now:
                _AFFINITY.pop(k, None)
    _AFFINITY[key] = (acc_id, now + _AFFINITY_TTL_SEC)


def _forget_affinity(key: str | None, acc_id: str) -> None:
    if key and _AFFINITY.get(key) and _AFFINITY[key][0] == acc_id:
        _AFFINITY.pop(key, None)


# ---------- 通用供应商插件转发引擎（核心持有：账号轮换/冷却/并发限流/流式保活/日志） ----------
_SLOT_LOOP = None
_ACCOUNT_SLOTS: dict[str, asyncio.Semaphore] = {}
_GLOBAL_SLOT: asyncio.Semaphore | None = None


def _concurrency_limits() -> tuple[int, int]:
    st = get_platform().get("settings") or {}
    try:
        per = int(st.get("accountMaxConcurrency") or os.getenv("RELAY_ACCOUNT_MAX_CONCURRENCY", "8"))
    except Exception:
        per = 8
    try:
        glob = int(st.get("relayMaxConcurrency") or os.getenv("RELAY_GLOBAL_MAX_CONCURRENCY", "128"))
    except Exception:
        glob = 128
    return max(1, per), max(1, glob)


def _get_slots(acc_id: str) -> tuple[asyncio.Semaphore, asyncio.Semaphore]:
    global _SLOT_LOOP, _GLOBAL_SLOT
    loop = asyncio.get_running_loop()
    if _SLOT_LOOP is not loop:
        _SLOT_LOOP = loop
        _ACCOUNT_SLOTS.clear()
        _GLOBAL_SLOT = None
    per, glob = _concurrency_limits()
    if _GLOBAL_SLOT is None:
        _GLOBAL_SLOT = asyncio.Semaphore(glob)
    slot = _ACCOUNT_SLOTS.get(acc_id)
    if slot is None:
        slot = asyncio.Semaphore(per)
        _ACCOUNT_SLOTS[acc_id] = slot
    return slot, _GLOBAL_SLOT


def _normalize_stream_chunk(chunk: Any) -> Any:
    """流式 chunk 归一：OpenAI SSE 要求 delta.tool_calls 每项带 index，插件漏写时按顺序补齐。"""
    if not isinstance(chunk, dict):
        return chunk
    choices = chunk.get("choices")
    if isinstance(choices, list):
        for ch in choices:
            if not isinstance(ch, dict):
                continue
            delta = ch.get("delta")
            if not isinstance(delta, dict):
                continue
            tcs = delta.get("tool_calls")
            if isinstance(tcs, list):
                for i, tc in enumerate(tcs):
                    if isinstance(tc, dict) and tc.get("index") is None:
                        tc["index"] = i
    return chunk




def _attempt_call(fn, handle: dict, model_id: str, body: dict, timeout_ms: int, context_length: int | None):
    """调用供应商 attempt 钩子；context_length 以关键字参数透传，旧签名（不收该参数）自动兼容。"""
    import inspect as _inspect
    try:
        if context_length is not None and "context_length" in _inspect.signature(fn).parameters:
            return fn(handle, model_id, body, timeout_ms, context_length=context_length)
    except (TypeError, ValueError):
        pass
    return fn(handle, model_id, body, timeout_ms)

async def _relay_provider(request: Request, vkey: dict, entry: dict, model: str, body: dict, path: str, started: float, hook: dict,
                          context_length: int | None = None) -> Any:
    """通用转发引擎：供应商插件只提供协议级单账号 attempt 钩子，核心负责并发/轮换/流式/冷却/日志。"""
    platform_id = str(entry.get("platform") or "").lower()
    acc_platform = str(hook.get("platform") or platform_id).lower()
    data = get_platform()
    now_ms = int(time.time() * 1000)
    model_id = entry.get("upstreamModel") or model
    from . import accounts as _accounts
    pool = _accounts.accounts_for_platform(data, acc_platform)
    accounts = [a for a in pool if not _account_dead(a, now_ms)]
    # 被冻结的账号-模型排到后面（不抢占健康候选），但**仍然留在候选集合里**：
    # 否则全池该模型都被冻结时，候选会被清空 → 只报「无可轮换账号」503，
    # 丢掉真正的失败原因（限流 / 额度用尽 / 认证失效），用户只看到「账号失效」。
    if accounts:
        fresh = [a for a in accounts if not _model_frozen(data, a, model_id)]
        stale = [a for a in accounts if _model_frozen(data, a, model_id)]
        accounts = fresh + stale
    # 可用账号列表 / 不可用账号列表：轮换只从可用列表选号（按 账号+模型 粒度；免费模型不受余额状态影响）
    try:
        from . import availability as _av
        free_flag = _entry_is_free(entry)
        usable = [a for a in accounts if _av.blocked(data, a, model_id, free_flag) is None]
        if usable:
            accounts = usable
        elif accounts:
            recs = [_av.blocked(data, a, model_id, free_flag) for a in accounts]
            reasons = {str(r.get("reason") or "") for r in recs if isinstance(r, dict)}
            if free_flag and "rate_limit" in reasons:
                # 免费模型：所有候选账号的这个模型都限流/额度用尽 → 引导换模型或换档位，
                # 不是「账号失效」，更不是「余额不足」。
                log_request(vkey.get("id"), platform_id, model, 429, int((time.monotonic() - started) * 1000),
                            path=path, error="所有账号的该免费模型均已限流或额度用尽", owner=vkey.get("owner"))
                raise RelayError(429, "该免费模型在所有账号上均已限流或额度用尽，请改用其它模型或稍后重试",
                                 "free_quota_exhausted")
            if reasons and reasons <= {"rate_limit", "muted", "transient"}:
                log_request(vkey.get("id"), platform_id, model, 429, int((time.monotonic() - started) * 1000),
                            path=path, error="所有账号当前均在限流/冷却中", owner=vkey.get("owner"))
                raise RelayError(429, "请求过于频繁，请稍后重试", "rate_limited")
            if reasons == {"balance"}:
                log_request(vkey.get("id"), platform_id, model, 402, int((time.monotonic() - started) * 1000),
                            path=path, error="所有账号额度不足", owner=vkey.get("owner"))
                raise RelayError(402, "上游账号额度不足，请充值或切换账号", "insufficient_balance")
            if "model_gate" in reasons:
                # 模型级门禁（套餐不覆盖 / 该模型对本账号不可用）：所有账号都不支持这个模型，
                # 换账号也没用 —— 明确告诉用户是套餐/模型问题，别报「账号失效」。
                log_request(vkey.get("id"), platform_id, model, 403, int((time.monotonic() - started) * 1000),
                            path=path, error="所有账号均无权使用该模型（套餐门禁）", owner=vkey.get("owner"))
                raise RelayError(403, "当前账号套餐不覆盖该模型（模型级门禁），请更换模型或升级账号套餐",
                                 "model_plan_required")
            accounts = []
    except RelayError:
        raise
    except Exception:
        pass
    if not accounts:
        st, pub_msg, pub_code = (503, "该模型当前没有可用账号（账号已失效、过期或停用），请重新授权或更换模型",
                                 "no_available_account")
        log_request(vkey.get("id"), platform_id, model, st, int((time.monotonic() - started) * 1000),
                    path=path, error=f"{hook.get('platform') or platform_id} 无可轮换账号（共 {len(pool)} 个）",
                    owner=vkey.get("owner"))
        raise RelayError(st, pub_msg, pub_code)
    accounts = _order_accounts(accounts, data, entry)
    affinity_key = _cache_affinity_key(str(entry.get("upstreamModel") or model), body)
    accounts = _affinity_prefer(accounts, affinity_key)
    timeout_ms = _stream_timeout_ms()
    last_err = f"没有可用的 {hook.get('platform') or platform_id} 账号"
    gate_err = ""  # 模型级门禁（套餐/模型不可用）优先于后续账号的 401 等噪声，用于最终对外提示
    for acc in accounts:
        aid = str(acc.get("id") or acc.get("accountId") or "")
        try:
            handle = hook["prepare_account"](acc)
        except Exception as e:
            last_err = str(e)[:300]
            continue
        if not handle:
            continue
        slot, gslot = _get_slots(aid)
        got_global = got_slot = False
        try:
            await asyncio.wait_for(gslot.acquire(), timeout=max(1.0, timeout_ms / 1000.0))
            got_global = True
            await asyncio.wait_for(slot.acquire(), timeout=max(1.0, timeout_ms / 1000.0))
            got_slot = True
            if body.get("stream"):
                agen = _attempt_call(hook["stream_attempt"], handle, model_id, body, timeout_ms, context_length)
                if hasattr(agen, "__await__"):
                    agen = await agen
                first = None
                try:
                    async for c in agen:
                        if c:
                            first = c
                            break
                    if first is None:
                        raise RuntimeError("上游流为空")
                except Exception as e:
                    try: await agen.aclose()
                    except Exception: pass
                    text = _exc_text(e)
                    last_err = text[:300]
                    if _is_context_too_large(text):
                        log_request(vkey.get("id"), platform_id, model, 400, int((time.monotonic() - started) * 1000),
                                    path=path, error=text[:300], owner=vkey.get("owner"))
                        raise RelayError(400, "对话内容过长，请压缩上下文或开启新会话后重试", "context_length_exceeded")
                    if _is_auth_error(text) and _auth_is_account_scope(text):
                        if _upstream_gate_code(text) is None:
                            _mark_account_invalid(acc, "auth", text)
                    elif _is_muted_body(text):
                        try:
                            _until = _parse_reset_simple(text)
                            _freeze_account_model(acc, model_id, "muted", text, _until)
                            _mark_account_cooldown(acc, _until, "muted")
                        except Exception:
                            pass
                    elif _upstream_gate_code(text) is None and not _is_endpoint_reject(text) and (
                            _is_rate_limit_body(text) or "429" in text or "频率" in text or "限流" in text):
                        try:
                            _until = (_free_quota_recover_ms(text) if _entry_is_free(entry)
                                      else _parse_reset_simple(text))
                            _freeze_account_model(acc, model_id, "rate_limit", text, _until)
                        except Exception:
                            pass
                    if _upstream_gate_code(text) is not None or _is_balance_error(text):
                        gate_err = text[:300]
                    if not _is_endpoint_reject(text):
                        _note_rotation(acc, False, text, entry)
                        _note_unavailable(acc, model_id, text, entry)
                    if got_slot:
                        try: slot.release()
                        except Exception: pass
                        got_slot = False
                    if got_global:
                        try: gslot.release()
                        except Exception: pass
                        got_global = False
                    continue
                _remember_affinity(affinity_key, aid)
                _note_rotation(acc, True)
                try:
                    from . import availability as _av
                    _av.clear_on_success(acc, model_id, is_free=_entry_is_free(entry))
                except Exception:
                    pass
                try:
                    from . import keepalive as _ka
                    _ka.note_activity(acc)
                except Exception:
                    pass
                try:
                    if callable(hook.get("on_success")):
                        hook["on_success"](acc, entry, model_id)
                except Exception:
                    pass
                async def gen(_agen=agen, _first=first, _slot=slot, _gslot=gslot):
                    saw_finish = False
                    cid = _first.get("id") or "chatcmpl"
                    _stream_usage: dict = {}
                    try:
                        if (_first.get("choices") or [{}])[0].get("finish_reason"):
                            saw_finish = True
                        _first = _normalize_stream_chunk(_first)
                        if isinstance(_first, dict) and isinstance(_first.get("usage"), dict):
                            _stream_usage = _first["usage"]
                        yield f"data: {json.dumps(_first, ensure_ascii=False)}\n\n"
                        it = _agen.__aiter__()
                        while True:
                            try:
                                chunk = await asyncio.wait_for(it.__anext__(), timeout=15)
                            except asyncio.TimeoutError:
                                yield ": keep-alive\n\n"
                                continue
                            except StopAsyncIteration:
                                break
                            if not chunk:
                                continue
                            if isinstance(chunk, dict) and isinstance(chunk.get("usage"), dict):
                                _stream_usage = chunk["usage"]
                            if (chunk.get("choices") or [{}])[0].get("finish_reason"):
                                saw_finish = True
                            chunk = _normalize_stream_chunk(chunk)
                            yield f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n"
                        # DSH llm-pi-ai 的 StreamChunk 约定：usage 必须在 finish 之前或同帧，
                        # finish 之后不再发任何内容；这里把缓存的 usage 附在末帧并先于 [DONE] 输出。
                        if not saw_finish or _stream_usage:
                            tail = {"id": cid, "object": "chat.completion.chunk", "created": int(time.time()), "model": model,
                                    "choices": [{"index": 0, "delta": {}, "finish_reason": "stop" if not saw_finish else None}]}
                            if _stream_usage:
                                tail["usage"] = _stream_usage
                            yield f"data: {json.dumps(tail, ensure_ascii=False)}\n\n"
                        yield "data: [DONE]\n\n"
                    except asyncio.CancelledError:
                        raise
                    except Exception as exc:
                        try:
                            from . import error_log as _el
                            _el.error("relay_stream_failed", exc, component="gateway", origin="upstream",
                                      path=path, platform=platform_id, model=model, key_id=vkey.get("id"))
                        except Exception:
                            pass
                    finally:
                        try:
                            await _agen.aclose()
                        except Exception:
                            pass
                        try:
                            _slot.release()
                        except Exception:
                            pass
                        try:
                            _gslot.release()
                        except Exception:
                            pass
                        _in, _out, _cr, _cw = _usage_cache_tokens(_stream_usage)
                        log_request(vkey.get("id"), platform_id, model, 200, int((time.monotonic()-started)*1000),
                                    _in, _out, path=path, owner=vkey.get("owner"),
                                    cache_read=_cr, cache_write=_cw)
                return StreamingResponse(gen(), media_type="text/event-stream", headers={"cache-control": "no-cache, no-transform", "connection": "keep-alive", "x-accel-buffering": "no"})
            result, usage = await _attempt_call(hook["complete_attempt"], handle, model_id, body, timeout_ms, context_length)
            if not (result.get("choices") or [{}])[0].get("message"):
                raise RuntimeError("上游返回空消息")
            _remember_affinity(affinity_key, aid)
            _note_rotation(acc, True)
            try:
                from . import availability as _av
                _av.clear_on_success(acc, model_id, is_free=_entry_is_free(entry))
            except Exception:
                pass
            try:
                from . import keepalive as _ka
                _ka.note_activity(acc)
            except Exception:
                pass
            try:
                if callable(hook.get("on_success")):
                    hook["on_success"](acc, entry, model_id)
            except Exception:
                pass
            _in, _out, _cr, _cw = _usage_cache_tokens(usage)
            log_request(vkey.get("id"), platform_id, model, 200, int((time.monotonic()-started)*1000),
                        _in, _out, path, owner=vkey.get("owner"), cache_read=_cr, cache_write=_cw)
            if got_slot: slot.release(); got_slot = False
            if got_global: gslot.release(); got_global = False
            return result
        except RelayError:
            # 已判定的客户端错误（如流式首块前发现「对话内容过长」）：先还槽位再原样上抛。
            # 不能落进下面通用异常分支，否则会被当成供应商故障去冷却账号、换号重试，
            # 最后还把 400 变成 502。
            if got_slot:
                try: slot.release()
                except Exception: pass
            if got_global:
                try: gslot.release()
                except Exception: pass
            raise
        except Exception as e:
            msg = _exc_text(e)
            last_err = msg[:300]
            _forget_affinity(affinity_key, aid)
            if _is_context_too_large(msg):
                log_request(vkey.get("id"), platform_id, model, 400, int((time.monotonic() - started) * 1000),
                            path=path, error=msg[:300], owner=vkey.get("owner"))
                if got_slot:
                    try: slot.release()
                    except Exception: pass
                if got_global:
                    try: gslot.release()
                    except Exception: pass
                raise RelayError(400, "对话内容过长，请压缩上下文或开启新会话后重试", "context_length_exceeded")
            # 模型级门禁（套餐不含该模型 / 该路由不支持该模型名）不是账号故障：
            # 不冷却账号、也不把后续请求拖进无意义的等待，直接交给下一个账号。
            if _is_muted_body(msg):
                try:
                    _until = _parse_reset_simple(msg)
                    _freeze_account_model(acc, model_id, "muted", msg, _until)
                    _mark_account_cooldown(acc, _until, "muted")
                except Exception:
                    pass
            if _upstream_gate_code(msg) is None:
                if _is_endpoint_reject(msg):
                    # 端点级拒绝：与账号无关，跳过所有账号级状态写入（不冷却、不冻结）。
                    pass
                elif _is_auth_error(msg):
                    if _auth_is_account_scope(msg):
                        _mark_account_invalid(acc, "auth", msg)
                elif _is_muted_body(msg):
                    pass
                elif (not ("429" in msg or "频率" in msg or "限流" in msg or _is_rate_limit_body(msg))
                      and _failure_counts_for_account(msg, entry)):
                    # 限流（429）是「账号-模型」级：只冻结该账号该模型（见下方 _freeze_account_model），
                    # 不再把整个账号冷却 6 小时（否则整池账号会被一次免费模型限流全部拖进冷却，
                    # 所有请求只能挤在最早解冻的那个账号上，吞吐骤降）。
                    # 非账号级失败（模型级提示/门禁/免费额度）也不做账号级内存冷却。
                    _mark_cooldown(aid, _cooldown_for(msg, 300, 60))
            else:
                gate_err = msg[:300]
            if _is_balance_error(msg):
                gate_err = msg[:300]
            if not _is_endpoint_reject(msg) and ("429" in msg or _is_rate_limit_body(msg)):
                try:
                    _until = (_free_quota_recover_ms(msg) if _entry_is_free(entry)
                              else _parse_reset_simple(msg))
                    _freeze_account_model(acc, model_id, "rate_limit", msg, _until)
                except Exception:
                    pass
                try:
                    if callable(hook.get("on_rate_limit")):
                        hook["on_rate_limit"](acc, entry, model_id, msg)
                except Exception:
                    pass
            if not _is_endpoint_reject(msg):
                _note_rotation(acc, False, msg, entry)
                _note_unavailable(acc, model_id, msg, entry)
            if got_slot:
                try: slot.release()
                except Exception: pass
            if got_global:
                try: gslot.release()
                except Exception: pass
            continue
    final_err = gate_err or last_err
    st, pub_msg, pub_code = _public_upstream_error(final_err, entry)
    log_request(vkey.get("id"), platform_id, model, st, int((time.monotonic()-started)*1000),
                0, 0, path=path, error=final_err, owner=vkey.get("owner"))
    if st >= 400:
        try:
            from . import error_log as _el
            _el.error("relay_upstream_failed", final_err, component="gateway", origin="upstream",
                      path=path, platform=platform_id, model=model, status=st,
                      key_id=vkey.get("id"), accounts=len(accounts))
        except Exception:
            pass
    raise RelayError(st, pub_msg, pub_code)


AUTO_DEFAULT_ORDER = {
    "auto-free": ["hy4.1-flash", "hy4flash-free", "deepseek-v4.1-flash-trae"],
    "auto-speed": ["deepseek-v4.1-flash", "glm-5.3-flash"],
    "auto-performance": ["kimi-k3.1-pro-highspeed", "kimi-k3.1-pro"],
}


def auto_library(data: dict | None = None) -> dict:
    """读取用户自定义的三个自动档模型库；未配置时回退默认候选。"""
    data = data or get_platform()
    cfg = data.get("autoModeLibrary") or {}
    out = {}
    for aid in ("auto-free", "auto-speed", "auto-performance"):
        vals = cfg.get(aid)
        if isinstance(vals, list) and any(str(v).strip() for v in vals):
            out[aid] = [str(v).strip() for v in vals if str(v).strip()]
        else:
            out[aid] = list(AUTO_DEFAULT_ORDER[aid])
    return out


def _auto_candidates(model: str) -> list[dict]:
    """自动档候选：优先使用用户在 autoModeLibrary 中自定义的顺序，逐个尝试直到成功。"""
    data = get_platform()
    library = auto_library(data)
    if model not in library:
        return []
    cache = _load_catalog()
    out: list[dict] = []
    seen: set[str] = set()
    for raw in library[model]:
        rid = str(raw).strip()
        if not rid or rid in seen:
            continue
        seen.add(rid)
        if rid in cache:
            entry = cache[rid]
            if entry.get("alias"):
                # 带平台后缀的 ID 精确匹配（如 xxx-trae / xxx-wb）
                out.append(entry)
                continue
            # 基础 ID：展开为该模型在各平台上的别名候选（trae 优先）
            aliases = [e for k, e in cache.items() if k != rid and e.get("id") == rid and e.get("platform") and e.get("alias")]
            if aliases:
                aliases.sort(key=lambda e: (0 if e.get("platform") == "trae" else 1,))
                out.extend(aliases)
            else:
                out.append(entry)
            continue
        entry = cache.get(rid)
        if entry:
            out.append(entry)
    return out


def _load_catalog() -> dict:
    data = get_platform()
    models = data.get("models") or {}
    entries = models.get("entries", []) if isinstance(models, dict) else (models if isinstance(models, list) else [])
    out: dict[str, dict] = {}
    for e in entries:
        if not isinstance(e, dict) or not e.get("exposed"):
            continue
        bid = e.get("id") or e.get("modelId")
        if not bid:
            continue
        bindings = {p: b for p, b in (e.get("bindings") or {}).items()
                    if isinstance(b, dict) and b.get("enabled", True) is not False}
        if not isinstance(bindings, dict) or not bindings:
            continue
        first = next(iter(bindings.values()), {}) if isinstance(bindings, dict) else {}
        up = first.get("upstream") or {}
        if not up.get("baseUrl"):
            for u in data.get("upstreams", []):
                if u.get("enabled", True) and u.get("baseUrl"):
                    up = {"baseUrl": u["baseUrl"], "apiKey": u.get("apiKey") or u.get("key") or ""}
                    break
        out[str(bid)] = {"id": bid, "platform": next(iter(bindings), "") if isinstance(bindings, dict) else "",
                         "upstreamModel": first.get("modelId") or bid, "upstream": up,
                         "binding": first, "alias": False, "tag": "",
                         "rotation": e.get("rotation") if isinstance(e.get("rotation"), dict) else {}}
        for p, b in (bindings.items() if isinstance(bindings, dict) else []):
            tag = _platform_tag(p)
            bup = b.get("upstream") or up
            if not bup.get("baseUrl"):
                for u in data.get("upstreams", []):
                    if u.get("enabled", True) and u.get("baseUrl"):
                        bup = {"baseUrl": u["baseUrl"], "apiKey": u.get("apiKey") or u.get("key") or ""}
                        break
            out[f"{bid}-{tag}"] = {"id": bid, "platform": p, "upstreamModel": b.get("modelId") or bid, "upstream": bup,
                                   "binding": b, "alias": True, "tag": tag,
                                   "rotation": e.get("rotation") if isinstance(e.get("rotation"), dict) else {}}
            # 限时免费模型：对外 id 带 -free 后缀（与 _model_item 的公开 id 一致），可被请求直接解析
            try:
                from .model_catalog import _promo_active_binding
                if _promo_active_binding(b):
                    out[f"{bid}-{tag}-free"] = {"id": bid, "platform": p, "upstreamModel": b.get("modelId") or bid,
                                                "upstream": bup, "binding": b, "alias": True, "tag": tag,
                                                "limitedFree": True,
                                                "rotation": e.get("rotation") if isinstance(e.get("rotation"), dict) else {}}
            except Exception:
                pass
    return out


def _parse_reset_simple(msg: str) -> int | None:
    """从上游 429 文案解析“重置于 YYYY-MM-DD HH:MM:SS UTC+8”→ 绝对毫秒时间戳。"""
    import datetime, re as _re
    m = _re.search(r"(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?", str(msg or ""))
    if not m:
        return None
    try:
        y, mo, d, h, mi = (int(x) for x in m.groups()[:5])
        sec = int(m.group(6) or 0)
        dt = datetime.datetime(y, mo, d, h, mi, sec, tzinfo=datetime.timezone(datetime.timedelta(hours=8)))
        until = int(dt.timestamp() * 1000)
        return until if until > int(time.time() * 1000) else None
    except Exception:
        return None


def _freeze_account_model(acc: dict, model_id: str, reason: str, error: str, until_ms: int | None) -> None:
    """把「账号-模型」写入 platform.json 的 accountModelFreeze，供限流冻结看板与冷却倒计时展示。"""
    try:
        from .platform_state import update_platform
        aid = acc.get("id") or acc.get("accountId")
        key = f"{aid}\x00{model_id}"

        def _apply(data: dict) -> int:
            fm = data.get("accountModelFreeze")
            if not isinstance(fm, dict):
                fm = {}
                data["accountModelFreeze"] = fm
            prev = fm.get(key) if isinstance(fm.get(key), dict) else {}
            now = int(time.time() * 1000)
            until = until_ms if until_ms and until_ms > now else now + int(
                (data.get("settings") or {}).get("accountModelCooldownMs") or 1800000)
            fm[key] = {"accountId": aid, "platform": acc.get("platform") or "", "account": acc.get("account"),
                       "accountIdText": acc.get("accountId"), "modelId": model_id,
                       "modelKey": str(model_id).lower(), "reason": reason, "error": str(error or "")[:300],
                       "consecutiveFreezes": int(prev.get("consecutiveFreezes") or 0) + 1,
                       "frozenAt": prev.get("frozenAt") or time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
                       "frozenUntil": int(until)}
            return 1

        update_platform(_apply)
    except Exception:
        pass
