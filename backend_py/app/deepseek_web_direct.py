"""DeepSeek web 端直连协议（2026 协议，真机实测通过）。

- 凭据：/app/data/credentials/deepseek-web.json  {accounts:[{id,label,credential:{accessToken,deviceId,...}}]}
- 协议：chat_session/create → create_pow_challenge（DeepSeekHashV1，wasmtime 求解）
        → /api/v0/chat/completion（SSE，正文在 v.response.fragments[].content）
- 鉴权：Authorization: Bearer <userToken> + x-device-id
"""
from __future__ import annotations

import json
import os
import struct
import time
import uuid
from typing import Any, AsyncIterator

import httpx

from .config import settings

API = "https://chat.deepseek.com"
WASM_NAME = "sha3_wasm_bg.7b9ca65ddd.wasm"

HEADERS = {
    "accept": "*/*",
    "accept-language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
    "origin": API,
    "referer": API + "/",
    'sec-ch-ua': '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"macOS"',
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
    "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36",
    "x-app-version": "20241129.1",
    "x-client-locale": "zh-CN",
    "x-client-platform": "web",
    "x-client-version": "1.6.1",
}


class DeepSeekWebError(RuntimeError):
    """带分类的上游错误：auth（凭据失效）/ risk（风控）/ other。"""

    def __init__(self, message: str, *, status: int = 502, kind: str = "other"):
        super().__init__(message[:300])
        self.status = status
        self.kind = kind


# ---------- 凭据 ----------
def cred_file(cred_dir: str | None = None) -> str:
    return os.path.join(cred_dir or settings.cred_dir, "deepseek-web.json")


def read_credentials(cred_dir: str | None = None) -> list[dict]:
    try:
        doc = json.load(open(cred_file(cred_dir), encoding="utf-8"))
    except Exception:
        return []
    accounts = doc.get("accounts") if isinstance(doc, dict) else doc
    out = []
    for a in accounts or []:
        if not isinstance(a, dict):
            continue
        cred = a.get("credential") or {}
        if cred.get("accessToken"):
            out.append({"id": str(a.get("id") or ""), "label": a.get("label") or a.get("id") or "",
                        "accessToken": cred.get("accessToken"), "deviceId": cred.get("deviceId") or ""})
    return out


def write_credentials(accounts: list[dict], cred_dir: str | None = None) -> None:
    path = cred_file(cred_dir)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp-{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"accounts": accounts}, f, ensure_ascii=False, indent=2)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def _auth_headers(credential: dict, extra: dict | None = None) -> dict:
    token = str(credential.get("accessToken") or "").strip()
    device = str(credential.get("deviceId") or "").strip() or derive_device_id(str(credential.get("id") or token))
    h = dict(HEADERS)
    h["x-device-id"] = device
    if token:
        h["authorization"] = f"Bearer {token}"
    if extra:
        h.update(extra)
    return h


def derive_device_id(account_key: str) -> str:
    import hashlib
    h = hashlib.sha256(f"web-upstream/device/v1\0{account_key}".encode()).hexdigest()
    return f"{h[:8]}-{h[8:12]}-4{h[13:16]}-a{h[17:20]}-{h[20:32]}"


# ---------- PoW（DeepSeekHashV1 / wasmtime） ----------
_wasm_exports: dict | None = None


def _asset_path(name: str = WASM_NAME) -> str:
    candidates = [
        os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
                     "plugins", "py", "deepseek_web_assets", name),
        os.path.join(getattr(settings, "plugin_dir", "/app/plugins/py"), "deepseek_web_assets", name),
        os.path.join(getattr(settings, "plugin_dir", "/app/plugins/py"), "..", "deepseek_web_assets", name),
    ]
    for p in candidates:
        if os.path.isfile(p):
            return p
    raise DeepSeekWebError(f"缺少 PoW 资产 {name}", kind="config")


def _load_wasm():
    global _wasm_exports
    if _wasm_exports is not None:
        return _wasm_exports
    import wasmtime  # 可选依赖：缺库时明确报错
    path = _asset_path()
    store = wasmtime.Store()
    module = wasmtime.Module(store.engine, open(path, "rb").read())
    inst = wasmtime.Linker(store.engine).instantiate(store, module)
    exports = inst.exports(store)
    _wasm_exports = {"store": store, "memory": exports["memory"],
                     "add_sp": exports["__wbindgen_add_to_stack_pointer"],
                     "alloc": exports["__wbindgen_export_0"],
                     "realloc": exports["__wbindgen_export_1"],
                     "solve": exports["wasm_solve"]}
    return _wasm_exports


def _encode_str(w: dict, text: str) -> tuple[int, int]:
    store = w["store"]
    memory = w["memory"]
    n = len(text)
    ptr = w["alloc"](store, n, 1) & 0xFFFFFFFF
    a = 0
    for i, ch in enumerate(text):
        if ord(ch) > 127:
            break
        a = i + 1
    if a:
        memory.write(store, text[:a].encode("latin-1"), ptr)
    if a != n:
        tail = text[a:]
        ptr = w["realloc"](store, ptr, n, a + len(tail) * 3, 1) & 0xFFFFFFFF
        tb = tail.encode("utf-8")
        memory.write(store, tb, ptr + a)
        a += len(tb)
        ptr = w["realloc"](store, ptr, a + len(tail) * 3, a, 1) & 0xFFFFFFFF
    return ptr, a


def solve_challenge(challenge: dict) -> str:
    """解 DeepSeekHashV1 挑战，返回 base64 的 X-Ds-Pow-Response 头。"""
    import base64
    algo = challenge.get("algorithm")
    if algo != "DeepSeekHashV1":
        raise DeepSeekWebError(f"不支持的挑战算法 {algo}", kind="other")
    w = _load_wasm()
    store = w["store"]
    ret = w["add_sp"](store, -16) & 0xFFFFFFFF
    p0, l0 = _encode_str(w, str(challenge.get("challenge") or ""))
    p1, l1 = _encode_str(w, f"{challenge.get('salt')}_{challenge.get('expire_at')}_")
    w["solve"](store, ret, p0, l0, p1, l1, float(challenge.get("difficulty") or 0))
    raw = w["memory"].read(store, ret, ret + 16)
    status = struct.unpack("<i", raw[:4])[0]
    value = struct.unpack("<d", raw[8:16])[0]
    w["add_sp"](store, 16)
    if not status:
        raise DeepSeekWebError("PoW 求解失败", kind="other")
    answer = int(value) if float(value).is_integer() else value
    payload = {"algorithm": algo, "challenge": challenge.get("challenge"), "salt": challenge.get("salt"),
               "answer": answer, "signature": challenge.get("signature"),
               "target_path": challenge.get("target_path") or "/api/v0/chat/completion"}
    return base64.b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode()


# ---------- 协议调用 ----------
def _classify(payload: dict | str, status: int) -> DeepSeekWebError:
    text = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False)
    code = None
    if isinstance(payload, dict):
        code = payload.get("code")
        if code is None:
            code = (payload.get("data") or {}).get("biz_code")
    kind = "other"
    if code in (40002, 40003) or status in (401, 403) or "Authorization Failed" in text or "signed out" in text:
        kind = "auth"
    elif code == 710022004 or "rate limited" in text or "semantic_reasoning" in text:
        kind = "risk"
    msg = text[:200]
    if isinstance(payload, dict):
        msg = payload.get("msg") or payload.get("message") or msg
    return DeepSeekWebError(f"[请求deepseek失败]: {msg}", status=status or 502, kind=kind)


async def _post_json(client: httpx.AsyncClient, credential: dict, path: str, body: dict) -> dict:
    r = await client.post(API + path, headers=_auth_headers(credential, {"content-type": "application/json"}), json=body)
    try:
        j = r.json()
    except Exception:
        j = None
    if r.status_code >= 400 or j is None or (isinstance(j, dict) and j.get("code") not in (0, None)):
        raise _classify(j if j is not None else r.text, r.status_code)
    return j


async def verify(credential: dict, timeout_ms: int = 15000) -> bool:
    """校验 userToken 是否有效（只读 /api/v0/users/current）。"""
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(timeout_ms / 1000.0, connect=10.0)) as client:
            r = await client.get(API + "/api/v0/users/current", headers=_auth_headers(credential))
            j = r.json()
            return bool(r.status_code == 200 and j.get("code") == 0 and (j.get("data") or {}).get("biz_data", {}).get("token"))
    except Exception:
        return False


def _prompt_of(body: dict) -> str:
    msgs = body.get("messages") or []
    for m in reversed(msgs):
        if not isinstance(m, dict) or m.get("role") != "user":
            continue
        c = m.get("content")
        if isinstance(c, str):
            return c
        if isinstance(c, list):
            return "\n".join(x.get("text") or "" for x in c if isinstance(x, dict) and x.get("type") == "text")
    return ""


def _new_stream_state() -> dict:
    """2026 SSE 状态机：fragments 按 index 对齐，APPEND 增量。"""
    return {"fragments": [], "thinking_enabled": False}


def _apply_full_fragments(state: dict, frags: list, out: list) -> None:
    """snapshot / 全量 fragments 列表：与已有状态对账，只发新增部分。"""
    for i, f in enumerate(frags):
        if not isinstance(f, dict):
            continue
        typ = str(f.get("type") or "")
        content = f.get("content") or ""
        if i < len(state["fragments"]):
            old = state["fragments"][i]
            oldc = old.get("content") or ""
            delta = content[len(oldc):] if content.startswith(oldc) else ("" if content == oldc else content)
            state["fragments"][i] = {"type": typ or old.get("type") or "", "content": content}
        else:
            state["fragments"].append({"type": typ, "content": content})
            delta = content
        if delta:
            out.append({"reasoning_content": delta} if typ == "THINK" else {"content": delta})


def _advance_stream(state: dict, chunk: dict) -> list:
    """处理一个 SSE data JSON，返回增量 delta 列表（content / reasoning_content）。"""
    out: list = []
    if not isinstance(chunk, dict):
        return out
    if chunk.get("code") is not None and chunk.get("code") != 0:
        raise _classify(chunk, 502)
    v = chunk.get("v")
    # 1) 初始 snapshot：{"v": {"response": {"fragments": [...], "thinking_enabled": bool}}}
    if isinstance(v, dict) and isinstance(v.get("response"), dict):
        resp = v["response"]
        if resp.get("thinking_enabled") is not None:
            state["thinking_enabled"] = bool(resp.get("thinking_enabled"))
        _apply_full_fragments(state, resp.get("fragments") or [], out)
        return out
    # 2) 全量 fragments：{"p":"response/fragments","v":[...]}
    if chunk.get("p") == "response/fragments" and isinstance(v, list):
        _apply_full_fragments(state, v, out)
        return out
    # 2.5) 纯续写：{"v":"瑟"}（无 p，追加到最后一个片段）
    if "p" not in chunk and isinstance(v, str) and v:
        if state["fragments"]:
            frag = state["fragments"][-1]
            frag["content"] = (frag.get("content") or "") + v
            out.append({"reasoning_content": v} if frag.get("type") == "THINK" else {"content": v})
        else:
            out.append({"content": v})
        return out
    # 3) 增量：{"p":"response/fragments/-1/content","o":"APPEND","v":" text"}
    pname = chunk.get("p")
    if isinstance(pname, str) and pname.endswith("/content") and isinstance(v, str) and v:
        parts = pname.split("/")
        try:
            idx = int(parts[-2])
        except Exception:
            idx = -1
        if idx < 0:
            idx = len(state["fragments"]) + idx
        if 0 <= idx < len(state["fragments"]):
            frag = state["fragments"][idx]
            if chunk.get("o") == "SET":
                oldc = frag.get("content") or ""
                frag["content"] = v
                delta = v[len(oldc):] if v.startswith(oldc) else v
            else:
                frag["content"] = (frag.get("content") or "") + v
                delta = v
            if delta:
                out.append({"reasoning_content": delta} if frag.get("type") == "THINK" else {"content": delta})
    return out


async def chat_direct(credential: dict, model_id: str, body: dict, timeout_ms: int = 45000) -> AsyncIterator[dict]:
    """一次完整对话：建会话 → PoW → SSE → 产出 OpenAI chunk。"""
    model = str(model_id or "deepseek-chat")
    is_think = ("think" in model) or ("r1" in model) or bool(body.get("thinking_enabled"))
    is_search = ("search" in model) or bool(body.get("search_enabled"))
    prompt = _prompt_of(body)
    timeout = httpx.Timeout(connect=15.0, read=max(5.0, timeout_ms / 1000.0), write=30.0, pool=30.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        sess = await _post_json(client, credential, "/api/v0/chat_session/create", {})
        sid = ((sess.get("data") or {}).get("biz_data") or {}).get("chat_session", {}).get("id") \
            or ((sess.get("data") or {}).get("biz_data") or {}).get("id")
        if not sid:
            raise DeepSeekWebError("创建会话失败：未取得 chat_session_id", kind="other")
        pow_j = await _post_json(client, credential, "/api/v0/chat/create_pow_challenge",
                                 {"target_path": "/api/v0/chat/completion"})
        challenge = (((pow_j.get("data") or {}).get("biz_data") or {}).get("challenge")) or {}
        pow_header = solve_challenge(challenge)
        payload = {"chat_session_id": sid, "parent_message_id": None, "model_type": "default",
                   "prompt": prompt, "ref_file_ids": [], "thinking_enabled": is_think,
                   "search_enabled": is_search, "action": None, "preempt": False}
        headers = _auth_headers(credential, {"content-type": "application/json",
                                              "x-ds-pow-response": pow_header})
        cid = f"{sid}@2"
        created = int(time.time())
        state = _new_stream_state()
        async with client.stream("POST", API + "/api/v0/chat/completion", headers=headers, json=payload) as resp:
            ct = resp.headers.get("content-type", "")
            if resp.status_code >= 400 or "text/event-stream" not in ct:
                text = (await resp.aread()).decode("utf-8", "replace")
                raise _classify(text, resp.status_code)
            buffer = ""
            sent_role = False
            async for raw in resp.aiter_bytes():
                buffer += raw.decode("utf-8", "replace")
                while "\n\n" in buffer:
                    frame, buffer = buffer.split("\n\n", 1)
                    event_name, data_lines = "message", []
                    for line in frame.split("\n"):
                        if line.startswith("event:"):
                            event_name = line[6:].strip()
                        elif line.startswith("data:"):
                            data_lines.append(line[5:].lstrip())
                    if event_name == "close" or not data_lines:
                        continue
                    try:
                        chunk = json.loads("\n".join(data_lines))
                    except Exception:
                        continue
                    for delta in _advance_stream(state, chunk):
                        if not sent_role:
                            sent_role = True
                            yield {"id": cid, "object": "chat.completion.chunk", "created": created, "model": model,
                                   "choices": [{"index": 0, "delta": {"role": "assistant"}, "finish_reason": None}]}
                        yield {"id": cid, "object": "chat.completion.chunk", "created": created, "model": model,
                               "choices": [{"index": 0, "delta": delta, "finish_reason": None}]}


async def chat_complete(credential: dict, model_id: str, body: dict, timeout_ms: int = 45000) -> tuple[dict, dict]:
    content, reasoning, cid, created = "", "", "chatcmpl-web", int(time.time())
    async for chunk in chat_direct(credential, model_id, body, timeout_ms):
        cid = chunk.get("id") or cid
        d = chunk["choices"][0].get("delta") or {}
        if isinstance(d.get("content"), str):
            content += d["content"]
        if isinstance(d.get("reasoning_content"), str):
            reasoning += d["reasoning_content"]
    prompt = _prompt_of(body)
    pin = max(1, len(prompt) // 3)
    pout = max(1, len(content + reasoning) // 3)
    usage = {"prompt_tokens": pin, "completion_tokens": pout, "total_tokens": pin + pout}
    message = {"role": "assistant", "content": content}
    if reasoning:
        message["reasoning_content"] = reasoning
    return {"id": cid, "object": "chat.completion", "created": created, "model": model_id,
            "choices": [{"index": 0, "message": message, "finish_reason": "stop"}], "usage": usage}, usage
