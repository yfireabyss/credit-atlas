"""插件模型自动注册：供应商插件 manifest 声明 models 后，自动写入 platform.json 模型目录对应平台绑定。

约定（插件清单 `plugin["models"]`）：
- 元素可为字符串（同时作为模型目录 id 与上游 modelId），或字典：
  {"id": "minimax-m4", "name": "MiniMax-M4", "modelId": "MiniMax-M4",
   "contextWindow": 200000, "maxTokens": 8192, "input": ["text","image"],
   "tools": true, "creditMultiplier": 1}
- 已存在的模型条目只补充/更新该平台 binding 的缺省字段，不覆盖用户已设置的 exposed、
  启用状态、倍率等；新建条目默认 exposed=true。
"""
from __future__ import annotations
from typing import Any

from .platform_state import get_platform, save_platform


# 默认可能力：所有平台绑定的模型默认按「文本 + 图像输入、支持工具调用」声明。
# 识图能力属于平台模型的通用能力，不因某个绑定少写一个字段就丢失。
DEFAULT_INPUT = ["text", "image"]
DEFAULT_TOOLS = True


def _fill_capability_defaults(entries: list) -> int:
    """给所有模型绑定的缺失能力字段补默认值（input / tools），返回补写数量。

    只补「没写到」的字段，不覆盖用户或插件显式配置过的值。
    """
    filled = 0
    for e in entries:
        if not isinstance(e, dict):
            continue
        binds = e.get("bindings")
        if not isinstance(binds, dict):
            continue
        for _pid, b in binds.items():
            if not isinstance(b, dict):
                continue
            if not isinstance(b.get("input"), list) or not b.get("input"):
                b["input"] = list(DEFAULT_INPUT)
                filled += 1
            if "tools" not in b:
                b["tools"] = DEFAULT_TOOLS
                filled += 1
    return filled


def _normalize_modalities(entries: list) -> int:
    """把绑定上的 output 模态补成列表（缺省为 ["text"]），兼容只写字符串或空值的旧数据。

    仅补「缺省」与类型规范化，不覆盖已声明的能力；不认识的值原样保留。
    """
    filled = 0
    for e in entries:
        if not isinstance(e, dict):
            continue
        for _pid, b in (e.get("bindings") or {}).items():
            if not isinstance(b, dict):
                continue
            out = b.get("output")
            if isinstance(out, str):
                b["output"] = [out]
                filled += 1
            elif not isinstance(out, list):
                b["output"] = ["text"]
                filled += 1
            if isinstance(b.get("input"), str):
                b["input"] = [b["input"]]
                filled += 1
    return filled


def _spec_dict(spec: Any) -> dict | None:
    if isinstance(spec, str):
        s = spec.strip()
        return {"id": s, "name": s, "modelId": s} if s else None
    if not isinstance(spec, dict):
        return None
    mid = str(spec.get("id") or spec.get("modelId") or "").strip()
    upstream = str(spec.get("modelId") or spec.get("upstreamModel") or mid).strip()
    if not mid or not upstream:
        return None
    return {**spec, "id": mid, "modelId": upstream}


def sync_plugin_models(plugin_result: dict | None = None) -> int:
    """把已加载供应商插件声明的模型同步进模型目录，返回新增/更新的 binding 数量。"""
    result = plugin_result or {}
    manifests = result.get("manifests") or []
    data = get_platform()
    models = data.get("models")
    if isinstance(models, dict):
        entries = models.setdefault("entries", [])
    elif isinstance(models, list):
        entries = models
    else:
        entries = []
        data["models"] = {"entries": entries}
    if not isinstance(entries, list):
        entries = []
        if isinstance(models, dict):
            models["entries"] = entries
        else:
            data["models"] = {"entries": entries}
    by_id = {str(e.get("id")): e for e in entries if isinstance(e, dict)}
    changed = False
    count = 0
    for m in manifests:
        if not isinstance(m, dict):
            continue
        pid = str(m.get("id") or "").strip()
        specs = m.get("models") or m.get("catalogModels") or []
        if not pid or not isinstance(specs, list):
            continue
        for raw in specs:
            spec = _spec_dict(raw)
            if not spec:
                continue
            mid = spec["id"]
            upstream = spec["modelId"]
            entry = by_id.get(mid)
            if entry is None:
                entry = {"id": mid, "name": spec.get("name") or mid,
                         "exposed": spec.get("exposed", True) is not False,
                         "bindings": {}}
                entries.append(entry)
                by_id[mid] = entry
                changed = True
            else:
                if not entry.get("name") and spec.get("name"):
                    entry["name"] = spec["name"]; changed = True
                if "exposed" not in entry:
                    entry["exposed"] = spec.get("exposed", True) is not False; changed = True
            bindings = entry.get("bindings")
            if not isinstance(bindings, dict):
                bindings = {}
                entry["bindings"] = bindings
                changed = True
            b = bindings.get(pid)
            if not isinstance(b, dict):
                b = {"modelId": upstream, "enabled": True}
                bindings[pid] = b
                changed = True
            before = dict(b)
            if "modelId" not in b or not b.get("modelId"):
                b["modelId"] = upstream
            if "enabled" not in b:
                b["enabled"] = True
            # 绑定由该插件声明（pluginManaged == 本插件）时，能力字段以插件清单为准：
            # 插件修正声明（上下文窗口、思考档位）后能自动刷新旧数据；用户可改的
            # enabled / modelId / exposed 不受影响。
            owned = str(b.get("pluginManaged") or "") == pid
            for key in ("contextWindow", "contextOptions", "maxTokens", "input", "output", "tools", "reasoning",
                        "creditMultiplier", "description", "rate", "capabilities",
                        "embedding", "attachment"):
                if key in spec and spec[key] is not None and (owned or key not in b):
                    b[key] = spec[key]
            if not b.get("pluginManaged"):
                b["pluginManaged"] = pid
            if b != before or mid not in by_id:
                changed = True
                count += 1
    # 兜底：即便插件没声明 models（如 Trae），已有绑定的能力字段也补齐默认值
    if _fill_capability_defaults(entries):
        changed = True
    if _normalize_modalities(entries):
        changed = True
    if changed:
        save_platform(data)
    return count
