"""Trae 工具 schema 规范化（与 DSH 原生插件 dsh-connect-trae src/raw-chat.ts 同口径）。

上游对工具声明的 JSON Schema 校验比 JSON Schema draft-4 严格，两个坑会整单失败：

1. **draft-3 的 `required: true`**（写在单个 property 内部）必须提升到数组形式。
   Trae 的 DeepSeek 后端对带这种写法的工具直接回
   ``4027 … tools.N.function.parameters/properties/X/required: invalid JSON Schema``，
   而且 ``tools.N`` 是**批量**校验的——一个工具写错，这一轮所有工具一起废。
2. **参数是「属性映射」而不是 Schema**（DSH DSL 的 ``{ field: schema, … }`` 简写）
   会被原样发到上游，上游要求根节点是 ``type: object`` 的 Schema，否则回
   ``400 tools.N.function.parameters must be a JSON Schema of type object``。

另外 DSH DSL 的 ``type: 'json'``（意为「任意 JSON 值」）在 JSON Schema 里应表示成
**没有 type 字段**的 schema；原样发会被同一个严格后端拒。
"""
from __future__ import annotations

from typing import Any

# 这些键只可能出现在「schema」或「工具记录」上，不会出现在属性映射里。
SCHEMA_CONTAINER_KEYS = ("properties", "parameters")


def _is_schema_like(value: Any) -> bool:
    """值是否像「属性条目的右值」（即一个 schema）。"""
    if not isinstance(value, dict):
        return False
    if isinstance(value.get("type"), str):
        return True
    return any(k in value for k in ("properties", "items", "enum", "oneOf", "anyOf", "allOf"))


def _looks_like_property_map(source: dict) -> bool:
    """是否 DSH DSL 的参数映射简写 { field: schema, … }。

    按**值**判断而不是按键名：`type` / `name` / `description` 这些键在 DSH 里是
    合法的参数名（``{ type: { type: 'string' } }`` 是一个叫 type 的参数），
    只看键名会把这类工具误判成 schema 而跳过修复。
    """
    names = list(source.keys())
    if not names:
        # 空对象在 parameters 位置就是「无参工具」，按映射处理
        return True
    for name in names:
        if name in SCHEMA_CONTAINER_KEYS:
            return False
    return all(_is_schema_like(source[name]) for name in names)


def _compile_dsl_leaf(value: Any) -> Any:
    """DSH DSL 的 type:'json' → 去掉 type 字段（JSON Schema 里「任意 JSON」无 type）。"""
    if not isinstance(value, dict) or value.get("type") != "json":
        return value
    rest = {k: v for k, v in value.items() if k != "type"}
    return rest


def _normalize_node(value: Any, allow_wrap: bool) -> Any:
    """递归 worker。allow_wrap 只在「参数位置」与「parameters 键」为真。"""
    if isinstance(value, list):
        changed = False
        items = []
        for item in value:
            nxt = _normalize_node(item, False)
            if nxt != item:
                changed = True
            items.append(nxt)
        return items if changed else value
    if not isinstance(value, dict):
        return value
    source = value
    result: dict = {}
    for key, entry in source.items():
        if key == "required" and isinstance(entry, bool):
            continue
        result[key] = _normalize_node(entry, key == "parameters")
    properties = source.get("properties")
    if isinstance(properties, dict):
        promoted: list[str] = []
        raw_required = source.get("required")
        if isinstance(raw_required, list):
            for name in raw_required:
                if isinstance(name, str) and name not in promoted:
                    promoted.append(name)
        for name, prop in properties.items():
            if isinstance(prop, dict) and prop.get("required") is True and name not in promoted:
                promoted.append(name)
        if promoted:
            result["required"] = promoted
    elif allow_wrap and _looks_like_property_map(source):
        # 包装成 DSH defineTool() 会编译出的形状：{ type:'object', properties, required }
        # 不加 additionalProperties —— DSL 编译器不产出它，加了会禁掉工具本来要收的参数。
        declared: dict = {}
        promoted = []
        for name, entry in result.items():
            declared[name] = _compile_dsl_leaf(entry)
            if isinstance(source.get(name), dict) and source[name].get("required") is True:
                promoted.append(name)
        return {"type": "object", "properties": declared, **({"required": promoted} if promoted else {})}
    return result if result != source else source


def normalize_tool_schema(value: Any) -> Any:
    """规范化一个工具声明（含 function.parameters）。"""
    return _normalize_node(value, True)


def normalize_tool_schemas(tools: list | None) -> list:
    """批量规范化 OpenAI 风格工具列表。"""
    return [normalize_tool_schema(t) for t in (tools or [])]
