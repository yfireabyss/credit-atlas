"""授权会话必须跨 worker 可用（服务是 uvicorn 多 worker）。

2026-12-30 事故：起授权的请求与随后的轮询请求落到不同 worker，轮询 worker 的内存里
没有这个会话，直接回「登录会话不存在或已过期」；落盘文件里会话一直好好躺着。
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import account_login as al


def test_get_session_falls_back_to_disk(monkeypatch, tmp_path):
    session_file = tmp_path / "login-sessions.json"
    monkeypatch.setattr(al, "_session_file", lambda: str(session_file))
    monkeypatch.setattr(al, "_SESSIONS", {})

    # 模拟「另一个 worker」把会话写进落盘文件
    session_file.write_text(
        '{"wb_x": {"loginId":"wb_x","platform":"WorkBuddy","state":"s1",'
        '"expiresAtMs":9999999999999,"done":false,"error":"","account":null}}',
        encoding="utf-8")

    got = al._get_session("wb_x")
    assert got is not None
    assert got["state"] == "s1"


def test_persist_sessions_merges_other_workers(monkeypatch, tmp_path):
    session_file = tmp_path / "login-sessions.json"
    monkeypatch.setattr(al, "_session_file", lambda: str(session_file))
    monkeypatch.setattr(al, "_SESSIONS", {})

    # 文件里有 worker A 的会话
    session_file.write_text(
        '{"wb_a": {"loginId":"wb_a","platform":"WorkBuddy","state":"sa",'
        '"expiresAtMs":9999999999999,"done":false,"error":"","account":null}}',
        encoding="utf-8")
    # worker B 内存里有另一个会话
    al._SESSIONS["wb_b"] = {"loginId": "wb_b", "platform": "WorkBuddy", "state": "sb",
                            "expiresAtMs": 9999999999999, "done": False, "error": "", "account": None}

    al._persist_sessions()

    import json
    saved = json.loads(session_file.read_text(encoding="utf-8"))
    # 两个 worker 的会话都得在
    assert "wb_a" in saved and "wb_b" in saved


def test_expired_sessions_not_persisted(monkeypatch, tmp_path):
    session_file = tmp_path / "login-sessions.json"
    monkeypatch.setattr(al, "_session_file", lambda: str(session_file))
    monkeypatch.setattr(al, "_SESSIONS", {})
    al._SESSIONS["wb_old"] = {"loginId": "wb_old", "platform": "WorkBuddy", "state": "s",
                              "expiresAtMs": 1, "done": False, "error": "", "account": None}
    al._persist_sessions()
    import json
    saved = json.loads(session_file.read_text(encoding="utf-8"))
    assert "wb_old" not in saved
