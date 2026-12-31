import asyncio
import json
import os
import sys
from urllib.parse import urlparse, parse_qs

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "plugins"))
from app import account_login as al
from app import provider_hub
from workbuddy_impl import login as wb_login, probe as wb_probe
from trae_impl import login as trae_login

provider_hub.register("workbuddy", {
    "platform": "WorkBuddy",
    "login_start": wb_login.start_workbuddy_login,
    "login_poll": wb_login.poll_workbuddy,
    "probe": wb_probe.probe_workbuddy,
})
provider_hub.register("trae", {
    "platform": "Trae",
    "login_start": trae_login.start_trae_login,
    "login_poll": trae_login.poll_trae,
    "login_submit_code": trae_login.submit_code,
})


def _clear():
    al.reset_sessions()


def test_trae_start_url_has_trae_params():
    _clear()
    r = asyncio.run(trae_login.start_trae_login())
    assert r["ok"] is True
    assert r["authMode"] == "code"
    q = parse_qs(urlparse(r["authUrl"]).query)
    assert q["auth_from"] == ["trae"]
    assert q["auth_type"] == ["code"]
    assert q["auth_callback_url"] == [trae_login._callback_url()]
    assert q["auth_callback_url"] == ["http://127.0.0.1:1/authorize"]
    assert q["code_challenge_method"] == ["S256"]
    assert q["loginScope"] == ["toc"]
    assert q["client_id"] == ["ono9krqynydwx5"]
    assert q["plugin_version"] == [trae_login.TRAE_PLUGIN_VERSION]
    assert q["auth_from"] and q["code_challenge"][0]


def test_trae_poll_requires_code_then_exchanges_token(monkeypatch):
    _clear()
    r = asyncio.run(trae_login.start_trae_login())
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
            return 200, {"Result": {"UserID": "1000000000000001", "ScreenName": "DemoUser"}}
        return 200, {}

    monkeypatch.setattr(al, "_request_json", fake_request)
    assert al.submit_login_code(lid, "abc12345XYZ")["ok"] is True
    done = asyncio.run(al.poll_login(lid))
    assert done["state"] == "done"
    acc = done["account"]
    assert acc["accessToken"] == "tok-1"
    assert acc["userId"] == "1000000000000001"
    assert acc["accountName"] == "DemoUser"
    exchange = [c for c in calls if "ExchangeToken" in c[1]][0]
    assert exchange[1].endswith("/trae/api/v3/oauth/ExchangeToken")
    body = exchange[2]["json"]
    assert body["DeviceInfo"]["PlatformCode"] == "IDE_PC"
    assert body["CodeVerifier"]


def test_workbuddy_start_and_poll(monkeypatch):
    _clear()

    async def fake_start(method, url, **kwargs):
        assert "auth/state" in url
        return 200, {"code": 0, "data": {"state": "st-1", "authUrl": "https://example.test/auth?state=st-1"}}

    monkeypatch.setattr(al, "_request_json", fake_start)
    r = asyncio.run(wb_login.start_workbuddy_login("cn"))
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
    r = asyncio.run(trae_login.start_trae_login())
    assert al.get_login(r["loginId"])["authMode"] == "code"
    assert al.cancel_login(r["loginId"])["ok"] is True
    assert al.get_login(r["loginId"]) is None
    assert asyncio.run(al.poll_login(r["loginId"]))["state"] == "error"


def test_provider_list_exposes_login_metadata():
    import importlib.util
    from pathlib import Path
    from app import api
    plugin_path = Path(__file__).resolve().parents[2] / "plugins" / "workbuddy" / "backend" / "plugin.py"
    spec = importlib.util.spec_from_file_location("wb_provider_list_test", plugin_path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    trae_path = Path(__file__).resolve().parents[2] / "plugins" / "trae" / "backend" / "plugin.py"
    spec2 = importlib.util.spec_from_file_location("trae_provider_list_test", trae_path)
    mod2 = importlib.util.module_from_spec(spec2)
    spec2.loader.exec_module(mod2)
    old_manifests = api.PLUGIN_RESULT.get("manifests")
    api.PLUGIN_RESULT["manifests"] = [mod.plugin, mod2.plugin]
    try:
        providers = {p["id"]: p for p in api._provider_list()}
    finally:
        api.PLUGIN_RESULT["manifests"] = old_manifests
    wb, tr = providers.get("workbuddy"), providers.get("trae")
    assert wb and tr
    assert "login" in wb["capabilities"] and "checkin" in wb["capabilities"]
    assert tr["ui"]["authCode"] is True and tr["ui"]["authCodeLabel"]
    assert wb["ui"]["region"] is True and wb["ui"]["authCode"] is False
    assert wb["color"] and wb["glyph"] and wb["checkinInfo"]


def test_probe_account_status_readonly(monkeypatch):
    import httpx
    from app import account_probe

    class FakeResp:
        status_code = 200
        def json(self):
            return {"code": 0}

    class FakeClient:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def post(self, url, **kw): return FakeResp()

    monkeypatch.setattr(account_probe.httpx, "AsyncClient", lambda **kw: FakeClient())
    monkeypatch.setattr(wb_probe.direct, "read_vault_document", lambda cred_dir, aid: {
        "doc": {"auth": {"accessToken": "t", "domain": "www.codebuddy.cn"}, "account": {"uid": "u1"}}})
    res = asyncio.run(account_probe.probe_account({"platform": "WorkBuddy", "accountId": "u1"}))
    assert res["ok"] is True and res["status"] == "active"


# ---- Trae 授权码解析：手机/浏览器授权完停在 127.0.0.1:1 回调地址，页面打不开但地址栏带 AuthCode ----
_SAMPLE_CALLBACK = ('http://127.0.0.1:1/authorize?isRedirect=true&scope=trae&authCodeInfo=%7B%22AuthCode%22%3A%22bKDSuvyO-'
                    'J8_GtnYtjywTMvHEO3YphoQ_C3FVLbJs74%22%2C%22ExpireAt%22%3A1798588643931%2C%22ExpireDuration%22%3A600000%7D'
                    '&loginTraceID=05072aa4-cb4f-47b6-845f-3e81e2dd22ba&host=https%3A%2F%2Fapi.trae.com.cn&userRegion=cn')


def test_extract_auth_code_from_mobile_callback_url():
    got = trae_login._extract_auth_code(_SAMPLE_CALLBACK)
    assert got["code"] == "bKDSuvyO-J8_GtnYtjywTMvHEO3YphoQ_C3FVLbJs74"
    assert got["traceId"] == "05072aa4-cb4f-47b6-845f-3e81e2dd22ba"
    assert got["host"] == "https://api.trae.com.cn"
    assert got["expireAt"] == 1798588643931


def test_extract_auth_code_shapes():
    # 裸授权码
    assert trae_login._extract_auth_code("bKDSuvyO-J8_GtnYtjywTMvHEO3YphoQ")["code"] == "bKDSuvyO-J8_GtnYtjywTMvHEO3YphoQ"
    # query 串（无 scheme）
    assert trae_login._extract_auth_code("authCodeInfo=%7B%22AuthCode%22%3A%22abc12345XYZ%22%7D")["code"] == "abc12345XYZ"
    # JSON
    assert trae_login._extract_auth_code('{"AuthCode":"json-code-99"}')["code"] == "json-code-99"
    assert trae_login._extract_auth_code("")["code"] == ""


def test_submit_code_accepts_callback_url_and_checks_trace():
    _clear()
    r = asyncio.run(trae_login.start_trae_login())
    lid = r["loginId"]
    sess = al._SESSIONS[lid]
    sess["traceId"] = "05072aa4-cb4f-47b6-845f-3e81e2dd22ba"
    res = trae_login.submit_code(sess, _SAMPLE_CALLBACK)
    assert res["ok"] is True
    assert sess["authCode"] == "bKDSuvyO-J8_GtnYtjywTMvHEO3YphoQ_C3FVLbJs74"
    assert sess["exchangeHost"] == "https://api.trae.com.cn"

    # trace 不匹配时拒绝，不能静默绑到别的会话
    sess2 = dict(sess); sess2["traceId"] = "another-trace"; sess2["authCode"] = ""
    bad = trae_login.submit_code(sess2, _SAMPLE_CALLBACK)
    assert bad["ok"] is False and "不属于当前这次登录" in bad["error"]


def test_login_sessions_survive_restart(monkeypatch, tmp_path):
    """授权会话要落盘：容器重启/重建后拿授权码还能继续换令牌。"""
    monkeypatch.setattr(al.settings, "data_dir", str(tmp_path))
    _clear()
    r = asyncio.run(trae_login.start_trae_login())
    lid = r["loginId"]
    assert (tmp_path / "login-sessions.json").exists()

    # 模拟进程重启：清空内存再重新 load
    al._SESSIONS.clear()
    al._load_sessions()
    assert lid in al._SESSIONS
    sess = al._SESSIONS[lid]
    assert sess["platform"] == "Trae" and sess["codeVerifier"]

    # 提交授权码仍可用（会话还在）
    res = trae_login.submit_code(sess, "bKDSuvyO-J8_GtnYtjywTMvHEO3YphoQ")
    assert res["ok"] is True and sess["authCode"]

    # 完成后会话不再落盘
    al._SESSIONS[lid]["done"] = True
    al._persist_sessions()
    raw = json.loads((tmp_path / "login-sessions.json").read_text())
    assert lid not in raw


def test_expired_session_not_restored(monkeypatch, tmp_path):
    monkeypatch.setattr(al.settings, "data_dir", str(tmp_path))
    _clear()
    r = asyncio.run(trae_login.start_trae_login())
    lid = r["loginId"]
    _clear_keep_file = None
    # 把文件里的 expiresAtMs 改到过去
    data = json.loads((tmp_path / "login-sessions.json").read_text())
    data[lid]["expiresAtMs"] = al._now_ms() - 1000
    (tmp_path / "login-sessions.json").write_text(json.dumps(data))
    al._SESSIONS.clear()
    al._load_sessions()
    assert lid not in al._SESSIONS


def test_trae_login_embeds_device_public_key_and_15digit_device_id():
    """新契约：授权时生成 EC P-256 设备密钥，ExchangeToken 的 DeviceInfo 必须带 DevicePublicKey。"""
    _clear()
    r = asyncio.run(trae_login.start_trae_login())
    sess = al._SESSIONS[r["loginId"]]
    assert "BEGIN PUBLIC KEY" in sess["devicePublicKey"]
    assert "BEGIN PRIVATE KEY" in sess["devicePrivateKey"]
    assert len(sess["machineId"]) == 64 and all(c in "0123456789abcdef" for c in sess["machineId"])
    # 设备身份来自 identity.resolve_trae_identity()（桌面 storage.json → CLI 身份），
    # 不再随机生成；桌面形态的 deviceId 是 16 位数字（或 CLI 的 crash-reporter-id）。
    assert sess["deviceId"] != "" and sess["machineId"] != ""
    from urllib.parse import parse_qs, urlsplit
    q = parse_qs(urlsplit(r["authUrl"]).query)
    assert q["device_id"][0] == sess["deviceId"] and q["x_device_id"][0] == sess["deviceId"]
    assert len(q["machine_id"][0]) == 64


def test_trae_poll_sends_device_public_key_in_deviceinfo(monkeypatch):
    _clear()
    r = asyncio.run(trae_login.start_trae_login())
    lid = r["loginId"]
    calls = []

    async def fake_request(method, url, **kwargs):
        calls.append((method, url, kwargs))
        if "ExchangeToken" in url:
            return 200, {"Result": {"Token": "tok", "RefreshToken": "ref", "TokenExpireAt": 1790000000000}}
        return 200, {"Result": {"UserID": "1", "ScreenName": "X"}}

    monkeypatch.setattr(al, "_request_json", fake_request)
    assert al.submit_login_code(lid, "abcdefgh12345678")["ok"] is True
    done = asyncio.run(al.poll_login(lid))
    assert done["state"] == "done"
    body = [c for c in calls if "ExchangeToken" in c[1]][0][2]["json"]
    di = body["DeviceInfo"]
    assert di["DevicePublicKey"].startswith("-----BEGIN PUBLIC KEY-----")
    assert di["PlatformCode"] == "IDE_PC" and di["OSInfo"] == "linux"
    assert "ClientSecret" not in body
    # 换来的账号要带设备密钥（persist_account 会落盘）
    assert "BEGIN PRIVATE KEY" in done["account"]["devicePrivateKey"]


def test_trae_callback_query_extracts_authcodeinfo_and_userinfo():
    """后台回调路由收到 Trae 的 query（authCodeInfo/loginTraceID/userInfo）能直接绑定会话。"""
    _clear()
    r = asyncio.run(trae_login.start_trae_login())
    lid = r["loginId"]
    sess = al._SESSIONS[lid]
    sess["traceId"] = "trace-abc"
    qp = {
        "isRedirect": "true", "scope": "trae",
        "authCodeInfo": json.dumps({"AuthCode": "abc12345XYZ-qq", "ExpireAt": 1}),
        "loginTraceID": "trace-abc",
        "host": "https://api.trae.com.cn",
        "userInfo": json.dumps({"ScreenName": "用户938253", "NonPlainTextMobile": "152******95",
                                "UIDFusionInfo": {"OldUID": "111", "NewUID": "222", "PlatformMigrated": True}}),
    }
    res = trae_login.accept_callback_query(qp)
    assert res["ok"] is True and sess["authCode"] == "abc12345XYZ-qq"
    assert sess["oldUserId"] == "111" and sess["maskedMobile"] == "152******95"
    assert sess["screenName"] == "用户938253"


def _trae_phone_sandbox(tmp_path, monkeypatch):
    from app import config as app_config
    data_dir = tmp_path / "data"
    ref = data_dir / "archive" / "reference"
    ref.mkdir(parents=True)
    (ref / "phone-map.json").write_text(json.dumps({"trae": {"1000000000000001": "13800138004"}}), encoding="utf-8")
    cred_dir = tmp_path / "credentials"; cred_dir.mkdir()
    data_file = tmp_path / "platform.json"
    old_row = {"id": "old-row-id", "platform": "Trae", "account": "DemoUser",
               "accountId": "1000000000000001", "present": True, "healthy": False, "status": "invalid"}
    data_file.write_text(json.dumps({"version": 2, "settings": {}, "accounts": [old_row]}), encoding="utf-8")
    (cred_dir / ".trae-auth.cn.json").write_text(json.dumps({"version": 1, "credentials": [
        {"userId": "1000000000000001", "accountName": "DemoUser", "accessToken": "old", "refreshToken": "r"}]}), encoding="utf-8")
    monkeypatch.setattr(app_config.settings, "data_dir", str(data_dir))
    monkeypatch.setattr(app_config.settings, "cred_dir", str(cred_dir))
    monkeypatch.setenv("PLATFORM_FILE", str(data_file))
    return data_file, cred_dir


def test_trae_identity_keys_include_phone_from_map(tmp_path, monkeypatch):
    _trae_phone_sandbox(tmp_path, monkeypatch)
    keys = trae_login.identity_keys({"accountId": "1000000000000001", "platform": "Trae"})
    assert "13800138004" in keys
    # 新 UID 不在表里，但脱敏号能反查到手机号
    assert trae_login.resolve_phone({"userId": "999", "maskedMobile": "138******04"}) == "13800138004"


def test_trae_persist_account_merges_by_old_uid_and_phone(tmp_path, monkeypatch):
    """UID 迁移后重新授权：复用旧账号行与旧凭据，不新增重复条目。"""
    data_file, cred_dir = _trae_phone_sandbox(tmp_path, monkeypatch)
    acc = {"userId": "1000000000000002", "oldUserId": "1000000000000001",
           "accountName": "DemoUser", "maskedMobile": "138******04",
           "accessToken": "newtok", "refreshToken": "newref", "expiresAtMs": 1799806353905,
           "devicePrivateKey": "PRIV", "devicePublicKey": "PUB", "deviceId": "100931908958420",
           "machineId": "m" * 64}
    res = trae_login.persist_account(acc)
    assert res["id"] == "old-row-id" and res["credentialPhone"] == "13800138004"
    data = json.loads(data_file.read_text(encoding="utf-8"))
    rows = [a for a in data["accounts"] if a["platform"] == "Trae"]
    assert len(rows) == 1 and rows[0]["id"] == "old-row-id"
    assert rows[0]["accountId"] == "1000000000000002"
    assert rows[0]["credentialPhone"] == "13800138004"
    pool = json.loads((cred_dir / ".trae-auth.cn.json").read_text(encoding="utf-8"))
    assert len(pool["credentials"]) == 1
    c = pool["credentials"][0]
    assert c["userId"] == "1000000000000002" and c["accessToken"] == "newtok" and c["devicePrivateKey"] == "PRIV"
