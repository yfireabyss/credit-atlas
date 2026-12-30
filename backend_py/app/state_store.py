"""账号状态与账号级运行态的 MySQL 存储（行级粒度）。

背景（2026-12-30/31）：`platform.json` 是一个 21 段、428 KB 的混合状态文件，
探活、聊天、轮换、签到、续期、后台巡检……约 90 处代码都在写它。任何一处拿旧快照
整份写回，就会把别人刚改的段吃掉——先后吃掉过账号级 `auth` 记录与 `settings` 里的开关。

本模块把这些**按账号/按条目**拆成表里的一行一行，于是：

- 改 A 账号不会碰到 B 账号；
- 改 A 账号的可用性记录不会碰到 B 账号的；
- 并发的读改写由数据库的行锁与事务保证，不再依赖「谁最后写」。

存储划分：

- `account_state`：一行 = 一个账号行（整行 JSON，字段随代码演进，不必改表结构）。
- `state_entries`：一行 = 一条账号级运行态记录（可用性 / 账号-模型冻结 / 轮换计数），
  `section` 区分来源，`entry_key` 是条目主键。

`settings` 仍单独放 `settings.json`（配置量小、改动少、与运行态无关）。
"""
from __future__ import annotations

import json
import time

from .db import db

#: 账号行表：一行一个账号，整行以 JSON 存储。
ACCOUNT_DDL = """CREATE TABLE IF NOT EXISTS account_state (
    platform VARCHAR(64) NOT NULL,
    row_id VARCHAR(191) NOT NULL,
    account_id VARCHAR(191) NOT NULL DEFAULT '',
    account VARCHAR(191) NOT NULL DEFAULT '',
    data JSON NOT NULL,
    updated_at_ms BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (platform, row_id),
    KEY idx_account (platform, account_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"""

#: 账号级运行态条目表：section + entry_key 为主键。
ENTRY_DDL = """CREATE TABLE IF NOT EXISTS state_entries (
    section VARCHAR(64) NOT NULL,
    entry_key VARCHAR(191) NOT NULL,
    data JSON NOT NULL,
    updated_at_ms BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (section, entry_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"""

#: 由本模块搬到数据库里的账号级运行态段（其余段仍在 platform.json）。
ENTRY_SECTIONS = ("accountAvailability", "accountModelFreeze", "accountRotation")

_schema_ready = False


def ensure_schema() -> bool:
    """建表（幂等）。进程内只做一次。"""
    global _schema_ready
    if _schema_ready:
        return True
    try:
        db.execute(ACCOUNT_DDL)
        db.execute(ENTRY_DDL)
        _schema_ready = True
        return True
    except Exception:
        return False


def _now_ms() -> int:
    return int(time.time() * 1000)


def _row_key(row: dict) -> tuple[str, str]:
    """账号行的主键：(platform, row_id)。row_id 取行 id，没有就退回 accountId。"""
    platform = str(row.get("platform") or "").strip()
    row_id = str(row.get("id") or row.get("accountId") or "").strip()
    return platform, row_id


# ── 账号行 ────────────────────────────────────────────────────────────────────
def read_accounts() -> list[dict] | None:
    """读全部账号行；返回 None 表示 DB 不可用（调用方回落 JSON 副本）。"""
    if not ensure_schema():
        return None
    try:
        rows = db.query("SELECT data FROM account_state")
    except Exception:
        return None
    out: list[dict] = []
    for r in rows:
        raw = r.get("data")
        if isinstance(raw, (dict, list)):
            out.append(raw)
            continue
        try:
            doc = json.loads(raw)
        except Exception:
            continue
        if isinstance(doc, dict):
            out.append(doc)
    return out


def write_accounts(rows: list[dict]) -> bool:
    """写回账号行（整份列表语义：不在列表里的行会被删除）。

    删除带一道护栏：只删 `updated_at_ms` 不晚于本次写入起始时刻的行——
    另一个 worker 刚插入/更新的行不会被这次写入误删。
    """
    if not ensure_schema():
        return False
    now = _now_ms()
    try:
        payload = []
        for row in rows or []:
            if not isinstance(row, dict):
                continue
            platform, row_id = _row_key(row)
            if not platform or not row_id:
                continue
            payload.append((platform, row_id, str(row.get("accountId") or ""),
                            str(row.get("account") or ""),
                            json.dumps(row, ensure_ascii=False), now))
        if payload:
            db.executemany(
                "INSERT INTO account_state (platform, row_id, account_id, account, data, updated_at_ms) "
                "VALUES (%s, %s, %s, %s, %s, %s) "
                "ON DUPLICATE KEY UPDATE account_id=VALUES(account_id), account=VALUES(account), "
                "data=VALUES(data), updated_at_ms=VALUES(updated_at_ms)",
                payload)
        keys = {(p, r) for p, r, *_ in payload}
        cur = db.query("SELECT platform, row_id, updated_at_ms FROM account_state")
        stale = [c for c in cur
                 if (str(c.get("platform")), str(c.get("row_id"))) not in keys
                 and int(c.get("updated_at_ms") or 0) <= now]
        for c in stale:
            db.execute("DELETE FROM account_state WHERE platform=%s AND row_id=%s",
                       (c.get("platform"), c.get("row_id")))
        return True
    except Exception:
        return False


def delete_account(platform: str, row_id: str) -> bool:
    """显式删除一个账号行（删除接口用，避免靠「整份列表差集」删）。"""
    if not ensure_schema():
        return False
    try:
        db.execute("DELETE FROM account_state WHERE platform=%s AND row_id=%s", (platform, row_id))
        return True
    except Exception:
        return False


# ── 账号级运行态条目 ──────────────────────────────────────────────────────────
def read_entries(section: str) -> dict | None:
    """读一个段的全部条目（dict：entry_key → 记录）。None = DB 不可用。"""
    if not ensure_schema():
        return None
    try:
        rows = db.query("SELECT entry_key, data FROM state_entries WHERE section=%s", (section,))
    except Exception:
        return None
    out: dict = {}
    for r in rows:
        raw = r.get("data")
        if isinstance(raw, dict):
            out[str(r.get("entry_key"))] = raw
            continue
        try:
            doc = json.loads(raw)
        except Exception:
            continue
        if isinstance(doc, dict):
            out[str(r.get("entry_key"))] = doc
    return out


def write_entries(section: str, mapping: dict) -> bool:
    """写回一个段的条目（整份语义：不在表里的条目会被删除，带同样的护栏）。"""
    if not ensure_schema():
        return False
    now = _now_ms()
    try:
        payload = []
        for key, rec in (mapping or {}).items():
            if not isinstance(rec, dict):
                continue
            payload.append((section, str(key), json.dumps(rec, ensure_ascii=False), now))
        if payload:
            db.executemany(
                "INSERT INTO state_entries (section, entry_key, data, updated_at_ms) "
                "VALUES (%s, %s, %s, %s) "
                "ON DUPLICATE KEY UPDATE data=VALUES(data), updated_at_ms=VALUES(updated_at_ms)",
                payload)
        keys = {k for _, k, *_ in payload}
        cur = db.query("SELECT entry_key, updated_at_ms FROM state_entries WHERE section=%s", (section,))
        for c in cur:
            key = str(c.get("entry_key"))
            if key not in keys and int(c.get("updated_at_ms") or 0) <= now:
                db.execute("DELETE FROM state_entries WHERE section=%s AND entry_key=%s", (section, key))
        return True
    except Exception:
        return False


def delete_entry(section: str, entry_key: str) -> bool:
    if not ensure_schema():
        return False
    try:
        db.execute("DELETE FROM state_entries WHERE section=%s AND entry_key=%s", (section, entry_key))
        return True
    except Exception:
        return False
