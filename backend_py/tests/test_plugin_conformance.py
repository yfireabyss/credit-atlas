"""插件规范符合性守卫测试（PLUGIN_SPEC 第 8/10 节 + ARCHITECTURE 第五节）。

守住三条已整改的硬线，防止回退：
1. 插件不得再用 `get_platform()` 快照整份 `save_platform()` 覆盖（必须走 `update_platform`）；
2. 插件不得自己写 `healthy` / `status`（写回由核心 `account_probe.apply_probe`）；
3. 插件 `core("...")` 只允许白名单模块（platform_state/accounts/device/gateway/
   account_login/config/error_log）。
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PLUGINS = ROOT / "plugins" / "py"

ALLOWED_CORE = {"platform_state", "accounts", "device", "gateway", "account_login", "config", "error_log", "data_paths", "wb_token_store"}


def _py_files():
    for p in sorted(PLUGINS.rglob("*.py")):
        if "__pycache__" in str(p):
            continue
        yield p


def test_no_save_platform_in_plugins():
    """插件只做凭据级原子写回；platform.json 必须走 update_platform（不得旧快照整份覆盖）。"""
    bad = []
    for p in _py_files():
        text = p.read_text(encoding="utf-8")
        if re.search(r"\bsave_platform\s*\(", text):
            bad.append(p.name)
    assert not bad, f"插件仍在整份写 platform.json: {bad}"


def test_plugins_dont_write_healthy_status():
    """healthy/status 由核心 apply_probe 写回；插件不得直接赋这两个字段。"""
    bad = []
    for p in _py_files():
        for i, line in enumerate(p.read_text(encoding="utf-8").splitlines(), 1):
            if re.search(r'\[\s*["\']healthy["\']\s*\]\s*=(?!=)', line) or re.search(
                    r'\[\s*["\']status["\']\s*\]\s*=(?!=)', line):
                bad.append(f"{p.name}:{i}: {line.strip()[:80]}")
    assert not bad, bad


def test_plugins_core_whitelist():
    """core("模块名") 只允许 PLUGIN_SPEC 第 8.3 节列出的七个核心模块。"""
    bad = []
    for p in _py_files():
        for m in re.finditer(r'core\("([a-z_]+)"\)', p.read_text(encoding="utf-8")):
            if m.group(1) not in ALLOWED_CORE:
                bad.append(f"{p.name}: core({m.group(1)!r})")
    assert not bad, bad
