"""Trae 签到测试：签到必须用基于 user_id 派生的设备号与完整客户端头（领取才不会被 9004 拒）。"""
import asyncio, importlib.util, json, sys, types
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "plugins" / "py"))


def _load():
    spec = importlib.util.spec_from_file_location("trae_checkin_test", ROOT / "plugins" / "py" / "trae_impl" / "checkin.py")
    mod = importlib.util.module_from_spec(spec)
    pkg = types.ModuleType("trae_impl_checkin_test"); pkg.__path__ = [str(ROOT / "plugins" / "py" / "trae_impl")]
    sys.modules["trae_impl_checkin_test"] = pkg
    mod.__package__ = "trae_impl_checkin_test"
    spec.loader.exec_module(mod)
    return mod


def test_checkin_device_id_is_stable_16_digits():
    """签到设备号：16 位数字，种子 = trae-checkin\0<安装 deviceId>\0<账号id>（DSH 原生同式）。"""
    m = _load()
    a = m.derive_checkin_device_id("1000000000000003")
    b = m.derive_checkin_device_id("1000000000000003")
    c = m.derive_checkin_device_id("14712217556919")
    assert a == b and len(a) == 16 and a.isdigit()
    assert a != c
    mid = m.derive_market_user_id("1000000000000003")
    assert len(mid) == 36 and mid[14] == "4"
    assert len(m.derive_session_id("1000000000000003")) == 64


def test_checkin_headers_use_solo_style_and_direct_does_not(monkeypatch):
    m = _load()
    h = m.build_checkin_headers("1000000000000003", "tok")
    assert h["X-Device-Id"] == m.derive_checkin_device_id("1000000000000003")
    assert h["Authorization"] == "Cloud-IDE-JWT tok"
    assert h["Package-Type"] == "stable_cn"
    assert h["User-Agent"].startswith("VSCode")


def test_checkin_claim_success_requires_status_confirm(monkeypatch, tmp_path):
    m = _load()
    calls = []
    responses = [
        {"checked_in": False, "enable": True, "credits": 50, "code": 0, "extra_credits": 100},
        {"code": 0, "message": "success"},
        {"checked_in": True, "enable": True, "credits": 50, "code": 0},
    ]
    class FakeResp:
        def __init__(self, data): self._d = data; self.is_success = True
        def json(self): return self._d
    class FakeClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def post(self, url, headers=None, content=None, timeout=None):
            calls.append((url, dict(headers or {})))
            return FakeResp(responses[len(calls) - 1])
    monkeypatch.setattr(m.httpx, "AsyncClient", lambda **kw: FakeClient())
    # 让 core("config") 返回带 cred_dir 的假 settings
    (tmp_path / ".trae-auth.cn.json").write_text('{"credentials": [{"userId": "1000000000000003", "accessToken": "tok", "host": "https://api.trae.cn"}]}', encoding="utf-8")
    fake_cfg = types.SimpleNamespace(settings=types.SimpleNamespace(cred_dir=str(tmp_path)))
    monkeypatch.setattr(m, "core", lambda name: fake_cfg)
    r = asyncio.run(m.checkin_trae({"accountId": "1000000000000003"}))
    assert r["ok"] is True and r["status"] == "claimed" and r["credit"] == 50.0
    assert len(calls) == 3
    assert calls[0][0].endswith("/checkin_credits/status")
    assert calls[1][0].endswith("/checkin_credits/claim")
    assert calls[1][1]["X-Device-Id"] == m.derive_checkin_device_id("1000000000000003", {"userId": "1000000000000003", "edition": "cn"})


def test_checkin_auth_code_not_reported_as_disabled(monkeypatch, tmp_path):
    m = _load()
    class FakeResp:
        is_success = True
        def json(self): return {"checked_in": False, "enable": False, "code": 1001, "message": "authenticate failed"}
    class FakeClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def post(self, *a, **k): return FakeResp()
    monkeypatch.setattr(m.httpx, "AsyncClient", lambda **kw: FakeClient())
    (tmp_path / ".trae-auth.cn.json").write_text('{"credentials": [{"userId": "1000000000000003", "accessToken": "tok", "host": "https://api.trae.cn"}]}', encoding="utf-8")
    fake_cfg = types.SimpleNamespace(settings=types.SimpleNamespace(cred_dir=str(tmp_path)))
    monkeypatch.setattr(m, "core", lambda name: fake_cfg)
    r = asyncio.run(m.checkin_trae({"accountId": "1000000000000003"}))
    assert r["ok"] is False and r["status"] == "invalid"


def test_checkin_9004_reports_code_not_silent(monkeypatch, tmp_path):
    m = _load()
    seq = [{"checked_in": False, "enable": True, "code": 0, "credits": 50}, {"code": 9004, "message": "bad params"}]
    class FakeResp:
        is_success = True
        def __init__(self, d): self._d = d
        def json(self): return self._d
    class FakeClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def post(self, *a, **k): return FakeResp(seq.pop(0))
    monkeypatch.setattr(m.httpx, "AsyncClient", lambda **kw: FakeClient())
    (tmp_path / ".trae-auth.cn.json").write_text('{"credentials": [{"userId": "1000000000000003", "accessToken": "tok", "host": "https://api.trae.cn"}]}', encoding="utf-8")
    fake_cfg = types.SimpleNamespace(settings=types.SimpleNamespace(cred_dir=str(tmp_path)))
    monkeypatch.setattr(m, "core", lambda name: fake_cfg)
    r = asyncio.run(m.checkin_trae({"accountId": "1000000000000003"}))
    assert r["ok"] is False and r.get("code") == 9004
