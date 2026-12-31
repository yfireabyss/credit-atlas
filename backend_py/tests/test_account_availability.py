"""账号可用/不可用列表测试：失败归类、账号+模型粒度、余额与免费模型、恢复。"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import availability as av
from app import gateway


def _setup(tmp_path, monkeypatch):
    p = tmp_path / "platform.json"
    p.write_text(json.dumps({"version": 2, "settings": {}, "accounts": [], "models": {"entries": []}}), encoding="utf-8")
    monkeypatch.setenv("PLATFORM_FILE", str(p))
    return p


def _acc(aid="a1", platform="workbuddy"):
    return {"id": aid, "platform": platform, "account": "acc-" + aid}


def test_classify_failure_distinguishes_401_429_balance_muted():
    assert av.classify_failure("HTTP 429 Too Many Requests") == "rate_limit"
    # 纯 4011（今日用量上限）仍是限流
    assert av.classify_failure('{"code":4011,"message":"操作过于频繁啦，请稍候再试。"}') == "rate_limit"
    # access_rejected [U002] 是端点级拒绝（实测由 user_input 超上游 256 KiB 触发），
    # 不能当限流：否则会把该模型在所有账号上一起冻结 30 分钟。
    assert av.classify_failure('{"code":4011,"message":"access_rejected [U002]"}') == "transient"
    assert av.classify_failure("HTTP 401 Unauthorized invalid token") == "auth"
    assert av.classify_failure("403 Forbidden") == "auth"
    assert av.classify_failure("402 insufficient_balance 额度不足") == "balance"
    assert av.classify_failure("账号已被禁言，重置于 2026-12-30 14:00:00 UTC+8") == "muted"
    assert av.classify_failure("upstream timeout") == "transient"


def test_quota_exhausted_429_is_balance_not_rate_limit():
    """账号整体没积分常被包在 429 里返回：必须先判成 balance，不能当模型级限流。"""
    msg = 'WorkBuddy HTTP 429 · {"error":{"data":{"code":14018,"msg":"额度已用尽，请访问以下链接，购买加量包以获取更多额度：https://www.codebuddy.cn/profile/usage "}}}'
    assert av.classify_failure(msg) == "balance"
    assert av.classify_failure("HTTP 429 您的使用量已超出频率限制，将在 19:22 重置") == "rate_limit"


def test_single_model_401_is_model_scope_not_account_invalid():
    """单个模型权限类 401：只把该模型标不可用，不得把整个账号弄成 invalid。"""
    msg = "HTTP 401 model access forbidden"
    assert av.classify_failure(msg) == "auth"
    assert av.auth_is_account_scope(msg) is False
    assert av.auth_is_account_scope("HTTP 401 Unauthorized invalid token") is True


def test_apisix_gateway_html_401_is_account_scope():
    """网关层 401 HTML（401 Authorization Required）是凭据级失效：整号失效，不只是单个模型。"""
    msg = "WorkBuddy HTTP 401 · <html><head><title>401 Authorization Required</title></head></html>"
    assert av.classify_failure(msg) == "auth"
    assert av.auth_is_account_scope(msg) is True
    st, text, code = gateway._public_upstream_error(msg)
    assert st == 503 and code == "upstream_auth_invalid" and "重新授权" in text


def test_balance_account_scope_blocks_paid_but_not_free():
    """整体没积分 → 账号级 balance：除免费模型外全部不可用；免费模型不受影响。"""
    data = {"accountAvailability": {}}
    a = _acc()
    key = av.make_key(a, None, "account")
    data["accountAvailability"][key] = {
        "platform": "workbuddy", "accountId": "a1", "modelKey": "*",
        "reason": "balance", "recoverAtMs": int(time.time() * 1000) + 60000,
    }
    assert av.blocked(data, a, "paid-a", is_free=False) is not None
    assert av.blocked(data, a, "paid-b", is_free=False) is not None  # 一次全部不可用
    assert av.blocked(data, a, "free-x", is_free=True) is None       # 免费模型照常


def test_free_success_does_not_clear_account_balance(tmp_path, monkeypatch):
    """免费模型成功不能把「整体没积分」的账号级记录清掉。"""
    _setup(tmp_path, monkeypatch)
    a = _acc()
    av.mark_unavailable(a, None, "balance", "额度已用尽", int(time.time() * 1000) + 60000, scope="account")
    av.clear_on_success(a, "free-model", is_free=True)
    assert av.blocked({"accountAvailability": av.availability_map()}, a, "paid-x", is_free=False) is not None
    av.clear_on_success(a, "paid-model", is_free=False)
    assert av.blocked({"accountAvailability": av.availability_map()}, a, "paid-x", is_free=False) is None


def test_probe_interval_capped_at_five_minutes():
    """可用/不可用列表刷新最多 5 分钟一轮（配太大也会被压回 5 分钟）。"""
    from app import account_probe as ap
    orig = ap.get_platform
    try:
        ap.get_platform = lambda: {"settings": {"modelProbeIntervalMs": 60 * 60 * 1000}}
        enabled, interval = ap._model_probe_settings()
        assert enabled and interval == 5 * 60 * 1000
        ap.get_platform = lambda: {"settings": {}}
        _, default_interval = ap._model_probe_settings()
        assert default_interval <= 5 * 60 * 1000
    finally:
        ap.get_platform = orig


def test_rate_limit_is_per_account_model(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    a = _acc()
    rec = av.mark_unavailable(a, "deepseek-v4", "rate_limit", "429", int(time.time() * 1000) + 60000)
    assert rec and rec["reason"] == "rate_limit"
    data = {"accountAvailability": av.availability_map()}
    assert av.blocked(data, a, "deepseek-v4") is not None
    assert av.blocked(data, a, "other-model") is None  # 同账号别的模型不受影响
    b = _acc("a2")
    assert av.blocked(data, b, "deepseek-v4") is None  # 同模型别的账号不受影响


def test_balance_does_not_block_free_model(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    a = _acc()
    av.mark_unavailable(a, "paid-model", "balance", "insufficient_balance", int(time.time() * 1000) + 60000)
    data = {"accountAvailability": av.availability_map()}
    assert av.blocked(data, a, "paid-model", is_free=False) is not None
    assert av.blocked(data, a, "paid-model", is_free=True) is None


def test_auth_account_scope_blocks_all_models_until_probe_ok(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    a = _acc()
    av.mark_unavailable(a, None, "auth", "invalid access token", 0, scope="account")
    data = {"accountAvailability": av.availability_map()}
    assert av.blocked(data, a, "m1") is not None
    assert av.blocked(data, a, "m2") is not None
    removed = av.on_probe_ok(a)
    assert removed >= 1
    data2 = {"accountAvailability": av.availability_map()}
    assert av.blocked(data2, a, "m1") is None


def test_clear_on_success_recovers_model_record(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    a = _acc()
    av.mark_unavailable(a, "m1", "rate_limit", "429", int(time.time() * 1000) + 60000)
    assert av.blocked({"accountAvailability": av.availability_map()}, a, "m1") is not None
    av.clear_on_success(a, "m1")
    assert av.blocked({"accountAvailability": av.availability_map()}, a, "m1") is None


def test_gateway_prefers_available_account(monkeypatch):
    # 账号 a1 在 m1 上不可用，轮换必须跳过它选 a2
    from app.routers import gateway as gr  # noqa: F401
    store = {"settings": {"accountRotationStrategy": "priority"}, "accounts": [], "models": {"entries": []}}
    a1 = {"id": "a1", "platform": "workbuddy", "healthy": True, "priority": 1}
    a2 = {"id": "a2", "platform": "workbuddy", "healthy": True, "priority": 100}
    data = dict(store)
    data["accountAvailability"] = {
        "workbuddy:a1:m1": {"platform": "workbuddy", "accountId": "a1", "modelKey": "m1",
                            "reason": "rate_limit", "recoverAtMs": int(time.time() * 1000) + 60000}
    }
    monkeypatch.setattr(gateway, "get_platform", lambda: data)
    usable = [a for a in (a1, a2) if av.blocked(data, a, "m1") is None]
    out = gateway._order_accounts(usable, data, None)
    assert [a["id"] for a in out] == ["a2"]


def test_list_rows_exposes_unavailable(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    a = _acc()
    av.mark_unavailable(a, "m1", "rate_limit", "429", int(time.time() * 1000) + 60000)
    rows = av.list_rows()
    assert len(rows) == 1 and rows[0]["accountId"] == "a1" and rows[0]["modelKey"] == "m1"
    assert av.reset_all() == 1
    assert av.list_rows() == []


def test_model_scope_auth_record_expires(tmp_path, monkeypatch):
    """模型级 auth 记录带 recoverAtMs，到期后必须自动放行，不能永久封死该账号该模型。"""
    _setup(tmp_path, monkeypatch)
    a = _acc()
    past = int(time.time() * 1000) - 1000
    av.mark_unavailable(a, "hy4.1-flash", "auth", "HTTP 403 request illegal", past)
    data = {"accountAvailability": av.availability_map()}
    assert av.blocked(data, a, "hy4.1-flash") is None
    # 账号级 auth（recoverAtMs=0）仍然永久阻塞直到探测/重新授权
    av.mark_unavailable(a, None, "auth", "401 invalid token", 0, scope="account")
    data2 = {"accountAvailability": av.availability_map()}
    assert av.blocked(data2, a, "hy4.1-flash") is not None


def test_free_model_quota_exhausted_marks_only_that_model(tmp_path, monkeypatch):
    """免费模型额度用尽（14018）只能写该账号+该模型的限流记录，不能写账号级 balance。"""
    _setup(tmp_path, monkeypatch)
    a = _acc()
    entry = {"binding": {"creditMultiplier": 0}}
    msg = ('WorkBuddy HTTP 429 · {"error":{"data":{"code":14018,'
           '"msg":"额度已用尽，请访问以下链接，购买加量包以获取更多额度"}}}')
    gateway._note_unavailable(a, "hy4.1-flash", msg, entry)
    data = {"accountAvailability": av.availability_map()}
    # 该账号该免费模型被挡
    assert av.blocked(data, a, "hy4.1-flash", is_free=True) is not None
    # 账号级没有 balance 记录，同账号其它模型（尤其是收费模型）仍可用
    assert av.make_key(a, None, "account") not in data["accountAvailability"]
    assert av.blocked(data, a, "deepseek-v4.1-flash", is_free=False) is None
    # 同模型其它账号不受影响
    assert av.blocked(data, _acc("a2"), "hy4.1-flash", is_free=True) is None


def test_public_error_free_model_balance_is_free_quota_exhausted():
    msg = "WorkBuddy HTTP 429 · 额度已用尽，请购买加量包"
    st, text, code = gateway._public_upstream_error(msg, {"binding": {"creditMultiplier": 0}})
    assert st == 429 and code == "free_quota_exhausted" and "余额不足" not in text
    st2, _, code2 = gateway._public_upstream_error(msg, {"binding": {"creditMultiplier": 0.03}})
    assert st2 == 402 and code2 == "insufficient_balance"


def test_free_model_quota_exhausted_freezes_24h():
    """免费模型额度用尽：模型级冻结 24 小时（对齐免费窗口）。"""
    now = int(time.time() * 1000)
    msg = "WorkBuddy HTTP 429 · 额度已用尽，请购买加量包"
    until = gateway._free_quota_recover_ms(msg, now)
    assert until >= now + 23 * 3600 * 1000


def test_free_model_freeze_does_not_touch_other_models():
    """免费模型冻结只针对该账号该模型，同账号其它模型照常可用。"""
    a = _acc()
    aid = a["id"]
    data = {"accountModelFreeze": {
        f"{aid}\x00hy4.1-flash": {"accountId": aid, "platform": "workbuddy",
                                 "modelKey": "hy4.1-flash", "reason": "rate_limit",
                                 "frozenUntil": int(time.time() * 1000) + 3600000},
    }}
    assert gateway._model_frozen(data, a, "hy4.1-flash") is True
    assert gateway._model_frozen(data, a, "deepseek-v4.1-flash") is False


def test_free_model_all_accounts_exhausted_returns_free_quota_exhausted():
    """免费模型在所有候选账号上都额度用尽 → 429 free_quota_exhausted，不是「余额不足」也不是「账号失效」。"""
    now = int(time.time() * 1000)
    a = _acc()
    data = {"accountAvailability": {
        av.make_key(a, "hy4.1-flash"): {
            "platform": "workbuddy", "accountId": a["id"], "modelKey": "hy4.1-flash",
            "reason": "rate_limit", "recoverAtMs": now + 3600000,
        },
    }}
    assert av.blocked(data, a, "hy4.1-flash", is_free=True) is not None
    # 额度用尽文案 + 免费模型 → free_quota_exhausted；收费模型 → insufficient_balance
    msg = "WorkBuddy HTTP 429 · 额度已用尽，请购买加量包"
    assert gateway._public_upstream_error(msg, {"binding": {"creditMultiplier": 0}})[2] == "free_quota_exhausted"
    assert gateway._public_upstream_error(msg, {"binding": {"creditMultiplier": 0.03}})[2] == "insufficient_balance"
    # 纯频率限制（不是额度用尽）仍报限流
    assert gateway._public_upstream_error("HTTP 429 频率限制",
                                           {"binding": {"creditMultiplier": 0}})[2] == "rate_limited"


# ── 健康度 vs 不可用清单：两回事 ───────────────────────────────────────────

def test_account_health_ignores_model_level_records(tmp_path, monkeypatch):
    """账号某个模型额度用尽/限流（模型级记录）不影响账号健康度。"""
    _setup(tmp_path, monkeypatch)
    from app import accounts as acc_mod
    a = {"id": "a1", "platform": "workbuddy", "account": "acc-a1", "healthy": True,
         "status": "active", "lastProbeAt": "2026-12-31T01:00:00.000Z"}
    data = {"accountAvailability": {
        av.make_key(a, "hy4.1-flash"): {
            "platform": "workbuddy", "accountId": "a1", "modelKey": "hy4.1-flash",
            "reason": "rate_limit", "recoverAtMs": int(time.time() * 1000) + 3600000,
        },
    }}
    h = acc_mod.account_health(a, data)
    assert h["state"] == "healthy" and h["healthy"] is True and h["usable"] is True


def test_account_health_marks_account_unhealthy_on_account_level_record(tmp_path, monkeypatch):
    """账号级封控（凭据失效 auth / 禁言）才让账号不健康。"""
    _setup(tmp_path, monkeypatch)
    from app import accounts as acc_mod
    a = {"id": "a1", "platform": "workbuddy", "account": "acc-a1", "healthy": True,
         "status": "active", "lastProbeAt": "2026-12-31T01:00:00.000Z"}
    av.mark_unavailable(a, None, "auth", "HTTP 401 Unauthorized invalid token", 0, scope="account")
    h = acc_mod.account_health(a, {"accountAvailability": av.availability_map()})
    assert h["state"] == "invalid" and h["healthy"] is False


def test_account_health_balance_is_not_unhealthy(tmp_path, monkeypatch):
    """积分用尽（balance）只进不可用清单，不是账号被上游封控：健康度仍为健康。"""
    _setup(tmp_path, monkeypatch)
    from app import accounts as acc_mod
    a = {"id": "a1", "platform": "minimax", "account": "acc-a1", "healthy": True,
         "status": "active", "lastProbeAt": "2026-12-31T01:00:00.000Z"}
    av.mark_unavailable(a, None, "balance", "insufficient balance (1008)", int(time.time() * 1000) + 3600000, scope="account")
    h = acc_mod.account_health(a, {"accountAvailability": av.availability_map()})
    assert h["healthy"] is True and h["state"] == "healthy"


def test_account_health_failure_cooldown_is_not_unhealthy(tmp_path, monkeypatch):
    """轮换失败阈值冷却是调度层让位，不是账号不健康。"""
    _setup(tmp_path, monkeypatch)
    from app import accounts as acc_mod
    a = {"id": "a1", "platform": "workbuddy", "account": "acc-a1", "healthy": True,
         "status": "active", "lastProbeAt": "2026-12-31T01:00:00.000Z",
         "cooldownUntil": int(time.time() * 1000) + 600000, "cooldownReason": "failure"}
    h = acc_mod.account_health(a, {"accountAvailability": {}})
    assert h["healthy"] is True and h["usable"] is False and h["state"] == "healthy"


def test_trae_paid_plan_402_is_model_gate_not_balance():
    """Trae 402「套餐不覆盖该模型」是模型级门禁，不是余额不足，不能把账号踢出轮换。"""
    msg = ('HTTP 402 · 402: {"message":"Trae requires a paid plan for this model; '
           'the current account\'s plan does not cover it · plan 5 · Trae code 1005"}')
    assert av.classify_failure(msg) == "model_gate"
    assert gateway._is_balance_error(msg) is False
    assert gateway._upstream_gate_code(msg) == 1005
    assert gateway._public_upstream_error(msg, {})[2] == "model_plan_required"


def test_model_gate_marks_only_account_model_scope(tmp_path, monkeypatch):
    """模型门禁只写「账号+该模型」的不可用记录，不写账号级。"""
    _setup(tmp_path, monkeypatch)
    a = _acc()
    msg = 'Trae agent-v3 流内错误：{"code": 1005, "message": "", "extra": "{\\"plan\\":5}"}'
    gateway._note_unavailable(a, "seed-code", msg, {"binding": {"creditMultiplier": 0}})
    data = {"accountAvailability": av.availability_map()}
    assert av.make_key(a, None, "account") not in data["accountAvailability"]
    assert av.blocked(data, a, "seed-code") is not None
    assert av.blocked(data, a, "other-model") is None


def test_free_model_quota_text_not_account_balance():
    """免费模型「额度已用尽」是模型级 rate_limit，不是账号级 balance。"""
    msg = ('WorkBuddy HTTP 429 · {"error":{"data":{"code":14018,'
           '"msg":"额度已用尽，请访问以下链接，购买加量包以获取更多额度"}}}')
    assert av.classify_failure(msg) == "balance"   # 14018 明确是账号积分用尽
    # 但只有「额度已用尽」没有 14018 的免费模型场景按 rate_limit（模型级）
    assert av.classify_failure("模型额度已用尽") == "rate_limit"


def test_model_level_failure_not_counted_for_account_rotation():
    """模型级失败（限流/免费额度/套餐门禁）不计入账号级连续失败，避免整账号被冷却。"""
    free_entry = {"binding": {"creditMultiplier": 0}}
    paid_entry = {"binding": {"creditMultiplier": 1}}
    assert gateway._failure_counts_for_account(
        'WorkBuddy HTTP 429 · {"error":{"data":{"code":14018,"msg":"额度已用尽"}}}', free_entry) is False
    assert gateway._failure_counts_for_account(
        'Trae agent-v3 流内错误：{"code": 1005, "message": ""}', free_entry) is False
    assert gateway._failure_counts_for_account("HTTP 429 Too Many Requests", paid_entry) is False
    assert gateway._failure_counts_for_account("模型「Hy4.1 flash」当前暂不可用：服务额度或资源暂时耗尽", paid_entry) is False
    # 账号级失败要计数
    assert gateway._failure_counts_for_account("WorkBuddy HTTP 401 · 401 Authorization Required", paid_entry) is True
    assert gateway._failure_counts_for_account("账号已被禁言", paid_entry) is True
    assert gateway._failure_counts_for_account(
        'MiniMax HTTP 402 · insufficient balance (1008)', paid_entry) is True


def test_all_candidates_frozen_still_reports_real_reason(monkeypatch):
    """全池该模型都被冻结时不能清空候选只报「无可轮换账号」503：
    免费模型应报 429 free_quota_exhausted（保留 rate_limit 归因）。"""
    now = int(time.time() * 1000)
    accs = [{"id": "a1", "platform": "workbuddy", "account": "acc-a1", "enabled": True, "healthy": True, "status": "active"}]
    data = {
        "accounts": accs,
        "settings": {"accountMaxConcurrency": 2, "relayMaxConcurrency": 4, "webUpstreamTimeoutMs": 5000},
        "accountAvailability": {
            av.make_key(accs[0], "m"): {"platform": "workbuddy", "accountId": "a1", "modelKey": "m",
                                        "reason": "rate_limit", "recoverAtMs": now + 3600000},
        },
        "accountModelFreeze": {
            "a1\x00m": {"accountId": "a1", "platform": "workbuddy", "modelKey": "m",
                        "reason": "rate_limit", "frozenUntil": now + 3600000},
        },
    }
    monkeypatch.setattr(gateway, "get_platform", lambda: data)
    monkeypatch.setattr(gateway, "log_request", lambda *a, **k: None)
    hook = {"platform": "WorkBuddy", "stream_attempt": lambda *a: None, "complete_attempt": None,
            "prepare_account": lambda acc: acc["id"]}
    entry = {"id": "m", "platform": "workbuddy", "upstreamModel": "m", "binding": {"creditMultiplier": 0}}
    import asyncio
    try:
        asyncio.run(gateway._relay_provider(None, {"id": "k"}, entry, "m",
                                            {"messages": [{"role": "user", "content": "hi"}]},
                                            "/v1/chat/completions", 0.0, hook))
        assert False
    except gateway.RelayError as exc:
        assert exc.status == 429 and exc.code == "free_quota_exhausted"
