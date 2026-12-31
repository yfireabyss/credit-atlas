"""Trae 账号只读探测（由供应商插件提供）。

使用 get_detail_param 只读接口验证凭据——它和对话所用的凭据同源，token 失效会返回 401/1001；
不能再用签到查询（/ug/checkin_credits/status）的 200 当“账号可用”依据，那个接口不校验
Cloud-IDE-JWT，会把已失效的账号当成健康账号。
"""
from __future__ import annotations
import hashlib, json, os, uuid
import httpx

from ._core import core

TRAE_APP_ID = "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8"
TRAE_VERSION = "3.4.38"
TRAE_VERSION_CODE = "20261124"
TRAE_CN_CHAT_BASE = "https://trae-api-cn.mchost.guru"
TRAE_SG_CHAT_BASE = "https://coresg-normal.trae.ai"


def _probe_headers(cred: dict) -> dict:
    uid = str(cred.get("userId") or "")
    token = str(cred.get("accessToken") or "")
    rid = str(uuid.uuid4())
    trace = rid.replace("-", "")[:32]
    from .identity import resolve_trae_identity, identity_headers
    _ident = resolve_trae_identity(str(cred.get("edition") or "cn"))
    _dev = identity_headers(_ident)
    return {
        "Authorization": f"Cloud-IDE-JWT {token}", "X-Ide-Token": token,
        "x-plugin-channel": "icube-ai", "User-Agent": f"Trae/{TRAE_VERSION}",
        "x-app-id": TRAE_APP_ID,
        **_dev,
        "x-device-type": "linux", "x-app-version": TRAE_VERSION, "x-ide-version": TRAE_VERSION,
        "x-app-version-code": TRAE_VERSION_CODE, "x-ide-version-code": TRAE_VERSION_CODE,
        "x-ide-version-type": "stable", "x-custom-trace-id": trace,
        "x-flow-traceparent": f"04-{trace}-{trace[:16]}-01", "request-traffic-type": "prod",
        "Content-Type": "application/json", "X-Cloudide-Token": token, "x-uid": uid,
        "x-request-id": rid, "x-trae-request-id": rid, "Accept": "application/json",
    }


async def probe_trae(acc: dict) -> dict:
    """只读探测：调用 get_detail_param（不消耗积分），按 401/1001 判定账号是否真的可用。"""
    path = os.path.join(core("config").settings.cred_dir, ".trae-auth.cn.json")
    try:
        pool = json.load(open(path, encoding="utf-8"))
    except Exception:
        return {"ok": False, "status": "invalid", "error": "缺少 Trae 凭据文件"}
    cred = next((c for c in (pool.get("credentials") or [])
                 if str(c.get("userId")) == str(acc.get("accountId"))), None)
    token = str((cred or {}).get("accessToken") or "")
    if not token:
        return {"ok": False, "status": "invalid", "error": "缺少 Trae accessToken"}
    host = str((cred or {}).get("host") or "").replace("https://", "").replace("http://", "")
    base = TRAE_SG_CHAT_BASE if host.endswith("trae.ai") else TRAE_CN_CHAT_BASE
    payload = {"function": "solo_agent", "config_names": None, "need_prompt": False,
               "current_config_info": None, "poly_prompt": True, "mode_type": None, "agent_type": None}
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            r = await client.post(base + "/api/ide/v1/get_detail_param",
                                  headers=_probe_headers(cred), json=payload)
    except Exception as exc:
        return {"ok": False, "status": "error", "error": f"探测失败：{str(exc)[:120]}"}
    if r.status_code in (401, 403):
        return {"ok": False, "status": "invalid", "error": f"鉴权失败 HTTP {r.status_code}，请重新登录"}
    if r.status_code >= 400:
        return {"ok": False, "status": "error", "error": f"状态查询失败 HTTP {r.status_code}"}
    try:
        j = r.json()
    except Exception:
        return {"ok": False, "status": "error", "error": "状态查询返回非 JSON"}
    if isinstance(j, dict) and j.get("code") not in (None, 0):
        msg = str(j.get("message") or "")
        if str(j.get("code")) == "1001":
            return {"ok": False, "status": "invalid", "error": "鉴权失败 code=1001，请重新登录"}
        return {"ok": False, "status": "error", "error": f"状态查询失败 code={j.get('code')} {msg[:60]}"}
    if not isinstance(j, dict) or not isinstance(j.get("config_info_list"), list):
        return {"ok": False, "status": "error", "error": "状态查询缺少模型目录，无法确认账号可用"}
    return {"ok": True, "status": "active", "error": ""}


async def probe_trae_model(acc: dict, model_id: str) -> dict:
    """模型级只读探测（不消耗积分）：看该账号的模型目录里是否还有这个模型。

    Trae 的 403 access_rejected 已按端点级拒绝处理（不再冻结账号），
    模型级不可用记录多是「模型不在该账号目录里」。用 get_detail_param 只读查询确认：
    - 目录里有该 config_name → 已恢复
    - 目录里没有 → 仍不可用（模型级 auth：套餐/权限不含该模型）
    """
    path = os.path.join(core("config").settings.cred_dir, ".trae-auth.cn.json")
    try:
        pool = json.load(open(path, encoding="utf-8"))
    except Exception:
        return {"ok": False, "reason": "auth", "error": "缺少 Trae 凭据文件"}
    cred = next((c for c in (pool.get("credentials") or [])
                 if str(c.get("userId")) == str(acc.get("accountId"))), None)
    token = str((cred or {}).get("accessToken") or "")
    if not token:
        return {"ok": False, "reason": "auth", "error": "缺少 Trae accessToken"}
    host = str((cred or {}).get("host") or "").replace("https://", "").replace("http://", "")
    base = TRAE_SG_CHAT_BASE if host.endswith("trae.ai") else TRAE_CN_CHAT_BASE
    payload = {"function": "solo_agent", "config_names": None, "need_prompt": False,
               "current_config_info": None, "poly_prompt": True, "mode_type": None, "agent_type": None}
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            r = await client.post(base + "/api/ide/v1/get_detail_param",
                                  headers=_probe_headers(cred), json=payload)
    except Exception as exc:
        return {"ok": False, "reason": "transient", "error": f"探测失败：{str(exc)[:120]}"}
    if r.status_code in (401, 403):
        return {"ok": False, "reason": "auth", "error": f"鉴权失败 HTTP {r.status_code}"}
    if r.status_code >= 400:
        return {"ok": False, "reason": "transient", "error": f"状态查询失败 HTTP {r.status_code}"}
    try:
        j = r.json()
    except Exception:
        return {"ok": False, "reason": "transient", "error": "状态查询返回非 JSON"}
    if isinstance(j, dict) and j.get("code") not in (None, 0):
        return {"ok": False, "reason": "transient",
                "error": f"状态查询失败 code={j.get('code')} {str(j.get('message') or '')[:60]}"}
    names = set()
    for row in (j.get("config_info_list") or []):
        if isinstance(row, dict) and row.get("config_name"):
            names.add(str(row["config_name"]).lower())
    want = str(model_id or "").strip().lower()
    if want in names:
        return {"ok": True, "reason": "", "error": ""}
    return {"ok": False, "reason": "auth", "error": f"该账号模型目录不含 {model_id}"}
