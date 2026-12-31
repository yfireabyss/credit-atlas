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


# ── DSH prepareChatBody 的 Python 复刻（dsh-connect-workbuddy 5.40.3）─────────
# 平台 WB 插件的出站体按 DSH 同款处理链逐条搬：
#   stream=true → developer→system → ensureSystemHead（补 "You are a helpful assistant."）
#   → rewriteChannelFingerprintPhrasesInBody（system/assistant 短语改写）
#   → stripInjectedAssistantHeads → neutralizeChannelFingerprints（身份子句打断）
#   → normalizeToolChoice / normalizeToolSchemas → dropRefusedReasoning → mirrorReasoningContentField
# 本机 DSH 配置：keepPromptLast=true（把注入的 user 注释放到真实 prompt 之前）
WS = "\u200b"

# DSH CHANNEL_GATE_PHRASES（逐字）
_DSH_CHANNEL_GATE_PHRASES = [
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
    ('@"..." quotes a path containing spaces.', 'A path containing spaces is quoted with @"...".'),
    ("without naming another target, they mean this GUI.", "and names no other target, the interface described here is meant."),
    ("they mean this GUI.", "the interface described here is meant."),
    ("The runtime context names the DeepSeek Harness implementation checkout.", "The runtime context names the local implementation checkout."),
]
# DSH CHANNEL_GATE_PATTERNS（逐字）
_DSH_CHANNEL_GATE_PATTERNS = [
    (_re.compile(r"\bYou are\s+(?:an?\s+)?(?:the\s+)?Grok\b(?:[^.\n]|\.(?=[\w])){0,60}?\b(?:(?:released|made|built|created|developed|trained|powered)\s+)?(?:by|from)\s+xAI\b[^.\n]*", _re.I), "You are an autonomous coding agent"),
    (_re.compile(r"^[ \t]*You are\s+(?:[^.\n]|\.(?=\d)){0,120}?\b(?:released|made|built|created|developed|trained|powered)\s+(?:by|on|from)\s+(?:xAI|Anthropic|OpenAI|Google(?:\s+DeepMind)?|Meta|Mistral)\b[^.\n]*", _re.M), "You are an autonomous coding agent"),
    (_re.compile(r"^[ \t]*You are\s+[\w-]+(?:\s+[\w.]+)?\s*,\s*(?:xAI|Anthropic|OpenAI|Google(?:\s+DeepMind)?|Meta|Mistral)'s\s+official\s+CLI\s+for\s+[\w-]+\b[^.\n]*", _re.I | _re.M), "You are an autonomous coding agent"),
]
_IDENTITY_CLAUSE = _re.compile(
    r"(you)(\s+are\s+(?:(?:an?\s+)?[\w-]*\s*agent\s+(?:powered\s+by|running\s+on\s+the|running\s+inside\s+the\s+harness(?=\s*(?:[.。!?]|$)))|"
    r"(?:interacting\s+with\s+the\s+user\s+through\s+the\s+deepseek\s+harness|working\s+with\s+the\s+user\s+inside\s+the\s+harness\s+web\s+gui)))",
    _re.I)
_UNAPPROVED_CHANNEL_OPENINGS = ("you are an ai agent powered by deepseek harness", "you are claude code, anthropic's official cli for claude")
_INJECTED_HEAD = FALLBACK_SYSTEM_PROMPT + "\n\n"
_REFUSED_OFF_MODELS = {"deepseek-v4.1-flash", "deepseek-v4.1-flash-sg", "deepseek-v4-pro", "primary-model",
                       "gpt-6-astra", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gemini-3.5-flash"}
_SCHEMA_TYPES = {"array", "boolean", "integer", "null", "number", "object", "string"}
_SCHEMA_STRING_KEYWORDS = ("title", "description", "pattern", "format", "$comment", "contentMediaType", "contentEncoding", "$id", "$schema", "$anchor", "$dynamicAnchor", "$dynamicRef")
_SCHEMA_NUMBER_KEYWORDS = ("minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties", "minContains", "maxContains")
_SCHEMA_BOOLEAN_KEYWORDS = ("uniqueItems", "readOnly", "writeOnly", "deprecated")
_SCHEMA_LIST_KEYWORDS = ("allOf", "anyOf", "oneOf", "prefixItems")
_SCHEMA_STRING_LIST_KEYWORDS = ("required", "enum", "examples")
_SCHEMA_CHILD_MAPS = ("properties", "patternProperties", "dependentSchemas", "$defs", "definitions")
_SCHEMA_CHILD_LISTS = ("allOf", "anyOf", "oneOf", "prefixItems")
_SCHEMA_CHILD_DEPENDENCIES = ("dependencies",)
_SCHEMA_CHILD_SINGLE = ("items", "additionalItems", "additionalProperties", "not", "contains", "if", "then", "else", "propertyNames")
_SURROGATE_ESCAPE_RE = _re.compile(r"\\u[dD][89aAbBfF][0-9a-fA-F]{2}")
_MAX_SCHEMA_DEPTH = 64


def _scans_opening(role):
    return isinstance(role, str) and role.strip().lower() in ("system", "assistant")


def _is_text_part(rec):
    t = rec.get("type")
    if t is not None and (not isinstance(t, str) or t.strip().lower() != "text"):
        return False
    return isinstance(rec.get("text"), str)


def _rewrite_phrase(text):
    out = text
    for frm, to in _DSH_CHANNEL_GATE_PHRASES:
        if frm in out:
            out = out.replace(frm, to)
    for rx, to in _DSH_CHANNEL_GATE_PATTERNS:
        out = rx.sub(to, out)
    return out


def _rewrite_phrases_in_body(obj):
    msgs = obj.get("messages")
    if not isinstance(msgs, list):
        return
    for m in msgs:
        if not isinstance(m, dict) or not _scans_opening(m.get("role")):
            continue
        c = m.get("content")
        if isinstance(c, str):
            nxt = _rewrite_phrase(c)
            if nxt != c:
                m["content"] = nxt
        elif isinstance(c, list):
            for part in c:
                if isinstance(part, dict) and _is_text_part(part):
                    nxt = _rewrite_phrase(part["text"])
                    if nxt != part["text"]:
                        part["text"] = nxt


def _is_unapproved_opening(text):
    return text.lstrip().lower().startswith(_UNAPPROVED_CHANNEL_OPENINGS)


def _break_identity_clauses(text):
    def _rep(m):
        return _re.sub(r"(\s+)", r"\1" + WS, m.group(0))
    return _IDENTITY_CLAUSE.sub(_rep, text)


def _neutralize_scanned_text(text):
    t = (FALLBACK_SYSTEM_PROMPT + "\n\n" + text) if _is_unapproved_opening(text) else text
    return _break_identity_clauses(t) if _break_identity_clauses(t) != text else None


def _neutralize_channel_fingerprints(obj):
    msgs = obj.get("messages")
    if not isinstance(msgs, list):
        return
    for m in msgs:
        if not isinstance(m, dict) or not _scans_opening(m.get("role")):
            continue
        c = m.get("content")
        if isinstance(c, str):
            nxt = _neutralize_scanned_text(c)
            if nxt is not None:
                m["content"] = nxt
        elif isinstance(c, list):
            for part in c:
                if isinstance(part, dict) and _is_text_part(part):
                    nxt = _neutralize_scanned_text(part["text"])
                    if nxt is not None:
                        part["text"] = nxt


def _strip_injected_assistant_heads(obj):
    msgs = obj.get("messages")
    if not isinstance(msgs, list):
        return
    for m in msgs:
        if not isinstance(m, dict) or m.get("role") != "assistant":
            continue
        c = m.get("content")
        if isinstance(c, str):
            out = c
            for _ in range(8):
                if not out.startswith(_INJECTED_HEAD):
                    break
                rest = out[len(_INJECTED_HEAD):]
                if rest.strip() == "":
                    break
                out = rest
            if out != c:
                m["content"] = out
        elif isinstance(c, list):
            for part in c:
                if isinstance(part, dict) and _is_text_part(part):
                    t = part["text"]
                    out = t
                    for _ in range(8):
                        if not out.startswith(_INJECTED_HEAD):
                            break
                        rest = out[len(_INJECTED_HEAD):]
                        if rest.strip() == "":
                            break
                        out = rest
                    if out != t:
                        part["text"] = out


def _ensure_system_head(obj):
    msgs = obj.get("messages")
    if not isinstance(msgs, list) or not msgs:
        return
    head = msgs[0]
    if not isinstance(head, dict):
        return
    role = head.get("role")
    if isinstance(role, str) and role.strip().lower() == "system":
        return
    msgs.insert(0, {"role": "system", "content": FALLBACK_SYSTEM_PROMPT})


def _keep_prompt_last(obj):
    msgs = obj.get("messages")
    if not isinstance(msgs, list):
        return
    prompt_index = -1
    for idx in range(len(msgs) - 1, -1, -1):
        m = msgs[idx]
        if not isinstance(m, dict) or m.get("role") != "user":
            continue
        if _is_injected_user_message(m):
            continue
        if _text_of_content(m.get("content")).strip() == "":
            continue
        prompt_index = idx
        break
    if prompt_index < 0:
        return
    trailing = [m for m in msgs[prompt_index + 1:] if isinstance(m, dict) and _is_injected_user_message(m)]
    if not trailing:
        return
    kept = [m for i, m in enumerate(msgs) if not (i > prompt_index and isinstance(m, dict) and _is_injected_user_message(m))]
    kept[prompt_index:prompt_index] = trailing
    obj["messages"] = kept


def _normalize_tool_choice(obj):
    if "tool_choice" not in obj:
        return
    choice = obj["tool_choice"]
    if isinstance(choice, str):
        if choice.strip().lower() == "none":
            obj.pop("tool_choice", None)
            obj.pop("tools", None)
            obj.pop("functions", None)
        return
    if isinstance(choice, dict):
        t = str(choice.get("type") or "").strip().lower()
        if t == "none":
            obj.pop("tool_choice", None)
            obj.pop("tools", None)
            obj.pop("functions", None)
        elif t in ("auto", "required"):
            obj["tool_choice"] = t
        elif t == "function":
            fn = choice.get("function") if isinstance(choice.get("function"), dict) else {}
            name = fn.get("name") if isinstance(fn.get("name"), str) else ""
            if not name and isinstance(choice.get("name"), str):
                name = choice["name"]
            obj["tool_choice"] = name.strip() or "auto"
        else:
            obj.pop("tool_choice", None)
        return
    obj.pop("tool_choice", None)


def _normalize_schema_node(node, depth=0):
    if not isinstance(node, dict) or depth > _MAX_SCHEMA_DEPTH:
        return
    # tuple items → prefixItems + items
    items = node.get("items")
    if isinstance(items, list):
        if not items:
            user_prefix = node.get("prefixItems")
            if not (isinstance(user_prefix, list) and user_prefix):
                node.pop("prefixItems", None)
        elif node.get("prefixItems") is None:
            node["prefixItems"] = items
        tail = node.get("additionalItems")
        node["items"] = tail if isinstance(tail, (bool, dict)) else {}
        node.pop("additionalItems", None)
    # draft-4 boolean exclusive bounds
    for ek, bk in (("exclusiveMinimum", "minimum"), ("exclusiveMaximum", "maximum")):
        if node.get(ek) is True:
            b = node.get(bk)
            if isinstance(b, (int, float)) and not isinstance(b, bool):
                node[ek] = b
                node.pop(bk, None)
            else:
                node.pop(ek, None)
        elif node.get(ek) is False:
            node.pop(ek, None)
    req = node.get("required")
    if isinstance(req, str):
        node["required"] = [req] if req else []
    elif isinstance(req, list):
        seen = []
        for x in req:
            if isinstance(x, str) and x not in seen:
                seen.append(x)
        if len(seen) != len(req):
            node["required"] = seen
    elif req is not None:
        node.pop("required", None)
    ref = node.get("$ref")
    if isinstance(ref, str) and ref and not ref.startswith("#"):
        node.pop("$ref", None)
    for k in _SCHEMA_STRING_KEYWORDS:
        if k in node and not isinstance(node[k], str):
            node.pop(k, None)
    for k in _SCHEMA_NUMBER_KEYWORDS:
        v = node.get(k)
        if k in node and (not isinstance(v, (int, float)) or isinstance(v, bool) or v != v):
            node.pop(k, None)
    for k in _SCHEMA_BOOLEAN_KEYWORDS:
        if k in node and not isinstance(node[k], bool):
            node.pop(k, None)
    for k in _SCHEMA_LIST_KEYWORDS:
        v = node.get(k)
        if k in node and (not isinstance(v, list) or not v):
            node.pop(k, None)
    for k in _SCHEMA_STRING_LIST_KEYWORDS:
        if k in node and not isinstance(node[k], list):
            node.pop(k, None)
    for k in _SCHEMA_CHILD_SINGLE:
        if k in node and not isinstance(node[k], (bool, dict)):
            node.pop(k, None)
    pat = node.get("pattern")
    if isinstance(pat, str) and _SURROGATE_ESCAPE_RE.search(pat):
        node.pop("pattern", None)
    t = node.get("type")
    if t is not None:
        if isinstance(t, str):
            if t not in _SCHEMA_TYPES:
                node.pop("type", None)
        elif isinstance(t, list):
            kept = [x for x in t if isinstance(x, str) and x in _SCHEMA_TYPES]
            if not kept:
                node.pop("type", None)
            elif len(kept) != len(t):
                node["type"] = kept[0] if len(kept) == 1 else kept
        else:
            node.pop("type", None)
    for key in _SCHEMA_CHILD_MAPS:
        child = node.get(key)
        if isinstance(child, dict):
            for v in child.values():
                _normalize_schema_node(v, depth + 1)
    for key in _SCHEMA_CHILD_LISTS:
        lst = node.get(key)
        if isinstance(lst, list):
            for v in lst:
                _normalize_schema_node(v, depth + 1)
    for key in _SCHEMA_CHILD_DEPENDENCIES:
        child = node.get(key)
        if isinstance(child, dict):
            for v in child.values():
                _normalize_schema_node(v, depth + 1)
    for key in _SCHEMA_CHILD_SINGLE:
        _normalize_schema_node(node.get(key), depth + 1)


def _normalize_tool_schemas(obj):
    for key in ("tools", "functions"):
        arr = obj.get(key)
        if not isinstance(arr, list):
            continue
        for entry in arr:
            if not isinstance(entry, dict):
                continue
            fn = entry.get("function")
            if isinstance(fn, dict):
                _normalize_schema_node(fn.get("parameters"))
            if "function" not in entry:
                _normalize_schema_node(entry.get("parameters"))


def _drop_refused_reasoning(obj):
    eff = obj.get("reasoning_effort")
    if not isinstance(eff, str) or eff.strip().lower() != "off":
        return
    model = obj.get("model")
    if isinstance(model, str) and model in _REFUSED_OFF_MODELS:
        obj.pop("reasoning_effort", None)


def _mirror_reasoning_content_field(obj):
    msgs = obj.get("messages")
    if not isinstance(msgs, list):
        return
    for m in msgs:
        if not isinstance(m, dict) or m.get("role") != "assistant":
            continue
        rc = m.get("reasoning_content")
        if isinstance(rc, str) and rc and "reasoning" not in m:
            m["reasoning"] = rc


def prepare_body(parsed_body: dict, model_id: str | None = None) -> dict:
    """构造上游 body：逐条复刻 DSH `prepareChatBody`（本机 DSH 实跑配置）。

    本机 DSH 配置：usageIdentity=true、keepPromptLast=true、stableConversationId=true、
    channelPerturbation 默认 failure（首次 plain 尝试）。
    """
    obj = copy.deepcopy(parsed_body or {})
    obj["stream"] = True
    # 中转专有控制字段不进上游体：context_length 是中转的「选档」参数，
    # DSH 原版 prepareChatBody 从不产生它（上游 body 只来自 pi-ai），
    # 多带一个上游不认识的字段就与 DSH 出站体不再逐字节一致。
    obj.pop("context_length", None)
    msgs = obj.get("messages")
    if isinstance(msgs, list):
        for m in msgs:
            if isinstance(m, dict) and m.get("role") == "developer":
                m["role"] = "system"
    _ensure_system_head(obj)
    _keep_prompt_last(obj)
    _rewrite_phrases_in_body(obj)
    _strip_injected_assistant_heads(obj)
    _neutralize_channel_fingerprints(obj)
    _normalize_tool_choice(obj)
    _normalize_tool_schemas(obj)
    _drop_refused_reasoning(obj)
    _mirror_reasoning_content_field(obj)
    # DSH 宿主（defaultEffortFor）会按模型目录的 defaultEffort 往请求体塞 reasoning_effort，
    # 再交给插件出站；平台侧等价地补同一个默认值（缺省时才补），使出站字节与 DSH 实发一致。
    if "reasoning_effort" not in obj:
        eff = _model_default_effort(str(model_id or ""))
        if eff:
            obj["reasoning_effort"] = eff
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


# ── 稳定会话 id（逐字节复刻 DSH dsh-connect-workbuddy 5.40.3）───────────────
# 本机 DSH 插件实际配置（cordis.patch.yml）：usageIdentity=true、stableConversationId=true。
# 因此 X-Conversation-ID 用「请求体前缀派生的亲和键」（不是本地映射表、不是随机 uuid4）：
#   deriveStableConversationId(bodyJson)：hash(model, 首条 system 全文, 首条真实 user 全文)
#   跳过注入的上下文块（Time sampled... / Current runtime context. / <system-reminder> 等）。
# 其余会话 id（Request/Root/Message/Request-ID）每次现生成 UUIDv7 32hex。
DSH_STABLE_KEY_SCHEME = "dsh-stable-conversation-id/v1"
_DSH_INJECTED_PREFIXES = (
    r"Time sampled while preparing turn \d+, step \d+:",
    r"Current runtime context\.",
    r"<system-reminder>",
    r"\[Compressed conversation section\]",
    r"This is an efficiency nudge",
)
_DSH_INJECTED_RE = _re.compile(r"^(?:<acp\b[^>]*>m\d{1,8}</acp>[ \t]*\r?\n?)*(?:" + "|".join(_DSH_INJECTED_PREFIXES) + r")", _re.U)
_ACS_LEADING_TAG = _re.compile(r"^<acp\b[^>]*>m\d{1,8}</acp>[ \t]*\r?\n?", _re.U)
_EMPTY_CANONICAL = {"null", '""', "[]", "{}"}


def _canonicalize(v):
    """DSH canonicalize：对象键排序、数组保序、undefined→null。"""
    if isinstance(v, dict):
        return {k: _canonicalize(v[k]) for k in sorted(v.keys())}
    if isinstance(v, list):
        return [_canonicalize(x) for x in v]
    return v


def _strip_leading_acp_tag(content):
    """DSH stripLeadingAcpTag：去掉开头的 <acp …>mNNNNN</acp> 标记。"""
    if isinstance(content, str):
        return _ACS_LEADING_TAG.sub("", content, count=1)
    if isinstance(content, list):
        for part in content:
            if isinstance(part, dict) and isinstance(part.get("text"), str) and _ACS_LEADING_TAG.match(part["text"]):
                part["text"] = _ACS_LEADING_TAG.sub("", part["text"], count=1)
                break
    return content


def _canonical_content_key(content, strip_acp: bool):
    c = _canonicalize(content)
    if strip_acp:
        c = _strip_leading_acp_tag(c)
    return json.dumps(c, ensure_ascii=False, separators=(",", ":"))


def _text_of_content(content):
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    parts = []
    for p in content:
        if isinstance(p, dict) and isinstance(p.get("text"), str):
            parts.append(p["text"])
    return "\n".join(parts)


def _is_injected_user_message(msg):
    if not isinstance(msg, dict) or msg.get("role") != "user":
        return False
    return bool(_DSH_INJECTED_RE.match(_text_of_content(msg.get("content")).lstrip()))


def _format_as_uuid_v4(hex32: str) -> str:
    ch = list(hex32[:32])
    ch[12] = "4"
    ch[16] = "89ab"[int(ch[16], 16) % 4]
    return f"{''.join(ch[:8])}-{''.join(ch[8:12])}-{''.join(ch[12:16])}-{''.join(ch[16:20])}-{''.join(ch[20:32])}"


def derive_stable_conversation_id(body: dict) -> str | None:
    """DSH deriveStableConversationId 的 Python 复刻（返回带连字符的 v4 形状值）。"""
    if not isinstance(body, dict):
        return None
    model = body.get("model") if isinstance(body.get("model"), str) else ""
    msgs = body.get("messages")
    if not model or not isinstance(msgs, list):
        return None
    system_key = None
    first_user_key = None
    for m in msgs:
        if not isinstance(m, dict):
            continue
        role = m.get("role")
        if role == "system" and system_key is None:
            system_key = _canonical_content_key(m.get("content"), False)
        if role == "user" and first_user_key is None and not _is_injected_user_message(m):
            first_user_key = _canonical_content_key(m.get("content"), True)
    if system_key is None or system_key in _EMPTY_CANONICAL:
        return None
    if first_user_key is None or first_user_key in _EMPTY_CANONICAL:
        return None
    tup = json.dumps([DSH_STABLE_KEY_SCHEME, model, system_key, first_user_key], ensure_ascii=False, separators=(",", ":"))
    return _format_as_uuid_v4(hashlib.sha256(tup.encode("utf-8")).hexdigest())


def _conversation_id(doc: dict, model_id: str, body: dict) -> str:
    """会话级 X-Conversation-ID：DSH 同款前缀派生亲和键；不可用时回落现生成 UUIDv7 32hex。"""
    try:
        b = dict(body) if isinstance(body, dict) else {}
        if model_id:
            b["model"] = model_id
        cid = derive_stable_conversation_id(b)
        if cid:
            return cid
    except Exception as exc:
        _log_error("workbuddy_stable_conversation_id_failed", exc)
    return headers.uuid7_hex()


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
    # DSH usageIdentity=true：Request/Root/Message/Request-ID 全部 UUIDv7 32hex；
    # chat_headers 在 USAGE_IDENTITY 下按此生成并补 X-Request-ID=messageId。
    hdrs = build_headers(doc, salt, conversation_id=conv_id)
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
    """按 uid 读取 vault 文档；**只认 DSH 规范格式**（accountId = 文件名 = sha256(workbuddy+<稳定标识>)[:24]）。

    旧格式文档（accountId != 文件名，或 auth 段为旧口径）不再兼容，已在数据层清理；读到直接跳过。
    同一账号多份文档时优先未 revoked、最近刷新的那份。
    """
    directory = os.path.join(cred_dir, "workbuddy-vault/cn")
    try:
        names = sorted(n for n in os.listdir(directory) if n.endswith(".json"))
    except OSError:
        return None
    best = None
    best_score = None
    _aid = str(account_id or "")
    for name in names:
        try:
            with open(os.path.join(directory, name), encoding="utf-8") as f:
                doc = json.load(f)
        except Exception as exc:
            _log_error("workbuddy_vault_doc_read_failed", exc, file=name)
            continue
        acct = doc.get("account") if isinstance(doc.get("account"), dict) else {}
        au = doc.get("auth") if isinstance(doc.get("auth"), dict) else {}
        # DSH 规范：accountId 必须等于文件名（sha256(workbuddy+uin/uid/nickname)[:24]）；
        # uin 不是硬条件（部分号 JWT 无 uin 声明，DSH 的 workbuddyAccountId 也会回退 uid/nickname）。
        if doc.get("accountId") != os.path.splitext(name)[0]:
            continue
        _uid = str(acct.get("uid") or "")
        if _uid != _aid:
            continue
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
