"""MiniMax 供应商插件（Python 契约 v1）——按 MiniMax 官方文档实现直连与缓存。

官方端点（platform.minimax.cn/docs）
------------------------------------
- Anthropic 兼容（按量付费 API Key）：``https://api.minimax.cn/anthropic``，``x-api-key`` 鉴权
- Anthropic 推理（OAuth 设备码，``mmoat_``）：``https://agent.minimax.cn/mavis/api/v1/llm``，Bearer 鉴权
- OpenAI 兼容：``https://api.minimax.cn/v1``
- 账号 OAuth：``https://account.minimax.cn/oauth2/device/code`` → ``https://account.minimax.cn/oauth2/token``

缓存口径（官方《Prompt 缓存》，2026-12-30 文档更新后口径）
---------------------------------------------------------
- **自动被动缓存**：无需显式断点，前缀顺序固定为「系统提示词 → 工具定义 → 历史对话」，
  任一段内容变化即失效；``cache_control`` 字段仍可声明（Anthropic 兼容字段，当前统一按自动被动缓存处理）；
- 计费只有两档：新增输入 token 按输入价，**缓存命中 token 按「缓存读取」价**（无单独写入倍率）；
  价格页：M4 输入 5.00 / 缓存读 0.30，M4-Highspeed 10.00 / 0.60，M3.1-Flash 1.00 / 0.10（元/百万 tokens）；
- 命中 token：Anthropic 兼容 ``usage.cache_read_input_tokens``；
  OpenAI 兼容 ``usage.prompt_tokens_details.cached_tokens``。

本插件提供
----------
1. ``GET  /api/plugins/minimax``             —— 状态与配置摘要（不输出任何密钥明文）；
2. ``POST /api/plugins/minimax/chat``        —— 转发一次（OpenAI 形状入，Anthropic 形状出）；
3. ``POST /api/plugins/minimax/probe-cache`` —— 连发两次相同请求，实测缓存命中；
4. ``POST /api/plugins/minimax/login/start`` / ``/login/poll`` —— 设备码授权（授权后写回凭据池）；
5. 向核心注册 provider 钩子：``probe`` / ``refresh`` / ``save_credential`` / ``persist_account`` /
   ``login_start`` / ``login_poll``；
6. ``POST /api/plugins/minimax/media``      —— 官方多模态/资源接口总入口（见 minimax_impl/media.py）：
   视频生成 V2（创建/查询/列表/取消删除/H3-Context-IR/再生成）、图片（文生图/编辑/Context-IR）、
   语音（T2A 同步/异步、ASR、音色管理/设计/复刻）、文件管理、Admin API；
7. ``POST /api/plugins/minimax/upload``     —— 文件上传 / 语音识别（JSON base64 或原始二进制）；
8. ``GET  /api/plugins/minimax/media/file-content`` —— 下载文件内容（二进制流）。
"""
from __future__ import annotations

import json
import os
import sys
import time
from typing import Any

import httpx

_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

import importlib  # noqa: E402
from minimax_impl import cache_shaping as _mm_cache_shaping  # noqa: E402
from minimax_impl._core import core as _core  # noqa: E402  # 统一错误日志等核心能力
from minimax_impl import checkin as _mm_checkin  # noqa: E402
from minimax_impl import collect as _mm_collect  # noqa: E402
from minimax_impl import login as _mm_login  # noqa: E402
from minimax_impl import media as _mm_media  # noqa: E402
from minimax_impl import pool as _mm_pool  # noqa: E402
from minimax_impl import probe as _mm_probe  # noqa: E402
from minimax_impl import profile as _mm_profile  # noqa: E402
from minimax_impl import refresh as _mm_refresh  # noqa: E402
from minimax_impl import token_store as _mm_token_store  # noqa: E402

# ⚠️ 插件热重载时 Python 会复用 sys.modules 里已缓存的子模块，
# 直接 import 会拿到旧代码（表现为「改了插件文件但线上行为没变」）。
# 这里强制 reload，保证热重载真的加载到最新实现。
mm_cache_shaping = importlib.reload(_mm_cache_shaping)
mm_checkin = importlib.reload(_mm_checkin)
mm_collect = importlib.reload(_mm_collect)
mm_login = importlib.reload(_mm_login)
mm_media = importlib.reload(_mm_media)
mm_pool = importlib.reload(_mm_pool)
mm_probe = importlib.reload(_mm_probe)
mm_profile = importlib.reload(_mm_profile)
mm_refresh = importlib.reload(_mm_refresh)
mm_token_store = importlib.reload(_mm_token_store)

# ---------------------------------------------------------------------------
# 常量（官方协议值）
# ---------------------------------------------------------------------------
ANTHROPIC_VERSION = "2023-06-01"

SITES = {
    "cn": {
        "id": "cn",
        "accountHost": "https://account.minimax.cn",
        "anthropicBase": "https://agent.minimax.cn/mavis/api/v1/llm",
        "anthropicKeyBase": "https://api.minimax.cn/anthropic",
        "openaiBase": "https://api.minimax.cn/v1",
    },
    "global": {
        "id": "global",
        "accountHost": "https://account.minimax.io",
        "anthropicBase": "https://agent.minimax.io/mavis/api/v1/llm",
        "anthropicKeyBase": "https://api.minimax.io/anthropic",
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
    """Prompt 缓存整形（前缀断点 / usage 归一）——已归位到插件目录 minimax_impl/cache_shaping.py。

    PLUGIN_SPEC 第 8 节：平台专有协议逻辑不进核心；这份整形只服务 MiniMax 的 Anthropic
    兼容协议，因此随插件走，不再 core import 白名单外的模块。
    """
    return mm_cache_shaping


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


async def _guard(fn, auth, request):
    """管理员守卫 + 调用。"""
    denied = _admin_guard(auth, request)
    if denied:
        return denied
    return await fn()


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


def _content_blocks(content: Any) -> list[dict]:
    """OpenAI content（字符串/分块数组）→ Anthropic content blocks。"""
    if isinstance(content, str):
        return [{"type": "text", "text": content}] if content else []
    if not isinstance(content, list):
        return []
    out: list[dict] = []
    for b in content:
        if not isinstance(b, dict):
            continue
        btype = str(b.get("type") or "")
        if btype == "image_url":
            url = ((b.get("image_url") or {}).get("url") if isinstance(b.get("image_url"), dict) else b.get("image_url")) or ""
            if isinstance(url, str) and url.startswith("data:") and ";base64," in url:
                meta, data = url[5:].split(";base64,", 1)
                out.append({"type": "image", "source": {"type": "base64", "media_type": meta or "image/png", "data": data}})
            elif isinstance(url, str) and url:
                out.append({"type": "image", "source": {"type": "url", "url": url}})
        elif btype in ("text", "image"):
            out.append(b)
        elif b.get("text"):
            out.append({"type": "text", "text": str(b["text"])})
    return out


def _messages_of(body: dict) -> list[dict]:
    """OpenAI messages → Anthropic messages：保留 assistant tool_use 与 tool_result 结果回传。"""
    out: list[dict] = []

    def push(role: str, blocks: list[dict]) -> None:
        if not blocks:
            return
        if out and out[-1].get("role") == role:
            out[-1]["content"] = list(out[-1].get("content") or []) + blocks
        else:
            out.append({"role": role, "content": blocks})

    for m in body.get("messages") or []:
        if not isinstance(m, dict):
            continue
        role = str(m.get("role") or "").lower()
        if role in ("system", "developer"):
            continue
        content = m.get("content")
        if role == "assistant":
            blocks = _content_blocks(content)
            for call in m.get("tool_calls") or []:
                if not isinstance(call, dict):
                    continue
                fn = call.get("function") if isinstance(call.get("function"), dict) else {}
                name = str(fn.get("name") or call.get("name") or "").strip()
                if not name:
                    continue
                raw_args = fn.get("arguments")
                if isinstance(raw_args, str):
                    try:
                        inp = json.loads(raw_args) if raw_args.strip() else {}
                    except Exception:
                        inp = {"_raw_arguments": raw_args}
                elif isinstance(raw_args, dict):
                    inp = raw_args
                else:
                    inp = {}
                if not isinstance(inp, dict):
                    inp = {"value": inp}
                blocks.append({"type": "tool_use", "id": str(call.get("id") or ("call_" + os.urandom(6).hex())),
                               "name": name, "input": inp})
            push("assistant", blocks)
        elif role in ("tool", "function"):
            tid = str(m.get("tool_call_id") or m.get("call_id") or m.get("id") or "")
            text = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False) if content is not None else ""
            push("user", [{"type": "tool_result", "tool_use_id": tid, "content": text}])
        else:
            push("user", _content_blocks(content))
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
    # MiniMax-M3.1 必须显式声明 adaptive thinking，否则上游直接 400。
    if str(payload.get("model") or "").upper().startswith("MINIMAX-M3.1"):
        payload["thinking"] = {"type": "adaptive"}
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
    headers = {"content-type": "application/json", "accept": "application/json"}
    tok = str(token or "")
    oauth = tok.startswith("mmoat_") or str(cfg.get("authMode") or "apikey").lower() == "oauth"
    # MiniMax Code 推理端点只认 Authorization: Bearer；传统 API Key 端点才用 x-api-key。
    if oauth:
        headers["authorization"] = f"Bearer {tok}"
    else:
        headers["x-api-key"] = tok
        headers["anthropic-version"] = ANTHROPIC_VERSION
    if str(_site(cfg).get("id") or "") == "global":
        headers["X-Forwarded-For"] = "8.8.8.8"
    return headers


def _is_oauth_token(cfg: dict, token: str) -> bool:
    """OAuth 设备码令牌（mmoat_）或显式 oauth 模式 → 只能打 agent 推理端点（Bearer）。"""
    return str(token or "").startswith("mmoat_") or str(cfg.get("authMode") or "").lower() == "oauth"


def _anthropic_base(cfg: dict, token: str) -> str:
    """按凭据类型选 Anthropic 兼容端点（官方两个端点鉴权方式不同，混用会 401）。

    - OAuth（``mmoat_``，MiniMax Code 设备码授权）→ ``agent.minimax.cn/mavis/api/v1/llm``，Bearer；
    - 按量付费 API Key（``sk-``）→ ``api.minimax.cn/anthropic``，``x-api-key`` + anthropic-version。
    """
    site = _site(cfg)
    base = str(cfg.get("baseUrl") or "").rstrip("/")
    oauth = _is_oauth_token(cfg, token)
    if oauth:
        if not base or "api.minimax" in base or base.endswith("/anthropic"):
            base = site["anthropicBase"]
    else:
        if not base or "mavis/api" in base or base.endswith("/api/v1/llm"):
            base = site["anthropicKeyBase"]
    return base


async def _call_anthropic(cfg: dict, token: str, payload: dict) -> tuple[int, dict]:
    base = _anthropic_base(cfg, token)
    if base.endswith("/v1/messages"):
        url = base
    elif base.endswith("/v1"):
        url = base + "/messages"
    else:
        url = base + "/v1/messages"
    timeout = float(cfg.get("timeoutMs") or 120000) / 1000.0
    async with httpx.AsyncClient(timeout=timeout) as client:
        resp = await client.post(url, headers=_headers(cfg, token), json=payload)
    try:
        data = resp.json()
    except Exception:
        data = {"raw": resp.text[:500]}
    return resp.status_code, data if isinstance(data, dict) else {}



async def _call_count_tokens(cfg: dict, token: str, payload: dict) -> tuple[int, dict]:
    """官方 Token 计数：``POST {base}/v1/messages/count_tokens``（实测 200 ``{"input_tokens":199}``）。"""
    base = _anthropic_base(cfg, token)
    if base.endswith("/v1/messages"):
        url = base + "/count_tokens"
    elif base.endswith("/v1"):
        url = base + "/messages/count_tokens"
    else:
        url = base + "/v1/messages/count_tokens"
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


def _usage_to_openai(raw: Any) -> dict:
    """Anthropic usage → OpenAI usage（含缓存命中/写入字段，供核心统计口径计算命中率）。"""
    u = raw if isinstance(raw, dict) else {}
    try:
        inp = int(u.get("input_tokens") or 0)
    except Exception:
        inp = 0
    try:
        out = int(u.get("output_tokens") or 0)
    except Exception:
        out = 0
    try:
        cr = int(u.get("cache_read_input_tokens") or 0)
    except Exception:
        cr = 0
    try:
        cw = int(u.get("cache_creation_input_tokens") or 0)
    except Exception:
        cw = 0
    prompt = inp + cr + cw
    merged = dict(u)
    merged.update({"prompt_tokens": prompt, "completion_tokens": out, "total_tokens": prompt + out,
                   "prompt_tokens_details": {"cached_tokens": cr, "cache_write_tokens": cw},
                   "prompt_cache_hit_tokens": cr, "prompt_cache_miss_tokens": inp})
    return _normalize_usage(merged)


def _anthropic_to_openai(data: dict, model_id: str) -> dict:
    """Anthropic Messages 响应 → OpenAI ChatCompletion 响应。"""
    content = data.get("content") if isinstance(data.get("content"), list) else []
    texts, thinking, tool_calls = [], [], []
    for block in content:
        if not isinstance(block, dict):
            continue
        btype = str(block.get("type") or "")
        if btype == "text":
            texts.append(str(block.get("text") or ""))
        elif btype in ("thinking", "redacted_thinking"):
            t = block.get("thinking")
            if isinstance(t, str) and t:
                thinking.append(t)
        elif btype == "tool_use":
            tool_calls.append({"id": str(block.get("id") or ("call_" + os.urandom(6).hex())), "type": "function",
                               "function": {"name": str(block.get("name") or ""),
                                            "arguments": json.dumps(block.get("input") or {}, ensure_ascii=False)}})
    message: dict[str, Any] = {"role": "assistant", "content": "".join(texts)}
    if thinking:
        message["reasoning_content"] = "".join(thinking)
    if tool_calls:
        message["tool_calls"] = tool_calls
    stop = str(data.get("stop_reason") or "stop")
    finish = {"tool_use": "tool_calls", "end_turn": "stop", "max_tokens": "length", "stop_sequence": "stop"}.get(stop, stop or "stop")
    usage = _usage_to_openai(data.get("usage"))
    return {"id": str(data.get("id") or ("chatcmpl-mm-" + os.urandom(6).hex())),
            "object": "chat.completion", "created": int(time.time()), "model": str(data.get("model") or model_id),
            "choices": [{"index": 0, "message": message, "finish_reason": finish}], "usage": usage}


# ---------------------------------------------------------------------------
# 插件入口
# ---------------------------------------------------------------------------
def on_load(ctx):
    register_route = _get(ctx, "register_route")
    auth = _get(ctx, "auth") or _get(ctx, "security")
    cfg = _config(ctx)
    # PLUGIN_SPEC：插件拿核心能力优先用 ctx 注入（ctx.db），不额外 core import
    try:
        mm_collect.set_db(_get(ctx, "db"))
    except Exception as exc:
        try:
            _core("error_log").error("minimax_set_db_failed", exc, component="minimax",
                                     plugin_id="minimax", origin="plugin")
        except Exception:
            pass

    def status(request):
        try:
            return _status_impl(request)
        except Exception as exc:
            _core("error_log").error("plugin_handler_failed", exc, component="minimax", plugin_id="minimax",
                                                  origin="plugin", path=request.url.path)
            raise

    def _status_impl(request):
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
            "baseUrl": _anthropic_base(cfg, str(cfg.get("apiKey") or "")),
            "authMode": str(cfg.get("authMode") or "apikey"),
            "model": str(cfg.get("model") or "MiniMax-M4"),
            "cacheMode": str(cfg.get("cacheMode") or "auto"),
            "maxCacheBreakpoints": int(cfg.get("maxCacheBreakpoints") or 4),
            "minCacheTokens": int(cfg.get("minCacheTokens") or 1024),
            "apiKeyMasked": _mask(cfg.get("apiKey") or ""),
            "hasMediaKey": bool(str(cfg.get("apiKey") or "").strip()),
            "hasAdminKey": bool(str(cfg.get("adminKey") or "").strip()),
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

    async def count_tokens(request):
        """官方 Token 计数（不生成输出）：POST .../v1/messages/count_tokens。"""
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        body = await _body(request)
        token = _pick_token(cfg, body)
        if not token:
            return {"ok": False, "error": "缺少 accessToken：请在插件配置里填 apiKey，或先完成设备码授权"}
        payload = to_anthropic_payload(body, cfg)
        payload.pop("stream", None)
        payload.pop("thinking", None)
        status_code, data = await _call_count_tokens(cfg, token, payload)
        if status_code != 200:
            err = data.get("error")
            if isinstance(err, dict):
                err = err.get("message") or err.get("type")
            return {"ok": False, "status": status_code,
                    "error": str(err or data.get("message") or f"HTTP {status_code}")}
        return {"ok": True, "status": status_code,
                "input_tokens": int(data.get("input_tokens") or 0),
                "model": str(payload.get("model") or "")}

    async def probe_cache(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        body = await _body(request)
        # 候选令牌：显式 accessToken > 配置 apiKey > 凭据池 OAuth 账号。
        # 按量付费 Key 可能被 Token Plan 限额挡（429/2056），此时自动换 OAuth 账号再测。
        tokens: list[str] = []
        for cand in (str(body.get("accessToken") or "").strip(), str(cfg.get("apiKey") or "").strip()):
            if cand and cand not in tokens:
                tokens.append(cand)
        for row in mm_pool.accounts():
            tok = str((row.get("credential") or {}).get("accessToken") or "")
            if tok and tok not in tokens:
                tokens.append(tok)
        if not tokens:
            return {"ok": False, "error": "缺少 accessToken：请在插件配置里填 apiKey，或先完成设备码授权"}
        token = tokens[0]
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
        used = token
        for cand in tokens:
            rounds = []
            for _ in range(2):
                status_code, data = await _call_anthropic(cfg, cand, payload)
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
            if rounds and rounds[0]["status"] == 200:
                used = cand
                break
        second = rounds[1] if len(rounds) > 1 else None
        return {
            "ok": bool(rounds and rounds[0]["status"] == 200),
            "plugin": "minimax",
            "rounds": rounds,
            "cacheBreakpoints": _count_breakpoints(payload),
            "cacheMode": str(cfg.get("cacheMode") or "auto"),
            "hitOnSecondCall": bool(second and second["cacheReadInputTokens"] > 0),
            "tokenKind": "oauth" if str(used).startswith("mmoat_") else "apiKey",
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

    async def backfill(request):
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        # 探测与 healthy/status 写回由核心 /api/platform/accounts/probe（account_probe.apply_probe）负责，
        # 插件不自行改账号状态（PLUGIN_SPEC 第 8 节）。
        return await mm_login.backfill_labels(str(cfg.get("site") or "cn"))

    async def probe_all_public():
        """按凭据池逐个只读探测（membership_info）；不写 healthy/status（写回由核心 apply_probe）。"""
        rows = []
        for entry in mm_pool.accounts():
            cred = entry.get("credential") or {}
            token = str(cred.get("accessToken") or "")
            label = str(entry.get("label") or entry.get("id") or "")
            if not token:
                rows.append({"account": label, "ok": False, "error": "缺少 accessToken"})
                continue
            res = await mm_probe.probe_minimax({"accountId": entry.get("id"), "account": label})
            rows.append({"account": label, "ok": res.get("ok"), "error": res.get("error") or ""})
        return rows

    async def models(request):
        """官方模型目录（GET mavis/api/v1/models）。"""
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        return await mm_collect.fetch_models()

    def _media_token(body: dict) -> str:
        """媒体/资源类接口走「按量付费 API Key」域：优先显式传入，其次插件配置 apiKey。"""
        tok = str((body or {}).get("apiKey") or (body or {}).get("accessToken") or "").strip()
        if tok:
            return tok
        return str(cfg.get("apiKey") or "").strip()

    async def media(request):
        """媒体生成与官方资源接口总入口：POST /api/plugins/minimax/media {action, ...}。"""
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        body = await _body(request)
        token = _media_token(body)
        if not token:
            return {"ok": False, "error": "缺少按量付费 API Key：请在插件配置 apiKey 中填写（不是 OAuth 的 mmoat_ token）"}
        action = str(body.get("action") or "")
        if action.startswith("admin-"):
            admin_key = str(body.get("adminKey") or cfg.get("adminKey") or "").strip()
            if not admin_key:
                return {"ok": False, "error": "Admin 接口需要 Admin Key（不是普通 API Key）：请传 adminKey 或在插件配置 adminKey 填写"}
            if action == "admin-balance":
                return await mm_media.admin_balance(admin_key, str(cfg.get("site") or "cn"))
            if action == "admin-api-keys":
                return await mm_media.admin_api_keys(admin_key, page=int(body.get("page") or 1),
                                                     page_size=int(body.get("pageSize") or body.get("page_size") or 20),
                                                     site=str(cfg.get("site") or "cn"))
            if action == "admin-api-key-create":
                return await mm_media.admin_api_key_create(admin_key, body.get("body") or {}, str(cfg.get("site") or "cn"))
            if action == "admin-api-key-get":
                return await mm_media.admin_api_key_get(admin_key, str(body.get("apiKeyId") or body.get("api_key_id") or ""), str(cfg.get("site") or "cn"))
            if action == "admin-api-key-update":
                return await mm_media.admin_api_key_update(admin_key, str(body.get("apiKeyId") or body.get("api_key_id") or ""), body.get("body") or {}, str(cfg.get("site") or "cn"))
            if action == "admin-api-key-delete":
                return await mm_media.admin_api_key_delete(admin_key, str(body.get("apiKeyId") or body.get("api_key_id") or ""), str(cfg.get("site") or "cn"))
            if action == "admin-billing-costs":
                return await mm_media.admin_billing_costs(admin_key, body, str(cfg.get("site") or "cn"))
            return {"ok": False, "error": f"未知 admin action: {action}"}
        # 媒体请求体：去掉 action/apiKey 等控制字段，其余原样透传给官方接口
        payload = {k: v for k, v in body.items() if k not in ("action", "apiKey", "accessToken", "adminKey")}
        return await mm_media.dispatch(action, token, payload, str(cfg.get("site") or "cn"))

    def _parse_multipart(raw: bytes, ctype: str) -> tuple[dict, list]:
        """解析 multipart/form-data（容器没装 python-multipart，用标准库 email 解析）。

        返回 (fields, files)：files = [(filename, bytes, content_type)]。
        """
        from email.parser import BytesParser
        from email.policy import default as _policy
        head = f"Content-Type: {ctype}\r\n\r\n".encode("utf-8", "ignore")
        try:
            msg = BytesParser(policy=_policy).parsebytes(head + raw)
        except Exception:
            return {}, []
        fields: dict = {}
        files: list = []
        for part in msg.iter_parts():
            name = part.get_param("name", header="content-disposition") or ""
            filename = part.get_filename()
            payload = part.get_payload(decode=True) or b""
            if filename:
                files.append((filename, payload, part.get_content_type() or "application/octet-stream"))
            else:
                try:
                    fields[name] = payload.decode("utf-8", "replace").strip()
                except Exception:
                    fields[name] = ""
        return fields, files

    async def media_upload(request):
        """文件上传 / 语音识别 / 图片编辑（multipart）：JSON 传 contentBase64，或原始二进制 + query。

        - multipart/form-data：字段 model/prompt/size... + image[] / image 文件 → 图片编辑（/v1/images/edits）
          或（kind=file 或带 purpose 时）文件上传
        - JSON：{kind:"speech-to-text"|"file", contentBase64, filename, ...}
        - 原始二进制：query filename/purpose/model/language
        """
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        import base64 as _b64
        raw = b""
        try:
            raw = await request.body()
        except Exception:
            raw = b""
        q = dict(request.query_params)
        ctype = str(request.headers.get("content-type") or "")
        site = str(cfg.get("site") or "cn")
        if "multipart/form-data" in ctype:
            fields, files = _parse_multipart(raw, ctype)
            token = str(fields.get("apiKey") or q.get("apiKey") or cfg.get("apiKey") or "").strip()
            if not token:
                return {"ok": False, "error": "缺少按量付费 API Key：请在插件配置 apiKey 中填写"}
            kind = str(fields.get("kind") or q.get("kind") or "").strip()
            if kind == "image-edit" or (not kind and "prompt" in fields and files):
                f = {k: v for k, v in fields.items() if k not in ("apiKey", "kind", "adminKey")}
                return await mm_media.image_edit_multipart(token, fields=f, images=files, site=site)
            if kind == "speech-to-text":
                name, content, ftype = files[0] if files else ("audio.mp3", b"", "audio/mpeg")
                return await mm_media.speech_to_text(
                    token, filename=name, content=content, content_type=ftype,
                    model=str(fields.get("model") or "asr-1.0"),
                    language=str(fields.get("language") or q.get("language") or ""), site=site)
            name, content, ftype = files[0] if files else ("file.bin", b"", "application/octet-stream")
            return await mm_media.file_upload(
                token, filename=name, content=content,
                purpose=str(fields.get("purpose") or q.get("purpose") or ""),
                content_type=ftype, site=site)
        meta: dict = {}
        if "json" in ctype or (raw[:1] == b"{"):
            try:
                meta = json.loads(raw.decode("utf-8")) or {}
            except Exception:
                meta = {}
        else:
            meta = {"contentBase64": _b64.b64encode(raw).decode("ascii") if raw else "",
                    "filename": q.get("filename") or "", "purpose": q.get("purpose") or "",
                    "model": q.get("model") or "", "language": q.get("language") or "",
                    "contentType": q.get("contentType") or ctype or ""}
        # 若给了 fileId 则是「取文件内容」而不是上传
        kind = str(meta.get("kind") or q.get("kind") or "file")
        token = _media_token(meta) or str(q.get("apiKey") or "")
        if not token:
            return {"ok": False, "error": "缺少按量付费 API Key：请在插件配置 apiKey 中填写"}
        site = str(cfg.get("site") or "cn")
        if kind == "speech-to-text":
            b64 = str(meta.get("contentBase64") or "")
            if b64:
                try:
                    content = _b64.b64decode(b64)
                except Exception:
                    content = b""
            else:
                content = raw if raw and not raw[:1] == b"{" else b""
            return await mm_media.speech_to_text(
                token, filename=str(meta.get("filename") or "audio.mp3"), content=content,
                content_type=str(meta.get("contentType") or "audio/mpeg"),
                model=str(meta.get("model") or "asr-1.0"),
                language=str(meta.get("language") or ""), site=site)
        # 默认：文件上传
        b64 = str(meta.get("contentBase64") or "")
        try:
            content = _b64.b64decode(b64) if b64 else b""
        except Exception:
            content = b""
        return await mm_media.file_upload(
            token, filename=str(meta.get("filename") or "file.bin"), content=content,
            purpose=str(meta.get("purpose") or ""),
            content_type=str(meta.get("contentType") or "application/octet-stream"), site=site)

    async def media_file_content(request):
        """GET /api/plugins/minimax/media/file-content?file_id=... → 直接回二进制。"""
        denied = _admin_guard(auth, request)
        if denied:
            return denied
        from fastapi.responses import Response as _Resp
        q = dict(request.query_params)
        token = str(q.get("apiKey") or cfg.get("apiKey") or "").strip()
        if not token:
            return {"ok": False, "error": "缺少按量付费 API Key"}
        fid = str(q.get("file_id") or q.get("fileId") or "")
        code, content, ctype = await mm_media.file_content(token, fid, str(cfg.get("site") or "cn"))
        return _Resp(content=content, status_code=code or 502,
                     headers={"content-type": ctype or "application/octet-stream"})

    if callable(register_route):
        register_route("GET", "/api/plugins/minimax", status)
        register_route("POST", "/api/plugins/minimax/chat", chat)
        register_route("POST", "/api/plugins/minimax/probe-cache", probe_cache)
        register_route("POST", "/api/plugins/minimax/probe-all", lambda request: _guard(probe_all_public, auth, request))
        register_route("POST", "/api/plugins/minimax/login/start", login_start)
        register_route("POST", "/api/plugins/minimax/login/poll", login_poll)
        register_route("POST", "/api/plugins/minimax/backfill-labels", backfill)
        register_route("GET", "/api/plugins/minimax/models", models)
        register_route("POST", "/api/plugins/minimax/count-tokens", count_tokens)
        register_route("POST", "/api/plugins/minimax/media", media)
        register_route("POST", "/api/plugins/minimax/upload", media_upload)
        register_route("GET", "/api/plugins/minimax/media/file-content", media_file_content)

    def prepare_account(acc: dict):
        account_id = str(acc.get("accountId") or acc.get("id") or "")
        label = str(acc.get("account") or "")
        rec = mm_pool.find(account_id, label) or {}
        token = str((rec.get("credential") or {}).get("accessToken") or "").strip()
        if not token:
            token = str(cfg.get("apiKey") or "").strip()
        if not token:
            return None
        return {"token": token}

    async def complete_attempt(handle: dict, model_id: str, body: dict, timeout_ms: int):
        token = str((handle or {}).get("token") or "")
        if not token:
            raise RuntimeError("MiniMax 缺少可用 accessToken")
        payload = to_anthropic_payload(body or {}, cfg)
        payload["model"] = str(model_id or payload.get("model") or cfg.get("model") or "MiniMax-M4")
        call_cfg = {**cfg, "timeoutMs": int(timeout_ms or cfg.get("timeoutMs") or 120000)}
        status_code, data = await _call_anthropic(call_cfg, token, payload)
        if status_code != 200:
            err = data.get("error") if isinstance(data, dict) else None
            if isinstance(err, dict):
                err = err.get("message") or err.get("type")
            raise RuntimeError(f"MiniMax HTTP {status_code} · {str(err or (data or {}).get('message') or '')[:200]}")
        obj = _anthropic_to_openai(data if isinstance(data, dict) else {}, payload["model"])
        return obj, obj["usage"]

    def stream_attempt(handle: dict, model_id: str, body: dict, timeout_ms: int):
        async def gen():
            obj, usage = await complete_attempt(handle, model_id, body, timeout_ms)
            msg = (obj.get("choices") or [{}])[0].get("message") or {}
            finish = (obj.get("choices") or [{}])[0].get("finish_reason") or "stop"
            delta: dict[str, Any] = {"role": "assistant"}
            if msg.get("content"):
                delta["content"] = msg["content"]
            if msg.get("reasoning_content"):
                delta["reasoning_content"] = msg["reasoning_content"]
            if msg.get("tool_calls"):
                delta["tool_calls"] = [{**tc, "index": i} for i, tc in enumerate(msg["tool_calls"])]
            yield {"id": obj["id"], "object": "chat.completion.chunk", "created": obj["created"], "model": obj["model"],
                   "choices": [{"index": 0, "delta": delta, "finish_reason": None}]}
            yield {"id": obj["id"], "object": "chat.completion.chunk", "created": obj["created"], "model": obj["model"],
                   "choices": [{"index": 0, "delta": {}, "finish_reason": finish}], "usage": usage}
        return gen()

    async def _hook_count_tokens(body: dict, entry: dict) -> dict:
        """官方 token 计数钩子（PLUGIN_SPEC 8.3）：返回 {input_tokens}。

        用插件配置的 apiKey（按量付费 Key）走官方 ``/anthropic/v1/messages/count_tokens``；
        失败时返回空 dict，让核心回退本地估算。
        """
        payload = to_anthropic_payload(body or {}, cfg)
        # 核心传进来的 body.model 是目录里的别名（如 minimax-m3.1-flash-minimax），
        # 上游只认它自己的模型名（entry.upstreamModel / modelId 或插件配置的 model）。
        up_model = str((entry or {}).get("upstreamModel") or (entry or {}).get("modelId") or "").strip()
        if up_model:
            payload["model"] = up_model
        payload.pop("stream", None)
        payload.pop("thinking", None)
        # 候选令牌：配置里的 apiKey 优先，失败则轮到凭据池的 OAuth 账号（两个端点鉴权不同，
        # 按量付费 Key 可能被 Token Plan 限额挡住，OAuth 令牌仍可用）。
        tokens = []
        if str(cfg.get("apiKey") or "").strip():
            tokens.append(str(cfg["apiKey"]).strip())
        for row in mm_pool.accounts():
            tok = str((row.get("credential") or {}).get("accessToken") or "")
            if tok and tok not in tokens:
                tokens.append(tok)
        for token in tokens:
            try:
                status_code, data = await _call_count_tokens(cfg, token, payload)
            except Exception as exc:
                try:
                    _core("error_log").error("minimax_count_tokens_failed", exc, component="minimax",
                                             plugin_id="minimax", origin="plugin")
                except Exception:
                    pass
                continue
            if status_code == 200 and isinstance(data, dict) and data.get("input_tokens") is not None:
                return {"input_tokens": int(data.get("input_tokens") or 0)}
        return {}

    # 向核心注册供应商能力：转发 attempt / 探测 / 续期 / 凭据落盘 / 授权登录
    hooks = {
        "platform": "MiniMax",
        "tag": "mm",
        "prepare_account": prepare_account,
        "stream_attempt": stream_attempt,
        "complete_attempt": complete_attempt,
        "probe": mm_probe.probe_minimax,
        "identity_keys": lambda acc: [str(acc.get("account") or ""), str((acc.get("credential") or {}).get("phone") or "")],
        "checkin": mm_checkin.checkin_minimax,
        "collect_usage": mm_collect.collect_usage,
        "collect_balances": mm_collect.collect_balances,
        "fetch_rates": mm_collect.fetch_minimax_rates,
        "refresh": mm_refresh.refresh_minimax,
        "save_credential": mm_login.save_credential,
        "persist_account": mm_login.persist_account,
        "login_start": lambda *a, **k: mm_login.start_login(str(cfg.get("site") or "cn")),
        "login_poll": lambda *a, **k: mm_login.poll_login(str((a[0] if a else k.get("loginId") or "")), str(cfg.get("site") or "cn")),
        "login_get": mm_login.get_session_info,
        # PLUGIN_SPEC 8.3：核心 /v1/messages/count_tokens 优先调本钩子（官方 token 计数）
        "count_tokens": _hook_count_tokens,
    }
    reg = _get(ctx, "register_provider")
    hub = _get(ctx, "provider_hub")
    try:
        if callable(reg):
            reg("minimax", hooks)
        elif hub is not None and hasattr(hub, "register"):
            hub.register("minimax", hooks)
    except Exception as exc:
        try:
            _core("error_log").error("provider_register_failed", exc, component="minimax",
                                     plugin_id="minimax", origin="plugin")
        except Exception:
            pass
    return status


plugin = {
    "id": "minimax",
    "name": "MiniMax 供应商插件",
    "providerName": "MiniMax",
    "version": "1.2.0",
    "color": "#ff7a9c",
    "glyph": "MM",
    "tag": "mm",
    "ui": {"region": False, "authCode": False, "manualToken": True,
           "loginHint": "MiniMax 使用 OAuth 设备码授权：打开授权页并输入页面显示的用户码；授权成功后凭据立即写回凭据池，账号状态刷新为可用。"},
    "apiVersion": 1,
    "description": "MiniMax 直连供应商：Anthropic 兼容端点与主动缓存断点、设备码授权、凭据落库、"
                   "探测/续期/签到/采集，以及官方多模态能力（视频 V2、图片、语音、文件、Admin）。",
    "capabilities": ["provider", "credentials", "collectUsage", "collectBalances",
                     "checkin", "login", "relay", "refresh", "cache",
                     "media", "audio", "files", "admin"],
    "models": [
        # 能力按官方《模型对比》(guides/text-models-matrix, 2026-12-30)：M4 / M3.1-Flash / M3 均为 1M 上下文、
        # 输入含视频；默认输出 128K（最大 256K / 512K 见各条）。思考档位：M4 / M3.1-Flash 强制 adaptive、
        # effort 五档（默认 max）；M3 可开关、不支持深度调节。
        {"id": "minimax-m2.7", "name": "MiniMax-M2.7", "modelId": "MiniMax-M2.7",
         "contextWindow": 200000, "maxTokens": 8192, "input": ["text", "image"], "tools": True},
        {"id": "minimax-m3", "name": "MiniMax-M3", "modelId": "MiniMax-M3",
         "contextWindow": 1000000, "maxTokens": 524288, "input": ["text", "image", "video"], "tools": True},
        {"id": "minimax-m3.1-flash", "name": "MiniMax-M3.1-Flash", "modelId": "MiniMax-M3.1-Flash",
         "contextWindow": 1000000, "maxTokens": 524288, "input": ["text", "image", "video"], "tools": True,
         "reasoning": {"supportedEfforts": ["low", "medium", "high", "xhigh", "max"],
                        "defaultEffort": "max", "canDisableThinking": False, "allowOff": False}},
        {"id": "minimax-m4", "name": "MiniMax-M4", "modelId": "MiniMax-M4",
         "contextWindow": 1000000, "maxTokens": 262144, "input": ["text", "image", "video"], "tools": True,
         "reasoning": {"supportedEfforts": ["low", "medium", "high", "xhigh", "max"],
                        "defaultEffort": "max", "canDisableThinking": False, "allowOff": False}},
        {"id": "minimax-m4-highspeed", "name": "MiniMax-M4-Highspeed", "modelId": "MiniMax-M4-Highspeed",
         "contextWindow": 1000000, "maxTokens": 262144, "input": ["text", "image", "video"], "tools": True,
         "reasoning": {"supportedEfforts": ["low", "medium", "high", "xhigh", "max"],
                        "defaultEffort": "max", "canDisableThinking": False, "allowOff": False}},
    ],
    "configSchema": {
        "type": "object",
        "properties": {
            "site": {"type": "string", "enum": ["cn", "global"], "default": "cn"},
            "authMode": {"type": "string", "enum": ["apikey", "oauth"], "default": "oauth"},
            "baseUrl": {"type": "string", "default": "https://agent.minimax.cn/mavis/api/v1/llm"},
            "apiKey": {"type": "string", "default": ""},
            "adminKey": {"type": "string", "default": ""},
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
