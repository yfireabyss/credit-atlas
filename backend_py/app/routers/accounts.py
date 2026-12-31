"""平台账号管理路由：账号导入/编辑/删除、设备身份、探测、续期、保活、去重、凭据与日志。"""
from __future__ import annotations

from fastapi import APIRouter, Request, Response
import asyncio
import hashlib
import json
import os
import re
import time

from ..api_deps import _require_admin, _body, _err, _json, _public_key
from ..config import settings
from ..platform_state import get_platform, save_platform, update_platform
from .. import provider_hub
from .. import accounts as _accounts_mod
from .. import device as _device
from .. import checkins as _checkins
from .. import account_probe as _account_probe
from ..account_probe import _run_model_probe_once as _run_model_probe_once
from .. import keepalive as _keepalive
from .. import error_log as _error_log
from ..accounts import (
    find_account as _find_account, account_identity_keys as _account_identity_keys,
    find_duplicate_accounts, deduplicate_accounts, grant_account_keys as _grant_account_keys,
    _decorate_accounts, _load_phone_map, _account_phone,
)
from ..refresh_scheduler import refresh_due_accounts, _refresh_settings
from ..device import _device_salt, _derive_device_identity, _numeric_device_id, _apply_device

router = APIRouter()


def _provider_device_identity(acc: dict) -> dict:
    """供应商插件自有的设备身份（如有）。

    设备码机制因上游而异（WorkBuddy 是「本机盐 + 按 uid 派生」），所以机制在插件里，
    核心不感知；插件通过 `device_identity(acc)` hook 给出 {machineId, sessionId}。
    """
    hook = provider_hub.get(str((acc or {}).get("platform") or ""))
    fn = hook.get("device_identity") if isinstance(hook, dict) else None
    if not callable(fn):
        return {}
    try:
        out = fn(acc) or {}
    except Exception:
        return {}
    if isinstance(out, dict) and out.get("machineId") and out.get("sessionId"):
        return out
    return {}


@router.get("/api/platform/accounts")
@router.get("/v1/api/platform/accounts")
async def api_platform_accounts(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform()
    accounts = _decorate_accounts(data.get("accounts") or [])
    keys = [_public_key(k) for k in (data.get("virtualKeys") or [])]
    return {"accounts": accounts, "data": accounts, "keys": keys,
            "onlineAccountCount": sum(1 for a in accounts if a.get("connected") or a.get("enabled", True)),
            "totalAccountCount": len(accounts), "totalKeyCount": len(keys),
            "activeKeyCount": sum(1 for k in keys if k.get("enabled", True) and not k.get("revokedAt"))}


@router.post("/api/platform/checkins/run")
@router.post("/v1/api/platform/checkins/run")
async def api_platform_checkins_run(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    account_id = body.get("accountId") or body.get("id")
    force = bool(body.get("force") or False)
    result = await _checkins.run_checkins(str(account_id) if account_id else None, force=force)
    return result


@router.get("/api/platform/checkins")
@router.get("/v1/api/platform/checkins")
async def api_platform_checkins(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    q = request.query_params
    limit = min(2000, max(1, int(q.get("limit") or 1000)))
    account_id = q.get("accountId") or ""
    rows = [c for c in (get_platform().get("checkins") or []) if not account_id or str(c.get("accountId")) == account_id]
    rows = sorted(rows, key=lambda x: str(x.get("startedAt") or ""), reverse=True)[:limit]
    return {"data": rows}


@router.post("/api/platform/accounts/import")
@router.post("/v1/api/platform/accounts/import")
async def api_platform_account_import(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    platform = str(body.get("platform") or "").strip()
    account = str(body.get("account") or "").strip()
    account_id = str(body.get("accountId") or "").strip()
    token = str(body.get("accessToken") or body.get("token") or "").strip()
    if not platform or not token:
        return _err("缺少 platform 或 accessToken", 400)
    data = get_platform()
    accounts = data.setdefault("accounts", [])
    import hashlib
    aid = hashlib.sha256(f"{platform}:{account_id}/{account}".encode()).hexdigest()
    existing = _find_account(data, aid)
    # 核心重复检测：按平台稳定身份键查找既有账号（兼容旧行 id 口径差异）
    keys = _account_identity_keys({"platform": platform, "account": account, "accountId": account_id,
                                   "credentialPhone": None})
    existing = None
    for a in accounts:
        if str(a.get("platform") or "").strip().lower() != platform.strip().lower():
            continue
        if a.get("present") is False:
            continue
        if keys.intersection(_account_identity_keys(a)) or str(a.get("id")) == aid:
            existing = a
            break
    if existing:
        aid = str(existing.get("id") or aid)
        existing.update({"platform": platform, "account": account or existing.get("account"),
                         "accountId": account_id or existing.get("accountId"),
                         "present": True, "enabled": True})
    else:
        # createdAt 必须在这里写：缺了它，这条行就没有稳定的创建时间，
        # 事后排查「哪条是重复授权留下的」时只能靠手机号反推。
        accounts.append({"id": aid, "platform": platform, "account": account or account_id, "accountId": account_id,
                         "present": True, "enabled": True, "healthy": True, "status": "active",
                         "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
                         "checkin": {"enabled": True, "intervalMs": 0, "lastRunAt": None, "lastStatus": "never", "lastError": ""}})
    settings_map = data.setdefault("settings", {})
    settings_map["credentialOverrides"] = settings_map.get("credentialOverrides") or {}
    override_key = f"{platform}:{account_id or account}"
    hook = provider_hub.get(platform)
    if hook and callable(hook.get("save_credential")):
        try:
            res = hook["save_credential"](account, account_id, token, body, aid)
        except Exception as exc:
            return _err(f"写入凭据失败：{str(exc)[:160]}", 500)
        if isinstance(res, dict) and res.get("ok") is False:
            return _err(str(res.get("error") or "写入凭据失败")[:200], 500)
    # 新账号没有设备身份时：供应商插件有 device_identity hook 就用插件机制派生
    # （WorkBuddy 是「本机盐 + 按 uid 派生」），否则退回核心通用派生。
    try:
        target_acc = _find_account(data, aid)
        if target_acc is not None and not target_acc.get("device"):
            ident = _provider_device_identity(target_acc)
            if ident:
                target_acc["device"] = {"mode": "derived", **ident,
                                        "sessionMode": "stable", "sessionSeed": "",
                                        "generation": 0}
            else:
                _apply_device(target_acc, data)
    except Exception:
        pass
    save_platform(data)
    # 导入成功后立即探测一次，新账号不会停在「健康 + 尚未检测」的假状态。
    # 与授权登录同一套开关：probeAfterGrantEnabled / checkinAfterGrantEnabled。
    _st = data.get("settings") or {}
    if _st.get("probeAfterGrantEnabled") is not False:
        try:
            target = _find_account(data, aid)
            if target is not None:
                probe_res = await _account_probe.probe_account(target)

                def _apply(d: dict) -> dict:
                    row = None
                    for x in d.get("accounts") or []:
                        if str(x.get("id") or x.get("accountId") or "") == str(aid):
                            row = x
                            break
                    if row is None:
                        row = dict(target)
                        d.setdefault("accounts", []).append(row)
                    return _account_probe.apply_probe(row, probe_res, d)

                update_platform(_apply)
        except Exception:
            pass
    # 新增账号成功后立即签到一次（核心统一负责，失败不影响账号落库）
    if _st.get("checkinAfterGrantEnabled") is not False:
        try:
            await _checkins.checkin_after_grant(aid, platform)
        except Exception:
            pass
    return {"ok": True, "id": aid, "platform": platform}


@router.patch("/api/platform/accounts/{account_id}")
@router.patch("/v1/api/platform/accounts/{account_id}")
async def api_platform_account_patch(account_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    for k in ("enabled", "priority", "weight", "healthy", "status", "expiringSoon"):
        if k in body:
            acc[k] = body[k]
    if "checkinEnabled" in body:
        ck = dict(acc.get("checkin") or {})
        ck["enabled"] = bool(body["checkinEnabled"])
        acc["checkin"] = ck
    if "device" in body and isinstance(body["device"], dict):
        acc["device"] = {**(acc.get("device") or {}), **body["device"]}
    save_platform(data)
    return {"ok": True, "account": acc}


@router.post("/api/platform/accounts/{account_id}/device")
@router.post("/v1/api/platform/accounts/{account_id}/device")
async def api_platform_account_device(account_id: str, request: Request):
    """设置账号的设备身份：mode=derived（派生）或 custom（自定义 machineId/sessionId）。"""
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    mode = str(body.get("mode") or "derived").strip().lower()
    if mode not in ("derived", "custom"):
        return _err("mode 仅支持 derived / custom", 400)
    dev = dict(acc.get("device") or {})
    dev["mode"] = mode
    if mode == "custom":
        machine_id = str(body.get("machineId") or "").strip().lower()
        session_id = str(body.get("sessionId") or "").strip().lower()
        if not machine_id or not session_id:
            return _err("自定义模式必须填写 machineId 与 sessionId", 400)
        if not re.fullmatch(r"[0-9a-f]{1,128}", machine_id) or not re.fullmatch(r"[0-9a-f]{1,128}", session_id):
            return _err("machineId / sessionId 必须是 1-128 位十六进制字符串", 400)
        dev["customMachineId"] = machine_id
        dev["customSessionId"] = session_id
        dev["machineId"] = machine_id
        dev["sessionId"] = session_id
    else:
        dev.pop("customMachineId", None)
        dev.pop("customSessionId", None)
        dev.pop("machineId", None)
        dev.pop("sessionId", None)
        ident = _provider_device_identity(acc)
        if ident:
            # 插件自有机制（WorkBuddy：本机盐 + uid 派生）
            dev["machineId"] = ident["machineId"]
            dev["sessionId"] = ident["sessionId"]
        else:
            data_salt = _device_salt(data)
            derived = _derive_device_identity(str(acc.get("platform") or ""),
                                              str(acc.get("accountId") or acc.get("id") or ""),
                                              data_salt, dev)
            if str(acc.get("platform") or "").lower() == "trae":
                derived["sessionId"] = _numeric_device_id(
                    f"trae-checkin\0{derived['machineId']}\0{acc.get('accountId') or ''}\0{dev.get('sessionSeed') or ''}")
            dev["machineId"] = derived["machineId"]
            dev["sessionId"] = derived["sessionId"]
    acc["device"] = dev
    acc["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
    save_platform(data)
    return {"ok": True, "account": acc, "device": acc["device"]}


@router.post("/api/platform/accounts/{account_id}/device-identity")
@router.post("/v1/api/platform/accounts/{account_id}/device-identity")
async def api_platform_account_device_identity(account_id: str, request: Request):
    """写入官方客户端的设备身份（X-Device-Token / qimei36 / device-id）。

    官方客户端在签到路径由 Turing Shield SDK 签出 `X-Device-Token`
    （`DesktopAccountRepo.getCheckinRequestHeaders()`），拿到后存一次、之后每次请求复用。
    存进账号库（账号行 + vault 文档 deviceIdentity 段），否则每个请求都是「陌生人」。
    """
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    if str(acc.get("platform") or "") != "WorkBuddy":
        return _err("仅 WorkBuddy 账号支持设备身份", 400)
    ident = {
        "xDeviceToken": str(body.get("xDeviceToken") or ""),
        "xDeviceTokenError": str(body.get("xDeviceTokenError") or ""),
        "qimei36": str(body.get("qimei36") or ""),
        "deviceId": str(body.get("deviceId") or ""),
        "capturedAt": int(body.get("capturedAt") or int(time.time() * 1000)),
        "source": str(body.get("source") or "official-client"),
    }
    if not any(ident[k] for k in ("xDeviceToken", "xDeviceTokenError", "qimei36", "deviceId")):
        return _err("至少填写一项设备身份字段", 400)
    acc["deviceIdentity"] = ident
    acc["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
    save_platform(data)
    saved = False
    hook = provider_hub.get("WorkBuddy") or {}
    fn = hook.get("save_device_identity")
    if callable(fn):
        try:
            saved = bool(fn(settings.cred_dir, str(acc.get("accountId") or ""), ident))
        except Exception as exc:
            _error_log.error("workbuddy_device_identity_save_failed", exc, account=account_id)
    return {"ok": True, "deviceIdentity": ident, "saved": saved}


@router.post("/api/platform/accounts/{account_id}/device/rotate")
@router.post("/v1/api/platform/accounts/{account_id}/device/rotate")
async def api_platform_account_device_rotate(account_id: str, request: Request):
    """轮换设备会话：重新生成 sessionSeed 与 sessionId，generation +1。"""
    _, err = _require_admin(request)
    if err:
        return err
    import secrets as _secrets
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    dev = dict(acc.get("device") or {})
    dev.pop("customSessionId", None)
    dev["sessionMode"] = "rotate"
    dev["sessionSeed"] = _secrets.token_hex(32)
    dev["generation"] = int(dev.get("generation") or 0) + 1
    if dev.get("mode") == "custom" and dev.get("customMachineId"):
        dev["machineId"] = dev["customMachineId"]
    else:
        derived = _derive_device_identity(str(acc.get("platform") or ""),
                                          str(acc.get("accountId") or acc.get("id") or ""),
                                          _device_salt(data), dev)
        dev["machineId"] = derived["machineId"]
    derived_id = _derive_device_identity(str(acc.get("platform") or ""),
                                         str(acc.get("accountId") or acc.get("id") or ""),
                                         _device_salt(data), dev)
    if str(acc.get("platform") or "").lower() == "trae":
        dev["sessionId"] = _numeric_device_id(
            f"trae-checkin\0{dev['machineId']}\0{acc.get('accountId') or ''}\0{dev.get('sessionSeed') or ''}")
    else:
        dev["sessionId"] = derived_id["sessionId"]
    acc["device"] = dev
    acc["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
    save_platform(data)
    return {"ok": True, "account": acc, "device": dev}


@router.delete("/api/platform/accounts/{account_id}")
@router.delete("/v1/api/platform/accounts/{account_id}")
async def api_platform_account_delete(account_id: str, request: Request):
    ident, err = _require_admin(request)
    if err:
        return err
    # 删除账号是不可恢复操作：必须输入当前登录账户的密码二次确认（前端弹窗收集后随 body 提交）。
    body = await _body(request)
    password = str((body or {}).get("password") or "")
    username = str((ident or {}).get("username") or "")
    if not password:
        return _err("删除账号需要输入当前账户登录密码", 400)
    try:
        from ..security import check_user_password
        pwd_ok = bool(username) and check_user_password(username, password)
    except Exception:
        pwd_ok = False
    if not pwd_ok:
        return _err("当前账户登录密码不正确", 403)
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    data["accounts"] = [a for a in data.get("accounts", []) if a is not acc]
    save_platform(data)
    return {"ok": True, "deleted": acc.get("id")}


@router.post("/api/platform/accounts/{account_id}/checkin")
@router.post("/v1/api/platform/accounts/{account_id}/checkin")
async def api_platform_account_checkin(account_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    return await _checkins.run_checkins(account_id)


@router.post("/api/platform/accounts/{account_id}/probe")
@router.post("/v1/api/platform/accounts/{account_id}/probe")
async def api_platform_account_probe(account_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    hook = provider_hub.get(acc.get("platform"))
    if hook and callable(hook.get("probe")):
        try:
            res = await hook["probe"](acc)
        except Exception as exc:
            res = {"ok": False, "status": "error", "error": str(exc)[:200]}
        healthy = bool(res.get("ok"))
        if healthy:
            acc.update({"healthy": True, "status": "active", "lastError": ""})
        else:
            acc.update({"healthy": False, "status": res.get("status") or "invalid"})
        save_platform(data)
        return {"ok": healthy, "accountId": acc.get("id"), "healthy": healthy,
                "status": acc.get("status"), "message": res.get("error") or ("账号可用" if healthy else "账号状态异常")}
    ok = acc.get("healthy") is True and acc.get("present") is not False
    return {"ok": ok, "accountId": acc.get("id"), "healthy": ok, "status": acc.get("status") or ("active" if ok else "invalid"),
            "message": acc.get("lastError") or ("账号可用" if ok else "账号状态异常")}


@router.post("/api/platform/accounts/probe")
@router.post("/v1/api/platform/accounts/probe")
async def api_platform_accounts_probe(request: Request):
    """一键检测全部账号（或 body.id 指定单个）：只读请求，不消耗积分。"""
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    single = str(body.get("id") or body.get("accountId") or "").strip()
    if single:
        acc = _find_account(data, single)
        if not acc:
            return _err("账号不存在", 404)
        res = await _account_probe.probe_account(acc)

        def _apply(d: dict) -> dict:
            row = None
            for r in d.get("accounts") or []:
                if str(r.get("id") or r.get("accountId") or "") == str(acc.get("id") or acc.get("accountId") or ""):
                    row = r
                    break
            if row is None:
                row = dict(acc)
                d.setdefault("accounts", []).append(row)
            return _account_probe.apply_probe(row, res, d)

        out = update_platform(_apply)
        out["account"] = acc.get("account")
        out["error"] = out.get("error") or ""
        return out
    targets = [a for a in (data.get("accounts") or []) if a.get("present") is not False]
    results = []
    sem = asyncio.Semaphore(4)

    async def one(acc: dict) -> dict:
        async with sem:
            r = await _account_probe.probe_account(acc)

        def _apply(d: dict) -> dict:
            row = None
            for x in d.get("accounts") or []:
                if str(x.get("id") or x.get("accountId") or "") == str(acc.get("id") or acc.get("accountId") or ""):
                    row = x
                    break
            if row is None:
                row = dict(acc)
                d.setdefault("accounts", []).append(row)
            return _account_probe.apply_probe(row, r, d)

        out = update_platform(_apply)
        out["account"] = acc.get("account")
        return out

    if targets:
        results = list(await asyncio.gather(*[one(a) for a in targets]))
    available = sum(1 for r in results if r.get("ok"))
    return {"ok": True, "total": len(results), "available": available,
            "unavailable": len(results) - available, "results": results,
            "accounts": _decorate_accounts(data.get("accounts") or [])}


@router.post("/api/platform/accounts/model-probe")
@router.post("/v1/api/platform/accounts/model-probe")
async def api_platform_accounts_model_probe(request: Request):
    """账号-模型巡检：先只读探测账号，再按到期时间恢复冻结记录。"""
    _, err = _require_admin(request)
    if err:
        return err
    return await _run_model_probe_once()


@router.post("/api/platform/accounts/{account_id}/reauthorize")
@router.post("/v1/api/platform/accounts/{account_id}/reauthorize")
async def api_platform_account_reauthorize(account_id: str, request: Request):
    """为已有账号重新发起授权登录：由供应商插件 login_start 钩子提供。"""
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    plat = str(acc.get("platform") or "").strip().lower()
    hook = provider_hub.get(plat)
    if hook and callable(hook.get("login_start")):
        # 「手机号 + 密码」类平台：重新验证也要用户重新输入密码，
        # 把表单参数并进账号行一起给插件（不传表单时保持原契约）。
        body = await _body(request)
        phone = str(body.get("phone") or "").strip()
        password = str(body.get("password") or "")
        if phone or password:
            payload = dict(acc)
            payload.update({"phone": phone, "password": password, "accountRow": acc})
            result = await hook["login_start"](payload)
        else:
            result = await hook["login_start"](acc)
    else:
        return _err(f"{acc.get('platform') or plat} 未提供浏览器授权登录，请使用手动导入 accessToken", 400)
    if result.get("ok"):
        result["platform"] = acc.get("platform")
        result["account"] = acc.get("account")
        result["accountId"] = acc.get("accountId")
    return _json(result, 200 if result.get("ok") else 400)


@router.post("/api/platform/accounts/refresh")
@router.post("/v1/api/platform/accounts/refresh")
async def api_platform_accounts_refresh_all(request: Request):
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    return await refresh_due_accounts(force=bool(body.get("force", True)))


@router.post("/api/platform/accounts/{account_id}/refresh")
@router.post("/v1/api/platform/accounts/{account_id}/refresh")
async def api_platform_account_refresh(account_id: str, request: Request):
    """立即续期该账号凭据（手动入口）；无 refreshToken 时返回 409 与明确原因。"""
    _, err = _require_admin(request)
    if err: return err
    data = get_platform()
    acc = _find_account(data, account_id)
    if not acc:
        return _err("账号不存在", 404)
    if acc.get("refreshRevoked") is True:
        return _err("refresh token 已被平台吊销，请点「重新授权」重新登录", 409)
    if acc.get("refreshable") is False:
        return _err("该账号没有 refreshToken（无法自动续期）；请重新导入带 refreshToken 的凭据或重新登录该平台", 409)
    hook = provider_hub.get(str(acc.get("platform") or ""))
    if not hook or not callable(hook.get("refresh")):
        return _err(f"{acc.get('platform') or ''} 暂不支持续期（插件未提供 refresh 钩子）", 400)
    only = {str(acc.get("id") or ""), str(acc.get("accountId") or ""), str(acc.get("account") or "")}
    only.discard("")
    result = await refresh_due_accounts(force=True, only_accounts=only)
    rows = []
    for pid, detail in (result.get("details") or {}).items():
        rows.extend(detail.get("results") or [])
    label = str(acc.get("account") or "")
    plat = str(acc.get("platform") or "").lower()
    same_plat = [r for r in rows if str(r.get("platform") or "").lower() == plat]
    hit = next((r for r in same_plat if str(r.get("account") or "") == label), None) if label else None
    if hit is None and len(same_plat) == 1:
        hit = same_plat[0]
    if hit is None:
        return _err("续期结果中未找到该账号；该凭据可能不支持续期，请重新导入凭据", 400)
    hit = dict(hit)
    if hit.get("ok") is not True and not hit.get("error"):
        hit["error"] = "刷新失败"
    hit["accountState"] = next((a for a in (get_platform().get("accounts") or []) if str(a.get("id")) == str(acc.get("id"))), None)
    return hit


@router.get("/api/platform/accounts/keepalive")
@router.get("/v1/api/platform/accounts/keepalive")
async def api_accounts_keepalive_status(request: Request):
    """查询反代平台账号的保活状态（上次保活时间/结果/是否长期未用）。"""
    _, err = _require_admin(request)
    if err: return err
    from .. import keepalive as _ka
    data = get_platform()
    plat_set = _ka.keepalive_platforms()
    rows = []
    for a in data.get("accounts") or []:
        if str(a.get("platform") or "").lower() in plat_set:
            rows.append({"id": a.get("id"), "platform": a.get("platform"), "account": a.get("account"),
                         "keepalive": a.get("keepalive") or {}, "lastUsedAt": a.get("lastUsedAt"),
                         "idleMs": _ka.account_idle_ms(a)})
    return {"ok": True, "platforms": sorted(plat_set), "settings": _ka._enabled_settings(), "rows": rows}


@router.post("/api/platform/accounts/keepalive/run")
@router.post("/v1/api/platform/accounts/keepalive/run")
async def api_accounts_keepalive_run(request: Request):
    """立即执行一轮保活（`force` 忽略「长期未用」判断，对所有反代平台账号跑一次）。"""
    _, err = _require_admin(request)
    if err: return err
    body = await _body(request)
    from .. import keepalive as _ka
    return await _ka.run_keepalive(force=bool(body.get("force", False)))


@router.get("/api/platform/accounts/duplicates")
@router.get("/v1/api/platform/accounts/duplicates")
async def api_accounts_duplicates(request: Request):
    """检测同平台重复账号（只读），返回重复组明细。"""
    _, err = _require_admin(request)
    if err: return err
    groups = find_duplicate_accounts()
    return {"ok": True, "count": len(groups), "groups": groups}


@router.post("/api/platform/accounts/duplicates/merge")
@router.post("/v1/api/platform/accounts/duplicates/merge")
async def api_accounts_duplicates_merge(request: Request):
    """合并同平台重复账号：保留最健康/最早的一条，其余移除并合并配置。"""
    _, err = _require_admin(request)
    if err: return err
    return deduplicate_accounts()


@router.get("/api/logs/errors")
@router.get("/v1/api/logs/errors")
async def api_logs_errors(request: Request):
    """读取统一错误日志 DATA_DIR/logs/core/errors.log 或 logs/plugins/<id>/errors.log。"""
    _, err = _require_admin(request)
    if err: return err
    from .. import error_log as _el
    q = request.query_params
    scope = str(q.get("scope") or "core").strip().lower()
    pid = str(q.get("plugin_id") or "").strip()
    kind = str(q.get("kind") or "errors").strip()
    try:
        limit = max(1, min(2000, int(q.get("limit") or 100)))
    except Exception:
        limit = 100
    if scope == "plugin" or pid:
        if not pid:
            root = _el.logs_dir() / "plugins"
            items = []
            if root.is_dir():
                for d in sorted(root.iterdir()):
                    if d.is_dir():
                        items.extend(_el.read_recent(d.name, limit=limit, kind=kind))
            rows = sorted(items, key=lambda r: str(r.get("at") or ""), reverse=True)[:limit]
        else:
            rows = _el.read_recent(pid, limit=limit, kind=kind)
    else:
        rows = _el.read_recent(None, limit=limit, kind=kind)
    return {"ok": True, "dir": str(_el.logs_dir()), "scope": scope, "pluginId": pid, "rows": rows}


@router.get("/api/credentials")
@router.get("/v1/api/credentials")
async def api_credentials(request: Request):
    _, err = _require_admin(request)
    if err: return err
    return {"data": _decorate_accounts(get_platform().get("accounts") or [])}
