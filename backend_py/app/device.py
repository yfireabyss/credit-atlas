"""设备身份（核心持有）：派生 / 自定义，账号的设备标识与轮换。

从 api.py 抽出，统一由本模块实现；api.py 只做路由与参数校验。

## 盐为什么必须独立成文件（2026-12-31）

设备盐原本放在 `platform.json` 的 `deviceSalt` 段里。那是一个**会被整份重写**的混合
状态文件（配置 + 账号行 + 运行态 + 日志，全项目约 90 处写它），于是：

- 任何一处拿旧快照整份覆盖，只要那一版快照缺 `deviceSalt`，`_device_salt()` 就会
  **重新生成一个随机盐**；
- 盐一变，**所有账号的派生设备码同时翻新** —— 上游看到的是「同一批账号在同一天
  集体换了新设备」，这是最典型的账号池异常信号；
- 症状与 2026-12-30 的掉号完全吻合：代码做了一次大更新之后，好几天没用过的老账号
  也跟着一起不能用了。

所以现在：**盐只存在 `DATA_DIR/device-salt.json`，一次性生成、永不改写**。
`platform.json` 里的旧 `deviceSalt` 只在**首次**迁移时读一次（读走即从 platform.json
里删掉，避免它再被别的写方当成权威值复制回去）。

派生值本身（账号 → 设备 id）仍按 uid 走：官方设备身份只能由 Turing Shield SDK 签发，
派生是明确选择「牺牲真实性、换账号隔离」的那一格（见 dsh-connect-workbuddy
`src/device-id.ts` 的说明）。要点是：**派生必须稳定** —— 同一个 uid 在同一台机器上，
无论平台状态文件怎么被改写、重启多少次，设备码必须恒同。
"""
from __future__ import annotations

import json
import os
import re


def _salt_path() -> str:
    """设备盐文件路径 —— 与 WB 插件同名同格式：`$DATA_DIR/.workbuddy-device.json`。"""
    return os.path.join(os.environ.get("DATA_DIR", "/app/data"), ".workbuddy-device.json")


def _valid_salt(salt: str) -> bool:
    return len(salt) == 64 and all(c in "0123456789abcdef" for c in salt)


def _load_salt_file() -> str:
    """读盐文件；不存在或内容不合法返回空串。

    校验与 DSH 插件 device-salt.ts 同口径：`version == 1` 且 salt 为 64 位小写 hex；
    读不懂就是读不懂，**不重新生成**（那等于静默换设备）。
    """
    import json
    try:
        with open(_salt_path(), "r", encoding="utf-8") as f:
            doc = json.load(f)
    except Exception:
        return ""
    if int((doc or {}).get("version") or 0) != 1:
        return ""
    salt = str((doc or {}).get("salt") or "")
    return salt if _valid_salt(salt) else ""


def _write_salt_file(salt: str) -> bool:
    """把盐写进独立文件。写不进去不算致命（调用方仍用这个盐），但必须返回失败。"""
    import json
    try:
        path = _salt_path()
        parent = os.path.dirname(path)
        if parent:
            os.makedirs(parent, exist_ok=True)
        tmp = f"{path}.tmp-{os.getpid()}"
        import time as _time
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"version": 1, "salt": salt,
                       "createdAt": _time.strftime("%Y-%m-%dT%H:%M:%S.000Z", _time.gmtime())}, f)
        try:
            os.chmod(tmp, 0o600)
        except Exception:
            pass
        os.replace(tmp, path)
        return True
    except Exception:
        return False


def _device_salt(data: dict) -> str:
    """平台设备盐 —— **唯一权威是 `DATA_DIR/device-salt.json`**。

    规则只有一条：**盐文件只有一个，内容绝不换**。

    - 文件在且合法 → 用它；
    - 文件不存在 → 生成一次并落盘（首次）；
    - 文件在但读不懂（坏 JSON / version 不对 / 长度不对）→ 返回空串，
      **不重新生成、也不拿别的文件顶替**。盐变了 = 换设备 = device hopping，
      正是风控最想抓的信号，宁可这一轮不发设备头也不能换盐。

    `platform.json` 里的旧 `deviceSalt` 不再被读取（它与网线上真正用的盐不同，
    读它等于凭空换盐）；`data` 参数保留只是为了调用方签名兼容。
    """
    salt = _load_salt_file()
    if salt:
        return salt

    path = _salt_path()
    if os.path.exists(path):
        # 文件在但读不懂：绝不重新生成
        return ""

    # 首次：生成一次并写盘
    import secrets as _secrets
    salt = _secrets.token_hex(32)
    if _write_salt_file(salt):
        return salt
    return ""


def _expand_hmac(salt: str, identity: str, kind: str, length: int, seed: str = "") -> str:
    import hashlib as _hashlib
    out = ""
    counter = 0
    while len(out) < length:
        out += _hashlib.sha256(f"{salt}\0{identity}\0{kind}\0{seed}\0{counter}".encode()).hexdigest()
        counter += 1
    return out[:length]


def _numeric_device_id(seed: str) -> str:
    """Trae 签到设备号：官方客户端的 15 位数字形状，按账号稳定隔离。"""
    import hashlib as _hashlib
    h = _hashlib.sha256(seed.encode()).digest()
    value = int.from_bytes(h[:8], "big")
    return str(10 ** 15 + value % (9 * 10 ** 15))


def _derive_device_identity(platform: str, account_id: str, salt: str, overrides: dict | None = None) -> dict:
    ov = overrides or {}
    long_identity = str(platform).lower() == "trae"
    machine_len = int(ov.get("machineLength") or (64 if long_identity else 36))
    session_len = int(ov.get("sessionLength") or (64 if long_identity else 36))
    identity = f"{platform}:{account_id}"
    seed = str(ov.get("sessionSeed") or "")
    return {
        "machineId": _expand_hmac(salt, identity, "machine", machine_len),
        "sessionId": _expand_hmac(salt, identity,
                                  "rotating-session" if ov.get("sessionMode") == "rotate" else "session",
                                  session_len, seed),
    }


def _apply_device(acc: dict, data: dict) -> None:
    """按旧版 Node 同口径为新账号补齐 device 身份（无 device 字段时只补一次，已有则原样保留）。"""
    cfg = dict(acc.get("device") or {})
    if cfg.get("machineId") and cfg.get("sessionId"):
        acc["device"] = cfg
        return
    salt = _device_salt(data)
    if not salt:
        # 盐不可用（文件读不懂）→ 不派生、不造新盐；保留账号原样，等下轮或人工处理。
        return
    derived = _derive_device_identity(str(acc.get("platform") or ""), str(acc.get("accountId") or acc.get("id") or ""),
                                      salt, cfg)
    if str(acc.get("platform") or "").lower() == "trae":
        derived["sessionId"] = _numeric_device_id(
            f"trae-checkin\0{derived['machineId']}\0{acc.get('accountId') or ''}\0{cfg.get('sessionSeed') or ''}")
    identity = {
        "machineId": cfg.get("sourceMachineId") or cfg.get("customMachineId") or derived["machineId"],
        "sessionId": cfg.get("sourceSessionId") or cfg.get("customSessionId") or derived["sessionId"],
    }
    acc["device"] = {**cfg, **identity, "mode": cfg.get("mode") or "derived",
                     "sessionMode": cfg.get("sessionMode") or "stable",
                     "sessionSeed": cfg.get("sessionSeed") or "",
                     "generation": int(cfg.get("generation") or 0)}
