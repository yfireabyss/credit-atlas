"""中转 → WB 插件出站体的字段卫生：中转专有控制字段不得进入上游 body。

DSH 原版 prepareChatBody 的入参只来自 pi-ai，出站体逐字节对齐；
中转站在 body 里注入的 context_length（选档参数）上游不认识，带过去就
与 DSH 出站体不一致，故必须在插件侧剥离。
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "plugins" / "workbuddy" / "backend"))

from workbuddy_impl import direct  # noqa: E402
from workbuddy_impl import pool_sync  # noqa: E402


def test_prepare_body_strips_midstation_only_context_length():
    body = {"model": "hy4.1-flash", "messages": [{"role": "user", "content": "hi"}],
            "context_length": 128000, "stream": False}
    out = direct.prepare_body(body, "hy4.1-flash")
    assert "context_length" not in out
    assert out["stream"] is True
    # prepare_body 会按 DSH 口径补 system 头（ensureSystemHead），用户轮仍在
    assert any(m.get("role") == "user" for m in out["messages"])
    assert out["messages"][0]["role"] == "system"


def test_prepare_body_keeps_dsh_fields():
    body = {"model": "hy4.1-flash", "messages": [{"role": "user", "content": "hi"}],
            "max_tokens": 1024, "tools": [{"type": "function", "function": {"name": "f"}}],
            "reasoning_effort": "high"}
    out = direct.prepare_body(body, "hy4.1-flash")
    assert out["max_tokens"] == 1024
    assert "tools" in out
    assert out["reasoning_effort"] == "high"


def test_vault_account_rows_are_usable_by_gateway_lookup():
    """vault 账号同步出的行必须能被网关的 accounts_for_platform 选中，且字段自洽。"""
    row = pool_sync._row(
        {"accountId": "abc123", "account": {"uid": "uid-1", "nickname": "152****3762", "uin": "3301"},
         "auth": {"accessToken": "t", "expiresAt": 1800000000, "domain": "www.codebuddy.cn"}},
        "workbuddy-vault/cn/abc123.json")
    assert row is not None
    assert row["platform"] == "WorkBuddy"
    assert row["accountId"] == "uid-1"          # read_vault_document 按 uid 匹配
    assert row["file"].startswith("workbuddy-vault/cn/")
    assert row["expiresAtMs"] == 1800000000 * 1000
    # 网关按 platform 小写匹配
    assert row["platform"].strip().lower() == "workbuddy"


def test_pool_sync_is_idempotent(tmp_path, monkeypatch):
    """重复同步不产生重复账号行。"""
    vdir = tmp_path / "workbuddy-vault" / "cn"
    vdir.mkdir(parents=True)
    (vdir / "aaa.json").write_text(
        '{"version":1,"accountId":"aaa","account":{"uid":"u1","nickname":"n1"},'
        '"auth":{"accessToken":"t","expiresAt":1800000000}}', encoding="utf-8")
    rows = []

    class _PS:
        def get_platform(self):
            return {"accounts": list(rows)}

        def update_platform(self, fn):
            data = {"accounts": list(rows)}
            fn(data)
            rows[:] = data["accounts"]

    import workbuddy_impl._core as _core
    monkeypatch.setattr(_core, "core", lambda name: _PS(), raising=False)
    r1 = pool_sync.sync_vault_accounts(str(tmp_path))
    assert r1["ok"] and r1["added"] == 1, r1
    assert len(rows) == 1
    r2 = pool_sync.sync_vault_accounts(str(tmp_path))
    assert r2["ok"], r2
    assert len(rows) == 1, rows
