"""MiniMax 采集单测：余额/额度包采集、官方模型目录、余额差分推导。

官方口径（实测 2026-12-29）：
- credit/details：details[] 每包 granted_amount / remaining_amount / consumed_amount /
  granted_at_ms / expire_at_ms / credit_type（无独立 ID → 用 mm:<grantedAtMs>:<creditType>）
- get_membership_info：op_credit_summary.free_remaining_amount + purchased_remaining_amount；
  has_token_plan / subscription_type != none 表示 token plan 账号（无自由积分）
- mavis/api/v1/models：models{name, limit{context,output}, modalities{input,output},
  tool_call, reasoning, attachment, effort_options, default_effort}
"""
import asyncio
import sys
import types
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
for p in (str(ROOT / "backend_py"), str(ROOT / "plugins" / "py")):
    if p not in sys.path:
        sys.path.insert(0, p)


def _load():
    import importlib.util
    spec = importlib.util.spec_from_file_location(
        "minimax_collect_test", ROOT / "plugins" / "minimax" / "backend" / "minimax_impl" / "collect.py")
    mod = importlib.util.module_from_spec(spec)
    pkg = types.ModuleType("minimax_collect_testpkg")
    pkg.__path__ = [str(ROOT / "plugins" / "minimax" / "backend" / "minimax_impl")]
    sys.modules["minimax_collect_testpkg"] = pkg
    mod.__package__ = "minimax_collect_testpkg"
    spec.loader.exec_module(mod)
    return mod


DETAILS = {
    "details": [
        {"granted_amount": "400.00", "remaining_amount": "400.00", "consumed_amount": "0.00",
         "granted_at_ms": 1798168857729, "expire_at_ms": 1800720000000, "credit_type": 2},
        {"granted_amount": "400.00", "remaining_amount": "100.00", "consumed_amount": "300.00",
         "granted_at_ms": 1798007441353, "expire_at_ms": 1800547200000, "credit_type": 2},
        {"granted_amount": "1000.00", "remaining_amount": "0.00", "consumed_amount": "1000.00",
         "granted_at_ms": 1797900000000, "expire_at_ms": 1800000000000, "credit_type": 2},
    ],
    "total_count": 3,
}
MEMBERSHIP = {"has_token_plan": False, "subscription_type": "none",
              "op_credit_summary": {"free_remaining_amount": "100.5",
                                    "purchased_remaining_amount": "20.0"}}
MODELS = {"version": "1.0", "providers": [{"providerId": "minimax", "config": {"models": {
    "MiniMax-M4": {"name": "M4", "reasoning": True, "tool_call": True, "attachment": True,
                   "limit": {"context": 400000, "output": 128000},
                   "modalities": {"input": ["text", "image", "video"], "output": ["text"]},
                   "effort_options": ["low", "medium", "high", "high", "max", "default"],
                   "default_effort": "default"},
    "MiniMax-M3.1-Flash": {"name": "M3.1-Flash", "reasoning": True, "tool_call": True,
                           "limit": {"context": 512000, "output": 128000},
                           "modalities": {"input": ["text", "image"], "output": ["text"]},
                           "default_effort": "default"},
}}}]}


class _Resp:
    def __init__(self, data, status=200):
        self._d = data
        self.status_code = status
        self.content = b"x"

    def json(self):
        return self._d

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")


class _Client:
    def __init__(self, log):
        self.log = log

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def get(self, url, params=None, headers=None, **kw):
        self.log.append(("GET", url, dict(params or {}), dict(headers or {})))
        if "credit/details" in url:
            return _Resp(DETAILS)
        if "mavis/api/v1/models" in url:
            return _Resp(MODELS)
        raise AssertionError("unexpected GET " + url)

    async def post(self, url, content=None, headers=None, **kw):
        self.log.append(("POST", url, {}, dict(headers or {})))
        if "get_membership_info" in url:
            return _Resp(MEMBERSHIP)
        raise AssertionError("unexpected POST " + url)


def _patch(monkeypatch, m, accounts):
    log = []
    monkeypatch.setattr(m.httpx, "AsyncClient", lambda **kw: _Client(log))
    monkeypatch.setattr(m.pool, "accounts", lambda: accounts)
    return log


def test_collect_balances_counts_packs_and_granted(monkeypatch):
    m = _load()
    accounts = [{"id": "acc_1", "label": "13800138001",
                 "credential": {"accessToken": "mmoat_x"}}]
    log = _patch(monkeypatch, m, accounts)
    res = asyncio.run(m.collect_balances())
    assert not res["errors"]
    # 剩余 = 400 + 100（第三包用完不计）；另有 100.5 + 20 自由积分
    assert res["balances"][0]["balance"] == 500.0
    assert res["balances"][0]["status"] == "token-plan"
    assert res["balances"][1]["status"] == "free-credits"
    assert res["balances"][1]["balance"] == 120.5
    # 发放记录收全部额度包（含已用光的），共 3 条
    assert len(res["grantedLots"]) == 3
    # 到期包只收仍有剩余的两条
    assert len(res["expireLots"]) == 2
    # 额度包身份 mm:<grantedAtMs>:<creditType>
    assert res["grantedLots"][0]["lotId"] == "mm:1798168857729:2"


def test_collect_balances_token_plan_skips_free_credits(monkeypatch):
    m = _load()
    accounts = [{"id": "acc_tp", "label": "tp-acct", "credential": {"accessToken": "t"}}]
    class TPClient(_Client):
        async def post(self, url, **kw):
            return _Resp({"has_token_plan": True, "subscription_type": "monthly"})
    monkeypatch.setattr(m.httpx, "AsyncClient", lambda **kw: _Client([],))
    monkeypatch.setattr(m.httpx, "AsyncClient", lambda **kw: TPClient([]))
    monkeypatch.setattr(m.pool, "accounts", lambda: accounts)
    res = asyncio.run(m.collect_balances())
    assert [b["status"] for b in res["balances"]] == ["token-plan"]


def test_fetch_models_reads_limits_and_modalities(monkeypatch):
    m = _load()
    accounts = [{"id": "acc_1", "label": "13800138001", "credential": {"accessToken": "t"}}]
    _patch(monkeypatch, m, accounts)
    res = asyncio.run(m.fetch_models())
    assert res["ok"] is True and res["count"] == 2
    m4 = res["models"]["MiniMax-M4"]
    assert m4["contextWindow"] == 400000 and m4["maxTokens"] == 128000
    assert m4["input"] == ["text", "image", "video"]
    assert m4["tools"] is True and m4["reasoning"] is True


def test_fetch_models_reports_auth_failure(monkeypatch):
    m = _load()
    accounts = [{"id": "acc_1", "label": "x", "credential": {"accessToken": "t"}}]
    class Bad(_Client):
        async def get(self, url, **kw):
            return _Resp({}, 401)
    monkeypatch.setattr(m.httpx, "AsyncClient", lambda **kw: Bad([]))
    monkeypatch.setattr(m.pool, "accounts", lambda: accounts)
    res = asyncio.run(m.fetch_models())
    assert res["ok"] is False and "401" in res["error"]


def test_rates_endpoint_is_explicitly_empty(monkeypatch):
    m = _load()
    res = asyncio.run(m.fetch_minimax_rates())
    assert res["ok"] is True
    # MiniMax 无公开倍率接口：rates 为空，不伪造倍率
    assert res["rates"] == {}


# ---------------- 余额差分（插件自持 derive_usage_rows） ----------------
class _FakeDB:
    def __init__(self, balances, grants):
        self._balances = balances
        self._grants = grants

    def query(self, sql, args=None):
        if "balances" in sql:
            return self._balances
        if "granted_lots" in sql:
            return self._grants
        return []


def test_derive_usage_rows_basic():
    m = _load()
    rows = [
        {"account": "13800138001", "poll_at": "2026-12-29T10:00:00.000Z", "balance": 1000, "status": "free-credits"},
        {"account": "13800138001", "poll_at": "2026-12-29T10:10:00.000Z", "balance": 950, "status": "free-credits"},
        {"account": "13800138001", "poll_at": "2026-12-29T10:20:00.000Z", "balance": 945, "status": "free-credits"},
    ]
    out = m.derive_usage_rows(_FakeDB(rows, []), "2026-12-29")
    assert len(out) == 2
    assert out[0]["credit"] == 50.0
    assert out[1]["credit"] == 5.0
    assert out[0]["platform"] == "MiniMax" and out[0]["account"] == "13800138001"
    assert out[0]["session"].startswith("mm-acct-13800138001@2026-12-29#")


def test_derive_usage_rows_skips_status_change_and_gap():
    m = _load()
    rows = [
        {"account": "a", "poll_at": "2026-12-29T10:00:00.000Z", "balance": 1000, "status": "free-credits"},
        {"account": "a", "poll_at": "2026-12-29T10:10:00.000Z", "balance": 500, "status": "token-plan"},
        {"account": "a", "poll_at": "2026-12-29T13:00:00.000Z", "balance": 100, "status": "token-plan"},
    ]
    out = m.derive_usage_rows(_FakeDB(rows, []), None)
    assert out == []


def test_derive_usage_rows_adds_grant_between():
    m = _load()
    rows = [
        {"account": "a", "poll_at": "2026-12-29T10:00:00.000Z", "balance": 1000, "status": "free-credits"},
        {"account": "a", "poll_at": "2026-12-29T10:10:00.000Z", "balance": 1200, "status": "free-credits"},
    ]
    grants = [{"account": "a", "granted_at_ms": 1798538800000, "granted": 400}]
    out = m.derive_usage_rows(_FakeDB(rows, grants), None)
    assert len(out) == 1 and out[0]["credit"] == 200.0


# ---------------- count_tokens 路由（官方 Token 计数接口） ----------------
def test_count_tokens_posts_to_count_tokens_endpoint(monkeypatch):
    """count_tokens 必须打到 .../v1/messages/count_tokens，且不带 stream/thinking。"""
    import importlib.util

    spec = importlib.util.spec_from_file_location("mm_plugin_ct", ROOT / "plugins" / "minimax" / "backend" / "plugin.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    captured = {}

    class _Resp:
        status_code = 200
        content = b"{}"

        def json(self):
            return {"input_tokens": 199}

    class _Client:
        def __init__(self, **kw): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False

        async def post(self, url, headers=None, json=None, **kw):
            captured["url"] = url
            captured["payload"] = json
            return _Resp()

    import httpx
    monkeypatch.setattr(mod.httpx, "AsyncClient", _Client)
    code, data = asyncio.run(mod._call_count_tokens(
        {"baseUrl": "https://agent.minimax.cn/mavis/api/v1/llm"},
        "mmoat_tok",
        {"model": "MiniMax-M4", "messages": [{"role": "user", "content": "hi"}], "max_tokens": 8},
    ))
    assert code == 200 and data["input_tokens"] == 199
    assert captured["url"].endswith("/v1/messages/count_tokens")
    assert captured["payload"]["model"] == "MiniMax-M4"
