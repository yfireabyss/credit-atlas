"""WorkBuddy 直连适配器（Python 版）：读取 vault 凭据直连官方 /v2/chat/completions。"""
from __future__ import annotations
import asyncio, copy, hashlib, json, os, re as _re, time, uuid
from typing import Any, AsyncIterator
import httpx

from . import headers

CN_CHAT_BASE = headers.CN_CHAT_BASE
CN_BILLING_BASE = headers.CN_BILLING_BASE
CLIENT_UA = headers.CLIENT_UA
APP_VERSION = headers.APP_VERSION
DEVICE_NAMESPACE = "dsh-connect-workbuddy/device/v1"
FALLBACK_SYSTEM_PROMPT = "You are a helpful assistant."


def _log_error(event: str, exc: BaseException | str | None = None, **context) -> None:
    """统一错误日志（PLUGIN_SPEC 第 10 节）：插件异常不得静默 pass。"""
    try:
        from ._core import core as _core
        _core("error_log").error(event, exc, component="workbuddy", plugin_id="workbuddy",
                                 origin="plugin", **context)
    except Exception:
        pass

CHANNEL_BANNED_OPENINGS = [
    "you are an ai agent powered by deepseek harness",
    "you are claude code, anthropic's official cli for claude",
]
CHANNEL_NEUTRAL_HEAD = "You are a helpful assistant."
# 渠道指纹处理（与 Node 版 workbuddy-direct.js 对齐，避免 400 Illegal API invocation from an unapproved channel）
CHANNEL_GATE_PHRASES = [
    ("You are an AI agent powered by DeepSeek Harness", "You are an AI agent running inside the harness"),
    ("You are a coding agent powered by the ", "You are a coding agent running on the "),
    ("You are interacting with the user through the DeepSeek Harness Web GUI", "You are working with the user inside the harness Web GUI"),
    ("Agent Teams is available in this session", "Agent Teams is enabled for this session"),
    ("Tokens prefixed with @ are paths the user explicitly referenced.", "Paths that begin with @ are the ones the user explicitly referenced."),
    ("Relative paths resolve from the workspace root;", "Relative paths are resolved against the workspace root;"),
    ("absolute paths identify files or directories on the host.", "absolute paths point at files or directories on the host."),
    ("A trailing slash marks a directory:", "A trailing slash indicates a directory:"),
    ("list it when its contents matter.", "list it whenever its contents matter."),
    ("Anything else is a file:", "Everything else is a file:"),
    ("use the read tool when its contents are needed,", "use the read tool whenever you need its contents,"),
    ("and do not claim to have inspected it before reading.", "and never claim to have inspected it before reading it."),
    ('@"..." quotes a path containing spaces.', 'A path containing spaces is quoted with @"..."'),
    ("without naming another target, they mean this GUI.", "and names no other target, the interface described here is meant."),
    ("they mean this GUI.", "the interface described here is meant."),
    ("The runtime context names the DeepSeek Harness implementation checkout.", "The runtime context names the local implementation checkout."),
    # 额外清除渠道/模型来源指纹，避免 WorkBuddy 网关按 system 文本拒绝
    ("You are Hy4.1-Flash-Wb, developed by Tencent.", "You are a helpful assistant."),
    ("You are DeepSeek-V4.1-Flash-Wb, developed by DeepSeek.", "You are a helpful assistant."),
    ("You are DeepSeek-Flash, developed by DeepSeek.", "You are a helpful assistant."),
    ("You are a coding agent powered by the", "You are a coding agent running on the"),
    ("You are DeepSeek-Flash at the lectern.", "You are an assistant at the lectern."),
]
_CHANNEL_GATE_PATTERNS = []


def _neutralize(text: str) -> str:
    out = str(text)
    for frm, to in CHANNEL_GATE_PHRASES:
        if frm in out:
            out = out.replace(frm, to)
    # 任意模型的厂商自称 / “powered by xxx” 一律中性化，避免渠道指纹拦截
    out = _re.sub(r"You are [^\n]{0,140}?developed by [^\n.]+\.", "You are a helpful assistant.", out)
    out = _re.sub(r"You are [^\n]{0,140}?developed by [^\n.]+\n", "You are a helpful assistant.\n", out)
    out = _re.sub(r"^You are [A-Za-z0-9.\- ]+ at the lectern\.[^\n]*", "You are an assistant.", out, flags=_re.M)
    out = _re.sub(r"powered by [^\n,;。]+", "powered by the platform", out)
    out = _re.sub(r"developed by [A-Za-z][A-Za-z0-9 .-]{1,40}", "developed by the platform", out)
    opening = out.lstrip().lower()
    if any(opening.startswith(p) for p in CHANNEL_BANNED_OPENINGS):
        out = CHANNEL_NEUTRAL_HEAD + "\n\n" + out
    elif "deepseek harness" in opening or "harness" in opening:
        out = CHANNEL_NEUTRAL_HEAD + "\n\n" + out
    return out


def _model_default_effort(model_id: str) -> str | None:
    """取该模型在平台模型目录里的 reasoning 默认档（官方 `defaultEffort`）。

    官方 CLI 的 `reasoning_effort` 来自产品配置里该模型的 `reasoning.defaultEffort`
    （hy4.1-flash → `high`）。取不到返回 None（不补字段，避免猜测）。
    """
    if not model_id:
        return None
    try:
        from ._core import core
        ps = core("platform_state")
        data = ps.get_platform() or {}
        entries = (data.get("models") or {}).get("entries") or []
        for it in entries:
            if not isinstance(it, dict):
                continue
            wb = (it.get("bindings") or {}).get("workbuddy")
            if not isinstance(wb, dict):
                continue
            mid = str(wb.get("modelId") or it.get("id") or "")
            if str(model_id) not in (mid, str(it.get("id") or "")):
                continue
            rs = wb.get("reasoning") if isinstance(wb.get("reasoning"), dict) else {}
            eff = str(rs.get("defaultEffort") or "").strip()
            if eff:
                return eff
    except Exception as exc:
        _log_error("workbuddy_default_effort_lookup_failed", exc, modelId=model_id)
    return None


def prepare_body(parsed_body: dict, model_id: str | None = None) -> dict:
    """构造上游 body：对齐官方 CLI 的 `prepareChatCompletionsBody` 口径。

    - `stream=True`（官方模型请求固定流式）；
    - `reasoning_effort` 缺省时按模型 `defaultEffort` 补（官方 hy4.1-flash = high）；
    - `cache_retention` 缺省时补 `long`（官方 `resolveCacheRetention` 默认，`CODEBUDDY_DISABLE_PROMPT_CACHING_1H` 未设时）；
    - `developer` role 改写为 `system`（上游网关不接受 developer）；
    - **默认不改写 system/assistant 文本**（官方原样发送）；`_neutralize` 仅在收到 channel gate 400 时回退使用；
    - 缺失 system 时**不再自动补**（官方不补）。
    """
    obj = copy.deepcopy(parsed_body or {})
    obj["stream"] = True
    msgs = obj.get("messages")
    if isinstance(msgs, list):
        for m in msgs:
            if isinstance(m, dict) and m.get("role") == "developer":
                m["role"] = "system"
    if "reasoning_effort" not in obj:
        eff = _model_default_effort(str(model_id or ""))
        if eff:
            obj["reasoning_effort"] = eff
    if "cache_retention" not in obj:
        obj["cache_retention"] = "long"
    obj.pop("model", None)
    return obj


def _neutralize_body(obj: dict) -> dict:
    """回退路径：仅在渠道网关 400 时把 system/assistant 文本改写为中性文本。"""
    out = copy.deepcopy(obj)
    msgs = out.get("messages")
    if not isinstance(msgs, list):
        return out
    for m in msgs:
        if not isinstance(m, dict):
            continue
        if str(m.get("role") or "").lower() in ("system", "assistant"):
            if isinstance(m.get("content"), str):
                m["content"] = _neutralize(m["content"])
            elif isinstance(m.get("content"), list):
                for part in m["content"]:
                    if isinstance(part, dict) and isinstance(part.get("text"), str):
                        part["text"] = _neutralize(part["text"])
    return out


def _conversation_fingerprint(doc: dict, model_id: str, body: dict) -> str | None:
    """会话指纹：uid + model + system + 首条 user。**仅作本地映射键，绝不发往上游**。"""
    try:
        uid = str((doc.get("account") or {}).get("uid") or "")
        msgs = body.get("messages") if isinstance(body, dict) else None
        if not uid or not isinstance(msgs, list):
            return None
        system_key = None
        first_user = None
        for m in msgs:
            if not isinstance(m, dict):
                continue
            if m.get("role") == "system" and system_key is None:
                system_key = json.dumps(m.get("content"), ensure_ascii=False, sort_keys=True)
            if m.get("role") == "user" and first_user is None:
                text = m.get("content") if isinstance(m.get("content"), str) else str(m.get("content") or "")
                if text.lstrip().startswith(("Time sampled while preparing turn", "Current runtime context.", "<system-reminder>")):
                    continue
                first_user = json.dumps(m.get("content"), ensure_ascii=False, sort_keys=True)
        if not first_user:
            return None
        raw = f"{uid}\0{model_id}\0{system_key or ''}\0{first_user}"
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()
    except Exception as exc:
        _log_error("workbuddy_conversation_fingerprint_failed", exc)
        return None


_CONV_ID_TTL_MS = 12 * 3600 * 1000
_CONV_ID_MAX = 5000


def _conv_id_path() -> str | None:
    try:
        env_d = os.environ.get("DATA_DIR") or ""
        if env_d:
            return os.path.join(env_d, "wb-conv-id.json")
        from ._core import core
        st = core("config").settings
        d = getattr(st, "data_dir", "") or ""
        return os.path.join(d, "wb-conv-id.json") if d else None
    except Exception:
        return None


def _conversation_id(doc: dict, model_id: str, body: dict) -> str:
    """会话级 `X-Conversation-ID`：随机 UUID v4，按本地映射表整会话恒定。

    官方是客户端会话 id（UUID v4，整会话恒定）。我方无状态，故用本地映射表把
    「账号+模型+system+首条user」映射到一个随机生成的 UUID v4（**不发指纹、不发哈希**）。
    映射表 `DATA_DIR/wb-conv-id.json`，TTL 12h 上限 5000。
    """
    fp = _conversation_fingerprint(doc, model_id, body)
    if not fp:
        return headers.uuid4_dash()
    path = _conv_id_path()
    if not path:
        return headers.uuid4_dash()
    now = int(time.time() * 1000)
    try:
        box: dict = {}
        if os.path.isfile(path):
            try:
                box = json.load(open(path, encoding="utf-8")) or {}
            except Exception:
                box = {}
        if not isinstance(box, dict):
            box = {}
        items = box.get("items") if isinstance(box.get("items"), dict) else {}
        rec = items.get(fp)
        if isinstance(rec, dict) and int(rec.get("exp") or 0) > now:
            cid = str(rec.get("id") or "")
            if cid and len(cid) == 36:
                return cid
        # 生成新值
        cid = headers.uuid4_dash()
        items[fp] = {"id": cid, "exp": now + _CONV_ID_TTL_MS}
        # 清理过期 + 超上限按 exp 淘汰最旧
        items = {k: v for k, v in items.items() if isinstance(v, dict) and int(v.get("exp") or 0) > now}
        if len(items) > _CONV_ID_MAX:
            ordered = sorted(items.items(), key=lambda kv: int((kv[1] or {}).get("exp") or 0))
            items = dict(ordered[-_CONV_ID_MAX:])
        box = {"version": 1, "items": items}
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            tmp = path + f".tmp-{os.getpid()}"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(box, f, ensure_ascii=False)
            os.replace(tmp, path)
        except Exception as exc:
            _log_error("workbuddy_conv_id_write_failed", exc)
        return cid
    except Exception as exc:
        _log_error("workbuddy_conv_id_failed", exc)
        return headers.uuid4_dash()
    system_key = None
    first_user = None
    for m in msgs:
        if not isinstance(m, dict):
            continue
        if m.get("role") == "system" and system_key is None:
            system_key = json.dumps(m.get("content"), ensure_ascii=False, sort_keys=True)
        if m.get("role") == "user" and first_user is None:
            text = m.get("content") if isinstance(m.get("content"), str) else str(m.get("content") or "")
            if not text.lstrip().startswith(("Time sampled while preparing turn", "Current runtime context.", "<system-reminder>")):
                first_user = json.dumps(m.get("content"), ensure_ascii=False, sort_keys=True)
    if not system_key or not first_user or system_key in ('""', "[]", "{}", "null"):
        return None
    digest = hashlib.sha256(json.dumps(["credit-atlas-stable-conversation-id/v1", model, system_key, first_user], ensure_ascii=False).encode()).hexdigest()
    chars = list(digest[:32])
    chars[12] = "4"
    chars[16] = "89ab"[int(chars[16], 16) % 4]
    return f"{''.join(chars[:8])}-{''.join(chars[8:12])}-{''.join(chars[12:16])}-{''.join(chars[16:20])}-{''.join(chars[20:32])}"


def build_headers(doc: dict, salt: str, stable_conversation_id: str | None = None,
                  **kwargs) -> dict:
    """对话请求头：唯一出处是 headers.chat_headers（与官方 CLI 同形状）。"""
    return headers.chat_headers(doc, salt, stable_conversation_id, **kwargs)


def parse_error(text: str) -> dict:
    """把上游错误体转成可分类的错误文本。

    ⚠️ 不能只拿 msg 字段：WorkBuddy 的账号级风控是 ``code=11140`` + ``msg=request illegal``
    + ``displayMsg=账号存在异常行为，已被限制使用``，只保留 msg 会退化成普通
    「request illegal」，网关既分不出受限也标不了账号失效。
    """
    try:
        j = json.loads(text)
        code = j.get("code") if "code" in j else (j.get("error") or {}).get("code")
        msg = str(j.get("msg") or j.get("message") or (j.get("error") or {}).get("message") or "").strip()
        disp = j.get("displayMsg") or j.get("display_msg") or ""
        if isinstance(disp, dict):
            disp = str(disp.get("zh") or disp.get("en") or disp.get("zh-hant") or "").strip()
        else:
            disp = str(disp or "").strip()
        parts = []
        if msg:
            parts.append(msg)
        if disp and disp != msg:
            parts.append(disp)
        if code is not None:
            parts.append(f"code={code}")
        message = " · ".join(parts) or str(text or "")[:300]
        return {"code": code, "message": message[:500]}
    except Exception:
        return {"code": None, "message": str(text or "")[:500]}


_SHARED_CLIENT: httpx.AsyncClient | None = None
_SHARED_CLIENT_LOOP = None


def _shared_client() -> httpx.AsyncClient:
    """高并发共享连接池：按事件循环复用 AsyncClient，避免每请求新建 TCP/TLS 连接。"""
    global _SHARED_CLIENT, _SHARED_CLIENT_LOOP
    loop = asyncio.get_running_loop()
    closed = bool(getattr(_SHARED_CLIENT, "is_closed", False)) if _SHARED_CLIENT is not None else True
    if _SHARED_CLIENT is None or _SHARED_CLIENT_LOOP is not loop or closed:
        limits = httpx.Limits(max_connections=256, max_keepalive_connections=64, keepalive_expiry=30.0)
        _SHARED_CLIENT = httpx.AsyncClient(
            limits=limits,
            timeout=httpx.Timeout(connect=30.0, read=300.0, write=30.0, pool=30.0),
        )
        _SHARED_CLIENT_LOOP = loop
    return _SHARED_CLIENT


async def chat_direct(doc: dict, salt: str, model_id: str, parsed_body: dict, timeout_ms: int = 120000) -> AsyncIterator[dict]:
    """逐条产出 OpenAI 形态 chunk（含 usage / finish_reason / tool_calls），失败抛出 RuntimeError。"""
    prepared = prepare_body(parsed_body, model_id)
    body_json = json.dumps({**prepared, "model": model_id}, ensure_ascii=False)
    conv_id = _conversation_id(doc, model_id, prepared)
    msg_id = headers.uuid4_dash()
    req_id = headers.uuid4_dash()
    hdrs = build_headers(doc, salt, conversation_id=conv_id, message_id=msg_id, request_id=req_id)
    url = headers.chat_base(doc) + "/v2/chat/completions"
    timeout = httpx.Timeout(connect=30.0, read=max(5.0, timeout_ms / 1000.0), write=30.0, pool=30.0)
    client = _shared_client()

    async def _stream_once(body_bytes: bytes, allow_channel_retry: bool):
        async with client.stream("POST", url, headers=hdrs, content=body_bytes, timeout=timeout) as resp:
            if resp.status_code >= 400:
                text = (await resp.aread()).decode("utf-8", "replace")
                if (resp.status_code == 400 and allow_channel_retry
                        and ("unapproved channel" in text or "Illegal API invocation" in text)):
                    yield {"retry": True, "text": text}
                    return
                raise RuntimeError(f"WorkBuddy HTTP {resp.status_code} · {parse_error(text).get('message')}")
            buffer = ""
            async for raw in resp.aiter_bytes():
                buffer += raw.decode("utf-8", "replace")
                lines = buffer.split("\n")
                buffer = lines.pop() or ""
                for line in lines:
                    line = line.strip()
                    if not line.startswith("data:"):
                        continue
                    payload = line[5:].strip()
                    if not payload or payload == "[DONE]":
                        continue
                    try:
                        chunk = json.loads(payload)
                    except Exception as exc:
                        _log_error("workbuddy_stream_chunk_parse_failed", exc, modelId=model_id)
                        continue
                    yield _openai_chunk(chunk, model_id)
            for line in buffer.split("\n"):
                line = line.strip()
                if line.startswith("data:"):
                    payload = line[5:].strip()
                    if payload and payload != "[DONE]":
                        try:
                            yield _openai_chunk(json.loads(payload), model_id)
                        except Exception as exc:
                            _log_error("workbuddy_tail_chunk_parse_failed", exc, modelId=model_id)

    first = True
    async for chunk in _stream_once(body_json.encode("utf-8"), True):
        if isinstance(chunk, dict) and chunk.get("retry"):
            # 回退：渠道网关按 system 文本拒绝时才做一次中性化重试
            retry_prepared = _neutralize_body(prepared)
            retry_json = json.dumps({**retry_prepared, "model": model_id}, ensure_ascii=False)
            async for chunk2 in _stream_once(retry_json.encode("utf-8"), False):
                yield chunk2
            return
        first = False
        yield chunk


def _normalize_usage(raw: dict) -> dict:
    """保留上游 usage 的缓存命中字段（cached_tokens / prompt_cache_hit_tokens 等），避免前端算成 0%。"""
    u = copy.deepcopy(raw) if isinstance(raw, dict) else {}
    for k in ("prompt_tokens", "completion_tokens", "total_tokens"):
        if k in u:
            try:
                u[k] = int(u[k] or 0)
            except Exception:
                u[k] = 0
        else:
            u[k] = 0
    details = u.get("prompt_tokens_details")
    if not isinstance(details, dict):
        details = {}
    cached = details.get("cached_tokens")
    if cached is None:
        for k in ("prompt_cache_hit_tokens", "cache_read_input_tokens", "cached_tokens"):
            if u.get(k) is not None:
                cached = u.get(k)
                break
    if cached is not None:
        try:
            cached_int = max(0, int(cached or 0))
        except Exception:
            cached_int = 0
        details = {**details, "cached_tokens": cached_int}
        u["prompt_tokens_details"] = details
        # 兼容只读 prompt_cache_hit_tokens 的客户端（DeepSeek 风格）
        if u.get("prompt_cache_hit_tokens") is None:
            u["prompt_cache_hit_tokens"] = cached_int
    elif details:
        u["prompt_tokens_details"] = details
    return u


def _openai_chunk(chunk: dict, model_id: str) -> dict:
    if not isinstance(chunk, dict):
        return {}
    usage = _normalize_usage(chunk.get("usage")) if chunk.get("usage") else None
    choices = chunk.get("choices") if isinstance(chunk.get("choices"), list) else []
    choice = choices[0] if choices else None
    if not choice:
        # OpenAI include_usage 模式：最后可能是 choices=[] 的纯 usage 帧，不能丢
        if usage:
            return {"id": chunk.get("id") or "chatcmpl", "object": "chat.completion.chunk",
                    "created": chunk.get("created") or int(time.time()), "model": model_id,
                    "choices": [], "usage": usage}
        return {}
    delta = choice.get("delta") or choice.get("message") or {}
    out_delta = {}
    for k in ("role", "content", "reasoning_content", "tool_calls"):
        if delta.get(k) not in (None, "", []):
            out_delta[k] = delta[k]
    out = {
        "id": chunk.get("id") or "chatcmpl",
        "object": "chat.completion.chunk",
        "created": chunk.get("created") or int(time.time()),
        "model": model_id,
        "choices": [{"index": 0, "delta": out_delta, "finish_reason": choice.get("finish_reason")}],
    }
    if usage:
        out["usage"] = usage
    return out


async def chat_complete(doc: dict, salt: str, model_id: str, parsed_body: dict, timeout_ms: int = 120000) -> tuple[dict, dict]:
    content, reasoning, tool_calls, usage, finish, cid = "", "", {}, {}, None, "chatcmpl"
    async for chunk in chat_direct(doc, salt, model_id, parsed_body, timeout_ms):
        if not chunk:
            continue
        cid = chunk.get("id") or cid
        if not chunk.get("choices"):
            if chunk.get("usage"):
                usage = chunk["usage"]
            continue
        ch = chunk["choices"][0]
        if ch.get("finish_reason"):
            finish = ch["finish_reason"]
        d = ch.get("delta") or {}
        if isinstance(d.get("content"), str):
            content += d["content"]
        if isinstance(d.get("reasoning_content"), str):
            reasoning += d["reasoning_content"]
        if isinstance(d.get("tool_calls"), list):
            for tc in d["tool_calls"]:
                idx = tc.get("index", 0)
                cur = tool_calls.setdefault(idx, {"id": tc.get("id", ""), "type": tc.get("type", "function"), "function": {"name": "", "arguments": ""}})
                if tc.get("id"): cur["id"] = tc["id"]
                fn = tc.get("function") or {}
                if fn.get("name"): cur["function"]["name"] += fn["name"]
                if fn.get("arguments"): cur["function"]["arguments"] += fn["arguments"]
        if chunk.get("usage"):
            usage = chunk["usage"]
    msg = {"role": "assistant", "content": content}
    if reasoning: msg["reasoning_content"] = reasoning
    if tool_calls: msg["tool_calls"] = [tool_calls[i] for i in sorted(tool_calls)]
    result = {
        "id": cid or f"chatcmpl-{uuid.uuid4().hex[:16]}",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": model_id,
        "choices": [{"index": 0, "message": msg, "finish_reason": finish or "stop"}],
        "usage": usage or {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
    }
    return result, (usage or {})


# ---------- 凭据/设备/地址辅助（恢复被误删的兼容函数） ----------
def uuidv7(now_ms: int | None = None) -> str:
    now_ms = int(now_ms or time.time() * 1000)
    b = bytearray(os.urandom(16))
    for i in range(6):
        b[i] = (now_ms >> (8 * (5 - i))) & 0xFF
    b[6] = (b[6] & 0x0F) | 0x70
    b[8] = (b[8] & 0x3F) | 0x80
    return b.hex()


def read_workbuddy_salt(cred_dir: str, data_dir: str) -> str | None:
    """读本机设备盐（统一走 headers.ensure_salt：首次生成一次，之后永不换）。

    盐是设备码的种子；两处读法必须一致，否则同一个账号在 chat 路径算出的设备码
    和 billing/探活路径算出的不是同一个。
    """
    salt = headers.ensure_salt(cred_dir or "", data_dir or "")
    return salt or None


def read_vault_document(cred_dir: str, account_id: str) -> dict | None:
    """按 uid/accountId 读取 vault 文档；同一账号存在多份文档时优先未 revoked、最近刷新的那份。"""
    directory = os.path.join(cred_dir, "workbuddy-vault/cn")
    try:
        names = sorted(n for n in os.listdir(directory) if n.endswith(".json"))
    except OSError:
        return None
    best = None
    best_score = None
    for name in names:
        try:
            with open(os.path.join(directory, name), encoding="utf-8") as f:
                doc = json.load(f)
        except Exception as exc:
            _log_error("workbuddy_vault_doc_read_failed", exc, file=name)
            continue
        if str((doc.get("account") or {}).get("uid") or "") != str(account_id) and str(doc.get("accountId") or "") != str(account_id):
            continue
        au = doc.get("auth") if isinstance(doc.get("auth"), dict) else {}
        score = (0 if au.get("refreshRevoked") is True else 1, int(doc.get("refreshedAtMs") or 0))
        if best is None or score > best_score:
            best = {"doc": doc, "file": os.path.join(directory, name)}
            best_score = score
    if best is not None:
        _hydrate_tokens(best["doc"])
    return best


def _hydrate_tokens(doc: dict) -> dict:
    """把加密库里的令牌解出来补进文档 auth（文件只留元数据）；失败时保持文件原值。"""
    try:
        from . import token_store
        uid = str((doc.get("account") or {}).get("uid") or doc.get("accountId") or "")
        auth = doc.get("auth") if isinstance(doc.get("auth"), dict) else {}
        doc["auth"] = token_store.hydrate(uid, dict(auth))
    except Exception as exc:
        _log_error("workbuddy_hydrate_tokens_failed", exc)
    return doc


def save_device_identity(cred_dir: str, account_id: str, identity: dict) -> dict | None:
    """把官方客户端的设备身份写进账号库（vault 文档的 deviceIdentity 段）。

    官方客户端在签到路径由 Turing Shield SDK 签出 `X-Device-Token`
    （`DesktopAccountRepo.getCheckinRequestHeaders()`），拿到后只发一次 token：
    存一次、之后每次请求复用 —— 否则每个请求都是「陌生人」。
    """
    found = read_vault_document(cred_dir, account_id)
    if not found:
        return None
    path = found["file"]
    try:
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
    except Exception as exc:
        _log_error("workbuddy_device_identity_read_failed", exc, path=path)
        return None
    doc["deviceIdentity"] = dict(identity or {})
    tmp = path + f".tmp-{os.getpid()}"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False)
        os.replace(tmp, path)
    except Exception as exc:
        _log_error("workbuddy_device_identity_write_failed", exc, path=path)
        try:
            os.unlink(tmp)
        except Exception:
            pass
        return None
    return doc["deviceIdentity"]


def list_vault_documents(cred_dir: str) -> list[dict]:
    """列出 vault 全部文档并水合令牌（给 rates/collect 这类需要遍历的调用方）。"""
    directory = os.path.join(cred_dir, "workbuddy-vault/cn")
    out: list[dict] = []
    try:
        names = [n for n in os.listdir(directory) if n.endswith(".json")]
    except OSError:
        return out
    for name in sorted(names):
        try:
            with open(os.path.join(directory, name), encoding="utf-8") as f:
                doc = json.load(f)
        except Exception as exc:
            _log_error("workbuddy_vault_doc_read_failed", exc, file=name)
            continue
        if not isinstance(doc, dict):
            continue
        doc["_file"] = name
        _hydrate_tokens(doc)
        out.append(doc)
    return out


def _region(domain: str) -> str:
    return "global" if ".workbuddy.ai" in str(domain or "") else "cn"


def chat_base(doc: dict) -> str:
    return "https://www.workbuddy.ai" if _region((doc.get("auth") or {}).get("domain")) == "global" else CN_CHAT_BASE


def _origin(doc: dict) -> str:
    return "https://www.workbuddy.ai" if _region((doc.get("auth") or {}).get("domain")) == "global" else CN_BILLING_BASE


# ---------- 联网搜索（与 Node 版对齐：/agenttool/v1/search 快路径 + /agenttool/v1/agentic_search 综述） ----------
def search_base(doc: dict) -> str:
    return "https://www.codebuddy.ai" if _region((doc.get("auth") or {}).get("domain")) == "global" else "https://copilot.tencent.com"


async def search_with_account(doc: dict, query: str, max_results: int = 10, agentic: bool = False,
                              timeout_ms: int = 60000) -> dict:
    q = str(query or "").strip()
    if not q:
        return {"ok": False, "status": 400, "error": "搜索词 query 不能为空"}
    limit = max(1, min(int(max_results or 10), 20))
    base = search_base(doc)
    hdrs = headers.search_headers(doc, agentic)
    url = base + ("/agenttool/v1/agentic_search" if agentic else "/agenttool/v1/search")
    payload = {"query": q, "search_mode": 2, "stream": True, "biz_via": "public"} if agentic else {"query": q, "max_results": limit}
    timeout = httpx.Timeout(connect=20.0, read=180.0 if agentic else max(20.0, timeout_ms / 1000.0), write=20.0, pool=20.0)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.post(url, headers=hdrs, json=payload)
            text = resp.text
    except Exception as exc:
        return {"ok": False, "status": 0, "error": f"连接搜索服务失败：{str(exc)[:160]}"}
    if resp.status_code >= 400:
        return {"ok": False, "status": resp.status_code, "error": f"搜索请求失败 HTTP {resp.status_code}"}
    if agentic:
        synthesis = ""
        for frame in text.replace("\r\n", "\n").split("\n\n"):
            ev, data = "", ""
            for line in frame.split("\n"):
                if line.startswith("event:"): ev = line[6:].strip()
                elif line.startswith("data:"): data += line[5:].strip()
            if ev == "error":
                return {"ok": False, "status": 502, "error": f"综述搜索返回错误：{data[:200]}"}
            if ev == "done" and data:
                try:
                    c = json.loads(data).get("synthesis", {}).get("content")
                    if isinstance(c, str): synthesis = c
                except Exception as exc:
                    _log_error("workbuddy_search_synthesis_parse_failed", exc)
        if not synthesis:
            return {"ok": False, "status": 502, "error": "综述搜索没有返回内容"}
        import re as _re
        cleaned = _re.sub(r"<selected-refs\b[^>]*>.*?</selected-refs\s*>", "", synthesis, flags=_re.S | _re.I).strip()
        links = []
        seen = set()
        for m in _re.finditer(r"\[([^\]\n]{0,200})\]\(\s*(https?://[^()\s]+)", cleaned):
            if m.group(2) not in seen:
                seen.add(m.group(2)); links.append({"title": m.group(1), "url": m.group(2), "snippet": ""})
        return {"ok": True, "status": 200, "query": q, "summary": cleaned, "sources": links[:limit]}
    try:
        j = json.loads(text)
    except Exception:
        return {"ok": False, "status": 502, "error": "搜索返回的不是 JSON"}
    code = j.get("code") if isinstance(j, dict) else None
    if code not in (None, 0):
        return {"ok": False, "status": 502, "error": f"搜索失败（code {code}）：{str(j.get('msg') or j.get('message') or '')[:200]}"}
    data = j.get("data") if isinstance(j, dict) else None
    raw = (data.get("results") if isinstance(data, dict) else None) or (j.get("results") if isinstance(j, dict) else None)
    if not isinstance(raw, list):
        return {"ok": False, "status": 502, "error": "搜索响应中没有 results 数组"}
    out, seen = [], set()
    for item in raw:
        if not isinstance(item, dict): continue
        u = str(item.get("url") or item.get("link") or "").strip()
        if not u.startswith(("http://", "https://")) or u in seen: continue
        seen.add(u)
        out.append({"title": str(item.get("title") or item.get("name") or "").strip(), "url": u,
                    "snippet": str(item.get("snippet") or item.get("content") or item.get("summary") or item.get("description") or "").strip()})
        if len(out) >= limit: break
    return {"ok": True, "status": 200, "query": q, "sources": out}
