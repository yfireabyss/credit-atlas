"""复用既有 /app/data/platform.json 与 users.json，保持与 Node 版数据完全兼容。"""
from __future__ import annotations
import hashlib, hmac, json, os, threading
from .config import settings

_LOCK = threading.RLock()

def _read_json(path: str, default):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default

def _write_json(path: str, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp-{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)

def platform_path() -> str:
    return os.getenv("PLATFORM_FILE", os.path.join(settings.data_dir, "platform.json"))

def users_path() -> str:
    return os.getenv("USERS_FILE", os.path.join(settings.data_dir, "users.json"))

def apikeys_path() -> str:
    return os.getenv("KEYS_FILE", os.path.join(settings.data_dir, "apikeys.json"))

def auth_settings_path() -> str:
    return os.getenv("AUTH_SETTINGS_FILE", os.path.join(settings.data_dir, "auth-settings.json"))

def get_platform() -> dict:
    return _read_json(platform_path(), {"version": 2, "settings": {}, "accounts": [], "virtualKeys": [], "models": {}, "upstreams": []})

def save_platform(data: dict):
    with _LOCK:
        _write_json(platform_path(), data)

def get_users() -> dict:
    return _read_json(users_path(), {})

def save_users(data: dict):
    with _LOCK:
        _write_json(users_path(), data)

def get_auth_settings() -> dict:
    return _read_json(auth_settings_path(), {"registrationEnabled": False, "welcomeCredits": 0})

def save_auth_settings(data: dict):
    with _LOCK:
        _write_json(auth_settings_path(), data)

def sha256_hex(value: str) -> str:
    return hashlib.sha256(str(value).encode("utf-8")).hexdigest()

def find_virtual_key(secret: str) -> dict | None:
    if not secret:
        return None
    digest = sha256_hex(secret)
    for k in get_platform().get("virtualKeys", []):
        if hmac.compare_digest(str(k.get("hash") or ""), digest) and k.get("enabled", True) and not k.get("revokedAt"):
            return k
    return None

def users_public() -> list[dict]:
    out = []
    for name, u in get_users().items():
        role = u.get("role", "user")
        out.append({"user": name, "name": name, "role": role, "disabled": bool(u.get("disabled")),
                    "allowWebLogin": u.get("allowWebLogin", role != "superadmin"),
                    "credits": float(u.get("credits") or 0), "totalCredits": float(u.get("totalCredits") or 0),
                    "usedCredits": float(u.get("usedCredits") or 0), "createdAt": u.get("createdAt"),
                    "lastLoginAt": u.get("lastLoginAt")})
    return out


def update_platform(mutate):
    """原子读改写 platform.json：读最新 → 交给 mutate 修改 → 写回，全程持锁。

    用途：需要「读一份快照、做一段 await、再写回」的模块（**不可**沿用旧快照整份覆盖，
    否则会吃掉别的并发写），改为每个账号一次很小的「读→改→写」窗口。
    mutate(data) 返回非 None 时把该值作为返回值。
    """
    with _LOCK:
        data = _read_json(platform_path(), {"version": 2, "settings": {}, "accounts": [], "virtualKeys": [], "models": {}, "upstreams": []})
        r = mutate(data)
        _write_json(platform_path(), data)
        return r


def get_settings() -> dict:
    """读取 platform.json 的 settings 段（缺省返回 {}）——所有模块读设置一律走这里。"""
    st = get_platform().get("settings")
    return st if isinstance(st, dict) else {}
