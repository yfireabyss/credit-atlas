"""Trae 设备身份 —— 与 DSH 原生 Trae 插件（dsh-connect-trae src/identity.ts）同一套链路。

**唯一链路**（不允许再有其它来源）：
  1. 桌面客户端 `storage.json`（Linux: ~/.config/<app>/User/globalStorage/storage.json）
     - machineId = `telemetry.machineId`，缺失时读 `<appRoot>/machineid` 文件；
     - deviceId  = `iCubeAuthInfo://icube-dc:<数字后缀>` 的**数字后缀**（真实注册设备号）；
                   没有则 `telemetry.devDeviceId`；再没有则 `sha256(machineId)[:32]`。
  2. 读不到桌面 identity 时，走 CLI 身份（`~/.trae-cn/argv.json` 的 crash-reporter-id）：
     - deviceId = `crash-reporter-id`；没有则 `sha256("trae-cli\\0host\\0user")[:32]`；
     - machineId = `sha256("trae-cli-machine\\0<deviceId>\\0<host>")`（64 hex）。

签到设备号（`checkin_device_id_of`）：16 位十进制数字，
`1e15 + int(sha256("trae-checkin\\0<deviceId>\\0<accountId>")[:8]) % 9e15`，
与原生 `checkinDeviceIdOf` 逐字节同式。
"""
from __future__ import annotations

import hashlib
import json
import os
import socket

try:
    from ._core import core
except Exception:  # pragma: no cover
    core = None  # type: ignore

ICUBE_DC_PREFIX = "iCubeAuthInfo://icube-dc:"

# Linux 目录名（与 DSH 原生 paths.ts LINUX_APP_NAMES 一致）
LINUX_APP_NAMES = {
    "cn": ["trae-cn", "Trae CN", "trae", "Trae"],
    "sg": ["trae", "Trae"],
    "solo": ["trae-solo-cn", "TRAE SOLO CN"],
    "solo-sg": ["trae-solo", "TRAE SOLO"],
}
CLI_HOME_NAMES = [".trae-cn", ".trae"]

CHECKIN_DEVICE_ID_MIN = 1_000_000_000_000_000
CHECKIN_DEVICE_ID_RANGE = 9_000_000_000_000_000


def _nonempty(v) -> str:
    return v.strip() if isinstance(v, str) and v.strip() else ""


def _read_json(path: str):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def _read_text(path: str):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except Exception:
        return None


def canonical_device_center_entry(storage: dict):
    """`iCubeAuthInfo://icube-dc:<id>` 的唯一规范条目（DSH 原生同口径）。

    - 只有一个**数字**后缀条目 → 用它；
    - 否则若只有一个条目（任意形状）→ 用它；
    - 否则 None。
    """
    entries = []
    for key in storage or {}:
        if not isinstance(key, str) or not key.startswith(ICUBE_DC_PREFIX):
            continue
        suffix = key[len(ICUBE_DC_PREFIX):]
        if suffix:
            entries.append({"key": key, "deviceId": suffix})
    numeric = [e for e in entries if e["deviceId"].isdigit()]
    if len(numeric) == 1:
        return numeric[0]
    if len(entries) == 1:
        return entries[0]
    return None


def read_trae_identity(storage_path: str, edition: str = "cn") -> dict | None:
    """读桌面 storage.json 得到身份（失败返回 None）。"""
    storage = _read_json(storage_path)
    if not isinstance(storage, dict):
        return None
    app_root = os.path.dirname(os.path.dirname(os.path.dirname(storage_path)))
    machine_file = _nonempty(_read_text(os.path.join(app_root, "machineid")) or "")
    telemetry_machine = _nonempty(storage.get("telemetry.machineId"))
    dev_device = _nonempty(storage.get("telemetry.devDeviceId"))
    dc = canonical_device_center_entry(storage)
    machine_id = telemetry_machine or machine_file
    if not machine_id:
        return None
    device_id = ""
    if dc:
        device_id = dc["deviceId"]
    if not device_id:
        device_id = dev_device
    if not device_id:
        device_id = hashlib.sha256(machine_id.encode("utf-8")).hexdigest()[:32]
    return {
        "machineId": machine_id,
        "deviceId": device_id,
        "edition": edition,
        "source": "desktop",
        "storagePath": storage_path,
        "buildVersion": _nonempty(storage.get("iCubeLastVersion")),
    }


def _hostname() -> str:
    for k in ("HOSTNAME",):
        v = _nonempty(os.environ.get(k))
        if v:
            return v
    try:
        return _nonempty(socket.gethostname()) or "unknown-host"
    except Exception:
        return "unknown-host"


def _username() -> str:
    for k in ("USER", "USERNAME"):
        v = _nonempty(os.environ.get(k))
        if v:
            return v
    return "unknown-user"


def _cli_state_path() -> str:
    """Trae CLI 身份持久文件（DATA_DIR/.trae-cli-identity.json）。

    容器里没有桌面客户端，也没有 ~/.trae-cn/argv.json；HOSTNAME 每次容器重建都会变，
    直接拿运行环境 host/user 当 fallback 会让 deviceId/machineId 每次重建都换一台设备。
    与官方 CLI 的 argv.json 一样，crash-reporter-id 首次生成后一辈子不变；
    host/user 也一并冻结在文件里（离线容器里唯一的稳定宿主标识）。
    """
    data_dir = ""
    try:
        if core is not None:
            data_dir = str(getattr(core("config").settings, "data_dir", "") or "")
    except Exception:
        data_dir = ""
    if not data_dir:
        data_dir = os.environ.get("DATA_DIR") or "/app/data"
    return os.path.join(data_dir, ".trae-cli-identity.json")


def _load_or_create_cli_state(host: str, user: str) -> dict:
    path = _cli_state_path()
    doc = _read_json(path)
    if isinstance(doc, dict) and _nonempty(doc.get("crash-reporter-id")):
        return doc
    if os.path.exists(path):
        # 存在但不可解析：绝不静默换设备，退回仅当前进程可用的 fallback。
        return {}
    import secrets
    import time
    state = {"version": 1, "crash-reporter-id": secrets.token_hex(16),
             "host": host, "user": user,
             "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())}
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + f".tmp-{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(state, f, ensure_ascii=False)
        try:
            os.chmod(tmp, 0o600)
        except Exception:
            pass
        os.replace(tmp, path)
        return state
    except Exception:
        try:
            os.unlink(tmp)
        except Exception:
            pass
        return {}


def read_trae_cli_identity(edition: str = "cn") -> dict:
    """CLI 身份（没有桌面 storage 时的兜底，DSH 原生 readTraeCliIdentity 同式）。

    注意：这里 host/user 是**运行环境**的值；真正稳定的来源是 argv.json 的
    crash-reporter-id，它由 CLI 首次运行时写入、一辈子不变。
    """
    home = os.path.expanduser("~")
    cli_home = os.path.join(home, ".trae-cn")
    argv = _read_json(os.path.join(cli_home, "argv.json")) or {}
    crash = _nonempty(argv.get("crash-reporter-id"))
    host = _hostname()
    user = _username()
    if crash:
        device_id = crash
    else:
        state = _load_or_create_cli_state(host, user)
        if _nonempty(state.get("crash-reporter-id")):
            device_id = _nonempty(state.get("crash-reporter-id"))
            host = _nonempty(state.get("host")) or host
        else:
            device_id = hashlib.sha256(f"trae-cli\0{host}\0{user}".encode("utf-8")).hexdigest()[:32]
    machine_id = hashlib.sha256(
        f"trae-cli-machine\0{device_id}\0{host}".encode("utf-8")
    ).hexdigest()
    return {
        "machineId": machine_id,
        "deviceId": device_id,
        "edition": edition,
        "source": "cli",
    }


def _desktop_candidates(edition: str = "cn") -> list[str]:
    home = os.path.expanduser("~")
    root = _nonempty(os.environ.get("XDG_CONFIG_HOME")) or os.path.join(home, ".config")
    out = []
    for name in LINUX_APP_NAMES.get(edition, LINUX_APP_NAMES["cn"]):
        out.append(os.path.join(root, name, "User", "globalStorage", "storage.json"))
    return out


def resolve_trae_identity(edition: str = "cn") -> dict:
    """唯一身份解析链：桌面 storage.json → CLI 身份。"""
    for path in _desktop_candidates(edition):
        ident = read_trae_identity(path, edition)
        if ident:
            ident["edition"] = edition
            return ident
    return read_trae_cli_identity(edition)


def identity_headers(identity: dict) -> dict:
    """x-machine-id / x-device-id 的那一对（DSH 原生 identityHeaders 里设备相关部分）。"""
    out = {}
    mid = str(identity.get("machineId") or "")
    did = str(identity.get("deviceId") or "")
    if mid:
        out["x-machine-id"] = mid
    if did:
        out["x-device-id"] = did
    return out


def numeric_checkin_device_id_of(seed: str) -> str:
    digest = hashlib.sha256(seed.encode("utf-8")).digest()
    value = int.from_bytes(digest[:8], "big")
    return str(CHECKIN_DEVICE_ID_MIN + (value % CHECKIN_DEVICE_ID_RANGE))


def checkin_device_id_of(base_device_id: str, account_id: str) -> str:
    """每账号签到设备号（16 位数字），DSH 原生 checkinDeviceIdOf 同式。"""
    return numeric_checkin_device_id_of(f"trae-checkin\0{base_device_id}\0{account_id}")


def checkin_retry_device_id_of(base_device_id: str, account_id: str, attempt: int, round_: int = 0) -> str:
    suffix = f"\0round\0{int(round_)}" if round_ > 0 else ""
    return numeric_checkin_device_id_of(
        f"trae-checkin\0{base_device_id}\0{account_id}\0retry\0{int(attempt)}{suffix}"
    )


def machine_id_of(identity: dict) -> str:
    return str(identity.get("machineId") or "")


def device_id_of(identity: dict) -> str:
    return str(identity.get("deviceId") or "")
