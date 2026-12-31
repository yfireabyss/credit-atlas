"""WorkBuddy 免费模型 24h 配额窗口：记录与自动重激活（由 WorkBuddy 供应商插件提供）。"""
from __future__ import annotations
import asyncio, time
from datetime import datetime, timezone

from ._core import core

_BUSY: set[str] = set()


def _now_ms() -> int:
    return int(time.time() * 1000)


def _iso_now() -> str:
    d = datetime.now(timezone.utc)
    return d.strftime("%Y-%m-%dT%H:%M:%S.") + f"{d.microsecond // 1000:03d}Z"


def _parse_reset(text: str) -> int | None:
    import re
    m = re.search(r"(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})", text or "")
    if not m:
        return None
    try:
        dt = datetime.strptime(m.group(1).replace("T", " "), "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
        # 文案里的时间通常是 UTC+8
        ts = int(dt.timestamp() * 1000) - 8 * 3600 * 1000
        return ts if ts > _now_ms() else None
    except Exception as exc:
        _log_error("workbuddy_free_quota_reset_parse_failed", exc, text=str(text)[:120])
        return None


def note_free_model_window(account_id: str, platform: str, model_id: str, binding: dict | None, reset_at_ms: float | None = None) -> None:
    if str(platform or "").lower() != "workbuddy":
        return
    rate = None
    if isinstance(binding, dict):
        try:
            rate = float(binding.get("creditMultiplier"))
        except Exception as exc:
            _log_error("workbuddy_free_quota_rate_parse_failed", exc, modelId=str(model_id))
            rate = None
    if rate != 0:
        return
    ps = core("platform_state")
    key = f"{account_id}|{model_id}"
    now = _now_ms()

    def _mut(data):
        wins = data.get("freeQuotaWindows")
        if not isinstance(wins, dict):
            wins = {}
            data["freeQuotaWindows"] = wins
        w = wins.get(key) if isinstance(wins.get(key), dict) else {"accountId": account_id, "platform": "workbuddy", "modelId": model_id}
        if reset_at_ms and float(reset_at_ms) > now:
            w["nextAt"] = int(float(reset_at_ms)) + 60_000
        else:
            w["startedAt"] = now
            w["nextAt"] = now + 24 * 3600 * 1000 + 60_000
        w["updatedAt"] = _iso_now()
        wins[key] = w
        return True

    ps.update_platform(_mut)


async def free_quota_tick() -> dict:
    """到点的窗口发一次最小 token 请求，重新开始 24 小时计时。"""
    ps = core("platform_state")
    data = ps.get_platform()
    wins = data.get("freeQuotaWindows")
    if not isinstance(wins, dict) or not wins:
        return {"checked": 0, "activated": 0}
    now = _now_ms()
    checked = activated = 0
    touched: dict[str, dict] = {}
    for key, w in list(wins.items()):
        if not isinstance(w, dict):
            continue
        next_at = float(w.get("nextAt") or 0)
        if not next_at or next_at > now or key in _BUSY:
            continue
        _ps0 = ps.get_platform()
        _acc0 = _accounts_mod().find_account_by_any(_ps0, str(w.get("accountId") or ""))
        # 已被判不可用的账号（停用/失效/账号级 auth 等）不发起上游请求；
        # 免费模型只受模型级 rate_limit/transient 限制，账号级 balance 不挡免费模型。
        try:
            _box = _ps0.get("accountAvailability") if isinstance(_ps0, dict) else None
            _blk = None
            if isinstance(_acc0, dict) and isinstance(_box, dict):
                _plat = str(_acc0.get("platform") or "").lower()
                _aid = str(_acc0.get("id") or _acc0.get("accountId") or "")
                _mid = str(w.get("modelId") or "").lower()
                _now = int(time.time() * 1000)
                for _key in (f"{_plat}:{_aid}:{_mid}", f"{_plat}:{_aid}:*"):
                    _rec = _box.get(_key)
                    if not isinstance(_rec, dict):
                        continue
                    _reason = str(_rec.get("reason") or "")
                    _until = int(_rec.get("recoverAtMs") or 0)
                    if _reason == "balance":
                        continue  # 账号级 balance 不挡免费模型
                    if _until == 0 or _until > _now:
                        _blk = _rec
                        break
            _unusable = (
                not isinstance(_acc0, dict)
                or _acc0.get("enabled", True) is False
                or _acc0.get("present", True) is False
                or str(_acc0.get("status") or "").lower() in ("invalid", "expired", "disabled")
                or _acc0.get("healthy") is False
                or bool(_blk)
            )
            if _unusable:
                w["lastResult"] = "account unavailable skipped"
                w["nextAt"] = now + 3600_000
                touched[key] = w
                continue
        except Exception:
            pass
        _BUSY.add(key)
        checked += 1
        try:
            from . import direct as wb
            settings = core("config").settings
            acc = _accounts_mod().find_account_by_any(ps.get_platform(), str(w.get("accountId") or ""))
            if not acc:
                w["nextAt"] = now + 3600_000
                touched[key] = w
                continue
            found = wb.read_vault_document(settings.cred_dir, acc.get("accountId") or "")
            salt = wb.read_workbuddy_salt(settings.cred_dir, settings.data_dir)
            if not found or not salt:
                w["lastResult"] = "no vault/salt"
                w["nextAt"] = now + 600_000
                touched[key] = w
                continue
            model_id = str(w.get("modelId") or "")
            try:
                await wb.chat_complete(found["doc"], salt, model_id,
                                       {"model": model_id, "messages": [{"role": "user", "content": "hi"}], "max_tokens": 1, "stream": False},
                                       30000)
                w["lastAttemptAt"] = _iso_now()
                w["lastResult"] = "ok"
                w["startedAt"] = now
                w["nextAt"] = now + 24 * 3600 * 1000 + 60_000
                w["activatedCount"] = int(w.get("activatedCount") or 0) + 1
                # 激活成功 → 该账号该模型的「额度用尽」记录立即解除，轮换重新可用。
                try:
                    _clear_model_unavailable(acc, model_id)
                except Exception:
                    pass
                activated += 1
            except Exception as exc:
                msg = str(exc)
                w["lastAttemptAt"] = _iso_now()
                w["lastResult"] = msg[:160]
                if "11140" in msg or "401 Authorization Required" in msg:
                    try:
                        from ._core import core as _core_fn
                        _av = _core_fn("availability")
                        if "11140" in msg:
                            _av.mark_unavailable(acc, None, "auth", msg, 0, scope="account",
                                                 extra={"source": "chat"})
                        else:
                            _av.mark_unavailable(acc, None, "auth", msg, 0, scope="account",
                                                 extra={"source": "chat"})
                    except Exception:
                        pass
                    w["nextAt"] = now + 24 * 3600 * 1000
                    continue
                reset_ts = _parse_reset(msg)
                w["nextAt"] = (reset_ts + 60_000) if reset_ts else (now + 30 * 60 * 1000)
        except Exception as exc:
            _log_error("workbuddy_free_quota_tick_failed", exc, key=key)
            w["nextAt"] = now + 30 * 60 * 1000
        finally:
            _BUSY.discard(key)
            touched[key] = w

    def _mut(d):
        cur = d.get("freeQuotaWindows")
        if not isinstance(cur, dict):
            cur = {}
            d["freeQuotaWindows"] = cur
        for k, v in touched.items():
            cur[k] = v
        return True

    ps.update_platform(_mut)
    return {"checked": checked, "activated": activated}


def _accounts_mod():
    return core("accounts")


def _clear_model_unavailable(acc: dict, model_id: str) -> None:
    """解除该账号该模型的模型级不可用记录（免费窗口激活成功后调用）。"""
    try:
        ps = core("platform_state")
        acc_id = str(acc.get("id") or acc.get("accountId") or "")
        plat = str(acc.get("platform") or "workbuddy").lower()
        mk = str(model_id or "").lower()

        def _mut(data):
            removed = 0
            box = data.get("accountAvailability")
            if isinstance(box, dict):
                key = f"{plat}:{acc_id}:{mk}"
                rec = box.get(key)
                if isinstance(rec, dict) and str(rec.get("reason") or "") in ("rate_limit", "transient"):
                    box.pop(key, None)
                    removed += 1
            fm = data.get("accountModelFreeze")
            if isinstance(fm, dict):
                fkey = f"{acc_id}\x00{model_id}"
                if isinstance(fm.get(fkey), dict):
                    fm.pop(fkey, None)
                    removed += 1
            return removed

        ps.update_platform(_mut)
    except Exception:
        pass


def _log_error(event: str, exc: BaseException | str | None = None, **context) -> None:
    """统一错误日志（PLUGIN_SPEC 第 10 节）：插件异常不得静默 pass。"""
    try:
        core("error_log").error(event, exc, component="workbuddy", plugin_id="workbuddy",
                                origin="plugin", **context)
    except Exception:
        pass
