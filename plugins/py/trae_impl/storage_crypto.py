"""Trae 桌面 storage.json 的值解密（与 DSH 原生插件 dsh-connect-trae src/decrypt.ts 逐字节同式）。

Trae 把 `storage.json` 里的每个 `iCubeAuthInfo://…` 值用自带的方案加密：

    [6 字节 header][32 字节 random][AES-128-CBC 密文]

密钥与 IV 来自 ``sha512(sha512(random) || salt)``，密文载荷是 ``sha512(body) || body``，
解密后用前 64 字节的 sha512 校验完整性。salt 由 header 决定：

    header = 74 63 05 10 00 00  →  aes         （salt = SALT_A ^ SALT_B）
    header = 12 39 20 20 02 03  →  aes-private （salt = SALT_C ^ SALT_D）

**为什么中转需要它**：设备密钥对（`privateKeyPEM` / `publicKeyPEM`）就存在
`iCubeAuthInfo://icube-dc:<数字后缀>` 这一条里，且与登录注册设备时用的公钥同源。
没有它，续期就无法走「当前契约」（`/trae/api/v3/oauth/ExchangeToken` + DeviceProof），
只能退到已废弃的 legacy 端点——上游随时可能关掉。

⚠️ 账号信息的**存储位置**仍按本项目自己的约定（凭据目录下的
`.trae-auth.cn.json`），这里只解客户端 storage.json 里的**设备身份与密钥**，
不碰任何账号凭据。
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
from typing import Any

TRAE_AUTH_STORAGE_KEY = "iCubeAuthInfo://icube.cloudide"

_SALT_A = bytes([82, 9, 106, 213, 48, 54, 165, 56, 191, 64, 163, 158, 129, 243, 215, 251,
                 124, 227, 57, 130, 155, 47, 255, 135, 52, 142, 67, 68, 196, 222, 233, 203,
                 84, 123, 148, 50, 166, 194, 35, 61, 238, 76, 149, 11, 66, 250, 195, 78, 8,
                 46, 161, 102, 40, 217, 36, 178, 118, 91, 162, 73, 109, 139, 209, 37])
_SALT_B = bytes([31, 221, 168, 51, 136, 7, 199, 49, 177, 18, 16, 89, 39, 128, 236, 95,
                 96, 81, 127, 169, 25, 181, 74, 13, 45, 229, 122, 159, 147, 201, 156, 239,
                 160, 224, 59, 77, 174, 42, 245, 176, 200, 235, 187, 60, 131, 83, 153, 97,
                 23, 43, 4, 126, 186, 119, 214, 38, 225, 105, 20, 99, 85, 33, 12, 125])
_SALT_C = bytes([191, 192, 216, 250, 122, 246, 220, 97, 31, 254, 98, 27, 8, 72, 71, 176,
                 135, 99, 96, 18, 127, 101, 203, 104, 211, 102, 191, 125, 37, 72, 150, 156,
                 51, 229, 121, 35, 17, 153, 141, 177, 110, 131, 150, 128, 172, 255, 254, 6,
                 18, 140, 55, 62, 236, 249, 135, 64, 135, 12, 117, 4, 89, 149, 168, 209])
_SALT_D = bytes([246, 204, 26, 232, 232, 70, 129, 109, 223, 146, 169, 242, 23, 241, 105,
                 145, 50, 196, 165, 42, 254, 120, 3, 54, 244, 207, 209, 85, 53, 6, 138, 106,
                 175, 148, 31, 204, 186, 186, 165, 182, 87, 142, 49, 10, 39, 110, 26, 154,
                 86, 56, 173, 125, 18, 64, 198, 225, 99, 99, 83, 82, 191, 134, 76, 170])

_HEADER_AES = bytes([0x74, 0x63, 0x05, 0x10, 0x00, 0x00])
_HEADER_AES_PRIVATE = bytes([18, 57, 32, 32, 2, 3])


def _xor(a: bytes, b: bytes) -> bytes:
    return bytes(x ^ y for x, y in zip(a, b))


def _salt_for(header: bytes) -> bytes:
    if header == _HEADER_AES:
        return _xor(_SALT_A, _SALT_B)
    if header == _HEADER_AES_PRIVATE:
        return _xor(_SALT_C, _SALT_D)
    raise ValueError("unsupported Trae auth encryption header")


def decrypt_storage_value(encoded: str) -> str:
    """解一个 `iCubeAuthInfo` 值为明文 JSON 字符串。

    格式：[6 字节 header][32 字节 random][AES-128-CBC 密文]，载荷是 sha512(body)||body。
    """
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

    raw = base64.b64decode(encoded)
    if len(raw) <= 102:
        raise ValueError("Trae auth ciphertext is too short")
    header = raw[:6]
    salt = _salt_for(header)
    random = raw[6:38]
    encrypted = raw[38:]
    first = hashlib.sha512(random).digest()
    derived = hashlib.sha512(first + salt).digest()
    cipher = Cipher(algorithms.AES(derived[:16]), modes.CBC(derived[16:32]))
    decryptor = cipher.decryptor()
    padded = decryptor.update(encrypted) + decryptor.finalize()
    # 去 PKCS#7 填充
    pad = padded[-1]
    if 1 <= pad <= 16 and padded[-pad:] == bytes([pad]) * pad:
        padded = padded[:-pad]
    if len(padded) < 64:
        raise ValueError("Trae auth plaintext is too short")
    expected, plaintext = padded[:64], padded[64:]
    if hashlib.sha512(plaintext).digest() != expected:
        raise ValueError("Trae auth integrity check failed")
    return plaintext.decode("utf-8")


def parse_auth_value(value: str) -> Any:
    """解并解析一个 auth 值；已是明文 JSON 的直接解析。"""
    text = (value or "").strip()
    if not text:
        raise ValueError("Trae auth value is empty")
    if text.startswith("{"):
        return json.loads(text)
    return json.loads(decrypt_storage_value(text))


def device_key_pair(storage: dict, entry: dict | None = None) -> dict:
    """从 storage.json 里取注册设备密钥对 {privateKeyPEM, publicKeyPEM}。

    必须用**提供 x-device-id 的那条** entry（`iCubeAuthInfo://icube-dc:<数字后缀>`）：
    续期请求体里 `DeviceInfo.DeviceID` 与 `DevicePublicKey` 是配套的，上游会用别的设备
    的密钥签出的 proof 拒绝（20403 Token device not match）。取不到就返回空 dict，
    调用方据此退回 legacy 契约。
    """
    if not isinstance(storage, dict):
        return {}
    target = entry or {}
    key = str(target.get("key") or "")
    if not key:
        return {}
    encoded = storage.get(key)
    if not isinstance(encoded, str) or not encoded.strip():
        return {}
    try:
        parsed = parse_auth_value(encoded)
    except Exception:
        return {}
    if not isinstance(parsed, dict):
        return {}
    private = str(parsed.get("privateKeyPEM") or "").strip()
    public = str(parsed.get("publicKeyPEM") or "").strip()
    if not private or not public:
        return {}
    return {"privateKeyPEM": private, "publicKeyPEM": public}
