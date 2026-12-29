"""DeepSeek web 端供应商插件（Python 契约 v1）。

- 供应商声明（capabilities 含 provider）：出现在 /api/platform/providers 的平台下拉里；
- 状态路由 GET /api/plugins/deepseek-web：插件清单测试要求；
- 凭据：backend_py/app/deepseek_web_direct.py 读写 data/credentials/deepseek-web.json；
- 网关直连由 backend_py/app/gateway.py 的 _relay_deepseek_web 承担（按平台名 deepseek-web）。
"""


def _get(ctx, key, default=None):
    if isinstance(ctx, dict):
        return ctx.get(key, default)
    return getattr(ctx, key, default)


def on_load(ctx):
    register_route = _get(ctx, "register_route")

    def handler(request):
        creds = []
        try:
            try:
                from app import deepseek_web_direct as dsw          # 容器内：/app/app
            except ImportError:
                from backend_py.app import deepseek_web_direct as dsw  # 本机仓库布局
            creds = dsw.read_credentials()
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
