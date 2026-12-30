#!/usr/bin/env python3
"""生成源码指纹清单 deploy/manifest.json（版本化部署的完整性基准）。

为什么需要它：线上事故的根因是「部署目录只更新了一部分文件，构建时无人能发现」。
清单把「哪些文件属于同一批」变成可校验的事实——部署 / 更新脚本逐个比对 sha256，
任何一个文件缺失或不匹配就拒绝部署，而不是等到 ImportError 才发现。

包含范围只列影响运行与构建的文件（源码、插件、前端、脚本、编排与版本号），
不含运行数据、凭据、文档与截图，避免无关变更造成校验噪声。

用法：
    python3 scripts/gen_manifest.py                     # 写入 deploy/manifest.json
    python3 scripts/gen_manifest.py --print             # 只打印不落盘
    python3 scripts/gen_manifest.py --verify            # 校验当前目录（0=通过）
    python3 scripts/gen_manifest.py --verify --root DIR # 校验指定目录
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 参与完整性校验的目录与单文件（相对仓库根）
DIRS = ["backend_py/app", "plugins", "frontend", "scripts"]

FILES = ["VERSION"]

# 构建产物与缓存不参与校验
SKIP_DIRS = {"__pycache__", ".pytest_cache", "node_modules", ".git"}

SKIP_SUFFIX = (".pyc", ".pyo", ".png", ".jpg", ".log")

# 加密实现源码只在开发仓，发行包只带编译产物 .so；清单不收录源码以免发行版校验失败
SKIP_NAMES = {"_token_crypto.py", "COMMIT"}


def _sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def _walk(root: str, rel_dir: str) -> list[str]:
    out: list[str] = []
    base = os.path.join(root, rel_dir)
    if not os.path.isdir(base):
        return out
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        for name in sorted(filenames):
            if name.endswith(SKIP_SUFFIX):
                continue
            if name in SKIP_NAMES:
                continue
            full = os.path.join(dirpath, name)
            out.append(os.path.relpath(full, root).replace(os.sep, "/"))
    return out


def _version(root: str) -> str:
    try:
        with open(os.path.join(root, "VERSION"), encoding="utf-8") as f:
            return f.read().strip().splitlines()[0].strip()
    except Exception:
        return "0.0.0"


def build(root: str = ROOT) -> dict:
    paths: list[str] = []
    for d in DIRS:
        paths.extend(_walk(root, d))
    for f in FILES:
        if os.path.isfile(os.path.join(root, f)):
            paths.append(f)
    files = {p: _sha256(os.path.join(root, p)) for p in sorted(set(paths))}
    return {
        "version": _version(root),
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "algorithm": "sha256",
        "files": files,
    }


def verify(root: str = ROOT) -> dict:
    """按清单校验目标目录，返回 {ok, missing, mismatch, extra}。"""
    man_path = os.path.join(root, "deploy", "manifest.json")
    try:
        with open(man_path, encoding="utf-8") as f:
            man = json.load(f)
    except Exception as exc:
        return {"ok": False, "error": f"清单不可读：{exc}", "missing": [], "mismatch": [], "extra": []}
    files = man.get("files") if isinstance(man.get("files"), dict) else {}
    missing, mismatch = [], []
    for rel, want in files.items():
        full = os.path.join(root, rel)
        if not os.path.isfile(full):
            missing.append(rel)
            continue
        if _sha256(full) != want:
            mismatch.append(rel)
    # 源码目录里存在但清单未记录的文件 = 混入了不明版本
    extra = []
    for d in DIRS:
        for rel in _walk(root, d):
            if rel not in files:
                extra.append(rel)
    return {"ok": not missing and not mismatch and not extra, "error": "",
            "version": man.get("version") or "", "total": len(files),
            "missing": missing, "mismatch": mismatch, "extra": extra}


def main(argv: list[str]) -> int:
    root = ROOT
    if "--root" in argv:
        i = argv.index("--root")
        if i + 1 < len(argv):
            root = os.path.abspath(argv[i + 1])
    if "--verify" in argv:
        res = verify(root)
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0 if res.get("ok") else 1
    doc = build(root)
    if "--print" in argv:
        print(json.dumps(doc, ensure_ascii=False, indent=2))
        return 0
    out = os.path.join(root, "deploy", "manifest.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1, sort_keys=True)
        f.write("\n")
    print(f"[manifest] 已写入 {out}（版本 {doc['version']}，{len(doc['files'])} 个文件）")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
