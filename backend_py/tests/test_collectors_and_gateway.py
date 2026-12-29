"""采集编排与外部网关模型发现测试。"""
import asyncio, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import collectors, provider_hub, api


def test_run_poll_once_writes_usage_and_balances(monkeypatch):
    calls = []

    class FakeDB:
        def executemany(self, sql, rows):
            calls.append(("many", sql, len(rows)))
        def execute(self, sql, args=None):
            calls.append(("one", sql, args))
            return 1

    monkeypatch.setattr(collectors, "db", FakeDB())

    async def collect_usage(days=30):
        return {"rows": [{"platform": "Fake", "account": "a", "accountId": "u", "ts": 1700000000, "date": "2026-12-29",
                          "hour": 10, "credit": 1.5, "model": "m", "session": "s", "cacheRead": 2, "inputTokens": 10}],
                "errors": ["u1 err"]}

    async def collect_balances():
        return {"balances": [{"platform": "Fake", "account": "a", "accountId": "u", "balance": 9, "nearestExpiryMs": None, "status": "ok"}],
                "expireLots": [{"platform": "Fake", "account": "a", "grantedAtMs": 1, "expireAtMs": 2, "amount": 9, "label": "包"}],
                "grantedLots": [{"platform": "Fake", "account": "a", "lotId": "lot1", "grantedAtMs": 1, "granted": 9, "label": "包"}],
                "errors": []}

    provider_hub.register("fake-collect", {"platform": "Fake", "collect_usage": collect_usage, "collect_balances": collect_balances})
    try:
        res = asyncio.run(collectors.run_poll_once())
        assert res["ok"] is True and res["rows"] == 1
        assert res["counts"]["balances"] == 1 and res["counts"]["expireLots"] == 1 and res["counts"]["grantedLots"] == 1
        assert "u1 err" in res["errors"]
        sqls = [c[1] for c in calls]
        assert any("credits_detail" in s for s in sqls)
        assert any("balances" in s for s in sqls)
        assert any("poll_log" in s for s in sqls)
    finally:
        provider_hub._HOOKS.pop("fake-collect", None)


def test_local_gateway_config_and_discovery(monkeypatch):
    monkeypatch.setenv("DSH_MODEL_GATEWAY_URL", "https://gw.example.test/")
    monkeypatch.setenv("DSH_MODEL_GATEWAY_KEY", "secret-key")
    cfg = api._local_gateway_config()
    assert cfg == {"url": "https://gw.example.test", "key": "secret-key", "configured": True}

    class FakeResp:
        status_code = 200
        def json(self):
            return {"data": [{"id": "m1"}, {"id": "m2"}, {"id": "m1"}]}

    class FakeClient:
        def __init__(self, *a, **kw): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url, **kw):
            assert url == "https://gw.example.test/v1/models"
            assert kw["headers"]["authorization"] == "Bearer secret-key"
            return FakeResp()

    import httpx
    monkeypatch.setattr(httpx, "AsyncClient", FakeClient)
    res = asyncio.run(api._discover_local_gateway_models())
    assert res["ok"] is True and res["models"] == ["m1", "m2"]


def test_run_poll_once_writes_balances_before_usage(monkeypatch):
    """MiniMax 余额差分依赖本轮 balances 已入库：必须先写 balances 再调 collect_usage。"""
    order = []
    seen = {"usage_saw_rows": None}

    class FakeDB:
        def executemany(self, sql, rows):
            if "balances" in sql:
                order.append("write_balances")
        def execute(self, sql, args=None):
            if "poll_log" in sql:
                order.append("poll_log")
                seen["poll_args"] = args
            return 1

    monkeypatch.setattr(collectors, "db", FakeDB())

    async def collect_balances():
        order.append("collect_balances")
        return {"balances": [{"platform": "MiniMax", "account": "a", "accountId": "u", "balance": 9,
                              "nearestExpiryMs": None, "status": "ok"}], "expireLots": [], "grantedLots": [], "errors": []}

    async def collect_usage(days=30):
        order.append("collect_usage")
        return {"rows": [{"platform": "MiniMax", "account": "a", "ts": 1, "date": "2026-12-29",
                          "hour": 1, "credit": 1.0}], "errors": []}

    provider_hub.register("minimax", {"platform": "MiniMax", "collect_usage": collect_usage,
                                       "collect_balances": collect_balances})
    try:
        res = asyncio.run(collectors.run_poll_once())
        assert order.index("write_balances") < order.index("collect_usage")
        assert res["counts"]["minimax"] == 1
        assert seen["poll_args"][5] == 1   # poll_log.mm_rows 真正取 counts['minimax']，不再写死 0
    finally:
        provider_hub._HOOKS.pop("minimax", None)
