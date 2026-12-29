"""音频能力（核心）：TTS / ASR 经 t430 的 comfyfleet serv 队列，调度 4060 ComfyUI 工作流。

鉴权：comfyfleet 的 X-CF-Token；POST /api/queue-tasks 另需用 mcp 签名密钥对请求体做 HMAC-SHA256。
配置（环境变量）：
  COMFYFLEET_URL          必须在部署环境里配置（不配则 503 audio_not_configured）
  COMFYFLEET_TOKEN_FILE   默认 /app/data/comfyfleet-token
  COMFYFLEET_SIGN_KEY_FILE 默认 /app/data/comfyfleet-sign-key
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import time

import httpx

DEFAULT_BASE_URL = ""
DEFAULT_TOKEN_FILE = "/app/data/comfyfleet-token"
DEFAULT_SIGN_FILE = "/app/data/comfyfleet-sign-key"

XIYAKE_PRESET = {"voice": "xiayike", "referenceAudio": "xiayake_B.wav", "seed": 121,
                 "lang": "ZH", "durationFactor": 1.0}


class AudioError(Exception):
    def __init__(self, status: int, message: str, code: str = "audio_error"):
        super().__init__(message)
        self.status = status
        self.message = message
        self.code = code


def _read_trim(path: str) -> str:
    try:
        with open(path, encoding="utf-8") as f:
            return f.read().strip()
    except Exception:
        return ""


def _cfg() -> dict:
    return {
        "base_url": str(os.getenv("COMFYFLEET_URL") or DEFAULT_BASE_URL).rstrip("/"),
        "token": _read_trim(os.getenv("COMFYFLEET_TOKEN_FILE") or DEFAULT_TOKEN_FILE),
        "sign_key": _read_trim(os.getenv("COMFYFLEET_SIGN_KEY_FILE") or DEFAULT_SIGN_FILE),
    }


def audio_configured() -> bool:
    c = _cfg()
    return bool(c["base_url"] and c["token"])


async def _cf(pathname: str, *, method: str = "GET", body=None, sign: bool = False,
              timeout_ms: int = 30000) -> dict:
    c = _cfg()
    if not c["base_url"] or not c["token"]:
        raise AudioError(503, "comfyfleet 音频上游未配置", "audio_not_configured")
    headers = {"x-cf-token": c["token"]}
    payload = body
    if sign:
        if not c["sign_key"]:
            raise AudioError(503, "comfyfleet 签名密钥未配置", "audio_not_configured")
        raw = body if isinstance(body, (bytes, bytearray)) else (
            body if isinstance(body, str) else json.dumps(body or {}, ensure_ascii=False))
        if isinstance(raw, str):
            raw = raw.encode("utf-8")
        payload = raw
        headers["content-type"] = "application/json"
        headers["x-cf-mcp-sign"] = hmac.new(c["sign_key"].encode("utf-8"), raw, hashlib.sha256).hexdigest()
    elif body is not None and not isinstance(body, (bytes, bytearray, str)):
        payload = json.dumps(body, ensure_ascii=False)
        headers["content-type"] = "application/json"
    try:
        async with httpx.AsyncClient(timeout=timeout_ms / 1000.0) as client:
            res = await client.request(method, c["base_url"] + pathname, headers=headers, content=payload)
    except Exception as exc:
        raise AudioError(502, f"comfyfleet 请求失败：{str(exc)[:160]}", "audio_upstream_error")
    text = res.text
    try:
        js = res.json()
    except Exception:
        js = None
    if res.status_code >= 400:
        msg = (js or {}).get("error") if isinstance(js, dict) else None
        raise AudioError(400 if res.status_code == 400 else 502,
                         f"comfyfleet 错误：{str(msg or f'HTTP {res.status_code}')[:300]}", "audio_upstream_error")
    return {"status": res.status_code, "text": text, "json": js}


async def _submit_workflow(*, workflow: dict, task_kind: str, title: str) -> dict:
    body = {"prompt": workflow, "task_kind": task_kind, "target_instance": "4060", "title": title, "message": ""}
    js = (await _cf("/api/queue-tasks", method="POST", body=body, sign=True, timeout_ms=60000)).get("json") or {}
    if not js.get("ok"):
        raise AudioError(502, f"提交音频任务失败：{js.get('error') or '未知错误'}", "audio_submit_failed")
    return js


async def _wait_task(task_no, timeout_ms: int = 240000, interval_ms: int = 1500) -> dict:
    deadline = time.time() + timeout_ms / 1000.0
    while time.time() < deadline:
        js = (await _cf(f"/api/queue-tasks/by-no/{task_no}", timeout_ms=15000)).get("json") or {}
        st = str(js.get("status") or "").lower()
        if st in ("verified", "completed", "done"):
            return js
        if st in ("failed", "error", "cancelled", "withdrawn"):
            raise AudioError(502, f"音频任务失败：{str(js.get('error') or st)[:200]}", "audio_task_failed")
        time.sleep(interval_ms / 1000.0)
    raise AudioError(504, "音频任务超时", "audio_timeout")


async def _download_artifact(art_url: str) -> tuple[bytes, str]:
    c = _cfg()
    try:
        async with httpx.AsyncClient(timeout=60.0) as client:
            r = await client.get(c["base_url"] + art_url, headers={"x-cf-token": c["token"]})
    except Exception as exc:
        raise AudioError(502, f"下载音频产物失败：{str(exc)[:120]}", "audio_artifact_failed")
    if r.status_code >= 400:
        raise AudioError(502, f"下载音频产物失败 HTTP {r.status_code}", "audio_artifact_failed")
    return r.content, r.headers.get("content-type") or "application/octet-stream"


async def synthesize_speech(text: str, voice: str | None = None, speed: float | None = None) -> dict:
    """文本转语音：默认 IndexTTS25 夏一可声纹（4060），其它 voice 走 Kokoro。"""
    t = str(text or "").strip()
    if not t:
        raise AudioError(400, "缺少 input 文本", "invalid_request")
    if len(t) > 5000:
        raise AudioError(400, "input 文本过长（最多 5000 字）", "invalid_request")
    v = str(voice or "xiayike")
    sp = float(speed) if speed is not None else 1.0
    if v == "xiayike" or v.lower().startswith("indextts"):
        wf = {
            "1": {"class_type": "LoadAudio", "inputs": {"audio": "xiayike_B.wav"}},
            "2": {"class_type": "IndexTTS25BaseNode", "inputs": {
                "text": t, "reference_audio": ["1", 0], "lang": "ZH",
                "duration_factor": sp, "seed": 121}},
            "3": {"class_type": "SaveAudio", "inputs": {"audio": ["2", 0], "filename_prefix": "credit_tts"}},
        }
    else:
        wf = {"1": {"class_type": "SpeechKokoroTTS",
                    "inputs": {"text": t, "voice": v, "speed": sp, "filename_prefix": "credit_tts"}}}
    task = await _submit_workflow(workflow=wf, task_kind="tts", title=f"TTS {t[:24]}")
    task_no = task.get("task_no") or task.get("taskNo") or task.get("number") or task.get("id")
    done = await _wait_task(task_no)
    arts = done.get("artifacts") or []
    art = next((a for a in arts if str(a.get("name") or a.get("filename") or "").lower().endswith(
        (".wav", ".flac", ".mp3", ".ogg", ".opus"))), arts[0] if arts else None)
    if not art or not art.get("url"):
        raise AudioError(502, "音频任务没有产物", "audio_no_artifact")
    data, ctype = await _download_artifact(art["url"])
    filename = str(art.get("filename") or art.get("name") or "speech.wav")
    if not ctype or "octet-stream" in ctype:
        ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else "wav"
        ctype = {"wav": "audio/wav", "flac": "audio/flac", "mp3": "audio/mpeg",
                 "ogg": "audio/ogg", "opus": "audio/opus"}.get(ext, "audio/wav")
    return {"audio": data, "content_type": ctype, "filename": filename, "task_no": task_no}


async def transcribe_audio(audio: bytes, filename: str = "audio.wav", language: str = "zh") -> dict:
    """语音转文本：上传音频到 comfyfleet 素材库 → LoadAudio + SpeechSenseVoiceASR。"""
    if not audio:
        raise AudioError(400, "缺少音频数据", "invalid_request")
    safe = "".join(ch for ch in str(filename or "audio.wav") if ch.isalnum() or ch in "._-") or "audio.wav"
    name = f"credit_asr_{int(time.time() * 1000)}_{safe[-80:]}"
    md5 = hashlib.md5(audio).hexdigest()
    up = await _cf(f"/api/inputs?name={name}&md5={md5}", method="POST", body=audio, timeout_ms=120000)
    stored = (up.get("json") or {}).get("name") or name
    lang = language if language in ("auto", "zh", "en", "yue", "ja", "ko") else "zh"
    wf = {
        "1": {"class_type": "LoadAudio", "inputs": {"audio": stored}},
        "2": {"class_type": "SpeechSenseVoiceASR", "inputs": {"audio": ["1", 0], "language": lang,
                                                                "use_itn": True, "filename_prefix": "credit_asr"}},
    }
    task = await _submit_workflow(workflow=wf, task_kind="asr", title=f"ASR {safe[:32]}")
    task_no = task.get("task_no") or task.get("taskNo") or task.get("number") or task.get("id")
    done = await _wait_task(task_no)
    arts = done.get("artifacts") or []
    if not arts:
        raise AudioError(502, "ASR 任务没有产物", "audio_no_artifact")
    art = next((a for a in arts if str(a.get("name") or a.get("filename") or "").lower().endswith(
        (".txt", ".json", ".srt"))), arts[0])
    data, _ = await _download_artifact(art["url"])
    text = data.decode("utf-8", "replace")
    if str(art.get("name") or art.get("filename") or "").lower().endswith(".json"):
        try:
            j = json.loads(text)
            text = str(j.get("text") or j.get("transcript") or j.get("result") or text)
        except Exception:
            pass
    return {"text": text.strip(), "task_no": task_no}
