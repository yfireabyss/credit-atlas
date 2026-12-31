"""Trae agent-v3 直连客户端（Python 版）：AES-256-GCM 加密请求体 + SSE 解析。"""
from __future__ import annotations
import base64, hashlib, json, os, time, uuid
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
    tools = payload.get("tools") if isinstance(payload, dict) else []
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


# 上游对 user_input 的真实上限是 256 KiB（实测边界：261964 字节通过、262164 字节起回
# HTTP 403 code=4011 access_rejected [U002]）。原先按 1 MiB 放行，于是 256 KiB~1 MiB 的
# 请求全部撞到上游 403，被网关按「限流」记到账号+模型上，把该模型在所有账号上一起冻死。
TRAE_MAX_USER_INPUT_BYTES = 262_144


def user_input_bytes(body: dict) -> int:
    """Trae agent-v3 网关按「序列化后的 user_input 字节数」判上限（1 MiB 硬边界，实测）。"""
    return len(json.dumps(body.get("user_input"), ensure_ascii=False).encode("utf-8"))


def check_user_input_size(body: dict) -> None:
    """超过 256 KiB 先在本端拒绝：否则上游回 403/4011，会被误当成账号限流烧掉整个号池。"""
    n = user_input_bytes(body)
    if n >= TRAE_MAX_USER_INPUT_BYTES:
        raise RuntimeError(f"TRAE_PROMPT_TOO_LARGE {n} >= {TRAE_MAX_USER_INPUT_BYTES}")


def build_body(payload: dict, model: str, credential: dict, device_id: str) -> dict:
    uid = str(credential.get("userId") or "")
    if not uid:
        raise ValueError("Trae credential has no userId")
    prompt, system_prompt = flatten_messages(payload.get("messages") or [])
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
    query = json.dumps([{"type": "text", "data": {"content": prompt}}], ensure_ascii=False)
    body = {
        "agent_id": None, "tunnel_id": None, "is_custom_model": False, "provider": "", "conversation_id": conversation_id,
        "session_id": os.urandom(12).hex(), "user_id": uid, "device_id": device_id, "ide_version": TRAE_VERSION, "plugin_channel": "stable_cn",
        "agent_type": "solo_agent", "function": "solo_agent", "config_name": model, "model_name": model, "config_source": 1,
        "agent_version": "v3", "mode_type": 2, "is_solo_mode": True, "session_type": "side_chat", "permission_profile_id": "auto_approval",
        "extra": {"auth_token": credential.get("accessToken"), "user_scope": "marscode"}, "query": query,
        "user_input": {"id": os.urandom(12).hex(), "messages": [{"type": "text", "text_content": prompt}], "query": query},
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
        body["reasoning_effort_level"] = payload["reasoning_effort"]
    return body


def build_headers(credential: dict, device_id: str, machine_id: str, encrypted: dict) -> dict:
    uid = str(credential.get("userId") or "")
    req_id = str(uuid.uuid4())
    trace = req_id.replace("-", "")[:32]
    token = credential.get("accessToken")
    return {
        "Authorization": f"Cloud-IDE-JWT {token}", "X-Ide-Token": token, "x-plugin-channel": "stable_cn", "User-Agent": "TraeClient/TTNet",
        "x-app-id": TRAE_APP_ID, "Package-Type": "stable_cn", "x-device-cpu": "Intel", "x-device-brand": "All%20Series",
        "x-os-version": "Linux", "x-app-version": TRAE_VERSION, "x-ide-version": TRAE_VERSION,
        "x-app-version-code": TRAE_VERSION_CODE, "x-ide-version-code": TRAE_VERSION_CODE, "x-ide-version-type": "stable",
        "App-Version": TRAE_VERSION, "X-User-Region": "CN", "X-Harness": "1", "X-Bridge-Transport": "aha", "X-Agent-Host-Type": "0",
        "X-Lgw-Req-Sdk-Type": "3", "x-machine-id": machine_id, "x-device-id": device_id, "x-device-type": "linux",
        "x-custom-trace-id": trace, "x-flow-traceparent": f"04-{trace}-{trace[:16]}-01", "Traceparent": f"00-{trace}-{trace[:16]}-01",
        "request-traffic-type": "prod", "Content-Type": "application/json", "X-Cloudide-Token": token, "x-uid": uid,
        "x-request-id": req_id, "x-trae-request-id": req_id, "Accept": "text/event-stream",
        "X-Request-Pin": encrypted["pin"], "X-Requested-At": encrypted["requestedAt"], "X-Requested-At-Ms": str(int(time.time() * 1000)),
    }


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


async def chat_direct(credential: dict, model: str, payload: dict, timeout_ms: int = 180000) -> dict:
    uid = str(credential.get("userId") or "")
    # 设备身份的唯一来源：trae_impl/identity.py（桌面 storage.json → CLI 身份），
    # 与 DSH 原生 Trae 插件同一链路。不再从 uid 派生。
    from .identity import resolve_trae_identity, device_id_of, machine_id_of
    _ident = resolve_trae_identity(str(credential.get("edition") or "cn"))
    device_id = device_id_of(_ident) or uid
    machine_id = machine_id_of(_ident) or _hex_of(uid, 64)
    body_obj = build_body(payload, model, credential, device_id)
    check_user_input_size(body_obj)
    encrypted = encrypt_body(json.dumps(body_obj, ensure_ascii=False))
    headers = build_headers(credential, device_id, machine_id, encrypted)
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
    uid = str(credential.get("userId") or "")
    # 设备身份的唯一来源：trae_impl/identity.py（桌面 storage.json → CLI 身份），
    # 与 DSH 原生 Trae 插件同一链路。不再从 uid 派生。
    from .identity import resolve_trae_identity, device_id_of, machine_id_of
    _ident = resolve_trae_identity(str(credential.get("edition") or "cn"))
    device_id = device_id_of(_ident) or uid
    machine_id = machine_id_of(_ident) or _hex_of(uid, 64)
    body_obj = build_body(payload, model, credential, device_id)
    check_user_input_size(body_obj)
    encrypted = encrypt_body(json.dumps(body_obj, ensure_ascii=False))
    headers = build_headers(credential, device_id, machine_id, encrypted)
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
