"""Trae 图片上传（与 DSH 原生插件 dsh-connect-trae src/agent-v3.ts 同口径）。

上游 agent-v3 收图要先把它变成一个「资源 id」，三段式：

1. ``POST /api/ide/v1/get_resource_upload_url`` → 拿到 ``store_uri`` / ``auth`` / ``session_key``
   与 ``upload_hosts``；
2. ``PUT <upload_hosts>/<store_uri>`` → 直传字节，带 ``Content-CRC32`` 与真实 MIME；
3. ``POST /api/ide/v1/commit_resource_upload_result`` → 提交 ``oids`` / ``success_oids`` /
   ``session_key``，返回真正的 ``override_resource_id``（第三步是「建议性」的：
   PUT 成功就已经有可用 id，commit 失败不影响）。

拿到 id 后，图片以 ``{type:'image', image_id: id}`` 出现在 ``query`` 与 ``user_input.messages`` 里。

单图上限 8 MiB、单请求图片总量上限 20 MiB（DSH 实测口径）。
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import os
import uuid
from typing import Any

UPLOAD_URL_PATH = "/api/ide/v1/get_resource_upload_url"
UPLOAD_COMMIT_PATH = "/api/ide/v1/commit_resource_upload_result"
IMAGE_MAX_BYTES = 8 * 1024 * 1024
IMAGES_MAX_BYTES = 20 * 1024 * 1024

_MIME_EXT = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
}


class TraeImageError(Exception):
    """图片处理失败（带 HTTP 状态与错误类别，供网关分类）。"""

    def __init__(self, message: str, status: int = 400, kind: str = "client"):
        super().__init__(message)
        self.status = status
        self.kind = kind


def crc32_hex(data: bytes) -> str:
    """CRC32（IEEE）十六进制，8 位小写补零。"""
    import zlib
    return f"{zlib.crc32(data) & 0xFFFFFFFF:08x}"


def sniff_image_mime(data: bytes) -> str | None:
    """按字节头判定 MIME（不信任调用方声明的 MIME）。"""
    if len(data) >= 8 and data[0] == 0x89 and data[1] == 0x50 and data[2] == 0x4E and data[3] == 0x47:
        return "image/png"
    if len(data) >= 3 and data[0] == 0xFF and data[1] == 0xD8 and data[2] == 0xFF:
        return "image/jpeg"
    if len(data) >= 12 and data[8:12] == b"WEBP":
        return "image/webp"
    if len(data) >= 6 and data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    return None


def _decode_data_url(url: str) -> tuple[bytes, str]:
    """解析 base64 data URL，返回 (字节, MIME)。"""
    text = str(url or "")
    if not text.startswith("data:"):
        raise TraeImageError("unsupported image reference; expected a base64 data URL", 400)
    head, _, payload = text.partition(",")
    if not _:
        raise TraeImageError("malformed image data URL", 400)
    mime = head[5:].split(";")[0].strip().lower()
    if mime not in _MIME_EXT:
        raise TraeImageError(f"unsupported image MIME type: {mime}", 400)
    try:
        data = base64.b64decode(payload, validate=False)
    except (binascii.Error, ValueError) as exc:
        raise TraeImageError(f"image data is not valid base64: {exc}", 400) from exc
    if not data:
        raise TraeImageError("image data is empty", 400)
    if len(data) > IMAGE_MAX_BYTES:
        raise TraeImageError("image exceeds the 8 MiB per-image limit", 413)
    sniffed = sniff_image_mime(data)
    if sniffed != mime:
        raise TraeImageError("image MIME type does not match its bytes", 400)
    return data, mime


def _unwrap_envelope(value: Any) -> dict:
    """剥掉 Result/result/data/Data 外层。"""
    cur = value
    for _ in range(4):
        if not isinstance(cur, dict):
            break
        nxt = None
        for key in ("Result", "result", "data", "Data"):
            inner = cur.get(key)
            if isinstance(inner, dict):
                nxt = inner
                break
        if nxt is None:
            break
        cur = nxt
    return cur if isinstance(cur, dict) else {}


def _first_upload_host(value: Any) -> str:
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, list):
        for entry in value:
            host = _first_upload_host(entry)
            if host:
                return host
        return ""
    if isinstance(value, dict):
        for key in ("host", "url", "upload_host", "domain"):
            host = str(value.get(key) or "").strip()
            if host:
                return host
    return ""


def _override_resource_id(value: Any) -> str:
    """在响应里递归找 override_resource_id。"""
    if isinstance(value, dict):
        for key in ("override_resource_id", "overrideResourceId"):
            rid = str(value.get(key) or "").strip()
            if rid:
                return rid
        for entry in value.values():
            rid = _override_resource_id(entry)
            if rid:
                return rid
    elif isinstance(value, list):
        for entry in value:
            rid = _override_resource_id(entry)
            if rid:
                return rid
    return ""


def _http_error(prefix: str, status: int, detail: str) -> TraeImageError:
    if status == 401:
        return TraeImageError(f"{prefix}: HTTP {status} {detail}", 401, "authentication")
    if status == 403:
        return TraeImageError(f"{prefix}: HTTP {status} {detail}", 403, "client")
    if status == 429:
        return TraeImageError(f"{prefix}: HTTP {status} {detail}", 429, "soft_rate")
    if status >= 500:
        return TraeImageError(f"{prefix}: HTTP {status} {detail}", status, "server")
    return TraeImageError(f"{prefix}: HTTP {status} {detail}", 400, "client")


async def upload_image(client, origin: str, headers_for_upload, url: str) -> str:
    """上传一张 data URL 图片，返回上游资源 id。

    ``headers_for_upload()`` 必须给出可直接发往上游的请求头（含鉴权）。
    """
    data, mime = _decode_data_url(url)
    filename = f"{uuid.uuid4()}.{_MIME_EXT[mime]}"
    headers = headers_for_upload()
    meta_resp = await client.post(origin + UPLOAD_URL_PATH, headers=headers,
                                   json={"targets": [filename], "biz_type": "image"})
    if meta_resp.status_code >= 400:
        raise _http_error("image upload URL request failed", meta_resp.status_code,
                          meta_resp.text[:300])
    info = _unwrap_envelope(meta_resp.json())
    stores = info.get("store_infos") if isinstance(info.get("store_infos"), list) else []
    store = stores[0] if stores and isinstance(stores[0], dict) else {}
    store_uri = str(store.get("store_uri") or store.get("storeUri") or "").strip()
    auth = str(store.get("auth") or store.get("Authorization") or "").strip()
    session_key = str(info.get("session_key") or info.get("sessionKey") or "").strip()
    override = str(store.get("override_resource_id") or store.get("overrideResourceId") or "").strip() \
        or _override_resource_id(info)
    if not store_uri:
        raise TraeImageError("image upload URL response has no store_uri", 400)
    put_url = store_uri
    if not put_url.startswith("http://") and not put_url.startswith("https://"):
        host = _first_upload_host(info.get("upload_hosts") or info.get("uploadHosts"))
        if not host:
            raise TraeImageError("image upload URL response has no upload_hosts", 400)
        base = host if "://" in host else f"https://{host}"
        put_url = f"{base.rstrip('/')}/{store_uri.lstrip('/')}"
    put_resp = await client.put(put_url, headers={"Authorization": auth, "Content-CRC32": crc32_hex(data),
                                                  "Content-Type": mime}, content=data)
    if put_resp.status_code >= 400:
        raise _http_error("image upload failed", put_resp.status_code, put_resp.text[:300])
    image_id = override or store_uri
    try:
        commit = await client.post(origin + UPLOAD_COMMIT_PATH, headers=headers,
                                   json={"oids": [store_uri], "success_oids": [store_uri],
                                         "session_key": session_key, "biz_type": "image"})
        if commit.status_code < 400:
            image_id = _override_resource_id(commit.json()) or image_id
    except Exception:
        # commit 是建议性的：PUT 成功就已经有可用 id
        pass
    return image_id
