"""WorkBuddy 凭据续期（vault 文档里的 auth 段刷新后原子写回）。

端点：``POST {base}/v2/plugin/auth/token/refresh``，头 ``X-Refresh-Token``。
base：domain 含 .workbuddy.ai → https://www.workbuddy.ai，否则 https://www.codebuddy.cn。
成功：data.accessToken 写回 auth.accessToken，refreshToken/expiresIn 同步；expiresAt 是**秒**。
失败：文案含 revoked / invalid_grant 或 code=12153 → 标记 auth.refreshRevoked。
"""
from __future__ import annotations
import asyncio

import json
import os
import time

import httpx

from ._core import core
from . import headers as _headers



# refresh token 一次性轮换：同一插件内不允许两轮续期并发，避免读旧 token / 覆盖写回
_REFRESH_LOCK = asyncio.Lock()


async def refresh_workbuddy(force: bool = False, ahead_ms: int | None = None, account_ids: set | None = None) -> list[dict]:
    """只执行协议级令牌交换；是否到期由核心裁定，account_ids 为核心选出的待续账号。"""
    async with _REFRESH_LOCK:
        return await _locked_refresh_workbuddy(force=force, ahead_ms=ahead_ms, account_ids=account_ids)

def _vault_dir(cred_dir: str) -> str:
    return os.path.join(cred_dir, "workbuddy-vault", "cn")


def _strip_tokens_for_file(doc: dict) -> dict:
    """写入 vault 文件前的净化：启用加密库时，文件里只留 accessToken（中转要用），
    refreshToken 不落文件（它在加密库里）。"""
    try:
        from . import token_store as _ts
        if not _ts.enabled():
            return doc
    except Exception:
        return doc
    au = doc.get("auth")
    if isinstance(au, dict) and "refreshToken" in au:
        au["refreshToken"] = ""
    return doc


def _atomic_write(path: str, doc: dict) -> None:
    tmp = f"{path}.tmp-{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False)
    os.replace(tmp, path)


def _base_of(domain: str) -> str:
    """DSH `chatBase` 同款：CN = copilot.tencent.com（插件身份，不用官方桌面端域名）。"""
    return "https://www.workbuddy.ai" if ".workbuddy.ai" in str(domain or "") else _headers.CN_CHAT_BASE


def _choose_docs(directory: str, names: list[str], account_ids: set | None) -> set[str]:
    """同一账号存在多份 vault 文档（历史重复）时，只续期「未 revoked、最近刷新」的那一份。"""
    keys_filter = {str(x) for x in account_ids if x} if account_ids is not None else None
    best: dict[str, tuple] = {}
    for fname in names:
        try:
            with open(os.path.join(directory, fname), encoding="utf-8") as f:
                doc = json.load(f)
        except Exception:
            continue
        au = doc.get("auth") if isinstance(doc, dict) else None
        if not isinstance(au, dict):
            continue
        # 令牌在加密库时，文件里 refreshToken 为空；先水合再判断
        try:
            from . import token_store as _ts
            uid_c = str((doc.get("account") or {}).get("uid") or doc.get("accountId") or "")
            if _ts.enabled() and uid_c:
                _ts.hydrate(uid_c, au)
        except Exception as exc:
            _log_error("workbuddy_refresh_choose_hydrate_failed", exc, file=fname)
        if not au.get("refreshToken"):
            continue
        nickname = str((doc.get("account") or {}).get("nickname") or doc.get("accountId") or fname)
        if keys_filter is not None:
            if (str(doc.get("accountId") or "") not in keys_filter
                    and str((doc.get("account") or {}).get("uid") or "") not in keys_filter
                    and nickname not in keys_filter):
                continue
        key = str(doc.get("accountId") or (doc.get("account") or {}).get("uid") or fname)
        score = (0 if au.get("refreshRevoked") is True else 1, int(doc.get("refreshedAtMs") or 0))
        cur = best.get(key)
        if cur is None or score > cur[0]:
            best[key] = (score, fname)
    return {v[1] for v in best.values()}


async def _locked_refresh_workbuddy(force: bool = False, ahead_ms: int | None = None, account_ids: set | None = None) -> list[dict]:
    settings = core("config").settings
    directory = _vault_dir(getattr(settings, "cred_dir", "") or "")
    try:
        names = sorted(n for n in os.listdir(directory) if n.endswith(".json"))
    except OSError:
        return []
    now = int(time.time() * 1000)
    results: list[dict] = []
    chosen = _choose_docs(directory, names, account_ids)

    for fname in names:
        path = os.path.join(directory, fname)
        try:
            with open(path, encoding="utf-8") as f:
                doc = json.load(f)
        except Exception as exc:
            _log_error("workbuddy_refresh_vault_doc_read_failed", exc, file=fname)
            continue
        au = doc.get("auth") if isinstance(doc, dict) else None
        if not isinstance(au, dict):
            continue
        # 令牌存在加密库时，先从库里解出来补进内存文档（文件只留元数据）
        try:
            from . import token_store as _ts
            uid0 = str((doc.get("account") or {}).get("uid") or doc.get("accountId") or "")
            if _ts.enabled() and uid0:
                _ts.hydrate(uid0, au)
        except Exception as exc:
            _log_error("workbuddy_refresh_hydrate_failed", exc, file=fname)
        if not au.get("refreshToken"):
            continue
        nickname = str((doc.get("account") or {}).get("nickname") or doc.get("accountId") or fname)
        exp_ms = int(au.get("expiresAt") or 0) * 1000
        if account_ids is not None:
            keys = {str(x) for x in account_ids if x}
            if str(doc.get("accountId") or "") not in keys and str((doc.get("account") or {}).get("uid") or "") not in keys and nickname not in keys:
                continue
        if fname not in chosen:
            continue

        base = _base_of(au.get("domain") or "")
        headers = _headers.refresh_headers(doc, str(au.get("refreshToken") or ""))
        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.post(f"{base}/v2/plugin/auth/token/refresh", headers=headers)
            try:
                body = resp.json()
            except Exception:
                body = {}
        except Exception as exc:
            results.append({"platform": "WorkBuddy", "account": nickname, "ok": False,
                            "error": f"续期请求失败：{str(exc)[:120]}"})
            continue

        code = body.get("code") if isinstance(body, dict) else None
        data = (body.get("data") or {}) if isinstance(body, dict) else {}
        if resp.status_code != 200 or not isinstance(body, dict) or code != 0 or not data.get("accessToken"):
            msg = str((body.get("msg") if isinstance(body, dict) else "") or f"HTTP {resp.status_code}")
            revoked = bool(code == 12153 or any(k in msg.lower() for k in ("revoked", "invalid_grant")))
            if revoked:
                rev_at = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
                au["refreshRevoked"] = True
                au["refreshRevokedAt"] = rev_at
                try:
                    from . import token_store as _ts
                    uid0 = str((doc.get("account") or {}).get("uid") or doc.get("accountId") or "")
                    if _ts.enabled() and uid0:
                        _ts.mark_revoked(uid0, rev_at)
                except Exception as exc:
                    _log_error("workbuddy_refresh_mark_revoked_failed", exc, file=fname)
                _atomic_write(path, _strip_tokens_for_file(doc))
            results.append({"platform": "WorkBuddy", "account": nickname, "ok": False,
                            "status": resp.status_code, "code": code,
                            "error": ("refresh token 已失效（revoked），请点「重新授权」重新登录" if revoked
                                      else f"刷新失败 HTTP {resp.status_code} code={code} · {msg[:160]}")})
            continue

        au["accessToken"] = str(data.get("accessToken"))
        if data.get("refreshToken"):
            au["refreshToken"] = str(data["refreshToken"])
        exp_ms_new = 0
        if isinstance(data.get("expiresIn"), (int, float)) and data["expiresIn"]:
            au["expiresAt"] = int((now + int(data["expiresIn"]) * 1000) / 1000)
            exp_ms_new = int(au["expiresAt"]) * 1000
        # DSH 刷新后同样回写 refreshExpiresAt / lastRefreshTime（秒）——对齐 vault 字段
        if isinstance(data.get("refreshExpiresIn"), (int, float)) and data["refreshExpiresIn"]:
            au["refreshExpiresAt"] = int((now + int(data["refreshExpiresIn"]) * 1000) / 1000)
        if data.get("expiresIn") or data.get("accessToken"):
            au["lastRefreshTime"] = int(now / 1000)
        if data.get("domain"):
            au["domain"] = data["domain"]
        au.pop("refreshRevoked", None)
        au.pop("refreshRevokedAt", None)
        doc["refreshedAtMs"] = now
        # 令牌落加密库（密文），vault 文件只保留元数据
        try:
            from . import token_store as _ts
            uid0 = str((doc.get("account") or {}).get("uid") or doc.get("accountId") or "")
            if _ts.enabled() and uid0:
                _ts.put(
                    uid0, str(au.get("accessToken") or ""), str(au.get("refreshToken") or ""),
                    expires_at_ms=exp_ms_new,
                    refreshed_at_ms=now,
                    domain=str(au.get("domain") or ""),
                    nickname=nickname,
                )
        except Exception as exc:
            _log_error("workbuddy_refresh_store_write_failed", exc, file=fname)
        _atomic_write(path, _strip_tokens_for_file(doc))
        results.append({"platform": "WorkBuddy", "account": nickname, "ok": True,
                        "expiresAt": au.get("expiresAt")})
        _sync_platform_accounts(doc, nickname, int(au.get("expiresAt") or 0) * 1000)

    return results


def _sync_platform_accounts(doc: dict, nickname: str, expires_at_ms: int) -> None:
    """到期时间写回 platform.json 账号行（原子读改写）；healthy/status 由核心探测写回。"""
    try:
        ps = core("platform_state")
        accounts = core("accounts")
        uid = str((doc.get("account") or {}).get("uid") or "")

        def _mut(data):
            changed = False
            for a in accounts.accounts_for_platform(data, "WorkBuddy"):
                if str(a.get("account") or "") != nickname and (not uid or str(a.get("accountId") or "") != uid):
                    continue
                if expires_at_ms:
                    a["expiresAtMs"] = expires_at_ms
                a.pop("refreshRevoked", None)
                a.pop("refreshRevokedAt", None)
                changed = True
            return changed

        ps.update_platform(_mut)
    except Exception as exc:
        _log_error("workbuddy_refresh_platform_sync_failed", exc, account=nickname)


def _log_error(event: str, exc: BaseException | str | None = None, **context) -> None:
    """统一错误日志（PLUGIN_SPEC 第 10 节）：插件异常不得静默 pass。"""
    try:
        core("error_log").error(event, exc, component="workbuddy", plugin_id="workbuddy",
                                origin="plugin", **context)
    except Exception:
        pass
