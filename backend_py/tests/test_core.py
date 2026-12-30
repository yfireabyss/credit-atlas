import os, sys, time
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app.config import settings
from app.db import Database
from app import store, gateway

def test_settings_defaults():
    assert settings.port == 3100
    assert settings.mysql_host == "credit-atlas-mysql"
    assert "3100" in settings.public_base_url

def test_gateway_virtual_key_check(monkeypatch):
    monkeypatch.setattr(gateway.db, "one", lambda sql, args=None: None)
    assert gateway.verify_virtual_key("cp_test") is None
    assert gateway.verify_virtual_key("bad") is None

def test_store_monitor_snapshot(monkeypatch):
    monkeypatch.setattr(store.db, "query", lambda sql, args=None: [{"id": 1, "input_tokens": 10, "output_tokens": 5}])
    snap = store.monitor_snapshot()
    assert snap["callsPerMin"] == 1
    assert snap["inputTokensPerMin"] == 10


def test_model_item_defaults_vision_and_tools():
    from app import api
    # 绑定完全没有 input / tools → 默认识图 + 工具都可用
    item = api._model_item({"id": "m1", "name": "M1", "bindings": {"trae": {"modelId": "m1"}}}, "trae", "trae")
    assert item["input_modalities"] == ["text", "image"]
    assert item["capabilities"] == ["tools", "vision"]
    assert item["tools"] is True and item["supports_tools"] is True
    # 显式不含 image → 无 vision
    item2 = api._model_item({"id": "m2", "name": "M2", "bindings": {"trae": {"modelId": "m2", "input": ["text"]}}}, "trae", "trae")
    assert item2["capabilities"] == ["tools"]
    # 显式关闭工具 → 只有 vision
    item3 = api._model_item({"id": "m3", "name": "M3", "bindings": {"trae": {"modelId": "m3", "tools": False}}}, "trae", "trae")
    assert item3["capabilities"] == ["vision"]


def test_refresh_due_accounts_calls_plugin_hook(monkeypatch):
    import asyncio
    from app import api, provider_hub

    seen = {}

    async def fake_refresh(force=False, ahead_ms=None, account_ids=None):
        seen["force"] = force
        seen["ahead_ms"] = ahead_ms
        seen["account_ids"] = account_ids
        return [{"platform": "MiniMax", "account": "152****0795", "ok": True,
                 "expiresAtMs": 1, "rotated": True}]

    provider_hub.clear()
    provider_hub.register("minimax", {"platform": "MiniMax", "refresh": fake_refresh})
    store = {"settings": {"refreshAheadMs": 12 * 3600 * 1000}, "accounts": [
        {"id": "a1", "platform": "MiniMax", "account": "152****0795", "enabled": True,
         "refreshable": True, "expiresAtMs": int(time.time() * 1000) + 30 * 60 * 1000},
    ]}
    from app import refresh_scheduler as sched
    monkeypatch.setattr(sched, "get_platform", lambda: store)
    monkeypatch.setattr(sched, "save_platform", lambda d: None)
    try:
        r = asyncio.run(api.refresh_due_accounts(force=False))
        assert seen["force"] is False and "account_ids" in seen
        assert "152****0795" in seen["account_ids"]
        assert r["ok"] is True and r["platforms"]["minimax"]["refreshed"] == 1
        assert r["platforms"]["minimax"]["total"] == 1
    finally:
        provider_hub.clear()


def test_refresh_settings_defaults_enabled():
    from app import api
    s = api._refresh_settings()
    assert s["enabled"] is True and s["aheadMs"] == 12 * 3600 * 1000
    assert s["intervalMs"] >= 1000


def test_trae_refresh_marks_revoked_and_syncs(monkeypatch, tmp_path):
    import asyncio, json
    import importlib
    from app import api, provider_hub
    import sys
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))

    from trae_impl import refresh as trae_refresh

    cred_file = tmp_path / ".trae-auth.cn.json"
    cred_file.write_text(json.dumps({"credentials": [
        {"accessToken": "old", "refreshToken": "rt-old", "userId": "u1", "accountName": "用户A",
         "host": "https://api.trae.cn", "expiresAtMs": 1},
    ]}, ensure_ascii=False), encoding="utf-8")

    class _S:
        cred_dir = str(tmp_path)

    monkeypatch.setattr(trae_refresh.core("config"), "settings", _S())

    class _Resp:
        status_code = 200

        def json(self):
            return {"Result": {"Token": "new-tok", "RefreshToken": "rt-new", "TokenExpireAt": 9999999999999}}

    class _Client:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def post(self, *a, **k): return _Resp()

    monkeypatch.setattr(trae_refresh.httpx, "AsyncClient", lambda *a, **k: _Client())
    monkeypatch.setattr(trae_refresh, "_sync_platform_accounts", lambda *a, **k: None)
    rows = asyncio.run(trae_refresh.refresh_trae(force=True))
    assert rows and rows[0]["ok"] is True and rows[0]["rotated"] is True
    saved = json.loads(cred_file.read_text(encoding="utf-8"))
    assert saved["credentials"][0]["accessToken"] == "new-tok"
    assert saved["credentials"][0]["refreshToken"] == "rt-new"


def test_workbuddy_refresh_success(monkeypatch, tmp_path):
    import asyncio, json
    import sys
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
    from workbuddy_impl import refresh as wb_refresh

    d = tmp_path / "workbuddy-vault" / "cn"
    d.mkdir(parents=True)
    f = d / "u1.json"
    f.write_text(json.dumps({"accountId": "u1", "account": {"uid": "u1", "nickname": "测试号"},
                             "auth": {"accessToken": "old", "refreshToken": "rt", "expiresAt": 1,
                                      "domain": "www.codebuddy.cn"}}, ensure_ascii=False), encoding="utf-8")

    class _S:
        cred_dir = str(tmp_path)

    monkeypatch.setattr(wb_refresh.core("config"), "settings", _S())

    class _Resp:
        status_code = 200

        def json(self):
            return {"code": 0, "data": {"accessToken": "new", "refreshToken": "rt2", "expiresIn": 3600}}

    class _Client:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def post(self, *a, **k): return _Resp()

    monkeypatch.setattr(wb_refresh.httpx, "AsyncClient", lambda *a, **k: _Client())
    monkeypatch.setattr(wb_refresh, "_sync_platform_accounts", lambda *a, **k: None)
    rows = asyncio.run(wb_refresh.refresh_workbuddy(force=True))
    assert rows and rows[0]["ok"] is True
    saved = json.loads(f.read_text(encoding="utf-8"))
    assert saved["auth"]["accessToken"] == "new" and saved["auth"]["refreshToken"] == "rt2"


def test_model_item_supports_output_modalities_and_generation_caps():
    from app import api
    # TTS / 语音合成模型
    tts = api._model_item({"id": "m-tts", "name": "TTS", "bindings": {"x": {"modelId": "m-tts", "input": ["text"], "output": ["audio"]}}}, "x", "x")
    assert "text_to_speech" in tts["capabilities"] and tts["output_modalities"] == ["audio"]
    # 图像生成
    ig = api._model_item({"id": "m-img", "name": "IMG", "bindings": {"x": {"modelId": "m-img", "input": ["text"], "output": ["image"]}}}, "x", "x")
    assert "image_generation" in ig["capabilities"]
    # 视频生成
    vg = api._model_item({"id": "m-vid", "name": "VID", "bindings": {"x": {"modelId": "m-vid", "input": ["text", "image"], "output": ["video"]}}}, "x", "x")
    assert "video_generation" in vg["capabilities"] and "vision" in vg["capabilities"]
    # embedding
    em = api._model_item({"id": "m-embed", "name": "EMB", "bindings": {"x": {"modelId": "text-embedding-3"}}}, "x", "x")
    assert "embedding" in em["capabilities"]
    # 默认（未声明 output）→ 文本
    plain = api._model_item({"id": "m", "name": "M", "bindings": {"x": {"modelId": "m"}}}, "x", "x")
    assert plain["output_modalities"] == ["text"]


def test_refresh_due_accounts_serializes_concurrent_calls(monkeypatch):
    import asyncio
    from app import api, provider_hub

    active = 0
    peak = 0
    seen = []

    async def fake_refresh(force=False, ahead_ms=None):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0.05)
        active -= 1
        seen.append(force)
        return [{"platform": "MiniMax", "account": "a", "ok": True}]

    provider_hub.clear()
    provider_hub.register("minimax", {"platform": "MiniMax", "refresh": fake_refresh})
    from app import refresh_scheduler as sched
    monkeypatch.setattr(sched, "get_platform", lambda: {"settings": {"refreshAheadMs": 604800000}, "accounts": []})
    monkeypatch.setattr(sched, "save_platform", lambda d: None)
    sched._REFRESH_DUE_LOCK = None
    try:
        async def both():
            return await asyncio.gather(api.refresh_due_accounts(force=True), api.refresh_due_accounts(force=True))
        r1, r2 = asyncio.run(both())
        assert peak <= 1
        assert sum(1 for r in (r1, r2) if r.get("skipped")) == 1
    finally:
        provider_hub.clear()


def test_refresh_window_12h_or_ratio():
    from app import api
    # 总有效期 28 天 → 到期前 12h
    exp = 1800000000000
    assert api._refresh_window_ms(exp, exp - 28 * 86400000) == 12 * 3600 * 1000
    # 总有效期 6 小时 → 寿命的 25% = 1.5h（短寿命令牌不再压到 1h 窗口）
    assert api._refresh_window_ms(exp, exp - 6 * 3600 * 1000) == int(6 * 3600 * 1000 * 0.25)
    # 总有效期 12 小时（MiniMax access）→ 3h 窗口
    assert api._refresh_window_ms(exp, exp - 12 * 3600 * 1000) == 3 * 3600 * 1000
    # 极短寿命 → 窗口下限 30 分钟
    assert api._refresh_window_ms(exp, exp - 10 * 60 * 1000) == 30 * 60 * 1000


def test_core_decides_due_accounts_by_12h_or_1h():
    from app import api
    import time
    now = int(time.time() * 1000)
    day = 86400000
    h = 3600 * 1000
    data = {"accounts": [
        {"id": "a1", "platform": "WorkBuddy", "enabled": True, "present": True,
         "refreshable": True, "obtainedAtMs": now, "expiresAtMs": now + 28 * day},   # 28天有效期 → 12h窗口，未进入
        {"id": "a2", "platform": "WorkBuddy", "enabled": True, "present": True,
         "refreshable": True, "obtainedAtMs": now - 2 * h, "expiresAtMs": now + 6 * h}, # 8h有效期 → 1h窗口，未进入
        {"id": "a3", "platform": "WorkBuddy", "enabled": True, "present": True,
         "refreshable": True, "obtainedAtMs": now - 2 * h, "expiresAtMs": now + 0.5 * h}, # 进入1h窗口
        {"id": "a4", "platform": "WorkBuddy", "enabled": True, "present": True,
         "refreshable": True, "obtainedAtMs": now, "expiresAtMs": now + 13 * h},     # 13h有效期 → 12h窗口，未进入
        {"id": "a5", "platform": "WorkBuddy", "enabled": True, "present": True,
         "refreshable": True, "obtainedAtMs": now - 9 * h, "expiresAtMs": now + 11 * h}, # 20h有效期 → 12h窗口，进入
        {"id": "a6", "platform": "WorkBuddy", "enabled": True, "present": True,
         "refreshable": False, "expiresAtMs": now + 1000},                           # 不可续
    ]}
    due = api._due_account_ids(data, force=False)
    ids = due.get("workbuddy", set())
    assert "a3" in ids and "a5" in ids
    assert {"a1", "a2", "a4", "a6"}.isdisjoint(ids)
    all_due = api._due_account_ids(data, force=True).get("workbuddy", set())
    assert {"a1", "a2", "a3", "a4", "a5"}.issubset(all_due) and "a6" not in all_due


def test_grant_account_keys_resolves_uid_and_nickname(monkeypatch):
    from app import api
    store = {"accounts": [
        {"id": "wb-row-1", "platform": "WorkBuddy", "accountId": "47ab76f1-34a5-4686-9612-fc6f4642945a",
         "account": "186****9231"},
        {"id": "tr-row-1", "platform": "Trae", "accountId": "1000000000000003", "account": "测试用户001"},
    ]}
    from app import accounts as _accounts
    monkeypatch.setattr(_accounts, "get_platform", lambda: store)
    assert api._grant_account_keys({"uid": "47ab76f1-34a5-4686-9612-fc6f4642945a", "nickname": "186****9231"}, "WorkBuddy") == ["wb-row-1"]
    assert api._grant_account_keys({"userId": "1000000000000003", "accountName": "测试用户001"}, "Trae") == ["tr-row-1"]


def test_error_log_writes_unified_core_and_plugin_dirs(monkeypatch, tmp_path):
    from app import error_log, config
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path))
    rec = error_log.error("unit_test_error", RuntimeError("boom"), component="unit", origin="core", account="a1")
    assert rec["scope"] == "core" and rec["origin"] == "core"
    p = tmp_path / "logs" / "core" / "errors.log"
    assert p.exists() and "boom" in p.read_text(encoding="utf-8")
    rec2 = error_log.plugin_load_error("demo", "import", ValueError("bad"), traceback="tb")
    assert rec2["scope"] == "plugin" and rec2["pluginId"] == "demo"
    assert (tmp_path / "logs" / "plugins" / "demo" / "load-errors.log").exists()
    assert len(error_log.read_recent("demo", kind="load-errors")) == 1


def test_logs_errors_route_reads_unified_dir(monkeypatch, tmp_path):
    import asyncio
    from app import api, error_log, config
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path))
    from app.routers import accounts as accounts_router
    monkeypatch.setattr(accounts_router, "_require_admin", lambda request: ({"user": "admin"}, None))
    error_log.error("route_unit_err", RuntimeError("x"), component="unit", origin="core", account="a")

    class _Req:
        query_params = {"scope": "core", "limit": "10"}

    res = asyncio.run(api.api_logs_errors(_Req()))
    assert res["ok"] is True and len(res["rows"]) == 1 and res["rows"][0]["event"] == "route_unit_err"


def test_duplicate_account_detection_and_merge(monkeypatch):
    from app import api
    data = {"accounts": [
        {"id": "a1", "platform": "WorkBuddy", "account": "152****0795", "accountId": "04d37153-c6ac-44a0",
         "credentialPhone": "13800138002", "present": True, "enabled": True, "healthy": True, "status": "active",
         "createdAt": "2026-12-28T02:06:45.269Z"},
        {"id": "a2", "platform": "WorkBuddy", "account": "152****0795", "accountId": "04d37153-c6ac-44a0",
         "present": True, "enabled": True, "healthy": False, "status": "invalid",
         "createdAt": "2026-12-29T22:49:46.000Z"},
        {"id": "a3", "platform": "WorkBuddy", "account": "unknown", "accountId": "unknown",
         "present": False, "enabled": True},
    ]}
    from app import accounts as _accounts
    monkeypatch.setattr(_accounts, "get_platform", lambda: data)
    monkeypatch.setattr(_accounts, "save_platform", lambda d: None)
    groups = api.find_duplicate_accounts(data)
    assert len(groups) == 1 and groups[0]["count"] == 2
    res = api.deduplicate_accounts(data)
    assert len(res["removed"]) == 1 and res["removed"][0]["id"] == "a2"
    assert [a["id"] for a in data["accounts"]] == ["a1", "a3"]


def test_keepalive_scheduler_runs_only_idle_accounts(monkeypatch):
    import asyncio, time
    from app import keepalive, provider_hub

    data = {"settings": {"keepaliveEnabled": True, "keepaliveIntervalMs": 3600000, "keepaliveIdleMs": 3600000},
            "accounts": [
                {"id": "ds1", "platform": "DeepSeek web端", "account": "a", "present": True, "enabled": True},
                {"id": "ds2", "platform": "DeepSeek web端", "account": "b", "present": True, "enabled": True,
                 "keepalive": {"lastRunAt": "2099-01-01T00:00:00.000Z", "lastStatus": "active"}},
            ]}
    called = []

    async def ka(acc):
        called.append(acc["id"])
        return {"ok": True, "status": "active"}

    provider_hub.clear()
    provider_hub.register("deepseek-web", {"platform": "DeepSeek web端", "keepalive": ka})
    monkeypatch.setattr(keepalive, "get_platform", lambda: data)

    def _update(mutate):
        mutate(data)
        return None

    monkeypatch.setattr("app.platform_state.update_platform", _update)
    try:
        res = asyncio.run(keepalive.run_keepalive())
        assert called == ["ds1"], called
        assert res["checked"] == 1
        # force 忽略空闲判断
        called.clear()
        asyncio.run(keepalive.run_keepalive(force=True))
        assert set(called) == {"ds1", "ds2"}
    finally:
        provider_hub.clear()


def test_api_middleware_helpers_exported():
    """拆出 api_deps 后，中间件依赖名仍可用（曾漏 _cors_origin 导致全站 500）。"""
    from app import api, api_deps
    for name in ("_cors_origin", "_allowed_origins", "_set_cors", "_json", "_err", "_require_admin", "_body"):
        assert callable(getattr(api_deps, name)), name
    assert callable(api._set_cors)
    assert isinstance(api_deps._allowed_origins(), list)


def test_cache_store_core_and_plugin_dirs(monkeypatch, tmp_path):
    """统一缓存目录：core/ 与 plugins/<id>/ 分层，插件写不到别人目录。"""
    from app import cache_store, config
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path))
    core = cache_store.core_cache()
    assert core.write("demo", {"a": 1}) is True
    assert core.read("demo") == {"a": 1}
    p = cache_store.plugin_cache("workbuddy")
    assert p.write("state", {"x": 2}) is True
    assert p.read("state") == {"x": 2}
    assert "plugins/workbuddy" in str(p.dir())
    assert "plugins/workbuddy" in str(p.path("state"))
    assert core.read("nope", "d") == "d"
    assert p.delete("state") is True and p.read("state") is None


def test_data_paths_archive_resolve_and_migrate(monkeypatch, tmp_path):
    """归档：resolve 先归档再回退旧根路径；migrate 幂等搬运。"""
    import json
    from app import data_paths
    from app.config import settings as _settings
    monkeypatch.setattr(_settings, "data_dir", str(tmp_path))
    (tmp_path / "efficiency.json").write_text('{"a":1}', encoding="utf-8")
    (tmp_path / "tokens").mkdir()
    (tmp_path / "tokens" / "dev.json").write_text("{}", encoding="utf-8")
    # 迁移前 resolve 回退旧路径
    assert data_paths.resolve("efficiency.json") == tmp_path / "efficiency.json"
    r = data_paths.migrate()
    assert r["ok"] is True and any("efficiency" in m["from"] for m in r["moved"])
    assert data_paths.resolve("efficiency.json").is_file()
    assert (tmp_path / "archive" / "analysis" / "efficiency.json").exists()
    assert (tmp_path / "archive" / "hosts" / "tokens" / "dev.json").exists()
    assert data_paths.list_legacy_leftovers() == []
    # 幂等
    r2 = data_paths.migrate()
    assert r2["moved"] == []


def test_overview_checkins_use_cst_date_and_account_counts(monkeypatch):
    """今日签到按北京时间切日；成功账号 = claimed ∪ already 去重，失败按账号计。"""
    import asyncio
    from app.routers import platform_settings as ps_router
    monkeypatch.setattr(ps_router, "_require_admin", lambda request: ({"user": "admin"}, None))
    # 02:00Z = 10:00 CST 今天；23:30Z 昨天 = 07:30 CST 今天（属于今天）；15:00Z 昨天 = 23:00 CST 昨天
    data = {"accounts": [
                {"id": "1", "platform": "WorkBuddy", "account": "a", "present": True, "enabled": True},
                {"id": "2", "platform": "WorkBuddy", "account": "b", "present": True, "enabled": True},
                {"id": "3", "platform": "Trae", "account": "c", "present": True, "enabled": True},
            ], "settings": {}, "upstreams": [], "virtualKeys": [],
            "checkins": [
                {"platform": "WorkBuddy", "account": "a", "accountId": "1", "ok": True,
                 "status": "claimed", "credit": 100, "finishedAt": "2026-12-30T00:10:00.000Z"},
                {"platform": "WorkBuddy", "account": "a", "accountId": "1", "ok": True,
                 "status": "claimed", "credit": 100, "finishedAt": "2026-12-30T01:10:00.000Z"},
                {"platform": "WorkBuddy", "account": "b", "accountId": "2", "ok": True,
                 "status": "already", "finishedAt": "2026-12-29T16:30:00.000Z"},
                {"platform": "Trae", "account": "c", "accountId": "3", "ok": False,
                 "status": "invalid", "finishedAt": "2026-12-30T00:20:00.000Z"},
                {"platform": "Trae", "account": "c", "accountId": "3", "ok": False,
                 "status": "failed", "finishedAt": "2026-12-30T00:30:00.000Z"},
                {"platform": "Trae", "account": "d", "accountId": "4", "ok": False,
                 "status": "failed", "finishedAt": "2026-12-29T15:00:00.000Z"},
                # 已被删除的账号（不在 accounts 里）：不计入今日统计
                {"platform": "Trae", "account": "ghost", "accountId": "999", "ok": False,
                 "status": "failed", "finishedAt": "2026-12-30T00:40:00.000Z"},
            ]}
    monkeypatch.setattr(ps_router, "get_platform", lambda: data)
    monkeypatch.setattr(ps_router.db, "one", lambda sql, args=None: {"count": 0, "ok": 0})
    monkeypatch.setattr(ps_router.db, "query", lambda sql, args=None: [])
    import datetime
    fixed = datetime.datetime(2026, 12, 30, 2, 0, 0, tzinfo=datetime.timezone.utc)

    class _DT(datetime.datetime):
        @classmethod
        def now(cls, tz=None):
            return fixed if tz is None else fixed.astimezone(tz)

    monkeypatch.setattr(ps_router, "datetime", _DT)
    res = asyncio.run(ps_router.api_platform_overview(type("R", (), {})()))
    c = res["checkins"]
    assert c["today"] == 5, c
    assert c["claimed"] == 2 and c["already"] == 1 and c["failed"] == 2, c
    assert c["successAccounts"] == 2, c
    assert c["attemptedAccounts"] == 3, c
    assert c["failedAccounts"] == 1, c
    assert c["gainedToday"] == 100.0, c
    ps = {r["platform"]: r for r in c["platformStats"]}
    assert ps["WorkBuddy"]["gained"] == 100.0 and ps["WorkBuddy"]["claimedAccounts"] == 1, ps
    assert ps["WorkBuddy"]["alreadyOnlyAccounts"] == 1 and ps["WorkBuddy"]["successAccounts"] == 2, ps
    assert ps["Trae"]["failedAccounts"] == 1 and ps["Trae"]["gained"] == 0.0, ps
