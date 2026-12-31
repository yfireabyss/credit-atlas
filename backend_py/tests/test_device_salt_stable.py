"""设备盐：唯一权威是 DATA_DIR/.workbuddy-device.json，内容绝不换（2026-12-31）。

规则（与 WB 插件 device-salt.ts 同口径）：
- 文件在且合法（version == 1、64 位小写 hex）→ 用它；
- 文件不存在 → 生成一次并落盘；
- 文件在但读不懂 → 返回空串，**绝不重新生成、也不拿别的文件顶替**。

盐变了 = 换设备 = device hopping；宁可不发设备头也不能换盐。
"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import device as dev


def _use_tmp(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(dev, "_salt_path", lambda: str(tmp_path / ".workbuddy-device.json"))


def test_salt_is_written_to_its_own_file(tmp_path, monkeypatch):
    _use_tmp(tmp_path, monkeypatch)
    salt = dev._device_salt({})
    assert len(salt) == 64 and all(c in "0123456789abcdef" for c in salt)
    path = tmp_path / ".workbuddy-device.json"
    assert path.exists()
    doc = json.loads(path.read_text(encoding="utf-8"))
    assert doc["version"] == 1 and doc["salt"] == salt


def test_salt_never_changes_once_file_exists(tmp_path, monkeypatch):
    _use_tmp(tmp_path, monkeypatch)
    salt1 = dev._device_salt({})
    # 模拟状态文件被整份覆盖（platform.json 丢了 deviceSalt 之类）——盐必须不变
    salt2 = dev._device_salt({"accounts": [], "settings": {}})
    assert salt2 == salt1


def test_corrupt_salt_file_is_not_regenerated(tmp_path, monkeypatch):
    """文件在但读不懂 → 空串，绝不重新生成（插件同口径）。"""
    _use_tmp(tmp_path, monkeypatch)
    (tmp_path / ".workbuddy-device.json").write_text("{bad json", encoding="utf-8")
    assert dev._device_salt({}) == ""

    (tmp_path / ".workbuddy-device.json").write_text(
        json.dumps({"version": 2, "salt": "a" * 64}), encoding="utf-8")
    assert dev._device_salt({}) == ""

    (tmp_path / ".workbuddy-device.json").write_text(
        json.dumps({"version": 1, "salt": "short"}), encoding="utf-8")
    assert dev._device_salt({}) == ""


def test_platform_json_legacy_salt_is_ignored(tmp_path, monkeypatch):
    """platform.json 的旧 deviceSalt 不再参与（它与网线盐不同，读它等于换盐）。"""
    _use_tmp(tmp_path, monkeypatch)
    (tmp_path / ".workbuddy-device.json").write_text(
        json.dumps({"version": 1, "salt": "c" * 64}), encoding="utf-8")
    data = {"deviceSalt": "d" * 64}
    assert dev._device_salt(data) == "c" * 64
    assert data.get("deviceSalt") == "d" * 64  # 不再去改它


def test_device_ids_are_stable_and_per_account(tmp_path, monkeypatch):
    _use_tmp(tmp_path, monkeypatch)
    salt = dev._device_salt({})
    a = dev._derive_device_identity("WorkBuddy", "uid-1", salt)
    b = dev._derive_device_identity("WorkBuddy", "uid-1", salt)
    assert a == b
    c = dev._derive_device_identity("WorkBuddy", "uid-2", salt)
    assert c["machineId"] != a["machineId"]
