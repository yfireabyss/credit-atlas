"""模型目录投影（核心）：把 platform.json 的模型条目 / 平台绑定投影成对外模型项。

包含：模态/能力推导、reasoning 档位汇总、_model_item 构造、_platform_models 读取。
"""
from __future__ import annotations

import re

from .platform_state import get_platform


EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"]


DEFAULT_INPUT_MODALITIES = ("text", "image")


DEFAULT_OUTPUT_MODALITIES = ("text",)



def _promo_active_binding(binding: dict, now_ms: int | None = None) -> bool:
    """该绑定当前是否处于「限时免费」promo 生效期（discountMultiplier == 0 且时间在窗内）。"""
    if not isinstance(binding, dict):
        return False
    now = int(now_ms if now_ms is not None else __import__("time").time() * 1000)
    for pr in binding.get("promos") or []:
        if not isinstance(pr, dict):
            continue
        if pr.get("discountMultiplier") != 0:
            continue
        sched = pr.get("schedule") if isinstance(pr.get("schedule"), dict) else {}
        vf = sched.get("validFrom")
        vu = sched.get("validUntil")
        if isinstance(vf, (int, float)) and now < vf:
            continue
        if isinstance(vu, (int, float)) and now >= vu:
            continue
        return True
    return False


def is_limited_free(entry: dict, platform: str, now_ms: int | None = None) -> bool:
    """模型在指定平台上是否为「限时免费」：binding.promos 里有生效中的 discountMultiplier==0。"""
    b = (entry.get("bindings") or {}).get(platform) if isinstance(entry, dict) else None
    return _promo_active_binding(b, now_ms)


def free_limited_label(entry: dict) -> str:
    """该条目是否有任一平台的限时免费 promo（用于展示层标注）。"""
    for p, b in (entry.get("bindings") or {}).items() if isinstance(entry, dict) else []:
        if _promo_active_binding(b):
            return "限时免费"
    return ""


def _binding_modalities(b: dict) -> tuple[list[str], list[str]]:
    """绑定声明的输入 / 输出模态（未声明时走默认值）。"""
    inp = b.get("input")
    if not isinstance(inp, list) or not inp:
        inp = list(DEFAULT_INPUT_MODALITIES)
    out = b.get("output")
    if not isinstance(out, list) or not out:
        out = list(DEFAULT_OUTPUT_MODALITIES)
    return list(inp), list(out)


def _binding_capabilities(b: dict | None, inp: list[str], out: list[str], mid: str = "") -> list[str]:
    """由输入/输出模态 + 绑定显式声明推导能力清单。

    覆盖多模态供应商的生成类能力：识图(vision)、工具(tools)、文生图(image_generation)、
    图生视频/文生视频(video_generation)、语音合成(text_to_speech / tts)、语音转写(speech_to_text /
    transcription)、向量(embedding)。显式 capabilities 字段优先，其余按模态推导去重。
    """
    bb = b or {}
    caps: list[str] = []

    def add(x: str) -> None:
        if x and x not in caps:
            caps.append(x)

    explicit = bb.get("capabilities")
    if isinstance(explicit, list):
        for x in explicit:
            add(str(x))
    if bb.get("tools") is not False:
        add("tools")
    if "image" in inp:
        add("vision")
    if "audio" in inp:
        add("speech_to_text")
    if "image" in out:
        add("image_generation")
    if "video" in out:
        add("video_generation")
    if "audio" in out:
        add("text_to_speech")
    if "embedding" in out or bb.get("embedding") is True:
        add("embedding")
    low = str(mid or bb.get("modelId") or "").lower()
    if any(k in low for k in ("embed", "bge-", "text-embedding")):
        add("embedding")
    return caps


def _entry_reasoning(entry: dict, platform: str | None = None) -> dict | None:
    """汇总模型绑定里的思考档位：supportedEfforts / defaultEffort / allowOff。"""
    bindings = entry.get("bindings") or {}
    plats = [platform] if platform else list(bindings)
    efforts: list[str] = []
    default_effort = None
    allow_off = False
    found = False
    for plat in plats:
        b = bindings.get(plat)
        if not isinstance(b, dict) or b.get("enabled", True) is False:
            continue
        r = b.get("reasoning")
        if not isinstance(r, dict):
            continue
        found = True
        for e in (r.get("supportedEfforts") or []):
            if str(e) not in efforts:
                efforts.append(str(e))
        if default_effort is None and r.get("defaultEffort"):
            default_effort = str(r["defaultEffort"])
        if r.get("canDisableThinking") is True or r.get("allowOff") is True:
            allow_off = True
    if not found:
        return None
    efforts = sorted(efforts, key=lambda x: (EFFORT_ORDER.index(x) if x in EFFORT_ORDER else 99, x))
    if not efforts and not default_effort:
        return None
    return {"supported": bool(efforts), "efforts": efforts, "defaultEffort": default_effort, "allowOff": allow_off}


def _reasoning_fields(entry: dict, platform: str | None = None) -> dict:
    r = _entry_reasoning(entry, platform)
    if not r or not r["supported"]:
        return {}
    labels = {"low": "低", "medium": "中", "high": "高", "xhigh": "超高", "max": "最大"}
    return {
        "reasoning": {"supported": True, "efforts": [{"id": e, "label": labels.get(e, e)} for e in r["efforts"]],
                      "default_effort": r["defaultEffort"], "allow_off": r["allowOff"]},
        "reasoning_effort": {"supported": True, "efforts": r["efforts"],
                             "default": r["defaultEffort"], "allow_off": r["allowOff"]},
    }


def _model_item(entry: dict, platform: str, tag: str) -> dict:
    b = (entry.get("bindings") or {}).get(platform) or {}
    _limited_free = _promo_active_binding(b)
    # 限时免费模型对外 id 追加 -free（避免与付费同名模型混淆）：{base}-{tag}[ -free]
    _base_id = str(entry.get("id") or "")
    _pub_id = f"{_base_id}-{tag}"
    if _limited_free and not _pub_id.endswith("-free"):
        _pub_id = f"{_pub_id}-free"
    _name = entry.get("name") or entry.get("id")
    if _limited_free and "免费" not in str(_name):
        _name = f"{_name}（限时免费）"
    item = {"id": _pub_id, "object": "model", "created": 1700000000,
            "owned_by": "Credit Atlas", "name": f"[{tag}] {_name}",
            "display_name": f"[{tag}] {_name}", "base_name": entry.get("name") or entry.get("id"),
            "platforms": [platform], "platform": platform, "available": True}
    if b.get("contextWindow"):
        item["context_length"] = int(b["contextWindow"])
    opts = b.get("contextOptions")
    if isinstance(opts, list):
        vals = sorted({int(x) for x in opts if isinstance(x, (int, float)) and int(x) > 0})
        if vals:
            item["context_length_options"] = vals
            item["default_context_length"] = int(b.get("contextWindow") or vals[-1])
    if b.get("maxTokens"):
        item["max_output_tokens"] = int(b["maxTokens"])
    # 输入/输出模态未声明时走默认值：输入默认「文本 + 图像」，输出默认「文本」。
    inp, out = _binding_modalities(b)
    item["input_modalities"] = list(inp)
    item["input"] = list(inp)
    item["output_modalities"] = list(out)
    item["output"] = list(out)
    if b.get("creditMultiplier") is not None:
        item["credit_multiplier"] = float(b["creditMultiplier"])
    # 能力清单独立于 tools 字段输出：缺 tools 时按默认支持处理，视能力不会因字段缺失而丢失
    tools_ok = b.get("tools") is not False
    item["tools"] = tools_ok
    item["supports_tools"] = tools_ok
    item["capabilities"] = _binding_capabilities(b, inp, out, str(entry.get("id") or ""))
    item.update(_reasoning_fields(entry, platform))
    return item


def _platform_models() -> list[dict]:
    data = get_platform()
    models = data.get("models") or {}
    if isinstance(models, dict):
        return list(models.get("entries") or [])
    if isinstance(models, list):
        return models
    return []


def catalog_summary(entries: list[dict] | None = None) -> dict:
    """模型目录汇总：总数 / 对外启用数 / 合并模型数 / 各平台启用数。

    控制台「平台模型目录」表头直接读这几个计数，与行数据（entries）一一对应。
    """
    rows = [e for e in (entries if entries is not None else _platform_models()) if isinstance(e, dict)]
    by_platform: dict[str, dict] = {}
    exposed = 0
    merged = 0
    for e in rows:
        binds = e.get("bindings")
        binds = binds if isinstance(binds, dict) else {}
        if e.get("exposed") is True:
            exposed += 1
        if len(binds) > 1:
            merged += 1
        for plat, b in binds.items():
            bb = b if isinstance(b, dict) else {}
            slot = by_platform.setdefault(str(plat), {"total": 0, "enabled": 0})
            slot["total"] += 1
            if bb.get("enabled", True) is not False:
                slot["enabled"] += 1
    return {"total": len(rows), "exposed": exposed, "merged": merged,
            "platforms": sorted(by_platform), "byPlatform": by_platform}


def platform_catalog() -> dict:
    """对外模型目录投影：{"entries": [...], "summary": {...}}（控制台表格的唯一数据源）。"""
    data = get_platform()
    entries = sorted_entries(_platform_models(), data)
    return {"entries": entries, "summary": catalog_summary(entries)}


DEFAULT_PROVIDER_ORDER = ("workbuddy", "trae", "minimax", "deepseek-web")


def provider_order(data: dict | None = None) -> list[str]:
    """上游供应商顺序：优先读配置（settings.providerOrder / settings.rotation.platformOrder），
    其次默认顺序（WorkBuddy → Trae → MiniMax → DeepSeek web），其余平台按出现顺序补末尾。"""
    data = data if isinstance(data, dict) else (get_platform() or {})
    st = data.get("settings") or {}
    out: list[str] = []

    def add(x) -> None:
        k = str(x or "").strip().lower()
        if k and k not in out:
            out.append(k)

    for src in (st.get("providerOrder"),
                (st.get("rotation") or {}).get("platformOrder") if isinstance(st.get("rotation"), dict) else None):
        if isinstance(src, list):
            for x in src:
                add(x)
    models = data.get("models")
    if isinstance(models, dict) and isinstance(models.get("entries"), list):
        entries = [e for e in models.get("entries") if isinstance(e, dict)]
    elif isinstance(models, list):
        entries = [e for e in models if isinstance(e, dict)]
    else:
        entries = _platform_models()
    for p in DEFAULT_PROVIDER_ORDER:
        add(p)
    for e in entries:
        binds = e.get("bindings") if isinstance(e.get("bindings"), dict) else {}
        for p in binds:
            add(p)
    return out


def provider_rank_map(data: dict | None = None) -> dict[str, int]:
    """供应商名（小写）→ 排序序号。"""
    return {p: i for i, p in enumerate(provider_order(data))}


def _version_tuple(text: str) -> tuple:
    """从模型 ID / 名称中提取版本号（数字元组），用于稳定排序的第三层。"""
    nums = re.findall(r"\d+", str(text or ""))
    return tuple(int(x) for x in nums[:4])


def _name_key(name: str) -> tuple:
    """模型名称字母序键：小写 + 数字自然分段（GLM-5 < GLM-5.1 < GLM-5.10）。"""
    parts = re.split(r"(\d+)", str(name or "").lower())
    return tuple((0, int(p)) if p.isdigit() else (1, p) for p in parts if p != "")


def model_entry_sort_key(entry: dict, rank: dict[str, int] | None = None) -> tuple:
    """目录条目稳定排序：上游供应商顺序 → 模型名称 a-z → 模型版本 → ID。"""
    rank = rank if isinstance(rank, dict) else provider_rank_map()
    binds = entry.get("bindings") if isinstance(entry.get("bindings"), dict) else {}
    providers = [str(p).lower() for p in binds]
    unknown = len(rank) + 1
    primary = min((rank.get(p, unknown) for p in providers), default=unknown)
    name = str(entry.get("name") or entry.get("id") or "")
    return (primary, _name_key(name), _version_tuple(entry.get("id") or name), str(entry.get("id") or "").lower())


def model_item_sort_key(item: dict, rank: dict[str, int] | None = None) -> tuple:
    """对外模型项稳定排序：供应商顺序 → 模型名称 a-z → 模型版本 → ID。"""
    rank = rank if isinstance(rank, dict) else provider_rank_map()
    platform = str(item.get("platform") or "").lower()
    name = str(item.get("base_name") or item.get("name") or item.get("id") or "")
    return (rank.get(platform, len(rank) + 1), _name_key(name),
            _version_tuple(item.get("id") or name), str(item.get("id") or "").lower())


def sorted_entries(entries: list[dict], data: dict | None = None) -> list[dict]:
    """模型目录条目按稳定规则排序。"""
    rank = provider_rank_map(data)
    return sorted([e for e in (entries or []) if isinstance(e, dict)], key=lambda e: model_entry_sort_key(e, rank))


def context_options(binding: dict | None) -> list[int]:
    """绑定声明的可选上下文长度（升序去重）；未声明返回空列表。"""
    if not isinstance(binding, dict):
        return []
    opts = binding.get("contextOptions")
    if not isinstance(opts, list):
        return []
    out: list[int] = []
    for x in opts:
        try:
            v = int(x)
        except (TypeError, ValueError):
            continue
        if v > 0 and v not in out:
            out.append(v)
    return sorted(out)


def validate_context_length(body: dict, binding: dict | None) -> tuple[int | None, str]:
    """校验请求体 context_length；返回 (值, 错误信息)。未传时返回 (None, "")。"""
    if not isinstance(body, dict) or body.get("context_length") is None:
        return None, ""
    raw = body.get("context_length")
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return None, "context_length 必须是正整数"
    if value <= 0:
        return None, "context_length 必须是正整数"
    opts = context_options(binding)
    if opts and value not in opts:
        return None, f"该模型不支持的 context_length={value}，可选：{', '.join(str(x) for x in opts)}"
    return value, ""
