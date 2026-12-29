"""MiniMax 供应商插件（Python 契约 v1）——按 MiniMax 官方文档实现直连与缓存。

官方端点（platform.minimax.cn/docs）
------------------------------------
- Anthropic 兼容：``https://api.minimax.cn/anthropic``（支持显式 ``cache_control`` 主动缓存）
- OpenAI 兼容：    ``https://api.minimax.cn/v1``（自动缓存，无需显式断点）
- 账号 OAuth（MiniMax Code 设备码）：
  ``https://account.minimax.cn/oauth2/device/code`` → ``https://account.minimax.cn/oauth2/token``

缓存口径（官方《Prompt 缓存》《Anthropic 主动缓存》）
---------------------------------------------------
- 自动缓存：前缀顺序固定为「系统提示词 → 工具定义 → 历史对话」，任一段内容变化即失效；
- 主动缓存：``cache_control={"type":"ephemeral"}``，最多 4 个断点，TTL 5 分钟（命中即刷新），
  命中读价 0.1×、写入 1.25×，断点覆盖该断点之前的全部内容；
- 命中 token：Anthropic 兼容 ``usage.cache_read_input_tokens``；
  OpenAI 兼容 ``usage.prompt_tokens_details.cached_tokens``。

本插件提供
----------
1. ``GET  /api/plugins/minimax``             —— 状态与配置摘要（不输出任何密钥明文）；
2. ``POST /api/plugins/minimax/chat``        —— 转发一次（OpenAI 形状入，Anthropic 形状出）；
3. ``POST /api/plugins/minimax/probe-cache`` —— 连发两次相同请求，实测缓存命中；
4. ``POST /api/plugins/minimax/login/start`` / ``/login/poll`` —— 设备码授权（授权后写回凭据池）；
5. 向核心注册 provider 钩子：``probe`` / ``refresh`` / ``save_credential`` / ``persist_account`` /
   ``login_start`` / ``login_poll``。
"""
from __future__ import annotations

import json
import os
import sys
from typing import Any

import httpx

_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

import importlib  # noqa: E402
from minimax_impl import login as _mm_login  # noqa: E402
from minimax_impl import pool as _mm_pool  # noqa: E402
from minimax_impl import probe as _mm_probe  # noqa: E402
from minimax_impl import refresh as _mm_refresh  # noqa: E402

# ⚠️ 插件热重载时 Python 会复用 sys.modules 里已缓存的子模块，
# 直接 import 会拿到旧代码（表现为「改了插件文件但线上行为没变」）。
# 这里强制 reload，保证热重载真的加载到最新实现。
mm_login = importlib.reload(_mm_login)
mm_pool = importlib.reload(_mm_pool)
mm_probe = importlib.reload(_mm_probe)
mm_refresh = importlib.reload(_mm_refresh)

# ---------------------------------------------------------------------------
# 常量（官方协议值）
# ---------------------------------------------------------------------------
ANTHROPIC_VERSION = "2023-06-01"

SITES = {
    "cn": {
        "id": "cn",
        "accountHost": "https://account.minimax.cn",
        "anthropicBase": "https://api.minimax.cn/anthropic",
        "openaiBase": "https://api.minimax.cn/v1",
    },
    "global": {
        "id": "global",
        "accountHost": "https://account.minimax.io",
        "anthropicBase": "https://api.minimax.io/anthropic",
        "openaiBase": "https://api.minimax.io/v1",
    },
}


# ---------------------------------------------------------------------------
# 内部工具
# ---------------------------------------------------------------------------
def _get(ctx, key, default=None):
    if isinstance(ctx, dict):
        return ctx.get(key, default)
    return getattr(ctx, key, default)


def _config(ctx) -> dict:
    cfg = _get(ctx, "config", None)
    return dict(cfg) if isinstance(cfg, dict) else {}


def _cache_shaping():
    """按容器（app）与仓库本机（backend_py.app）两种布局导入核心模块。"""
    try:
        from app import cache_shaping  # 容器内：/app/app
    except ImportError:
        from backend_py.app import cache_shaping
    return cache_shaping


def _admin_guard(auth, request):
    """真实 HTTP 请求要求管理员；测试里的 Fake request（无 headers）直接放行。"""
    if auth is None or not hasattr(request, "headers"):
        return None
    try:
        ident = auth.identify(request)
    except Exception:
        ident = None
    if not ident:
        return {"ok": False, "error": "未授权：请登录或提供 API Key"}
    role = str(ident.get("role") or (ident.get("user") or {}).get("role") or "user").lower()
    if role not in ("admin", "superadmin"):
        return {"ok": False, "error": "需要管理员权限"}
    return None


def _site(cfg: dict) -> dict:
    return SITES.get(str(cfg.get("site") or "cn").lower(), SITES["cn"])


def _mask(value: str) -> str:
    value = str(value or "")
    if not value:
        return ""
    if len(value) <= 12:
        return "****"
    return f"{value[:6]}…{value[-4:]}(len={len(value)})"


# ---------------------------------------------------------------------------
# OpenAI 形状 → Anthropic 形状
# ---------------------------------------------------------------------------
def _system_of(body: dict) -> list[dict]:
    """system 优先取顶层；否则把 messages 里 role=system/developer 的内容提上来。"""
    raw = body.get("system")
    if isinstance(raw, str) and raw.strip():
        return [{"type": "text", "text": raw}]
    if isinstance(raw, list) and raw:
        return [b for b in raw if isinstance(b, dict)]
    parts: list[dict] = []
    for m in body.get("messages") or []:
        if not isinstance(m, dict):
            continue
        if str(m.get("role") or "").lower() not in ("system", "developer"):
            continue
        content = m.get("content")
        if isinstance(content, str) and content:
            parts.append({"type": "text", "text": content})
        elif isinstance(content, list):
            for b in content:
                if isinstance(b, dict) and b.get("text"):
                    parts.append({"type": "text", "text": str(b["text"])})
    return parts


def _messages_of(body: dict) -> list[dict]:
    out: list[dict] = []
    for m in body.get("messages") or []:
        if not isinstance(m, dict):
            continue
        role = str(m.get("role") or "").lower()
        if role in ("system", "developer") or role not in ("user", "assistant"):
            continue
        content = m.get("content")
        if isinstance(content, str):
            blocks = [{"type": "text", "text": content}] if content else []
        elif isinstance(content, list):
            blocks = [b for b in content if isinstance(b, dict)]
        else:
            blocks = []
        if blocks:
            out.append({"role": role, "content": blocks})
    return out


def _tools_of(body: dict) -> list[dict]:
    tools: list[dict] = []
    for t in body.get("tools") or []:
        if not isinstance(t, dict):
            continue
        fn = t.get("function") if isinstance(t.get("function"), dict) else t
        name = str(fn.get("name") or "").strip()
        if not name:
            continue
        schema = fn.get("parameters")
        if isinstance(schema, str):
            try:
                schema = json.loads(schema)
            except Exception:
                schema = {"type": "object", "properties": {}}
        if not isinstance(schema, dict):
            schema = {"type": "object", "properties": {}}
        tools.append({"name": name, "description": str(fn.get("description") or ""), "input_schema": schema})
    return tools


def to_anthropic_payload(body: dict, cfg: dict) -> dict:
    """把 OpenAI 形状请求转成 Anthropic 形状，并按官方口径打缓存断点。"""
    shaping = _cache_shaping()
    payload: dict[str, Any] = {
        "model": str(body.get("model") or cfg.get("model") or "MiniMax-M4"),
        "max_tokens": int(body.get("max_tokens") or body.get("max_completion_tokens")
                           or cfg.get("maxTokens") or 4096),
        "messages": _messages_of(body),
    }
    system = _system_of(body)
    if system:
        payload["system"] = system
    tools = _tools_of(body)
    if tools:
        payload["tools"] = tools
        choice = body.get("tool_choice")
        if isinstance(choice, str) and choice in ("auto", "required"):
            payload["tool_choice"] = {"type": "any"} if choice == "required" else {"type": "auto"}
    for key in ("temperature", "top_p"):
        if body.get(key) is not None:
            payload[key] = body[key]
    if isinstance(body.get("stop"), list) and body["stop"]:
        payload["stop_sequences"] = [str(x) for x in body["stop"]]

    mode = str(cfg.get("cacheMode") or "auto")
    max_bp = cfg.get("maxCacheBreakpoints")
    min_tok = cfg.get("minCacheTokens")
    return shaping.apply_cache_breakpoints(
        payload,
        mode=mode,
        max_breakpoints=int(max_bp if max_bp is not None else shaping.DEFAULT_MAX_BREAKPOINTS),
        min_tokens=int(min_tok if min_tok is not None else shaping.DEFAULT_MIN_TOKENS),
    )


def _count_breakpoints(payload: dict) -> int:
    """统计请求里实际打上的缓存断点数量（用于回执与自检）。"""
    total = 0
    system = payload.get("system")
    if isinstance(system, list):
        total += sum(1 for b in system if isinstance(b, dict) and b.get("cache_control"))
    for t in payload.get("tools") or []:
        if isinstance(t, dict) and t.get("cache_control"):
            total += 1
    for m in payload.get("messages") or []:
        if not isinstance(m, dict):
            continue
        for b in m.get("content") or []:
            if isinstance(b, dict) and b.get("cache_control"):
                total += 1
    return total


# ---------------------------------------------------------------------------
# 上游调用
# ---------------------------------------------------------------------------
def _headers(cfg: dict, token: str) -> dict:
    headers = {"content-type": "application/json", "accept": "application/json",
               "anthropic-version": ANTHROPIC_VERSION}
    if str(cfg.get("authMode") or "apikey").lower() == "oauth":
        headers["authorization"] = f"Bearer {token}"
    else:
        headers["x-api-key"] = token
    return headers


async def _call_anthropic(cfg: dict, token: str, payload: dict) -> tuple[int, dict]:
    site = _site(cfg)
    base = str(cfg.get("baseUrl") or site["anthropicBase"]).rstrip("/")
    url = f"{base}/v1/messages"
    timeout = float(cfg.get("timeoutMs") or 120000) / 1000.0
    async with httpx.AsyncClient(timeout=timeout) as client:
        resp = await client.post(url, headers=_headers(cfg, token), json=payload)
    try:
        data = resp.json()
    except Exception:
        data = {"raw": resp.text[:500]}
    return resp.status_code, data if isinstance(data, dict) else {}


def _pick_token(cfg: dict, body: dict) -> str:
    token = str(body.get("accessToken") or "").strip()
    if token:
        return token
    token = str(cfg.get("apiKey") or "").strip()
    if token:
        return token
    # 凭据池里的账号（任一有有效 accessToken 的账号）
    for row in mm_pool.accounts():
        token = str((row.get("credential") or {}).get("accessToken") or "")
        if token:
            return token
    return ""


def _normalize_usage(usage: Any) -> dict:
    return _cache_shaping().normalize_cache_usage(usage)


def _hit_rate(usage: dict) -> float:
    return _cache_shaping().cache_hit_rate(usage)


# ---------------------------------------------------------------------------
# 插件入口
# ---------------------------------------------------------------------------
def on_load(ctx):
    register_route = _get(ctx, "register_route")
    auth = _get(ctx, "auth") or _get(ctx, "security")
    cfg = _config(ctx)

    def status(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        site = _site(cfg)
        return {
            "ok": True,
            "plugin": "minimax",
            "platform": "minimax",
            "name": "MiniMax",
            "site": site["id"],
            "baseUrl": str(cfg.get("baseUrl") or site["anthropicBase"]),
            "authMode": str(cfg.get("authMode") or "apikey"),
            "model": str(cfg.get("model") or "MiniMax-M4"),
            "cacheMode": str(cfg.get("cacheMode") or "auto"),
            "maxCacheBreakpoints": int(cfg.get("maxCacheBreakpoints") or 4),
            "minCacheTokens": int(cfg.get("minCacheTokens") or 1024),
            "apiKeyMasked": _mask(cfg.get("apiKey") or ""),
            "accounts": mm_login.read_pool_accounts(),
            "docs": {
                "promptCaching": "https://platform.minimax.cn/docs/api-reference/text-prompt-caching",
                "anthropicActiveCache": "https://platform.minimax.cn/docs/api-reference/anthropic-api-compatible-cache",
            },
        }

    async def _body(request) -> dict:
        try:
            data = await request.json()
        except Exception:
            data = None
        return data if isinstance(data, dict) else {}

    async def chat(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        body = await _body(request)
        token = _pick_token(cfg, body)
        if not token:
            return {"ok": False, "error": "缺少 accessToken：请在插件配置里填 apiKey，或先完成设备码授权"}
        payload = to_anthropic_payload(body, cfg)
        status_code, data = await _call_anthropic(cfg, token, payload)
        usage = _normalize_usage(data.get("usage") or {})
        if status_code != 200:
            err = data.get("error")
            if isinstance(err, dict):
                err = err.get("message") or err.get("type")
            return {"ok": False, "status": status_code,
                    "error": str(err or data.get("message") or f"HTTP {status_code}"),
                    "usage": usage}
        return {"ok": True, "status": status_code, "content": data.get("content") or [],
                "model": data.get("model") or payload.get("model"),
                "usage": usage, "cacheHitRate": _hit_rate(usage),
                "cacheBreakpoints": _count_breakpoints(payload)}

    async def probe_cache(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        body = await _body(request)
        token = _pick_token(cfg, body)
        if not token:
            return {"ok": False, "error": "缺少 accessToken：请在插件配置里填 apiKey，或先完成设备码授权"}
        # 构造一段足够大的静态前缀（官方建议静态放开头、动态放最后）
        static_text = str(body.get("staticText") or "")
        if not static_text:
            static_text = ("你是一个严谨的工程助手。以下为长期不变的参考说明。\n" + "参考条款。\n" * 400)
        probe_body = {
            "model": body.get("model") or cfg.get("model") or "MiniMax-M4",
            "system": static_text,
            "messages": [{"role": "user", "content": str(body.get("userText") or "用一句话总结参考条款。")}],
            "max_tokens": int(body.get("max_tokens") or 256),
        }
        payload = to_anthropic_payload(probe_body, cfg)
        rounds = []
        for _ in range(2):
            status_code, data = await _call_anthropic(cfg, token, payload)
            usage = _normalize_usage(data.get("usage") or {})
            err = None
            if status_code != 200:
                raw = data.get("error")
                err = str(raw if isinstance(raw, str)
                          else (raw or {}).get("message") if isinstance(raw, dict)
                          else f"HTTP {status_code}")
            rounds.append({
                "status": status_code,
                "cacheReadInputTokens": int(usage.get("cache_read_input_tokens") or 0),
                "cacheCreationInputTokens": int(usage.get("cache_creation_input_tokens") or 0),
                "inputTokens": int(usage.get("input_tokens") or 0),
                "promptTokens": int(usage.get("prompt_tokens") or 0),
                "cacheHitRate": _hit_rate(usage),
                "error": err,
            })
            if status_code != 200:
                break
        second = rounds[1] if len(rounds) > 1 else None
        return {
            "ok": bool(rounds and rounds[0]["status"] == 200),
            "plugin": "minimax",
            "rounds": rounds,
            "cacheBreakpoints": _count_breakpoints(payload),
            "cacheMode": str(cfg.get("cacheMode") or "auto"),
            "hitOnSecondCall": bool(second and second["cacheReadInputTokens"] > 0),
        }

    async def login_start(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        return await mm_login.start_login(str(cfg.get("site") or "cn"))

    async def login_poll(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        body = await _body(request)
        login_id = str(body.get("loginId") or "")
        if not login_id:
            return {"state": "error", "error": "缺少 loginId"}
        return await mm_login.poll_login(login_id, str(cfg.get("site") or "cn"))

    if callable(register_route):
        register_route("GET", "/api/plugins/minimax", status)
        register_route("POST", "/api/plugins/minimax/chat", chat)
        register_route("POST", "/api/plugins/minimax/probe-cache", probe_cache)
        register_route("POST", "/api/plugins/minimax/login/start", login_start)
        register_route("POST", "/api/plugins/minimax/login/poll", login_poll)

    # 向核心注册供应商能力：探测 / 续期 / 凭据落盘 / 授权登录
    hooks = {
        "platform": "MiniMax",
        "tag": "mm",
        "probe": mm_probe.probe_minimax,
        "refresh": mm_refresh.refresh_minimax,
        "save_credential": mm_login.save_credential,
        "persist_account": mm_login.persist_account,
        "login_start": lambda *a, **k: mm_login.start_login(str(cfg.get("site") or "cn")),
        "login_poll": lambda *a, **k: mm_login.poll_login(str((a[0] if a else k.get("loginId") or "")), str(cfg.get("site") or "cn")),
        "login_get": mm_login.get_session_info,
    }
    reg = _get(ctx, "register_provider")
    hub = _get(ctx, "provider_hub")
    try:
        if callable(reg):
            reg("minimax", hooks)
        elif hub is not None and hasattr(hub, "register"):
            hub.register("minimax", hooks)
    except Exception:
        pass
    return status


plugin = {
    "id": "minimax",
    "name": "MiniMax 供应商插件",
    "version": "1.1.0",
    "color": "#ff7a9c",
    "glyph": "MM",
    "apiVersion": 1,
    "description": "MiniMax 直连供应商：Anthropic 兼容端点、显式 cache_control 主动缓存断点、"
                   "设备码授权、凭据落库、探测与自动续期。",
    "capabilities": ["provider", "credentials", "collectUsage", "login", "relay", "refresh", "cache"],
    "configSchema": {
        "type": "object",
        "properties": {
            "site": {"type": "string", "enum": ["cn", "global"], "default": "cn"},
            "authMode": {"type": "string", "enum": ["apikey", "oauth"], "default": "apikey"},
            "baseUrl": {"type": "string", "default": "https://api.minimax.cn/anthropic"},
            "apiKey": {"type": "string", "default": ""},
            "model": {"type": "string", "default": "MiniMax-M4"},
            "maxTokens": {"type": "integer", "default": 4096, "minimum": 1, "maximum": 200000},
            "cacheMode": {"type": "string", "enum": ["auto", "explicit", "off"], "default": "auto"},
            "maxCacheBreakpoints": {"type": "integer", "default": 4, "minimum": 0, "maximum": 4},
            "minCacheTokens": {"type": "integer", "default": 1024, "minimum": 0},
            "timeoutMs": {"type": "integer", "default": 120000, "minimum": 1000},
        },
        "additionalProperties": False,
    },
    "on_load": on_load,
}
