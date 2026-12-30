"""平台令牌加密存储：MySQL ``platform_tokens`` 表 + AES-256-GCM。

设计约定（2026-12-30 掉号事故后，由原 WorkBuddy 专用实现通用化）：

- 以 ``(platform, account_id)`` 为主键，任何平台都共用同一套存储与密钥；
- 只把 refreshToken 当敏感件：落库一律密文，明文只在服务进程内存里出现；
  accessToken 仍可留在 vault 文件明文供中转直读（WorkBuddy 也会存一份密文备用）；
- 密钥不落库：优先取环境变量 ``TOKEN_KEY``（兼容旧名 ``WB_TOKEN_KEY``），
  否则取 ``<data_dir>/.token_key``（兼容旧文件 ``.wb_token_key``，0600，首次自动生成 32 字节）；
  已存在的密钥文件内容非法时绝不重建覆盖，否则旧密文永久不可解；
- 密文 AAD 绑定 ``platform:account_id``，解密时兼容旧的 ``account_id`` 绑定（用于迁移旧 wb_tokens）；
- 兼容读取旧表 ``wb_tokens``（WorkBuddy），首次加载未迁移行时可直接解出，迁移脚本负责搬入新表；
- 对外只提供写入接口（写令牌 / 改到期时间 / 标吊销），没有任何接口返回令牌明文；
- 本模块的函数只给本服务进程内的代码调用（refresh / login / direct hydrate）。
"""
from __future__ import annotations

import base64
import os
import time
from typing import Any

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .config import settings
from .db import db

_TABLE = "platform_tokens"
_KEY_FILE_NAME = ".token_key"
_LEGACY_KEY_FILE_NAME = ".wb_token_key"
_LEGACY_WB_TABLE = "wb_tokens"


def _settings_key() -> str:
    return str(getattr(settings, "token_key", "") or getattr(settings, "wb_token_key", "") or "").strip()


def _b64d(s: str) -> bytes | None:
    """解 base64 密钥；容忍缺失尾部 '=' 填充（配置文件手写/切字符串时常见）。"""
    try:
        t = str(s).strip()
        t += "=" * (-len(t) % 4)
        raw = base64.b64decode(t)
        return raw if len(raw) in (16, 24, 32) else None
    except Exception:
        return None


def _key_from_env() -> bytes | None:
    env = os.getenv("TOKEN_KEY") or os.getenv("WB_TOKEN_KEY") or _settings_key()
    if not env:
        return None
    return _b64d(env)


def _key_file_candidates() -> list[str]:
    base = str(getattr(settings, "data_dir", "") or "/app/data")
    return [os.path.join(base, _KEY_FILE_NAME), os.path.join(base, _LEGACY_KEY_FILE_NAME)]


def _key_file_path() -> str:
    """优先沿用已存在的通用密钥文件，其次旧的 .wb_token_key，都没有时默认 .token_key。"""
    for path in _key_file_candidates():
        if os.path.exists(path):
            return path
    return _key_file_candidates()[0]


def _key_from_file(create: bool = True) -> bytes | None:
    """读取密钥文件。

    安全约束：任何候选密钥文件已存在但内容非法时，**绝不重新生成覆盖**（否则用旧密钥
    加密的密文会永久不可解）；只在所有候选都不存在且 create=True 时新建 .token_key。
    """
    for path in _key_file_candidates():
        if os.path.exists(path):
            try:
                with open(path, "rb") as f:
                    raw = f.read().strip()
            except Exception:
                return None
            return _b64d(raw.decode("ascii", "ignore"))
    if not create:
        return None
    path = _key_file_candidates()[0]
    try:
        key = os.urandom(32)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(base64.b64encode(key))
        return key
    except Exception:
        return None


def _key() -> bytes | None:
    return _key_from_env() or _key_from_file()


def _aesgcm() -> AESGCM | None:
    k = _key()
    return AESGCM(k) if k else None


def _enc(platform: str, account_id: str, plain: str) -> str:
    g = _aesgcm()
    if g is None or not plain:
        return ""
    aad = f"{platform}:{account_id}".encode("utf-8")
    nonce = os.urandom(12)
    ct = g.encrypt(nonce, plain.encode("utf-8"), aad)
    return base64.b64encode(nonce + ct).decode("ascii")


def _dec(platform: str, account_id: str, blob: str) -> str:
    """解密；兼容旧 wb_tokens 用的 AAD=account_id 密文。"""
    g = _aesgcm()
    if g is None or not blob:
        return ""
    raw = base64.b64decode(blob.encode("ascii"))
    if len(raw) < 13:
        return ""
    nonce, ct = raw[:12], raw[12:]
    try:
        return g.decrypt(nonce, ct, f"{platform}:{account_id}".encode("utf-8")).decode("utf-8")
    except InvalidTag:
        if platform == "WorkBuddy":
            return g.decrypt(nonce, ct, str(account_id).encode("utf-8")).decode("utf-8")
        raise


def ensure_schema() -> bool:
    """建表（幂等）。DB 不可用时返回 False，调用方回退 vault 文件。"""
    try:
        db.execute(
            """CREATE TABLE IF NOT EXISTS platform_tokens (
                platform VARCHAR(32) NOT NULL,
                account_id VARCHAR(191) NOT NULL,
                access_token_enc TEXT NOT NULL,
                refresh_token_enc TEXT NOT NULL,
                expires_at_ms BIGINT NOT NULL DEFAULT 0,
                refresh_expires_at_ms BIGINT NOT NULL DEFAULT 0,
                refreshed_at_ms BIGINT NOT NULL DEFAULT 0,
                domain VARCHAR(191) NOT NULL DEFAULT '',
                nickname VARCHAR(191) NOT NULL DEFAULT '',
                refresh_revoked TINYINT NOT NULL DEFAULT 0,
                refresh_revoked_at VARCHAR(64) NOT NULL DEFAULT '',
                updated_at_ms BIGINT NOT NULL DEFAULT 0,
                PRIMARY KEY (platform, account_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"""
        )
        return True
    except Exception:
        return False


def available() -> bool:
    return ensure_schema() and _aesgcm() is not None


def put_tokens(
    platform: str,
    account_id: str,
    access_token: str,
    refresh_token: str,
    expires_at_ms: int = 0,
    refresh_expires_at_ms: int = 0,
    refreshed_at_ms: int = 0,
    domain: str = "",
    nickname: str = "",
) -> bool:
    """写入/更新令牌（密文）。返回 False 表示 DB/密钥不可用，调用方可回退文件。"""
    plat = str(platform or "").strip()
    uid = str(account_id or "").strip()
    if not plat or not uid or not ensure_schema():
        return False
    if _aesgcm() is None:
        return False
    now_ms = int(time.time() * 1000)
    try:
        rows = db.query(
            "SELECT account_id FROM platform_tokens WHERE platform=%s AND account_id=%s",
            (plat, uid),
        )
        if rows:
            # 只覆盖非空令牌字段：手动导入 accessToken 时不能把已有 refreshToken 清掉
            sets = ["updated_at_ms=%s"]
            args: list[Any] = [now_ms]
            sets.append("access_token_enc=%s")
            args.append(_enc(plat, uid, access_token) or "")
            if refresh_token:
                sets.append("refresh_token_enc=%s")
                args.append(_enc(plat, uid, refresh_token) or "")
                sets.append("refresh_revoked=0")
                sets.append("refresh_revoked_at=%s")
                args.append("")
            for col, val in (
                ("expires_at_ms", int(expires_at_ms or 0)),
                ("refresh_expires_at_ms", int(refresh_expires_at_ms or 0)),
                ("refreshed_at_ms", int(refreshed_at_ms or 0)),
                ("domain", str(domain or "")),
                ("nickname", str(nickname or "")),
            ):
                if val:
                    sets.append(f"{col}=%s")
                    args.append(val)
            args.extend((plat, uid))
            db.execute(
                f"UPDATE platform_tokens SET {', '.join(sets)} WHERE platform=%s AND account_id=%s",
                tuple(args),
            )
        else:
            db.execute(
                "INSERT INTO platform_tokens (platform, account_id, access_token_enc, refresh_token_enc, "
                "expires_at_ms, refresh_expires_at_ms, refreshed_at_ms, domain, nickname, "
                "refresh_revoked, refresh_revoked_at, updated_at_ms) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,0,'',%s)",
                (
                    plat,
                    uid,
                    _enc(plat, uid, access_token) or "",
                    _enc(plat, uid, refresh_token) or "",
                    int(expires_at_ms or 0),
                    int(refresh_expires_at_ms or 0),
                    int(refreshed_at_ms or 0),
                    str(domain or ""),
                    str(nickname or ""),
                    now_ms,
                ),
            )
        return True
    except Exception:
        return False


def put_refresh(
    platform: str,
    account_id: str,
    refresh_token: str,
    expires_at_ms: int = 0,
    refreshed_at_ms: int = 0,
) -> bool:
    """只写 refreshToken（Trae / MiniMax 这类 accessToken 留文件、只加密 refreshToken 的平台用）。"""
    plat = str(platform or "").strip()
    uid = str(account_id or "").strip()
    if not plat or not uid or not refresh_token or not ensure_schema():
        return False
    if _aesgcm() is None:
        return False
    now_ms = int(time.time() * 1000)
    try:
        blob = _enc(plat, uid, refresh_token)
        rows = db.query(
            "SELECT account_id FROM platform_tokens WHERE platform=%s AND account_id=%s",
            (plat, uid),
        )
        if rows:
            sets = ["refresh_token_enc=%s", "refresh_revoked=0", "refresh_revoked_at=%s",
                    "updated_at_ms=%s"]
            args: list[Any] = [blob, "", now_ms]
            if expires_at_ms:
                sets.append("expires_at_ms=%s")
                args.append(int(expires_at_ms))
            if refreshed_at_ms:
                sets.append("refreshed_at_ms=%s")
                args.append(int(refreshed_at_ms))
            args.extend((plat, uid))
            db.execute(
                f"UPDATE platform_tokens SET {', '.join(sets)} WHERE platform=%s AND account_id=%s",
                tuple(args),
            )
        else:
            db.execute(
                "INSERT INTO platform_tokens (platform, account_id, access_token_enc, refresh_token_enc, "
                "expires_at_ms, refresh_expires_at_ms, refreshed_at_ms, domain, nickname, "
                "refresh_revoked, refresh_revoked_at, updated_at_ms) "
                "VALUES (%s,%s,'',%s,%s,0,%s,'','',0,'',%s)",
                (plat, uid, blob, int(expires_at_ms or 0), int(refreshed_at_ms or 0), now_ms),
            )
        return True
    except Exception:
        return False


def update_expiry(
    platform: str,
    account_id: str,
    expires_at_ms: int = 0,
    refresh_expires_at_ms: int = 0,
    refreshed_at_ms: int = 0,
) -> bool:
    """只更新到期时间（不碰令牌）。"""
    plat = str(platform or "").strip()
    uid = str(account_id or "").strip()
    if not plat or not uid or not ensure_schema():
        return False
    try:
        db.execute(
            "UPDATE platform_tokens SET expires_at_ms=%s, refresh_expires_at_ms=%s, refreshed_at_ms=%s, "
            "updated_at_ms=%s WHERE platform=%s AND account_id=%s",
            (
                int(expires_at_ms or 0),
                int(refresh_expires_at_ms or 0),
                int(refreshed_at_ms or 0),
                int(time.time() * 1000),
                plat,
                uid,
            ),
        )
        return True
    except Exception:
        return False


def mark_revoked(platform: str, account_id: str, revoked_at: str = "") -> bool:
    plat = str(platform or "").strip()
    uid = str(account_id or "").strip()
    if not plat or not uid or not ensure_schema():
        return False
    try:
        db.execute(
            "UPDATE platform_tokens SET refresh_revoked=1, refresh_revoked_at=%s, updated_at_ms=%s "
            "WHERE platform=%s AND account_id=%s",
            (str(revoked_at or time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())),
             int(time.time() * 1000), plat, uid),
        )
        return True
    except Exception:
        return False


def _legacy_wb_row(uid: str) -> dict | None:
    """读旧表 wb_tokens 的一行（尚未迁移的 WorkBuddy 密文）。"""
    try:
        return db.one(
            "SELECT access_token_enc, refresh_token_enc, expires_at_ms, refresh_expires_at_ms, "
            "refreshed_at_ms, domain, nickname, refresh_revoked, refresh_revoked_at "
            "FROM wb_tokens WHERE account_id=%s",
            (uid,),
        )
    except Exception:
        return None


def load_tokens(platform: str, account_id: str) -> dict | None:
    """进程内读取并解密令牌。仅供本服务内部使用，绝不暴露给 HTTP 层。"""
    plat = str(platform or "").strip()
    uid = str(account_id or "").strip()
    if not plat or not uid or not ensure_schema():
        return None
    try:
        row = db.one(
            "SELECT access_token_enc, refresh_token_enc, expires_at_ms, refresh_expires_at_ms, "
            "refreshed_at_ms, domain, nickname, refresh_revoked, refresh_revoked_at "
            "FROM platform_tokens WHERE platform=%s AND account_id=%s",
            (plat, uid),
        )
    except Exception:
        return None
    if not row and plat == "WorkBuddy":
        row = _legacy_wb_row(uid)
    if not row:
        return None
    # 逐列独立解密：某列密文解不开（例如换过密钥的旧值）不得拖死整条记录
    def _safe_dec(blob) -> str:
        try:
            return _dec(plat, uid, blob or "")
        except Exception:
            return ""

    return {
        "accessToken": _safe_dec(row.get("access_token_enc")),
        "refreshToken": _safe_dec(row.get("refresh_token_enc")),
        "expiresAtMs": int(row.get("expires_at_ms") or 0),
        "refreshExpiresAtMs": int(row.get("refresh_expires_at_ms") or 0),
        "refreshedAtMs": int(row.get("refreshed_at_ms") or 0),
        "domain": str(row.get("domain") or ""),
        "nickname": str(row.get("nickname") or ""),
        "refreshRevoked": bool(row.get("refresh_revoked")),
        "refreshRevokedAt": str(row.get("refresh_revoked_at") or ""),
    }


def meta(platform: str, account_id: str) -> dict | None:
    """只读元数据（不含任何令牌字段）。"""
    plat = str(platform or "").strip()
    uid = str(account_id or "").strip()
    if not plat or not uid or not ensure_schema():
        return None
    try:
        row = db.one(
            "SELECT platform, account_id, expires_at_ms, refresh_expires_at_ms, refreshed_at_ms, domain, "
            "nickname, refresh_revoked, refresh_revoked_at, updated_at_ms FROM platform_tokens "
            "WHERE platform=%s AND account_id=%s",
            (plat, uid),
        )
    except Exception:
        return None
    if not row:
        return None
    return {
        "platform": row.get("platform"),
        "accountId": row.get("account_id"),
        "expiresAtMs": int(row.get("expires_at_ms") or 0),
        "refreshExpiresAtMs": int(row.get("refresh_expires_at_ms") or 0),
        "refreshedAtMs": int(row.get("refreshed_at_ms") or 0),
        "domain": row.get("domain") or "",
        "nickname": row.get("nickname") or "",
        "refreshRevoked": bool(row.get("refresh_revoked")),
        "refreshRevokedAt": row.get("refresh_revoked_at") or "",
        "updatedAtMs": int(row.get("updated_at_ms") or 0),
    }


def delete(platform: str, account_id: str) -> bool:
    plat = str(platform or "").strip()
    uid = str(account_id or "").strip()
    if not plat or not uid or not ensure_schema():
        return False
    try:
        db.execute(
            "DELETE FROM platform_tokens WHERE platform=%s AND account_id=%s", (plat, uid)
        )
        return True
    except Exception:
        return False
