#!/usr/bin/env python3
"""把 plugins/py/<id>.py（含 <stem>_impl/）与 plugins/ui/<id>.js 打成插件包 zip，
并在 marketplace/index.json 里登记/更新对应版本条目。

用法（发布/开发时用，不在运行时使用）：
    python3 scripts/pack_plugin.py hello-ui 1.0.0 --changelog "首次发布"
    python3 scripts/pack_plugin.py hello-ui 1.0.0 --category 示例 --summary "..."

产物：marketplace/packages/<id>-<version>.zip（内含相对 USER_PLUGIN_DIR 的路径）
      marketplace/index.json（schema credit-atlas-plugin-market/v1）
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PY_DIR = os.path.join(ROOT, "plugins", "py")
UI_DIR = os.path.join(ROOT, "plugins", "ui")
MARKET_DIR = os.path.join(ROOT, "marketplace")
PKG_DIR = os.path.join(MARKET_DIR, "packages")
INDEX = os.path.join(MARKET_DIR, "index.json")
SCHEMA = "credit-atlas-plugin-market/v1"


def _read_manifest(entry_file: str) -> dict:
    """从插件入口源码里取 manifest 字段（不执行代码）。"""
    text = open(entry_file, encoding="utf-8").read()
    out = {"id": None, "name": None, "version": None, "apiVersion": 1, "description": ""}
    import re
    for key in ("id", "name", "version"):
        m = re.search(r'"%s"\s*:\s*"([^"]+)"' % key, text)
        if m:
            out[key] = m.group(1)
    m = re.search(r'"description"\s*:\s*"([^"]+)"', text)
    if m:
        out["description"] = m.group(1)
    return out


def _manifest_of(pid: str) -> dict:
    """读该插件入口里的 manifest 文字字段（不执行代码）。"""
    stem = pid.replace("-", "_")
    for cand in (f"{pid}.py", f"{stem}.py"):
        p = os.path.join(PY_DIR, cand)
        if os.path.isfile(p):
            try:
                return _read_manifest(p)
            except Exception:
                return {}
    return {}


def _collect(pid: str) -> list[tuple[str, str]]:
    """收集该插件要进包的 (arcname, abs_path) 列表。"""
    stem = pid.replace("-", "_")
    entry = None
    for cand in (f"{pid}.py", f"{stem}.py"):
        p = os.path.join(PY_DIR, cand)
        if os.path.isfile(p):
            entry = p
            break
    if entry is None:
        raise SystemExit(f"找不到插件入口：plugins/py/{pid}.py")
    entry_arc = f"{stem}.py"
    files = [(entry_arc, entry)]
    impl = os.path.join(PY_DIR, f"{stem}_impl")
    if os.path.isdir(impl):
        for dirpath, _dirs, names in os.walk(impl):
            for n in sorted(names):
                if not n.endswith(".py") or "__pycache__" in dirpath:
                    continue
                ap = os.path.join(dirpath, n)
                files.append((os.path.relpath(ap, PY_DIR).replace(os.sep, "/"), ap))
    ui = os.path.join(UI_DIR, f"{pid}.js")
    if os.path.isfile(ui):
        files.append((f"ui/{pid}.js", ui))
    return files


def pack(pid: str, version: str) -> dict:
    files = _collect(pid)
    os.makedirs(PKG_DIR, exist_ok=True)
    out_zip = os.path.join(PKG_DIR, f"{pid}-{version}.zip")
    with zipfile.ZipFile(out_zip, "w", zipfile.ZIP_DEFLATED) as zf:
        for arc, ap in files:
            zf.write(ap, arc)
    data = open(out_zip, "rb").read()
    return {"file": out_zip, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data),
            "files": [arc for arc, _ in files]}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("id")
    ap.add_argument("version")
    ap.add_argument("--changelog", default="")
    ap.add_argument("--summary", default="")
    ap.add_argument("--category", default="")
    ap.add_argument("--author", default="yfireabyss")
    ap.add_argument("--no-index", action="store_true", help="只打包，不改 index.json")
    a = ap.parse_args(argv)

    res = pack(a.id, a.version)
    print(f"[pack] {a.id} {a.version} -> {res['file']} ({res['size']} bytes) sha256={res['sha256']}")

    if a.no_index:
        return 0
    index = {"schema": SCHEMA, "updatedAt": "", "plugins": []}
    if os.path.isfile(INDEX):
        try:
            index = json.load(open(INDEX, encoding="utf-8"))
        except Exception:
            pass
    plugins = index.setdefault("plugins", [])
    man = _manifest_of(a.id)
    ent = next((p for p in plugins if p.get("id") == a.id), None)
    if ent is None:
        ent = {"id": a.id, "name": man.get("name") or a.id, "summary": "", "description": man.get("description") or "",
               "author": a.author, "category": a.category, "tags": [], "versions": []}
        plugins.append(ent)
    if man.get("name"):
        ent["name"] = man["name"]
    if man.get("description") and not ent.get("description"):
        ent["description"] = man["description"]
    if a.summary:
        ent["summary"] = a.summary
    if a.category:
        ent["category"] = a.category
    vs = ent.setdefault("versions", [])
    vs = [v for v in vs if v.get("version") != a.version]
    ent["versions"] = vs
    vs.append({
        "version": a.version,
        "apiVersion": 1,
        "minCoreVersion": "0.2.6",
        "publishedAt": __import__("time").strftime("%Y-%m-%dT%H:%M:%SZ", __import__("time").gmtime()),
        "changelog": a.changelog,
        "package": {
            "url": ("https://raw.githubusercontent.com/yfireabyss/credit-atlas/main/"
                    f"marketplace/packages/{a.id}-{a.version}.zip"),
            "sha256": res["sha256"], "size": res["size"],
        },
    })
    index["updatedAt"] = __import__("time").strftime("%Y-%m-%dT%H:%M:%SZ", __import__("time").gmtime())
    with open(INDEX, "w", encoding="utf-8") as fh:
        json.dump(index, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    print(f"[pack] 已更新 {INDEX}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
