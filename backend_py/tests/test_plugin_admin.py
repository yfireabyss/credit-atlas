"""插件管理器门面（plugin_admin）与内置插件保护回归测试。

覆盖：
1. 多文件包安装（入口 .py + impl/ + ui/），热加载指纹能感知 impl 变更；
2. 备份/恢复（更新失败回滚）；
3. 路径穿越 / 非法后缀 / 缺入口 → 拒绝；
4. 受保护插件不可卸载（核心 uninstall 直接拒绝）、plugin-manager 永在保护集合；
5. 系统必需插件不可停用。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app import plugin_manager as pm_mod


def _mgr(tmp_path):
    builtin = tmp_path / "plugins"
    user = tmp_path / "user_plugins"
    data = tmp_path / "data"
    builtin.mkdir(parents=True, exist_ok=True)
    user.mkdir(parents=True, exist_ok=True)
    data.mkdir(parents=True, exist_ok=True)
    return pm_mod.PluginManager(
        builtin_dir=builtin, user_dir=user,
        state_file=data / "plugin-manager.json",
        config_store=pm_mod.PluginConfigStore(data / "plugin-configs.json"),
    ), builtin, user


ENTRY = '''
import os, sys
_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)
from multi_impl import helper

def on_load(ctx):
    ctx["register_route"]("GET", "/api/plugins/multi", lambda request: {"v": helper.VALUE})

plugin = {"id": "multi", "name": "Multi", "version": "1.0.0", "apiVersion": 1,
          "description": "multi-file demo", "on_load": on_load}
'''
HELPER = "VALUE = 'v1'\n"


def test_install_package_with_impl_and_snapshot_detects_impl(tmp_path):
    mgr, builtin, user = _mgr(tmp_path)
    res = mgr.install_package("multi", {"multi.py": ENTRY, "multi_impl/helper.py": HELPER,
                                        "ui/multi.js": "export function mount(){}"})
    assert res["ok"], res
    assert (user / "multi.py").is_file()
    assert (user / "multi_impl" / "helper.py").is_file()
    assert (user / "ui" / "multi.js").is_file()
    loaded = mgr.load(force=True)
    assert loaded["errors"] == {}, loaded["errors"]
    assert "GET /api/plugins/multi" in loaded["routes"]
    assert mgr.needs_reload() is False
    # 只改 impl 子模块也必须触发热加载指纹变化
    (user / "multi_impl" / "helper.py").write_text("VALUE = 'v2'\n", encoding="utf-8")
    assert mgr.needs_reload() is True


def test_install_package_rejects_bad_files(tmp_path):
    mgr, _, user = _mgr(tmp_path)
    assert mgr.install_package("multi", {"../evil.py": "x"})["ok"] is False
    assert mgr.install_package("multi", {"multi.py": ENTRY, "a/b.exe": "x"})["ok"] is False
    assert mgr.install_package("multi", {"other.py": ENTRY})["ok"] is False
    assert mgr.install_package("multi", {})["ok"] is False
    assert not (user / "multi.py").exists()


def test_protected_plugin_cannot_be_uninstalled(tmp_path):
    mgr, _, user = _mgr(tmp_path)
    mgr.install_package("multi", {"multi.py": ENTRY, "multi_impl/helper.py": HELPER})
    assert mgr.uninstall("multi")["removed"] is True
    # 再装一次并标注为内置（不可删除）
    mgr.install_package("multi", {"multi.py": ENTRY, "multi_impl/helper.py": HELPER})
    assert mgr.set_protected("multi", True)["ok"] is True
    res = mgr.uninstall("multi")
    assert res["ok"] is False and res["code"] == "plugin_protected"
    assert (user / "multi.py").is_file()


def test_plugin_manager_always_protected_even_if_state_cleared(tmp_path):
    mgr, _, _ = _mgr(tmp_path)
    assert "plugin-manager" in mgr.protected_ids()
    # 清空 state 文件 / 篡改后仍然受保护
    mgr.state_file.write_text(json.dumps({"protected": []}), encoding="utf-8")
    assert mgr.is_protected("plugin-manager") is True
    assert mgr.uninstall("plugin-manager").get("code") == "plugin_protected"
    assert mgr.set_enabled("plugin-manager", False).get("code") == "plugin_protected"
    # 不能取消保护
    assert mgr.set_protected("plugin-manager", False).get("code") == "plugin_protected"


def test_backup_and_restore_roundtrip(tmp_path):
    mgr, _, user = _mgr(tmp_path)
    mgr.install_package("multi", {"multi.py": ENTRY, "multi_impl/helper.py": HELPER})
    snap = mgr.backup_plugin("multi")
    assert "multi.py" in snap and "multi_impl/helper.py" in snap
    mgr.install_package("multi", {"multi.py": ENTRY.replace("1.0.0", "2.0.0"),
                                  "multi_impl/helper.py": "VALUE = 'v2'\n"})
    mgr.restore_plugin("multi", snap)
    assert (user / "multi_impl" / "helper.py").read_text(encoding="utf-8") == HELPER
    assert "1.0.0" in (user / "multi.py").read_text(encoding="utf-8")
    assert mgr.load(force=True)["errors"] == {}


def test_install_package_size_and_count_limits(tmp_path, monkeypatch):
    mgr, _, _ = _mgr(tmp_path)
    monkeypatch.setattr(pm_mod, "PACKAGE_MAX_FILES", 2)
    big = {"multi.py": ENTRY, "multi_impl/a.py": "x", "multi_impl/b.py": "y"}
    assert mgr.install_package("multi", big)["ok"] is False
