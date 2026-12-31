"""Trae 凭据续期（refresh_token 轮换：刷新成功后新值必须立刻写回）。

契约口径与 DSH 原生插件（dsh-connect-trae src/refresh.ts）逐条对齐：

* **当前契约**（官方 3.x 客户端在用）：``POST {host}/trae/api/v3/oauth/ExchangeToken``，
  请求体带 ``DeviceInfo``（含 ``DevicePublicKey``）与 ``DeviceProof``（ECDSA P-256 签名）。
  缺 proof 会被拒 ``20405 Device proof required``，proof 的密钥与设备不配套会被拒
  ``20403 Token device not match``——**密钥对不是可选项**。
* **旧契约**（兜底）：``POST {host}/cloudide/api/v3/oauth/ExchangeToken``，
  请求体 ``{ClientID, ClientSecret:'-', RefreshToken, UserID}``，不带 DeviceInfo。

优先级：**先试当前契约**（有注册设备密钥对才试），失败再退回旧契约。
按 DSH 实测矩阵，四个版本各自的 ClientID / PlatformCode 不同，且这个分叉由 **OAuth 客户端**
强制（不是端点）：SOLO 包的 refresh token 用桌面 ClientID 换会被拒
``10101 refresh token is not matched to the client``，反过来也一样。

| edition | ClientID       | PlatformCode |
|---------|----------------|--------------|
| cn      | ono9krqynydwx5 | IDE_PC       |
| sg      | ono9krqynydwx5 | IDE_PC       |
| solo    | en1oxy7wnw8j9n | SOLO_PC      |
| solo-sg | en1oxy7wnw8j9n | SOLO_PC      |

成功返回：Result.Token / Result.RefreshToken / Result.TokenExpireAt（毫秒）/ Result.RefreshExpireAt。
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
TRAE_SOLO_CLIENT_ID = "en1oxy7wnw8j9n"
EXCHANGE_PATH = "/cloudide/api/v3/trae/oauth/ExchangeToken"
# 新契约（2026-12-30 实测）：带 DevicePublicKey 的凭据要走这个端点，续期时附 DeviceProof 签名
NEW_EXCHANGE_PATH = "/trae/api/v3/oauth/ExchangeToken"
NEW_HOST = "https://api.trae.cn"

# 每个版本的续期契约（DSH 原生 CURRENT_CONTRACT 同口径）
_CONTRACTS = {
    "cn": {"path": NEW_EXCHANGE_PATH, "clientId": TRAE_CLIENT_ID, "platformCode": "IDE_PC"},
    "sg": {"path": NEW_EXCHANGE_PATH, "clientId": TRAE_CLIENT_ID, "platformCode": "IDE_PC"},
    "solo": {"path": NEW_EXCHANGE_PATH, "clientId": TRAE_SOLO_CLIENT_ID, "platformCode": "SOLO_PC"},
    "solo-sg": {"path": NEW_EXCHANGE_PATH, "clientId": TRAE_SOLO_CLIENT_ID, "platformCode": "SOLO_PC"},
}


def _contract_of(edition: str) -> dict:
    return _CONTRACTS.get(str(edition or "cn").lower(), _CONTRACTS["cn"])


def _sign_device_proof(private_key_pem: str, refresh_token: str, path: str = NEW_EXCHANGE_PATH,
                        client_id: str = TRAE_CLIENT_ID):
    """按客户端 _Te() 口径生成 DeviceProof：canonical = [POST, path, clientID, refreshToken, ts, nonce] 换行拼接，
    ECDSA-P256-SHA256 签名（DER），base64。返回 {Signature, Timestamp, Nonce}。

    ⚠️ 分隔符是**换行**不是空格：字段相同但用空格拼的报文会被拒
    ``20403 Token device not match``，与「密钥不对」表现一模一样，会把排查方向带偏。
    """
    import base64
    import secrets as _secrets
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    key = serialization.load_pem_private_key(private_key_pem.encode(), password=None)
    ts = int(time.time())
    nonce = _secrets.token_hex(16)
    canonical = "\n".join(["POST", path, client_id, refresh_token, str(ts), nonce])
    der = key.sign(canonical.encode(), ec.ECDSA(hashes.SHA256()))
    return {"Signature": base64.b64encode(der).decode(), "Timestamp": ts, "Nonce": nonce}


def _device_info_body(contract: dict, identity: dict, key_pair: dict) -> dict:
    """当前契约的 DeviceInfo（DSH 原生 traeDeviceInfoBody 同口径）。"""
    from . import identity as _identity
    return {
        "DeviceID": _identity.device_id_of(identity),
        "MachineID": _identity.machine_id_of(identity),
        "PlatformCode": contract["platformCode"],
        "DeviceType": "PC",
        "DeviceName": _identity._username(),
        "DeviceModel": "",
        "ClientVersion": _identity.TRAE_VERSION,
        "DevicePublicKey": str(key_pair.get("publicKeyPEM") or ""),
        "DeviceBrand": _identity.device_brand_of(identity),
        "DeviceCPU": _identity.device_cpu_of(identity),
        "OSInfo": _identity.os_version_of(identity),
        "OSVersion": f"{_identity.os_version_of(identity)} {_identity._hostname()}",
    }


def _current_body(contract: dict, refresh_token: str, identity: dict, key_pair: dict) -> dict:
    """当前契约的完整请求体。"""
    from . import identity as _identity
    proof = _sign_device_proof(str(key_pair.get("privateKeyPEM") or ""), refresh_token,
                                contract["path"], contract["clientId"])
    return {
        "ClientID": contract["clientId"],
        "ClientSecret": "",
        "RefreshToken": refresh_token,
        "DeviceInfo": _device_info_body(contract, identity, key_pair),
        "DeviceProof": proof,
        "IDEVersion": _identity.TRAE_VERSION,
    }


def _legacy_body(contract: dict, refresh_token: str, user_id: str) -> dict:
    """旧契约请求体（DSH 原生 legacyBody 同口径）。"""
    return {
        "ClientID": contract["clientId"],
        "ClientSecret": "-",
        "RefreshToken": refresh_token,
        "UserID": user_id,
    }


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
        from .identity import (refresh_headers, resolve_trae_identity, device_key_pair_of)
        edition = str(c.get("edition") or "cn")
        contract = _contract_of(edition)
        headers = refresh_headers(c)
        refresh_token = str(c.get("refreshToken") or "")
        user_id = str(c.get("userId") or "")

        # 身份与注册设备密钥对：当前契约的 DeviceProof 必须由**注册时那把私钥**签出。
        # 优先用凭据自带的私钥（授权时落库的），否则回落到桌面 storage.json 里
        # 客户端自己注册的那把（DSH 原生 deviceKeyPairOf 同口径）。
        identity = resolve_trae_identity(edition)
        key_pair: dict = {}
        priv = str(c.get("devicePrivateKey") or "")
        pub = str(c.get("devicePublicKey") or "")
        if priv and pub:
            key_pair = {"privateKeyPEM": priv, "publicKeyPEM": pub}
        else:
            key_pair = device_key_pair_of(identity)

        # 尝试顺序：当前契约（有密钥对才试）→ 旧契约兜底。
        attempts: list[tuple[str, dict]] = []
        if key_pair.get("privateKeyPEM"):
            try:
                attempts.append((contract["path"], _current_body(contract, refresh_token, identity, key_pair)))
            except Exception as exc:
                _log_error("trae_device_proof_sign_failed", exc, account=name)
        attempts.append((EXCHANGE_PATH, _legacy_body(contract, refresh_token, user_id)))

        resp = None
        doc: dict = {}
        used_path = ""
        err_msg = ""
        err_code = None
        for attempt_path, body in attempts:
            try:
                async with httpx.AsyncClient(timeout=30.0) as client:
                    resp = await client.post(f"{host}{attempt_path}", json=body, headers=headers)
                try:
                    doc = resp.json()
                except Exception:
                    doc = {}
            except Exception as exc:
                # 当前契约失败不直接放弃：继续试下一个契约（DSH 原生 refreshTraeCredential 同口径）
                err_msg = f"续期请求失败：{str(exc)[:120]}"
                _log_error("trae_refresh_attempt_failed", exc, path=attempt_path, account=name)
                resp = None
                continue
            used_path = attempt_path
            res = (doc.get("Result") or doc.get("data") or {}) if isinstance(doc, dict) else {}
            tok = str(res.get("Token") or res.get("AccessToken") or "")
            if resp.status_code == 200 and tok:
                break
            e = ((doc.get("ResponseMetadata") or {}).get("Error") or {}) if isinstance(doc, dict) else {}
            err_msg = str(e.get("Message") or (doc.get("message") if isinstance(doc, dict) else "")
                          or f"HTTP {resp.status_code}")
            err_code = e.get("Code") if isinstance(e, dict) else None
            resp = None
        if resp is None:
            # 两个契约都失败：按吊销口径判定并落 refreshRevoked（DSH 原生把每次尝试都
            # 记进 attempts，最终错误要能判出「需要重新登录」而不是含糊的失败）
            revoked = _is_revoked(401, err_msg)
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
            results.append({"platform": "Trae", "account": name, "ok": False,
                            "path": used_path, "code": err_code,
                            "error": ("refresh token 已失效，请重新授权" if revoked
                                      else (err_msg or "续期失败"))})
            continue

        result = (doc.get("Result") or doc.get("data") or {}) if isinstance(doc, dict) else {}
        token = str(result.get("Token") or result.get("AccessToken") or "")
        if not token:
            revoked = _is_revoked(401, err_msg)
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
            results.append({"platform": "Trae", "account": name, "ok": False, "status": 401,
                            "code": err_code, "path": used_path,
                            "error": ("refresh token 已失效，请重新授权" if revoked
                                      else f"刷新失败 · {err_msg[:160]}")})
            continue

        new_exp = int(result.get("TokenExpireAt") or result.get("ExpireAt") or 0) or (now + 86400000)
        # refreshToken 自身的到期时间（上游返回 RefreshExpireAt）：以前被丢弃了，
        # 导致库里 refresh_expires_at_ms 恒为 0，看不出 refreshToken 何时过期。
        # DSH 原生 outcomeOf 同样解析这个字段并落盘（refreshExpiresAtMs）。
        new_ref_exp = int(result.get("RefreshExpireAt") or 0)
        new_refresh = str(result.get("RefreshToken") or c.get("refreshToken") or "")
        stored_refresh = False
        try:
            from . import token_store as _ts
            uid_s = str(c.get("userId") or c.get("accountName") or "")
            if _ts.enabled() and uid_s and new_refresh:
                stored_refresh = _ts.put_refresh(uid_s, new_refresh, expires_at_ms=new_exp,
                                                 refresh_expires_at_ms=new_ref_exp)
        except Exception as exc:
            _log_error("trae_refresh_store_write_failed", exc, account=name)
        synced = 0
        for x in creds:
            if str(x.get("accountName") or "") != name:
                continue
            x["accessToken"] = token
            x["refreshToken"] = "" if stored_refresh else new_refresh
            x["expiresAtMs"] = new_exp
            if new_ref_exp:
                x["refreshExpiresAtMs"] = new_ref_exp
            x.pop("refreshRevoked", None)
            x.pop("refreshRevokedAt", None)
            synced += 1
        dirty = True
        results.append({"platform": "Trae", "account": name, "ok": True,
                        "synced": synced, "expiresAtMs": new_exp,
                        "refreshExpiresAtMs": new_ref_exp or None,
                        "path": used_path,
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
