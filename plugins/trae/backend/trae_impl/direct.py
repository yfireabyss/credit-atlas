"""Trae agent-v3 直连客户端（Python 版）：AES-256-GCM 加密请求体 + SSE 解析。"""
from __future__ import annotations
import asyncio, base64, hashlib, json, os, time, uuid
from datetime import datetime
from zoneinfo import ZoneInfo
import httpx
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

def _log_error(event: str, exc: BaseException | str | None = None, **context) -> None:
    """统一错误日志（PLUGIN_SPEC 第 10 节）：插件异常不得静默 pass。"""
    try:
        from ._core import core
        core("error_log").error(event, exc, component="trae", plugin_id="trae",
                                origin="plugin", **context)
    except Exception:
        pass


ORIGIN = "https://api5-normal.mchost.guru"
CREATE_PATH = "/api/agent/v3/create_agent_task"
DEFAULT_BASE_KEY_HEX = "6195f24ca4d430f8a4833de7db8dac37d148a084e7464a351ffa68585c16b955"
TRAE_VERSION = "3.4.38"
TRAE_VERSION_CODE = "20261124"
TRAE_APP_ID = "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8"
AVAILABLE_TERMINAL_TEXT = "<available_terminal>\nNo available terminals. Running command will automatically create a new terminal.\n</available_terminal>"


def _hex_of(seed: str, length: int = 32) -> str:
    return hashlib.sha256(str(seed).encode("utf-8")).hexdigest()[:length]


def read_credentials(cred_dir: str) -> list[dict]:
    try:
        doc = json.load(open(os.path.join(cred_dir, ".trae-auth.cn.json"), encoding="utf-8"))
        return [c for c in (doc.get("credentials") or []) if isinstance(c, dict) and c.get("accessToken")]
    except Exception:
        return []


def encrypt_body(plaintext: str) -> dict:
    raw = os.getenv("TRAE_AGENT_V3_BASE_KEY", DEFAULT_BASE_KEY_HEX).strip()
    base = bytearray(bytes.fromhex(raw))
    salt = os.urandom(8)
    nonce = os.urandom(12)
    requested_at = str(int(time.time()))
    key = bytearray(base)
    for i in range(8):
        key[i] ^= salt[i]
    aad = requested_at.encode("utf-8")
    ct = AESGCM(bytes(key)).encrypt(nonce, plaintext.encode("utf-8"), aad)
    blob = nonce + ct
    return {"body": base64.b64encode(blob).decode("ascii"), "pin": salt.hex(), "requestedAt": requested_at}


def _content_text(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for p in content:
            if isinstance(p, dict):
                parts.append(str(p.get("text", "")))
            else:
                parts.append(str(p))
        return "".join(parts)
    return ""


def flatten_messages(messages: list) -> tuple[str, str]:
    system_texts, blocks = [], []
    for m in messages or []:
        if not isinstance(m, dict):
            continue
        role = str(m.get("role") or "").strip().lower()
        text = _content_text(m.get("content"))
        if role in ("system", "developer"):
            if text:
                system_texts.append(text)
            continue
        if role == "user":
            blocks.append("User: " + text)
        elif role == "assistant":
            block = "Assistant: " + text
            for call in m.get("tool_calls") or []:
                fn = (call or {}).get("function") or {}
                args = fn.get("arguments")
                if not isinstance(args, str):
                    args = json.dumps(args if args is not None else {}, ensure_ascii=False)
                block += f"\n[Assistant called tool {fn.get('name','')} (call_id={call.get('id','')}) with arguments: {args}]"
            blocks.append(block)
        elif role in ("tool", "function"):
            blocks.append(f"Tool result (call_id={m.get('tool_call_id') or m.get('call_id') or ''}{', name=' + str(m.get('name')) if m.get('name') else ''}):\n{text}")
        else:
            blocks.append(f"{role or 'user'}: {text}")
    if not blocks:
        raise ValueError("messages must contain a non-system message")
    return "\n\n".join(blocks), "\n\n".join(system_texts)


def last_user_text(messages: list) -> str:
    """本轮（最后一条 user 消息）的纯文本。

    上游 agent-v3 只对 `user_input` 字段做字节校验（上限 1 MiB：实测 1048576 字节通过、
    1048578 字节起回 403 code=4011 access_rejected [U002]），而 `render_context.variables`
    没有这个限制（实测 3 MB 正文、1,004,973 prompt_tokens 仍返回 200），而且模型确实会读
    variables 里的内容（暗号探针：历史放 variables，模型能准确答出暗号）。

    所以长对话的正确放法是：**历史进 variables，本轮进 user_input**。
    全量历史塞进 user_input 会顶到上限，表现就是「对话太长」。
    """
    for raw in reversed(messages or []):
        if not isinstance(raw, dict):
            continue
        if str(raw.get("role") or "").strip().lower() != "user":
            continue
        text = _content_text(raw.get("content"))
        if text.strip():
            return text
    return ""


def derive_conversation_id(messages: list, uid: str) -> str:
    first = ""
    for raw in messages or []:
        if not isinstance(raw, dict) or str(raw.get("role") or "").strip().lower() != "user":
            continue
        content = raw.get("content")
        if isinstance(content, str) and content.strip():
            first = content.strip()
            break
        if isinstance(content, list):
            parts = []
            for part in content:
                if isinstance(part, str):
                    parts.append(part)
                elif isinstance(part, dict):
                    if isinstance(part.get("text"), str) and part["text"]:
                        parts.append(part["text"])
                    elif (part.get("image_url") or {}).get("url") or (part.get("image") or {}).get("url"):
                        url = str((part.get("image_url") or {}).get("url") or (part.get("image") or {}).get("url"))
                        parts.append(f"[image:{hashlib.sha256(url.encode()).hexdigest()[:16]}]")
            first = "\n".join(parts).strip()
            if first:
                break
    if not first:
        return str(uuid.uuid4())
    basis = f"agent-v3-first|{uid}|{first}"
    raw = bytearray(hashlib.sha256(basis.encode("utf-8")).digest()[:16])
    raw[6] = (raw[6] & 0x0F) | 0x40
    raw[8] = (raw[8] & 0x3F) | 0x80
    h = raw.hex()
    return f"{h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:32]}"


def _tool_specs(payload: dict) -> dict:
    from . import tool_schema as _ts
    tools = payload.get("tools") if isinstance(payload, dict) else []
    # 上游对工具 schema 的校验比 JSON Schema draft-4 严格：draft-3 的 required:true
    # 和「属性映射简写」都会让整批工具 4027/400（DSH 原生 normalizeTraeToolSchema 同口径）。
    tools = _ts.normalize_tool_schemas(tools)
    names, specs = [], []
    for t in tools or []:
        fn = (t or {}).get("function") or t or {}
        name = str(fn.get("name") or "").strip()
        if not name or name in names:
            continue
        schema = "{\"type\":\"object\",\"properties\":{}}"
        if isinstance(fn.get("parameters"), str):
            try:
                schema = json.dumps(json.loads(fn["parameters"]), ensure_ascii=False)
            except Exception as exc:
                _log_error("trae_tool_schema_parse_failed", exc, tool=name)
        elif isinstance(fn.get("parameters"), dict):
            schema = json.dumps(fn["parameters"], ensure_ascii=False)
        specs.append({"name": name, "label": name, "full_label": "client_" + name,
                      "description": str(fn.get("description") or ""), "input_schema": schema})
        names.append(name)
    return {
        "servers": [{"server_name": "client", "server_label": "client", "defer_loading": False,
                     "defer_loading_server_name": "client", "tools": specs}] if specs else [],
        "names": {"client": names} if names else {},
        "available": ["client_" + n for n in names],
    }


# 上游对 user_input 的真实上限是 **1 MiB**（与 DSH 原生插件同口径）：
# 实测 `JSON.stringify(user_input)` 1048576 字节 → 200，1048578 字节 → HTTP 403
# code=4011 access_rejected [U002]。
#
# ⚠️ 4011 与真实限流**同码**，网关若把它按「限流」处理，会给每个账号+模型记一次冷却，
# 把该模型在所有账号上一起冻死（后续请求一律「所有账号当前均在限流/冷却中」）。
# 所以超限必须在**本端**拦住：先按字节预算裁剪旧历史并摘要，实在放不下才报客户端错。
#
# 2026-12-31 白天曾在本账号上测到 256 KiB 边界（261810 通过 / 262500 拒绝），与 DSH 的
# 1 MiB 不一致；该差异经修复后统一为 1 MiB，护栏阈值随之对齐。
# 阈值仍可用环境变量按账号/套餐覆盖（TRAE_MAX_USER_INPUT_BYTES）。
TRAE_MAX_USER_INPUT_BYTES = int(os.getenv("TRAE_MAX_USER_INPUT_BYTES", "1048576"))

# DSH 原生裁剪目标 980000：留出 ~68 KiB 余量，避免卡在硬边界上。
TRAE_PROMPT_TARGET_BYTES = int(os.getenv("TRAE_PROMPT_TARGET_BYTES", "980000"))
# 单次摘要请求的 user_input 预算（低于硬边界并留余量）。
TRAE_SUMMARY_CHUNK_BYTES = int(os.getenv("TRAE_SUMMARY_CHUNK_BYTES", "800000"))
# 摘要本身最终保留给模型的最大字节数，避免摘要挤掉近期对话。
TRAE_SUMMARY_MAX_BYTES = int(os.getenv("TRAE_SUMMARY_MAX_BYTES", "60000"))

# Trae 支持的 reasoning 档位（DSH 原生 TRAE_REASONING_EFFORTS 同口径）。
TRAE_REASONING_EFFORTS = ("minimal", "low", "medium", "high", "xhigh", "max")
# 上游目录里的档位名 → 对外档位名（DSH 原生 EFFORT_MAP）。
_TRAE_EFFORT_MAP = {"light": "low", "medium": "medium", "high": "high",
                    "extra_high": "xhigh", "max": "max"}


def user_input_bytes(body: dict) -> int:
    """Trae agent-v3 网关按「序列化后的 user_input 字节数」判上限（实测 1 MiB）。"""
    return len(json.dumps(body.get("user_input"), ensure_ascii=False).encode("utf-8"))


def check_user_input_size(body: dict) -> None:
    """超过上限先在本端拒绝：否则上游回 403/4011，会被误当成账号限流烧掉整个号池。"""
    n = user_input_bytes(body)
    if n >= TRAE_MAX_USER_INPUT_BYTES:
        raise RuntimeError(f"TRAE_PROMPT_TOO_LARGE {n} >= {TRAE_MAX_USER_INPUT_BYTES}")


def normalize_reasoning_effort(effort: str | None) -> str | None:
    """把上游目录里的档位名归一到对外档位名（DSH 原生 EFFORT_MAP 同口径）。"""
    text = str(effort or "").strip().lower()
    if not text:
        return None
    return _TRAE_EFFORT_MAP.get(text, text if text in TRAE_REASONING_EFFORTS else None)


def parse_reasoning_capability(raw: dict | None) -> dict:
    """从上游模型行解析 reasoning 能力（DSH 原生 parseReasoningCapability 同口径）。

    只认上游**明确列出**的档位：没列出的档位不编造。
    """
    if not isinstance(raw, dict):
        return {}
    opts = raw.get("reasoning_effort_options")
    options = opts if isinstance(opts, list) else []
    supported: list[str] = []
    for item in options:
        mapped = normalize_reasoning_effort(item) if isinstance(item, str) else None
        if mapped and mapped not in supported:
            supported.append(mapped)
    default = normalize_reasoning_effort(raw.get("default_reasoning_effort"))
    if default and default not in supported:
        default = None
    if not supported and not default:
        return {}
    return {"supported": supported, **({"default": default} if default else {})}


def _message_text(message: dict) -> str:
    from .direct import _content_text  # noqa: PLC0415 —— 同模块内取，避免循环导入
    return _content_text(message.get("content"))


def trim_single_oversized_message(text: str, limit_bytes: int) -> str:
    """单条超长消息：头尾截断（DSH 原生 issue「单条超长消息头尾截断」同口径）。

    头部保留指令与问题开头，尾部保留问题的收尾（通常是「请做什么」），中间省略。
    """
    data = text.encode("utf-8")
    if len(data) <= limit_bytes:
        return text
    head = limit_bytes * 2 // 3
    tail = limit_bytes - head
    head_text = data[:head].decode("utf-8", errors="ignore")
    tail_text = data[-tail:].decode("utf-8", errors="ignore")
    dropped = len(data) - len(head_text.encode("utf-8")) - len(tail_text.encode("utf-8"))
    return f"{head_text}\n\n…（中间省略 {dropped} 字节）…\n\n{tail_text}"


def trim_messages_to_budget(messages: list, measure, target_bytes: int) -> tuple[list, list]:
    """按字节预算裁剪最旧的消息（DSH 原生 trimMessagesToPromptBudget 同口径）。

    返回 (保留的消息, 被裁掉的消息)。裁剪从最旧开始，直到序列化后落在预算内。
    """
    kept = list(messages or [])
    dropped: list = []
    while kept and measure(kept) >= target_bytes:
        dropped.insert(0, kept.pop(0))
    return kept, dropped


def build_body(payload: dict, model: str, credential: dict, device_id: str) -> dict:
    uid = str(credential.get("userId") or "")
    if not uid:
        raise ValueError("Trae credential has no userId")
    prompt, system_prompt = flatten_messages(payload.get("messages") or [])
    # 本轮：最后一条 user 消息。历史（prompt 全文）留在 variables 里，user_input 只放本轮，
    # 这样 user_input 的字节校验不再被长对话的历史撑爆。
    current = last_user_text(payload.get("messages") or []) or prompt
    tool_info = _tool_specs(payload)
    conversation_id = derive_conversation_id(payload.get("messages") or [], uid)
    now = datetime.now(ZoneInfo("Asia/Shanghai"))
    date = now.strftime("%Y-%m-%d")
    weekday = now.strftime("%A")
    variables = {
        "agent_name": "Agent", "agent_type": "solo_agent", "is_solo_mode": True, "is_in_chat_mode": False, "is_in_plan_v2": True,
        "finish_tool_name": "finish", "response_can_be_text": True, "native_function_call": True, "is_auto_mode": False, "powered_by": model,
        "date": date, "current_time": date.replace("-", "") + " 00:00:00, " + weekday, "user_timezone": "Asia/Shanghai",
        "workspace_folder": "", "workspace_folders": "", "workspace_rule": "", "global_rule": "", "left_turns": None,
        "enable_multi_agent_reader": False, "sub_agents": None, "parent_agent_instruction": None, "user_auto_run_prompt": None,
        "custom_agent_prompt": system_prompt or None, "system_type": "Linux", "locale": "zh-cn", "language_settings": "zh-cn",
        "environment_context": "", "os_version": "Linux", "available_commands": None, "actived_environments": "", "supported_environments": "",
        "init_env_enabled": "true", "has_terminal_info": True, "max_terminals_count": 5, "available_terminals_count": 0,
        "available_terminals": AVAILABLE_TERMINAL_TEXT, "terminal_shell_type": "bash", "memory_info": None,
        "project_chat_memory_folder": "", "chat_memory_folder": "", "project_id_for_chat_memory": "", "enable_chat_memory_with_history": False,
        "enable_todo_list": True, "empty_todo_list": True, "current_filename": "", "brand": "Trae", "hash_workspace": False,
        "hash_code": 0, "hash_file": 0, "hash_folder": 0, "is_command": False, "identifier": "", "is_inline_chat": False, "badge_clickable": True,
        "workspace_path": "", "file_path": None, "is_workspace_folder_changed": False, "is_worktree": False, "home_dir": "",
        "unique_user_id": device_id or uid, "workspace_id": "", "user_data_dir": "", "skills_dir": None, "vm_session_base_dir": None,
        "work_dir": None, "upload_dir": None, "design_libraries_dir": None, "enable_terminal_tool": None, "enable_plan_mode": None,
        "language": "", "raw_input": prompt, "input": prompt, "user_input": prompt, "doc_type": "", "sandbox_mode_enabled": "true",
        "sandbox_filesystem_config": "", "sandbox_network_config": None, "ralph_loop_context": None, "is_scheduled_task": None,
    }
    query = json.dumps([{"type": "text", "data": {"content": current}}], ensure_ascii=False)
    body = {
        "agent_id": None, "tunnel_id": None, "is_custom_model": False, "provider": "", "conversation_id": conversation_id,
        "session_id": os.urandom(12).hex(), "user_id": uid, "device_id": device_id, "ide_version": TRAE_VERSION, "plugin_channel": "stable_cn",
        "agent_type": "solo_agent", "function": "solo_agent", "config_name": model, "model_name": model, "config_source": 1,
        "agent_version": "v3", "mode_type": 2, "is_solo_mode": True, "session_type": "side_chat", "permission_profile_id": "auto_approval",
        "extra": {"auth_token": credential.get("accessToken"), "user_scope": "marscode"}, "query": query,
        # user_input 只放本轮（上游对它的字节数限 1 MiB）；全量历史在 render_context.variables 里。
        "user_input": {"id": os.urandom(12).hex(), "messages": [{"type": "text", "text_content": current}]},
        "history_id_list": [], "missing_history": None,
        "available_tool_list": tool_info["available"] + [""] * max(0, 16 - len(tool_info["available"])),
        "mcp_tool_list": tool_info["servers"], "mcp_tool_name": tool_info["names"],
        "render_context": {"variables": json.dumps(variables, ensure_ascii=False), "references": {}},
        "request_seq": 1, "queue_id": None, "custom_agent_list": [], "custom_subagent_info": {},
        "extra_config": {"disable_parallel_agent": True, "enable_todo_list": True, "enable_core_memory": False,
                         "enable_ask_user_question_tool_user_config": True, "enable_init_command_user_config": False,
                         "enable_chat_memory_user_config": False, "enable_cloud_memory_client_config": False,
                         "disable_exit_plan_mode_tool": True, "visible_session_ids": None, "hooks_configured": False},
        "skill_list": [], "skill_list_changed": False, "access_type": 0, "is_remote_req": False, "mcp_folder_base_path": "",
        "enable_decouple_model_extra_config": True, "history_message_limit": 600,
        "raw_rules": ([{"file_path": "SYSTEM_INSTRUCTIONS.md", "content": system_prompt, "rule_type": "always_apply"}] if system_prompt else []),
    }
    if isinstance(payload.get("reasoning_effort"), str) and payload["reasoning_effort"]:
        # reasoning 档位要按上游**声明过的**档位归一（DSH 原生 applyReasoningEffort 同口径）：
        # 直接原样透传不认识的档位，上游可能拒或静默忽略。
        effort = normalize_reasoning_effort(payload["reasoning_effort"])
        if effort:
            body["reasoning_effort_level"] = effort
    # 客户端通过 context_length 选档：命中 max 档时显式带上 max 模式开关
    # （上游 agent-v3 对模型支持 max_mode 的会返回 __max 详情，max 档 prompt 上限约 872K）
    try:
        cl = int(payload.get("context_length") or 0)
    except (TypeError, ValueError):
        cl = 0
    if cl >= 500000:
        body["extra_config"]["v2_max_mode_enabled"] = True
    return body


def build_headers(credential: dict, encrypted: dict) -> dict:
    """唯一出处是 trae_impl/identity.py::chat_headers。"""
    from .identity import chat_headers
    return chat_headers(credential, encrypted)


def parse_sse_events(text: str) -> list[dict]:
    out = []
    for block in (text or "").replace("\r\n", "\n").split("\n\n"):
        name = ""
        data_lines = []
        for line in block.split("\n"):
            if line.startswith("event:"):
                name = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].strip())
        if not name and not data_lines:
            continue
        raw = "\n".join(data_lines)
        try:
            data = json.loads(raw)
        except Exception:
            data = raw
        out.append({"name": name, "data": data})
    return out


def _tool_call_of_event(d: dict) -> dict | None:
    """把 Trae 的 tool_call 事件解析成 OpenAI tool_call（含 run_mcp 包装还原）。"""
    tid = str(d.get("toolcall_id") or d.get("tool_call_id") or d.get("call_id") or "")
    tname = str(d.get("tool_name") or d.get("name") or "")
    args = d.get("arguments") if d.get("arguments") is not None else d.get("args") if d.get("args") is not None else d.get("parameters") or ""
    if not isinstance(args, str):
        args = json.dumps(args, ensure_ascii=False)
    real_name, real_args = tname, args
    try:
        aj = json.loads(args) if isinstance(args, str) and args.strip().startswith("{") else None
    except Exception:
        aj = None
    if isinstance(aj, dict):
        inner = aj.get("tool_name") or aj.get("name")
        if tname in ("run_mcp", "run_mcp_tool", "call_mcp_tool", "mcp_call", "run_tool") and inner:
            real_name = str(inner)
            inner_args = aj.get("args") if "args" in aj else aj.get("arguments")
            if inner_args is None:
                inner_args = {}
            real_args = inner_args if isinstance(inner_args, str) else json.dumps(inner_args, ensure_ascii=False)
        elif tname.startswith("client_"):
            real_name = tname[len("client_"):]
    elif tname.startswith("client_"):
        real_name = tname[len("client_"):]
    if not real_name and not tid:
        return None
    return {"id": tid or f"call_{os.urandom(9).hex()}", "type": "function",
            "function": {"name": real_name, "arguments": real_args}}


def _usage_of_event(d: dict) -> dict | None:
    """token_usage 事件 → 统一 usage 字典；不像 usage 事件时返回 None。"""
    if not isinstance(d, dict) or ("prompt_tokens" not in d and "input_tokens" not in d):
        return None
    prompt = int(float(d.get("prompt_tokens", d.get("input_tokens", 0)) or 0))
    cache_read = int(float(d.get("cache_read_input_tokens", d.get("prompt_cache_hit_tokens", d.get("cached_tokens", 0))) or 0))
    cache_write = int(float(d.get("cache_creation_input_tokens", 0) or 0))
    return {"input": prompt, "output": int(float(d.get("completion_tokens", d.get("output_tokens", 0)) or 0)),
            "cacheRead": cache_read, "cacheWrite": cache_write,
            "credit": float(d.get("credits", d.get("credit", 0)) or 0),
            "prompt_tokens_details": {"cached_tokens": cache_read, "cache_write_tokens": cache_write}}


def _text_of_event(d: dict) -> tuple[str, str]:
    """thought/output/message 事件 → (正文增量, 推理增量)。"""
    t = str(d.get("thought") if d.get("thought") is not None else d.get("response") if d.get("response") is not None else d.get("content") if d.get("content") is not None else d.get("message") or "")
    r = str(d.get("reasoning_content") or d.get("reasoning") or "")
    return t, r


async def _summarize_dropped_history(credential: dict, model: str, dropped: list,
                                    timeout_ms: int = 60000) -> str | None:
    """把裁掉的旧历史摘要成一段背景（DSH 原生 summarizeDroppedHistory 同口径）。

    分块（每块 TRAE_SUMMARY_CHUNK_BYTES）逐块摘要，合并后超过 TRAE_SUMMARY_MAX_BYTES
    就再合并一次；任何一步失败都返回 None（调用方退回「已省略」提示，绝不重新越界）。
    """
    if not dropped:
        return None
    instruction = ("请把下面的对话历史压缩成一段简明的背景说明，保留仍然重要的结论、"
                   "决定、文件路径、参数与未完成事项，不要编造未出现的信息。")
    blocks: list[str] = []
    current: list[dict] = []
    current_bytes = 0
    for msg in dropped:
        text = _message_text(msg)
        size = len(text.encode("utf-8"))
        if current and current_bytes + size > TRAE_SUMMARY_CHUNK_BYTES:
            blocks.append(_flatten_for_summary(current))
            current, current_bytes = [], 0
        current.append(msg)
        current_bytes += size
    if current:
        blocks.append(_flatten_for_summary(current))

    parts: list[str] = []
    for block in blocks:
        part = await _one_summary_call(credential, model, block, instruction, timeout_ms)
        if not part:
            return None
        parts.append(part)
    combined = "\n\n".join(parts)
    if len(combined.encode("utf-8")) > TRAE_SUMMARY_MAX_BYTES:
        merged = await _one_summary_call(credential, model, combined,
                                         f"以下多段摘要请合并为一份：\n\n{combined}", timeout_ms)
        if not merged:
            return None
        combined = merged
    return combined


def _flatten_for_summary(messages: list) -> str:
    lines = []
    for m in messages:
        role = str(m.get("role") or "").strip().lower() or "user"
        lines.append(f"{role}: {m.get('content') or ''}")
    return "\n\n".join(lines)


async def _one_summary_call(credential: dict, model: str, text: str, instruction: str,
                            timeout_ms: int) -> str:
    """一次摘要请求（走同一条 agent-v3 通道，模型用便宜的同族模型）。"""
    from .identity import credential_device_id
    summary_payload = {"messages": [{"role": "user", "content": f"{text}\n\n{instruction}"}],
                       "max_tokens": 512}
    try:
        device_id = credential_device_id(credential)
        body_obj = build_body(summary_payload, model, credential, device_id)
        if user_input_bytes(body_obj) >= TRAE_MAX_USER_INPUT_BYTES:
            return ""
        encrypted = encrypt_body(json.dumps(body_obj, ensure_ascii=False))
        headers = build_headers(credential, encrypted)
        timeout = httpx.Timeout(connect=30.0, read=max(5.0, timeout_ms / 1000.0), write=30.0, pool=30.0)
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.post(ORIGIN + CREATE_PATH, headers=headers,
                                     content=encrypted["body"].encode())
        if resp.status_code >= 400:
            return ""
        out = ""
        for ev in parse_sse_events(resp.text):
            d = ev["data"] if isinstance(ev["data"], dict) else {}
            if ev["name"] in ("thought", "output", "message"):
                out += _text_of_event(d)[0]
        return out.strip()
    except Exception as exc:
        _log_error("trae_summary_call_failed", exc)
        return ""


def _rebuild_with_prefix(payload: dict, model: str, credential: dict, device_id: str,
                          prefix: list[dict], kept: list | None = None) -> dict:
    """把前缀（摘要/提示）拼到**裁剪后**的消息前面重建请求体。

    ⚠️ 必须用裁剪后的 kept：带上前缀时若仍用原始 messages，被裁掉的历史会被原样带回去，
    请求体重新越界，降级就白做了。
    """
    messages = list(kept) if kept is not None else list(payload.get("messages") or [])
    return build_body({**payload, "messages": prefix + messages}, model, credential, device_id)


async def build_body_with_degradation(payload: dict, model: str, credential: dict, device_id: str) -> tuple[dict, dict]:
    """构造请求体；超限时按「裁剪旧历史 → 摘要 → 重建」降级（DSH 原生同口径）。

    返回 (body, info)，info 记录降级情况：
      {"degraded": bool, "dropped": int, "summarized": bool}
    """
    body = build_body(payload, model, credential, device_id)
    info = {"degraded": False, "dropped": 0, "summarized": False}
    if user_input_bytes(body) < TRAE_MAX_USER_INPUT_BYTES:
        return body, info

    def measure(msgs: list) -> int:
        try:
            return user_input_bytes(build_body({**payload, "messages": msgs}, model, credential, device_id))
        except Exception:
            return TRAE_MAX_USER_INPUT_BYTES

    kept, dropped = trim_messages_to_budget(payload.get("messages") or [], measure,
                                             TRAE_PROMPT_TARGET_BYTES)
    if not dropped:
        # 裁不动（单条消息就超限）→ 头尾截断那条超长消息
        trimmed_msgs = []
        for m in kept:
            text = _message_text(m)
            limit = max(1024, TRAE_PROMPT_TARGET_BYTES // 2)
            if len(text.encode("utf-8")) > limit:
                m = {**m, "content": trim_single_oversized_message(text, limit)}
            trimmed_msgs.append(m)
        body = build_body({**payload, "messages": trimmed_msgs}, model, credential, device_id)
        info["degraded"] = True
        info["dropped"] = 0
        return body, info

    # 被裁掉的旧历史 → 摘要 → 作为前缀放回；放不下就退化为简短提示，再不行就不加前缀
    prefix: list[dict] = []
    summary = None
    try:
        summary = await _summarize_dropped_history(credential, model, dropped)
    except Exception as exc:
        _log_error("trae_history_summarize_failed", exc)
    if summary:
        prefix = [{"role": "user", "content": f"[更早的 {len(dropped)} 条历史消息已压缩为以下摘要，作为已确立的背景继续使用]\n{summary}"}]
        info["summarized"] = True
    else:
        prefix = [{"role": "user", "content": f"[更早的 {len(dropped)} 条历史消息因服务端请求体上限已省略]"}]
    candidate = _rebuild_with_prefix(payload, model, credential, device_id, prefix, kept)
    if user_input_bytes(candidate) >= TRAE_MAX_USER_INPUT_BYTES and prefix:
        notice = [{"role": "user", "content": f"[更早的 {len(dropped)} 条历史消息因服务端请求体上限已省略]"}]
        candidate = _rebuild_with_prefix(payload, model, credential, device_id, notice, kept)
        prefix = notice
        info["summarized"] = False
    if user_input_bytes(candidate) >= TRAE_MAX_USER_INPUT_BYTES and prefix:
        candidate = _rebuild_with_prefix(payload, model, credential, device_id, [], kept)
        prefix = []
    info["degraded"] = True
    info["dropped"] = len(dropped)
    return candidate, info


async def chat_direct(credential: dict, model: str, payload: dict, timeout_ms: int = 180000) -> dict:
    # 设备身份的唯一来源：trae_impl/identity.py（桌面 storage.json → CLI 身份），
    # 与 DSH 原生 Trae 插件同一链路。不再有 uid/hash 等第二条派生路径。
    from .identity import credential_device_id
    device_id = credential_device_id(credential)
    body_obj, _info = await build_body_with_degradation(payload, model, credential, device_id)
    check_user_input_size(body_obj)
    encrypted = encrypt_body(json.dumps(body_obj, ensure_ascii=False))
    headers = build_headers(credential, encrypted)
    timeout = httpx.Timeout(connect=30.0, read=max(5.0, timeout_ms / 1000.0), write=30.0, pool=30.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        resp = await client.post(ORIGIN + CREATE_PATH, headers=headers, content=encrypted["body"].encode())
        text = resp.text
    if resp.status_code >= 400:
        msg = text[:300]
        try:
            j = json.loads(text)
            if j.get("message") or j.get("error"):
                msg = f"code={j.get('code','')} {j.get('message') or json.dumps(j.get('error'), ensure_ascii=False)}"
        except Exception as exc:
            _log_error("trae_error_body_parse_failed", exc, status=resp.status_code)
        raise RuntimeError(f"Trae HTTP {resp.status_code} · {msg[:240]}")
    events = parse_sse_events(text)
    content, reasoning, tool_calls = "", "", []
    usage = {"input": 0, "output": 0}
    finish_reason = "stop"
    for ev in events:
        d = ev["data"] if isinstance(ev["data"], dict) else {}
        name = ev["name"]
        if name in ("thought", "output", "message"):
            t, r = _text_of_event(d)
            content += t
            reasoning += r
        elif name == "tool_call":
            tc = _tool_call_of_event(d)
            if tc:
                tool_calls.append(tc)
        elif name == "token_usage":
            u = _usage_of_event(d)
            if u:
                usage = u
        elif name == "turn_completion":
            fr = d.get("finish_reason") or d.get("finishReason")
            if fr:
                finish_reason = str(fr)
        elif name == "error":
            raise RuntimeError("Trae agent-v3 流内错误：" + json.dumps(d, ensure_ascii=False)[:200])
    if not content and not tool_calls:
        raise RuntimeError("Trae agent-v3 未返回内容")
    return {"ok": True, "status": 200, "content": content, "reasoning": reasoning, "toolCalls": tool_calls,
            "usage": usage, "finishReason": "tool_calls" if tool_calls else finish_reason}

async def chat_stream(credential: dict, model: str, payload: dict, timeout_ms: int = 180000):
    """真流式：边读上游 SSE 边 yield 事件，不等整段响应结束。

    yield 的中间对象（供 relay.stream_attempt 转 OpenAI chunk）：
      {"kind": "text", "content": str, "reasoning": str}
      {"kind": "tool_call", "tool_call": {...}}
      {"kind": "usage", "usage": {...}}
      {"kind": "finish", "finish_reason": str}
    流内 error 事件当场 raise RuntimeError（引擎可在首个 chunk 前发现并轮换账号）。
    """
    from .identity import credential_device_id
    device_id = credential_device_id(credential)
    body_obj, _info = await build_body_with_degradation(payload, model, credential, device_id)
    check_user_input_size(body_obj)
    encrypted = encrypt_body(json.dumps(body_obj, ensure_ascii=False))
    headers = build_headers(credential, encrypted)
    timeout = httpx.Timeout(connect=30.0, read=max(5.0, timeout_ms / 1000.0), write=30.0, pool=30.0)
    finish_reason = "stop"
    saw_any = False
    async with httpx.AsyncClient(timeout=timeout) as client:
        async with client.stream("POST", ORIGIN + CREATE_PATH, headers=headers,
                                 content=encrypted["body"].encode()) as resp:
            if resp.status_code >= 400:
                text = (await resp.aread()).decode("utf-8", "replace")
                msg = text[:300]
                try:
                    j = json.loads(text)
                    if j.get("message") or j.get("error"):
                        msg = f"code={j.get('code','')} {j.get('message') or json.dumps(j.get('error'), ensure_ascii=False)}"
                except Exception as exc:
                    _log_error("trae_stream_error_body_parse_failed", exc, status=resp.status_code)
                raise RuntimeError(f"Trae HTTP {resp.status_code} · {msg[:240]}")
            name = ""
            data_lines: list[str] = []
            async for raw in resp.aiter_lines():
                line = raw.rstrip("\r")
                if line.startswith("event:"):
                    name = line[6:].strip()
                elif line.startswith("data:"):
                    data_lines.append(line[5:].strip())
                elif line == "":
                    if not name and not data_lines:
                        continue
                    ev_name, name = name, ""
                    raw_data = "\n".join(data_lines)
                    data_lines = []
                    try:
                        d = json.loads(raw_data)
                    except Exception:
                        d = {}
                    if not isinstance(d, dict):
                        continue
                    if ev_name == "error":
                        raise RuntimeError("Trae agent-v3 流内错误：" + json.dumps(d, ensure_ascii=False)[:200])
                    if ev_name in ("thought", "output", "message"):
                        t, r = _text_of_event(d)
                        if t or r:
                            saw_any = True
                            yield {"kind": "text", "content": t, "reasoning": r}
                    elif ev_name == "tool_call":
                        tc = _tool_call_of_event(d)
                        if tc:
                            saw_any = True
                            yield {"kind": "tool_call", "tool_call": tc}
                    elif ev_name == "token_usage":
                        u = _usage_of_event(d)
                        if u:
                            yield {"kind": "usage", "usage": u}
                    elif ev_name == "turn_completion":
                        fr = d.get("finish_reason") or d.get("finishReason")
                        if fr:
                            finish_reason = str(fr)
    if not saw_any:
        raise RuntimeError("Trae agent-v3 未返回内容")
    yield {"kind": "finish", "finish_reason": finish_reason}
