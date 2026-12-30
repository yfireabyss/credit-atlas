"""WorkBuddy 媒体生成（图片 / 视频），对应官方 CLI 的 ImageService / VideoService 协议。

文生图（同步，一次请求直接拿结果）：
  POST {chat}/v2/images/generations  body {model, prompt, size, ...}
  resp {code, msg, data:{created, data:[{url}|{b64_json}], usage:{credit}}}
改图：
  POST {chat}/v2/images/edits  body = 生图体 + image: [dataURL / url, ...]

视频（异步任务）：
  POST {chat}/v2/videos/generations  → data.id
  POST {chat}/v2/videos/tasks  {task_id}  → data.status: completed|failed, data[]
  （调用方轮询到终态后再下载 url）

上游会按积分计费（usage.credit），本模块只转发不预报价。
"""
from __future__ import annotations

import httpx

from . import growth


def _chat_of(doc: dict) -> str:
    return growth._bases(doc)[0]


def _hdr(doc: dict) -> dict:
    return growth._desktop_headers(doc)


def _envelope(r: httpx.Response):
    try:
        j = r.json()
    except Exception:
        j = {}
    code = j.get("code") if isinstance(j, dict) else None
    ok = r.status_code < 400 and code in (0, None)
    return ok, j, (str(j.get("msg") or j.get("message") or "") if isinstance(j, dict) else "")


def build_image_body(model: str, prompt: str, size: str | None = None, n: int | None = None,
                     images: list[str] | None = None) -> dict:
    """按官方 CLI 的 buildBaseRequestBody 前缀分支规则拼体。"""
    body = {"model": model, "prompt": prompt, "size": size or "1024x1024"}
    if model.startswith("hunyuan-"):
        body["n"] = int(n or 1)
    elif model.startswith("gemini-"):
        pass
    else:
        body["response_format"] = "b64_json"
        if n is not None:
            body["n"] = int(n)
    if images:
        body["image"] = list(images)
    return body


async def generate_image(doc: dict, model: str, prompt: str, size: str | None = None,
                         n: int | None = None) -> dict:
    url = _chat_of(doc) + "/v2/images/generations"
    body = build_image_body(model, prompt, size, n)
    async with httpx.AsyncClient(timeout=300.0) as c:
        r = await c.post(url, headers=_hdr(doc), json=body)
    ok, j, msg = _envelope(r)
    return _image_outcome(ok, r.status_code, j, msg)


async def edit_image(doc: dict, model: str, prompt: str, images: list[str],
                     size: str | None = None, n: int | None = None) -> dict:
    url = _chat_of(doc) + "/v2/images/edits"
    body = build_image_body(model, prompt, size, n, images=images)
    async with httpx.AsyncClient(timeout=300.0) as c:
        r = await c.post(url, headers=_hdr(doc), json=body)
    ok, j, msg = _envelope(r)
    return _image_outcome(ok, r.status_code, j, msg)


def _image_outcome(ok: bool, status: int, j, msg: str) -> dict:
    data = (j.get("data") if isinstance(j, dict) else None) or {}
    items = (data.get("data") if isinstance(data, dict) else None) or []
    out_items = []
    for it in items if isinstance(items, list) else []:
        if isinstance(it, dict):
            out_items.append({k: it.get(k) for k in ("url", "b64_json", "revised_prompt") if it.get(k)})
    usage = (data.get("usage") if isinstance(data, dict) else None) or {}
    return {"ok": bool(ok) and bool(out_items), "status": status,
            "images": out_items, "credit": float(usage.get("credit") or 0),
            "created": data.get("created") if isinstance(data, dict) else None,
            "error": "" if ok else (msg or f"HTTP {status}")}


def build_video_body(prompt: str, model: str, seconds: int = 5, resolution: str = "768P",
                     aspect_ratio: str | None = "16:9", image: str | None = None,
                     last_image: str | None = None, negative_prompt: str = "",
                     enable_audio: bool = True, watermark: bool = True) -> dict:
    body = {"prompt": prompt, "model": model, "seconds": int(seconds),
            "negative_prompt": negative_prompt or "", "watermark": bool(watermark)}
    if image:
        body["image_url"] = image
    if last_image:
        body["last_image_url"] = last_image
    extra = {"resolution": resolution, "enable_audio": bool(enable_audio)}
    if not image and not last_image and aspect_ratio:
        extra["aspect_ratio"] = aspect_ratio
    body["extra_parameters"] = extra
    return body


async def submit_video(doc: dict, body: dict) -> dict:
    url = _chat_of(doc) + "/v2/videos/generations"
    async with httpx.AsyncClient(timeout=120.0) as c:
        r = await c.post(url, headers=_hdr(doc), json=body)
    ok, j, msg = _envelope(r)
    data = (j.get("data") if isinstance(j, dict) else None) or {}
    task_id = str(data.get("id") or data.get("task_id") or "") if isinstance(data, dict) else ""
    return {"ok": bool(ok) and bool(task_id), "status": r.status_code, "taskId": task_id,
            "error": "" if ok else (msg or f"HTTP {r.status_code}"), "raw": data if not ok else None}


async def poll_video(doc: dict, task_id: str) -> dict:
    url = _chat_of(doc) + "/v2/videos/tasks"
    async with httpx.AsyncClient(timeout=60.0) as c:
        r = await c.post(url, headers=_hdr(doc), json={"task_id": task_id})
    ok, j, msg = _envelope(r)
    data = (j.get("data") if isinstance(j, dict) else None) or {}
    status = str(data.get("status") or "") if isinstance(data, dict) else ""
    items = []
    for it in (data.get("data") or []) if isinstance(data, dict) else []:
        if isinstance(it, dict) and it.get("url"):
            items.append(it.get("url"))
    usage = data.get("usage") if isinstance(data, dict) else None
    return {"ok": bool(ok), "status": r.status_code, "taskId": task_id, "state": status,
            "done": status in ("completed", "failed", "succeeded"),
            "urls": items,
            "credit": float((usage or {}).get("credit") or 0) if isinstance(usage, dict) else 0.0,
            "error": "" if ok else (msg or f"HTTP {r.status_code}")}
