"""供应商 tick 总闸：插件的 tick 可能真发上游请求，必须能整体关掉。

背景：2026-12-31 两个 WorkBuddy 账号被上游 `code=11140`（账号存在异常行为，已被限制使用），
紧急停掉一切自动出站时发现 `provider_hub.tick_loop` 没有独立开关 —— 它每分钟调各插件的
`tick`，而 WorkBuddy 的 `free_quota_tick` 在免费窗口到点时**会真发一次最小对话请求**。

因此 `settings.providerTickEnabled=false` 必须让整个循环不再调用任何 tick。
"""
import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import provider_hub


def _write_platform(tmp_path, monkeypatch, settings):
    p = tmp_path / "platform.json"
    p.write_text(json.dumps({"version": 2, "settings": settings, "accounts": []},
                             ensure_ascii=False), encoding="utf-8")
    monkeypatch.setenv("PLATFORM_FILE", str(p))
    return p


def _run_loop_once(monkeypatch, settings, calls):
    """跑 tick_loop 的第一轮：首轮 sleep 立即返回，第二次 sleep 抛取消结束循环。

    注意 tick_loop 开头有 `await asyncio.sleep(20)`（启动等待），要让它过；
    否则循环在分发 tick 之前就退出了。
    """
    state = {"n": 0}

    async def fake_sleep(_seconds):
        state["n"] += 1
        if state["n"] >= 2:
            raise asyncio.CancelledError
        return None

    monkeypatch.setattr(asyncio, "sleep", fake_sleep)
    provider_hub.register("p1", {"platform": "P", "tick": lambda: calls.append("tick")})
    asyncio.run(provider_hub.tick_loop())


def test_provider_tick_disabled_blocks_all_ticks(tmp_path, monkeypatch):
    """providerTickEnabled=false → 一个 tick 都不调。"""
    _write_platform(tmp_path, monkeypatch, {"providerTickEnabled": False})
    calls = []
    _run_loop_once(monkeypatch, {}, calls)
    assert calls == [], calls


def test_provider_tick_enabled_by_default_still_runs(tmp_path, monkeypatch):
    """默认（未设置）仍照常调用 tick —— 开关是显式关闭，不是默认全停。"""
    _write_platform(tmp_path, monkeypatch, {})
    calls = []
    _run_loop_once(monkeypatch, {}, calls)
    assert calls == ["tick"], calls


def test_provider_tick_explicit_true_runs(tmp_path, monkeypatch):
    _write_platform(tmp_path, monkeypatch, {"providerTickEnabled": True})
    calls = []
    _run_loop_once(monkeypatch, {}, calls)
    assert calls == ["tick"], calls
