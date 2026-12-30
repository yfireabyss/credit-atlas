"""DeepSeek web 端转发钩子：核心 gateway 持有通用引擎（账号轮换/冷却/并发/亲和/流式），
插件只提供单账号协议级 attempt，协议细节在同包的 deepseek_web_impl/direct.py。"""
from __future__ import annotations

import asyncio

from ._core import core
from . import direct as dsw

# 续期（探活+顺延）同一插件内串行，避免并发写回凭据池
_REFRESH_LOCK = asyncio.Lock()


def _cred_for(acc: dict) -> dict | None:
    """按账号记录（accountId / account 名）在凭据池里找到对应的 DeepSeek web 凭据。"""
    pool = dsw.read_credentials()
    if not pool:
        return None
    aid = str(acc.get("accountId") or "")
    name = str(acc.get("account") or "")
    for c in pool:
        if aid and str(c.get("id")) == aid:
            return c
    for c in pool:
        if name and (str(c.get("label")) == name
                     or str(c.get("label")) == name.replace("DeepSeek web端 · ", "")):
            return c
    return pool[0] if len(pool) == 1 else None


def prepare_account(acc: dict) -> dict | None:
    cred = _cred_for(acc)
    if not cred:
        return None
    return {"credential": cred, "accountId": str(acc.get("id") or "")}


async def _stream_with_tools(cred: dict, model_id: str, body: dict, timeout_ms: int):
    """带 tools 的流式：网页端工具调用是提示词工程 + 整段解析，无法边流边解析 →
    先非流式聚合，再把结果拆成 OpenAI SSE chunk 序列。"""
    import json as _json
    import time as _time
    result, usage = await dsw.chat_complete(cred, model_id, body, timeout_ms)
    msg = (result.get("choices") or [{}])[0].get("message") or {}
    cid = result.get("id") or "chatcmpl"
    now = int(_time.time())
    model = str(body.get("model") or model_id)

    def _chunk(delta: dict, finish=None, usage_=None):
        c = {"id": cid, "object": "chat.completion.chunk", "created": now, "model": model,
             "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
        if usage_ is not None:
            c["usage"] = usage_
        return c

    yield _chunk({"role": "assistant"})
    if msg.get("reasoning_content"):
        yield _chunk({"reasoning_content": msg["reasoning_content"]})
    if msg.get("content"):
        yield _chunk({"content": msg["content"]})
    if msg.get("tool_calls"):
        for i, tc in enumerate(msg["tool_calls"]):
            tc.setdefault("index", i)
        yield _chunk({"tool_calls": msg["tool_calls"]})
    finish = (result.get("choices") or [{}])[0].get("finish_reason") or ("tool_calls" if msg.get("tool_calls") else "stop")
    yield _chunk({}, finish, result.get("usage") or usage)


def stream_attempt(handle: dict, model_id: str, body: dict, timeout_ms: int):
    """返回 async iterator，产出归一化后的 OpenAI chunk（dict）。"""
    cred = handle.get("credential") or {}
    if isinstance(body.get("tools"), list) and body.get("tools"):
        return _stream_with_tools(cred, model_id, body, timeout_ms)
    return dsw.chat_direct(cred, model_id, body, timeout_ms)


async def complete_attempt(handle: dict, model_id: str, body: dict, timeout_ms: int):
    cred = handle.get("credential") or {}
    return await dsw.chat_complete(cred, model_id, body, timeout_ms)


def save_credential(account: str, account_id: str, token: str, body: dict | None = None, aid: str = "") -> dict:
    """手动导入 / 更新 DeepSeek web 端 accessToken：写入 deepseek-web.json 凭据池。

    一并落库：deviceId（浏览器登录那台设备的 ID，必须稳定）、cookies（浏览器的
    ds_session_id / smidV2 等）、expiresAtMs（网页端不返回到期时间，本地按 3 天软有效期）。
    核心的 refresh 调度（到期前 12h）就靠 expiresAtMs 触发本插件的 refresh 钩子。
    """
    import time as _time
    body = body or {}
    now = int(_time.time() * 1000)
    exp = int(body.get("expiresAtMs") or 0) or (now + int(dsw.TOKEN_TTL_MS))
    pool = dsw.read_credentials()
    new_id = account_id or account or (aid[:16] if aid else "")
    hit = None
    for a in pool:
        if str(a.get("id")) == str(new_id) or a.get("label") == account:
            hit = a
            break
    if hit is None:
        hit = {"id": new_id, "label": account or new_id}
        pool.append(hit)
    hit["accessToken"] = token
    if body.get("deviceId"):
        hit["deviceId"] = str(body["deviceId"])
    if body.get("cookies"):
        hit["cookies"] = body["cookies"]
    hit["expiresAtMs"] = exp
    hit["obtainedAtMs"] = now
    cred = dict(hit.get("credential") or {})
    cred.update({"accessToken": token, "expiresAtMs": exp, "obtainedAtMs": now})
    if hit.get("deviceId"):
        cred["deviceId"] = hit["deviceId"]
    if hit.get("cookies"):
        cred["cookies"] = hit["cookies"]
    hit["credential"] = cred
    dsw.write_credentials(pool)
    try:
        _sync_platform_accounts(str(hit.get("id") or ""), str(hit.get("label") or ""), exp, now)
    except Exception as exc:
        _log_error("deepseek_expiry_sync_failed", exc, account=str(hit.get("label") or ""))
    return {"ok": True, "expiresAtMs": exp}


def _sync_platform_accounts(account_id: str, label: str, expires_at_ms: int, obtained_at_ms: int = 0) -> None:
    """把到期时间写回 platform.json 的账号行（核心 refresh 调度按它判定窗口）。

    走 `platform_state.update_platform` 原子读改写（ARCHITECTURE：读→await→写必须用 update_platform），
    账号定位走 `accounts.find_account_by_any`（不内联遍历 accounts）。
    """
    from ._core import core as _core
    ps = _core("platform_state")
    accounts = _core("accounts")

    def _mut(d):
        hit = None
        for key in (account_id, label):
            if key:
                hit = accounts.find_account_by_any(d, key)
                if hit is not None:
                    break
        if hit is None:
            for a in accounts.accounts_for_platform(d, "DeepSeek web端"):
                if (account_id and str(a.get("accountId") or "") == account_id) or (
                        label and str(a.get("account") or "") == label):
                    hit = a
                    break
        if hit is None:
            return None
        hit["expiresAtMs"] = int(expires_at_ms or 0)
        if obtained_at_ms:
            hit["obtainedAtMs"] = int(obtained_at_ms)
        hit["refreshable"] = True
        hit.pop("refreshRevoked", None)
        return True

    try:
        ps.update_platform(_mut)
    except Exception as exc:
        _log_error("deepseek_expiry_sync_failed", exc, account=label, accountId=account_id)


def _log_error(event: str, exc: BaseException | str | None = None, **context) -> None:
    """统一错误日志（PLUGIN_SPEC 第 10 节）：插件异常不得静默 pass。"""
    try:
        from ._core import core as _core
        _core("error_log").error(event, exc, component="deepseek_web", plugin_id="deepseek-web",
                                 origin="plugin", **context)
    except Exception:
        pass


async def refresh(force: bool = False, ahead_ms: int | None = None, account_ids: set | None = None) -> list[dict]:
    """续期钩子（核心 refresh 调度在「到期前 12h」调用）。

    网页端 userToken 没有 refresh 端点（前端只有 auth_token/list、revoke、check_device），
    所以「续期」= 用当前 userToken 再探一次 /api/v0/users/current：有效就把本地软有效期
    （3 天）顺延，写回凭据池与 platform.json 的 expiresAtMs；无效就报 invalid，等人工重登。
    """
    import time as _time
    async with _REFRESH_LOCK:
        pool = dsw.read_credentials()
        now = int(_time.time() * 1000)
        ids = {str(x) for x in account_ids} if account_ids is not None else None
        results: list[dict] = []
        changed = False
        for a in pool:
            label = str(a.get("label") or "")
            aid = str(a.get("id") or "")
            if ids is not None and not ({aid, label} & ids):
                continue
            try:
                good = await dsw.verify(a)
            except Exception as exc:
                results.append({"platform": "DeepSeek web端", "account": label, "ok": False,
                                "error": f"续期探测失败：{str(exc)[:120]}"})
                continue
            if not good:
                results.append({"platform": "DeepSeek web端", "account": label, "ok": False,
                                "status": "invalid", "error": "DeepSeek web端 token 已失效，请重新授权"})
                continue
            exp = now + int(dsw.TOKEN_TTL_MS)
            a["expiresAtMs"] = exp
            a["obtainedAtMs"] = now
            cred = dict(a.get("credential") or {})
            cred["expiresAtMs"] = exp
            cred["obtainedAtMs"] = now
            a["credential"] = cred
            changed = True
            _sync_platform_accounts(aid, label, exp, now)
            results.append({"platform": "DeepSeek web端", "account": label, "ok": True,
                            "expiresAtMs": exp, "obtainedAtMs": now})
        if changed:
            dsw.write_credentials(pool)
        return results


def _ensure_expiry(acc: dict) -> int:
    """账号没有 expiresAtMs 时按 3 天软有效期补一个（探活成功后调用），否则核心 refresh 调度永远不认它到期。"""
    import time as _time
    exp = int(acc.get("expiresAtMs") or 0)
    if exp > 0:
        return exp
    now = int(_time.time() * 1000)
    exp = now + int(dsw.TOKEN_TTL_MS)
    try:
        from ._core import core as _core
        ps = _core("platform_state")
        accounts = _core("accounts")
        aid = str(acc.get("id") or "")
        acct_id = str(acc.get("accountId") or "")

        def _mut(d):
            hit = accounts.find_account_by_any(d, aid, acct_id)
            if hit is None:
                return None
            hit["expiresAtMs"] = exp
            hit["obtainedAtMs"] = now
            hit["refreshable"] = True
            return True

        ps.update_platform(_mut)
        acc["expiresAtMs"] = exp
        acc["obtainedAtMs"] = now
        acc["refreshable"] = True
    except Exception as exc:
        _log_error("deepseek_expiry_sync_failed", exc, account=str(acc.get("account") or ""),
                   accountId=str(acc.get("accountId") or ""))
    return exp


def identity_keys(acc: dict) -> list[str]:
    """插件专有身份键（PLUGIN_SPEC 第 11 节）：DeepSeek web 端同一号是手机号。

    账号行 accountId 形如 deepseek-web-13800138001、account 形如「DeepSeek web端 · 13800138001」，
    把其中的 11 位手机号提出来作为稳定身份键，重复账号检测/导入防重才能命中。
    """
    import re as _re
    keys: list[str] = []
    for k in ("accountId", "account"):
        m = _re.search(r"1\d{10}", str(acc.get(k) or ""))
        if m and m.group(0) not in keys:
            keys.append(m.group(0))
    return keys


async def probe(acc: dict) -> dict:
    """只读探测：校验 userToken 有效性 + 平台禁言（禁言 → 账号冷却到解封时间）。"""
    cred = _cred_for(acc)
    if not cred:
        return {"ok": False, "status": "invalid", "error": "缺少 DeepSeek web端 凭据"}
    try:
        info = await dsw.probe_user(cred)
    except Exception as exc:
        return {"ok": False, "status": "error", "error": f"探测失败：{str(exc)[:120]}"}
    if not info.get("ok"):
        return {"ok": False, "status": "invalid", "error": "DeepSeek web端 token 已失效，请重新授权"}
    _ensure_expiry(acc)
    until = float(info.get("mutedUntil") or 0)
    import time as _time
    if until > _time.time():
        import datetime as _dt
        txt = _dt.datetime.fromtimestamp(until, _dt.timezone(_dt.timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S UTC+8")
        return {"ok": True, "status": "active", "error": f"平台禁言中，解封时间 {txt}",
                "mutedUntilMs": int(until * 1000)}
    return {"ok": True, "status": "active", "error": ""}


async def keepalive(acc: dict) -> dict:
    """反代平台会话保活：用当前 userToken 做一次轻量只读请求，让平台顺带续期登录态。

    网页端 userToken 没有 refresh 端点，它的有效期是「用一次就顺延」；长期不调用就会过期。
    核心 keepalive 调度对长期未用的账号调用本钩子（核心负责节拍/开关/记账，这里只做协议）。
    """
    cred = _cred_for(acc)
    if not cred:
        return {"ok": False, "status": "invalid", "error": "缺少 DeepSeek web端 凭据"}
    try:
        good = await dsw.verify(cred)
    except Exception as exc:
        return {"ok": False, "status": "error", "error": f"保活失败：{str(exc)[:120]}"}
    if not good:
        return {"ok": False, "status": "invalid", "error": "DeepSeek web端 token 已失效，请重新授权"}
    try:
        _ensure_expiry(acc)
    except Exception as exc:
        _log_error("deepseek_keepalive_expiry_failed", exc, account=str(acc.get("account") or ""))
    return {"ok": True, "status": "active", "error": ""}
