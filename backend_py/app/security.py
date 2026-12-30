"""认证与安全组件：JWT HS256 短效令牌、HttpOnly Refresh 单次轮换、PBKDF2 口令、RFC6238 TOTP、RBAC 与 CORS。

数据兼容既有 server.js / lib/auth.js：
- MySQL 优先，使用 auth_sessions / auth_mfa / users 表；
- 无 MySQL 或 users 表不存在时回退 data/users.json 与 data/auth-state.json；
- data/users.json 不存在时由 settings.admin_user / admin_pass 初始化 superadmin（allowWebLogin=True）。
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import struct
import time
import uuid
from pathlib import Path
from typing import Any

import jwt

from .config import settings
from .db import db as default_db

PBKDF2_ITERATIONS = 120000
ACCESS_TTL_SECONDS = 900  # 15 分钟
REFRESH_TTL_MS = 7 * 86400 * 1000
SESSION_TTL_MS = 7 * 86400 * 1000
REFRESH_COOKIE = "ct_refresh"
B32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")

# 兼容 Node 版 lib/auth.js 的数据文件路径
USERS_FILE = os.getenv("USERS_FILE", "") or str(Path(settings.data_dir) / "users.json")
KEYS_FILE = os.getenv("KEYS_FILE", "") or str(Path(settings.data_dir) / "apikeys.json")
AUTH_SETTINGS_FILE = os.getenv("AUTH_SETTINGS_FILE", "") or str(Path(settings.data_dir) / "auth-settings.json")
SESSIONS_FILE = os.getenv("SESSIONS_FILE", "") or str(Path(settings.data_dir) / "sessions.json")


def _now_ms() -> int:
    return int(time.time() * 1000)


def _atomic_write(path: Path, text: str, mode: int = 0o600) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp-{os.getpid()}-{secrets.token_hex(4)}")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _read_json(path: Path, fallback: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return fallback


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    s = str(text or "").strip()
    s += "=" * (-len(s) % 4)
    return base64.urlsafe_b64decode(s.encode("ascii"))


def _sha256_hex(text: str) -> str:
    return hashlib.sha256(str(text).encode("utf-8")).hexdigest()


# ---------- 口令哈希（PBKDF2-HMAC-SHA256，120000 轮）----------
def hash_password(password: str, salt: str | None = None, iterations: int = PBKDF2_ITERATIONS) -> str:
    """返回 pbkdf2$<salt>$<hash> 格式字符串。"""
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", str(password).encode("utf-8"), str(salt).encode("utf-8"), int(iterations), dklen=32
    )
    return f"pbkdf2${salt}${digest.hex()}"


def verify_password(password: str, stored: str | dict | None) -> bool:
    """兼容 pbkdf2$<salt>$<hash> 与 lib/auth.js 的 salt/hash/pbkdf2Iterations 格式。"""
    if not stored:
        return False
    if isinstance(stored, dict):
        salt = stored.get("salt")
        expected = stored.get("hash") or stored.get("password_hash")
        iterations = int(stored.get("pbkdf2Iterations") or stored.get("iterations") or PBKDF2_ITERATIONS)
        if not salt or not expected:
            return False
        actual = hashlib.pbkdf2_hmac(
            "sha256", str(password).encode("utf-8"), str(salt).encode("utf-8"), iterations, dklen=32
        ).hex()
        return hmac.compare_digest(actual, str(expected))
    text = str(stored)
    if "$" not in text and ":" in text and text.count(":") == 1:
        salt, expected = text.split(":", 1)
        if salt and expected:
            actual = hashlib.pbkdf2_hmac(
                "sha256", str(password).encode("utf-8"), salt.encode("utf-8"), PBKDF2_ITERATIONS, dklen=32
            ).hex()
            return hmac.compare_digest(actual, expected)
    if not text.startswith("pbkdf2$"):
        return False
    parts = text.split("$")
    if len(parts) != 3:
        return False
    _, salt, expected = parts
    if not salt or not expected:
        return False
    actual = hashlib.pbkdf2_hmac(
        "sha256", str(password).encode("utf-8"), salt.encode("utf-8"), PBKDF2_ITERATIONS, dklen=32
    ).hex()
    return hmac.compare_digest(actual, expected)


def check_password(username: str, password: str, users: dict | None = None) -> bool:
    """兼容 Node 版用户记录的口令校验：salt/hash/pbkdf2Iterations 或 pbkdf2$salt$hash。"""
    record = (users if users is not None else read_users()).get(str(username or ""))
    if not record or record.get("disabled"):
        return False
    return verify_password(password, record)


# ---------- TOTP（RFC 6238，仅用 hmac/hashlib/base64）----------
def generate_totp_secret(size: int = 20) -> str:
    return base64.b32encode(secrets.token_bytes(size)).decode("ascii").rstrip("=")


def base32_decode(secret: str) -> bytes:
    cleaned = re.sub(r"[^A-Za-z2-7]", "", str(secret or "")).upper()
    bits = 0
    value = 0
    out = bytearray()
    for ch in cleaned:
        value = (value << 5) | B32_ALPHABET.index(ch)
        bits += 5
        if bits >= 8:
            out.append((value >> (bits - 8)) & 0xFF)
            bits -= 8
    return bytes(out)


def totp_generate(secret: str, step: int = 30, counter_offset: int = 0, now_ms: int | None = None) -> str:
    now_ms = _now_ms() if now_ms is None else int(now_ms)
    counter = max(0, int(now_ms // 1000 // step) + int(counter_offset))
    msg = struct.pack(">Q", counter)
    digest = hmac.new(base32_decode(secret), msg, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code = (struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1000000
    return f"{code:06d}"


def totp_verify(secret: str, code: str | int | None, window: int = 1, now_ms: int | None = None) -> bool:
    cleaned = re.sub(r"\D", "", str(code or ""))
    if len(cleaned) != 6 or not secret:
        return False
    for offset in range(-int(window), int(window) + 1):
        if hmac.compare_digest(totp_generate(secret, 30, offset, now_ms), cleaned):
            return True
    return False


def totp_uri(username: str, secret: str, issuer: str = "CreditAtlas") -> str:
    from urllib.parse import quote
    return (
        f"otpauth://totp/{quote(issuer)}:{quote(str(username))}"
        f"?secret={secret}&issuer={quote(issuer)}&algorithm=SHA1&digits=6&period=30"
    )


# ---------- RBAC ----------
class Rbac:
    """简化 Casbin 风格策略：superadmin 全通过，admin 管理常规资源，user 只读自己的。"""
    PRIVILEGED = frozenset({"rbac", "security", "superadmin", "system", "users"})

    def __init__(self, policies: list[tuple[str, str, str]] | None = None):
        self.policies = policies or [
            ("superadmin", "*", "*"),
            ("admin", "*", "read"),
            ("admin", "*", "write"),
            ("admin", "*", "delete"),
            ("user", "me", "*"),
            ("user", "usage", "read"),
            ("user", "relay", "*"),
        ]

    def allow(self, role: str, resource: str, action: str,
              owner: str | None = None, actor: str | None = None) -> bool:
        role = str(role or "user").lower()
        resource = str(resource or "")
        action = str(action or "read").lower()
        if role == "superadmin":
            return True
        if role == "admin":
            root = resource.split("/", 1)[0]
            if root in self.PRIVILEGED and action in ("write", "delete", "admin"):
                return False
            return action in ("read", "get", "list", "write", "update", "delete", "create", "*")
        if role == "user":
            if action not in ("read", "get", "list", "*"):
                return False
            if owner is not None and actor is not None and str(owner) != str(actor):
                return False
            root = resource.split("/", 1)[0]
            return root in ("me", "usage", "relay", "profile", "tokens") or resource.startswith("me/")
        for subj, res, act in self.policies:
            if subj != role:
                continue
            if res in ("*", resource) and act in ("*", action):
                return True
        return False


rbac = Rbac()


# ---------- CORS ----------
def allowed_origins(settings_obj: Any = None) -> list[str]:
    cfg = settings_obj or settings
    out: list[str] = []
    for origin in list(getattr(cfg, "cors_origins", []) or []) + [getattr(cfg, "frontend_origin", "") or ""]:
        value = str(origin).strip().rstrip("/")
        if value and value not in out:
            out.append(value)
    return out


def cors_headers(origin: str | None, settings_obj: Any = None) -> dict[str, str]:
    origins = allowed_origins(settings_obj)
    headers = {"Access-Control-Allow-Credentials": "true", "Vary": "Origin"}
    if origin and ("*" in origins or origin.rstrip("/") in origins):
        headers["Access-Control-Allow-Origin"] = origin
    elif "*" in origins:
        headers["Access-Control-Allow-Origin"] = "*"
        headers.pop("Access-Control-Allow-Credentials", None)
    return headers


def cors_middleware(settings_obj: Any = None):
    """返回可直接 add_middleware 的 FastAPI CORSMiddleware 配置类。"""
    from fastapi.middleware.cors import CORSMiddleware
    return CORSMiddleware


def refresh_cookie_header(token: str, settings_obj: Any = None, max_age: int = 7 * 86400) -> str:
    cfg = settings_obj or settings
    same_site = "Lax" if (getattr(cfg, "frontend_origin", "") or "").strip() else "Strict"
    return (
        f"{REFRESH_COOKIE}={token}; Path=/api/auth; HttpOnly; SameSite={same_site}; "
        f"Max-Age={int(max_age)}; new_api_has_session=1; Path=/"
    )


def clear_refresh_cookie_header() -> str:
    return f"{REFRESH_COOKIE}=; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=0; Path=/; Max-Age=0"


def extract_cookie_token(cookie_or_token: str | None) -> str:
    text = str(cookie_or_token or "").strip()
    if not text:
        return ""
    if text.startswith(f"{REFRESH_COOKIE}="):
        text = text.split(";", 1)[0].split("=", 1)[1]
    else:
        m = re.search(rf"(?:^|;\s*){REFRESH_COOKIE}=([^;]+)", text)
        if m:
            text = m.group(1)
    return text.strip()


def _extract_bearer(request: Any, query_token: str | None = None) -> str:
    headers = getattr(request, "headers", None) or {}
    if isinstance(headers, dict):
        auth = headers.get("authorization") or headers.get("Authorization") or ""
    else:
        auth = ""
        try:
            auth = headers.get("authorization") or ""
        except Exception:
            auth = ""
    if isinstance(auth, bytes):
        auth = auth.decode("utf-8", "ignore")
    token = ""
    if str(auth).lower().startswith("bearer "):
        token = str(auth)[7:].strip()
    if not token and query_token:
        token = str(query_token).strip()
    if not token:
        params = getattr(request, "query_params", None)
        if params is not None:
            try:
                token = params.get("token") or params.get("access_token") or ""
            except Exception:
                token = ""
    return token


class AuthService:
    """认证服务：可注入 settings / db，便于独立测试与多实例部署。"""

    def __init__(self, settings_obj: Any = None, database: Any = None):
        self.settings = settings_obj or settings
        self.db = database if database is not None else default_db
        self._sql_cache: bool | None = None
        self.data_dir = Path(self.settings.data_dir)
        self.users_file = Path(os.getenv("USERS_FILE", "") or (self.data_dir / "users.json"))
        self.state_file = self.data_dir / "auth-state.json"

    # ---------- 底层探测 ----------
    @property
    def jwt_secret(self) -> str:
        return (
            getattr(self.settings, "jwt_secret", "") or os.getenv("SESSION_SECRET", "")
            or "credit-atlas-dev-secret-change-me"
        )

    def _sql_ok(self) -> bool:
        if self._sql_cache is True:
            return True
        try:
            return bool(self.db.one("SELECT 1 AS ok"))
        except Exception:
            self._sql_cache = False
            return False

    def _has_table(self, name: str) -> bool:
        if not self._sql_ok():
            return False
        try:
            if str(getattr(self.db, "database", "")).endswith("sqlite"):
                return bool(self.db.one("SELECT name FROM sqlite_master WHERE type='table' AND name=%s", (name,)))
            return bool(self.db.one("SHOW TABLES LIKE %s", (name,)))
        except Exception:
            return False

    def _ensure_session_schema(self) -> None:
        if not self._sql_ok():
            return
        try:
            self.db.execute(
                """CREATE TABLE IF NOT EXISTS auth_sessions (
                    sid VARCHAR(191) PRIMARY KEY,
                    username VARCHAR(191) NOT NULL,
                    ip VARCHAR(128),
                    user_agent TEXT,
                    login_method VARCHAR(64),
                    created_at BIGINT NOT NULL,
                    last_active_at BIGINT NOT NULL,
                    expires_at BIGINT NOT NULL,
                    revoked INTEGER NOT NULL DEFAULT 0,
                    refresh_hash VARCHAR(128)
                )"""
            )
            self.db.execute(
                "CREATE TABLE IF NOT EXISTS auth_mfa ("
                "username VARCHAR(191) PRIMARY KEY, totp_secret TEXT, totp_enabled INTEGER NOT NULL DEFAULT 0)"
            )
            # 兼容旧表：无 refresh_hash 时补齐
            cols = self.db.query("SHOW COLUMNS FROM auth_sessions LIKE 'refresh_hash'")
            if not cols:
                self.db.execute("ALTER TABLE auth_sessions ADD COLUMN refresh_hash VARCHAR(128)")
        except Exception:
            pass

    # ---------- JSON 用户与会话存储 ----------
    def read_users(self) -> dict[str, dict]:
        """读取 USERS_FILE（兼容 Node 版 {username: {salt, hash, pbkdf2Iterations, ...}}）；文件不存在时仅初始化种子用户。"""
        raw = _read_json(self.users_file, None)
        if raw is None:
            return self.seed_user(
                getattr(self.settings, "admin_user", "admin"),
                getattr(self.settings, "admin_pass", "change-me-please"),
                role="superadmin",
                allowWebLogin=True,
            )
        users: dict[str, dict] = {}
        if isinstance(raw, list):
            for item in raw:
                if isinstance(item, dict) and item.get("username"):
                    users[str(item["username"])] = item
        elif isinstance(raw, dict):
            # Node 版格式：顶层键即用户名，值为 {salt, hash, pbkdf2Iterations, role, ...}
            if any(isinstance(v, dict) and ("salt" in v or "hash" in v) for v in raw.values()):
                return {str(name): dict(item) for name, item in raw.items() if isinstance(item, dict)}
            container = raw.get("users") if isinstance(raw.get("users"), (list, dict)) else raw
            if isinstance(container, list):
                for item in container:
                    if isinstance(item, dict) and item.get("username"):
                        users[str(item["username"])] = item
            elif isinstance(container, dict):
                for name, item in container.items():
                    if isinstance(item, dict):
                        users[str(name)] = {"username": str(name), **item}
        return users

    def seed_user(self, user: str, password: str, role: str = "admin",
                  allowWebLogin: bool | None = None) -> dict[str, dict]:
        """仅当 users.json 不存在时初始化种子用户；已有文件原样保留，不覆盖字节。"""
        username = str(user or "").strip()
        if not username:
            raise ValueError("用户名为空")
        existing = _read_json(self.users_file, None)
        if existing is not None:
            return self.read_users()
        users: dict[str, dict] = {}
        salt = secrets.token_hex(16)
        normalized_role = role if role in ("superadmin", "admin", "user") else "user"
        users[username] = {
            "salt": salt,
            "hash": hashlib.pbkdf2_hmac(
                "sha256", str(password).encode("utf-8"), salt.encode("utf-8"),
                PBKDF2_ITERATIONS, dklen=32,
            ).hex(),
            "pbkdf2Iterations": PBKDF2_ITERATIONS,
            "role": normalized_role,
            "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z",
            "disabled": False,
            "credits": 0,
            "totalCredits": 0,
            "usedCredits": 0,
            "allowWebLogin": (normalized_role != "superadmin") if allowWebLogin is None else bool(allowWebLogin),
        }
        # 保持 Node 版 {username: {...}} 顶层结构
        payload = {name: {k: v for k, v in rec.items() if k != "username"} for name, rec in users.items()}
        self._write_users(payload)
        return users

    def _write_users(self, users: dict[str, dict]) -> None:
        """按 Node 版 {username: {...}} 顶层字典写回（原子写 0600）。"""
        payload = {
            str(name): {k: v for k, v in rec.items() if k != "username"} if isinstance(rec, dict) else rec
            for name, rec in users.items()
        }
        _atomic_write(self.users_file, json.dumps(payload, ensure_ascii=False, indent=2))

    def _read_state(self) -> dict:
        data = _read_json(self.state_file, None)
        if not isinstance(data, dict):
            return {"sessions": {}}
        if not isinstance(data.get("sessions"), dict):
            data["sessions"] = {}
        return data

    def _write_state(self, state: dict) -> None:
        _atomic_write(self.state_file, json.dumps(state, ensure_ascii=False, indent=2))

    # ---------- 用户查询（SQL 优先，JSON 回退）----------
    def get_user(self, username: str, include_secret: bool = True) -> dict | None:
        username = str(username or "").strip()
        if not username:
            return None
        if self._has_table("users"):
            try:
                row = self.db.one("SELECT * FROM users WHERE username = %s", (username,))
                if row:
                    return dict(row) if include_secret else self._public_user(row)
            except Exception:
                pass
        user = self.read_users().get(username)
        if not user:
            return None
        return dict(user) if include_secret else self._public_user(user)

    @staticmethod
    def _public_user(user: dict) -> dict:
        out = {k: v for k, v in dict(user).items() if k not in ("hash", "salt", "password_hash", "pbkdf2Iterations", "totp_secret")}
        out.setdefault("name", out.get("username"))
        out.setdefault("user", out.get("username"))
        out.setdefault("role", "user")
        return out

    def get_mfa(self, username: str) -> dict | None:
        if self._has_table("auth_mfa"):
            try:
                return self.db.one("SELECT totp_secret, totp_enabled FROM auth_mfa WHERE username = %s", (username,))
            except Exception:
                pass
        user = self.get_user(username) or {}
        if user.get("totp_secret"):
            return {"totp_secret": user["totp_secret"], "totp_enabled": int(bool(user.get("totp_enabled", 1)))}
        return None

    # ---------- 会话持久化 ----------
    def _insert_session(self, session: dict) -> None:
        self._ensure_session_schema()
        if self._sql_ok():
            try:
                self.db.execute(
                    """INSERT INTO auth_sessions
                       (sid, username, ip, user_agent, login_method, created_at, last_active_at, expires_at, revoked, refresh_hash)
                       VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 0, %s)""",
                    (session["sid"], session["username"], session.get("ip", ""),
                     session.get("user_agent", ""), session.get("login_method", "password"),
                     session["created_at"], session["last_active_at"], session["expires_at"],
                     session.get("refresh_hash")),
                )
                return
            except Exception:
                pass
        state = self._read_state()
        state["sessions"][session["sid"]] = dict(session)
        self._write_state(state)

    def _get_session(self, sid: str) -> dict | None:
        sid = str(sid or "")
        if not sid:
            return None
        if self._sql_ok():
            try:
                row = self.db.one("SELECT * FROM auth_sessions WHERE sid = %s", (sid,))
                if row:
                    return dict(row)
            except Exception:
                pass
        return self._read_state()["sessions"].get(sid)

    def _find_session_by_refresh(self, refresh_hash: str) -> dict | None:
        if not refresh_hash:
            return None
        if self._sql_ok():
            try:
                row = self.db.one(
                    "SELECT * FROM auth_sessions WHERE refresh_hash = %s AND revoked = 0 LIMIT 1", (refresh_hash,)
                )
                if row:
                    return dict(row)
            except Exception:
                pass
        for s in self._read_state()["sessions"].values():
            if s.get("refresh_hash") == refresh_hash and int(s.get("revoked", 0)) == 0:
                return dict(s)
        return None

    def _update_session(self, sid: str, fields: dict) -> None:
        if not fields:
            return
        if self._sql_ok():
            try:
                sets = ", ".join(f"{k} = %s" for k in fields)
                self.db.execute(f"UPDATE auth_sessions SET {sets} WHERE sid = %s", (*fields.values(), sid))
                return
            except Exception:
                pass
        state = self._read_state()
        if sid in state["sessions"]:
            state["sessions"][sid].update(fields)
            self._write_state(state)

    def _session_valid(self, session: dict | None, now_ms: int | None = None) -> bool:
        if not session:
            return False
        if int(session.get("revoked", 0) or 0) != 0:
            return False
        exp = int(session.get("expires_at", 0) or 0)
        if exp < 1_000_000_000_000:  # 兼容秒级时间戳
            exp *= 1000
        return exp > (now_ms if now_ms is not None else _now_ms())

    # ---------- JWT ----------
    def sign_access_token(self, payload: dict) -> tuple[str, int]:
        now = int(time.time())
        exp = now + ACCESS_TTL_SECONDS
        body = dict(payload)
        body.update({"iat": now, "exp": exp})
        token = jwt.encode(body, self.jwt_secret, algorithm="HS256")
        return token, exp

    def decode_access_token(self, token: str) -> dict | None:
        try:
            return jwt.decode(str(token or ""), self.jwt_secret, algorithms=["HS256"])
        except jwt.PyJWTError:
            return None

    # ---------- 登录 / 鉴权 / 刷新 / 登出 ----------
    def _issue(self, username: str, user: dict, ip: str = "", user_agent: str = "",
               login_method: str = "password", refresh_ttl_ms: int = REFRESH_TTL_MS) -> dict:
        now = _now_ms()
        sid = str(uuid.uuid4())
        refresh_raw = secrets.token_hex(32)
        refresh_hash = _sha256_hex(refresh_raw)
        role = str(user.get("role") or "user")
        session = {
            "sid": sid,
            "username": username,
            "ip": ip or "",
            "user_agent": (user_agent or "")[:300],
            "login_method": login_method,
            "created_at": now,
            "last_active_at": now,
            "expires_at": now + refresh_ttl_ms,
            "revoked": 0,
            "refresh_hash": refresh_hash,
            "auth_version": int(user.get("auth_version") or 0),
        }
        self._insert_session(session)
        token, exp = self.sign_access_token(
            {"sub": username, "role": role, "sid": sid, "av": session["auth_version"]}
        )
        return {
            "token": token,
            "access_token": token,
            "token_type": "Bearer",
            "expiresAt": exp * 1000,
            "expires_at": exp * 1000,
            "access_expires_at": exp,
            "role": role,
            "user": self._public_user(user),
            "session": {
                "sid": sid,
                "current": True,
                "login_method": login_method,
                "ip": session["ip"],
                "created_at": now,
                "expires_at": session["expires_at"],
                "refresh_token": refresh_raw,
                "cookie": refresh_cookie_header(refresh_raw, self.settings, max_age=refresh_ttl_ms // 1000),
            },
            "refresh_token": refresh_raw,
        }

    def login_user(self, username: str, password: str, ip: str = "", user_agent: str = "",
                   totp: str | None = None) -> dict:
        username = str(username or "").strip()
        user = self.get_user(username)
        if not user or not verify_password(password, user):
            raise PermissionError("用户名或密码错误")
        if user.get("disabled"):
            raise PermissionError("账号已禁用")
        if user.get("allowWebLogin") is False:
            raise PermissionError("该账号不允许从 Web 端登录")
        mfa = self.get_mfa(username)
        method = "password"
        if mfa and int(mfa.get("totp_enabled") or 0) and mfa.get("totp_secret"):
            if not totp_verify(mfa["totp_secret"], totp):
                raise PermissionError("请输入有效的 TOTP 验证码")
            method = "password+totp"
        return self._issue(username, user, ip=ip, user_agent=user_agent, login_method=method)

    def identify(self, request: Any, query_token: str | None = None) -> dict | None:
        token = _extract_bearer(request, query_token)
        claims = self.decode_access_token(token)
        if not claims:
            return None
        sid = claims.get("sid")
        username = claims.get("sub")
        session = self._get_session(sid)
        if not self._session_valid(session):
            return None
        if str(session.get("username")) != str(username):
            return None
        if "av" in claims and int(claims.get("av", 0)) != int(session.get("auth_version") or 0):
            return None
        user = self.get_user(username, include_secret=False) or {}
        return {
            "username": username,
            "role": claims.get("role") or user.get("role") or "user",
            "sid": sid,
            "ip": session.get("ip", ""),
            "login_method": session.get("login_method", ""),
            "created_at": session.get("created_at"),
            "expires_at": session.get("expires_at"),
            "auth_version": session.get("auth_version", 0),
            "user": user,
        }

    def refresh_session(self, cookie_token: str | None) -> dict:
        """单次轮换 Refresh Token：旧 refresh 立即作废（连同旧 sid 一起撤销）。"""
        raw = extract_cookie_token(cookie_token)
        if not raw:
            raise PermissionError("缺少刷新凭据")
        old = self._find_session_by_refresh(_sha256_hex(raw))
        if not self._session_valid(old):
            raise PermissionError("刷新凭据已过期或已使用")
        old_sid = str(old["sid"])
        username = str(old["username"])
        user = self.get_user(username)
        if not user or user.get("disabled") or user.get("allowWebLogin") is False:
            raise PermissionError("账号不可用")
        # 先撤销旧会话，保证单次轮换的原子性
        self._update_session(old_sid, {"revoked": 1, "refresh_hash": None})
        return self._issue(
            username, user, ip=old.get("ip", ""), user_agent=old.get("user_agent", ""),
            login_method="refresh",
        )

    def logout(self, sid: str | None) -> dict:
        sid = str(sid or "")
        if sid:
            self._update_session(sid, {"revoked": 1, "refresh_hash": None})
        return {"ok": True, "sid": sid}


_default_service = AuthService()


def hash_pw(password: str, salt: str | None = None, iterations: int = PBKDF2_ITERATIONS) -> str:
    return hash_password(password, salt, iterations)


def read_users() -> dict[str, dict]:
    return AuthService().read_users()


def seed_user(user: str, password: str, role: str = "admin",
              allowWebLogin: bool | None = None) -> dict[str, dict]:
    return AuthService().seed_user(user, password, role, allowWebLogin)


def get_user(username: str, include_secret: bool = True) -> dict | None:
    return AuthService().get_user(username, include_secret)


def check_user_password(username: str, password: str) -> bool:
    return AuthService().get_user(username) is not None and verify_password(
        password, AuthService().get_user(username)
    )


def decode_access_token(token: str) -> dict | None:
    return AuthService().decode_access_token(token)


def sign_access_token(payload: dict) -> tuple[str, int]:
    return AuthService().sign_access_token(payload)


def login_user(username: str, password: str, ip: str = "", user_agent: str = "",
               totp: str | None = None) -> dict:
    return AuthService().login_user(username, password, ip, user_agent, totp)


def identify(request: Any, query_token: str | None = None) -> dict | None:
    return AuthService().identify(request, query_token)


def refresh_session(cookie_token: str | None) -> dict:
    return AuthService().refresh_session(cookie_token)


def logout(sid: str | None) -> dict:
    return AuthService().logout(sid)


__all__ = [
    "AuthService", "Rbac", "rbac", "ACCESS_TTL_SECONDS", "REFRESH_COOKIE", "PBKDF2_ITERATIONS",
    "USERS_FILE", "KEYS_FILE", "AUTH_SETTINGS_FILE", "SESSIONS_FILE",
    "hash_password", "verify_password", "check_password", "hash_pw", "read_users", "seed_user",
    "get_user", "check_user_password", "decode_access_token", "sign_access_token",
    "generate_totp_secret", "base32_decode",
    "totp_generate", "totp_verify", "totp_uri", "allowed_origins", "cors_headers",
    "cors_middleware", "refresh_cookie_header", "clear_refresh_cookie_header", "extract_cookie_token",
    "login_user", "identify", "refresh_session", "logout", "settings",
]
