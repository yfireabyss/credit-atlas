"""Trae 实时倍率读取（由 Trae 供应商插件提供）。"""
from __future__ import annotations
import time, uuid
import httpx

from ._core import core

TRAE_APP_ID = "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8"
TRAE_VERSION = "3.4.38"
TRAE_VERSION_CODE = "20261124"
TRAE_CN_CHAT_BASE = "https://trae-api-cn.mchost.guru"
TRAE_SG_CHAT_BASE = "https://coresg-normal.trae.ai"
TRAE_FUNCTIONS = ["solo_work_remote", "solo_work_lite", "solo_agent_remote", "chat_v3", "solo_coder"]


def _list_trae_creds() -> list[dict]:
    import os, json
    settings = core("config").settings
    try:
        doc = json.load(open(os.path.join(settings.cred_dir, ".trae-auth.cn.json"), encoding="utf-8"))
    except Exception:
        return []
    return [c for c in (doc.get("credentials") or []) if isinstance(c, dict) and c.get("accessToken")]


def parse_trae_rate(display_contact_config) -> float | None:
    import json
    cc = display_contact_config
    if isinstance(cc, str):
        try: cc = json.loads(cc)
        except Exception: return None
    if not isinstance(cc, dict): return None
    cr = cc.get("consumption_rate")
    if not isinstance(cr, dict) or cr.get("enable") is not True: return None
    try:
        rate = float((cr.get("data") or {}).get("rate"))
        return rate if rate >= 0 else None
    except Exception:
        return None


def parse_trae_context_window(raw) -> dict:
    """上游模型目录的上下文窗口：{"dev": N, "max": M}（N 为默认档，M 为 max 档上限）。

    ⚠️ 这个字段**不是**上游实际服务的窗口。真实窗口是
    ``model_detail_list[].prompt_max_tokens``（DSH 原生 solo.ts 同口径：
    「窗口就是 prompt_max_tokens，或顶层的 context_window_tokens.dev」）。
    实测 deepseek-v4.1-flash 的 prompt_max_tokens=872000、max_tokens=128000，
    合计正好 1M；而 context_window_tokens 写的是 {dev:350000, max:1000000}。
    """
    if not isinstance(raw, dict):
        return {}
    out: dict = {}
    for k in ("dev", "max"):
        v = raw.get(k)
        if isinstance(v, (int, float)) and v > 0:
            out[k] = int(v)
    return out


def parse_trae_prompt_window(row: dict) -> dict:
    """真实服务窗口：model_detail_list 里各档的 prompt_max_tokens / max_tokens。

    返回 {"dev": prompt 上限, "max": prompt 上限, "output": 输出上限}。
    DSH 原生按 model_detail_list[0] 取（该 config 的第一个档位，通常是 __dev）。
    """
    out: dict = {}
    details = row.get("model_detail_list") if isinstance(row, dict) else None
    if not isinstance(details, list):
        return out
    for detail in details:
        if not isinstance(detail, dict):
            continue
        prompt = detail.get("prompt_max_tokens")
        output = detail.get("max_tokens")
        if isinstance(prompt, (int, float)) and prompt > 0:
            out["dev"] = max(int(out.get("dev") or 0), int(prompt))
        if isinstance(output, (int, float)) and output > 0:
            out["output"] = max(int(out.get("output") or 0), int(output))
    return out


async def fetch_trae_rates(timeout: float = 20.0) -> dict:
    import hashlib
    creds = _list_trae_creds()
    if not creds:
        return {"ok": False, "rates": {}, "error": "没有可用的 Trae 凭据"}
    last_error = ""
    async with httpx.AsyncClient(timeout=timeout) as client:
        for cred in creds:
            host = str(cred.get("host") or "").replace("https://", "").replace("http://", "")
            global_ = host.endswith("trae.ai")
            base = TRAE_SG_CHAT_BASE if global_ else TRAE_CN_CHAT_BASE
            from .identity import rates_headers
            headers = rates_headers(cred)
            merged: dict[str, float] = {}
            contexts: dict[str, dict] = {}
            any_ok = False
            failed = ""
            for fn in TRAE_FUNCTIONS:
                try:
                    r = await client.post(base + "/api/ide/v1/get_detail_param", headers=headers, json={
                        "function": fn, "config_names": None, "need_prompt": False, "current_config_info": None,
                        "poly_prompt": True, "mode_type": None, "agent_type": None})
                    if r.status_code >= 400:
                        failed = f"HTTP {r.status_code}"; continue
                    j = r.json()
                    if isinstance(j, dict) and j.get("code") not in (None, 0):
                        failed = f"code={j.get('code')}"; continue
                    any_ok = True
                    for row in (j.get("config_info_list") or []):
                        mid = row.get("config_name")
                        if not isinstance(mid, str) or not mid: continue
                        # 只收真正可调用的模型行（DSH 原生 solo.ts 同口径）：
                        # usage 是 chat_completion 才是模型，其余是 IDE 自己的工具配置。
                        usage = row.get("usage")
                        if usage not in (None, "", "chat_completion"):
                            continue
                        rate = parse_trae_rate(row.get("display_contact_config"))
                        if rate is not None and mid not in merged:
                            merged[mid] = rate
                        cw = parse_trae_context_window(row.get("context_window_tokens"))
                        pw = parse_trae_prompt_window(row)
                        if cw or pw:
                            # 同一模型在不同 function 下返回的档位不同（solo_work_remote 200000、
                            # solo_agent_remote/chat_v3 350000/1000000）：逐档取最大值合并。
                            # max 档只在 display_config.max_mode=true 时有效（否则 max 与 dev 相同或不存在）。
                            cur = contexts.setdefault(mid, {})
                            dc = row.get("display_config") if isinstance(row.get("display_config"), dict) else {}
                            if cw.get("dev"):
                                cur["dev"] = max(int(cur.get("dev") or 0), int(cw["dev"]))
                            if dc.get("max_mode") is True and cw.get("max"):
                                cur["max"] = max(int(cur.get("max") or 0), int(cw["max"]))
                                cur["maxMode"] = True
                            # 真实服务窗口（prompt_max_tokens）：比 context_window_tokens 权威
                            if pw.get("dev"):
                                cur["prompt"] = max(int(cur.get("prompt") or 0), int(pw["dev"]))
                            if pw.get("output"):
                                cur["output"] = max(int(cur.get("output") or 0), int(pw["output"]))
                        # reasoning 能力：只认上游明确列出的档位（DSH 原生 parseReasoningCapability）
                        rc = row.get("reasoning_effort_config")
                        if isinstance(rc, dict):
                            from .direct import parse_reasoning_capability
                            cap = parse_reasoning_capability(rc)
                            if cap:
                                cur_cap = contexts.setdefault(mid, {}).setdefault("reasoning", {})
                                for eff in cap.get("supported", []):
                                    if eff not in cur_cap.get("supported", []):
                                        cur_cap.setdefault("supported", []).append(eff)
                                if cap.get("default"):
                                    cur_cap["default"] = cap["default"]
                except Exception as exc:
                    failed = str(exc)[:160]
            if any_ok and (merged or contexts):
                return {"ok": True, "rates": merged, "contexts": contexts, "error": ""}
            last_error = failed or "Trae 目录未返回费率"
    return {"ok": False, "rates": {}, "contexts": {}, "error": f"Trae 费率读取失败：{last_error}"}
