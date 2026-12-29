import asyncio
import os
import sys
from urllib.parse import urlparse, parse_qs

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import account_login as al


def _clear():
    al.reset_sessions()


def test_trae_start_url_has_traecli_params():
    _clear()
    r = asyncio.run(al.start_trae_login())
    assert r["ok"] is True
    assert r["authMode"] == "code"
    q = parse_qs(urlparse(r["authUrl"]).query)
    assert q["auth_from"] == ["traecli"]
    assert q["auth_type"] == ["code"]
    assert q["auth_callback_url"] == ["http://127.0.0.1:1/authorize"]
    assert q["code_challenge_method"] == ["S256"]
    assert q["loginScope"] == ["toc"]
    assert q["client_id"] == ["ono9krqynydwx5"]
    assert q["plugin_version"] == [al.TRAE_PLUGIN_VERSION]
    assert q["auth_from"] and q["code_challenge"][0]


def test_trae_poll_requires_code_then_exchanges_token(monkeypatch):
    _clear()
    r = asyncio.run(al.start_trae_login())
    lid = r["loginId"]
    pending = asyncio.run(al.poll_login(lid))
    assert pending["state"] == "pending"
    assert "授权码" in pending["pendingMessage"]

    calls = []

    async def fake_request(method, url, **kwargs):
        calls.append((method, url, kwargs))
        if "ExchangeToken" in url:
            return 200, {"Result": {"Token": "tok-1", "RefreshToken": "ref-1", "TokenExpireAt": 1790000000000}}
        if "GetUserInfo" in url:
            return 200, {"Result": {"UserID": "4056568110776816", "ScreenName": "Fireabyss"}}
        return 200, {}

    monkeypatch.setattr(al, "_request_json", fake_request)
    assert al.submit_login_code(lid, "abc12345XYZ")["ok"] is True
    done = asyncio.run(al.poll_login(lid))
    assert done["state"] == "done"
    acc = done["account"]
    assert acc["accessToken"] == "tok-1"
    assert acc["userId"] == "4056568110776816"
    assert acc["accountName"] == "Fireabyss"
    exchange = [c for c in calls if "ExchangeToken" in c[1]][0]
    assert exchange[1].endswith("/cloudide/api/v3/trae/oauth/ExchangeToken")
    body = exchange[2]["json"]
    assert body["DeviceInfo"]["PlatformCode"] == "TRAE_CLI"
    assert body["CodeVerifier"]


def test_workbuddy_start_and_poll(monkeypatch):
    _clear()

    async def fake_start(method, url, **kwargs):
        assert "auth/state" in url
        return 200, {"code": 0, "data": {"state": "st-1", "authUrl": "https://example.test/auth?state=st-1"}}

    monkeypatch.setattr(al, "_request_json", fake_start)
    r = asyncio.run(al.start_workbuddy_login("cn"))
    assert r["ok"] is True and r["authUrl"].startswith("https://example.test/auth")
    lid = r["loginId"]

    async def fake_poll(method, url, **kwargs):
        if "auth/token" in url:
            return 200, {"code": 0, "data": {"accessToken": "wb-tok", "refreshToken": "wb-ref", "expiresIn": 3600, "domain": "www.codebuddy.cn"}}
        if "/v2/plugin/account" in url:
            return 200, {"data": {"uid": "u-1", "nickname": "Tester"}}
        return 200, {}

    monkeypatch.setattr(al, "_request_json", fake_poll)
    done = asyncio.run(al.poll_login(lid))
    assert done["state"] == "done"
    assert done["account"]["uid"] == "u-1"
    assert done["account"]["nickname"] == "Tester"
    assert done["account"]["domain"] == "www.codebuddy.cn"


def test_login_expiry_and_cancel():
    _clear()
    r = asyncio.run(al.start_trae_login())
    assert al.get_login(r["loginId"])["authMode"] == "code"
    assert al.cancel_login(r["loginId"])["ok"] is True
    assert al.get_login(r["loginId"]) is None
    assert al.poll_login(r["loginId"])["state"] == "error"
