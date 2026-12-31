"""平台设置、模型目录配置、自动模式、总览与注册路由。"""
from __future__ import annotations

from fastapi import APIRouter, Request
import time
from datetime import datetime, timedelta, timezone

from ..api_deps import _require_admin, _body, _err, _json, _role_of, _identify, _public_key
from ..config import settings
from ..platform_state import get_platform, save_platform, get_users, save_users, users_public, get_auth_settings
from ..gateway import auto_library, _auto_candidates as _auto_candidates_fn, _platform_tag
from ..db import db
from ..model_catalog import _platform_models, platform_catalog
from ..accounts import _decorate_accounts
from .. import provider_hub

router = APIRouter()


def _cst_date(ts: object) -> str:
    """UTC ISO 时间字符串（checkins 的 finishedAt/startedAt）→ 北京时区日期 YYYY-MM-DD。"""
    raw = str(ts or "").strip()
    if not raw:
        return ""
    try:
        return (datetime.strptime(raw[:19], "%Y-%m-%dT%H:%M:%S")
                .replace(tzinfo=timezone.utc)
                .astimezone(timezone(timedelta(hours=8))).strftime("%Y-%m-%d"))
    except ValueError:
        return raw[:10]


def _checkin_capable_platforms() -> set[str]:
    """支持签到的平台名集合（取插件注册表，不写死平台清单）。"""
    out: set[str] = set()
    for hook in provider_hub.all().values():
        if hook.get("checkin") and hook.get("platform"):
            out.add(str(hook["platform"]))
    return out


AUTO_MODE_META = [
    ("auto-free", "免费优先", "按用户自定义模型库顺序尝试，默认优先 0 倍率免费模型"),
    ("auto-speed", "速度优先", "按用户自定义模型库顺序尝试，默认优先低费率 Flash 模型"),
    ("auto-performance", "性能优先", "按用户自定义模型库顺序尝试，默认优先高倍率模型"),
]


@router.get("/api/platform/auto-modes")
@router.get("/v1/api/platform/auto-modes")
async def api_platform_auto_modes(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform()
    settings_map = data.get("settings") or {}
    library = auto_library(data)
    modes = []
    for mid, name, desc in AUTO_MODE_META:
        setting_key = {"auto-free": "autoModeFreeEnabled", "auto-speed": "autoModeSpeedEnabled", "auto-performance": "autoModePerformanceEnabled"}[mid]
        enabled = settings_map.get("autoModesEnabled", True) is not False and settings_map.get(setting_key, True) is not False
        cands = []
        for ent in _auto_candidates_fn(mid):
            cands.append({"id": f"{ent['id']}-{ent.get('tag') or _platform_tag(ent.get('platform'))}",
                          "catalogId": ent.get("id"), "platform": ent.get("platform")})
        modes.append({"id": mid, "mode": mid.split("-", 1)[1], "name": name, "description": desc, "enabled": enabled,
                      "library": library.get(mid, []), "candidates": [c["id"] for c in cands][:8],
                      "candidateDetails": cands, "candidateCount": len(cands)})
    return {"modes": modes, "library": library,
            "settings": {"autoModesEnabled": settings_map.get("autoModesEnabled", True) is not False,
                         "autoModeMaxAttempts": int(settings_map.get("autoModeMaxAttempts") or 8)}}


@router.put("/api/platform/auto-modes/library")
@router.put("/v1/api/platform/auto-modes/library")
async def api_platform_auto_modes_library(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    current = dict(auto_library(data))
    for mid in ("auto-free", "auto-speed", "auto-performance"):
        vals = body.get(mid)
        if isinstance(vals, str):
            vals = [x.strip() for x in vals.replace("\n", ",").split(",") if x.strip()]
        if isinstance(vals, list):
            cleaned, seen = [], set()
            for v in vals:
                v = str(v).strip()
                if v and v not in seen:
                    seen.add(v)
                    cleaned.append(v)
            current[mid] = cleaned
    data["autoModeLibrary"] = current
    save_platform(data)
    return {"ok": True, "library": current}


@router.get("/api/platform/auto-modes/available")
@router.get("/v1/api/platform/auto-modes/available")
async def api_platform_auto_modes_available(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    items = []
    for e in _platform_models():
        if not e.get("exposed"):
            continue
        for p, b in (e.get("bindings") or {}).items():
            if not isinstance(b, dict) or b.get("enabled", True) is False:
                continue
            tag = _platform_tag(p)
            rate = b.get("creditMultiplier")
            items.append({"id": f"{e.get('id')}-{tag}", "catalogId": e.get("id"), "name": e.get("name") or e.get("id"),
                          "platform": p, "rate": float(rate) if isinstance(rate, (int, float)) else None})
    return {"models": items}


@router.get("/api/platform/settings")
@router.get("/v1/api/platform/settings")
async def api_platform_settings_get(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    return get_platform().get("settings") or {}


@router.patch("/api/platform/settings")
@router.patch("/v1/api/platform/settings")
async def api_platform_settings_patch(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    from ..platform_state import get_platform as _gp, update_platform
    body = await _body(request)

    def _apply(data: dict) -> dict:
        # 原子读-改-写：走 save_platform(整份快照) 会被并发的其它写入方
        # （gateway 标号、探活写回等）用旧快照覆盖回来，改了等于没改。
        data.setdefault("settings", {}).update(body)
        return data["settings"]

    settings = update_platform(_apply)
    return {"ok": True, "settings": settings}


@router.get("/api/platform/models")
@router.get("/v1/api/platform/models")
async def api_platform_models(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    # 控制台「平台模型目录」读 entries + summary；models 保留给旧调用方（同一批条目）
    cat = platform_catalog()
    return {**cat, "models": cat.get("entries") or [],
            "upstreams": get_platform().get("upstreams") or []}


@router.patch("/api/platform/models/{model_id}")
@router.patch("/v1/api/platform/models/{model_id}")
async def api_platform_model_patch(model_id: str, request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    data = get_platform()
    models = data.get("models") or {}
    entries = models.get("entries") if isinstance(models, dict) else models
    if not isinstance(entries, list):
        return _err("模型目录为空", 404)
    for e in entries:
        if str(e.get("id")) == model_id:
            if "exposed" in body:
                e["exposed"] = bool(body["exposed"])
            if "customName" in body:
                e["customName"] = str(body["customName"] or "")
            if isinstance(body.get("bindings"), dict):
                for plat, patch in body["bindings"].items():
                    if isinstance(patch, dict):
                        e.setdefault("bindings", {}).setdefault(plat, {}).update(patch)
            if isinstance(body.get("rotation"), dict):
                e.setdefault("rotation", {}).update(body["rotation"])
            save_platform(data)
            return {"ok": True, "model": e}
    return _err("模型不存在", 404)


@router.post("/api/platform/models/bulk")
@router.post("/v1/api/platform/models/bulk")
async def api_platform_models_bulk(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    body = await _body(request)
    exposed = bool(body.get("exposed"))
    data = get_platform()
    models = data.get("models") or {}
    entries = models.get("entries") if isinstance(models, dict) else models
    if isinstance(entries, list):
        for e in entries:
            if isinstance(e, dict):
                e["exposed"] = exposed
        save_platform(data)
    return {"ok": True, "exposed": exposed}


@router.get("/api/platform/overview")
@router.get("/v1/api/platform/overview")
async def api_platform_overview(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    data = get_platform()
    accounts = [a for a in (data.get("accounts") or []) if a.get("present") is not False]
    decorated = _decorate_accounts(accounts, data)

    # 账号统计（旧版返回结构：前端 renderOverview 读 accounts.total/healthy/enabled/byPlatform）
    by_platform = {}
    for a in decorated:
        row = by_platform.setdefault(a.get("platform") or "未知", {"platform": a.get("platform") or "未知", "total": 0, "healthy": 0, "enabled": 0})
        row["total"] += 1
        if a.get("accountHealthy") is True:
            row["healthy"] += 1
        if a.get("enabled") is not False:
            row["enabled"] += 1
    now_ms = int(time.time() * 1000)
    expiring7d = sum(1 for a in accounts if 0 < int(a.get("expiresAtMs") or 0) - now_ms <= 7 * 86400000)
    expired = sum(1 for a in accounts if 0 < int(a.get("expiresAtMs") or 0) <= now_ms)

    # 今日签到统计（北京时区日期）
    day = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d")
    # checkins 的 finishedAt/startedAt 是 UTC ISO 字符串；直接 startswith(day) 只匹配
    # UTC 当天 00:00Z 之后的记录，等于把 CST 00:00–08:00 的签到漏掉。必须换算到 CST 再比日期。
    raw_today = [c for c in (data.get("checkins") or [])
                 if _cst_date(c.get("finishedAt") or c.get("startedAt")) == day]

    def _acct_key(c: dict) -> str:
        return f"{c.get('platform') or ''}|{c.get('accountId') or c.get('account') or ''}"

    # 归并键：优先「平台|账号名」。重新授权会换 accountId，同一天的两条记录其实属于
    # 同一个账号，只按 accountId 归并会把它们当成两个账号（积分重复或漏算）。
    def _merge_key(c: dict) -> str:
        plat = c.get("platform") or ""
        acct = str(c.get("account") or "")
        return f"{plat}|{acct}" if acct else _acct_key(c)

    # 只统计当前账号池里的账号：历史里可能还留着已删除账号的签到记录，
    # 不过滤会让「成功账号 + 失败账号」大于页面上的账号总数。
    # ⚠️ 池内任一标识（id / accountId / account）在同平台下命中即算池内。早先只收裸 id
    # 与裸 accountId、再拿 "platform|accountId" 去比，那个比较恒假，重新授权后换了
    # accountId 的账号当天那一笔会被整条丢掉，gainedToday 因此少算。
    pool_keys: set[tuple[str, str]] = set()
    for a in accounts:
        plat = str(a.get("platform") or "")
        for field in ("id", "accountId", "account"):
            val = str(a.get(field) or "")
            if val:
                pool_keys.add((plat, val))

    def _in_pool(c: dict) -> bool:
        plat = str(c.get("platform") or "")
        return ((plat, str(c.get("accountId") or "")) in pool_keys
                or (plat, str(c.get("account") or "")) in pool_keys)

    today_checkins = [c for c in raw_today if _in_pool(c)]
    ok_status = {"claimed", "success", "ok", "成功", "成功领取"}
    claimed_list = [c for c in today_checkins if c.get("ok") is True and str(c.get("status") or "").lower() in ok_status]
    already_list = [c for c in today_checkins if str(c.get("status") or "").lower() == "already"]
    failed_list = [c for c in today_checkins if c.get("ok") is not True and c.get("status") != "unsupported"]

    # 账号级状态：每个账号今天只有一个终态，互相不重叠。
    #   claimed —— 今天真的领到了积分
    #   already —— 今天签到时平台回「已经领过了」（本次无新增积分）
    #   failed  —— 今天签到失败
    # 「今日已签到账号」= claimed ∪ already，这是签到成功的真实含义；
    # already 是它的子集（一个账号今天先 claimed、后 already 属于正常重复请求），
    # 所以两者不能并排成两个互斥的分类列，否则会出现「已签 6 / 成功 8」这种读不通的数。
    claimed_accounts = {_merge_key(c) for c in claimed_list}
    already_accounts = {_merge_key(c) for c in already_list}
    success_accounts = claimed_accounts | already_accounts
    # 「仅今日已签过」：今天只有 already、没有 claimed 的账号（本次没加积分）。
    # 与 claimed 互斥，两者相加等于成功账号。
    already_only_accounts = already_accounts - claimed_accounts
    attempted_accounts = {_merge_key(c) for c in today_checkins}
    failed_accounts = attempted_accounts - success_accounts

    by_account = {}
    for c in claimed_list:
        k = _merge_key(c)
        by_account[k] = max(by_account.get(k) or 0, float(c.get("credit") or 0))
    by_platform_gain: dict[str, float] = {}
    for k, v in by_account.items():
        pf = k.split("|", 1)[0]
        by_platform_gain[pf] = round(by_platform_gain.get(pf, 0.0) + v, 2)

    # 分平台明细：今日获取积分 / 成功领取账号 / 仅已签过账号 / 今日已签到账号 / 失败账号
    def _pf(c: dict) -> str:
        return str(c.get("platform") or "")

    pstats: dict[str, dict] = {}

    def _prow(pf: str) -> dict:
        return pstats.setdefault(pf, {
            "platform": pf, "claimed": 0, "already": 0, "failed": 0,
            "claimedAccounts": 0, "alreadyOnlyAccounts": 0, "successAccounts": 0,
            "attemptedAccounts": 0, "failedAccounts": 0, "gained": 0.0,
        })

    for c in claimed_list:
        _prow(_pf(c))["claimed"] += 1
    for c in already_list:
        _prow(_pf(c))["already"] += 1
    for c in failed_list:
        _prow(_pf(c))["failed"] += 1
    _pf_claimed: dict[str, set] = {}
    for c in claimed_list:
        _pf_claimed.setdefault(_pf(c), set()).add(_merge_key(c))
    _pf_already: dict[str, set] = {}
    for c in already_list:
        _pf_already.setdefault(_pf(c), set()).add(_merge_key(c))
    _pf_attempted: dict[str, set] = {}
    for c in today_checkins:
        _pf_attempted.setdefault(_pf(c), set()).add(_merge_key(c))
    # 各平台「可签账号」总数：账号池里 enabled + present + 允许自动签到的账号。
    # 与「今日已签到 + 失败」对比，才能看出还有几个今天根本没签上。
    checkin_platforms = _checkin_capable_platforms()
    _pf_eligible: dict[str, set] = {}
    for a in accounts:
        if a.get("present") is False or a.get("enabled") is False:
            continue
        if (a.get("checkin") or {}).get("enabled") is False:
            continue
        pf = str(a.get("platform") or "")
        if pf not in checkin_platforms:
            continue
        _pf_eligible.setdefault(pf, set()).add(f"{pf}|{a.get('id') or ''}")
    for pf, row in pstats.items():
        ca = _pf_claimed.get(pf, set())
        aa = _pf_already.get(pf, set())
        sa = ca | aa
        at = _pf_attempted.get(pf, set())
        row["claimedAccounts"] = len(ca)
        row["alreadyOnlyAccounts"] = len(aa - ca)
        row["successAccounts"] = len(sa)
        row["attemptedAccounts"] = len(at)
        row["failedAccounts"] = len(at - sa)
        row["eligibleAccounts"] = len(_pf_eligible.get(pf, set()))
        row["pendingAccounts"] = len(_pf_eligible.get(pf, set()) - at)
        row["gained"] = round(float(by_platform_gain.get(pf, 0.0)), 2)
    # 池里有账号、但今天一条记录都没有的平台，也要出现在明细里（pending 才有意义）
    for pf, elig in _pf_eligible.items():
        if pf in pstats:
            continue
        row = _prow(pf)
        row["eligibleAccounts"] = len(elig)
        row["pendingAccounts"] = len(elig)
    platform_stats = sorted(pstats.values(), key=lambda x: (-float(x.get("gained") or 0), x["platform"]))

    # 24h 网关请求统计
    since = (datetime.now(timezone.utc) - timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    row24 = db.one("SELECT COUNT(*) AS count, SUM(CASE WHEN status < 400 THEN 1 ELSE 0 END) AS ok FROM requests WHERE created_at >= %s", (since,)) or {}
    cnt24 = int(row24.get("count") or 0)
    ok24 = int(row24.get("ok") or 0)
    upstreams = data.get("upstreams") or []

    return {"settings": data.get("settings") or {},
            "accounts": {"total": len(accounts),
                         "healthy": sum(1 for a in decorated if a.get("accountHealthy") is True),
                         "enabled": sum(1 for a in accounts if a.get("enabled") is not False),
                         "expiring7d": expiring7d,
                         "expired": expired,
                         "byPlatform": list(by_platform.values())},
            "checkins": {"today": len(today_checkins),
                         "attemptedAccounts": len(attempted_accounts),
                         "claimed": len(claimed_list),
                         "already": len(already_list),
                         "failed": len(failed_list),
                         "claimedAccounts": len(claimed_accounts),
                         "alreadyOnlyAccounts": len(already_only_accounts),
                         "successAccounts": len(success_accounts),
                         "failedAccounts": len(failed_accounts),
                         "gainedToday": round(sum(by_account.values()), 2),
                         "gainByPlatform": by_platform_gain,
                         "platformStats": platform_stats},
            "gateway": {"requests24h": cnt24,
                        "successRate": round(ok24 / cnt24 * 1000) / 10 if cnt24 else 100,
                        "activeUpstreams": sum(1 for u in upstreams if u.get("enabled") is not False and u.get("status") == "healthy"),
                        "upstreams": upstreams,
                        "requests": db.query("SELECT id, key_id, provider, model, status, latency_ms, input_tokens, output_tokens, owner, error, created_at FROM requests ORDER BY id DESC LIMIT 8")},
            "upstreams": upstreams,
            "virtualKeys": [_public_key(k) for k in (data.get("virtualKeys") or [])],
            "recentCheckins": (data.get("checkins") or [])[:20],
            "syncErrors": data.get("syncErrors") or []}


@router.post("/api/register")
@router.post("/v1/api/register")
async def api_register(request: Request):
    body = await _body(request)
    st = get_auth_settings()
    if not st.get("registrationEnabled"):
        return _err("自助注册未开启", 403)
    name = str(body.get("user") or body.get("name") or "").strip()
    password = str(body.get("pass") or body.get("password") or "")
    if not name or len(password) < 8:
        return _err("用户名必填，密码至少 8 位", 400)
    users = get_users()
    if name in users:
        return _err("用户名已存在", 400)
    from ..security import AuthService
    try:
        AuthService().seed_user(name, password, role="user", allowWebLogin=True)
    except Exception:
        pass
    return {"ok": True, "user": users_public()[0] if users_public() else {"name": name}}
