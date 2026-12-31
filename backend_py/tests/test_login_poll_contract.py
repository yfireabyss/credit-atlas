"""login_poll 钩子契约：核心要认插件的两种返回形状。

契约 A（WorkBuddy/Trae）：{"done": bool, "account": {...}, "error": "..."}
契约 B（MiniMax）：{"state": "pending|done|error", "account": {...}, "persisted": {...}}

2026-12-31 事故：MiniMax 会话挪进核心会话表后，核心改用契约 A 判定，
MiniMax 返回的 state=done 不被认 → 授权后一直 pending，「拿不到授权信息、无法写入」。
"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from app import account_login as al


def _session():
    return {"platform": "MiniMax", "loginId": "mm_x", "done": False, "error": "",
            "expiresAtMs": 9999999999999, "account": None}


def test_core_normalizes_state_done_shape(monkeypatch):
    """契约 B：state=done 也必须被认成完成。"""
    sess = _session()
    monkeypatch.setattr(al, "_get_session", lambda lid: sess)
    monkeypatch.setattr(al, "_persist_sessions", lambda: None)

    from app import provider_hub

    async def _poll(session):
        return {"state": "done", "account": {"uid": "u1"}, "persisted": {"id": "row-1"}}

    monkeypatch.setitem(provider_hub._HOOKS, "MiniMax",
                        {"platform": "MiniMax", "login_poll": _poll})
    out = asyncio.run(al.poll_login("mm_x"))
    assert out["state"] == "done", out
    assert out["account"] == {"uid": "u1"}
    assert out.get("persisted") == {"id": "row-1"}


def test_core_normalizes_state_error_shape(monkeypatch):
    sess = _session()
    monkeypatch.setattr(al, "_get_session", lambda lid: sess)
    monkeypatch.setattr(al, "_persist_sessions", lambda: None)

    from app import provider_hub

    async def _poll(session):
        return {"state": "error", "error": "用户拒绝授权"}

    monkeypatch.setitem(provider_hub._HOOKS, "MiniMax",
                        {"platform": "MiniMax", "login_poll": _poll})
    out = asyncio.run(al.poll_login("mm_x"))
    assert out["state"] == "error" and "拒绝" in out["error"]


def test_minimax_poll_accepts_session_dict(monkeypatch):
    """MiniMax 的 poll 收到会话字典也要能工作（核心按 platform 找钩子时传字典）。"""
    from minimax_impl import login as mm

    sess = {"platform": "MiniMax", "loginId": "mm_x", "done": False, "error": "",
            "deviceCode": "dc", "codeVerifier": "cv", "intervalSec": 0,
            "nextPollMs": 0, "expiresAtMs": 9999999999999, "userCode": "UC",
            "authUrl": "https://x"}
    out = asyncio.run(mm.poll_login(sess))
    # 不该报「会话不存在」——那正是授权后拿不到信息的症状
    assert "授权会话不存在" not in str(out.get("error") or "")
