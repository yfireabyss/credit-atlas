"""WorkBuddy 用量明细与余额/额度包采集（由供应商插件提供，供核心 poll/now 使用）。"""
from __future__ import annotations
import json, math, os, time
from datetime import datetime, timedelta, timezone
import httpx

from ._core import core
from . import _data_paths
from . import direct

CST = timezone(timedelta(hours=8))


def _log_error(event: str, exc: BaseException | str | None = None, **context) -> None:
    """统一错误日志（PLUGIN_SPEC 第 10 节）：插件异常不得静默 pass。"""
    try:
        core("error_log").error(event, exc, component="workbuddy", plugin_id="workbuddy",
                                origin="plugin", **context)
    except Exception:
        pass


def _p2(ms: float) -> str:
    return datetime.fromtimestamp(ms / 1000.0, CST).strftime("%Y-%m-%d %H:%M:%S")


def _local_parts(ts: float) -> tuple[str, int]:
    d = datetime.fromtimestamp(ts, CST)
    return d.strftime("%Y-%m-%d"), d.hour


def _display_name(raw: str, uid: str = "") -> str:
    settings = core("config").settings
    try:
        m = json.load(open(_data_paths.resolve_read("phone-map.json"), encoding="utf-8"))
        for key in ("workbuddy", "WorkBuddy"):
            mp = m.get(key) or {}
            if uid and mp.get(uid):
                return str(mp[uid])
            if raw and mp.get(raw):
                return str(mp[raw])
    except Exception as exc:
        _log_error("workbuddy_phone_map_read_failed", exc, uid=uid)
    return raw


def _headers(doc: dict) -> tuple[str, dict]:
    auth = doc.get("auth") or {}
    base = "https://www.workbuddy.ai" if ".workbuddy.ai" in str(auth.get("domain") or "") else "https://www.codebuddy.cn"
    return base, {
        "Authorization": f"Bearer {auth.get('accessToken') or ''}",
        "Accept": "application/json", "Content-Type": "application/json",
        "X-User-Id": str((doc.get("account") or {}).get("uid") or ""),
        "X-Domain": str(auth.get("domain") or ""),
        "X-Client-Platform": "web", "X-No-User-Id": "1", "X-No-Enterprise-Id": "1", "X-No-Department-Info": "1",
        "Origin": base, "Referer": base + "/", "User-Agent": "WorkBuddy",
    }


def _docs() -> list[dict]:
    settings = core("config").settings
    d = os.path.join(settings.cred_dir, "workbuddy-vault", "cn")
    out = []
    try:
        names = [n for n in os.listdir(d) if n.endswith(".json")]
    except OSError:
        return out
    for name in names:
        try:
            doc = json.load(open(os.path.join(d, name), encoding="utf-8"))
            if (doc.get("auth") or {}).get("accessToken") and (doc.get("account") or {}).get("uid"):
                doc["_file"] = name
                out.append(doc)
        except Exception as exc:
            _log_error("workbuddy_vault_doc_read_failed", exc, file=name)
            continue
    return out


async def _retry(fn, tries: int = 3):
    last = None
    for i in range(tries):
        try:
            return await fn()
        except Exception as exc:
            last = exc
            if i < tries - 1:
                import asyncio
                await asyncio.sleep(0.4 * (i + 1) * 2)
    raise last


async def collect_usage(days: int = 30) -> dict:
    """返回 {rows: [...], errors: [...]}；失败账号只记录错误，不中断其它账号。"""
    rows: list[dict] = []
    errors: list[str] = []
    timeout = httpx.Timeout(connect=20.0, read=45.0, write=20.0, pool=20.0)
    now = time.time() * 1000
    async with httpx.AsyncClient(timeout=timeout) as client:
        for doc in _docs():
            base, headers = _headers(doc)
            nickname = (doc.get("account") or {}).get("nickname") or (doc.get("account") or {}).get("uid") or ""
            uid = (doc.get("account") or {}).get("uid") or ""
            account = _display_name(nickname, uid)
            page_num, total_pages = 1, 1
            while page_num <= min(total_pages, 40):
                try:
                    async def _fetch(pn=page_num):
                        r = await client.post(f"{base}/billing/meter/get-user-request-usage", headers=headers, json={
                            "startTime": _p2(now - days * 86400000), "endTime": _p2(now),
                            "pageNum": pn, "pageSize": 500, "type": "day"})
                        if r.status_code >= 400:
                            raise RuntimeError(f"HTTP {r.status_code}")
                        return r.json()
                    payload = await _retry(_fetch)
                except Exception as exc:
                    errors.append(f"WorkBuddy/{nickname} p{page_num}: {str(exc)[:100]}")
                    break
                data = payload.get("data") if isinstance(payload, dict) else {}
                batch = (data or {}).get("data") if isinstance(data, dict) else None
                if isinstance(data, dict) and data.get("total"):
                    try:
                        total_pages = math.ceil(float(data.get("total") or 0) / 500)
                    except Exception:
                        total_pages = 1
                if not isinstance(batch, list) or not batch:
                    break
                for row in batch:
                    if not isinstance(row, dict):
                        continue
                    dt = str(row.get("requestTime") or "")
                    try:
                        ts = datetime.strptime(dt.replace("T", " ")[:19], "%Y-%m-%d %H:%M:%S").replace(tzinfo=CST).timestamp()
                    except Exception:
                        ts = 0.0
                    date, hour = _local_parts(ts) if ts else (_p2(now)[:10], 0)
                    rows.append({
                        "platform": "WorkBuddy", "account": account, "accountId": uid,
                        "ts": ts, "date": date, "hour": hour,
                        "credit": float(row.get("credit") or 0),
                        "model": row.get("model") or "", "session": row.get("requestId") or "",
                        "client": row.get("client") or "",
                        "prompt": str(row.get("inputTrunc") or row.get("input") or "")[:120],
                    })
                page_num += 1
    return {"rows": rows, "errors": errors}


async def collect_balances() -> dict:
    """返回 {balances, expireLots, grantedLots, errors}。"""
    balances: list[dict] = []; lots: list[dict] = []; granted: list[dict] = []; errors: list[str] = []
    timeout = httpx.Timeout(connect=20.0, read=45.0, write=20.0, pool=20.0)
    now = time.time() * 1000
    async with httpx.AsyncClient(timeout=timeout) as client:
        for doc in _docs():
            base, headers = _headers(doc)
            nickname = (doc.get("account") or {}).get("nickname") or (doc.get("account") or {}).get("uid") or doc.get("_file", "").replace(".json", "")
            uid = (doc.get("account") or {}).get("uid") or ""
            account = _display_name(nickname, uid)
            try:
                async def _fetch():
                    r = await client.post(f"{base}/v2/billing/meter/get-user-resource", headers=headers, json={
                        "PageNumber": 1, "PageSize": 100, "ProductCode": "p_tcaca", "Status": [0, 3],
                        "PackageEndTimeRangeBegin": _p2(now), "PackageEndTimeRangeEnd": _p2(now + 365 * 86400000)})
                    if r.status_code >= 400:
                        raise RuntimeError(f"HTTP {r.status_code}")
                    return r.json()
                payload = await _retry(_fetch)
            except Exception as exc:
                errors.append(f"WB余额/{nickname}: {str(exc)[:80]}")
                continue
            d = ((payload or {}).get("data") or {})
            data = (d.get("Response") or {}).get("Data") if isinstance(d, dict) else None
            if not isinstance(data, dict):
                data = d.get("Data") if isinstance(d, dict) and isinstance(d.get("Data"), dict) else {}
            accts = data.get("Accounts") if isinstance(data, dict) else []
            total, nearest = 0.0, None
            for a in accts if isinstance(accts, list) else []:
                if not isinstance(a, dict):
                    continue
                cap_size = float(a.get("CapacitySizePrecise") or a.get("CapacitySize") or 0)
                cyc_size = float(a.get("CycleCapacitySizePrecise") or a.get("CycleCapacitySize") or 0)
                is_periodic = cyc_size > 0 and cyc_size < cap_size
                remain = float((a.get("CycleCapacityRemainPrecise") or a.get("CycleCapacityRemain") or 0)) if is_periodic else float(
                    a.get("CapacityRemainPrecise") or a.get("CycleCapacityRemain") or a.get("CapacityRemain") or 0)
                exp = 0.0 if is_periodic else float(a.get("DeductionEndTime") or 0)
                if not exp:
                    try:
                        t = datetime.strptime(str(a.get("CycleEndTime") or "").replace("T", " ")[:19], "%Y-%m-%d %H:%M:%S").replace(tzinfo=CST).timestamp() * 1000
                        if t > 0:
                            exp = t
                    except Exception:
                        exp = 0
                lot_id = str(a.get("AccountId") or a.get("ResourceId") or a.get("DealName") or "")
                label = str(a.get("PackageName") or a.get("DealName") or "积分包")
                used = float((a.get("CycleCapacityUsedPrecise") or a.get("CycleCapacityUsed") or 0) if is_periodic else (a.get("CapacityUsedPrecise") or a.get("CapacityUsed") or 0))
                size = cyc_size if is_periodic else cap_size
                if lot_id:
                    granted.append({"platform": "WorkBuddy", "account": account, "lotId": lot_id,
                                    "grantedAtMs": int(a.get("CreateTime") or 0), "granted": size if size > 0 else (remain + used), "label": label})
                if remain <= 0:
                    continue
                total += remain
                if exp and (nearest is None or exp < nearest):
                    nearest = exp
                lots.append({"platform": "WorkBuddy", "account": account, "grantedAtMs": int(a.get("CreateTime") or 0),
                             "expireAtMs": int(exp), "amount": remain, "label": label})
            balances.append({"platform": "WorkBuddy", "account": account, "accountId": uid,
                             "balance": total, "nearestExpiryMs": nearest, "status": "ok"})
    return {"balances": balances, "expireLots": lots, "grantedLots": granted, "errors": errors}
