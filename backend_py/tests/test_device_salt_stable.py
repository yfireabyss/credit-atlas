"""设备盐必须独立成文件且恒定（2026-12-31 掉号根因）。

原口径把盐放在 platform.json 的 `deviceSalt` 段 —— 那是一个会被整份重写的混合状态文件，
任何一处用缺 `deviceSalt` 的旧快照覆盖它，下一次读就会**重新生成随机盐**，于是
**全部账号的派生设备码同时翻新**，上游看到的是「同一批账号集体换设备」。
"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import device as dev


def _use_tmp_salt(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(dev, "_salt_path", lambda: str(tmp_path / "device-salt.json"))


def test_salt_is_written_to_its_own_file(tmp_path, monkeypatch):
    _use_tmp_salt(tmp_path, monkeypatch)
    data = {}
    salt = dev._device_salt(data)
    assert len(salt) == 64 and all(c in "0123456789abcdef" for c in salt)
    path = tmp_path / "device-salt.json"
    assert path.exists(), "盐必须落在独立文件里"
    assert json.loads(path.read_text(encoding="utf-8"))["salt"] == salt
    # platform.json 里不再留 deviceSalt
    assert "deviceSalt" not in data


def test_salt_survives_platform_json_rewrite(tmp_path, monkeypatch):
    _use_tmp_salt(tmp_path, monkeypatch)
    data = {}
    salt1 = dev._device_salt(data)
    # 模拟：platform.json 被另一处用「没有 deviceSalt 的旧快照」整份覆盖
    data2 = {"accounts": [], "settings": {}}
    salt2 = dev._device_salt(data2)
    assert salt2 == salt1, "platform.json 被覆盖后盐必须不变，否则所有账号的设备码会集体翻新"


def test_legacy_salt_migrates_once_and_is_removed(tmp_path, monkeypatch):
    _use_tmp_salt(tmp_path, monkeypatch)
    legacy = "a" * 64
    data = {"deviceSalt": legacy}
    salt = dev._device_salt(data)
    assert salt == legacy
    assert "deviceSalt" not in data, "迁移后必须从 platform.json 移除，否则会被写方复制回去"
    # 第二次读走独立文件
    assert dev._device_salt({}) == legacy


def test_device_ids_are_stable_across_calls(tmp_path, monkeypatch):
    _use_tmp_salt(tmp_path, monkeypatch)
    data = {}
    salt = dev._device_salt(data)
    a = dev._derive_device_identity("WorkBuddy", "uid-1", salt)
    b = dev._derive_device_identity("WorkBuddy", "uid-1", salt)
    assert a == b
    c = dev._derive_device_identity("WorkBuddy", "uid-2", salt)
    assert c["machineId"] != a["machineId"], "不同账号必须是不同设备"
    assert len(a["machineId"]) == 36 and all(ch in "0123456789abcdef" for ch in a["machineId"])
