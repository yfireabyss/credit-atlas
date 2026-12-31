"""孤儿平台残留清理：插件已删除但 platform.json / 凭据目录里还挂着它的数据。

用法：python3 scripts/cleanup_orphan_bindings.py [--dry-run]
幂等：可重复执行；只清理「已不存在插件」的平台，不动在册插件的数据。

清理面（与 plugin_manager 卸载级联清理同口径）：
- models.entries：bindings 指向孤儿平台的 binding；binding 清空且无其它平台的 entry 整条移除
- accounts：platform 匹配孤儿平台的账号行
- accountAvailability：孤儿平台的账号-模型不可用记录
- checkins：孤儿平台账号的签到记录
- data/credentials 下孤儿平台的凭据文件（deepseek-web.json 等，白名单匹配）
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PLUGINS_DIR = ROOT / "plugins"
PLATFORM_FILE = ROOT / "data" / "platform.json"
CRED_DIR = ROOT / "data" / "credentials"

# 各插件私有凭据文件的白名单（平台名 → 相对 CRED_DIR 的路径/目录）
CRED_ARTIFACTS = {
    "deepseek-web": ["deepseek-web.json"],
}


def installed_plugin_ids() -> set[str]:
    ids: set[str] = set()
    for d in PLUGINS_DIR.iterdir():
        if d.is_dir() and (d / "backend" / "plugin.py").is_file():
            ids.add(d.name.lower())
    return ids


def orphan_platforms(data: dict, installed: set[str]) -> set[str]:
    """platform.json 里出现过、但已没有对应插件目录的平台名（小写）。"""
    platforms: set[str] = set()
    for a in data.get("accounts") or []:
        if isinstance(a, dict) and a.get("platform"):
            platforms.add(str(a["platform"]).strip().lower())
    for e in (data.get("models") or {}).get("entries", []) if isinstance(data.get("models"), dict) else []:
        if isinstance(e, dict):
            for p in (e.get("bindings") or {}):
                platforms.add(str(p).strip().lower())
    for p in data.get("providers") or []:
        if isinstance(p, dict) and p.get("id"):
            platforms.add(str(p["id"]).strip().lower())
    # 在册插件 id 与其 providerName 都算「存在」
    for d in PLUGINS_DIR.iterdir():
        if not (d / "backend" / "plugin.py").is_file():
            continue
        try:
            src = (d / "backend" / "plugin.py").read_text(encoding="utf-8")
        except OSError:
            continue
        platforms.discard(d.name.lower())
        import re
        m = re.search(r'"providerName"\s*:\s*"([^"]+)"', src)
        if m:
            platforms.discard(m.group(1).strip().lower())
    return platforms


def main() -> int:
    dry = "--dry-run" in sys.argv
    installed = installed_plugin_ids()
    if not PLATFORM_FILE.is_file():
        print("[cleanup] platform.json 不存在，无事可做")
        return 0
    data = json.loads(PLATFORM_FILE.read_text(encoding="utf-8"))
    orphans = orphan_platforms(data, installed)
    if not orphans:
        print("[cleanup] 无孤儿平台，无事可做")
        return 0
    print(f"[cleanup] 孤儿平台: {sorted(orphans)}")
    changed = 0

    def mutate(d: dict) -> dict:
        nonlocal changed
        # 1) models.entries
        entries = (d.get("models") or {}).get("entries") if isinstance(d.get("models"), dict) else d.get("models")
        if isinstance(entries, list):
            kept = []
            for e in entries:
                if not isinstance(e, dict):
                    kept.append(e); continue
                bindings = e.get("bindings") or {}
                for p in list(bindings):
                    if str(p).strip().lower() in orphans:
                        bindings.pop(p); changed += 1
                if bindings:
                    kept.append(e)
                else:
                    changed += 1
            if isinstance(d.get("models"), dict):
                d["models"]["entries"] = kept
            else:
                d["models"] = kept
        # 2) accounts
        accs = d.get("accounts")
        if isinstance(accs, list):
            new = [a for a in accs if not (isinstance(a, dict) and str(a.get("platform") or "").strip().lower() in orphans)]
            if len(new) != len(accs):
                changed += len(accs) - len(new)
                d["accounts"] = new
        # 3) accountAvailability
        aa = d.get("accountAvailability")
        if isinstance(aa, dict):
            drop = [k for k, v in aa.items()
                    if isinstance(v, dict) and str(v.get("platform") or "").strip().lower() in orphans]
            for k in drop:
                aa.pop(k); changed += 1
        # 4) checkins
        cks = d.get("checkins")
        if isinstance(cks, list):
            new = [c for c in cks if not (isinstance(c, dict) and str(c.get("platform") or "").strip().lower() in orphans)]
            if len(new) != len(cks):
                changed += len(cks) - len(new)
                d["checkins"] = new

    if not dry:
        mutate(data)
        tmp = str(PLATFORM_FILE) + ".tmp"
        Path(tmp).write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, PLATFORM_FILE)
    else:
        probe = json.loads(json.dumps(data))
        mutate(probe)

    # 5) 凭据文件白名单
    for platform, rels in CRED_ARTIFACTS.items():
        if platform not in orphans:
            continue
        for rel in rels:
            f = CRED_DIR / rel
            if f.is_file():
                if dry:
                    print(f"[cleanup] 将删除凭据文件: {f}")
                else:
                    f.unlink()
                    print(f"[cleanup] 已删除凭据文件: {f}")

    print(f"[cleanup] {'将变更' if dry else '已变更'} {changed} 处 platform.json 记录")
    return 0


if __name__ == "__main__":
    sys.exit(main())
