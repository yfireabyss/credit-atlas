"""WB 扫码登录（DSH oauth 流程）返回的账号信息与 vault 落盘格式，必须与 DSH 一致。

DSH（dsh-connect-workbuddy 5.40.3）：
- oauthStart：POST {base}/v2/plugin/auth/state?platform=workbuddy（body {}，header Content-Type+Accept）
- oauthPoll：GET {base}/v2/plugin/auth/token?state=...，code 0/200 且 data.accessToken 非空才算完成
- collectAccount：先 GET /v2/plugin/account，再回退 /v2/plugin/login/account；字段
  uid=profile.uid||jwt.sub，nickname/uin/enterpriseId 取自 profile（回退 jwt），
  expiresAtMs/refreshExpiresAtMs 兼容绝对时间(s/ms)与相对 TTL(s)，domain 取 tokenData.domain
- vault 文档：accountId = sha256("workbuddy\\0" + (uin ?? uid ?? nickname))[:24]，
  auth: accessToken, refreshToken, expiresAt, refreshExpiresAt, lastRefreshTime, domain
  account: uid, nickname, uin
"""
import asyncio
import hashlib
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins", "py"))
from workbuddy_impl import login as wb_login


def test_workbuddy_account_id_matches_dsh_hash():
    # DSH workbuddyAccountId 实跑值：uin 330101789375 → e5cb2c43e1d67ea949e5bbbd
    assert wb_login.workbuddy_account_id({"uin": "330101789375"}) == "e5cb2c43e1d67ea949e5bbbd"
    assert hashlib.sha256(b"workbuddy\x00330101789375").hexdigest()[:24] == "e5cb2c43e1d67ea949e5bbbd"


def test_poll_workbuddy_returns_dsh_fields(monkeypatch):
    calls = []

    async def fake_request(method, url, **kwargs):
        calls.append((method, url))
        if "auth/token" in url:
            return 200, {"code": 0, "data": {
                "accessToken": "tok-a", "refreshToken": "ref-a",
                "expiresAt": 1801122205, "refreshExpiresAt": 1801295004, "domain": "www.codebuddy.cn"}}
        if url.endswith("/v2/plugin/account"):
            return 200, {"data": {"uid": "u-1", "nickname": "路漫求索", "uin": "330101789375"}}
        return 200, {}

    monkeypatch.setattr(wb_login.core("account_login"), "_request_json", fake_request)
    session = {"base": "https://www.codebuddy.cn", "state": "st-1", "platform": "WorkBuddy"}
    out = asyncio.run(wb_login.poll_workbuddy(session))
    assert out["done"] is True
    acc = out["account"]
    assert acc["accessToken"] == "tok-a" and acc["refreshToken"] == "ref-a"
    assert acc["uid"] == "u-1" and acc["nickname"] == "路漫求索" and acc["uin"] == "330101789375"
    assert acc["expiresAtMs"] == 1801122205000
    assert acc["refreshExpiresAtMs"] == 1801295004000
    assert acc["domain"] == "www.codebuddy.cn"
    assert any("auth/token" in u for _, u in calls)


def test_poll_workbuddy_optional_fields_absent_when_missing(monkeypatch):
    async def fake_request(method, url, **kwargs):
        if "auth/token" in url:
            return 200, {"code": 0, "data": {"accessToken": "tok-b", "refreshToken": "ref-b", "domain": "www.codebuddy.cn"}}
        if url.endswith("/v2/plugin/account"):
            return 200, {"data": {"uid": "u-2", "nickname": "N"}}
        return 200, {}

    monkeypatch.setattr(wb_login.core("account_login"), "_request_json", fake_request)
    out = asyncio.run(wb_login.poll_workbuddy({"base": "https://www.codebuddy.cn", "state": "s"}))
    acc = out["account"]
    assert "uin" not in acc and "enterpriseId" not in acc and "refreshExpiresAtMs" not in acc
    assert acc["uid"] == "u-2"
