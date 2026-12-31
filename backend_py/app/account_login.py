"""账号授权登录通用会话框架：核心只维护内存会话（10 分钟过期）与通用 HTTP/令牌解析辅助；
具体平台（WorkBuddy 授权链接轮询、Trae PKCE 授权码等）由供应商插件注册
login_start / login_poll / login_submit_code / login_callback / persist_account 钩子提供。

会话 10 分钟过期；除内存外也落盘到 DATA_DIR/login-sessions.json（0600），
容器重启/重建后仍能续上（此前只存内存：重建一次容器，正在进行的授权就全丢，
用户拿着刚拿到的授权码提交时报「登录会话不存在或已过期」）。
不在日志或接口中输出明文 token。
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import time
import uuid
from typing import Any

import httpx

from . import provider_hub
from .config import settings

LOGIN_TTL_MS = 10 * 60 * 1000


def _session_file() -> str:
    return os.path.join(settings.data_dir, "login-sessions.json")


def _read_sessions_file() -> dict:
    """读落盘会话表；读不到返回空表。"""
    try:
        raw = json.load(open(_session_file(), encoding="utf-8"))
    except Exception:
        return {}
    return raw if isinstance(raw, dict) else {}


def _get_session(login_id: str) -> dict | None:
    """取一个会话：先查本 worker 内存，再回落落盘文件。

    落盘这一步不是可有可无的：服务是 uvicorn 多 worker（UVICORN_WORKERS=2），
    授权请求与随后的轮询请求会落到**不同 worker**。会话只写进发起授权那个 worker 的
    内存，轮询 worker 查不到就直接回「登录会话不存在或已过期」——2026-12-30 晚上
    反复出现这个报错就是这个原因（落盘文件里会话一直好好躺着）。
    """
    session = _SESSIONS.get(login_id)
    if session is not None:
        return session
    disk = _read_sessions_file().get(login_id)
    if not isinstance(disk, dict):
        return None
    # 用 dict.__setitem__ 绕过 __setitem__ 里的落盘（避免读-改-写竞态与递归）。
    dict.__setitem__(_SESSIONS, login_id, disk)
    return disk


def _persist_sessions() -> None:
    """会话表落盘（只写未完成且未过期的）；失败不影响内存流程。

    多 worker 下必须**合并**落盘：每个 worker 只知道自己内存里的那几个会话，
    直接整份覆写会把别的 worker 的会话从文件里抹掉。
    """
    try:
        now = _now_ms()
        merged = _read_sessions_file()
        for k, v in _SESSIONS.items():
            if not isinstance(v, dict):
                continue
            # 本 worker 内存里的状态是权威的：done=True 就从合并结果里删掉，
            # 否则磁盘上的旧副本（done=False）会把它又留回文件里。
            if v.get("done"):
                merged.pop(k, None)
                continue
            if int(v.get("expiresAtMs") or 0) > now:
                merged[k] = v
        data = {k: v for k, v in merged.items()
                if isinstance(v, dict) and int(v.get("expiresAtMs") or 0) > now and not v.get("done")}
        path = _session_file()
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = f"{path}.tmp-{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False)
        try:
            os.chmod(tmp, 0o600)
        except Exception:
            pass
        os.replace(tmp, path)
    except Exception:
        pass


def _load_sessions() -> None:
    """启动时恢复未过期会话（容器重启后授权还能接着走）。"""
    try:
        raw = json.load(open(_session_file(), encoding="utf-8"))
    except Exception:
        return
    now = _now_ms()
    if isinstance(raw, dict):
        for k, v in raw.items():
            if isinstance(v, dict) and int(v.get("expiresAtMs") or 0) > now and not v.get("done"):
                dict.__setitem__(_SESSIONS, k, v)


class _SessionStore(dict):
    """会话表：插件直接写 `al._SESSIONS[id] = {...}` 时也会落盘。"""

    def __setitem__(self, key, value):
        dict.__setitem__(self, key, value)
        _persist_sessions()


# loginId → 会话状态（内存 + 落盘）
_SESSIONS: dict[str, dict[str, Any]] = _SessionStore()


def _now_ms() -> int:
    return int(time.time() * 1000)


def _new_login_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(12)}"


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _first_str(source: Any, keys: list[str]) -> str:
    if not isinstance(source, dict):
        return ""
    for key in keys:
        value = source.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
        if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0:
            return str(int(value) if float(value).is_integer() else value)
    return ""


def _expiry_ms(source: Any, absolute_keys: list[str], ttl_keys: list[str]) -> int:
    if not isinstance(source, dict):
        return 0
    for key in absolute_keys:
        v = source.get(key)
        if isinstance(v, bool):
            continue
        if isinstance(v, (int, float)) and v > 0:
            return int(v * 1000) if v < 1e12 else int(v)
        if isinstance(v, str) and v.strip():
            try:
                n = float(v)
            except ValueError:
                continue
            if n > 0:
                return int(n * 1000) if n < 1e12 else int(n)
    for key in ttl_keys:
        v = source.get(key)
        if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0:
            return _now_ms() + int(v * 1000)
    return 0


def _jwt_claims(token: str) -> dict[str, Any]:
    """解析 JWT（不验签，仅读取展示用身份声明）。"""
    try:
        parts = str(token or "").split(".")
        if len(parts) < 2:
            return {}
        pad = "=" * (-len(parts[1]) % 4)
        body = json.loads(base64.urlsafe_b64decode(parts[1] + pad).decode("utf-8"))
        return body if isinstance(body, dict) else {}
    except Exception:
        return {}


async def _request_json(method: str, url: str, **kwargs: Any) -> tuple[int, Any]:
    """统一 HTTP 调用出口（单元测试可 monkeypatch）。"""
    timeout = kwargs.pop("timeout", 30.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        resp = await client.request(method, url, **kwargs)
        status = resp.status_code
        try:
            doc = resp.json()
        except Exception:
            doc = None
        return status, doc


# ================= 通用会话接口 =================


def submit_login_code(login_id: str, code: str) -> dict[str, Any]:
    """提交授权码：分发给会话所属平台插件的 login_submit_code 钩子（如 Trae 授权码模式）。"""
    session = _get_session(login_id)
    if not session:
        return {"ok": False, "error": "登录会话不存在或已过期，请重新生成授权链接。"}
    hook = provider_hub.get(session.get("platform")) or {}
    fn = hook.get("login_submit_code")
    if callable(fn):
        res = fn(session, code)
        _persist_sessions()
        return res
    return {"ok": False, "error": "该平台无需填写授权码，请直接点击「我已完成授权」。"}


# ================= 通用会话接口 =================


def _cleanup_expired() -> None:
    now = _now_ms()
    for session in _SESSIONS.values():
        if session["expiresAtMs"] <= now and not session.get("done"):
            session["done"] = True
            session["error"] = "授权会话已过期，请重新发起。"


async def poll_login(login_id: str) -> dict[str, Any]:
    """轮询一次登录会话状态。返回 {state: pending|done|error, account?, error?, pendingMessage?}。"""
    session = _get_session(login_id)
    if not session:
        return {"state": "error", "error": "登录会话不存在或已过期，请重新发起。"}
    if session.get("done"):
        if session.get("error"):
            return {"state": "error", "error": session["error"]}
        return {"state": "done", "account": session.get("account")}
    if session["expiresAtMs"] <= _now_ms():
        session["done"] = True
        session["error"] = "授权会话已过期，请重新发起。"
        return {"state": "error", "error": session["error"]}
    try:
        hook = provider_hub.get(session["platform"]) or {}
        fn = hook.get("login_poll")
        if not callable(fn):
            raise RuntimeError(f"平台 {session['platform']} 未注册授权登录适配器")
        result = await fn(session)
    except Exception as exc:
        return {"state": "pending", "pendingMessage": f"检查授权状态时出错，稍后重试：{str(exc)[:80]}"}
    # 插件的 login_poll 有两种返回形状，核心统一归一：
    #   契约 A（WorkBuddy/Trae）：{"done": bool, "account": {...}, "error": "..."}
    #   契约 B（MiniMax）：{"state": "pending|done|error", "account": {...}, "persisted": {...}}
    # 之前只认 A，MiniMax 明明授权成功也会被判成 pending —— 表现为「授权后拿不到授权信息、无法写入」。
    if not isinstance(result, dict):
        return {"state": "pending", "pendingMessage": "等待浏览器完成授权…"}
    if "done" not in result:
        st = str(result.get("state") or "")
        if st == "done":
            result = {**result, "done": True}
        elif st == "error":
            # error 要先于 pending 判定：契约 B 的失败是 state=error，
            # 归一成 done=False 会被后面的 pending 分支吞掉。
            err = result.get("error") or "授权失败"
            session["done"] = True
            session["error"] = err
            return {"state": "error", "error": err}
        else:
            result = {**result, "done": False}
    if not result.get("done"):
        return {"state": "pending", "pendingMessage": result.get("pendingMessage") or "等待浏览器完成授权…"}
    if result.get("error"):
        session["done"] = True
        session["error"] = result["error"]
        return {"state": "error", "error": result["error"]}
    session["done"] = True
    session["account"] = result.get("account")
    _persist_sessions()
    # persisted：插件自己已经落库时带上它，路由据此跳过二次落库（否则会多出重复账号行）。
    out = {"state": "done", "account": result.get("account")}
    if isinstance(result.get("persisted"), dict):
        out["persisted"] = result["persisted"]
    return out


def cancel_login(login_id: str) -> dict[str, Any]:
    session = _get_session(login_id)
    if not session:
        return {"ok": False, "error": "登录会话不存在"}
    session["done"] = True
    _SESSIONS.pop(login_id, None)
    _persist_sessions()
    return {"ok": True}


def get_login(login_id: str) -> dict[str, Any] | None:
    session = _get_session(login_id)
    if not session:
        return None
    return {"loginId": login_id, "platform": session["platform"], "authUrl": session["authUrl"],
            "expiresAtMs": session["expiresAtMs"], "done": bool(session.get("done")),
            "error": session.get("error") or "",
            "authMode": session.get("authMode") or "poll",
            "codeSubmitted": bool(session.get("authCode"))}


def reset_sessions() -> None:
    """测试用：清空会话表（含落盘文件）。"""
    _SESSIONS.clear()
    try:
        os.remove(_session_file())
    except Exception:
        pass


try:  # 启动时恢复未过期会话（容器重启/重建后授权可继续）
    _load_sessions()
except Exception:
    pass

from .platform_state import get_platform, save_platform, update_platform
from . import provider_hub
from . import accounts as _accounts
from . import account_probe as _probe


def _persist_login_account(platform: str, acc: dict) -> dict:
    """把授权得到的账号写入供应商插件凭据池与 platform.json（由插件 persist_account 钩子实现）。"""
    hook = provider_hub.get(platform)
    if hook and callable(hook.get("persist_account")):
        return hook["persist_account"](acc)
    return acc


async def _probe_saved_account(platform: str, acc: dict) -> dict:
    """登录/导入写入账号后立即做一次只读探测，把真实 healthy/status 写回账号记录。

    旧 Node 版 importAccount 后也会 probeOne；不做这一步的话，新账号会被默认
    healthy=True 一直显示「健康」，直到下一次手动「全部检测」才暴露真实状态。

    定位顺序：授权返回体的 id → 各身份键（uid/nickname/account 等）→ 全字段兜底。
    插件落库时会按自己的口径重建账号行（行 id = sha256(...)），插件返回的
    ``persisted.id`` 才是落库后的真实行 id；只按授权返回体里的旧 id 找，就会
    定位不到行 → 账号停在前端「待检测」，要等下一轮后台巡检才自愈。
    """
    data = get_platform()
    want = str(platform or "").strip().lower()
    target = None
    aid = str(acc.get("id") or "")
    if aid:
        target = _accounts.find_account(data, aid)
    if target is None:
        for hit_id in _accounts.grant_account_keys(acc, platform):
            target = _accounts.find_account(data, hit_id)
            if target is not None:
                break
    if target is None:
        keys = [str(acc.get(k) or "").strip() for k in
                ("accountId", "account", "phone", "credentialPhone", "nickname", "uid", "userId")]
        keys = [k for k in keys if k]
        found = _accounts.find_account_by_any(data, *keys) if keys else None
        if found is not None and (not want
                                  or str(found.get("platform") or "").strip().lower() == want):
            target = found
    if target is None:
        return {}
    try:
        res = await _probe.probe_account(target)
        # 原子读-改-写：探活结果与账号级不可用记录一起落盘，且不会把
        # 期间别人改的 settings 覆盖回去（整份 save_platform(旧快照) 会）。
        row_id = str(target.get("id") or target.get("accountId") or "")

        def _apply(d: dict) -> dict:
            row = None
            for r in d.get("accounts") or []:
                if str(r.get("id") or r.get("accountId") or "") == row_id:
                    row = r
                    break
            if row is None:
                row = dict(target)
                d.setdefault("accounts", []).append(row)
            _probe.apply_probe(row, res, d)
            return row

        target = update_platform(_apply)
    except Exception:
        return {}
    return {"healthy": target.get("healthy"), "status": target.get("status"),
            "lastProbeAt": target.get("lastProbeAt"), "lastProbeError": target.get("lastProbeError")}


async def _plugin_login_poll(login_id: str) -> dict | None:
    """插件自持授权会话的轮询（设备码等，核心不存会话状态）。

    约定：插件钩子 ``login_poll(login_id)`` 返回
    ``{"state": "pending"|"done"|"error", ...}``；
    会话不属于该插件时返回「不存在」类错误，核心据此继续试下一个插件。
    """
    for _plat, hook in provider_hub.all().items():
        fn = hook.get("login_poll")
        if not callable(fn):
            continue
        try:
            result = await fn(login_id)
        except Exception:
            continue
        if not isinstance(result, dict):
            continue
        # 只接受插件自持会话的 poll 契约（state=pending/done/error）。
        # 有些插件的 login_poll 是给核心会话 dict 用的（传 login_id 字符串时返回
        # {"done": False} 之类），不能把它当成「本次轮询结果」而截断后续插件。
        if result.get("state") not in ("pending", "done", "error"):
            continue
        err = str(result.get("error") or "")
        if result.get("state") == "error" and "不存在" in err:
            continue
        return result
    return None

