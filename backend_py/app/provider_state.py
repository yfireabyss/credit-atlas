"""供应商状态（核心）：providers.json 自定义/禁用状态与 _provider_list 合并。

读取 plugins 清单时使用 plugin_runtime.PLUGIN_RESULT。
"""
from __future__ import annotations

import json
import os

from .config import settings
from .platform_state import get_platform
from . import plugin_runtime


def _providers_file() -> str:
    return os.path.join(settings.data_dir, "providers.json")


def _read_provider_state() -> dict:
    """旧版供应商插件状态文件 providers.json：{disabled:[...], custom:[...]}。"""
    try:
        doc = json.load(open(_providers_file(), encoding="utf-8"))
        if isinstance(doc, dict):
            return {"disabled": [str(x) for x in (doc.get("disabled") or [])],
                    "custom": [c for c in (doc.get("custom") or []) if isinstance(c, dict) and c.get("id")]}
    except Exception:
        pass
    return {"disabled": [], "custom": []}


def _write_provider_state(state: dict) -> None:
    path = _providers_file()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    doc = {"disabled": sorted(set(str(x) for x in (state.get("disabled") or []))),
           "custom": [c for c in (state.get("custom") or []) if isinstance(c, dict)]}
    tmp = f"{path}.tmp-{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


BUILTIN_PROVIDERS = []  # 供应商全部由 plugins/py 插件声明（WorkBuddy/Trae/MiniMax/DeepSeek web 等）


def _provider_list() -> list[dict]:
    """合并内置供应商 + providers.json 自定义 + 插件声明（按 id 去重），并应用启停状态。"""
    state = _read_provider_state()
    disabled = {str(x).lower() for x in state.get("disabled") or []}
    plugins = plugin_runtime.PLUGIN_RESULT.get("manifests") or []
    data = get_platform()
    out: list[dict] = []

    def add(p: dict) -> None:
        if not p.get("id") or any(x["id"].lower() == str(p["id"]).lower() for x in out):
            return
        p["enabled"] = str(p["id"]).lower() not in disabled and p.get("enabled", True) is not False
        out.append(p)

    for p in BUILTIN_PROVIDERS:
        add(dict(p))
    for p in (data.get("providers") or []):
        if isinstance(p, dict) and p.get("id"):
            add({"id": p.get("id"), "name": p.get("name") or p.get("id"), "enabled": p.get("enabled", True),
                 "builtin": bool(p.get("builtin")), "capabilities": p.get("capabilities") or [],
                 "ui": p.get("ui") or {}})
    for spec in state.get("custom") or []:
        pid = str(spec.get("id") or "").lower()
        add({"id": pid, "name": spec.get("name") or pid, "color": spec.get("color") or "#8fb4ff",
             "glyph": spec.get("glyph") or str(spec.get("name") or pid)[:2], "builtin": False,
             "custom": True, "note": spec.get("note") or "", "checkinInfo": "不支持",
             "capabilities": ["credentials"],
             "ui": {"manualToken": True, "region": False, "authCode": False,
                    "loginHint": f"{spec.get('name') or pid} 为自定义供应商：请使用「手动填写 accessToken」导入账号。"}})
    for m in plugins:
        if "provider" in (m.get("capabilities") or []):
            add({"id": m["id"], "name": m.get("providerName") or m.get("name") or m["id"],
                 "color": m.get("color") or "#8fb4ff",
                 "glyph": m.get("glyph") or str(m.get("name") or m["id"])[:2],
                 "builtin": bool(m.get("builtin", False)),
                 "checkinInfo": "接口签到" if "checkin" in (m.get("capabilities") or []) else "不支持",
                 "capabilities": m.get("capabilities") or [], "ui": m.get("ui") or {"manualToken": True},
                 "plugin": True, "tag": m.get("tag") or ""})
    return out

