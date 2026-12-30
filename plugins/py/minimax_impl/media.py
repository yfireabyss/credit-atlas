"""MiniMax 多模态与官方资源接口（插件自持，全部按 platform.minimax.cn/docs 官方契约）。

这一组接口走的是「按量付费 API」域：``https://api.minimax.cn`` + ``Authorization: Bearer <API_KEY>``
（平台上一把 sk- 开头的按量付费 API Key，不是 OAuth 的 mmoat_ token —— 实测 OAuth token
调这些接口会得到 1004 login fail）。插件配置项 ``apiKey`` 同时用于这一组接口。

覆盖的官方端点（2026-12-29 实测/文档）：

视频生成 V2（异步任务）
  POST   /v2/video_generation                  创建任务（content 多模态：text/image_url/video_url/audio_url）
  GET    /v2/query/video_generation/{task_id}  查询单任务（status: queued|running|succeeded|failed|cancelled）
  GET    /v2/query/video_generation            查询任务列表（page_num/page_size/filter.*）
  DELETE /v2/video_generation/{task_id}        取消（queued）或删除（succeeded/failed）
  POST   /v2/h3_context_ir                     创建 H3-Context-IR（只生成增强提示词，不生成视频）
  POST   /v2/video_regeneration                创建视频再生成任务（768P 源 → 2K）

图片生成（同步，支持 SSE）
  POST   /v1/images/generations                文生图（MiniMax-H3-Image / -Highspeed）
  POST   /v1/images/edits                      图片编辑（1~16 张参考图；JSON 或 multipart）
  POST   /v1/h3_image_context_ir               单独做 Prompt 增强（不生成图片）

语音
  POST   /v1/t2a_v2                            同步语音合成（非流式/流式，hex 或 url）
  POST   /v1/t2a_async_v2                      创建异步语音合成任务
  GET    /v1/query/t2a_async_query_v2          查询异步语音任务状态
  POST   /v1/speech_to_text                    语音识别（multipart/form-data）
  POST   /v1/get_voice                         查询音色（system / voice_cloning / voice_generation）
  POST   /v1/delete_voice                      删除音色
  POST   /v1/voice_design                      音色设计
  POST   /v1/voice_clone                       音色快速复刻

文件管理
  POST   /v1/files/upload                      上传（multipart；purpose 必填）
  GET    /v1/files/list                        列出（?purpose=）
  GET    /v1/files/retrieve                    检索（?file_id=）→ FileObject + download_url
  GET    /v1/files/retrieve_content            下载内容（?file_id=，二进制）
  POST   /v1/files/delete                      删除（body {file_id, purpose}）

Admin API（需 Admin Key，不是普通 API Key）
  GET    /v1/admin/balance                     账户余额
  GET    /v1/admin/api_keys                    列出按量付费 API Key（脱敏）
  POST   /v1/admin/api_keys                    创建 API Key
  GET    /v1/admin/api_keys/{api_key_id}       查询单个
  POST   /v1/admin/api_keys/{api_key_id}       更新（名称/启停）
  DELETE /v1/admin/api_keys/{api_key_id}       删除

⚠️ 计费与幂等提醒（文档原文）：
- 图片生成「不支持幂等」：请求发出后即使客户端超时/断开，服务端仍会完成并对成功图片计费；
  用 OpenAI SDK 时请设 ``max_retries=0``，不要自动重试。
- 图片 / 视频 / 语音都按成功结果计费，本模块只转发，不预报价。
- 异步媒体产物 URL 有效期短（图片 24h、视频 7 天查询窗口、异步语音下载 URL 9h）——
  需要长期保存请立即下载转存。
"""
from __future__ import annotations

import time
from datetime import datetime, timezone, timedelta
from typing import Any

import httpx

from . import pool

API_HOST_CN = "https://api.minimax.cn"
API_HOST_GLOBAL = "https://api.minimax.io"


def _log_error(event: str, exc: BaseException | str | None = None, **context) -> None:
    """统一错误日志（PLUGIN_SPEC 第 10 节）：插件异常不得静默 pass。"""
    try:
        from ._core import core as _core
        _core("error_log").error(event, exc, component="minimax", plugin_id="minimax",
                                 origin="plugin", **context)
    except Exception:
        pass


def api_host(site: str = "cn") -> str:
    return API_HOST_GLOBAL if str(site or "cn").lower() == "global" else API_HOST_CN


def _headers(token: str) -> dict:
    return {"authorization": f"Bearer {token}", "accept": "application/json",
            "content-type": "application/json"}


def _err_text(data: Any) -> str:
    """从 OAI 风格 / base_resp 风格响应里取可读错误。"""
    if not isinstance(data, dict):
        return ""
    err = data.get("error")
    if isinstance(err, dict):
        return str(err.get("message") or err.get("type") or "")
    base = data.get("base_resp")
    if isinstance(base, dict):
        try:
            code = int(base.get("status_code") or 0)
        except Exception:
            code = 0
        if code:
            return f"{base.get('status_msg') or '业务错误'}（code={code}）"
    return str(data.get("message") or "")


async def _request(token: str, method: str, path: str, *, site: str = "cn",
                   params: dict | None = None, json_body: Any = None,
                   data: Any = None, files: Any = None, content: bytes | None = None,
                   headers_extra: dict | None = None, timeout: float = 60.0) -> tuple[int, Any, dict]:
    """统一请求；返回 (status, parsed_or_text, response_headers)。"""
    url = f"{api_host(site)}{path}"
    hdr = _headers(token)
    if headers_extra:
        hdr.update(headers_extra)
    if files is not None or data is not None:
        hdr.pop("content-type", None)  # 让 httpx 自己带 multipart boundary
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.request(method, url, headers=hdr, params=params,
                                       json=json_body if (json_body is not None and files is None and data is None) else None,
                                       data=data, files=files, content=content)
    except Exception as exc:
        return 0, {"error": f"请求失败：{str(exc)[:160]}"}, {}
    ctype = resp.headers.get("content-type", "")
    if "json" in ctype:
        try:
            parsed = resp.json()
        except Exception:
            parsed = {"error": resp.text[:300]}
    elif "text/event-stream" in ctype:
        parsed = {"sse": resp.text}
    else:
        parsed = {"raw_bytes": len(resp.content), "content_type": ctype}
    return resp.status_code, parsed, dict(resp.headers)


def _envelope_fail(data: Any) -> str:
    """OAI 风格 error 或 base_resp.status_code != 0 都算业务失败。"""
    return _err_text(data)


# ---------------------------------------------------------------------------
# 视频生成 V2
# ---------------------------------------------------------------------------
VIDEO_MODELS = ("MiniMax-H3", "MiniMax-H3-Highspeed", "MiniMax-H3-Lite", "MiniMax-H3-Max")
# 官方《创建视频生成任务》2026-12-30：分辨率与时长按模型分档
VIDEO_RESOLUTIONS = {
    "MiniMax-H3": ("768P", "2K"),
    "MiniMax-H3-Highspeed": ("480P", "768P"),
    "MiniMax-H3-Lite": ("480P", "768P"),
    "MiniMax-H3-Max": ("480P", "768P"),
}
VIDEO_DURATIONS = {
    "MiniMax-H3": (4, 15), "MiniMax-H3-Highspeed": (4, 15),
    "MiniMax-H3-Lite": (4, 15), "MiniMax-H3-Max": (5, 15),
}
VIDEO_RATIOS = ("adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16")
VIDEO_PROMPT_EXPANSION_MODES = ("disabled", "balanced", "quality")
VIDEO_RESPONSE_FORMATS = ("task", "flat")


def _video_request_guard(body: dict) -> str:
    """按官方《创建视频生成任务》(2026-12-30) 的必填与分档规则预检，省一次无效请求。"""
    model = str(body.get("model") or "").strip()
    if not model:
        return "缺少 model（可用：MiniMax-H3 / -Highspeed / -Lite / -Max）"
    if model not in VIDEO_MODELS:
        return f"model 不在可选范围：{', '.join(VIDEO_MODELS)}"
    content = body.get("content")
    if not isinstance(content, list) or not any(
            isinstance(c, dict) and c.get("type") == "text" and str(c.get("text") or "").strip()
            for c in content):
        return "content 必须包含一个非空 text 项（prompt 必填）"
    roles = {str(c.get("role") or "") for c in content if isinstance(c, dict) and c.get("role")}
    if roles & {"first_frame", "last_frame"} and roles & {
            "reference_image", "reference_video", "reference_audio"}:
        return "图生视频（first_frame/last_frame）与多模态参考（reference_*）互斥，不能混用"
    is_t2va = not roles
    resolution = str(body.get("resolution") or "").strip()
    if not resolution:
        return "缺少 resolution（必填）"
    if resolution not in VIDEO_RESOLUTIONS[model]:
        return f"{model} 的 resolution 仅支持 {', '.join(VIDEO_RESOLUTIONS[model])}"
    duration = body.get("duration")
    try:
        duration_i = int(duration)
    except (TypeError, ValueError):
        return "缺少 duration（必填，整数秒）"
    lo, hi = VIDEO_DURATIONS[model]
    if duration_i < lo or duration_i > hi:
        return f"{model} 的 duration 仅支持 {lo}~{hi} 秒"
    ratio = str(body.get("ratio") or "").strip()
    if ratio and ratio not in VIDEO_RATIOS:
        return f"ratio 不在可选范围：{', '.join(VIDEO_RATIOS)}"
    if is_t2va and (not ratio or ratio == "adaptive"):
        return "文生视频（content 仅 text）必须给 ratio，且不能为 adaptive"
    is_r2va = bool(roles & {"reference_image", "reference_video", "reference_audio"})
    if model == "MiniMax-H3-Lite" and is_r2va and (not ratio or ratio == "adaptive"):
        return "MiniMax-H3-Lite 多模态参考生视频不支持 adaptive，请显式指定 ratio"
    # 官方原文：MiniMax-H3-Max 系列尾帧需与 first_frame 成对传入
    if model == "MiniMax-H3-Max" and "last_frame" in roles and "first_frame" not in roles:
        return "MiniMax-H3-Max 的 last_frame 需与 first_frame 成对传入"
    extra = body.get("extra")
    if extra is not None:
        if not isinstance(extra, dict):
            return "extra 必须是对象"
        if model not in ("MiniMax-H3-Max",):
            return "extra 仅 MiniMax-H3-Max 支持"
        if set(extra) - {"prompt_expansion_mode"}:
            return "extra 仅支持 prompt_expansion_mode"
        mode = str(extra.get("prompt_expansion_mode") or "")
        if mode and mode not in VIDEO_PROMPT_EXPANSION_MODES:
            return f"prompt_expansion_mode 仅支持 {', '.join(VIDEO_PROMPT_EXPANSION_MODES)}"
    if "generate_audio" in body and not isinstance(body.get("generate_audio"), bool):
        return "generate_audio 必须是布尔值"
    if "aigc_watermark" in body and not isinstance(body.get("aigc_watermark"), bool):
        return "aigc_watermark 必须是布尔值"
    rf = str(body.get("response_format") or "")
    if rf and rf not in VIDEO_RESPONSE_FORMATS:
        return "response_format 仅支持 task / flat"
    return ""


async def video_create(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v2/video_generation —— 创建视频任务（异步），返回 task_id。"""
    if not isinstance(body, dict):
        return {"ok": False, "error": "请求体必须是对象"}
    guard = _video_request_guard(body)
    if guard:
        return {"ok": False, "error": guard}
    code, data, _ = await _request(token, "POST", "/v2/video_generation", site=site, json_body=body, timeout=120.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "taskId": str(data.get("task_id") or ""), "raw": data}


async def video_query(token: str, task_id: str, site: str = "cn") -> dict:
    """GET /v2/query/video_generation/{task_id} —— 查询单任务。"""
    tid = str(task_id or "").strip()
    if not tid:
        return {"ok": False, "error": "缺少 task_id"}
    code, data, _ = await _request(token, "GET", f"/v2/query/video_generation/{tid}", site=site, timeout=30.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    task = data.get("task") if isinstance(data.get("task"), dict) else data
    return {"ok": True, "task": task, "status": task.get("status"), "raw": data}


async def video_list(token: str, *, page_num: int = 1, page_size: int = 20,
                     status: str = "", model: str = "", task_type: str = "",
                     task_ids: list[str] | None = None, site: str = "cn") -> dict:
    """GET /v2/query/video_generation —— 分页查询最近 7 天任务列表。"""
    params: dict[str, Any] = {"page_num": max(1, int(page_num)), "page_size": max(1, min(100, int(page_size)))}
    if status:
        params["filter.status"] = status
    if model:
        params["filter.model"] = model
    if task_type:
        params["filter.task_type"] = task_type
    if task_ids:
        params["filter.task_ids"] = list(task_ids)
    code, data, _ = await _request(token, "GET", "/v2/query/video_generation", site=site, params=params, timeout=30.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "items": data.get("items") or [], "total": int(data.get("total") or 0), "raw": data}


async def video_delete(token: str, task_id: str, site: str = "cn") -> dict:
    """DELETE /v2/video_generation/{task_id} —— queued→取消，succeeded/failed→删记录。"""
    tid = str(task_id or "").strip()
    if not tid:
        return {"ok": False, "error": "缺少 task_id"}
    code, data, _ = await _request(token, "DELETE", f"/v2/video_generation/{tid}", site=site, timeout=30.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "action": data.get("action"), "status": data.get("status"), "raw": data}


async def video_context_ir(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v2/h3_context_ir —— 只生成结构化增强提示词（不创建视频任务）。"""
    if not isinstance(body, dict) or not str(body.get("model") or "").strip():
        return {"ok": False, "error": "缺少 model（仅 MiniMax-H3）"}
    code, data, _ = await _request(token, "POST", "/v2/h3_context_ir", site=site, json_body=body, timeout=120.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "taskId": str(data.get("task_id") or ""), "raw": data}


async def video_regeneration(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v2/video_regeneration —— 768P 源视频再生成为 2K。

    两种输入二选一：``source_task_id``（需白名单）或 ``content`` 里含
    ``role=base_video`` 的 video_url 项。都提供或都不提供都会被上游拒。
    """
    if not isinstance(body, dict):
        return {"ok": False, "error": "请求体必须是对象"}
    has_task = bool(str(body.get("source_task_id") or "").strip())
    content = body.get("content")
    has_base = isinstance(content, list) and any(
        isinstance(c, dict) and c.get("role") == "base_video" for c in content)
    if has_task == has_base:
        return {"ok": False, "error": "source_task_id 与 content(base_video) 必须且只能提供其一"}
    code, data, _ = await _request(token, "POST", "/v2/video_regeneration", site=site, json_body=body, timeout=120.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "taskId": str(data.get("task_id") or ""), "raw": data}


# ---------------------------------------------------------------------------
# 图片生成（同步）
# ---------------------------------------------------------------------------
IMAGE_MODELS = ("MiniMax-H3-Image", "MiniMax-H3-Image-Highspeed")
IMAGE_AREAS = ("1K", "2K", "4K")
IMAGE_OUTPUT_FORMATS = ("png", "jpeg", "jpg", "webp")


def _image_request_guard(body: dict) -> str:
    """按官方《H3-Image 文生图》(2026-12-30) 校验互斥/必填/枚举，省一次无效请求。"""
    if not isinstance(body, dict):
        return "请求体必须是对象"
    if not str(body.get("model") or "").strip():
        return "缺少 model（MiniMax-H3-Image / MiniMax-H3-Image-Highspeed）"
    if str(body.get("model") or "").strip() not in IMAGE_MODELS:
        return f"model 不在可选范围：{', '.join(IMAGE_MODELS)}"
    if not str(body.get("prompt") or "").strip():
        return "缺少 prompt"
    size = str(body.get("size") or "").strip()
    ratio = str(body.get("aspect_ratio") or "").strip()
    area = str(body.get("area") or "").strip()
    if size and size != "auto":
        if "x" not in size.lower():
            return "size 只能是 宽x高 或 auto"
        if ratio:
            return "size 为 宽x高 时不能传 aspect_ratio"
        if area:
            return "size 为 宽x高 时不能传 area"
    elif area and area not in IMAGE_AREAS:
        return f"area 仅支持 {', '.join(IMAGE_AREAS)}"
    if body.get("disable_prompt_enhanced") is True and (not size or size == "auto"):
        if not ratio or ratio == "auto":
            return "关闭 Prompt 增强时必须给具体 aspect_ratio（X:Y）"
    try:
        n = int(body.get("n") or 1)
        if n < 1 or n > 10:
            return "n 取值 1..10"
    except (TypeError, ValueError):
        return "n 必须是整数"
    if str(body.get("response_format") or "") == "b64_json" and body.get("stream") is True:
        return "b64_json 不支持 stream"
    fmt = str(body.get("output_format") or "")
    if fmt and fmt not in IMAGE_OUTPUT_FORMATS:
        return f"output_format 仅支持 {', '.join(IMAGE_OUTPUT_FORMATS)}"
    if body.get("stream") is True and str(body.get("response_format") or "") not in ("", "url"):
        return "stream 仅支持 response_format=url"
    oc = body.get("output_compression")
    if oc is not None:
        if isinstance(oc, bool) or not isinstance(oc, (int, float)) or not 0 <= int(oc) <= 100:
            return "output_compression 必须是 0~100 的整数"
    if "aigc_watermark" in body and not isinstance(body.get("aigc_watermark"), bool):
        return "aigc_watermark 必须是布尔值"
    return ""


def _image_outcome(code: int, data: Any) -> dict:
    """图片类接口统一出参：SSE(stream=true) 原样回传，否则结构化 data/usage/request_id。"""
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    if isinstance(data, dict) and "sse" in data:
        return {"ok": True, "status": code, "stream": True, "sse": data.get("sse") or "",
                "request_id": ""}
    return {"ok": True, "status": code, "data": data.get("data") or [],
            "output_format": data.get("output_format"), "usage": data.get("usage") or {},
            "created": data.get("created"), "request_id": data.get("request_id")}


async def image_generate(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/images/generations —— 文生图（同步，最长 600s；不支持幂等，别自动重试）。"""
    guard = _image_request_guard(body)
    if guard:
        return {"ok": False, "error": guard}
    code, data, _ = await _request(token, "POST", "/v1/images/generations", site=site,
                                   json_body=body, timeout=600.0)
    return _image_outcome(code, data)


async def image_edit(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/images/edits —— 图片编辑（JSON 写法，images[] 1~16 张）。"""
    guard = _image_request_guard(body)
    if guard:
        return {"ok": False, "error": guard}
    images = body.get("images")
    if not isinstance(images, list) or not images or len(images) > 16:
        return {"ok": False, "error": "images 必须为 1~16 张（每项 {image_url: ...}）"}
    code, data, _ = await _request(token, "POST", "/v1/images/edits", site=site,
                                   json_body=body, timeout=600.0)
    return _image_outcome(code, data)


async def image_edit_multipart(token: str, *, fields: dict, images: list[tuple[str, bytes, str]],
                               site: str = "cn") -> dict:
    """POST /v1/images/edits —— multipart 写法（兼容 OpenAI SDK images.edit，字段名 image / image[]）。

    ``images``: [(filename, bytes, content_type)]；``fields`` 里是 model/prompt/size 等表单字段。
    """
    if not images:
        return {"ok": False, "error": "至少 1 张参考图（1~16）"}
    data = {k: str(v) for k, v in (fields or {}).items() if v is not None and k not in ("images",)}
    files = [("image[]", (name, content, ctype or "image/png")) for name, content, ctype in images]
    code, parsed, _ = await _request(token, "POST", "/v1/images/edits", site=site,
                                     data=data, files=files, timeout=600.0)
    return _image_outcome(code, parsed)


async def image_context_ir(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/h3_image_context_ir —— 只做 Prompt 增强（不生成图片）。"""
    if not isinstance(body, dict) or not str(body.get("model") or "").strip():
        return {"ok": False, "error": "缺少 model（仅 MiniMax-H3-Image，Highspeed 不支持）"}
    if not str(body.get("prompt") or "").strip():
        return {"ok": False, "error": "缺少 prompt"}
    code, data, _ = await _request(token, "POST", "/v1/h3_image_context_ir", site=site,
                                   json_body=body, timeout=600.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


# ---------------------------------------------------------------------------
# 语音
# ---------------------------------------------------------------------------
T2A_MODELS = ("speech-2.8-hd", "speech-2.8-turbo", "speech-2.6-hd", "speech-2.6-turbo",
              "speech-02-hd", "speech-02-turbo", "speech-01-hd", "speech-01-turbo")
T2A_MAX_TEXT = 10000


def _t2a_request_guard(body: dict) -> str:
    """按官方《同步语音合成》文档的必填与上限做预检。"""
    model = str(body.get("model") or "").strip()
    text = str(body.get("text") or "").strip()
    if not model or not text:
        return "缺少 model 或 text"
    if model not in T2A_MODELS:
        return f"model 不在可选范围：{', '.join(T2A_MODELS)}"
    if len(text) >= T2A_MAX_TEXT:
        return f"text 长度必须小于 {T2A_MAX_TEXT} 字符（当前 {len(text)}）"
    if "aigc_watermark" in body and not isinstance(body.get("aigc_watermark"), bool):
        return "aigc_watermark 必须是布尔值"
    return ""


async def t2a_sync(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/t2a_v2 —— 同步语音合成（hex 或 url；流式时 SSE）。"""
    if not isinstance(body, dict):
        return {"ok": False, "error": "请求体必须是对象"}
    guard = _t2a_request_guard(body)
    if guard:
        return {"ok": False, "error": guard}
    code, data, _ = await _request(token, "POST", "/v1/t2a_v2", site=site, json_body=body, timeout=600.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    out = {"ok": True, "status": code, "raw": data}
    if isinstance(data, dict) and "sse" in data:
        out["stream"] = True
        out["sse"] = data.get("sse") or ""
    if isinstance(data, dict):
        out["data"] = data.get("data")
        out["extra_info"] = data.get("extra_info")
        out["trace_id"] = data.get("trace_id")
    return out


async def t2a_async_create(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/t2a_async_v2 —— 创建异步语音合成任务。"""
    if not isinstance(body, dict) or not str(body.get("model") or "").strip():
        return {"ok": False, "error": "缺少 model"}
    code, data, _ = await _request(token, "POST", "/v1/t2a_async_v2", site=site, json_body=body, timeout=120.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "taskId": str(data.get("task_id") or ""), "status": data.get("status"), "raw": data}


async def t2a_async_query(token: str, task_id: str, site: str = "cn") -> dict:
    """GET /v1/query/t2a_async_query_v2?task_id=... —— 查询异步语音任务。"""
    tid = str(task_id or "").strip()
    if not tid:
        return {"ok": False, "error": "缺少 task_id"}
    code, data, _ = await _request(token, "GET", "/v1/query/t2a_async_query_v2", site=site,
                                   params={"task_id": tid}, timeout=30.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": data.get("status"), "file_id": data.get("file_id"), "raw": data}


async def speech_to_text(token: str, *, filename: str, content: bytes, content_type: str = "audio/mpeg",
                         model: str = "asr-1.0", language: str = "", site: str = "cn") -> dict:
    """POST /v1/speech_to_text —— 语音识别（multipart/form-data，language 走请求头）。"""
    if not content:
        return {"ok": False, "error": "缺少音频文件"}
    headers_extra = {}
    if language:
        headers_extra["language"] = str(language)
    files = {"file": (filename or "audio.mp3", content, content_type or "audio/mpeg")}
    data = {"model": model or "asr-1.0"}
    code, parsed, _ = await _request(token, "POST", "/v1/speech_to_text", site=site,
                                     data=data, files=files, headers_extra=headers_extra, timeout=600.0)
    err = _envelope_fail(parsed)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": parsed}
    return {"ok": True, "status": code, "raw": parsed}


async def get_voice(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/get_voice —— 查询音色（system / voice_cloning / voice_generation / all）。"""
    payload = body if isinstance(body, dict) and body else {"voice_type": "system"}
    code, data, _ = await _request(token, "POST", "/v1/get_voice", site=site, json_body=payload, timeout=60.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    out = {"ok": True, "status": code, "raw": data}
    for key in ("system_voice", "voice_cloning", "voice_generation"):
        if key in data:
            out[key] = data[key]
    if data.get("next_cursor") is not None:
        out["next_cursor"] = data.get("next_cursor")
    return out


async def delete_voice(token: str, voice_id: str, voice_type: str = "voice_cloning",
                       site: str = "cn") -> dict:
    """POST /v1/delete_voice —— 删除音色（voice_type: voice_cloning / voice_generation）。"""
    if not str(voice_id or "").strip():
        return {"ok": False, "error": "缺少 voice_id"}
    body = {"voice_type": voice_type or "voice_cloning", "voice_id": str(voice_id)}
    code, data, _ = await _request(token, "POST", "/v1/delete_voice", site=site, json_body=body, timeout=30.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


async def voice_design(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/voice_design —— 音色设计（prompt + preview_text）。"""
    if not isinstance(body, dict) or not str(body.get("prompt") or "").strip():
        return {"ok": False, "error": "缺少 prompt"}
    if not str(body.get("preview_text") or "").strip():
        return {"ok": False, "error": "缺少 preview_text"}
    code, data, _ = await _request(token, "POST", "/v1/voice_design", site=site, json_body=body, timeout=120.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


async def voice_clone(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/voice_clone —— 音色快速复刻（需先上传 file_id）。"""
    if not isinstance(body, dict) or not str(body.get("file_id") or "").strip():
        return {"ok": False, "error": "缺少 file_id（先调 /v1/files/upload，purpose=voice_clone）"}
    if not str(body.get("voice_id") or "").strip():
        return {"ok": False, "error": "缺少 voice_id"}
    code, data, _ = await _request(token, "POST", "/v1/voice_clone", site=site, json_body=body, timeout=120.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


# ---------------------------------------------------------------------------
# 文件管理
# ---------------------------------------------------------------------------
FILE_PURPOSES = ("voice_clone", "prompt_audio", "t2a_async_input",
                 "video_generation_input", "image_generation_input")


async def file_upload(token: str, filename: str, content: bytes, purpose: str,
                      content_type: str = "application/octet-stream", site: str = "cn") -> dict:
    """POST /v1/files/upload —— multipart 上传（purpose 必填）。"""
    if not content:
        return {"ok": False, "error": "缺少文件内容"}
    if purpose not in FILE_PURPOSES:
        return {"ok": False, "error": f"purpose 必须是 {', '.join(FILE_PURPOSES)} 之一"}
    files = {"file": (filename or "file.bin", content, content_type or "application/octet-stream")}
    data = {"purpose": purpose}
    code, parsed, _ = await _request(token, "POST", "/v1/files/upload", site=site,
                                     data=data, files=files, timeout=600.0)
    err = _envelope_fail(parsed)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": parsed}
    return {"ok": True, "status": code, "file": parsed.get("file") or {}, "raw": parsed}


async def file_list(token: str, purpose: str = "", site: str = "cn") -> dict:
    """GET /v1/files/list —— 列出文件（可选按 purpose 过滤）。"""
    params = {"purpose": purpose} if purpose else None
    code, data, _ = await _request(token, "GET", "/v1/files/list", site=site, params=params, timeout=60.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "files": data.get("files") or [], "raw": data}


async def file_retrieve(token: str, file_id: str, site: str = "cn") -> dict:
    """GET /v1/files/retrieve?file_id=... —— 检索文件（含 download_url）。"""
    fid = str(file_id or "").strip()
    if not fid:
        return {"ok": False, "error": "缺少 file_id"}
    code, data, _ = await _request(token, "GET", "/v1/files/retrieve", site=site,
                                   params={"file_id": fid}, timeout=60.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "file": data.get("file") or {}, "raw": data}


async def file_content(token: str, file_id: str, site: str = "cn") -> tuple[int, bytes, str]:
    """GET /v1/files/retrieve_content?file_id=... —— 取二进制内容（返回 status, bytes, content-type）。"""
    fid = str(file_id or "").strip()
    if not fid:
        return 400, b"", ""
    try:
        async with httpx.AsyncClient(timeout=600.0) as client:
            resp = await client.get(f"{api_host(site)}/v1/files/retrieve_content",
                                    headers={"authorization": f"Bearer {token}"},
                                    params={"file_id": fid})
        return resp.status_code, resp.content, resp.headers.get("content-type", "")
    except Exception as exc:
        return 0, str(exc).encode()[:200], "text/plain"


async def file_delete(token: str, file_id: str, purpose: str, site: str = "cn") -> dict:
    """POST /v1/files/delete —— 删除文件（body {file_id, purpose}）。"""
    fid = str(file_id or "").strip()
    if not fid:
        return {"ok": False, "error": "缺少 file_id"}
    if not str(purpose or "").strip():
        return {"ok": False, "error": "缺少 purpose"}
    code, data, _ = await _request(token, "POST", "/v1/files/delete", site=site,
                                   json_body={"file_id": fid, "purpose": purpose}, timeout=60.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


# ---------------------------------------------------------------------------
# Admin API（admin key）
# ---------------------------------------------------------------------------
async def admin_balance(admin_key: str, site: str = "cn") -> dict:
    """GET /v1/admin/balance —— 账户余额（需 Admin Key，不是普通 API Key）。"""
    code, data, _ = await _request(admin_key, "GET", "/v1/admin/balance", site=site, timeout=30.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "balance": data}


async def admin_api_keys(admin_key: str, *, page: int = 1, page_size: int = 20, site: str = "cn") -> dict:
    """GET /v1/admin/api_keys —— 按创建时间倒序列出按量付费 API Key（脱敏）。"""
    code, data, _ = await _request(admin_key, "GET", "/v1/admin/api_keys", site=site,
                                   params={"page": page, "page_size": page_size}, timeout=30.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


async def admin_api_key_create(admin_key: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/admin/api_keys —— 创建按量付费 API Key（完整密钥仅创建时展示一次）。"""
    code, data, _ = await _request(admin_key, "POST", "/v1/admin/api_keys", site=site,
                                   json_body=body, timeout=30.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


async def admin_api_key_get(admin_key: str, api_key_id: str, site: str = "cn") -> dict:
    """GET /v1/admin/api_keys/{api_key_id} —— 查询单个 Key。"""
    if not str(api_key_id or "").strip():
        return {"ok": False, "error": "缺少 api_key_id"}
    code, data, _ = await _request(admin_key, "GET", f"/v1/admin/api_keys/{api_key_id}", site=site, timeout=30.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


async def admin_api_key_update(admin_key: str, api_key_id: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/admin/api_keys/{api_key_id} —— 更新名称/启停状态（不改密钥值）。"""
    if not str(api_key_id or "").strip():
        return {"ok": False, "error": "缺少 api_key_id"}
    code, data, _ = await _request(admin_key, "POST", f"/v1/admin/api_keys/{api_key_id}", site=site,
                                   json_body=body or {}, timeout=30.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


async def admin_api_key_delete(admin_key: str, api_key_id: str, site: str = "cn") -> dict:
    """DELETE /v1/admin/api_keys/{api_key_id} —— 永久删除按量付费 API Key。"""
    if not str(api_key_id or "").strip():
        return {"ok": False, "error": "缺少 api_key_id"}
    code, data, _ = await _request(admin_key, "DELETE", f"/v1/admin/api_keys/{api_key_id}", site=site, timeout=30.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


# ---------------------------------------------------------------------------
# 调用方（插件路由）统一入口：把上面的函数按 action 分发
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# 旧版视频生成（v1）—— Hailuo-2.3 / Hailuo-02 / Director / S2V-01
#   POST /v1/video_generation  (t2v / i2v / fl2v / s2v 共用一个端点，用 body 字段区分)
#   GET  /v1/query/video_generation?task_id=...   （status: Preparing|Queueing|Processing|Success|Fail）
# ---------------------------------------------------------------------------
async def video_v1_create(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/video_generation —— 旧版视频生成（文生/图生/首尾帧/主体参考）。"""
    if not isinstance(body, dict) or not str(body.get("model") or "").strip():
        return {"ok": False, "error": "缺少 model（如 MiniMax-Hailuo-2.3 / MiniMax-Hailuo-02 / S2V-01）"}
    code, data, _ = await _request(token, "POST", "/v1/video_generation", site=site, json_body=body, timeout=120.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "taskId": str(data.get("task_id") or ""), "raw": data}


async def video_v1_query(token: str, task_id: str, site: str = "cn") -> dict:
    """GET /v1/query/video_generation?task_id=... —— 旧版视频任务状态（含 file_id）。"""
    tid = str(task_id or "").strip()
    if not tid:
        return {"ok": False, "error": "缺少 task_id"}
    code, data, _ = await _request(token, "GET", "/v1/query/video_generation", site=site,
                                   params={"task_id": tid}, timeout=30.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": data.get("status"), "file_id": data.get("file_id"), "raw": data}


# ---------------------------------------------------------------------------
# 旧版图片生成（v1）—— image-01 / image-01-live
#   POST /v1/image_generation
# ---------------------------------------------------------------------------
async def image_v1_generate(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/image_generation —— 旧版图片生成（返回 data.image_urls 或 image_base64）。"""
    if not isinstance(body, dict):
        return {"ok": False, "error": "请求体必须是对象"}
    if not str(body.get("model") or "").strip():
        return {"ok": False, "error": "缺少 model（image-01 / image-01-live）"}
    if not str(body.get("prompt") or "").strip():
        return {"ok": False, "error": "缺少 prompt"}
    code, data, _ = await _request(token, "POST", "/v1/image_generation", site=site,
                                   json_body=body, timeout=600.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "data": data.get("data") or {},
            "metadata": data.get("metadata") or {}, "id": data.get("id"), "raw": data}


# ---------------------------------------------------------------------------
# 音乐 / 歌词
#   POST /v1/music_generation
#   POST /v1/lyrics_generation
#   POST /v1/music_cover_preprocess
# ---------------------------------------------------------------------------
async def music_generate(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/music_generation —— 音乐生成（music-3.0 / music-2.6 / music-cover）。"""
    if not isinstance(body, dict):
        return {"ok": False, "error": "请求体必须是对象"}
    if not str(body.get("model") or "").strip():
        return {"ok": False, "error": "缺少 model（music-3.0 / music-2.6 / music-cover）"}
    if body.get("model") == "music-cover" and not str(body.get("audio_url") or "").strip() \
            and not str(body.get("cover_feature_id") or "").strip():
        return {"ok": False, "error": "music-cover 需要 audio_url 或 cover_feature_id"}
    code, data, _ = await _request(token, "POST", "/v1/music_generation", site=site,
                                   json_body=body, timeout=600.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


async def lyrics_generate(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/lyrics_generation —— 歌词生成（mode: write_full_song / edit）。"""
    if not isinstance(body, dict) or not str(body.get("mode") or "").strip():
        return {"ok": False, "error": "缺少 mode（write_full_song / edit）"}
    code, data, _ = await _request(token, "POST", "/v1/lyrics_generation", site=site,
                                   json_body=body, timeout=120.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


async def music_cover_preprocess(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/music_cover_preprocess —— 翻唱前处理（取 cover_feature_id 与歌词结构）。"""
    if not isinstance(body, dict) or not str(body.get("audio_url") or "").strip():
        return {"ok": False, "error": "缺少 audio_url"}
    code, data, _ = await _request(token, "POST", "/v1/music_cover_preprocess", site=site,
                                   json_body=body, timeout=300.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


# ---------------------------------------------------------------------------
# 视频模板生成（video agent）
#   POST /v1/video_template_generation
#   GET  /v1/query/video_template_generation?task_id=...
# ---------------------------------------------------------------------------
async def video_template_create(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/video_template_generation —— 按模板生成视频（template_id + 文本/媒体输入）。"""
    if not isinstance(body, dict) or not str(body.get("template_id") or "").strip():
        return {"ok": False, "error": "缺少 template_id"}
    code, data, _ = await _request(token, "POST", "/v1/video_template_generation", site=site,
                                   json_body=body, timeout=120.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "taskId": str(data.get("task_id") or ""), "raw": data}


async def video_template_query(token: str, task_id: str, site: str = "cn") -> dict:
    """GET /v1/query/video_template_generation?task_id=... —— 模板任务状态。"""
    tid = str(task_id or "").strip()
    if not tid:
        return {"ok": False, "error": "缺少 task_id"}
    code, data, _ = await _request(token, "GET", "/v1/query/video_template_generation", site=site,
                                   params={"task_id": tid}, timeout=30.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "raw": data}


# ---------------------------------------------------------------------------
# Responses API（OpenAI Responses 兼容）
#   POST /v1/responses
#   POST /v1/responses/input_tokens
# ---------------------------------------------------------------------------
async def responses_create(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/responses —— Responses 兼容对话生成（流式由 stream=true 触发 SSE）。"""
    if not isinstance(body, dict) or not str(body.get("model") or "").strip():
        return {"ok": False, "error": "缺少 model"}
    if body.get("input") in (None, "", []):
        return {"ok": False, "error": "缺少 input"}
    code, data, _ = await _request(token, "POST", "/v1/responses", site=site,
                                   json_body=body, timeout=600.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


async def responses_input_tokens(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/responses/input_tokens —— 估算输入 Token（不生成）。"""
    if not isinstance(body, dict) or not str(body.get("model") or "").strip():
        return {"ok": False, "error": "缺少 model"}
    code, data, _ = await _request(token, "POST", "/v1/responses/input_tokens", site=site,
                                   json_body=body, timeout=120.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


# ---------------------------------------------------------------------------
# Admin 按量付费账单
#   GET /v1/admin/billing/costs
# ---------------------------------------------------------------------------
async def admin_billing_costs(admin_key: str, params: dict, site: str = "cn") -> dict:
    """GET /v1/admin/billing/costs —— 按时间桶查询按量付费费用（T+1，UTC+8 对齐）。"""
    if not isinstance(params, dict) or params.get("start_time") in (None, ""):
        return {"ok": False, "error": "缺少 start_time（Unix 秒）"}
    q: dict[str, Any] = {"start_time": params.get("start_time")}
    for k_src, k_dst in (("end_time", "end_time"), ("bucket_width", "bucket_width"),
                         ("limit", "limit"), ("page", "page")):
        if params.get(k_src) not in (None, ""):
            q[k_dst] = params.get(k_src)
    for key in ("group_by", "product_ids", "fee_ids", "api_key_ids"):
        v = params.get(key)
        if v:
            q[key] = v if isinstance(v, list) else [v]
    code, data, _ = await _request(admin_key, "GET", "/v1/admin/billing/costs", site=site,
                                   params=q, timeout=60.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


# ---------------------------------------------------------------------------
# 官方模型列表（OpenAI / Anthropic 两套兼容端点）
#   GET /v1/models                    （OpenAI 兼容，Bearer）
#   GET /anthropic/v1/models          （Anthropic 兼容）
# ---------------------------------------------------------------------------
async def models_list(token: str, *, style: str = "openai", limit: int | None = None,
                      after_id: str = "", before_id: str = "", site: str = "cn") -> dict:
    """官方模型列表。style=openai 走 /v1/models，style=anthropic 走 /anthropic/v1/models。"""
    st = str(style or "openai").lower()
    params: dict[str, Any] = {}
    if limit:
        params["limit"] = int(limit)
    if after_id:
        params["after_id"] = str(after_id)
    if before_id:
        params["before_id"] = str(before_id)
    path = "/anthropic/v1/models" if st == "anthropic" else "/v1/models"
    code, data, _ = await _request(token, "GET", path, site=site, params=params or None, timeout=30.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    items = data.get("data") if isinstance(data, dict) else None
    return {"ok": True, "status": code, "models": items if isinstance(items, list) else [],
            "raw": data}


async def model_get(token: str, model_id: str, *, style: str = "openai", site: str = "cn") -> dict:
    """GET /v1/models/{model_id}（或 /anthropic/v1/models/{model_id}）—— 单个模型信息。"""
    mid = str(model_id or "").strip()
    if not mid:
        return {"ok": False, "error": "缺少 model_id"}
    st = str(style or "openai").lower()
    base = "/anthropic/v1/models" if st == "anthropic" else "/v1/models"
    code, data, _ = await _request(token, "GET", f"{base}/{mid}", site=site, timeout=30.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


# ---------------------------------------------------------------------------
# 旧版文本对话 v2 / T2A WebSocket（非 HTTP 流）
#   POST /v1/text/chatcompletion_v2
#   wss://api.minimax.cn/ws/v1/t2a_v2
# ---------------------------------------------------------------------------
async def text_chat_v2(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/text/chatcompletion_v2 —— 旧版文本生成接口（模型 M4 / M3.1-Flash / M3）。"""
    if not isinstance(body, dict) or not str(body.get("model") or "").strip():
        return {"ok": False, "error": "缺少 model（MiniMax-M4 / -Highspeed / M3.1-Flash / M3）"}
    msgs = body.get("messages")
    if not isinstance(msgs, list) or not msgs:
        return {"ok": False, "error": "缺少 messages"}
    code, data, _ = await _request(token, "POST", "/v1/text/chatcompletion_v2", site=site,
                                   json_body=body, timeout=600.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


def _ws_url(site: str = "cn") -> str:
    host = "api.minimax.io" if str(site or "cn").lower() == "global" else "api.minimax.cn"
    return f"wss://{host}/ws/v1/t2a_v2"


async def t2a_websocket(token: str, body: dict, site: str = "cn", timeout: float = 120.0) -> dict:
    """通过官方 WebSocket 做流式语音合成，收集全部音频片段后返回。

    协议（官方 speech-t2a-websocket）：连接 → ``task_start``（含 model / voice_setting /
    audio_setting）→ 等 ``task_started`` → ``task_continue``（text）→ 收 ``data.audio`` 的
    hex 片段直到 ``is_final`` → ``task_finish`` 关闭。
    返回 ``{"ok", "audioHex", "bytes", "segments"}``。
    """
    if not isinstance(body, dict):
        return {"ok": False, "error": "请求体必须是对象"}
    text = str(body.get("text") or "").strip()
    if not text:
        return {"ok": False, "error": "缺少 text"}
    model = str(body.get("model") or "speech-2.8-hd")
    start_msg: dict[str, Any] = {"event": "task_start", "model": model}
    if isinstance(body.get("voice_setting"), dict):
        start_msg["voice_setting"] = body["voice_setting"]
    if isinstance(body.get("audio_setting"), dict):
        start_msg["audio_setting"] = body["audio_setting"]
    if body.get("language_boost"):
        start_msg["language_boost"] = body["language_boost"]
    if body.get("voice_modify"):
        start_msg["voice_modify"] = body["voice_modify"]
    try:
        import websockets
    except Exception as exc:
        return {"ok": False, "error": f"当前环境缺少 websockets 库：{exc}"}
    try:
        async with websockets.connect(_ws_url(site), additional_headers={
                "Authorization": f"Bearer {token}"}, open_timeout=timeout,
                max_size=None) as ws:
            await ws.send(__import__("json").dumps(start_msg, ensure_ascii=False))
            first = __import__("json").loads(await ws.recv())
            if first.get("event") != "task_started":
                return {"ok": False, "error": f"task_start 失败：{str(first)[:200]}"}
            await ws.send(__import__("json").dumps({"event": "task_continue", "text": text},
                                                 ensure_ascii=False))
            chunks: list[str] = []
            while True:
                msg = __import__("json").loads(await ws.recv())
                data = msg.get("data") or {}
                audio = data.get("audio") if isinstance(data, dict) else None
                if audio:
                    chunks.append(str(audio))
                if msg.get("is_final") or msg.get("event") == "task_finished":
                    break
            try:
                await ws.send(__import__("json").dumps({"event": "task_finish"}))
            except Exception as exc:
                _log_error("minimax_ws_task_finish_send_failed", exc)
    except Exception as exc:
        return {"ok": False, "error": f"WebSocket 失败：{str(exc)[:200]}"}
    joined = "".join(chunks)
    return {"ok": True, "audioHex": joined, "bytes": len(joined) // 2,
            "segments": len(chunks), "model": model}


async def t2a_websocket_bidi(token: str, body: dict, site: str = "cn", timeout: float = 120.0) -> dict:
    """双向 WebSocket 语音合成（``/ws/v1/t2a_v2_bidi``）：服务端自动攒句、可打断。

    事件流：connected_success → task_start → task_started → task_continue（可任意粒度）
    → task_continued / sentence_start / sentence_end → task_flush / task_finish → task_finished。
    ``text`` 可为字符串或字符串数组（数组时逐条发送，模拟流式）。
    """
    if not isinstance(body, dict):
        return {"ok": False, "error": "请求体必须是对象"}
    text = body.get("text")
    texts = [str(t) for t in text] if isinstance(text, list) else ([str(text)] if text else [])
    if not texts:
        return {"ok": False, "error": "缺少 text"}
    model = str(body.get("model") or "speech-2.8-hd")
    start_msg: dict[str, Any] = {"event": "task_start", "model": model}
    if isinstance(body.get("voice_setting"), dict):
        start_msg["voice_setting"] = body["voice_setting"]
    if isinstance(body.get("audio_setting"), dict):
        start_msg["audio_setting"] = body["audio_setting"]
    try:
        import websockets
    except Exception as exc:
        return {"ok": False, "error": f"当前环境缺少 websockets 库：{exc}"}
    import json as _json
    host = "api.minimax.io" if str(site or "cn").lower() == "global" else "api.minimax.cn"
    url = f"wss://{host}/ws/v1/t2a_v2_bidi"
    chunks: list[str] = []
    sentences: list[dict] = []
    try:
        async with websockets.connect(url, additional_headers={
                "Authorization": f"Bearer {token}"}, open_timeout=timeout,
                max_size=None) as ws:
            await ws.send(_json.dumps(start_msg, ensure_ascii=False))
            # 首条可能是 connected_success 或 task_started，都接受
            got_started = False
            for _ in range(2):
                m0 = _json.loads(await ws.recv())
                if m0.get("event") == "task_started":
                    got_started = True
                    break
                if m0.get("event") == "connected_success":
                    continue
            if not got_started:
                return {"ok": False, "error": "task_start 未返回 task_started"}
            for t in texts:
                await ws.send(_json.dumps({"event": "task_continue", "text": t}, ensure_ascii=False))
            await ws.send(_json.dumps({"event": "task_flush"}))
            await ws.send(_json.dumps({"event": "task_finish"}))
            while True:
                msg = _json.loads(await ws.recv())
                ev = msg.get("event")
                if ev == "sentence_end":
                    sentences.append({"text": msg.get("text") or "",
                                      "time_begin": msg.get("time_begin"),
                                      "time_end": msg.get("time_end")})
                d = msg.get("data") or {}
                if isinstance(d, dict) and d.get("audio"):
                    chunks.append(str(d["audio"]))
                if ev == "task_finished":
                    break
    except Exception as exc:
        return {"ok": False, "error": f"WebSocket 失败：{str(exc)[:200]}"}
    joined = "".join(chunks)
    return {"ok": True, "audioHex": joined, "bytes": len(joined) // 2,
            "segments": len(chunks), "sentences": sentences, "model": model}


# ---------------------------------------------------------------------------
# 官方 OpenAI / Anthropic 兼容端点（api.minimax.cn，按量付费 API Key）
#   POST /v1/chat/completions
#   POST /anthropic/v1/messages
#   POST /anthropic/v1/messages/count_tokens
# ---------------------------------------------------------------------------
async def chat_openai(token: str, body: dict, site: str = "cn") -> dict:
    """POST /v1/chat/completions —— 官方 OpenAI 兼容端点。"""
    if not isinstance(body, dict) or not str(body.get("model") or "").strip():
        return {"ok": False, "error": "缺少 model"}
    if not isinstance(body.get("messages"), list) or not body.get("messages"):
        return {"ok": False, "error": "缺少 messages"}
    code, data, _ = await _request(token, "POST", "/v1/chat/completions", site=site,
                                   json_body=body, timeout=600.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data}


async def chat_anthropic(token: str, body: dict, site: str = "cn") -> dict:
    """POST /anthropic/v1/messages —— 官方 Anthropic 兼容端点（含 cache_control 主动缓存）。"""
    if not isinstance(body, dict) or not str(body.get("model") or "").strip():
        return {"ok": False, "error": "缺少 model"}
    if not isinstance(body.get("messages"), list) or not body.get("messages"):
        return {"ok": False, "error": "缺少 messages"}
    code, data, _ = await _request(token, "POST", "/anthropic/v1/messages", site=site,
                                   json_body=body, timeout=600.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "raw": data,
            "usage": (data.get("usage") if isinstance(data, dict) else None) or {}}


async def chat_anthropic_count_tokens(token: str, body: dict, site: str = "cn") -> dict:
    """POST /anthropic/v1/messages/count_tokens —— Anthropic 兼容端点的 Token 计数。"""
    if not isinstance(body, dict) or not str(body.get("model") or "").strip():
        return {"ok": False, "error": "缺少 model"}
    code, data, _ = await _request(token, "POST", "/anthropic/v1/messages/count_tokens", site=site,
                                   json_body=body, timeout=120.0)
    err = _envelope_fail(data)
    if code != 200 or err:
        return {"ok": False, "status": code, "error": err or f"HTTP {code}", "raw": data}
    return {"ok": True, "status": code, "input_tokens": int((data or {}).get("input_tokens") or 0),
            "raw": data}


async def dispatch(action: str, token: str, body: dict, site: str = "cn") -> dict:
    """按 action 名分发媒体调用；返回统一 {ok, ...}。"""
    act = str(action or "").strip().lower()
    b = body if isinstance(body, dict) else {}
    if act == "video-create":
        return await video_create(token, b, site)
    if act == "video-query":
        return await video_query(token, str(b.get("taskId") or b.get("task_id") or ""), site)
    if act == "video-list":
        return await video_list(token, page_num=int(b.get("pageNum") or b.get("page_num") or 1),
                                page_size=int(b.get("pageSize") or b.get("page_size") or 20),
                                status=str(b.get("status") or ""), model=str(b.get("model") or ""),
                                task_type=str(b.get("taskType") or b.get("task_type") or ""),
                                task_ids=b.get("taskIds") or b.get("task_ids"), site=site)
    if act == "video-delete":
        return await video_delete(token, str(b.get("taskId") or b.get("task_id") or ""), site)
    if act == "video-context-ir":
        return await video_context_ir(token, b, site)
    if act == "video-regeneration":
        return await video_regeneration(token, b, site)
    if act == "image-generate":
        return await image_generate(token, b, site)
    if act == "image-edit":
        return await image_edit(token, b, site)
    if act == "image-context-ir":
        return await image_context_ir(token, b, site)
    if act == "t2a":
        return await t2a_sync(token, b, site)
    if act == "t2a-async-create":
        return await t2a_async_create(token, b, site)
    if act == "t2a-async-query":
        return await t2a_async_query(token, str(b.get("taskId") or b.get("task_id") or ""), site)
    if act == "get-voice":
        return await get_voice(token, b, site)
    if act == "delete-voice":
        return await delete_voice(token, str(b.get("voiceId") or b.get("voice_id") or ""),
                                  str(b.get("voiceType") or b.get("voice_type") or "voice_cloning"), site)
    if act == "voice-design":
        return await voice_design(token, b, site)
    if act == "voice-clone":
        return await voice_clone(token, b, site)
    if act == "file-list":
        return await file_list(token, str(b.get("purpose") or ""), site)
    if act == "file-retrieve":
        return await file_retrieve(token, str(b.get("fileId") or b.get("file_id") or ""), site)
    if act == "file-delete":
        return await file_delete(token, str(b.get("fileId") or b.get("file_id") or ""),
                                 str(b.get("purpose") or ""), site)
    if act == "admin-balance":
        return await admin_balance(token, site)
    if act == "admin-api-keys":
        return await admin_api_keys(token, page=int(b.get("page") or 1),
                                    page_size=int(b.get("pageSize") or b.get("page_size") or 20), site=site)
    if act == "admin-billing-costs":
        return await admin_billing_costs(token, b, site)
    if act == "video-v1-create":
        return await video_v1_create(token, b, site)
    if act == "video-v1-query":
        return await video_v1_query(token, str(b.get("taskId") or b.get("task_id") or ""), site)
    if act == "image-v1-generate":
        return await image_v1_generate(token, b, site)
    if act == "music-generate":
        return await music_generate(token, b, site)
    if act == "lyrics-generate":
        return await lyrics_generate(token, b, site)
    if act == "music-cover-preprocess":
        return await music_cover_preprocess(token, b, site)
    if act == "video-template-create":
        return await video_template_create(token, b, site)
    if act == "video-template-query":
        return await video_template_query(token, str(b.get("taskId") or b.get("task_id") or ""), site)
    if act == "responses":
        return await responses_create(token, b, site)
    if act == "responses-input-tokens":
        return await responses_input_tokens(token, b, site)
    if act == "model-get":
        return await model_get(token, str(b.get("modelId") or b.get("model_id") or ""),
                               style=str(b.get("style") or "openai"), site=site)
    if act == "chat-openai":
        return await chat_openai(token, b, site)
    if act == "chat-anthropic":
        return await chat_anthropic(token, b, site)
    if act == "chat-anthropic-count-tokens":
        return await chat_anthropic_count_tokens(token, b, site)
    if act == "text-chat-v2":
        return await text_chat_v2(token, b, site)
    if act == "t2a-ws":
        return await t2a_websocket(token, b, site)
    if act == "t2a-ws-bidi":
        return await t2a_websocket_bidi(token, b, site)
    if act == "models-list":
        return await models_list(token, style=str(b.get("style") or "openai"),
                                 limit=int(b.get("limit") or 0) or None,
                                 after_id=str(b.get("after_id") or ""),
                                 before_id=str(b.get("before_id") or ""), site=site)
    return {"ok": False, "error": f"未知 action: {action}"}
