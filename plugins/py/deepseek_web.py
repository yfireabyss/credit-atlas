"""DeepSeek web 端供应商插件（Python 契约 v1）。

- 供应商声明（capabilities 含 provider）：出现在 /api/platform/providers 的平台下拉里；
- 状态路由 GET /api/plugins/deepseek-web：插件清单测试要求；
- 凭据：data/credentials/deepseek-web.json（读写由 backend_py/app/deepseek_web_direct.py 提供）；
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

    def handler(request):
        try:
            creds = relay_mod.dsw.read_credentials()
        except Exception:
            creds = []
        return {
            "ok": True,
            "plugin": "deepseek-web",
            "platform": "deepseek-web",
            "accounts": len(creds),
            "models": ["deepseek-chat", "deepseek-think", "deepseek-search", "deepseek-r1"],
        }

    if callable(register_route):
        register_route("GET", "/api/plugins/deepseek-web", handler)

    try:
        hooks = {
            # 账号记录里的 platform 字段是「DeepSeek web端」，核心按它筛选账号
            "platform": "DeepSeek web端",
            "tag": "deepseek-web",
            "prepare_account": relay_mod.prepare_account,
            "stream_attempt": relay_mod.stream_attempt,
            "complete_attempt": relay_mod.complete_attempt,
        }
        reg = _get(ctx, "register_provider")
        hub = _get(ctx, "provider_hub")
        if callable(reg):
            reg("deepseek-web", hooks)
        elif hub is not None and hasattr(hub, "register"):
            hub.register("deepseek-web", hooks)
    except Exception:
        pass
    return handler


plugin = {
    "id": "deepseek-web",
    "name": "DeepSeek web端",
    "version": "1.0.0",
    "apiVersion": 1,
    "description": "DeepSeek 网页版直连供应商（2026 协议）：凭据池、账号轮换、会话 + PoW + SSE。",
    "capabilities": ["provider", "relay", "credentials"],
    "on_load": on_load,
}
