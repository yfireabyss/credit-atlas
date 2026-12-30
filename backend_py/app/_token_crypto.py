# -*- coding: utf-8 -*-
"""平台令牌加密存储核心（源码版 → 编译为二进制发行）。

⚠️ 本文件是**加密实现的唯一源码**。
   发行版只携带编译产物 `app/_token_crypto.so`（见 backend_py/Dockerfile 的构建步骤），
   源码不进发行包、不进源码归档；仓库内仅供开发与审计。

职责：
  - AES-256-GCM 密钥解析：环境变量 TOKEN_KEY / WB_TOKEN_KEY → 密钥文件 → 自动生成
  - 密文封装：base64(nonce ‖ ciphertext)，AAD = "<platform>:<account_id>"
  - 列级独立解密：某列解不开不拖死整条记录
  - 兼容旧 WorkBuddy 密文（AAD = account_id）

对外接口（编译后仍然同名）：
  available() -> bool
  encrypt(platform, account_id, plain) -> str
  decrypt(platform, account_id, blob) -> str
  safe_decrypt(platform, account_id, blob) -> str
  key_fingerprint() -> str      # 密钥指纹（只读，用于核对是不是同一把密钥）

⚠️ **明文只在进程内流转**：refreshToken 从库中读出（解密）→ 只在内存里用 →
  换发到新值后立即加密写回。落盘路径（凭据文件、库表）永远只有密文；
  唯一会出现明文的地方是「用户新增 / 重新授权」时的入参，那是必须的。
"""
from __future__ import annotations

import base64
import hashlib
import os

try:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.exceptions import InvalidTag
except Exception:  # pragma: no cover
    AESGCM = None
    InvalidTag = Exception

_KEY_FILE_NAME = ".token_key"
_LEGACY_KEY_FILE_NAME = ".wb_token_key"
_ENV_KEY_NAMES = ("TOKEN_KEY", "WB_TOKEN_KEY")


def _b64d(text: str) -> bytes | None:
    """解析 base64 / hex 形式的密钥；不合法返回 None。"""
    raw = str(text or "").strip()
    if not raw:
        return None
    try:
        data = base64.b64decode(raw + "=" * (-len(raw) % 4), validate=False)
        if len(data) == 32:
            return data
    except Exception:
        pass
    try:
        data = bytes.fromhex(raw)
        if len(data) == 32:
            return data
    except Exception:
        pass
    return None


def _settings_key() -> str:
    try:
        from . import config
        return str(getattr(config.settings, "token_key", "") or "")
    except Exception:
        return ""


def _data_dir() -> str:
    # 与 settings 同源：优先 token_store 持有的那个 settings（测试会 monkeypatch 它）
    try:
        from . import token_store as _ts
        d = getattr(_ts.settings, "data_dir", "")
        if d:
            return str(d)
    except Exception:
        pass
    try:
        from . import config
        return str(getattr(config.settings, "data_dir", "") or "/app/data")
    except Exception:
        return "/app/data"


def _key_from_env() -> bytes | None:
    for name in _ENV_KEY_NAMES:
        raw = os.getenv(name)
        if raw:
            got = _b64d(raw)
            if got:
                return got
    # 配置键一律问 token_store 的 _settings_key（这样测试/旧调用方覆盖它时能生效）
    raw = ""
    try:
        from . import token_store as _ts
        raw = _ts._settings_key()
    except Exception:
        raw = _settings_key()
    return _b64d(raw) if raw else None


def _key_file_candidates() -> list[str]:
    base = _data_dir()
    return [os.path.join(base, _KEY_FILE_NAME), os.path.join(base, _LEGACY_KEY_FILE_NAME)]


def _key_file_path() -> str:
    for path in _key_file_candidates():
        if os.path.exists(path):
            return path
    return _key_file_candidates()[0]


def _key_from_file(create: bool = True) -> bytes | None:
    path = _key_file_path()
    # 事故回归：任何候选密钥文件已存在但内容非法时，绝不重新生成覆盖（旧密文会永久不可解）
    for cand in _key_file_candidates():
        if os.path.exists(cand):
            try:
                with open(cand, "rb") as f:
                    raw = f.read().strip()
            except Exception:
                return None
            return _b64d(raw.decode("ascii", "ignore"))
    if not create:
        return None
    path = _key_file_candidates()[0]
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        key = os.urandom(32)
        tmp = f"{path}.tmp-{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(base64.b64encode(key).decode("ascii"))
        try:
            os.chmod(tmp, 0o600)
        except Exception:
            pass
        os.replace(tmp, path)
        return key
    except Exception:
        return None


def _key() -> bytes | None:
    return _key_from_env() or _key_from_file(create=True)


def _aesgcm():
    key = _key()
    return AESGCM(key) if key else None


def available() -> bool:
    """加密可用：cryptography 在位且密钥可得。"""
    return AESGCM is not None and _aesgcm() is not None


def key_fingerprint() -> str:
    """密钥指纹（sha256 前 8 字节的十六进制）——只读，用来核对是否同一把密钥。"""
    key = _key()
    if not key:
        return ""
    return hashlib.sha256(key).hexdigest()[:16]


def encrypt(platform: str, account_id: str, plain: str) -> str:
    """加密 → base64(nonce ‖ ciphertext)；AAD 绑定 platform:account_id。"""
    g = _aesgcm()
    if g is None or not plain:
        return ""
    aad = f"{platform}:{account_id}".encode("utf-8")
    nonce = os.urandom(12)
    ct = g.encrypt(nonce, plain.encode("utf-8"), aad)
    return base64.b64encode(nonce + ct).decode("ascii")


def decrypt(platform: str, account_id: str, blob: str) -> str:
    """解密；兼容旧 WorkBuddy 密文（AAD = account_id）。"""
    g = _aesgcm()
    if g is None or not blob:
        return ""
    try:
        raw = base64.b64decode(str(blob).encode("ascii"))
    except Exception:
        return ""
    if len(raw) < 13:
        return ""
    nonce, ct = raw[:12], raw[12:]
    try:
        return g.decrypt(nonce, ct, f"{platform}:{account_id}".encode("utf-8")).decode("utf-8")
    except InvalidTag:
        if platform == "WorkBuddy":
            # 兼容旧密文（AAD 只绑 account_id）；解不开就抛，别吞异常
            return g.decrypt(nonce, ct, str(account_id).encode("utf-8")).decode("utf-8")
        raise


def safe_decrypt(platform: str, account_id: str, blob: str) -> str:
    """列级独立解密：解不开返回空串，不抛异常、不拖死整条记录。"""
    try:
        return decrypt(platform, account_id, blob or "")
    except Exception:
        return ""


# ── 令牌读写（进程内闭环：读密文 → 解密 → 用 → 加密写回）────────────────────
def _db():
    """取数据库句柄（延迟导入，避免与 token_store 的循环依赖）。"""
    try:
        from .db import db
        return db
    except Exception:
        return None


def get_refresh(platform: str, account_id: str) -> str:
    """从令牌库取出 refreshToken 明文（**仅进程内**，调用方不得落盘）。

    这是「自动续期」读取令牌的唯一入口：调用方拿到的是内存里的明文，
    用完立刻丢；库表与凭据文件里始终只有密文。
    """
    plat = str(platform or "").strip()
    uid = str(account_id or "").strip()
    if not plat or not uid:
        return ""
    db = _db()
    if db is None:
        return ""
    try:
        row = db.one(
            "SELECT refresh_token_enc FROM platform_tokens WHERE platform=%s AND account_id=%s",
            (plat, uid),
        )
    except Exception:
        return ""
    if not row:
        return ""
    blob = row.get("refresh_token_enc") if hasattr(row, "get") else None
    return safe_decrypt(plat, uid, blob or "")


def store_refresh(platform: str, account_id: str, plain: str, *,
                  expires_at_ms: int = 0, refresh_expires_at_ms: int = 0,
                  refreshed_at_ms: int = 0) -> bool:
    """把 refreshToken 加密后写入令牌库（进程内闭环的写回端）。

    调用方拿到的是换发后的**明文**新值，交给这里之后就不再需要保管明文。
    """
    plat = str(platform or "").strip()
    uid = str(account_id or "").strip()
    raw = str(plain or "")
    if not plat or not uid or not raw:
        return False
    db = _db()
    if db is None:
        return False
    try:
        from . import token_store as _ts
        return bool(_ts.put_refresh(plat, uid, raw, expires_at_ms=expires_at_ms,
                                    refresh_expires_at_ms=refresh_expires_at_ms,
                                    refreshed_at_ms=refreshed_at_ms))
    except Exception:
        return False
