"""Trae 凭据续期（refresh_token 轮换：刷新成功后新值必须立刻写回）。

端点：``POST {host}/cloudide/api/v3/trae/oauth/ExchangeToken``
请求体：{ClientID, ClientSecret: '-', RefreshToken, UserID}
成功返回：Result.Token / Result.RefreshToken / Result.TokenExpireAt（毫秒）
失败判定：401/403 或文案含 invalid_grant / revoked / expired → 标记 refreshRevoked。

⚠️ 同一账号可能有多条凭据，按 accountName 去重只刷新一次，再回填全部同账号条目。
"""
from __future__ import annotations
import asyncio

import json
import os
import time

import httpx

from ._core import core

TRAE_CLIENT_ID = "ono9krqynydwx5"
EXCHANGE_PATH = "/cloudide/api/v3/trae/oauth/ExchangeToken"
# 新契约（2026-12-30 实测）：带 DevicePublicKey 的凭据要走这个端点，续期时附 DeviceProof 签名
NEW_EXCHANGE_PATH = "/trae/api/v3/oauth/ExchangeToken"
NEW_HOST = "https://api.trae.cn"


def _sign_device_proof(private_key_pem: str, refresh_token: str, path: str = NEW_EXCHANGE_PATH):
    """按客户端 _Te() 口径生成 DeviceProof：canonical = [POST, path, clientID, refreshToken, ts, nonce] 换行拼接，
    ECDSA-P256-SHA256 签名（DER），base64。返回 {Signature, Timestamp, Nonce}。"""
    import base64
    import secrets as _secrets
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

    key = serialization.load_pem_private_key(private_key_pem.encode(), password=None)
    ts = int(time.time())
    nonce = _secrets.token_hex(16)
    canonical = "\n".join(["POST", path, TRAE_CLIENT_ID, refresh_token, str(ts), nonce])
    der = key.sign(canonical.encode(), ec.ECDSA(hashes.SHA256()))
    return {"Signature": base64.b64encode(der).decode(), "Timestamp": ts, "Nonce": nonce}


# refresh token 一次性轮换：同一插件内不允许两轮续期并发，避免读旧 token / 覆盖写回
_REFRESH_LOCK = asyncio.Lock()


async def refresh_trae(force: bool = False, ahead_ms: int | None = None, account_ids: set | None = None) -> list[dict]:
    """只执行协议级令牌交换；是否到期由核心裁定。"""
    async with _REFRESH_LOCK:
        return await _locked_refresh_trae(force=force, ahead_ms=ahead_ms, account_ids=account_ids)

def _cred_file() -> str:
    settings = core("config").settings
    return os.path.join(settings.cred_dir, ".trae-auth.cn.json")


def _atomic_write(path: str, doc: dict) -> None:
    tmp = f"{path}.tmp-{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False)
    os.replace(tmp, path)


def _is_revoked(status: int, message: str) -> bool:
    msg = str(message or "").lower()
    return status in (401, 403) or any(k in msg for k in ("invalid_grant", "revoked", "expired"))


async def _locked_refresh_trae(force: bool = False, ahead_ms: int | None = None, account_ids: set | None = None) -> list[dict]:
    path = _cred_file()
    try:
        with open(path, encoding="utf-8") as f:
            pool = json.load(f)
    except Exception:
        return []
    creds = [c for c in (pool.get("credentials") or []) if isinstance(c, dict)]
    try:
        from . import token_store as _ts
        if _ts.enabled():
            for c in creds:
                uid_c = str(c.get("userId") or c.get("accountName") or "")
                if uid_c:
                    _ts.hydrate(uid_c, c)
    except Exception as exc:
        _log_error("trae_refresh_hydrate_failed", exc)
    now = int(time.time() * 1000)
    results: list[dict] = []
    dirty = False

    # 按账号归并，只刷新一次
    picked: dict[str, dict] = {}
    for c in creds:
        if not c.get("refreshToken"):
            continue
        if account_ids is not None:
            keys = {str(x) for x in account_ids if x}
            if str(c.get("userId") or "") not in keys and str(c.get("accountName") or "") not in keys:
                continue
        name = str(c.get("accountName") or c.get("userId") or "")
        if name and name not in picked:
            picked[name] = c

    for name, c in picked.items():
        host = str(c.get("host") or "https://api.trae.cn").rstrip("/")
        url = f"{host}{EXCHANGE_PATH}"
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        body = {"ClientID": TRAE_CLIENT_ID, "ClientSecret": "-",
                "RefreshToken": str(c.get("refreshToken") or ""), "UserID": str(c.get("userId") or "")}
        priv = str(c.get("devicePrivateKey") or "")
        if priv:
            # 新契约：DeviceInfo（带 DevicePublicKey）+ DeviceProof，走新端点
            try:
                proof = _sign_device_proof(priv, str(c.get("refreshToken") or ""))
            except Exception as exc:
                _log_error("trae_device_proof_sign_failed", exc, account=name)
                proof = None
            if proof is not None:
                host_new = NEW_HOST
                url = f"{host_new}{NEW_EXCHANGE_PATH}"
                headers["x-cloudide-token"] = ""
                body = {
                    "ClientID": TRAE_CLIENT_ID, "ClientSecret": "",
                    "RefreshToken": str(c.get("refreshToken") or ""),
                    "DeviceInfo": {
                        "DeviceID": str(c.get("deviceId") or "0"),
                        "MachineID": str(c.get("machineId") or ""),
                        "PlatformCode": "IDE_PC", "DeviceType": "PC", "DeviceName": "credit-atlas-pc",
                        "DeviceModel": "", "ClientVersion": "1.107.1",
                        "DevicePublicKey": str(c.get("devicePublicKey") or ""),
                        "DeviceBrand": "", "DeviceCPU": "",
                        "OSInfo": "linux", "OSVersion": "Ubuntu 26.04.1 LTS",
                    },
                    "DeviceProof": proof,
                    "IDEVersion": "1.107.1",
                }
        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.post(url, json=body, headers=headers)
            try:
                doc = resp.json()
            except Exception:
                doc = {}
        except Exception as exc:
            results.append({"platform": "Trae", "account": name, "ok": False,
                            "error": f"续期请求失败：{str(exc)[:120]}"})
            continue

        result = (doc.get("Result") or doc.get("data") or {}) if isinstance(doc, dict) else {}
        token = str(result.get("Token") or result.get("AccessToken") or "")
        if resp.status_code != 200 or not token:
            err = ((doc.get("ResponseMetadata") or {}).get("Error") or {}) if isinstance(doc, dict) else {}
            msg = str(err.get("Message") or (doc.get("message") if isinstance(doc, dict) else "") or f"HTTP {resp.status_code}")
            revoked = _is_revoked(resp.status_code, msg)
            if revoked:
                rev_at = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
                for x in creds:
                    if str(x.get("accountName") or "") == name:
                        x["refreshRevoked"] = True
                        x["refreshRevokedAt"] = rev_at
                        try:
                            from . import token_store as _ts
                            uid_r = str(x.get("userId") or x.get("accountName") or "")
                            if _ts.enabled() and uid_r:
                                _ts.mark_revoked(uid_r, rev_at)
                        except Exception:
                            pass
                dirty = True
            results.append({"platform": "Trae", "account": name, "ok": False, "status": resp.status_code,
                            "code": err.get("Code") if isinstance(err, dict) else None,
                            "error": ("refresh token 已失效，请重新授权" if revoked
                                      else f"刷新失败 HTTP {resp.status_code} · {msg[:160]}")})
            continue

        new_exp = int(result.get("TokenExpireAt") or result.get("ExpireAt") or 0) or (now + 86400000)
        new_refresh = str(result.get("RefreshToken") or c.get("refreshToken") or "")
        stored_refresh = False
        try:
            from . import token_store as _ts
            uid_s = str(c.get("userId") or c.get("accountName") or "")
            if _ts.enabled() and uid_s and new_refresh:
                stored_refresh = _ts.put_refresh(uid_s, new_refresh, expires_at_ms=new_exp)
        except Exception as exc:
            _log_error("trae_refresh_store_write_failed", exc, account=name)
        synced = 0
        for x in creds:
            if str(x.get("accountName") or "") != name:
                continue
            x["accessToken"] = token
            x["refreshToken"] = "" if stored_refresh else new_refresh
            x["expiresAtMs"] = new_exp
            x.pop("refreshRevoked", None)
            x.pop("refreshRevokedAt", None)
            synced += 1
        dirty = True
        results.append({"platform": "Trae", "account": name, "ok": True,
                        "synced": synced, "expiresAtMs": new_exp,
                        "rotated": bool(result.get("RefreshToken"))})
        _sync_platform_accounts(name, token, new_exp)

    if dirty:
        # 启用加密库时，文件里绝不落 refreshToken 明文（未成功入库的条目也仅在内存）
        try:
            from . import token_store as _ts
            if _ts.enabled():
                for x in creds:
                    if x.get("refreshToken"):
                        uid_x = str(x.get("userId") or x.get("accountName") or "")
                        if uid_x and _ts.put_refresh(uid_x, str(x.get("refreshToken")),
                                                      expires_at_ms=int(x.get("expiresAtMs") or 0)):
                            x["refreshToken"] = ""
        except Exception:
            pass
        _atomic_write(path, pool)
    return results


def _sync_platform_accounts(name: str, token: str, expires_at_ms: int) -> None:
    """把新凭据的到期时间同步回 platform.json 的账号行并清除凭据吊销标记；healthy/status 由核心探测写回。

    走 platform_state.update_platform 原子读改写（ARCHITECTURE：不得用旧快照整份覆盖），
    账号定位走 accounts.accounts_for_platform（不内联遍历 accounts）。
    """
    try:
        ps = core("platform_state")
        accounts = core("accounts")

        def _mut(data):
            changed = False
            for a in accounts.accounts_for_platform(data, "Trae"):
                if str(a.get("account") or "") != name:
                    continue
                a["expiresAtMs"] = expires_at_ms
                a.pop("refreshRevoked", None)
                a.pop("refreshRevokedAt", None)
                changed = True
            return changed

        ps.update_platform(_mut)
    except Exception as exc:
        _log_error("trae_refresh_platform_sync_failed", exc, account=name)


def _log_error(event: str, exc: BaseException | str | None = None, **context) -> None:
    """统一错误日志（PLUGIN_SPEC 第 10 节）：插件异常不得静默 pass。"""
    try:
        core("error_log").error(event, exc, component="trae", plugin_id="trae",
                                origin="plugin", **context)
    except Exception:
        pass
