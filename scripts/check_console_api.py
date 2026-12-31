#!/usr/bin/env python3
"""检查前端控制台调用的 /api/* 接口是否都在 Python 后端 api.py 中实现。"""
import os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
html = open(os.path.join(ROOT, "frontend", "console.html"), encoding="utf-8").read()
src = open(os.path.join(ROOT, "backend_py", "app", "api.py"), encoding="utf-8").read()
called = {c.lstrip("'") for c in re.findall(r"'/api/[a-zA-Z0-9_/\-{}]+", html)}
routes = set(re.findall(r'@app\.(?:get|post|put|patch|delete)\("(/api/[^"]+)"', src))
# APIRouter 分域路由（backend_py/app/routers/*.py）
routers_dir = os.path.join(ROOT, "backend_py", "app", "routers")
if os.path.isdir(routers_dir):
    for fn in os.listdir(routers_dir):
        if fn.endswith(".py"):
            rsrc = open(os.path.join(routers_dir, fn), encoding="utf-8").read()
            routes.update(re.findall(r'@router\.(?:get|post|put|patch|delete)\("(/api/[^"]+)"', rsrc))
# 插件路由：register_route("GET", "/api/...", handler)
plug_dir = os.path.join(ROOT, "plugins")
if os.path.isdir(plug_dir):
    for fn in os.listdir(plug_dir):
        fp = os.path.join(plug_dir, fn, "backend", "plugin.py")
        if os.path.isfile(fp):
            psrc = open(fp, encoding="utf-8").read()
            routes.update(re.findall(r'register_route\(\s*["\'](?:GET|POST|PUT|PATCH|DELETE)["\']\s*,\s*["\'](/api/[^"\']+)["\']', psrc))
def norm(p):
    p = re.sub(r"\{[^}]+\}", "*", p); p = re.sub(r"/\*.*", "", p); return p
missing = sorted(c for c in called if c.startswith("/api/") and not any(norm(c).startswith(norm(r)) or norm(r).startswith(norm(c)) for r in routes))
if missing:
    print("[guard] 前端调用的接口缺少后端实现:\n" + "\n".join("  " + m for m in missing)); sys.exit(1)
print(f"[guard] 前端接口覆盖 OK（调用 {len(called)} 个，后端路由 {len(routes)} 条）")
