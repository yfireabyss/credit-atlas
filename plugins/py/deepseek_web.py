"""DeepSeek web 端供应商插件（Python 契约 v1）。

- 供应商声明（capabilities 含 provider）：出现在 /api/platform/providers 的平台下拉里；
- 状态路由 GET /api/plugins/deepseek-web：插件清单测试要求；
- 凭据：data/credentials/deepseek-web.json（读写由本插件 deepseek_web_impl/direct.py 提供）；
- 转发：向核心 provider_hub 注册 prepare_account / stream_attempt / complete_attempt 钩子，
  由 gateway._relay_provider 通用引擎负责账号轮换、并发槽位、冷却与日志。
"""
import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)


def _get(ctx, key, default=None):
    if isinstance(ctx, dict):
        return ctx.get(key, default)
    return getattr(ctx, key, default)


def on_load(ctx):
    register_route = _get(ctx, "register_route")

    from deepseek_web_impl import relay as relay_mod
    from deepseek_web_impl import login as login_mod

    def handler(request):
        try:
            try:
                creds = relay_mod.dsw.read_credentials()
            except Exception as exc:
                from deepseek_web_impl._core import core as _core
                _core("error_log").error("read_credentials_failed", exc, component="deepseek_web",
                                         plugin_id="deepseek-web", origin="plugin")
                creds = []
            return {
                "ok": True,
                "plugin": "deepseek-web",
                "platform": "deepseek-web",
                "accounts": len(creds),
                "models": ["deepseek-chat", "deepseek-think", "deepseek-search", "deepseek-r1"],
            }
        except Exception as exc:
            from deepseek_web_impl._core import core as _core
            _core("error_log").error("plugin_handler_failed", exc, component="deepseek_web",
                                     plugin_id="deepseek-web", origin="plugin", path=request.url.path)
            raise

    register_route("GET", "/api/plugins/deepseek-web", handler)

    try:
        hooks = {
            # 账号记录里的 platform 字段是「DeepSeek web端」，核心按它筛选账号
            "platform": "DeepSeek web端",
            "tag": "deepseek-web",
            "prepare_account": relay_mod.prepare_account,
            "stream_attempt": relay_mod.stream_attempt,
            "complete_attempt": relay_mod.complete_attempt,
            "save_credential": relay_mod.save_credential,
            "probe": relay_mod.probe,
            "refresh": relay_mod.refresh,
            "keepalive": relay_mod.keepalive,
            "identity_keys": relay_mod.identity_keys,
            # 「手机号 + 密码」登录：容器内无头 chromium 跑完网页登录，
            # 凭据落 deepseek-web.json，platform.json 按 accountId 归并。
            "login_start": login_mod.start_login,
            "login_poll": login_mod.poll_login,
            "login_submit_code": login_mod.submit_code,
            "login_get": login_mod.get_session_info,
            "persist_account": login_mod.persist_account,
        }
        reg = _get(ctx, "register_provider")
        hub = _get(ctx, "provider_hub")
        if callable(reg):
            reg("deepseek-web", hooks)
        elif hub is not None and hasattr(hub, "register"):
            hub.register("deepseek-web", hooks)
    except Exception as exc:
        try:
            from deepseek_web_impl._core import core as _core
            _core("error_log").error("provider_register_failed", exc, component="deepseek_web",
                                     plugin_id="deepseek-web", origin="plugin")
        except Exception:
            pass
    return handler


plugin = {
    "id": "deepseek-web",
    "name": "DeepSeek web端",
    "version": "1.0.0",
    "apiVersion": 1,
    "description": "DeepSeek 网页版直连供应商（2026 协议）：凭据池、账号轮换、会话 + PoW + SSE。",
    "capabilities": ["provider", "relay", "credentials", "login"],
    # 控制台「添加账号 / 重新授权」弹窗据此渲染手机号 + 密码表单
    "ui": {"region": False, "authCode": False, "manualToken": True,
           "passwordLogin": True, "phoneField": True, "smsCode": True,
           "phoneLabel": "DeepSeek 手机号",
           "passwordLabel": "DeepSeek 登录密码",
           "loginHint": "输入 DeepSeek 网页端的手机号与密码，后台会用无头浏览器登录并把凭据写入账号池；已注册手机号不需要短信验证码。"},
    # 插件模型自动注册（model_sync.sync_plugin_models）：新装插件即写入 platform.json 平台绑定；
    # 已存在的条目只补缺省字段，不覆盖用户手动改过的 exposed / enabled / modelId。
    "models": [
        {"id": "deepseek-web-chat", "name": "DeepSeek web端 · 对话", "modelId": "deepseek-chat",
         "contextWindow": 1000000, "maxTokens": 32000, "creditMultiplier": 0,
         "input": ["text", "image"], "tools": True,
         "reasoning": {"supportedEfforts": ["high"], "defaultEffort": "high",
                       "canDisableThinking": True, "allowOff": True}},
        {"id": "deepseek-web-think", "name": "DeepSeek web端 · 深度思考", "modelId": "deepseek-think",
         "contextWindow": 1000000, "maxTokens": 32000, "creditMultiplier": 0,
         "input": ["text", "image"], "tools": True,
         "reasoning": {"supportedEfforts": ["high"], "defaultEffort": "high",
                       "canDisableThinking": False, "allowOff": False}},
        {"id": "deepseek-web-search", "name": "DeepSeek web端 · 联网搜索", "modelId": "deepseek-search",
         "contextWindow": 1000000, "maxTokens": 32000, "creditMultiplier": 0,
         "input": ["text", "image"], "tools": True,
         "reasoning": {"supportedEfforts": ["high"], "defaultEffort": "high",
                       "canDisableThinking": True, "allowOff": True}},
        {"id": "deepseek-web-r1", "name": "DeepSeek web端 · R1", "modelId": "deepseek-r1",
         "contextWindow": 1000000, "maxTokens": 32000, "creditMultiplier": 0,
         "input": ["text", "image"], "tools": True,
         "reasoning": {"supportedEfforts": ["high"], "defaultEffort": "high",
                       "canDisableThinking": False, "allowOff": False}},
    ],
    "on_load": on_load,
}
