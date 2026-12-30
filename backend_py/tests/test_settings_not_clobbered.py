"""设置改动必须不被并发的点修改写回吃掉。

2026-12-31 事故：23:00 关掉的「授权后探活/签到」开关，第二天早上不见了——
某些写方各自 get_platform() → 改一行 → save_platform(旧快照)，把期间别人改的
settings 整段覆盖回去。修法是所有点修改一律走 update_platform（持锁的原子读-改-写）。
"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import platform_state


def test_settings_live_in_their_own_file(monkeypatch, tmp_path):
    """设置独立成 settings.json：运行态写方整份写回 platform.json 时吃不掉它。"""
    path = tmp_path / "platform.json"
    spath = tmp_path / "settings.json"
    monkeypatch.setattr(platform_state, "platform_path", lambda: str(path))
    monkeypatch.setattr(platform_state, "settings_path", lambda: str(spath))

    # 旧数据迁移：settings 还在 platform.json 里
    path.write_text('{"version":2,"settings":{"a":1},"accounts":[]}', encoding="utf-8")
    assert platform_state.get_platform()["settings"] == {"a": 1}
    assert json.loads(spath.read_text(encoding="utf-8"))["settings"] == {"a": 1}

    # 运行态写方整份写回 platform.json（手里只有旧快照，没有设置）
    stale = platform_state.get_platform()
    stale.pop("settings", None)
    stale["accounts"] = [{"id": "x"}]
    platform_state.save_platform(stale)

    # 设置仍在
    assert platform_state.get_platform()["settings"] == {"a": 1}
    assert platform_state.get_platform()["accounts"] == [{"id": "x"}]


def test_point_writers_do_not_clobber_settings(monkeypatch, tmp_path):
    path = tmp_path / "platform.json"
    spath = tmp_path / "settings.json"
    monkeypatch.setattr(platform_state, "platform_path", lambda: str(path))
    monkeypatch.setattr(platform_state, "settings_path", lambda: str(spath))
    path.write_text('{"version":2,"accounts":[]}', encoding="utf-8")
    spath.write_text('{"version":1,"settings":{"a":1}}', encoding="utf-8")

    # 1) 设置改动（原子写）
    def _set(data):
        data.setdefault("settings", {})["probeAfterGrantEnabled"] = False
    platform_state.update_platform(_set)

    # 2) 随后另一个点修改写方（原子写）——不能吃掉上面的设置
    def _mark_account(data):
        data.setdefault("accounts", []).append({"id": "x", "status": "invalid"})
    platform_state.update_platform(_mark_account)

    # 设置落在自己的文件里，platform.json 不再带 settings 段
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert "settings" not in saved
    assert saved["accounts"] == [{"id": "x", "status": "invalid"}]
    settings_doc = json.loads(spath.read_text(encoding="utf-8"))
    assert settings_doc["settings"]["probeAfterGrantEnabled"] is False
    assert settings_doc["settings"]["a"] == 1
    # 合并视图里两者都在
    view = platform_state.get_platform()
    assert view["settings"]["probeAfterGrantEnabled"] is False
    assert view["accounts"] == [{"id": "x", "status": "invalid"}]


def test_settings_patch_route_uses_atomic_update(monkeypatch, tmp_path):
    """设置 PATCH 路由必须走 update_platform，而不是 get_platform+save_platform。"""
    import inspect

    from app.routers import platform_settings

    src = inspect.getsource(platform_settings.api_platform_settings_patch)
    assert "update_platform" in src
    assert "save_platform(data)" not in src
