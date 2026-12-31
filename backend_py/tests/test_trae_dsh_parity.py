"""Trae 插件按 DSH 原生（dsh-connect-trae）对齐的回归测试。

覆盖：设备密钥解密、工具 schema 规范化、图片 CRC32/MIME 嗅探、reasoning 档位映射、
超限裁剪与单条截断、真实服务窗口解析、版本码归一化、续期契约矩阵。
"""
import importlib.util
import json
import os
import sys
import types

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "plugins", "py"))


def _load(name: str, path: str):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    pkg = types.ModuleType(name + "_pkg")
    pkg.__path__ = [os.path.dirname(path)]
    sys.modules[name + "_pkg"] = pkg
    mod.__package__ = name + "_pkg"
    spec.loader.exec_module(mod)
    return mod


def _direct():
    return _load("trae_direct_dsh", os.path.join(ROOT, "plugins", "py", "trae_impl", "direct.py"))


def _tool_schema():
    return _load("trae_tool_schema_dsh", os.path.join(ROOT, "plugins", "py", "trae_impl", "tool_schema.py"))


def _images():
    return _load("trae_images_dsh", os.path.join(ROOT, "plugins", "py", "trae_impl", "images.py"))


def _storage_crypto():
    return _load("trae_storage_crypto_dsh", os.path.join(ROOT, "plugins", "py", "trae_impl", "storage_crypto.py"))


# ───────────────────────── 工具 schema 规范化（DSH raw-chat.ts 同口径） ─────────────────────────

def test_draft3_required_boolean_promoted_to_array():
    ts = _tool_schema()
    schema = {"type": "object", "properties": {"path": {"type": "string", "required": True}}}
    out = ts.normalize_tool_schema({"type": "function", "function": {"name": "read", "parameters": schema}})
    params = out["function"]["parameters"]
    assert params["required"] == ["path"]
    assert "required" not in params["properties"]["path"]


def test_parameter_map_wrapped_into_object_schema():
    ts = _tool_schema()
    out = ts.normalize_tool_schema({"type": "function", "function": {
        "name": "t", "parameters": {"a": {"type": "string"}, "b": {"type": "number", "required": True}}}})
    params = out["function"]["parameters"]
    assert params["type"] == "object"
    assert set(params["properties"]) == {"a", "b"}
    assert params["required"] == ["b"]
    assert "additionalProperties" not in params


def test_dsl_json_type_is_dropped():
    ts = _tool_schema()
    out = ts.normalize_tool_schema({"type": "function", "function": {
        "name": "t", "parameters": {"payload": {"type": "json"}}}})
    leaf = out["function"]["parameters"]["properties"]["payload"]
    assert "type" not in leaf


def test_type_named_parameter_is_not_mistaken_for_schema():
    """`{ type: { type: 'string' } }` 里的 type 是参数名，不能当 schema 键处理。"""
    ts = _tool_schema()
    out = ts.normalize_tool_schema({"type": "function", "function": {
        "name": "t", "parameters": {"type": {"type": "string"}}}})
    params = out["function"]["parameters"]
    assert params["type"] == "object"
    assert params["properties"]["type"]["type"] == "string"


def test_valid_schema_left_untouched():
    ts = _tool_schema()
    schema = {"type": "object", "properties": {"a": {"type": "string"}}, "required": ["a"]}
    out = ts.normalize_tool_schema({"type": "function", "function": {"name": "t", "parameters": schema}})
    assert out["function"]["parameters"] == schema


# ───────────────────────── 图片：CRC32 与 MIME 嗅探（DSH agent-v3.ts 同口径） ─────────────────────────

def test_crc32_hex_matches_known_value():
    im = _images()
    assert im.crc32_hex(b"123456789") == "cbf43926"
    assert im.crc32_hex(b"") == "00000000"


def test_sniff_image_mime_by_bytes():
    im = _images()
    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 8
    jpg = b"\xff\xd8\xff" + b"\x00" * 8
    webp = b"\x00" * 8 + b"WEBP" + b"\x00" * 4
    gif = b"GIF89a" + b"\x00" * 8
    assert im.sniff_image_mime(png) == "image/png"
    assert im.sniff_image_mime(jpg) == "image/jpeg"
    assert im.sniff_image_mime(webp) == "image/webp"
    assert im.sniff_image_mime(gif) == "image/gif"
    assert im.sniff_image_mime(b"not-an-image") is None


def test_data_url_mime_mismatch_rejected():
    im = _images()
    import base64
    payload = base64.b64encode(b"\x00" * 32).decode()
    with pytest.raises(im.TraeImageError):
        im._decode_data_url(f"data:image/png;base64,{payload}")


# ───────────────────────── reasoning 档位映射（DSH reasoning.ts 同口径） ─────────────────────────

def test_reasoning_effort_mapping():
    d = _direct()
    assert d.normalize_reasoning_effort("light") == "low"
    assert d.normalize_reasoning_effort("extra_high") == "xhigh"
    assert d.normalize_reasoning_effort("medium") == "medium"
    assert d.normalize_reasoning_effort("bogus") is None
    assert d.normalize_reasoning_effort("") is None


def test_reasoning_capability_only_advertised_levels():
    d = _direct()
    cap = d.parse_reasoning_capability({"reasoning_effort_options": ["light", "high", "nonsense"],
                                        "default_reasoning_effort": "light"})
    assert cap["supported"] == ["low", "high"]
    assert cap["default"] == "low"
    assert d.parse_reasoning_capability({"reasoning_effort_options": []}) == {}


# ───────────────────────── 超限裁剪与单条截断（DSH agent-v3.ts 同口径） ─────────────────────────

def test_trim_messages_to_budget_drops_oldest_first():
    d = _direct()
    msgs = [{"role": "user", "content": "a" * 100}, {"role": "assistant", "content": "b" * 100},
            {"role": "user", "content": "c" * 100}]
    kept, dropped = d.trim_messages_to_budget(msgs, lambda ms: len(ms) * 100, 250)
    assert len(kept) == 2 and len(dropped) == 1
    assert dropped[0]["content"].startswith("a")


def test_trim_single_oversized_message_keeps_head_and_tail():
    d = _direct()
    text = "HEAD" + ("x" * 5000) + "TAIL"
    out = d.trim_single_oversized_message(text, 1024)
    assert out.startswith("HEAD")
    assert out.endswith("TAIL")
    assert "省略" in out
    assert len(out.encode("utf-8")) <= 1024 + 200


def test_user_input_bytes_independent_of_history_length():
    """历史在 variables 里，user_input 只放本轮 → 字节数与历史长度无关。

    这是「1M 上下文可用」的关键不变量：上游只校验 user_input 字段的字节数，
    历史走 variables 通道就不占这个额度（实测 9 MB body / 379988 prompt_tokens 仍 200）。
    """
    import asyncio
    d = _direct()
    cred = {"userId": "u"}
    sizes = []
    for hist in (1000, 100000, 1000000):
        payload = {"messages": [
            {"role": "user", "content": "h" * hist},
            {"role": "assistant", "content": "a"},
            {"role": "user", "content": "本轮"},
        ]}
        body = d.build_body(payload, "m", cred, "dev")
        sizes.append(d.user_input_bytes(body))
        assert body["user_input"]["messages"][0]["text_content"] == "本轮"
    assert max(sizes) - min(sizes) < 64, sizes


def test_build_body_degrades_instead_of_raising():
    """超限时降级（裁剪 + 省略提示），不直接抛 TRAE_PROMPT_TOO_LARGE。"""
    import asyncio
    d = _direct()
    # 超过 1 MiB 上限的单条消息（user_input 里是本轮原文）
    payload = {"messages": [{"role": "user", "content": "x" * 1200000}]}
    cred = {"userId": "u"}

    async def _run():
        return await d.build_body_with_degradation(payload, "m", cred, "dev")

    body, info = asyncio.run(_run())
    assert info["degraded"] is True
    assert d.user_input_bytes(body) < d.TRAE_MAX_USER_INPUT_BYTES


# ───────────────────────── 真实服务窗口解析（DSH solo.ts 同口径） ─────────────────────────

def test_parse_trae_prompt_window_uses_model_detail_list():
    import importlib
    sys.path.insert(0, os.path.join(ROOT, "plugins", "py"))
    rates = importlib.import_module("trae_impl.rates")
    row = {"model_detail_list": [
        {"model_name": "m__dev", "prompt_max_tokens": 318000, "max_tokens": 32000},
        {"model_name": "m__max", "prompt_max_tokens": 936000, "max_tokens": 64000},
    ]}
    out = rates.parse_trae_prompt_window(row)
    assert out["dev"] == 936000
    assert out["output"] == 64000
    assert rates.parse_trae_prompt_window({}) == {}


# ───────────────────────── 版本码归一化（DSH protocol.ts 同口径） ─────────────────────────

def test_normalize_version_code_matrix():
    import importlib
    sys.path.insert(0, os.path.join(ROOT, "plugins", "py"))
    identity = importlib.import_module("trae_impl.identity")
    assert identity.normalize_trae_version_code("20261124") == "20261124"
    assert identity.normalize_trae_version_code("2.3.119685") == "20261124"   # 非数字 → 回退
    assert identity.normalize_trae_version_code(None) == "20261124"
    assert identity.normalize_trae_version_code(None, "sg") == "20260716"
    assert identity.normalize_trae_version_code(None, "solo") == "20261124"
    assert identity.normalize_trae_version_code(None, "solo-sg") == "20260716"
    assert identity.normalize_trae_version_code(None, "cn", "enterprise") == "20261124"


# ───────────────────────── 续期契约矩阵（DSH refresh.ts 同口径） ─────────────────────────

def test_refresh_contract_matrix():
    import importlib
    sys.path.insert(0, os.path.join(ROOT, "plugins", "py"))
    refresh = importlib.import_module("trae_impl.refresh")
    assert refresh._contract_of("cn")["clientId"] == "ono9krqynydwx5"
    assert refresh._contract_of("sg")["platformCode"] == "IDE_PC"
    assert refresh._contract_of("solo")["clientId"] == "en1oxy7wnw8j9n"
    assert refresh._contract_of("solo")["platformCode"] == "SOLO_PC"
    assert refresh._contract_of("solo-sg")["clientId"] == "en1oxy7wnw8j9n"
    assert refresh._contract_of("unknown")["clientId"] == "ono9krqynydwx5"


def test_device_proof_message_uses_newline_separator():
    """分隔符必须是换行：空格拼接会被上游拒 20403，且表现与「密钥不对」一样。"""
    import importlib
    sys.path.insert(0, os.path.join(ROOT, "plugins", "py"))
    refresh = importlib.import_module("trae_impl.refresh")
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    key = ec.generate_private_key(ec.SECP256R1())
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                            serialization.NoEncryption()).decode()
    proof = refresh._sign_device_proof(pem, "RT", "/trae/api/v3/oauth/ExchangeToken", "ono9krqynydwx5")
    assert set(proof) == {"Signature", "Timestamp", "Nonce"}
    assert isinstance(proof["Timestamp"], int) and len(proof["Nonce"]) == 32


# ───────────────────────── 设备密钥解密（DSH decrypt.ts 同口径） ─────────────────────────

def test_storage_crypto_rejects_garbage():
    sc = _storage_crypto()
    with pytest.raises(Exception):
        sc.decrypt_storage_value("bm90LXZhbGlk")


def test_storage_crypto_key_pair_needs_both_halves():
    sc = _storage_crypto()
    assert sc.device_key_pair({}, {"key": "iCubeAuthInfo://icube-dc:1"}) == {}
    assert sc.device_key_pair({"iCubeAuthInfo://icube-dc:1": "not-json"}, {"key": "iCubeAuthInfo://icube-dc:1"}) == {}
