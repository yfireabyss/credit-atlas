#!/usr/bin/env python3
"""独立前端容器：提供静态控制台页面，并流式反向代理业务 API 到后端容器。

容器间通过 Docker Compose 服务名（credit-atlas-mcp:3100）寻址，不写死任何 IP。
仅依赖 Python 标准库，不依赖 Node 运行时。
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse
from pathlib import Path

PORT = int(os.environ.get("PORT", "8080"))
API_TARGET = (os.environ.get("API_TARGET") or "http://credit-atlas-mcp:3100").rstrip("/")
PAGE_FILE = Path(__file__).resolve().with_name("console.html")
LOG_PATH = os.environ.get("FRONTEND_LOG") or ""


def _log_line(text: str) -> None:
    """把前端代理日志追加到持久化文件（容器重建后不丢）；未配置 FRONTEND_LOG 时仅走 stderr。"""
    if not LOG_PATH:
        return
    try:
        os.makedirs(os.path.dirname(LOG_PATH) or ".", exist_ok=True)
        with open(LOG_PATH, "a", encoding="utf-8") as fh:
            fh.write(time.strftime("%Y-%m-%d %H:%M:%S") + " " + text + "\n")
    except Exception:
        pass

PROXY_PREFIXES = (
    "/api", "/v1", "/mcp", "/models", "/chat/completions", "/responses",
    "/messages", "/search", "/web_search", "/audio/speech",
    "/audio/transcriptions", "/audio/voice", "/audio/audio", "/plugins",
)

# 逐跳首部不得透传
HOP_BY_HOP = {
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
    "te", "trailers", "transfer-encoding", "upgrade", "host",
}


def should_proxy(pathname: str) -> bool:
    return any(pathname == p or pathname.startswith(p + "/") for p in PROXY_PREFIXES)


def read_request_body(handler: BaseHTTPRequestHandler) -> bytes:
    """读取请求体，支持 Content-Length 与 chunked 两种编码。"""
    te = (handler.headers.get("Transfer-Encoding") or "").lower()
    if "chunked" in te:
        chunks = []
        while True:
            line = handler.rfile.readline().strip()
            if not line:
                return b"".join(chunks)
            size = int(line.split(b";", 1)[0], 16)
            if size == 0:
                while handler.rfile.readline().strip():
                    pass
                return b"".join(chunks)
            chunks.append(handler.rfile.read(size))
            handler.rfile.read(2)  # CRLF
    length = handler.headers.get("Content-Length")
    if length:
        return handler.rfile.read(int(length))
    return b""


class FrontendHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "credit-atlas-frontend-py/1.0"

    def log_message(self, fmt, *args):
        line = "[frontend] " + (fmt % args)
        sys.stderr.write(line + "\n")
        _log_line(line)

    def _send_json(self, status: int, payload: dict):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)
        self.wfile.flush()

    def _serve_console(self):
        try:
            raw = PAGE_FILE.read_bytes()
        except OSError as exc:
            self._send_json(500, {"error": "页面加载失败", "detail": str(exc)[:200]})
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)
        self.wfile.flush()

    def _proxy(self, path_with_query: str):
        target = API_TARGET + path_with_query
        body = read_request_body(self) if self.command not in ("GET", "HEAD") else b""
        headers = {
            key: val for key, val in self.headers.items()
            if key.lower() not in HOP_BY_HOP
        }
        headers["Host"] = urlparse(API_TARGET).netloc
        headers["X-Forwarded-Host"] = self.headers.get("Host", "")
        headers["X-Forwarded-Proto"] = "http"
        headers["X-Forwarded-For"] = self.client_address[0] if self.client_address else ""
        headers["Connection"] = "close"
        if body or self.headers.get("Content-Length"):
            headers["Content-Length"] = str(len(body))
        req = urllib.request.Request(target, data=body if body else None, headers=headers, method=self.command)
        try:
            # 不设超时：SSE / 长连接由上游生命周期决定
            resp = urllib.request.urlopen(req, timeout=None)
        except urllib.error.HTTPError as exc:
            resp = exc
        except (urllib.error.URLError, OSError) as exc:
            self._send_json(502, {"error": "后端 API 暂不可用", "detail": str(exc)[:160]})
            self.close_connection = True
            return

        status = resp.status
        self.send_response(status)
        for key, val in resp.headers.items():
            lower = key.lower()
            if lower in HOP_BY_HOP or lower == "content-length":
                continue
            self.send_header(key, val)
        # 关闭连接定界，逐块写出并立即 flush，不缓冲 SSE 事件
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        if self.command == "HEAD" or status in (204, 304):
            resp.close()
            return
        read1 = getattr(resp, "read1", None)
        try:
            while True:
                chunk = read1(4096) if read1 else resp.read(1)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            resp.close()

    def _handle(self):
        path = urlparse(self.path)
        if path.path == "/health":
            self._send_json(200, {"ok": True, "role": "frontend", "apiTarget": API_TARGET})
            return
        if should_proxy(path.path):
            self._proxy(self.path)
            return
        # 前端静态资源：仅允许 frontend 根目录及 css/js/vendor 单层子目录
        rel = path.path.lstrip("/") or "index.html"
        root = Path(__file__).resolve().parent
        parts = rel.split("/")
        allowed = (len(parts) == 1 and rel.endswith((".js", ".html", ".css"))) or                   (len(parts) == 2 and parts[0] in ("css", "js", "vendor") and rel.endswith((".js", ".css")))
        if allowed:
            asset = (root / rel).resolve()
            if asset.parent == (root / parts[0] if len(parts) == 2 else root) and asset.is_file():
                data = asset.read_bytes()
                ctype = ("application/javascript; charset=utf-8" if rel.endswith(".js")
                         else "text/css; charset=utf-8" if rel.endswith(".css")
                         else "text/html; charset=utf-8")
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(data)
                return
        self._serve_console()

    def do_GET(self):
        self._handle()

    def do_POST(self):
        self._handle()

    def do_PUT(self):
        self._handle()

    def do_PATCH(self):
        self._handle()

    def do_DELETE(self):
        self._handle()

    def do_HEAD(self):
        self._handle()

    def do_OPTIONS(self):
        self._handle()


def main():
    server = ThreadingHTTPServer(("0.0.0.0", PORT), FrontendHandler)
    server.daemon_threads = True
    print(f"credit-atlas-frontend listening on :{PORT}, proxy -> {API_TARGET}", flush=True)
    _log_line(f"credit-atlas-frontend listening on :{PORT}, proxy -> {API_TARGET}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
