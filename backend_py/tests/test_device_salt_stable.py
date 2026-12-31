"""WB 设备盐机制（插件自有，核心不感知）：一机一盐、按 uid 派生。

对应 dsh-connect-workbuddy 的 device-salt.ts / device-id.ts：
- 盐文件 = `DATA_DIR/.workbuddy-device.json`（version==1, salt 64 位小写 hex）；
- 文件不存在 → `secrets.token_hex(32)` 生成一次并落盘（0600）；
- 文件在但读不懂 → 返回空串，**不重新生成、也不拿别的文件顶替**；
- 设备码 = sha256(ns + "\\0" + salt + "\\0" + purpose + "\\0" + uid)[:36]，按 uid 隔离。
"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from workbuddy_impl import headers as wb

UID = "353ff152-81c6-48e9-90de-8f45f9023d79"


def _dirs(tmp_path):
    return str(tmp_path / "credentials"), str(tmp_path)


def test_first_use_generates_salt_file(tmp_path):
    cred, data = _dirs(tmp_path)
    salt = wb.ensure_salt(cred, data)
    assert len(salt) == 64 and all(c in "0123456789abcdef" for c in salt)
    p = tmp_path / ".workbuddy-device.json"
    assert p.exists()
    doc = json.loads(p.read_text(encoding="utf-8"))
    assert doc["version"] == 1 and doc["salt"] == salt
    # 第二次、即便 cred_dir 变了：盐不变
    assert wb.ensure_salt(cred, data) == salt
    assert wb.read_salt(cred, data) == salt


def test_corrupt_salt_file_is_not_regenerated(tmp_path):
    cred, data = _dirs(tmp_path)
    p = tmp_path / ".workbuddy-device.json"
    p.write_text("{bad json", encoding="utf-8")
    assert wb.ensure_salt(cred, data) == ""
    p.write_text(json.dumps({"version": 2, "salt": "a" * 64}), encoding="utf-8")
    assert wb.ensure_salt(cred, data) == ""
    p.write_text(json.dumps({"version": 1, "salt": "short"}), encoding="utf-8")
    assert wb.ensure_salt(cred, data) == ""


def test_device_code_is_per_account_and_stable(tmp_path):
    cred, data = _dirs(tmp_path)
    salt = wb.ensure_salt(cred, data)
    m1 = wb.derive_device_id(UID, "machine", salt)
    assert m1 == wb.derive_device_id(UID, "machine", salt)
    other = wb.derive_device_id("50a7e99b-b86f-4155-a851-35128f843e2d", "machine", salt)
    assert other != m1
    assert len(m1) == 36 and all(c in "0123456789abcdef" for c in m1)


def test_production_vector(tmp_path):
    """与 Node / 生产盐（c5a9cc43…）逐字节同值。"""
    salt = "c5a9cc43320e92330a0b5311b3abd6cc751a628b019dcd72774ee84626d2452f"
    assert wb.derive_device_id(UID, "machine", salt) == "1b2b9935810004f4b3c94e5a4e92991ba7db"
    assert wb.derive_device_id(UID, "session", salt) == "2a1646afa8d64f9d2627e9bcc79affe51a1f"
