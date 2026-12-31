#!/usr/bin/env python3
"""检查 Python 源码中的相对 import 目标是否存在（替代旧 Node 检查脚本）。"""
import os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
files = []
for base in (os.path.join(ROOT, "backend_py", "app"), os.path.join(ROOT, "plugins", "py"), os.path.join(ROOT, "plugins")):
    if os.path.isdir(base):
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [d for d in dirnames if d != "__pycache__"]
            for name in filenames:
                if name.endswith(".py"):
                    files.append(os.path.join(dirpath, name))
front = os.path.join(ROOT, "frontend", "server.py")
if os.path.isfile(front):
    files.append(front)

missing = []
for path in files:
    src = open(path, encoding="utf-8").read()
    for m in re.finditer(r"from\s+\.(?:([A-Za-z_][\w]*)|)\s*import\s+([^\n]+)", src):
        mod, names = m.group(1), m.group(2)
        pkg_dir = os.path.dirname(path)
        candidates = []
        if mod:
            candidates = [os.path.join(pkg_dir, mod + ".py"), os.path.join(pkg_dir, mod, "__init__.py")]
            if not any(os.path.exists(c) for c in candidates):
                missing.append(f"{os.path.relpath(path, ROOT)} -> .{mod}")
        else:
            for raw in names.replace("(", "").replace(")", "").split(","):
                name = raw.strip().split(" as ")[0].strip()
                if not name or name == "*":
                    continue
                if not (os.path.exists(os.path.join(pkg_dir, name + ".py")) or os.path.isdir(os.path.join(pkg_dir, name))):
                    missing.append(f"{os.path.relpath(path, ROOT)} -> .{name}")
if missing:
    print("[guard] 缺失的本地模块：\n" + "\n".join(missing))
    sys.exit(1)
print(f"[guard] 本地 import 全部存在（{len(files)} 个文件）")
