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
import struct
import urllib.parse
import uuid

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
    """读桌面 storage.json 得到身份（失败返回 None）。

    除了 machineId/deviceId，还读出**注册设备密钥对**（DSH 原生 deviceKeyPairOf 同口径）：
    它与登录注册设备时用的公钥同源，是续期「当前契约」能签出 DeviceProof 的前提。
    """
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
    from . import storage_crypto
    key_pair = storage_crypto.device_key_pair(
        storage, {"key": dc["key"], "deviceId": dc["deviceId"]} if dc else None)
    return {
        "machineId": machine_id,
        "deviceId": device_id,
        "edition": edition,
        "source": "desktop",
        "storagePath": storage_path,
        "buildVersion": _nonempty(storage.get("iCubeLastVersion")),
        "deviceKeyPair": key_pair,
    }


def device_key_pair_of(identity: dict) -> dict:
    """身份里的注册设备密钥对 {privateKeyPEM, publicKeyPEM}；没有则空 dict。

    它必须与提供 x-device-id 的**同一条** `iCubeAuthInfo://icube-dc:` 记录对应：
    续期请求体里 DeviceInfo.DeviceID 与 DevicePublicKey 是配套的，上游会用别的设备的
    密钥签出的 proof 拒绝（20403 Token device not match）。
    """
    kp = (identity or {}).get("deviceKeyPair")
    return kp if isinstance(kp, dict) else {}


def device_brand_of(identity: dict) -> str:
    """x-device-brand（DSH 原生 deviceBrandOf 同口径）：真实值优先，否则 'All Series'。"""
    brand = _nonempty((identity or {}).get("deviceBrand"))
    if brand:
        return brand
    return "All Series"


def _cpu_model() -> str:
    try:
        with open("/proc/cpuinfo", encoding="utf-8") as fh:
            for line in fh:
                if line.lower().startswith("model name"):
                    return line.split(":", 1)[1].strip()
    except OSError:
        pass
    return ""


def device_cpu_of(identity: dict) -> str:
    """x-device-cpu（DSH 原生 deviceCpuOf 同口径）：真实 CPU 型号归成 Intel/AMD。"""
    model = _nonempty((identity or {}).get("deviceCpu")) or _cpu_model()
    low = model.lower()
    if "intel" in low:
        return "Intel"
    if "amd" in low:
        return "AMD"
    return "Intel"


def os_version_of(identity: dict) -> str:
    """x-os-version（DSH 原生 osVersionOf 同口径）：真实系统版本优先。"""
    version = _nonempty((identity or {}).get("osVersion"))
    if version:
        return version
    try:
        with open("/etc/os-release", encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("PRETTY_NAME="):
                    return line.split("=", 1)[1].strip().strip('"')
    except OSError:
        pass
    return "Linux"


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


# ─────────────────────── 统一请求身份服务 ───────────────────────
# 所有 Trae 出站请求的头都必须从这里取：不允许各模块自行拼身份/设备字段。
TRAE_APP_ID = "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8"
TRAE_VERSION = "3.4.38"
TRAE_VERSION_CODE = "20261124"
TRAE_IDE_VERSION = "0.1.52"
TRAE_UA = "VSCode 1.107.1 (TRAE SOLO CN)"
TRAE_MARKET_CLIENT = "VSCode 1.107.1"

# 官方客户端把「版本号」和「构建号」分开：`x-app-version` 是可读版本（3.4.38），
# `x-app-version-code` 是纯数字构建号。DSH 原生（protocol.ts::normalizeTraeVersionCode）
# 的口径是：只用**纯数字**的构建号，非数字则按版本/路由回退到实测值——上游把它绑成数字，
# 传 "2.3.119685" 这类带点的串会被拒（4001 parameter type does not match binding data）。
# 实测同一个凭据、只改这个头：20260716→50 configs、20260820→77、20261001→79、
# 20261123→79、20261124→81；`deepseek-v4.1-flash-1214` 只在 20261124 之后出现。
TRAE_VERSION_CODE_SG = "20260716"
_VERSION_CODE_BY_EDITION = {
    "cn": TRAE_VERSION_CODE,
    "solo": TRAE_VERSION_CODE,
    "sg": TRAE_VERSION_CODE_SG,
    "solo-sg": TRAE_VERSION_CODE_SG,
}


def normalize_trae_version_code(build_version: str | None, edition: str = "cn",
                                 route: str = "solo") -> str:
    """版本码归一化（DSH 原生 normalizeTraeVersionCode 同口径）。

    只接受纯数字；非数字/缺失时按「企业版路由 → 版本默认」回退。
    """
    fallback = TRAE_VERSION_CODE if route == "enterprise" else \
        _VERSION_CODE_BY_EDITION.get(edition, TRAE_VERSION_CODE)
    text = str(build_version or "").strip()
    if not text:
        return fallback
    return text if text.isdigit() else fallback

def trae_account_id(credential: dict) -> str:
    """DSH 原生 traeAccountId：sha256(edition\\0<userId>)[:24]。"""
    edition = str((credential or {}).get("edition") or "cn")
    fusion = (credential or {}).get("uidFusionInfo") if isinstance((credential or {}).get("uidFusionInfo"), dict) else {}
    uid = str((fusion or {}).get("newUid") or (fusion or {}).get("businessUid")
              or (credential or {}).get("userId") or (credential or {}).get("accountName") or "unknown")
    return hashlib.sha256(f"{edition}\0{uid}".encode("utf-8")).hexdigest()[:24]


def checkin_device_id(user_id: str, credential: dict | None = None) -> str:
    """每账号签到设备号（16 位数字），唯一派生链 = resolve_trae_identity()。"""
    ident = resolve_trae_identity(str((credential or {}).get("edition") or "cn"))
    account_id = trae_account_id(credential) if credential else str(user_id)
    return checkin_device_id_of(device_id_of(ident), account_id)


def _seeded_stream(seed: str, salt: str, nbytes: int) -> bytes:
    prefix = f"{salt}:{seed}".encode()
    out = bytearray()
    counter = 0
    while len(out) < nbytes:
        out += hashlib.sha256(prefix + struct.pack(">I", counter)).digest()
        counter += 1
    return bytes(out[:nbytes])


def derive_market_user_id(user_id: str) -> str:
    raw = bytearray(_seeded_stream(str(user_id), "market", 16))
    raw[6] = (raw[6] & 0x0F) | 0x40
    raw[8] = (raw[8] & 0x3F) | 0x80
    h = raw.hex()
    return f"{h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:32]}"


def derive_session_id(user_id: str) -> str:
    return _seeded_stream(str(user_id), "sess", 32).hex()


def _device_identity(credential: dict) -> tuple[str, str]:
    ident = resolve_trae_identity(str((credential or {}).get("edition") or "cn"))
    return machine_id_of(ident), device_id_of(ident)


def chat_headers(credential: dict, encrypted: dict) -> dict:
    """对话（agent-v3）请求头（唯一构造处，DSH 原生 buildAgentV3Headers 同口径）。"""
    uid = str((credential or {}).get("userId") or "")
    edition = str((credential or {}).get("edition") or "cn")
    ident = resolve_trae_identity(edition)
    machine_id, device_id = machine_id_of(ident), device_id_of(ident)
    req_id = str(uuid.uuid4())
    trace = req_id.replace("-", "")[:32]
    token = (credential or {}).get("accessToken")
    version_code = normalize_trae_version_code(ident.get("buildVersion"), edition)
    return {
        "Authorization": f"Cloud-IDE-JWT {token}", "X-Ide-Token": token, "x-plugin-channel": "stable_cn",
        "User-Agent": "TraeClient/TTNet", "x-app-id": TRAE_APP_ID, "Package-Type": "stable_cn",
        # 设备属性用真实值（DSH 原生 deviceCpuOf/deviceBrandOf/osVersionOf 同口径）：
        # 全池共用一个假品牌/假 CPU 是可聚类的风控特征。
        "x-device-cpu": device_cpu_of(ident),
        "x-device-brand": urllib.parse.quote(device_brand_of(ident), safe=""),
        "x-os-version": urllib.parse.quote(os_version_of(ident), safe=""),
        "x-app-version": TRAE_VERSION, "x-ide-version": TRAE_VERSION,
        "x-app-version-code": version_code, "x-ide-version-code": version_code,
        "x-ide-version-type": "stable", "App-Version": TRAE_VERSION, "X-User-Region": "CN",
        "X-Harness": "1", "X-Bridge-Transport": "aha", "X-Agent-Host-Type": "0", "X-Lgw-Req-Sdk-Type": "3",
        "x-machine-id": machine_id, "x-device-id": device_id, "x-device-type": "linux",
        "x-custom-trace-id": trace, "x-flow-traceparent": f"04-{trace}-{trace[:16]}-01",
        "Traceparent": f"00-{trace}-{trace[:16]}-01", "request-traffic-type": "prod",
        "Content-Type": "application/json", "X-Cloudide-Token": token, "x-uid": uid,
        "x-request-id": req_id, "x-trae-request-id": req_id, "Accept": "text/event-stream",
        "X-Request-Pin": encrypted["pin"], "X-Requested-At": encrypted["requestedAt"],
        "X-Requested-At-Ms": str(int(__import__("time").time() * 1000)),
    }


def _detail_param_headers(credential: dict, ua: str, accept: str = "application/json") -> dict:
    uid = str((credential or {}).get("userId") or "")
    token = str((credential or {}).get("accessToken") or "")
    edition = str((credential or {}).get("edition") or "cn")
    ident = resolve_trae_identity(edition)
    req_id = str(uuid.uuid4())
    trace = req_id.replace("-", "")[:32]
    version_code = normalize_trae_version_code(ident.get("buildVersion"), edition)
    return {
        "Authorization": f"Cloud-IDE-JWT {token}", "X-Ide-Token": token, "x-plugin-channel": "icube-ai",
        "User-Agent": ua, "x-app-id": TRAE_APP_ID,
        **identity_headers(ident),
        "x-device-type": "linux", "x-app-version": TRAE_VERSION, "x-ide-version": TRAE_VERSION,
        "x-app-version-code": version_code, "x-ide-version-code": version_code,
        "x-ide-version-type": "stable", "x-custom-trace-id": trace,
        "x-flow-traceparent": f"04-{trace}-{trace[:16]}-01", "request-traffic-type": "prod",
        "Content-Type": "application/json", "X-Cloudide-Token": token, "x-uid": uid,
        "x-request-id": req_id, "x-trae-request-id": req_id, "Accept": accept,
    }


def probe_headers(credential: dict) -> dict:
    return _detail_param_headers(credential, f"Trae/{TRAE_VERSION}")


def rates_headers(credential: dict) -> dict:
    return _detail_param_headers(credential, f"Trae/{TRAE_VERSION}")


def collect_headers(credential: dict) -> dict:
    """用量/余额采集请求头（旧版本 0.1.51 形状，但设备身份仍来自统一身份链）。"""
    rid = str(uuid.uuid4())
    trace = rid.replace("-", "")[:32]
    token = (credential or {}).get("accessToken") or ""
    machine_id, device_id = _device_identity(credential or {})
    return {
        "Authorization": f"Cloud-IDE-JWT {token}", "X-Ide-Token": token, "x-plugin-channel": "icube-ai",
        "User-Agent": "Trae/0.1.51", "x-app-id": TRAE_APP_ID, "x-app-version-code": "0.1.51",
        "x-ide-version-code": "0.1.51", "x-custom-trace-id": trace, "request-traffic-type": "prod",
        "Content-Type": "application/json", "Origin": "https://www.trae.cn", "Referer": "https://www.trae.cn/",
        "x-machine-id": machine_id, "x-device-id": device_id,
    }


def checkin_headers(user_id: str, access_token: str, credential: dict | None = None) -> dict:
    trace = uuid.uuid4().hex
    return {
        "Content-Type": "application/json",
        "Accept": "*/*",
        "Accept-Language": "zh-CN",
        "User-Agent": TRAE_UA,
        "Authorization": f"Cloud-IDE-JWT {access_token}",
        "X-Market-Client-Id": TRAE_MARKET_CLIENT,
        "X-Market-User-Id": derive_market_user_id(user_id),
        "X-User-Region": "CN",
        "X-Device-Id": checkin_device_id(user_id, credential),
        "X-Lgw-Req-Sdk-Type": "3",
        "Package-Type": "stable_cn",
        "X-Lscbd-Aid": "787976",
        "X-Lscbd-Platform": "windows",
        "App-Version": TRAE_IDE_VERSION,
        "X-Tt-Trace-Id": f"00-{trace}-01",
        "Vscode-Sessionid": derive_session_id(user_id),
        "X-Request-Id": str(uuid.uuid4()),
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "no-cors",
        "Sec-Fetch-Site": "none",
    }


def login_headers(kind: str, token: str = "") -> dict:
    h = {"Content-Type": "application/json", "Accept": "application/json"}
    if kind == "userinfo" and token:
        h["Authorization"] = f"Cloud-IDE-JWT {token}"
        h["x-cloudide-token"] = token
    return h


def refresh_headers(credential: dict | None = None) -> dict:
    h = {"Content-Type": "application/json", "Accept": "application/json"}
    if credential is not None:
        ident = resolve_trae_identity(str((credential or {}).get("edition") or "cn"))
        h.update(identity_headers(ident))
        h["User-Agent"] = f"Trae/{TRAE_VERSION}"
    return h


def device_identity_pair(uid: str, credential: dict | None = None) -> dict:
    """账号行 device 字段的唯一设备身份入口。"""
    if not uid:
        return {}
    ident = resolve_trae_identity(str((credential or {}).get("edition") or "cn"))
    mid = machine_id_of(ident)
    if not mid:
        return {}
    return {"machineId": mid, "sessionId": checkin_device_id(uid, credential)}


def login_device_params(edition: str = "cn") -> dict:
    """授权链接中 machine_id/device_id 相关参数的唯一来源。"""
    ident = resolve_trae_identity(edition)
    return {"machine_id": machine_id_of(ident), "device_id": device_id_of(ident)}


def credential_device_id(credential: dict) -> str:
    """出站请求体里 device_id 字段的唯一来源。"""
    return device_id_of(resolve_trae_identity(str((credential or {}).get("edition") or "cn")))
