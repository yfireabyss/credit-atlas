"""Trae 用量明细与余额/额度包采集（由供应商插件提供，供核心 poll/now 使用）。"""
from __future__ import annotations
import json, os, time, uuid
from datetime import datetime, timedelta, timezone
import httpx

from ._core import core
from . import _data_paths
from . import direct

CST = timezone(timedelta(hours=8))
TRAE_APP_ID = "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8"


def _log_error(event: str, exc: BaseException | str | None = None, **context) -> None:
    """统一错误日志（PLUGIN_SPEC 第 10 节）：插件异常不得静默 pass。"""
    try:
        core("error_log").error(event, exc, component="trae", plugin_id="trae",
                                origin="plugin", **context)
    except Exception:
        pass


def _local_parts(ts: float) -> tuple[str, int]:
    d = datetime.fromtimestamp(ts, CST)
    return d.strftime("%Y-%m-%d"), d.hour


def _display_name(raw: str, uid: str = "") -> str:
    settings = core("config").settings
    try:
        m = json.load(open(_data_paths.resolve_read("phone-map.json"), encoding="utf-8"))
        for key in ("trae", "Trae"):
            mp = m.get(key) or {}
            if uid and mp.get(uid):
                return str(mp[uid])
            if raw and mp.get(raw):
                return str(mp[raw])
    except Exception as exc:
        _log_error("trae_phone_map_read_failed", exc, uid=uid)
    return raw


def _headers(cred: dict) -> dict:
    rid = str(uuid.uuid4())
    trace = rid.replace("-", "")[:32]
    token = cred.get("accessToken") or ""
    return {
        "Authorization": f"Cloud-IDE-JWT {token}", "X-Ide-Token": token, "x-plugin-channel": "icube-ai",
        "User-Agent": "Trae/0.1.51", "x-app-id": TRAE_APP_ID, "x-app-version-code": "0.1.51",
        "x-ide-version-code": "0.1.51", "x-custom-trace-id": trace, "request-traffic-type": "prod",
        "Content-Type": "application/json", "Origin": "https://www.trae.cn", "Referer": "https://www.trae.cn/",
    }


def _creds() -> list[dict]:
    settings = core("config").settings
    try:
        pool = json.load(open(os.path.join(settings.cred_dir, ".trae-auth.cn.json"), encoding="utf-8"))
    except Exception:
        return []
    by_id = {}
    for c in pool.get("credentials") or []:
        if not isinstance(c, dict) or not c.get("accessToken"):
            continue
        key = str(c.get("userId") or c.get("accountName") or c.get("accessToken"))
        prev = by_id.get(key)
        if prev is None or float(c.get("expiresAtMs") or 0) > float(prev.get("expiresAtMs") or 0):
            by_id[key] = c
    return list(by_id.values())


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
    rows: list[dict] = []; errors: list[str] = []
    timeout = httpx.Timeout(connect=20.0, read=45.0, write=20.0, pool=20.0)
    now = int(time.time()); start = now - days * 86400
    async with httpx.AsyncClient(timeout=timeout) as client:
        for cred in _creds():
            host = str(cred.get("host") or "https://api.trae.cn").rstrip("/")
            name = str(cred.get("accountName") or cred.get("userId") or "")
            uid = str(cred.get("userId") or "")
            account = _display_name(name, uid)
            headers = _headers(cred)
            page, total, pages = 1, 0, 0
            while page <= 60:
                try:
                    async def _fetch(pn=page):
                        r = await client.post(f"{host}/trae/api/v1/pay/query_user_usage_group_by_session", headers=headers, json={
                            "start_time": start, "end_time": now, "page_size": 50, "page_num": pn, "usage_type": [7]})
                        if r.status_code >= 400:
                            raise RuntimeError(f"HTTP {r.status_code}")
                        return r.json()
                    payload = await _retry(_fetch)
                except Exception as exc:
                    errors.append(f"Trae/{name} p{page}: {str(exc)[:100]}")
                    break
                batch = payload.get("user_usage_group_by_sessions") if isinstance(payload, dict) else None
                if not isinstance(batch, list) or not batch:
                    break
                pages += 1
                for row in batch:
                    if not isinstance(row, dict):
                        continue
                    ts = float(row.get("usage_time") or 0)
                    date, hour = _local_parts(ts) if ts else (datetime.now(CST).strftime("%Y-%m-%d"), 0)
                    ex = row.get("extra_info") if isinstance(row.get("extra_info"), dict) else {}
                    rows.append({
                        "platform": "Trae", "account": account, "accountId": uid,
                        "ts": ts, "date": date, "hour": hour,
                        "credit": float(row.get("credits_float") or row.get("amount_float") or 0),
                        "model": row.get("model_name") or "", "session": row.get("session_id") or "",
                        "prompt": str(row.get("user_input_preview") or "")[:120],
                        "costMoney": float(row.get("cost_money_float") or 0),
                        "cacheRead": int(float(ex.get("cache_read_token") or 0)),
                        "cacheWrite": int(float(ex.get("cache_write_token") or 0)),
                        "inputTokens": int(float(ex.get("input_token") or 0)),
                        "outputTokens": int(float(ex.get("output_token") or 0)),
                    })
                total += len(batch)
                if total >= int(payload.get("total") or 0):
                    break
                page += 1
    return {"rows": rows, "errors": errors}


def _nearest_expiry(packs) -> float | None:
    nearest = None
    for p in packs if isinstance(packs, list) else []:
        if not isinstance(p, dict):
            continue
        ebi = p.get("entitlement_base_info") if isinstance(p.get("entitlement_base_info"), dict) else {}
        end = float(p.get("expire_time") or ebi.get("end_time") or 0) * 1000
        limit_raw = (ebi.get("quota") or {}).get("credits_limit")
        used = float((p.get("usage") or {}).get("credits_amount") or 0)
        try:
            limit = float(limit_raw)
        except Exception:
            limit = None
        remain = max(0.0, limit - used) if limit is not None else 0.0
        if remain <= 0 or not end:
            continue
        if nearest is None or end < nearest:
            nearest = end
    return nearest


async def collect_balances() -> dict:
    balances: list[dict] = []; lots: list[dict] = []; granted: list[dict] = []; errors: list[str] = []
    timeout = httpx.Timeout(connect=20.0, read=45.0, write=20.0, pool=20.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        for cred in _creds():
            host = str(cred.get("host") or "https://api.trae.cn").rstrip("/")
            name = str(cred.get("accountName") or cred.get("userId") or "")
            uid = str(cred.get("userId") or "")
            account = _display_name(name, uid)
            headers = _headers(cred)
            try:
                async def _fetch():
                    r = await client.post(f"{host}/trae/api/v2/pay/web_user_ent_usage", headers=headers, json={"require_usage": True})
                    if r.status_code >= 400:
                        raise RuntimeError(f"HTTP {r.status_code}")
                    return r.json()
                res = await _retry(_fetch)
            except Exception as exc:
                errors.append(f"Trae余额/{name}: {str(exc)[:80]}")
                continue
            packs = res.get("user_entitlement_pack_list") if isinstance(res, dict) else []
            packs = packs if isinstance(packs, list) else []
            for p in packs:
                if not isinstance(p, dict):
                    continue
                ebi = p.get("entitlement_base_info") if isinstance(p.get("entitlement_base_info"), dict) else {}
                end = float(p.get("expire_time") or ebi.get("end_time") or 0) * 1000
                limit_raw = (ebi.get("quota") or {}).get("credits_limit")
                used = float((p.get("usage") or {}).get("credits_amount") or 0)
                try:
                    limit = float(limit_raw)
                except Exception:
                    limit = None
                remain = max(0.0, limit - used) if limit is not None else 0.0
                label = f"{p.get('group_name') or ''} {p.get('display_desc') or ''}".strip() or "积分包"
                lot_id = str(ebi.get("entitlement_id") or p.get("source_id") or "")
                if lot_id and limit is not None and limit > 0:
                    granted.append({"platform": "Trae", "account": account, "lotId": lot_id,
                                    "grantedAtMs": int(float(ebi.get("start_time") or 0) * 1000),
                                    "granted": limit, "label": label})
                if not end or remain <= 0:
                    continue
                lots.append({"platform": "Trae", "account": account,
                             "grantedAtMs": int(float(ebi.get("start_time") or 0) * 1000),
                             "expireAtMs": int(end), "amount": remain, "label": label})
            balances.append({"platform": "Trae", "account": account, "accountId": uid,
                             "balance": float(res.get("total_balance") or 0) if isinstance(res, dict) else 0,
                             "nearestExpiryMs": _nearest_expiry(packs), "status": "ok"})
    return {"balances": balances, "expireLots": lots, "grantedLots": granted, "errors": errors}
