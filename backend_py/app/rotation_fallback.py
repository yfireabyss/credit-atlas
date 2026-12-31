"""核心兜底选号：同模型候选账号中「积分余额最多」的优先。

账号行本身不带余额；余额来自 MySQL ``balances`` 表的最新快照（按平台 + 账号标识匹配），
快照做短 TTL 缓存，数据库不可用时退回账号行自带的 balance 字段 / 原始顺序，不影响转发。
插件化的策略轮换（rotation_hub）优先；只有插件缺失或出错时才用本模块。
"""
from __future__ import annotations

import time
from typing import Any

_BALANCE_TTL_SEC = 15.0
_BALANCE_CACHE: dict[str, Any] = {"at": 0.0, "map": {}}


def _as_float(v: Any) -> float | None:
    if isinstance(v, bool) or v is None:
        return None
    try:
        f = float(v)
    except Exception:
        return None
    if f != f:  # NaN
        return None
    return f


def load_balance_map(force: bool = False) -> dict[tuple[str, str, str], float]:
    """读取各平台每个账号最新一条余额快照，返回 {(platform小写, 'id'|'name', 标识小写): balance}。"""
    now = time.time()
    if not force and now - float(_BALANCE_CACHE.get("at") or 0.0) < _BALANCE_TTL_SEC:
        return _BALANCE_CACHE.get("map") or {}
    out: dict[tuple[str, str, str], float] = {}
    try:
        from .db import db
        rows = db.query(
            "SELECT b.platform, b.account, b.account_id, b.balance, b.nearest_expiry_ms "
            "FROM balances b JOIN ("
            "  SELECT platform, account, MAX(poll_at) AS mp FROM balances GROUP BY platform, account"
            ") t ON b.platform=t.platform AND b.account=t.account AND b.poll_at=t.mp"
        )
        for r in rows or []:
            if not isinstance(r, dict):
                continue
            plat = str(r.get("platform") or "").strip().lower()
            aid = str(r.get("account_id") or "").strip().lower()
            name = str(r.get("account") or "").strip().lower()
            bal = _as_float(r.get("balance"))
            if bal is not None:
                if aid:
                    out[(plat, "id", aid)] = bal
                if name:
                    out[(plat, "name", name)] = bal
            exp = _as_float(r.get("nearest_expiry_ms"))
            if exp is not None and exp > 0:
                if aid:
                    out[(plat, "expiry_id", aid)] = exp
                if name:
                    out[(plat, "expiry_name", name)] = exp
    except Exception:
        out = {}
    _BALANCE_CACHE["at"] = now
    _BALANCE_CACHE["map"] = out
    return out


def account_balance(acc: dict, bmap: dict | None = None) -> float | None:
    """账号积分余额：账号行自带 balance 优先（便于测试/上游已注入），否则查最新余额快照。"""
    inline = _as_float(acc.get("balance"))
    if inline is not None:
        return inline
    bmap = bmap if isinstance(bmap, dict) else load_balance_map()
    plat = str(acc.get("platform") or "").strip().lower()
    for kind, raw in (("id", acc.get("accountId")), ("id", acc.get("id")), ("name", acc.get("account"))):
        val = str(raw or "").strip().lower()
        if val and (plat, kind, val) in bmap:
            return bmap[(plat, kind, val)]
    return None


def _account_nearest_expiry(acc: dict, bmap: dict | None = None) -> float | None:
    v = _as_float(acc.get("packageExpiryMs"))
    if v is not None:
        return v
    # balances 表有 nearest_expiry_ms（collect 采集时写入）：自定义策略「临期优先」靠它排序。
    if isinstance(bmap, dict) and bmap:
        plat = str(acc.get("platform") or "").strip().lower()
        for kind, raw in (("expiry_id", acc.get("accountId")), ("expiry_id", acc.get("id")),
                          ("expiry_name", acc.get("account"))):
            val = str(raw or "").strip().lower()
            if val and (plat, kind, val) in bmap:
                return _as_float(bmap[(plat, kind, val)])
    return None


def with_balances(accounts: list[dict], bmap: dict | None = None) -> list[dict]:
    """把最新余额注入账号候选副本（不修改 platform.json 原始行），供策略字段 balance 使用。"""
    if isinstance(bmap, dict):
        pass
    elif any(isinstance(a, dict) and a.get("balance") is None for a in (accounts or [])):
        bmap = load_balance_map()
    else:
        bmap = {}
    out: list[dict] = []
    for a in accounts or []:
        if not isinstance(a, dict):
            continue
        row = dict(a)
        bal = account_balance(row, bmap)
        if bal is not None and row.get("balance") is None:
            row["balance"] = bal
        pe = _account_nearest_expiry(row, bmap)
        if pe is not None and row.get("packageExpiryMs") is None:
            row["packageExpiryMs"] = pe
        out.append(row)
    return out


def order_accounts(accounts: list[dict], data: dict | None = None, entry: dict | None = None) -> list[dict]:
    """兜底排序：冷却中/不健康排后 → 有积分余额的按余额降序 → 其余保持原顺序（稳定）。"""
    items = [a for a in (accounts or []) if isinstance(a, dict)]
    if not items:
        return []
    data = data if isinstance(data, dict) else {}
    if items and all(isinstance(a.get("balance"), (int, float)) and not isinstance(a.get("balance"), bool) for a in items):
        bmap = {}
    else:
        bmap = load_balance_map()
    now = time.time()
    states = data.get("accountRotation") if isinstance(data.get("accountRotation"), dict) else {}

    def tier(a: dict):
        cid = str(a.get("id") or a.get("accountId") or "")
        row_cd = float(a.get("cooldownUntil") or 0) / 1000.0
        cooling = 1 if row_cd > now else 0
        unhealthy = 1 if a.get("healthy") is False else 0
        return (cooling, unhealthy)

    def last_used(a: dict):
        rec = states.get(f"{a.get('platform') or ''}:{a.get('id') or a.get('accountId') or ''}")
        v = rec.get("lastUsedAt") if isinstance(rec, dict) else None
        return float(v) if isinstance(v, (int, float)) else 0.0

    def sort_key(a: dict):
        bal = account_balance(a, bmap)
        return (tier(a), 0 if bal is not None else 1, -(bal if bal is not None else 0.0), last_used(a))

    # Python 的 sort 稳定：余额与时间都相同则保持调用方（账号池）原始顺序
    return sorted(items, key=sort_key)
