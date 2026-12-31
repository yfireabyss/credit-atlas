"""DeepSeek web 端直连协议（2026 协议，真机实测通过）。

- 凭据：/app/data/credentials/deepseek-web.json  {accounts:[{id,label,credential:{accessToken,deviceId,...}}]}
- 协议：chat_session/create → create_pow_challenge（DeepSeekHashV1，wasmtime 求解）
        → /api/v0/chat/completion（SSE，正文在 v.response.fragments[].content）
- 鉴权：Authorization: Bearer <userToken> + x-device-id
"""
from __future__ import annotations

import asyncio
import json
import os
import struct
import time
import uuid
from typing import Any, AsyncIterator

import httpx

from ._core import core

_settings = None


def _cfg():
    """延迟取核心 config.settings（插件规范允许的 core("config") 接口）。"""
    global _settings
    if _settings is None:
        _settings = core("config").settings
    return _settings


def _log_error(event: str, exc: BaseException | str | None = None, **context) -> None:
    """统一错误日志（PLUGIN_SPEC 第 10 节）：插件异常不得静默 pass。"""
    try:
        core("error_log").error(event, exc, component="deepseek_web", plugin_id="deepseek-web",
                                origin="plugin", **context)
    except Exception:
        pass

API = "https://chat.deepseek.com"
WASM_NAME = "sha3_wasm_bg.7b9ca65ddd.wasm"

HEADERS = {
    # 真机抓包（2026-12-30，chat.deepseek.com 当前 web 客户端）：
    # 与旧版 1.6.1 头相比，x-client-version 2.10.2、x-client-locale zh_CN（下划线）、
    # x-client-timezone-offset 28800、x-client-bundle-id com.deepseek.chat、x-device-model ""
    "accept": "*/*",
    "accept-language": "zh-CN",
    "origin": API,
    "referer": API + "/",
    "priority": "u=1, i",
    "sec-ch-ua": '"Chromium";v="161", "Not;A=Brand";v="24"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Linux"',
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
    # 必须与实际登录浏览器的 UA 逐字一致（持久 profile headless chromium 的 UA）：
    # real_headers.json / all_headers.json 抓包是 HeadlessChrome/161.0.0.0，
    # 写成 Chrome/161.0.0.0 会改变 TLS/指纹画像，触发风控判定为非法请求。
    "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/161.0.0.0 Safari/537.36",
    "x-client-bundle-id": "com.deepseek.chat",
    "x-client-locale": "zh_CN",
    "x-client-platform": "web",
    "x-client-timezone-offset": "28800",
    "x-client-version": "2.10.2",
    "x-device-model": "",
}


# ---------- 客户端认证头 x-hif-leim / x-hif-dliq ----------
# 真机在 completion 请求上带这两个头，值由站点自己的认证主机发（TTL 600s），
# 不是签名字，直接取即可；取不到就省略（照常发请求）。
_HIF = {"leim": ("", 0), "dliq": ("", 0)}
_HIF_HOSTS = {"leim": "https://hif-leim.deepseek.com/query", "dliq": "https://hif-dliq.deepseek.com/query"}


async def _hif_headers() -> dict:
    """取/刷新 x-hif-leim、x-hif-dliq（进程内缓存，按 x-hif-ttl）。"""
    now = time.time()
    out: dict[str, str] = {}
    async with httpx.AsyncClient(timeout=httpx.Timeout(10.0)) as c:
        for key, url in _HIF_HOSTS.items():
            val, exp = _HIF[key]
            if val and exp > now:
                out[f"x-hif-{key}"] = val
                continue
            try:
                r = await c.get(url, headers={
                    "accept": "*/*", "accept-language": "zh-CN", "origin": API,
                    "referer": API + "/", "user-agent": HEADERS["user-agent"],
                    "x-client-version": HEADERS["x-client-version"],
                    "x-client-platform": "web", "x-client-bundle-id": "com.deepseek.chat",
                })
                j = r.json()
                v = str(((j.get("data") or {}).get("biz_data") or {}).get("value") or "").strip()
                if v:
                    ttl = 600
                    try:
                        ttl = int(r.headers.get("x-hif-ttl") or 600)
                    except Exception:
                        pass
                    _HIF[key] = (v, now + ttl)
                    out[f"x-hif-{key}"] = v
                elif val:
                    out[f"x-hif-{key}"] = val
            except Exception:
                if val:
                    out[f"x-hif-{key}"] = val
    return out


class DeepSeekWebError(RuntimeError):
    """带分类的上游错误：auth（凭据失效）/ risk（风控）/ other。"""

    def __init__(self, message: str, *, status: int = 502, kind: str = "other"):
        super().__init__(message[:300])
        self.status = status
        self.kind = kind


# ---------- 凭据 ----------
# 网页端 userToken 没有公开有效期（64 字符随机串，没有 exp 字段；/api/v0/users/current 也不返回到期时间）。
# 本地按 3 天软有效期管理：新 token / 每次续期成功后 expiresAtMs = now + 3 天。
# 核心 refresh 调度会在「到期前 12 小时」触发本插件的 refresh 钩子。
TOKEN_TTL_MS = 3 * 86400 * 1000


def cred_file(cred_dir: str | None = None) -> str:
    return os.path.join(cred_dir or _cfg().cred_dir, "deepseek-web.json")


def read_credentials(cred_dir: str | None = None) -> list[dict]:
    """读凭据池，返回**完整记录**（保留 credential/cookies/deviceId/expiresAtMs 等全部字段）。

    早先这里只返回 id/label/accessToken/deviceId 四个字段，随后 write_credentials 把整个
    accounts 列表回写 → 丢掉了 deviceId、cookies、expiresAtMs：token 与设备 ID 脱钩，
    重登后又每次用派生的新 deviceId 发请求，把前一条登录踢下线。现在原样进出。
    """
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
        token = cred.get("accessToken") or a.get("accessToken") or ""
        if not token:
            continue
        rec = dict(a)
        rec["id"] = str(a.get("id") or "")
        rec["label"] = a.get("label") or rec["id"]
        rec["accessToken"] = token
        # deviceId：credential 里优先，其次顶层（旧格式只写在顶层）
        rec["deviceId"] = str(cred.get("deviceId") or a.get("deviceId") or "")
        rec["expiresAtMs"] = int(cred.get("expiresAtMs") or a.get("expiresAtMs") or 0)
        rec["obtainedAtMs"] = int(cred.get("obtainedAtMs") or a.get("obtainedAtMs") or 0)
        out.append(rec)
    return out


def write_credentials(accounts: list[dict], cred_dir: str | None = None) -> None:
    path = cred_file(cred_dir)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp-{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"accounts": accounts}, f, ensure_ascii=False, indent=2)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def _cookie_header(credential: dict) -> str:
    """凭据里存的浏览器 cookie（[{name,value}] 或 "a=b; c=d"）→ Cookie 头。"""
    ck = credential.get("cookies") or (credential.get("credential") or {}).get("cookies")
    if isinstance(ck, str):
        return ck.strip()
    if isinstance(ck, list):
        parts = []
        for c in ck:
            if isinstance(c, dict) and c.get("name"):
                parts.append(f"{c['name']}={c.get('value') or ''}")
            elif isinstance(c, str) and "=" in c:
                parts.append(c)
        return "; ".join(parts)
    return ""


def _auth_headers(credential: dict, extra: dict | None = None) -> dict:
    token = str(credential.get("accessToken") or "").strip()
    # x-device-id 必须与登录浏览器的 localStorage["deepseek-device-id:chat"] 逐字一致，
    # 该值是浏览器首次访问时随机生成的 v4 UUID 并按 profile 持久化，绝非按账号派生。
    # 缺了它宁可显式报错，也不能静默降级成服务端不认的假 UUID（会造成踢号/风控）。
    device = str(credential.get("deviceId") or (credential.get("credential") or {}).get("deviceId") or "").strip()
    if not device:
        raise DeepSeekWebError(
            "缺少浏览器登录时的 deviceId（deepseek-device-id:chat），"
            "请用手机号+密码重新登录该账号以重建设备绑定", kind="auth")
    h = dict(HEADERS)
    h["x-device-id"] = device
    ck = _cookie_header(credential)
    if ck:
        h["cookie"] = ck
    if token:
        h["authorization"] = f"Bearer {token}"
    if extra:
        h.update(extra)
    return h


# ---------- PoW（DeepSeekHashV1 / wasmtime） ----------
_wasm_exports: dict | None = None


def _asset_path(name: str = WASM_NAME) -> str:
    here = os.path.dirname(os.path.abspath(__file__))
    pdir = getattr(_cfg(), "plugin_dir", "/app/plugins/py")
    candidates = [
        os.path.join(here, name),
        os.path.join(os.path.dirname(here), "deepseek_web_assets", name),
        os.path.join(pdir, "deepseek_web_assets", name),
        os.path.join(pdir, "..", "deepseek_web_assets", name),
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
def _mute_until_text(payload: dict, text: str = "") -> str:
    """从禁言响应里取 mute_until（秒级时间戳）→ UTC+8 的 YYYY-MM-DD HH:MM:SS 文案（核心 _parse_reset_simple 认这个格式）。"""
    until = None
    try:
        until = ((payload.get("data") or {}).get("biz_data") or {}).get("mute_until")
    except Exception:
        until = None
    if not until and text:
        import re as _re
        m = _re.search(r'"mute_until"\s*:\s*([0-9.]+)', text)
        if m:
            until = m.group(1)
    try:
        if until:
            import datetime
            return datetime.datetime.fromtimestamp(float(until), datetime.timezone(datetime.timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S UTC+8")
    except Exception:
        pass
    return ""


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
    elif code == 5 or "user is muted" in text or '"is_muted":1' in text.replace(" ", ""):
        kind = "muted"
    elif code == 710022004 or "rate limited" in text or "semantic_reasoning" in text:
        kind = "risk"
    msg = text[:200]
    if isinstance(payload, dict):
        msg = payload.get("msg") or payload.get("message") or msg
    if kind == "muted":
        # SSE 外的响应是字符串：先尝试 JSON 解析，才能拿到 mute_until 解封时间
        obj = payload
        if not isinstance(obj, dict):
            try:
                obj = json.loads(text)
            except Exception:
                obj = {}
        until = _mute_until_text(obj if isinstance(obj, dict) else {}, text)
        msg = f"账号已被平台禁言（user is muted）{'，解除时间 ' + until if until else ''}"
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
    info = await probe_user(credential, timeout_ms)
    return bool(info.get("ok"))


async def probe_user(credential: dict, timeout_ms: int = 15000) -> dict:
    """只读查询当前用户：返回 {ok, mutedUntil（秒时间戳，无禁言为 0）, error}。

    /api/v0/users/current 的 data.biz_data.chat.mute.mute_until 是平台禁言的解封时间。
    旧版 verify 只看 token 是否存在，会把禁言账号误判为健康。
    """
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(timeout_ms / 1000.0, connect=10.0)) as client:
            r = await client.get(API + "/api/v0/users/current", headers=_auth_headers(credential))
            j = r.json()
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:160], "mutedUntil": 0}
    if not (r.status_code == 200 and isinstance(j, dict) and j.get("code") == 0):
        return {"ok": False, "error": "token 已失效", "mutedUntil": 0}
    biz = ((j.get("data") or {}).get("biz_data") or {})
    if not biz.get("token"):
        return {"ok": False, "error": "token 已失效", "mutedUntil": 0}
    until = 0.0
    try:
        mute = ((biz.get("chat") or {}).get("mute") or {})
        until = float(mute.get("mute_until") or 0)
    except Exception:
        until = 0.0
    return {"ok": True, "error": "", "mutedUntil": until}


async def upload_file(credential: dict, name: str, data: bytes, mime: str = "application/octet-stream",
                      timeout_ms: int = 120000) -> str:
    """上传单个文件（文本/图片/PDF 均可）→ 返回 file_id；网页端后续用 ref_file_ids 引用。"""
    timeout = httpx.Timeout(connect=15.0, read=timeout_ms / 1000.0, write=60.0, pool=30.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        pj = await _post_json(client, credential, "/api/v0/chat/create_pow_challenge",
                              {"target_path": "/api/v0/file/upload_file"})
        challenge = (((pj.get("data") or {}).get("biz_data") or {}).get("challenge")) or {}
        pow_header = solve_challenge(challenge)
        headers = _auth_headers(credential, {
            "x-ds-pow-response": pow_header, "x-thinking-enabled": "0",
            "x-model-type": "default", "x-file-size": str(len(data)),
        })
        r = await client.post(API + "/api/v0/file/upload_file", headers=headers,
                              files={"file": (name or "upload.bin", data, mime or "application/octet-stream")})
        try:
            j = r.json()
        except Exception:
            j = None
        if r.status_code >= 400 or not j or j.get("code") not in (0, None):
            raise _classify(j if j is not None else r.text, r.status_code)
        bd = ((j.get("data") or {}).get("biz_data")) or {}
        fid = bd.get("id")
        if not fid:
            raise DeepSeekWebError("文件上传失败：未取得 file_id", kind="other")
        return str(fid)


async def wait_file_ready(credential: dict, file_id: str, timeout_ms: int = 120000, interval_ms: int = 1500) -> bool:
    """轮询 /api/v0/file/fetch_files 直到解析完成（SUCCESS）。返回是否就绪。"""
    deadline = time.time() + timeout_ms / 1000.0
    poll_err = None
    async with httpx.AsyncClient(timeout=httpx.Timeout(30.0)) as client:
        while time.time() < deadline:
            try:
                r = await client.get(API + "/api/v0/file/fetch_files", params={"file_ids": file_id},
                                     headers=_auth_headers(credential))
                j = r.json()
                bd = ((j.get("data") or {}).get("biz_data")) or j.get("data") or {}
                files = bd.get("files") if isinstance(bd, dict) else None
                if isinstance(files, list) and files:
                    st = str(files[0].get("status") or "")
                    if st == "SUCCESS":
                        return True
                    if st in ("FAILED", "ERROR"):
                        return False
            except Exception as exc:
                poll_err = poll_err or exc
            await asyncio.sleep(interval_ms / 1000.0)
    if poll_err is not None:
        _log_error("deepseek_file_ready_poll_failed", poll_err, fileId=file_id)
    return False


def _data_url_bytes(url: str) -> tuple[bytes, str, str] | None:
    """解析 data:<mime>;base64,<b64> → (bytes, mime, ext)。"""
    import base64 as _b64
    s = str(url or "").strip()
    if not s.startswith("data:") or "," not in s:
        return None
    head, payload = s.split(",", 1)
    mime = head[5:].split(";")[0].strip() or "application/octet-stream"
    try:
        data = _b64.b64decode(payload, validate=False)
    except Exception:
        return None
    ext = mime.split("/")[-1].split("+")[0] or "bin"
    return data, mime, ext


def _collect_inline_uploads(body: dict) -> list[dict]:
    """从 OpenAI 风格的 messages 中提取 image_url / file 内联附件（data URL 或裸 base64）。"""
    out: list[dict] = []
    msgs = body.get("messages") or []
    for m in msgs:
        if not isinstance(m, dict):
            continue
        c = m.get("content")
        if not isinstance(c, list):
            continue
        for part in c:
            if not isinstance(part, dict):
                continue
            typ = str(part.get("type") or "")
            if typ == "image_url":
                iu = part.get("image_url") or {}
                url = iu.get("url") if isinstance(iu, dict) else iu
                got = _data_url_bytes(url)
                if got:
                    data, mime, ext = got
                    name = (iu.get("filename") if isinstance(iu, dict) else None) or f"image.{ext}"
                    out.append({"kind": "image", "name": name, "data": data, "mime": mime})
                elif isinstance(url, str) and url.startswith("http"):
                    out.append({"kind": "image_url", "url": url})
            elif typ in ("file", "file_data", "input_file"):
                f = part.get("file") or part
                if isinstance(f, dict):
                    got = _data_url_bytes(f.get("file_data") or f.get("data") or "")
                    if got:
                        data, mime, ext = got
                        out.append({"kind": "file", "name": f.get("filename") or f"file.{ext}",
                                    "data": data, "mime": mime})
    return out


def _content_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for x in content:
            if isinstance(x, dict):
                if x.get("type") == "text":
                    parts.append(str(x.get("text") or ""))
                elif x.get("type") == "image_url":
                    parts.append("[图片]")
                elif x.get("type") in ("file", "file_data", "input_file"):
                    parts.append("[文件]")
                else:
                    t = x.get("text")
                    if isinstance(t, str):
                        parts.append(t)
        return "\n".join(parts)
    return ""


def _prompt_of(body: dict) -> str:
    """把 OpenAI 风格 messages 压平为网页端单条 prompt（含 system / 多轮 / tool_calls / tool 结果）。"""
    msgs = body.get("messages") or []
    blocks: list[str] = []
    for m in msgs:
        if not isinstance(m, dict):
            continue
        role = str(m.get("role") or "user").strip().lower()
        text = _content_text(m.get("content"))
        if role in ("system", "developer"):
            if text:
                blocks.append(f"[系统] {text}")
        elif role == "user":
            blocks.append(text if not blocks else f"用户：{text}")
        elif role == "assistant":
            piece = f"助手：{text}" if text else ""
            for call in (m.get("tool_calls") or []):
                fn = (call or {}).get("function") or {}
                args = fn.get("arguments")
                if not isinstance(args, str):
                    args = json.dumps(args if args is not None else {}, ensure_ascii=False)
                piece += f"\n[调用工具 {fn.get('name', '')} (call_id={call.get('id', '')}) 参数: {args}]"
            blocks.append(piece)
        elif role in ("tool", "function"):
            blocks.append(f"工具结果 (call_id={m.get('tool_call_id') or m.get('call_id') or ''}): {text}")
        else:
            blocks.append(text)
    return "\n\n".join([b for b in blocks if b])


_TOOL_PROMPT_HEAD = """## Available Tools
你可以调用下列工具。工具名区分大小写，必须使用给出的精确名称；不要改名、改写或发明工具名。
"""

_TOOL_PROMPT_TAIL = """
调用工具时，只输出如下 XML 块（可以有多个 invoke）：
<tool_calls>
<invoke name="工具名">
<parameter name="参数名">参数值</parameter>
</invoke>
</tool_calls>
如果不需要调用工具，直接正常回答即可。"""


# 工具清单的字符预算。网页端 prompt 过长时上游会「200 但 content 为空」——
# 实测 380 个工具原样渲染成 JSON Schema ≈ 49.6 万字符时必然空响应，压到 8~9 万字符内正常。
_TOOL_PROMPT_BUDGET = 90000


def _render_tools_prompt_full(tools: list) -> str:
    lines = [_TOOL_PROMPT_HEAD]
    for t in tools or []:
        if not isinstance(t, dict):
            continue
        fn = t.get("function") if isinstance(t.get("function"), dict) else t
        name = str(fn.get("name") or "").strip()
        if not name:
            continue
        desc = str(fn.get("description") or "").strip()
        params = fn.get("parameters")
        lines.append(f"- {name}: {desc}")
        if params is not None:
            lines.append("  参数(JSON Schema): " + json.dumps(params, ensure_ascii=False))
    return "\n".join(lines) + _TOOL_PROMPT_TAIL


def _short_schema(node, depth: int = 0, max_depth: int = 2) -> str:
    """把 JSON Schema 压成一行类型签名：{city:string, days?:integer[], unit?:celsius|fahrenheit}"""
    if not isinstance(node, dict):
        return "any"
    t = node.get("type")
    if isinstance(t, list):
        t = "|".join(str(x) for x in t if x) or "any"
    enum = node.get("enum")
    if isinstance(enum, list) and enum:
        v = "|".join(str(x) for x in enum[:6])
        if len(v) <= 60:
            return v
        return str(t or "enum")
    if t == "array" or "items" in node:
        return _short_schema(node.get("items") or {}, depth + 1, max_depth) + "[]"
    props = node.get("properties")
    if isinstance(props, dict) and props:
        if depth >= max_depth:
            return "{…}"
        req = set(node.get("required") or [])
        parts = [k + ("" if k in req else "?") + ":" + _short_schema(v, depth + 1, max_depth)
                 for k, v in props.items()]
        return "{" + ", ".join(parts) + "}"
    return str(t or "any")


def _render_tools_compact(tools: list, desc_cap: int, max_depth: int) -> str:
    lines = [_TOOL_PROMPT_HEAD]
    for t in tools or []:
        if not isinstance(t, dict):
            continue
        fn = t.get("function") if isinstance(t.get("function"), dict) else t
        name = str(fn.get("name") or "").strip()
        if not name:
            continue
        desc = " ".join(str(fn.get("description") or "").split())[:desc_cap] if desc_cap else ""
        sig = _short_schema(fn.get("parameters") or {}, 0, max_depth)
        lines.append(f"- {name}({sig})" + ((": " + desc) if desc else ""))
    return "\n".join(lines) + _TOOL_PROMPT_TAIL


def _render_tools_prompt(tools: list) -> str:
    """渲染工具清单。超过预算时逐级压缩（描述截断 → 类型签名 → 丢掉参数细节）。

    网页端没有原生 tools 字段，工具靠 prompt 注入；不做预算会在工具多时整段被上游吞掉。
    """
    full = _render_tools_prompt_full(tools)
    if len(full) <= _TOOL_PROMPT_BUDGET:
        return full
    out = full
    for desc_cap, max_depth in ((200, 3), (160, 2), (120, 2), (80, 2), (60, 2), (40, 2), (0, 2), (0, 1), (0, 0)):
        out = _render_tools_compact(tools, desc_cap, max_depth)
        if len(out) <= _TOOL_PROMPT_BUDGET:
            return out
    # 最省一档仍超预算：按行截断并说明省略了多少个工具（宁可少给工具也不能让整段失效）
    cut = out[: max(0, _TOOL_PROMPT_BUDGET - 200)].rsplit("\n", 1)[0]
    kept = cut.count("\n- ")
    total = sum(1 for t in (tools or []) if isinstance(t, dict))
    return cut + f"\n（其余 {max(0, total - kept)} 个工具因清单过长省略）" + _TOOL_PROMPT_TAIL


def _inject_tools(prompt: str, tools: list) -> str:
    return prompt + "\n\n" + _render_tools_prompt(tools)


_TOOL_BLOCK_RE = r"<tool_calls>([\s\S]*?)</tool_calls>"
# DeepSeek 网页端模型自己还会原生吐 DSML 工具块（<｜｜DSML｜｜ calls>…）：两种格式都要认。
# 引号内的 ｜ 是全角竖线 U+FF5C，标签名后可能带空格（"｜｜DSML｜｜ calls"）。
_DSML = "\uff5c\uff5cDSML\uff5c\uff5c"
_DSML_BLOCK_RE = r"<" + _DSML + r"\s*calls>([\s\S]*?)</" + _DSML + r"\s*calls>"
_DSML_INVOKE_RE = r"<" + _DSML + r"\s*invoke\s+name=\"([^\"]+)\"\s*>([\s\S]*?)</" + _DSML + r"\s*invoke>"
_DSML_PARAM_RE = r"<" + _DSML + r"\s*parameter\s+name=\"([^\"]+)\"[^>]*>([\s\S]*?)</" + _DSML + r"\s*parameter>"
_DSML_PARAM_SELF_RE = r"<" + _DSML + r"\s*parameter\s+name=\"([^\"]+)\"[^>]*/>"
_INVOKE_RE = r"<invoke\s+name=\"([^\"]+)\"\s*>([\s\S]*?)</invoke>"
_PARAM_RE = r"<parameter\s+name=\"([^\"]+)\"\s*>([\s\S]*?)</parameter>"
_PARAM_SELF_RE = r"<parameter\s+name=\"([^\"]+)\"\s*/>"


def _parse_tool_calls(content: str) -> tuple[str, list]:
    """从模型输出里解析工具调用，返回 (去掉块后的正文, tool_calls)。

    认两种格式：注入时教它的 <tool_calls><invoke>…；以及网页端模型原生吐的
    <｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name=…>（全角竖线，标签名后可能带空格）。
    """
    import re as _re
    import uuid as _uuid
    calls: list = []
    text = content or ""
    if not text:
        return text, calls
    for block_re, invoke_re, param_re, self_re in (
            (_TOOL_BLOCK_RE, _INVOKE_RE, _PARAM_RE, _PARAM_SELF_RE),
            (_DSML_BLOCK_RE, _DSML_INVOKE_RE, _DSML_PARAM_RE, _DSML_PARAM_SELF_RE)):
        for m in _re.finditer(block_re, text):
            for im in _re.finditer(invoke_re, m.group(1)):
                name = im.group(1).strip()
                params: dict = {}
                inner = im.group(2)
                for pm in _re.finditer(param_re, inner):
                    params[pm.group(1).strip()] = pm.group(2).strip()
                if not params:
                    for pm in _re.finditer(self_re, inner):
                        params[pm.group(1).strip()] = ""
                calls.append({
                    "id": f"call_{_uuid.uuid4().hex[:24]}",
                    "type": "function",
                    "function": {"name": name, "arguments": json.dumps(params, ensure_ascii=False)},
                })
        text = _re.sub(block_re, "", text)
    cleaned = text.strip()
    return cleaned, calls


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
    """一次完整对话：建会话 → PoW → SSE → 产出 OpenAI chunk。

    支持 OpenAI 风格 content parts：image_url(data URL) / file(file_data) 会自动上传到网页端
    并用 ref_file_ids 引用；也支持调用方直接传 ref_file_ids（已上传的 file_id）。
    """
    model = str(model_id or "deepseek-chat")
    effort = str(body.get("reasoning_effort") or "").strip().lower()
    if effort in ("none", "off"):
        effort_on = False
    elif effort in ("low", "medium", "high", "xhigh", "max"):
        effort_on = True
    else:
        effort_on = False
    is_think = ("think" in model) or ("r1" in model) or bool(body.get("thinking_enabled")) or effort_on
    is_search = ("search" in model) or bool(body.get("search_enabled"))
    prompt = _prompt_of(body)
    tools = body.get("tools") if isinstance(body.get("tools"), list) else None
    if tools:
        prompt = _inject_tools(prompt, tools)
    ref_file_ids = [str(x) for x in (body.get("ref_file_ids") or []) if x]
    timeout = httpx.Timeout(connect=15.0, read=max(5.0, timeout_ms / 1000.0), write=30.0, pool=30.0)
    uploads = _collect_inline_uploads(body)
    async with httpx.AsyncClient(timeout=timeout) as client:
        # 上传内联附件（图片 / 文件）→ 等解析就绪 → 加入 ref_file_ids
        for up in uploads:
            if up.get("kind") == "image_url" and up.get("url"):
                try:
                    r = await client.get(up["url"], timeout=60.0)
                    if r.status_code == 200 and r.content:
                        fid = await upload_file(credential, "image", r.content, r.headers.get("content-type") or "image/png", timeout_ms)
                        await wait_file_ready(credential, fid, timeout_ms)
                        ref_file_ids.append(fid)
                except Exception as exc:
                    _log_error("deepseek_inline_image_upload_failed", exc,
                               accountId=str(credential.get("id") or ""))
                continue
            if up.get("data"):
                fid = await upload_file(credential, up.get("name") or "upload.bin", up["data"],
                                        up.get("mime") or "application/octet-stream", timeout_ms)
                await wait_file_ready(credential, fid, timeout_ms)
                ref_file_ids.append(fid)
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
                   "prompt": prompt, "ref_file_ids": ref_file_ids, "thinking_enabled": is_think,
                   "search_enabled": is_search, "action": None, "preempt": False}
        try:
            hif = await _hif_headers()
        except Exception:
            hif = {}
        headers = _auth_headers(credential, {"content-type": "application/json",
                                              "x-ds-pow-response": pow_header, **hif})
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
    if isinstance(body.get("tools"), list) and body.get("tools"):
        prompt = _inject_tools(prompt, body["tools"])
    pin = max(1, len(prompt) // 3)
    pout = max(1, len(content + reasoning) // 3)
    usage = {"prompt_tokens": pin, "completion_tokens": pout, "total_tokens": pin + pout}
    message = {"role": "assistant", "content": content}
    finish = "stop"
    # 若请求带 tools：解析 <tool_calls> 块 → OpenAI tool_calls
    if isinstance(body.get("tools"), list) and body.get("tools"):
        cleaned, tool_calls = _parse_tool_calls(content)
        if tool_calls:
            message["content"] = cleaned or None
            message["tool_calls"] = tool_calls
            finish = "tool_calls"
    if reasoning:
        message["reasoning_content"] = reasoning
    if not content and not reasoning and not message.get("tool_calls"):
        raise DeepSeekWebError("上游返回空内容（prompt 过长被截断？）", status=502, kind="other")
    return {"id": cid, "object": "chat.completion", "created": created, "model": model_id,
            "choices": [{"index": 0, "message": message, "finish_reason": finish}], "usage": usage}, usage
