"""DSH 模型供应插件托管核心：桥接本机 DSH profile，不部署 DSH。

桥接模式（按环境变量判定，默认 off 只读）：
- local：DSH_PROFILE_DIR 直接指向宿主 DSH profile 目录（需挂载到后端容器）
- remote：DSH_SSH_ALIAS + DSH_PROFILE_DIR 经 ssh 执行受限 Python 脚本读写
- off：仅能返回元数据，写接口返回 503

本模块只操作 package.json 与 cordis.patch.yml 两个 profile 文件，
不启停任何 DSH 服务进程，也不在 Python 侧实现 Cordis/LlmAdapter。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any

try:
    import yaml
except ImportError:  # pragma: no cover - 由 PyYAML>=6.0 提供
    yaml = None

from .config import settings

ID_RE = re.compile(r"^[a-zA-Z0-9_.-]{1,96}$")
PROVIDER_ROUTES: dict[str, tuple[str, ...]] = {
    "dsh-connect-workbuddy": ("workbuddy", "workbuddy-global"),
    "dsh-connect-trae": ("trae", "trae-enterprise", "trae-global"),
}
BUILTIN_CATALOG: list[dict] = [
    {"id": "dsh-connect-workbuddy", "name": "DSH Connect WorkBuddy",
     "description": "WorkBuddy 模型供应插件：国内/国际双区域、账号池与积分概览。",
     "source": "link:/home/fireabyss/31-Projects/dsh-connect-workbuddy",
     "enginesDsh": ">=0.1.7-rc.1 <0.4.0-0",
     "providerRoutes": list(PROVIDER_ROUTES["dsh-connect-workbuddy"]),
     "clientEntry": "lib/client.js"},
    {"id": "dsh-connect-trae", "name": "DSH Connect Trae",
     "description": "Trae 模型供应插件：国内/国际/企业三通道、账号池与签到。",
     "source": "link:/home/fireabyss/31-Projects/dsh-connect-trae",
     "enginesDsh": "",
     "providerRoutes": list(PROVIDER_ROUTES["dsh-connect-trae"]),
     "clientEntry": "lib/client.js"},
]
SOURCE_SAFE = re.compile(r"^[A-Za-z0-9_@./:+=-]+$")


class DshBridgeError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def bridge_info() -> dict:
    pdir = os.getenv("DSH_PROFILE_DIR", "").strip()
    alias = os.getenv("DSH_SSH_ALIAS", "").strip()
    version = os.getenv("DSH_VERSION", "").strip() or "0.3.0-rc.3"
    web_origin = os.getenv("DSH_WEB_ORIGIN", "").strip()
    if pdir and alias:
        mode = "remote"
    elif pdir:
        mode = "local"
    else:
        mode = "off"
    return {"bridgeMode": mode, "writable": mode != "off",
            "profileDir": pdir, "sshAlias": alias, "dsVersion": version,
            "webOrigin": web_origin, "webAuth": os.getenv("DSH_WEB_AUTH", "").strip()}


def _local_root(profile_dir: str) -> Path:
    p = Path(profile_dir).expanduser()
    if not p.is_dir():
        # 容器把宿主 profile 挂到 /host-dsh-profile；Dockerfile 默认 DSH_PROFILE_DIR 指向宿主路径
        alt = Path("/host-dsh-profile")
        if (os.getenv("DSH_PROFILE_HOST_DIR") or "").strip() and alt.is_dir() and (alt / "package.json").is_file():
            return alt
        raise DshBridgeError("DSH_PROFILE_DIR 目录不存在", 503)
    return p


def _read_text(rel: str) -> str:
    info = bridge_info()
    if info["bridgeMode"] == "off":
        raise DshBridgeError("DSH 桥接未启用", 503)
    if info["bridgeMode"] == "local":
        p = _local_root(info["profileDir"]) / rel
        if not p.is_file():
            return ""
        return p.read_text(encoding="utf-8")
    # remote：ssh <alias> python3 -c '<受限读取>' <profile_dir> <rel>
    code = ("import sys, pathlib; p=pathlib.Path(sys.argv[1])/sys.argv[2]; "
            "sys.stdout.write(p.read_text(encoding='utf-8') if p.is_file() else '')")
    try:
        r = subprocess.run(["ssh", info["sshAlias"], "python3", "-c", code, info["profileDir"], rel],
                           capture_output=True, text=True, timeout=20)
    except Exception as exc:
        raise DshBridgeError(f"SSH 读取失败: {str(exc)[:160]}", 503)
    if r.returncode != 0:
        raise DshBridgeError(f"SSH 读取失败: {r.stderr.strip()[:160]}", 503)
    return r.stdout


def _write_text(rel: str, text: str) -> None:
    info = bridge_info()
    if not info["writable"]:
        raise DshBridgeError("DSH 桥接未启用，无法写入", 503)
    if info["bridgeMode"] == "local":
        root = _local_root(info["profileDir"])
        target = root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".dsh-ca-", dir=str(target.parent))
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(text)
            os.replace(tmp, target)
        finally:
            if os.path.exists(tmp):
                try:
                    os.unlink(tmp)
                except Exception:
                    pass
        return
    code = ("import sys, pathlib, os, tempfile; "
            "p=pathlib.Path(sys.argv[1])/sys.argv[2]; p.parent.mkdir(parents=True, exist_ok=True); "
            "fd,tmp=tempfile.mkstemp(prefix='.dsh-ca-',dir=str(p.parent)); "
            "os.write(fd,sys.argv[3].encode('utf-8')); os.close(fd); os.replace(tmp,p)")
    try:
        r = subprocess.run(["ssh", info["sshAlias"], "python3", "-c", code,
                            info["profileDir"], rel, text],
                           capture_output=True, text=True, timeout=30)
    except Exception as exc:
        raise DshBridgeError(f"SSH 写入失败: {str(exc)[:160]}", 503)
    if r.returncode != 0:
        raise DshBridgeError(f"SSH 写入失败: {r.stderr.strip()[:160]}", 503)


def _backup(files: dict[str, str]) -> str:
    ts = time.strftime("%Y%m%d-%H%M%S", time.gmtime())
    data_dir = os.getenv("DATA_DIR") or settings.data_dir
    base = Path(data_dir) / "dsh-backups" / f"{ts}-{os.getpid()}"
    base.mkdir(parents=True, exist_ok=True)
    for rel, text in files.items():
        if text:
            dst = base / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_text(text, encoding="utf-8")
    return str(base)


def _load_json(text: str) -> dict:
    if not text.strip():
        return {}
    try:
        obj = json.loads(text)
        return obj if isinstance(obj, dict) else {}
    except Exception as exc:
        raise DshBridgeError(f"package.json 解析失败: {exc}", 500)


class _DshYamlLoader(yaml.SafeLoader if yaml else object):
    """容忍 DSH patch 的 `!!js <expr>` 标签（只读解析，不执行表达式）。"""
    pass


if yaml is not None:
    _DshYamlLoader.add_constructor("tag:yaml.org,2002:js",
                                   lambda loader, node: "$JS:" + str(loader.construct_scalar(node)))


def _load_patch(text: str) -> list:
    if not text.strip():
        return []
    if yaml is None:
        raise DshBridgeError("缺少 PyYAML 依赖", 500)
    try:
        obj = yaml.load(text, Loader=_DshYamlLoader)
        return obj if isinstance(obj, list) else []
    except Exception as exc:
        raise DshBridgeError(f"cordis.patch.yml 解析失败: {exc}", 500)


def _patch_row(rows: list, pid: str) -> dict | None:
    for row in rows:
        if isinstance(row, dict) and (row.get("id") == pid or (row.get("insert") and
                any(isinstance(x, dict) and x.get("id") == pid for x in row["insert"]))):
            return row
    return None


def _top_level_blocks(text: str) -> list[tuple[int, int, str]]:
    """把 cordis.patch.yml 切成顶层数组块：(起始行, 结束行, 块文本)，逐字保留注释与分隔空行。"""
    lines = text.splitlines(keepends=True)
    starts = [i for i, ln in enumerate(lines) if re.match(r"^-\s+\S", ln)]
    blocks: list[tuple[int, int, str]] = []
    for idx, s in enumerate(starts):
        e = starts[idx + 1] if idx + 1 < len(starts) else len(lines)
        # 块尾部的顶格空行与顶格注释属于分隔符，不并入块
        while e > s and (not lines[e - 1].strip() or lines[e - 1].startswith("#")):
            e -= 1
        blocks.append((s, e, "".join(lines[s:e])))
    return blocks


def _block_id(block: str, pid: str) -> bool:
    first = block.splitlines()[0] if block.splitlines() else ""
    # 兼容 "- id: foo"、"- {id: foo, ...}" 及 "- id: 'foo'"
    return bool(re.match(r"^-\s*(?:\{[^}]*|)\s*id\s*:\s*['\"]?" + re.escape(pid) + r"(?:['\"]?\s*[,}\s]|$)", first))


def _render_config_block(config: dict, indent: str = "  ") -> str:
    if yaml is None:  # pragma: no cover
        return ""
    body = yaml.safe_dump(config, allow_unicode=True, sort_keys=False).rstrip("\n")
    return "\n".join(indent + ln for ln in body.splitlines()) + "\n"


def _patch_text_edit(text: str, pid: str, action: str, name: str = "",
                     config: dict | None = None) -> tuple[str, bool]:
    """文本级 patch 编辑：只动目标块，其他行/注释逐字保留；返回 (新文本, 是否命中目标块)。"""
    blocks = _top_level_blocks(text)
    lines = text.splitlines(keepends=True)
    hit = any(_block_id(b, pid) for _, _, b in blocks)
    if action == "disable":
        if not hit:
            return text, False
        drop = set()
        for s, e, b in blocks:
            if _block_id(b, pid):
                drop.update(range(s, e))
        return "".join(ln for i, ln in enumerate(lines) if i not in drop), True
    if action in ("enable", "install"):
        if hit:
            return text, True
        suffix = "" if (not text or text.endswith("\n")) else "\n"
        block = f"- id: {pid}\n  name: {name or pid}\n"
        return text + suffix + block, False
    if action == "config":
        if not hit:
            return text, False
        out: list[str] = []
        for s, e, b in blocks:
            if not _block_id(b, pid):
                continue
            bl = b.splitlines(keepends=True)
            # 保留 id/name 与注释等行；移除原 config 子树后追加合并结果
            new_lines = []
            skip_config = False
            for ln in bl:
                stripped = ln.strip()
                if re.match(r"^config\s*:", stripped):
                    skip_config = True
                    continue
                if skip_config:
                    if ln.startswith((" ", "\t")) or not stripped:
                        continue
                    skip_config = False
                new_lines.append(ln)
            if config and yaml is not None:
                if new_lines and not new_lines[-1].endswith("\n"):
                    new_lines[-1] += "\n"
                new_lines.append("  config:\n")
                new_lines.append(_render_config_block(config, "    "))
            lines[s:e] = new_lines
            break
        return "".join(lines), True
    return text, hit


def _patch_enabled(rows: list, pid: str) -> bool:
    return _patch_row(rows, pid) is not None


def _package_installed(pkg: dict, pid: str) -> bool:
    deps = pkg.get("dependencies") or {}
    bundles = ((pkg.get("dsh") or {}).get("profile") or {}).get("bundles") or []
    return pid in deps or pid in bundles


def semver_tuple(v: str) -> tuple:
    nums = re.findall(r"\d+", str(v or ""))
    return tuple(int(x) for x in nums[:3]) or (0, 0, 0)


def engine_compatible(engines_dsh: str, running_version: str) -> bool:
    """简化 SemVer 区间判定：支持 >=x、<x、>x、<=x 与 ==x 组合。"""
    expr = str(engines_dsh or "").strip()
    if not expr:
        return True
    cur = semver_tuple(running_version)
    for part in re.split(r"[,\s]+", expr):
        part = part.strip()
        if not part or part == "*":
            continue
        m = re.match(r"^(>=|<=|>|<|==|=)?\s*v?(\d+(?:\.\d+){0,2})", part)
        if not m:
            return False
        op, target = m.group(1) or ">=", m.group(2)
        tgt = semver_tuple(target)
        if op in (">=", "=") and cur < tgt and not (op == "=" and cur[:len(tgt)] == tgt):
            return False
        if op == "==" and cur[:len(tgt)] != tgt:
            return False
        if op == ">" and cur <= tgt:
            return False
        if op == "<=" and cur > tgt:
            return False
        if op == "<" and cur >= tgt:
            return False
    return True


def validate_source(source: str) -> str:
    s = str(source or "").strip()
    if not s or len(s) > 500 or not SOURCE_SAFE.fullmatch(s):
        raise DshBridgeError("非法的插件安装源", 400)
    ok = (s.startswith("https://github.com/") or s.startswith("git@github.com:")
          or s.startswith("link:/") or s.startswith("/")
          or re.fullmatch(r"[a-zA-Z0-9_@./-]+", s) is not None)
    if not ok:
        raise DshBridgeError("安装源必须取自 Github、本地绝对路径或 npm 包名", 400)
    if ".." in s.split("/"):
        raise DshBridgeError("安装源不允许路径穿越", 400)
    return s


def validate_sha256(data: bytes, expected: str | None) -> None:
    if not expected:
        return
    got = hashlib.sha256(data).hexdigest().lower()
    if got != str(expected).lower():
        raise DshBridgeError("sha256 校验失败", 400)


def _bundle_root(pid: str) -> Path:
    info = bridge_info()
    root = _local_root(info["profileDir"])
    link = root / "node_modules" / pid
    if link.is_symlink():
        target = Path(os.readlink(link))
        if target.is_absolute():
            cand = Path(str(target).lstrip("/"))
            if (cand / "package.json").is_file():
                return cand
        else:
            resolved = (link.parent / target).as_posix()
            m = re.search(r"/31-Projects/([^/]+)$", resolved)
            if m:
                cand = Path("/home/fireabyss/31-Projects") / m.group(1)
                if (cand / "package.json").is_file():
                    return cand
    return root / "node_modules" / pid


def _parse_bundle_manifest(pid: str) -> dict:
    """从桥接目录读取 bundle 的 package.json 与 cordis.patch.yml。"""
    broot = _bundle_root(pid)
    pj = _load_json((broot / "package.json").read_text(encoding="utf-8") if (broot / "package.json").is_file() else "")
    patch_path = broot / "cordis.patch.yml"
    patch_text = patch_path.read_text(encoding="utf-8") if patch_path.is_file() else ""
    rows = _load_patch(patch_text)
    insert = []
    for row in rows:
        if isinstance(row, dict) and isinstance(row.get("insert"), list):
            insert.extend(x for x in row["insert"] if isinstance(x, dict))
        elif isinstance(row, dict):
            insert.append(row)
    config = {}
    for r in insert:
        if r.get("id") == pid or r.get("name") == pid:
            cfg = r.get("config")
            if isinstance(cfg, dict):
                config = cfg
            break
    dsh_meta = pj.get("dsh") or {}
    client_meta = dsh_meta.get("client") or {}
    return {
        "id": pid,
        "name": pj.get("displayName") or pj.get("name") or pid,
        "version": pj.get("version") or "",
        "description": pj.get("description") or "",
        "main": pj.get("main") or "",
        "patch": dsh_meta.get("bundle", {}).get("patch") if isinstance(dsh_meta.get("bundle"), dict) else "",
        "client": client_meta,
        "enginesDsh": (pj.get("engines") or {}).get("dsh") or "",
        "providerRoutes": list(PROVIDER_ROUTES.get(pid, ())),
        "insertRows": insert,
        "config": config,
    }


def status() -> dict:
    info = bridge_info()
    out = dict(info)
    out["installed"] = []
    if info["bridgeMode"] == "off":
        return out
    pkg = _load_json(_read_text("package.json"))
    rows = _load_patch(_read_text("cordis.patch.yml"))
    deps = pkg.get("dependencies") or {}
    for pid in sorted(set(list(PROVIDER_ROUTES) + [k for k in deps if str(k).startswith("dsh-connect-")])):
        if not ID_RE.fullmatch(pid):
            continue
        try:
            m = _parse_bundle_manifest(pid)
        except Exception:
            m = {"id": pid, "name": pid, "version": str(deps.get(pid) or ""),
                 "enginesDsh": "", "providerRoutes": list(PROVIDER_ROUTES.get(pid, ())),
                 "config": {}, "client": {}}
        out["installed"].append({
            "id": pid, "name": m["name"], "version": m["version"],
            "installed": _package_installed(pkg, pid),
            "enabled": _patch_enabled(rows, pid),
            "providerRoutes": m["providerRoutes"],
            "enginesDsh": m["enginesDsh"],
            "compatible": engine_compatible(m["enginesDsh"], info["dsVersion"]),
            "source": deps.get(pid) or "",
            "clientEntry": (m.get("client") or {}).get("platform") or "",
            "config": m.get("config") or {},
        })
    return out


def catalog() -> dict:
    info = bridge_info()
    inst = {x["id"]: x for x in status().get("installed") or []}
    items = []
    for entry in BUILTIN_CATALOG:
        e = dict(entry)
        cur = inst.get(e["id"]) or {}
        e["installed"] = bool(cur.get("installed"))
        e["enabled"] = bool(cur.get("enabled"))
        e["installedVersion"] = cur.get("version") or ""
        e["compatible"] = engine_compatible(e.get("enginesDsh"), info["dsVersion"])
        items.append(e)
    return {"bridgeMode": info["bridgeMode"], "writable": info["writable"], "plugins": items}


def detail(pid: str) -> dict:
    if not ID_RE.fullmatch(pid):
        raise DshBridgeError("插件 ID 非法", 400)
    info = bridge_info()
    pkg = _load_json(_read_text("package.json"))
    rows = _load_patch(_read_text("cordis.patch.yml"))
    row = _patch_row(rows, pid)
    try:
        m = _parse_bundle_manifest(pid)
    except Exception as exc:
        m = {"id": pid, "error": str(exc)}
    return {"ok": True, "id": pid, "manifest": m,
            "patchRow": row, "enabled": row is not None,
            "installed": _package_installed(pkg, pid),
            "dependenciesEntry": (pkg.get("dependencies") or {}).get(pid) or "",
            "bridgeMode": info["bridgeMode"]}


def _mutate_profile(pid: str, action: str, source: str = "", config: dict | None = None,
                    ref: str = "", sha256: str = "") -> dict:
    if not ID_RE.fullmatch(pid):
        raise DshBridgeError("插件 ID 非法", 400)
    info = bridge_info()
    if not info["writable"]:
        raise DshBridgeError("DSH 桥接未启用，无法修改 profile", 503)
    pkg_text = _read_text("package.json")
    patch_text = _read_text("cordis.patch.yml")
    backup = _backup({"package.json": pkg_text, "cordis.patch.yml": patch_text})
    pkg = _load_json(pkg_text)
    rows = _load_patch(patch_text)
    pkg.setdefault("dependencies", {})
    prof = pkg.setdefault("dsh", {}).setdefault("profile", {})
    bundles = prof.setdefault("bundles", [])
    deps = pkg["dependencies"]

    new_patch = patch_text
    try:
        if action == "install":
            src = validate_source(source or ref)
            validate_sha256((src + pid).encode("utf-8"), sha256)
            deps[pid] = src
            if pid not in bundles:
                bundles.append(pid)
            name = (pid if info["bridgeMode"] == "off" else
                    _parse_bundle_manifest(pid).get("name", pid))
            new_patch, _ = _patch_text_edit(new_patch, pid, "install", name=name)
        elif action == "enable":
            if pid not in deps:
                raise DshBridgeError("插件尚未安装，请先安装", 400)
            name = (pid if info["bridgeMode"] == "off" else
                    _parse_bundle_manifest(pid).get("name", pid))
            new_patch, _ = _patch_text_edit(new_patch, pid, "enable", name=name)
        elif action == "disable":
            new_patch, _ = _patch_text_edit(new_patch, pid, "disable")
        elif action == "config":
            row = _patch_row(rows, pid)
            if row is None:
                raise DshBridgeError("插件未启用，无法写入配置", 400)
            # Cordis patch 按 id 覆盖整行：必须重述 id/name，再合并 config
            old = row.get("config") if isinstance(row.get("config"), dict) else {}
            merged = dict(old)
            merged.update(config or {})
            new_patch, hit = _patch_text_edit(new_patch, pid, "config", config=merged)
            if not hit:
                raise DshBridgeError("定位插件配置行失败", 500)
        elif action == "update":
            if pid not in deps:
                raise DshBridgeError("插件未安装", 404)
            if source or ref:
                deps[pid] = validate_source(source or ref)
        elif action == "uninstall":
            deps.pop(pid, None)
            bundles[:] = [b for b in bundles if b != pid]
            new_patch, _ = _patch_text_edit(new_patch, pid, "disable")
        else:
            raise DshBridgeError("未知操作", 400)

        new_pkg = json.dumps(pkg, ensure_ascii=False, indent=2) + "\n"
        _write_text("package.json", new_pkg)
        _write_text("cordis.patch.yml", new_patch)
    except DshBridgeError:
        _write_text("package.json", pkg_text)
        _write_text("cordis.patch.yml", patch_text)
        raise
    except Exception as exc:
        _write_text("package.json", pkg_text)
        _write_text("cordis.patch.yml", patch_text)
        raise DshBridgeError(f"写入 profile 失败: {str(exc)[:160]}", 500)
    final_rows = _load_patch(new_patch)
    return {"ok": True, "id": pid, "action": action, "backup": backup,
            "enabled": _patch_enabled(final_rows, pid), "installed": _package_installed(pkg, pid)}


def install(pid: str, source: str, ref: str = "", sha256: str = "") -> dict:
    return _mutate_profile(pid, "install", source=source, ref=ref, sha256=sha256)


def enable(pid: str) -> dict:
    return _mutate_profile(pid, "enable")


def disable(pid: str) -> dict:
    return _mutate_profile(pid, "disable")


def set_config(pid: str, config: dict) -> dict:
    if not isinstance(config, dict):
        raise DshBridgeError("config 必须是对象", 400)
    return _mutate_profile(pid, "config", config=config)


def update(pid: str, source: str = "", ref: str = "") -> dict:
    return _mutate_profile(pid, "update", source=source, ref=ref)


def uninstall(pid: str) -> dict:
    return _mutate_profile(pid, "uninstall")


def client_asset(pid: str) -> tuple[bytes, str]:
    """读取 DSH 插件浏览器产物（client.js），供控制台动态加载。"""
    if not ID_RE.fullmatch(pid):
        raise DshBridgeError("插件 ID 非法", 400)
    info = bridge_info()
    if info["bridgeMode"] == "off":
        raise DshBridgeError("DSH 桥接未启用", 503)
    rel = f"node_modules/{pid}/lib/client.js"
    if info["bridgeMode"] == "local":
        root = _local_root(info["profileDir"])
        link = root / "node_modules" / pid
        probes = [root / rel]
        if link.is_symlink():
            target = Path(os.readlink(link))
            if target.is_absolute():
                probes.append(Path(str(target).lstrip("/")) / "lib" / "client.js")
            else:
                resolved = (link.parent / target).as_posix()
                m = re.search(r"/31-Projects/([^/]+)$", resolved)
                if m:
                    probes.append(Path("/home/fireabyss/31-Projects") / m.group(1) / "lib" / "client.js")
        for p in probes:
            if p.is_file():
                return p.read_bytes(), "application/javascript; charset=utf-8"
        raise DshBridgeError("插件前端产物不存在", 404)
    code = ("import sys, pathlib; p=pathlib.Path(sys.argv[1])/sys.argv[2]; "
            "sys.stdout.buffer.write(p.read_bytes() if p.is_file() else b'')")
    try:
        r = subprocess.run(["ssh", info["sshAlias"], "python3", "-c", code,
                            info["profileDir"], rel], capture_output=True, timeout=30)
    except Exception as exc:
        raise DshBridgeError(f"SSH 读取失败: {str(exc)[:160]}", 503)
    if r.returncode != 0 or not r.stdout:
        raise DshBridgeError("插件前端产物不存在", 404)
    return r.stdout, "application/javascript; charset=utf-8"
