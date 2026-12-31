"""复用既有 /app/data/platform.json 与 users.json，保持与 Node 版数据完全兼容。"""
from __future__ import annotations
import fcntl, hashlib, hmac, json, os, threading
from .config import settings

_LOCK = threading.RLock()

# 跨进程写锁：服务是 uvicorn 多 worker（UVICORN_WORKERS=2），每个 worker 一个进程，
# 进程内的 RLock 管不到另一个进程。实测两个进程各自「读→改→写」同一个 JSON，
# 60 次写入只剩 30 条 —— 这就是设置被写回吃掉、账号级记录复活的机制。
# flock 是 POSIX 建议锁，跨进程有效，且不引入 Redis 这类新依赖。
_LOCK_DEPTH = threading.local()


def _lock_path() -> str:
    return os.path.join(settings.data_dir, ".platform.lock")


class _FileLock:
    """跨进程排它锁 + 进程内可重入（同线程嵌套调用不 deadlock）。"""

    def __init__(self, exclusive: bool = True):
        self.exclusive = exclusive
        self.fh = None

    def __enter__(self):
        depth = getattr(_LOCK_DEPTH, "d", 0)
        _LOCK_DEPTH.d = depth + 1
        _LOCK.acquire()
        if depth == 0:
            try:
                os.makedirs(os.path.dirname(_lock_path()), exist_ok=True)
                self.fh = open(_lock_path(), "a+")
                fcntl.flock(self.fh.fileno(), fcntl.LOCK_EX if self.exclusive else fcntl.LOCK_SH)
            except Exception:
                self.fh = None
        return self

    def __exit__(self, *exc):
        depth = max(0, getattr(_LOCK_DEPTH, "d", 1) - 1)
        _LOCK_DEPTH.d = depth
        try:
            if self.fh is not None:
                try:
                    fcntl.flock(self.fh.fileno(), fcntl.LOCK_UN)
                finally:
                    self.fh.close()
                    self.fh = None
        finally:
            _LOCK.release()
        return False

#: 解析结果缓存：key = 路径，value = (mtime, size, 解析好的文档)。
#: 状态文件每次请求都要读一遍（网关每个请求都读），而 platform.json 有几百 KB，
#: 每次重新解析会白吃掉十几毫秒。文件没被改（mtime+size 相同）就直接复用解析结果。
_JSON_CACHE: dict = {}


def _read_json(path: str, default):
    try:
        st = os.stat(path)
        stamp = (st.st_mtime_ns, st.st_size)
        hit = _JSON_CACHE.get(path)
        if hit is not None and hit[0] == stamp:
            return hit[2]
        with open(path, "r", encoding="utf-8") as f:
            doc = json.load(f)
        _JSON_CACHE[path] = (stamp, st.st_size, doc)
        return doc
    except Exception:
        return default

def _write_json(path: str, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp-{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)
    _JSON_CACHE.pop(path, None)

def platform_path() -> str:
    return os.getenv("PLATFORM_FILE", os.path.join(settings.data_dir, "platform.json"))

def settings_path() -> str:
    """设置独立成文件：配置与运行态分开，写运行态不可能再吃掉设置。

    platform.json 是一个 21 段、几百 KB 的混合状态文件（配置 + 账号行 + 运行态 + 日志），
    全项目约 90 处写它。任何一处拿旧快照整份写回，都会把期间别人改的段覆盖掉——
    2026-12-30 吃掉过账号级 auth 记录，2026-12-31 吃掉过 settings 里三个开关。
    设置是最该独立的一份：它与运行态无关，且是用户唯一会频繁手动改的东西。
    """
    return os.getenv("SETTINGS_FILE", os.path.join(settings.data_dir, "settings.json"))

def users_path() -> str:
    return os.getenv("USERS_FILE", os.path.join(settings.data_dir, "users.json"))

def apikeys_path() -> str:
    return os.getenv("KEYS_FILE", os.path.join(settings.data_dir, "apikeys.json"))

def auth_settings_path() -> str:
    return os.getenv("AUTH_SETTINGS_FILE", os.path.join(settings.data_dir, "auth-settings.json"))

def _read_settings() -> dict:
    """读设置文件；不存在时回落到 platform.json 里的旧副本（迁移路径）。"""
    path = settings_path()
    if os.path.isfile(path):
        doc = _read_json(path, {})
        if isinstance(doc, dict):
            return doc.get("settings") if isinstance(doc.get("settings"), dict) else doc
    return {}


def _write_settings(settings: dict) -> None:
    _write_json(settings_path(), {"version": 1, "settings": settings})


def get_platform() -> dict:
    """读整份状态：platform.json 的运行态 + settings.json 的设置（合并成一份视图）。

    合并视图保证现有代码读 data["settings"] 的地方一行都不用改；
    写的时候 settings 会被拆回自己的文件（见 save_platform / update_platform）。

    读也走共享锁：否则可能读到另一个进程正在替换文件途中的旧版本（虽然写用 tmp+rename
    是原子的，但「读到旧值后按旧值决策」本身就是竞态）。
    """
    with _FileLock(exclusive=False):
        return _get_platform_locked()


def _get_platform_locked() -> dict:
    base = _read_json(platform_path(), {"version": 2, "settings": {}, "accounts": [],
                                        "virtualKeys": [], "models": {}, "upstreams": []})
    if not isinstance(base, dict):
        base = {"version": 2, "accounts": [], "virtualKeys": [], "models": {}, "upstreams": []}
    settings_doc = _read_settings()
    if not settings_doc:
        # 首次迁移：settings.json 还没有，就从 platform.json 里把旧的搬过去
        legacy = base.get("settings")
        if isinstance(legacy, dict) and legacy:
            try:
                _write_settings(legacy)
            except Exception:
                pass
    # 顶层与各可变段都要**拷贝**再交出去：解析缓存返回的是同一个对象，
    # 调用方就地改它会把缓存一起改了——「改前/改后」比的是同一个对象，永远相等，
    # 于是改动永远不落盘（2026-12-31 实测：设置改完读回来是旧的）。
    base = dict(base)
    base["settings"] = dict(settings_doc) if settings_doc else (
        dict(base.get("settings")) if isinstance(base.get("settings"), dict) else {})
    # 账号行与账号级运行态以 MySQL 为准（行级粒度，多 worker 并发不互相覆盖）。
    # DB 不可用时回落到 platform.json 里的副本（降级但不出错）。
    try:
        from . import state_store as _ss
        accounts = _ss.read_accounts()
        if accounts is not None:
            if not accounts and base.get("accounts"):
                # 首次迁移：表是空的、JSON 里有 → 导入一次
                _ss.write_accounts(base.get("accounts") or [])
                accounts = base.get("accounts") or []
            base["accounts"] = [dict(r) if isinstance(r, dict) else r for r in (accounts or [])]
        else:
            base["accounts"] = [dict(r) if isinstance(r, dict) else r
                                for r in (base.get("accounts") or [])]
        for section in _ss.ENTRY_SECTIONS:
            entries = _ss.read_entries(section)
            if entries is None:
                legacy = base.get(section)
                base[section] = {k: dict(v) if isinstance(v, dict) else v
                                  for k, v in (legacy.items() if isinstance(legacy, dict) else [])}
                continue
            if not entries and isinstance(base.get(section), dict) and base.get(section):
                _ss.write_entries(section, base.get(section))
                entries = base.get(section)
            base[section] = {k: dict(v) if isinstance(v, dict) else v for k, v in (entries or {}).items()}
    except Exception:
        pass
    return base


def _split_settings(data: dict) -> tuple[dict, dict]:
    """把合并视图拆回「运行态部分 + 设置部分」（不改调用方的字典）。"""
    out = {k: v for k, v in data.items() if k != "settings"}
    settings = data.get("settings")
    return out, (settings if isinstance(settings, dict) else {})


def save_platform(data: dict):
    """整份写回：设置写自己的文件，其余写 platform.json。

    设置只在**内容真的变了**时才落盘，避免每次运行态写都去动设置文件。
    """
    with _FileLock(exclusive=True):
        body, settings = _split_settings(data)
        _write_json(platform_path(), body)
        # 账号行与账号级运行态以 MySQL 为准（整份写回语义 + 护栏）。
        try:
            from . import state_store as _ss
            accounts = body.get("accounts")
            if isinstance(accounts, list):
                _ss.write_accounts(accounts)
            for section in _ss.ENTRY_SECTIONS:
                entries = body.get(section)
                if isinstance(entries, dict):
                    _ss.write_entries(section, entries)
        except Exception:
            pass
        # 只有**带着 settings 键**的写方才有资格改设置文件；只拿到运行态的写方
        # （手里那份字典根本没有 settings）不能把它当成「设置为空」写回去。
        if "settings" in data and settings != _read_settings():
            _write_settings(settings)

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
    """原子读改写：读最新 → 交给 mutate 修改 → 写回，全程持锁。

    用途：需要「读一份快照、做一段 await、再写回」的模块（**不可**沿用旧快照整份覆盖，
    否则会吃掉别的并发写），改为每个账号一次很小的「读→改→写」窗口。
    mutate(data) 返回非 None 时把该值作为返回值。

    设置独立成文件后，这里写回 platform.json 的是运行态部分；
    设置若被 mutate 改动且与文件里的不同，只在**那时**单独落一次 settings.json。
    """
    with _FileLock(exclusive=True):
        # 用与 get_platform() 相同的合并视图：账号行与运行态来自 MySQL，
        # 否则这里会把 platform.json 里的旧副本写回数据库，覆盖别人刚改的账号。
        data = _get_platform_locked()
        settings_before = _read_settings()
        r = mutate(data)
        body, settings_after = _split_settings(data)
        _write_json(platform_path(), body)
        if settings_after != settings_before:
            _write_settings(settings_after)
        # 账号行与账号级运行态以 MySQL 为准
        try:
            from . import state_store as _ss
            accounts = body.get("accounts")
            if isinstance(accounts, list):
                _ss.write_accounts(accounts)
            for section in _ss.ENTRY_SECTIONS:
                entries = body.get(section)
                if isinstance(entries, dict):
                    _ss.write_entries(section, entries)
        except Exception:
            pass
        return r


def get_settings() -> dict:
    """读取 platform.json 的 settings 段（缺省返回 {}）——所有模块读设置一律走这里。"""
    st = get_platform().get("settings")
    return st if isinstance(st, dict) else {}
