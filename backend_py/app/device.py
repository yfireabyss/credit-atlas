"""设备身份（核心持有）：派生 / 自定义，账号的设备标识与轮换。

从 api.py 抽出，统一由本模块实现；api.py 只做路由与参数校验。
"""
from __future__ import annotations

import re


def _device_salt(data: dict) -> str:
    """平台设备盐（platform.json 的 deviceSalt）；缺失时生成并落盘。"""
    salt = str(data.get("deviceSalt") or "")
    if len(salt) != 64 or any(c not in "0123456789abcdef" for c in salt):
        import secrets as _secrets
        salt = _secrets.token_hex(32)
        data["deviceSalt"] = salt
    return salt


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


