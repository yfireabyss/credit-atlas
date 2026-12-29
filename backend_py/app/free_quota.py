"""WorkBuddy 免费模型 24h 配额窗口：记录与自动重激活（对应旧 Node #noteFreeModelWindow / #freeQuotaTick）。

- 请求成功调用 0 倍率 WorkBuddy 模型：记录 startedAt=now，nextAt=now+24h01m。
- 429 带上游重置时间：nextAt=重置时间+1分钟。
- 后台每分钟检查到点的窗口，发一次 min tokens=1 的请求重新激活 24h 计时。
"""
from __future__ import annotations
import asyncio, json, time
from datetime import datetime, timezone

from .config import settings
from .platform_state import get_platform, save_platform

_BUSY: set[str] = set()


def _now_ms() -> int:
    return int(time.time() * 1000)


def _iso_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{datetime.now(timezone.utc).microsecond // 1000:03d}Z"


def note_free_model_window(account_id: str, platform: str, model_id: str, binding: dict | None, reset_at_ms: float | None = None) -> None:
    if str(platform or "").lower() != "workbuddy":
        return
    rate = None
    if isinstance(binding, dict):
        try:
            rate = float(binding.get("creditMultiplier"))
        except Exception:
            rate = None
    if rate != 0:
        return
    data = get_platform()
    wins = data.get("freeQuotaWindows")
    if not isinstance(wins, dict):
        wins = {}
        data["freeQuotaWindows"] = wins
    key = f"{account_id}|{model_id}"
    now = _now_ms()
    w = wins.get(key) if isinstance(wins.get(key), dict) else {"accountId": account_id, "platform": "workbuddy", "modelId": model_id}
    if reset_at_ms and float(reset_at_ms) > now:
        w["nextAt"] = int(float(reset_at_ms)) + 60_000
    else:
        w["startedAt"] = now
        w["nextAt"] = now + 24 * 3600 * 1000 + 60_000
    w["updatedAt"] = _iso_now()
    wins[key] = w
    save_platform(data)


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
    except Exception:
        return None


async def free_quota_tick() -> dict:
    """到点的窗口发一次最小 token 请求，重新开始 24 小时计时。"""
    data = get_platform()
    wins = data.get("freeQuotaWindows")
    if not isinstance(wins, dict) or not wins:
        return {"checked": 0, "activated": 0}
    now = _now_ms()
    checked = activated = 0
    for key, w in list(wins.items()):
        if not isinstance(w, dict):
            continue
        next_at = float(w.get("nextAt") or 0)
        if not next_at or next_at > now or key in _BUSY:
            continue
        _BUSY.add(key)
        checked += 1
        try:
            from . import workbuddy_direct as wb
            data = get_platform()
            acc = next((a for a in (data.get("accounts") or []) if str(a.get("id")) == str(w.get("accountId")) or str(a.get("accountId")) == str(w.get("accountId"))), None)
            if not acc:
                w["nextAt"] = now + 3600_000
                continue
            found = wb.read_vault_document(settings.cred_dir, acc.get("accountId") or "")
            salt = wb.read_workbuddy_salt(settings.cred_dir, settings.data_dir)
            if not found or not salt:
                w["lastResult"] = "no vault/salt"
                w["nextAt"] = now + 600_000
                continue
            model_id = str(w.get("modelId") or "")
            try:
                res, usage = await wb.chat_complete(found["doc"], salt, model_id,
                                                    {"model": model_id, "messages": [{"role": "user", "content": "hi"}], "max_tokens": 1, "stream": False},
                                                    30000)
                w["lastAttemptAt"] = _iso_now()
                w["lastResult"] = "ok"
                w["startedAt"] = now
                w["nextAt"] = now + 24 * 3600 * 1000 + 60_000
                w["activatedCount"] = int(w.get("activatedCount") or 0) + 1
                activated += 1
            except Exception as exc:
                msg = str(exc)
                w["lastAttemptAt"] = _iso_now()
                w["lastResult"] = msg[:160]
                reset_ts = _parse_reset(msg)
                w["nextAt"] = (reset_ts + 60_000) if reset_ts else (now + 30 * 60 * 1000)
        except Exception:
            w["nextAt"] = now + 30 * 60 * 1000
        finally:
            _BUSY.discard(key)
    data = get_platform()
    data["freeQuotaWindows"] = wins
    save_platform(data)
    return {"checked": checked, "activated": activated}


async def free_quota_scheduler_loop():
    await asyncio.sleep(20)
    while True:
        try:
            await free_quota_tick()
        except Exception:
            pass
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            return
