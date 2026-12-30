"""WorkBuddy 协议适配钩子：核心 gateway 持有通用转发引擎（账号轮换/冷却/并发限流/流式），
插件只提供单账号协议级 attempt（读取 vault 凭据、构造上游请求、解析流式响应）。"""
from __future__ import annotations
from typing import Any

from ._core import core
from . import direct, free_quota


def prepare_account(acc: dict) -> dict[str, Any] | None:
    settings = core("config").settings
    salt = direct.read_workbuddy_salt(settings.cred_dir, settings.data_dir)
    if not salt:
        return None
    found = direct.read_vault_document(settings.cred_dir, acc.get("accountId") or "")
    if not found:
        return None
    return {"doc": found["doc"], "salt": salt}


def stream_attempt(handle: dict, model_id: str, body: dict, timeout_ms: int):
    """返回 async iterator，产出归一化后的 OpenAI SSE chunk。"""
    return direct.chat_direct(handle["doc"], handle["salt"], model_id, body, timeout_ms)


async def complete_attempt(handle: dict, model_id: str, body: dict, timeout_ms: int):
    return await direct.chat_complete(handle["doc"], handle["salt"], model_id, body, timeout_ms)


def _log_error(event: str, exc: BaseException | str | None = None, **context) -> None:
    """统一错误日志（PLUGIN_SPEC 第 10 节）：插件异常不得静默 pass。"""
    try:
        core("error_log").error(event, exc, component="workbuddy", plugin_id="workbuddy",
                                origin="plugin", **context)
    except Exception:
        pass


def on_success(acc: dict, entry: dict, model_id: str) -> None:
    try:
        free_quota.note_free_model_window(acc.get("id") or acc.get("accountId"), "workbuddy", model_id,
                                          (entry.get("binding") or {}))
    except Exception as exc:
        _log_error("workbuddy_free_quota_note_failed", exc, modelId=model_id)


def on_rate_limit(acc: dict, entry: dict, model_id: str, msg: str) -> None:
    try:
        free_quota.note_free_model_window(acc.get("id") or acc.get("accountId"), "workbuddy", model_id,
                                          entry.get("binding") or {}, free_quota._parse_reset(msg))
    except Exception as exc:
        _log_error("workbuddy_free_quota_note_failed", exc, modelId=model_id)
