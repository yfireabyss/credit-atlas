"""用量与余额采集编排（核心）：通过供应商插件 collect_usage / collect_balances 钩子采集并写入 MySQL。

表：credits_detail / balances / expire_lots / granted_lots / poll_log（既有 credit_mcp 表结构）。
"""
from __future__ import annotations
import asyncio, time
from datetime import datetime, timezone
from .db import db
from .config import settings
from . import provider_hub
from . import plugin_runtime

_LOCK = None
_LOCK_LOOP = None


def _get_lock() -> asyncio.Lock:
    global _LOCK, _LOCK_LOOP
    loop = asyncio.get_running_loop()
    if _LOCK is None or _LOCK_LOOP is not loop:
        _LOCK = asyncio.Lock(); _LOCK_LOOP = loop
    return _LOCK


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def _write_rows(rows: list[dict], poll_at: str) -> int:
    if not rows:
        return 0
    now_ms = int(time.time() * 1000)
    sql = ("INSERT INTO credits_detail (platform,account,account_id,month,ts,date,hour,credit,model,session,"
           "cache_read,cache_write,input_tokens,output_tokens,cost_money,client,prompt,calls,poll_at,fetched_at_ms) "
           "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) "
           "ON DUPLICATE KEY UPDATE account_id=VALUES(account_id),month=VALUES(month),ts=VALUES(ts),date=VALUES(date),"
           "hour=VALUES(hour),credit=VALUES(credit),model=VALUES(model),cache_read=VALUES(cache_read),"
           "cache_write=VALUES(cache_write),input_tokens=VALUES(input_tokens),output_tokens=VALUES(output_tokens),"
           "cost_money=VALUES(cost_money),client=VALUES(client),prompt=VALUES(prompt),calls=VALUES(calls),"
           "poll_at=VALUES(poll_at),fetched_at_ms=VALUES(fetched_at_ms)")
    params = []
    for r in rows:
        try:
            date = str(r.get("date") or "")[:10]
            params.append((
                str(r.get("platform") or ""), str(r.get("account") or ""), str(r.get("accountId") or ""),
                date[:7], float(r.get("ts") or 0), date, int(r.get("hour") or 0), float(r.get("credit") or 0),
                str(r.get("model") or ""), str(r.get("session") or ""),
                int(r.get("cacheRead") or 0), int(r.get("cacheWrite") or 0),
                int(r.get("inputTokens") or 0), int(r.get("outputTokens") or 0), float(r.get("costMoney") or 0),
                str(r.get("client") or ""), str(r.get("prompt") or "")[:2000], 1, poll_at, now_ms,
            ))
        except Exception:
            continue
    if not params:
        return 0
    for i in range(0, len(params), 500):
        try:
            db.executemany(sql, params[i:i + 500])
        except Exception as exc:
            try:
                from . import error_log as _el
                _el.error("credits_detail_write_failed", exc, component="collectors", origin="core", rows=len(params[i:i+500]))
            except Exception:
                pass
    return len(params)


def _write_balances(balances: list[dict], poll_at: str) -> int:
    if not balances:
        return 0
    sql = ("INSERT INTO balances (platform,account,account_id,balance,nearest_expiry_ms,status,poll_at) "
           "VALUES (%s,%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE account_id=VALUES(account_id),"
           "balance=VALUES(balance),nearest_expiry_ms=VALUES(nearest_expiry_ms),status=VALUES(status)")
    params = [(str(b.get("platform") or ""), str(b.get("account") or ""), str(b.get("accountId") or ""),
               float(b.get("balance") or 0), b.get("nearestExpiryMs"), str(b.get("status") or "ok"), poll_at)
              for b in balances]
    try:
        db.executemany(sql, params)
    except Exception as exc:
        try:
            from . import error_log as _el
            _el.error("balances_write_failed", exc, component="collectors", origin="core", rows=len(params))
        except Exception:
            pass
    return len(params)


def _sync_expire_lots(lots: list[dict], active_platforms: list[str], poll_at: str) -> int:
    for platform in active_platforms:
        try:
            db.execute("DELETE FROM expire_lots WHERE platform=%s", (platform,))
        except Exception:
            pass
    if not lots:
        return 0
    sql = ("INSERT INTO expire_lots (platform,account,granted_at_ms,expire_at_ms,amount,label,poll_at) "
           "VALUES (%s,%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE expire_at_ms=VALUES(expire_at_ms),"
           "amount=VALUES(amount),label=VALUES(label),poll_at=VALUES(poll_at)")
    params = [(str(x.get("platform") or ""), str(x.get("account") or ""), int(x.get("grantedAtMs") or 0),
               int(x.get("expireAtMs") or 0), float(x.get("amount") or 0), str(x.get("label") or ""), poll_at)
              for x in lots]
    try:
        db.executemany(sql, params)
    except Exception:
        pass
    return len(params)


def _write_granted_lots(lots: list[dict], poll_at: str) -> int:
    if not lots:
        return 0
    sql = ("INSERT INTO granted_lots (platform,account,lot_id,granted_at_ms,granted,label,poll_at) "
           "VALUES (%s,%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE granted_at_ms=VALUES(granted_at_ms),"
           "granted=VALUES(granted),label=VALUES(label),poll_at=VALUES(poll_at)")
    params = []
    for x in lots:
        lot_id = str(x.get("lotId") or "")
        if not lot_id:
            continue
        params.append((str(x.get("platform") or ""), str(x.get("account") or ""), lot_id,
                       int(x.get("grantedAtMs") or 0), float(x.get("granted") or 0),
                       str(x.get("label") or ""), poll_at))
    if not params:
        return 0
    try:
        db.executemany(sql, params)
    except Exception:
        pass
    return len(params)


async def run_poll_once() -> dict:
    """手动/定时采集入口：并发调用所有注册了 collect_* 钩子的供应商插件；不可重入。"""
    lock = _get_lock()
    if lock.locked():
        return {"ok": True, "skipped": True, "message": "上一轮采集仍在运行"}
    async with lock:
        started_iso = _now_iso()
        t0 = time.monotonic()
        rows: list[dict] = []
        balances: list[dict] = []
        lots: list[dict] = []
        granted: list[dict] = []
        errors: list[str] = []
        counts: dict[str, int] = {}
        hooks = provider_hub.all()
        days = int(getattr(settings, "days", 30) or 30)

        async def _call(name: str, fn):
            try:
                return await asyncio.wait_for(fn(days) if name == "collect_usage" else fn(), timeout=180)
            except Exception as exc:
                errors.append(f"{name}: {str(exc)[:140]}")
                return None

        usage_jobs = []
        for pid, hook in hooks.items():
            fn = hook.get("collect_usage")
            if callable(fn):
                usage_jobs.append((pid, _call("collect_usage", fn)))
        bal_jobs = []
        for pid, hook in hooks.items():
            fn = hook.get("collect_balances")
            if callable(fn):
                bal_jobs.append((pid, _call("collect_balances", fn)))
        # 先采集并写入本轮余额/额度包，再采 usage：有些供应商插件（如 MiniMax）的
        # collect_usage 用「上一轮余额 → 本轮余额」差分推导消耗，必须读到刚写入的快照。
        if bal_jobs:
            for pid, res in zip([p for p, _ in bal_jobs], await asyncio.gather(*[f for _, f in bal_jobs], return_exceptions=False)):
                if isinstance(res, dict):
                    balances.extend(res.get("balances") or [])
                    lots.extend(res.get("expireLots") or [])
                    granted.extend(res.get("grantedLots") or [])
                    errors.extend(res.get("errors") or [])
        _write_balances(balances, started_iso)
        active_platforms = sorted({str(b.get("platform") or "") for b in balances if b.get("platform")})
        _sync_expire_lots(lots, active_platforms, started_iso)
        _write_granted_lots(granted, started_iso)
        if usage_jobs:
            for pid, res in zip([p for p, _ in usage_jobs], await asyncio.gather(*[f for _, f in usage_jobs], return_exceptions=False)):
                if isinstance(res, dict):
                    rows.extend(res.get("rows") or [])
                    errors.extend(res.get("errors") or [])
                    counts[pid] = counts.get(pid, 0) + len(res.get("rows") or [])
        written = _write_rows(rows, started_iso)
        elapsed_ms = int((time.monotonic() - t0) * 1000)
        finished_iso = _now_iso()
        try:
            db.execute(
                "INSERT INTO poll_log (started_at,finished_at,elapsed_ms,trae_rows,wb_rows,mm_rows,balance_rows) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s)",
                (started_iso, finished_iso, elapsed_ms, int(counts.get("trae", 0)), int(counts.get("workbuddy", 0)),
                 int(counts.get("minimax", 0)), len(balances)),
            )
        except Exception:
            pass
        return {"ok": True, "at": started_iso, "elapsed": elapsed_ms, "rows": written,
                "counts": {"rows": written, "balances": len(balances), "expireLots": len(lots),
                           "grantedLots": len(granted), **counts},
                "errors": errors[:100]}


async def _poll_interval_loop():
    """后台定时间隔采集（POLL_MS，默认 10 分钟）：首次延迟 30 秒，避免与启动争抢资源。"""
    try:
        await asyncio.sleep(30)
    except asyncio.CancelledError:
        return
    while True:
        try:
            r = await run_poll_once()
            plugin_runtime.HOT_RELOAD_STATE["lastPoll"] = r.get("at")
        except Exception:
            pass
        try:
            await asyncio.sleep(max(60000, int(settings.poll_ms or 600000)) / 1000.0)
        except asyncio.CancelledError:
            return

