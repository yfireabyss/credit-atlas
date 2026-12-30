"""统一错误日志：DATA_DIR/logs/core/errors.log 与 DATA_DIR/logs/plugins/<plugin_id>/errors.log。

约定（见 docs/PLUGIN_SPEC.md 第 10 节）：
- 全项目所有报错日志统一落 DATA_DIR/logs/，按核心 / 插件分子目录；
- JSONL 格式，每行一条，含 at / scope / component / event / message / error / traceback 及上下文；
- 只追加不覆盖，单文件超 10 MB 自动轮转为 errors.log.1；
- 写日志失败绝不抛出，避免影响主业务。
"""
from __future__ import annotations

import json
import os
import threading
import time
import traceback
from pathlib import Path

from .config import settings

_LOCK = threading.Lock()
_MAX_BYTES = 10 * 1024 * 1024


def logs_dir() -> Path:
    return Path(settings.data_dir) / "logs"


def core_log_dir() -> Path:
    return logs_dir() / "core"


def plugin_log_dir(plugin_id: str) -> Path:
    safe = "".join(ch for ch in str(plugin_id or "unknown") if ch.isalnum() or ch in "-_.")[:80] or "unknown"
    return logs_dir() / "plugins" / safe


def _append_jsonl(path: Path, record: dict) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with _LOCK:
            if path.exists() and path.stat().st_size > _MAX_BYTES:
                old = path.with_suffix(path.suffix + ".1")
                try:
                    os.replace(path, old)
                except Exception:
                    pass
            with open(path, "a", encoding="utf-8") as f:
                f.write(json.dumps(record, ensure_ascii=False, default=str) + "\n")
    except Exception:
        pass


def error(event: str, exc: BaseException | str | None = None, *,
          component: str = "core", plugin_id: str | None = None,
          message: str = "", origin: str = "", stage: str = "", **context) -> dict:
    """记录一条错误；返回该记录便于接口直接回传或审计。"""
    if plugin_id:
        scope = "plugin"
        path = plugin_log_dir(plugin_id) / "errors.log"
    else:
        scope = "core"
        path = core_log_dir() / "errors.log"
    err_text = str(exc or "")
    tb = ""
    if isinstance(exc, BaseException):
        tb = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))[-4000:]
    rec = {
        "at": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
        "scope": scope,
        "origin": origin or ("plugin" if plugin_id else "core"),
        "component": component,
        "pluginId": plugin_id,
        "event": event,
        "stage": stage,
        "message": str(message or err_text)[:1000],
        "error": err_text[:1000],
        "traceback": tb,
        "context": {k: (str(v)[:300] if v is not None else None) for k, v in context.items()},
    }
    _append_jsonl(path, rec)
    return rec


def plugin_load_error(plugin_id: str, stage: str, exc: BaseException | str, **context) -> dict:
    """插件安装/加载失败：写 plugins/<id>/load-errors.log（同时写 errors.log）。"""
    ctx = dict(context)
    component = ctx.pop("component", "plugin_manager")
    origin = ctx.pop("origin", "plugin_load")
    rec = error("plugin_load_failed", exc, component=component, plugin_id=plugin_id,
                origin=origin, stage=stage, message=f"stage={stage}", **ctx)
    _append_jsonl(plugin_log_dir(plugin_id) / "load-errors.log", rec)
    return rec


def read_recent(plugin_id: str | None = None, limit: int = 100, kind: str = "errors") -> list[dict]:
    """读取最近错误（管理 API / 排障用）。"""
    if plugin_id:
        path = plugin_log_dir(plugin_id) / f"{kind}.log"
    else:
        path = core_log_dir() / f"{kind}.log"
    if not path.exists():
        return []
    try:
        lines = path.read_text(encoding="utf-8").splitlines()[-max(1, min(limit, 2000)):]
        return [json.loads(x) for x in lines if x.strip().startswith("{")]
    except Exception:
        return []
