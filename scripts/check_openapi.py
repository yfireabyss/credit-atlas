#!/usr/bin/env python3
"""校验 docs/openapi.yaml 的基本结构与关键路径存在（Python 版守卫检查）。"""
import os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FILE = os.path.join(ROOT, "docs", "openapi.yaml")
REQUIRED = [
    "/health", "/api/login", "/api/auth/refresh", "/api/users", "/api/platform/providers",
    "/api/platform/accounts", "/api/platform/account-login/start", "/api/dashboard", "/api/query",
    "/api/balances", "/api/credits/detail", "/api/monitor/stream", "/api/plugins",
    "/api/ui/plugins", "/api/hot-reload/apply", "/v1/chat/completions",
]
if not os.path.isfile(FILE) or os.path.getsize(FILE) == 0:
    print("[openapi] 文件不存在或为空"); sys.exit(1)
text = open(FILE, encoding="utf-8").read()
if not re.search(r"^openapi:\s*3\.0\.3", text, re.M):
    print("[openapi] 缺少 openapi: 3.0.3"); sys.exit(1)
for key in ("info:", "paths:", "components:"):
    if key not in text:
        print(f"[openapi] 缺少 {key}"); sys.exit(1)
paths = {}
cur = None
in_paths = False
for line in text.splitlines():
    if re.match(r"^paths:\s*$", line):
        in_paths = True; continue
    if in_paths and re.match(r"^[A-Za-z]", line):
        in_paths = False
    if in_paths:
        m = re.match(r"^  (/\S+):\s*$", line)
        if m:
            cur = m.group(1); paths[cur] = set(); continue
        m2 = re.match(r"^    (get|post|put|patch|delete):\s*$", line)
        if m2 and cur:
            paths[cur].add(m2.group(1))
missing = [p for p in REQUIRED if p not in paths]
no_method = [p for p, ms in paths.items() if not ms]
if missing:
    print("[openapi] 缺少关键路径: " + ", ".join(missing)); sys.exit(1)
if no_method:
    print("[openapi] 路径缺少 HTTP 方法: " + ", ".join(no_method)); sys.exit(1)
print(f"[openapi] PASS ({len(paths)} paths)")
