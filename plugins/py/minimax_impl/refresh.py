"""MiniMax 凭据续期（refresh_token 轮换，新值必须立刻写回）。

端点：``POST https://account.minimax.cn/oauth2/token``（form: grant_type=refresh_token）。

⚠️ MiniMax access_token 寿命只有 12 小时，且 refresh_token **一次性轮换**：
刷新成功后必须把新 access_token / refresh_token 立刻原子写回凭据池，
否则旧 refresh token 失效、下次刷新永久失败。

⚠️ 官方返回 ``invalid_grant``（HTTP 400）表示该 refresh token 已被吊销
（重新授权后旧 refresh token 即失效），此时只能重新走设备码授权。
"""
from __future__ import annotations
import asyncio

import time

import httpx

from . import pool
from . import identity as _identity

AUTH_HOST = "https://account.minimax.cn"


# refresh token 一次性轮换：同一插件内不允许两轮续期并发，避免读旧 token / 覆盖写回
_REFRESH_LOCK = asyncio.Lock()


async def refresh_minimax(force: bool = False, ahead_ms: int | None = None, account_ids: set | None = None) -> list[dict]:
    """只执行协议级令牌交换；是否到期由核心裁定。"""
    async with _REFRESH_LOCK:
        return await _locked_refresh_minimax(force=force, ahead_ms=ahead_ms, account_ids=account_ids)

async def _locked_refresh_minimax(force: bool = False, ahead_ms: int | None = None, account_ids: set | None = None) -> list[dict]:
    now = int(time.time() * 1000)
    keys = {str(x) for x in (account_ids or []) if x} if account_ids is not None else None
    results: list[dict] = []

    for acc in pool.accounts():
        label = str(acc.get("label") or "")
        cred = acc.get("credential") or {}
        refresh_token = str(cred.get("refreshToken") or "")
        if not refresh_token:
            results.append({"platform": "MiniMax", "account": label, "ok": False,
                            "error": "缺少 refreshToken，需重新授权"})
            continue
        if keys is not None:
            if str(acc.get("id") or "") not in keys and label not in keys:
                continue

        form = {
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
            "client_id": str(cred.get("clientId") or pool.CLIENT_ID),
            "scope": " ".join(cred.get("scopes") or pool.SCOPES),
            "audience": str(cred.get("audience") or pool.AUDIENCE),
        }
        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.post(f"{AUTH_HOST}/oauth2/token", data=form,
                                         headers=_identity.oauth_headers())
        except Exception as exc:
            results.append({"platform": "MiniMax", "account": label, "ok": False,
                            "error": f"续期请求失败：{str(exc)[:120]}"})
            continue

        try:
            data = resp.json()
        except Exception:
            data = {}
        if resp.status_code != 200 or not data.get("access_token"):
            err = str(data.get("error_description") or data.get("error") or f"HTTP {resp.status_code}")
            if str(data.get("error") or "") == "invalid_grant":
                err = "refresh token 已失效，请重新授权"
            results.append({"platform": "MiniMax", "account": label, "ok": False,
                            "status": resp.status_code, "error": err[:200]})
            continue

        new_cred = {
            "accessToken": str(data.get("access_token")),
            "expiresAtMs": now + int(data.get("expires_in") or 0) * 1000,
            "obtainedAtMs": now,
            "refreshedAtMs": now,
        }
        if data.get("refresh_token"):
            new_cred["refreshToken"] = str(data.get("refresh_token"))
            # 一次性轮换：新的 refresh_token 从本次刷新时刻起重新计 1 天
            new_cred["refreshExpiresAtMs"] = now + pool.REFRESH_TOKEN_TTL_MS
        pool.upsert({"id": acc.get("id"), "label": label}, new_cred, allow_token_change=True)
        try:
            _sync_account_expiry(str(acc.get("id") or ""), label, new_cred)
        except Exception:
            pass
        results.append({"platform": "MiniMax", "account": label, "ok": True,
                        "expiresAtMs": new_cred["expiresAtMs"],
                        "rotated": bool(data.get("refresh_token"))})
    return results


def _sync_account_expiry(uid: str, label: str, cred: dict) -> None:
    """刷新成功后把新的到期时间同步回 platform.json 账号行。

    核心的续期窗口读的是账号行的 expiresAtMs / refreshExpiresAtMs / obtainedAtMs；
    不同步的话排期一直用旧值（此前账号行停在旧到期时间、obtainedAtMs 为空）。
    """
    from ._core import core
    ps = core("platform_state")

    def _mut(data: dict) -> int:
        n = 0
        for row in data.get("accounts") or []:
            if str(row.get("platform") or "").lower() != "minimax":
                continue
            if str(row.get("accountId") or "") != uid and str(row.get("account") or "") != label:
                continue
            row["expiresAtMs"] = cred.get("expiresAtMs")
            row["refreshExpiresAtMs"] = int(cred.get("refreshExpiresAtMs") or 0)
            row["obtainedAtMs"] = int(cred.get("obtainedAtMs") or 0)
            row["refreshable"] = True
            row["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
            n += 1
        return n

    try:
        ps.update_platform(_mut)
    except Exception:
        pass
