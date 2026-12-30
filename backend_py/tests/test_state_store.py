"""账号状态进 MySQL：行级粒度、不同账号互不覆盖。

本机（dev）没有 MySQL（容器 DNS 名只在 t430 上解析得到），所以 DB 不可用时跳过。
生产上的等价验证在 t430 容器里跑。
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pytest

from app import state_store as ss


def _db_ready() -> bool:
    try:
        from app.db import db
        return bool(db.health())
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not _db_ready(), reason="本机无 MySQL")


def _row(rid, name):
    return {"id": rid, "platform": "WorkBuddy", "accountId": rid, "account": name,
            "status": "active", "healthy": True}


def test_accounts_roundtrip_and_isolation():
    ss.ensure_schema()
    a = _row("t-a", "号A")
    b = _row("t-b", "号B")
    ss.write_accounts([a, b])
    rows = {r.get("id") for r in ss.read_accounts()}
    assert {"t-a", "t-b"} <= rows

    # 只改 A，B 不受影响
    a2 = dict(a, status="invalid", healthy=False)
    ss.write_accounts([a2, b])
    got = {r.get("id"): r for r in ss.read_accounts()}
    assert got["t-a"]["status"] == "invalid"
    assert got["t-b"]["status"] == "active"


def test_entries_roundtrip():
    ss.ensure_schema()
    ss.write_entries("test_section", {"k1": {"reason": "auth"}, "k2": {"reason": "balance"}})
    got = ss.read_entries("test_section")
    assert got["k1"]["reason"] == "auth"
    assert got["k2"]["reason"] == "balance"
    ss.delete_entry("test_section", "k1")
    got2 = ss.read_entries("test_section")
    assert "k1" not in got2 and "k2" in got2
