"""MiniMax 签到单测：按官方接口口径（timezone_id 必填、claim_result 判幂等、points 不叠加）。

官方接口（实测 2026-12-29）：
  GET  /minimax-cloud/api/v1/signin/status?timezone_id=Asia/Shanghai
  POST /minimax-cloud/api/v1/signin/claim?timezone_id=Asia/Shanghai   body {}
返回是信封结构，业务错误在 base_resp.status_code（HTTP 仍是 200）。
"""
import asyncio
import sys
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "plugins" / "py"))

import pytest


def _load():
    import importlib.util
    spec = importlib.util.spec_from_file_location(
        "minimax_checkin_test", ROOT / "plugins" / "py" / "minimax_impl" / "checkin.py")
    mod = importlib.util.module_from_spec(spec)
    pkg = types.ModuleType("minimax_impl_testpkg")
    pkg.__path__ = [str(ROOT / "plugins" / "py" / "minimax_impl")]
    sys.modules["minimax_impl_testpkg"] = pkg
    mod.__package__ = "minimax_impl_testpkg"
    spec.loader.exec_module(mod)
    return mod


class _Resp:
    def __init__(self, data, status=200):
        self._d = data
        self.status_code = status

    def json(self):
        return self._d


def _install(monkeypatch, m, status_payload, claim_payload):
    calls = []

    class FakeClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False

        async def get(self, url, params=None, headers=None, **kw):
            calls.append(("GET", url, dict(params or {})))
            return _Resp(status_payload)

        async def post(self, url, params=None, headers=None, content=None, **kw):
            calls.append(("POST", url, dict(params or {})))
            return _Resp(claim_payload)

    monkeypatch.setattr(m.httpx, "AsyncClient", lambda **kw: FakeClient())
    monkeypatch.setattr(m.pool, "access_token", lambda account_id="", label="": "mmoat_token")
    return calls


def _status(days):
    return {"data": {"scene": 4, "days": days}}


def _today(status_value, points=400):
    return [{"day_no": 1, "points": points, "status": status_value,
             "is_today": True, "bonus_points": 0}]


def test_checkin_requires_timezone_query(monkeypatch):
    m = _load()
    calls = _install(monkeypatch, m, _status(_today(3)), {})
    res = asyncio.run(m.checkin_minimax({"accountId": "acc_1", "account": "18653762913"}))
    assert res["ok"] is True and res["status"] == "already"
    get = [c for c in calls if c[0] == "GET"][0]
    # 不带 timezone_id 会得到 invalid timezone_id（且是 HTTP 200）
    assert get[2].get("timezone_id") == "Asia/Shanghai"
    # 已领过就不再发 claim
    assert not any(c[0] == "POST" for c in calls)


def test_checkin_claim_success_uses_points_not_sum(monkeypatch):
    m = _load()
    claim = {"data": {"claim_result": 1, "points": 800, "bonus_points": 400}}
    calls = _install(monkeypatch, m, _status(_today(2)), claim)
    res = asyncio.run(m.checkin_minimax({"accountId": "acc_1", "account": "18653762913"}))
    assert res["ok"] is True
    assert res["status"] == "claimed"
    # points 已含 bonus_points，不得相加
    assert res["credit"] == 800
    post = [c for c in calls if c[0] == "POST"][0]
    assert post[2].get("timezone_id") == "Asia/Shanghai"


def test_checkin_duplicate_claim_is_already(monkeypatch):
    m = _load()
    claim = {"data": {"claim_result": 2}}
    _install(monkeypatch, m, _status(_today(2)), claim)
    res = asyncio.run(m.checkin_minimax({"accountId": "acc_1", "account": "1"}))
    assert res["ok"] is True and res["status"] == "already"


def test_checkin_business_error_in_base_resp_is_failure(monkeypatch):
    m = _load()
    # HTTP 200 但业务错误（如 invalid timezone_id）→ 必须判失败
    bad = {"base_resp": {"status_code": 1406010011, "status_msg": "invalid timezone_id"}}
    _install(monkeypatch, m, bad, {})
    res = asyncio.run(m.checkin_minimax({"accountId": "acc_1", "account": "1"}))
    assert res["ok"] is False
    assert "invalid timezone_id" in res["message"]


def test_checkin_unknown_claim_result_is_not_reported_success(monkeypatch):
    m = _load()
    claim = {"data": {"claim_result": 9}}
    _install(monkeypatch, m, _status(_today(2)), claim)
    res = asyncio.run(m.checkin_minimax({"accountId": "acc_1", "account": "1"}))
    assert res["ok"] is False
    assert "claim_result" in res["message"]


def test_checkin_not_claimable_today(monkeypatch):
    m = _load()
    _install(monkeypatch, m, _status(_today(1)), {})
    res = asyncio.run(m.checkin_minimax({"accountId": "acc_1", "account": "1"}))
    assert res["ok"] is False
    assert "status=1" in res["message"]


@pytest.mark.parametrize("code", [401, 403])
def test_checkin_auth_failure_reports_http(monkeypatch, code):
    m = _load()
    _install(monkeypatch, m, {"error": "invalid token"}, {})
    # 直接把状态码改成 401/403：通过覆盖 _fetch_status
    async def fake_fetch(client, token, host):
        return code, {}
    monkeypatch.setattr(m, "_fetch_status", fake_fetch)
    res = asyncio.run(m.checkin_minimax({"accountId": "acc_1", "account": "1"}))
    assert res["ok"] is False
    assert f"HTTP {code}" in res["message"]
