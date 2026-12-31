"""DSH 自定义模型 API 兼容层：只做请求归一化与配置片段导出。

本模块不引入任何 DSH 运行时，不实现 Cordis / LlmAdapter / StreamChunk；
DSH 侧通过 llm-pi-ai 的自定义 openai-completions 提供商调用本中转平台。
"""
from __future__ import annotations

import copy
from typing import Any

# DSH 自定义模型 API 透传字段（不在此处改写语义，仅确保请求体能送达现有转发链）
_DSH_PASSTHROUGH = (
    "messages", "tools", "tool_choice", "stop", "temperature", "top_p",
    "n", "presence_penalty", "frequency_penalty", "response_format",
    "reasoning_effort", "thinking", "stream", "stream_options", "metadata",
    "user", "max_tokens", "model",
)


def normalize_openai_body(body: dict | None) -> dict:
    """把 DSH pi-ai 的 openai-completions 请求归一到中转平台现有网关字段。

    - `max_completion_tokens` 仅在没有 `max_tokens` 时回填，避免覆盖已有值；
    - 其它字段原样保留，未知字段交给现有插件链处理，不静默丢弃。
    """
    if not isinstance(body, dict):
        return {}
    out = copy.deepcopy(body)
    if "max_tokens" not in out and "max_completion_tokens" in out:
        out["max_tokens"] = out["max_completion_tokens"]
    return out


def _yaml_str(value: Any) -> str:
    text = str(value if value is not None else "")
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n") + '"'


def _effort_entries(entry: dict, platform: str) -> list[tuple[str, str | None]]:
    """读取现有模型目录的推理档位，输出 (档位ID, API参数值) 列表。"""
    try:
        from .model_catalog import _entry_reasoning
        info = _entry_reasoning(entry or {}, platform)
    except Exception:
        info = None
    if not isinstance(info, dict) or not info.get("supported"):
        return []
    efforts = info.get("efforts") or []
    out: list[tuple[str, str | None]] = []
    for eff in efforts:
        key = str(eff if isinstance(eff, str) else (eff.get("id") or "")).strip()
        if key:
            out.append((key, key))
    if info.get("allow_off") and not any(k == "off" for k, _ in out):
        out.insert(0, ("off", None))
    return out


def dsh_provider_patch(base_url: str | None = None) -> dict:
    """生成可粘贴进 DSH cordis.patch.yml 的 providers.credit-atlas 配置片段。

    数据源唯一：platform_catalog() 中 exposed 的现有模型；不另起目录、不重写模型 ID。
    """
    from .config import settings
    from .model_catalog import platform_catalog

    url = str(base_url or settings.public_base_url or "http://localhost:3100").rstrip("/")
    if not url.endswith("/v1"):
        url += "/v1"
    catalog = platform_catalog() or {}
    models: list[dict] = []
    for entry in catalog.get("entries") or []:
        if not isinstance(entry, dict) or entry.get("exposed") is False:
            continue
        mid = str(entry.get("id") or "").strip()
        if not mid:
            continue
        platform = str(entry.get("platform") or entry.get("primaryPlatform") or "").lower()
        bindings = entry.get("bindings") or {}
        if platform not in bindings and isinstance(bindings, dict) and bindings:
            platform = next(iter(bindings.keys())).lower()
        b = bindings.get(platform) or {} if isinstance(bindings, dict) else {}
        item: dict[str, Any] = {
            "id": mid,
            "name": str(entry.get("name") or mid),
            "contextWindow": int(b.get("contextWindow") or entry.get("contextWindow") or 200000),
        }
        if b.get("maxTokens") or entry.get("maxTokens"):
            item["maxTokens"] = int(b.get("maxTokens") or entry.get("maxTokens"))
        inp = b.get("input") or entry.get("input") or ["text", "image"]
        if isinstance(inp, list) and inp:
            item["input"] = [str(x) for x in inp]
        efforts = _effort_entries(entry, platform)
        if efforts:
            item["reasoningEfforts"] = {k: v for k, v in efforts}
        models.append(item)

    provider = {
        "displayName": "Credit Atlas Relay",
        "api": "openai-completions",
        "baseURL": url,
        "apiKeyEnv": "CREDIT_ATLAS_API_KEY",
        "compat": {"maxTokensField": "max_tokens"},
        "defaultInput": ["text", "image"],
        "models": models,
    }

    # 生成人类可直接粘贴的 patch 片段（单 provider 层，不覆盖其它行）
    lines = [
        "# 合并到 DSH 的 cordis.patch.yml（保留已有条目）",
        "- id: llm-pi-ai",
        "  config:",
        "    providers:",
        "      credit-atlas:",
        f"        displayName: {_yaml_str(provider['displayName'])}",
        f"        api: {_yaml_str(provider['api'])}",
        f"        baseURL: {_yaml_str(provider['baseURL'])}",
        f"        apiKeyEnv: {_yaml_str(provider['apiKeyEnv'])}",
        "        compat:",
        "          maxTokensField: max_tokens",
        "        defaultInput: [text, image]",
    ]
    if models:
        lines.append("        models:")
        for m in models:
            lines.append(f"          - id: {_yaml_str(m['id'])}")
            lines.append(f"            name: {_yaml_str(m['name'])}")
            lines.append(f"            contextWindow: {int(m['contextWindow'])}")
            if "maxTokens" in m:
                lines.append(f"            maxTokens: {int(m['maxTokens'])}")
            if m.get("input"):
                lines.append("            input: [" + ", ".join(str(x) for x in m["input"]) + "]")
            if m.get("reasoningEfforts"):
                lines.append("            reasoningEfforts:")
                for k, v in m["reasoningEfforts"].items():
                    lines.append(f"              {k}: {'' if v is None else _yaml_str(v)}")
    else:
        lines.append("        models: []")

    return {
        "ok": True,
        "baseURL": url,
        "apiKeyEnv": "CREDIT_ATLAS_API_KEY",
        "provider": provider,
        "patchYaml": "\n".join(lines) + "\n",
        "modelCount": len(models),
    }
