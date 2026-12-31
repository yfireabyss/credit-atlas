"""平台实时费率刷新（Python 版）：核心只汇总，具体平台费率读取由供应商插件注册 fetch_rates 钩子提供。

只读请求，不消耗积分；任一端失败不影响另一端，失败时保留原倍率。
写回 platform.json 的 models.entries[].bindings[platform].creditMultiplier、
reasoning（供应商目录 reasoning 能力）与 rateRefresh 状态。
"""
from __future__ import annotations
import asyncio
import time
from datetime import datetime, timezone

from .platform_state import get_platform, save_platform


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


async def refresh_platform_rates() -> dict:
    started = time.time()
    import asyncio
    from . import provider_hub
    jobs: dict[str, object] = {}
    for pid, hook in provider_hub.all().items():
        fn = hook.get("fetch_rates")
        if callable(fn):
            jobs[pid] = fn()
    keys = list(jobs.keys())
    results = await asyncio.gather(*[jobs[k] for k in keys], return_exceptions=True)
    outcomes: dict[str, dict] = {}
    for k, r in zip(keys, results):
        if isinstance(r, Exception):
            r = {"ok": False, "rates": {}, "error": str(r)[:160]}
        outcomes[k] = r if isinstance(r, dict) else {"ok": False, "rates": {}, "error": "empty"}
    data = get_platform()
    models = data.get("models") or {}
    entries = models.get("entries") if isinstance(models, dict) else models
    updated = 0
    for platform, outcome in outcomes.items():
        if not outcome or not outcome.get("ok"):
            continue
        for e in entries or []:
            if not isinstance(e, dict):
                continue
            b = (e.get("bindings") or {}).get(platform)
            if not isinstance(b, dict):
                continue
            native = b.get("modelId")
            # 上下文窗口：插件声明（Trae 上游的**真实服务窗口** prompt_max_tokens，
            # 以及 context_window_tokens 的 dev/max 档）→ 写回绑定的 contextWindow、
            # contextWindowMax（max 上限）与 contextOptions（可选档位，升序去重）。
            # 用户在控制台手工改过的值（contextWindowCustom=true）不被自动刷新覆盖。
            ctx_map = outcome.get("contexts") or {}
            if isinstance(ctx_map, dict):
                ctx = ctx_map.get(native) or ctx_map.get(e.get("id"))
                if isinstance(ctx, dict) and not b.get("contextWindowCustom"):
                    dev = ctx.get("dev")
                    mx = ctx.get("max")
                    prompt = ctx.get("prompt")     # model_detail_list[].prompt_max_tokens
                    output = ctx.get("output")    # model_detail_list[].max_tokens
                    changed = False
                    # 真实服务窗口以 prompt_max_tokens 为准（DSH 原生 solo.ts 同口径）；
                    # 没有就退回 context_window_tokens 的 max 档。
                    served = prompt if (isinstance(prompt, (int, float)) and prompt > 0) else \
                        (mx if (isinstance(mx, (int, float)) and mx > 0) else dev)
                    if isinstance(served, (int, float)) and served > 0 and b.get("contextWindow") != int(served):
                        b["contextWindow"] = int(served)
                        changed = True
                    if isinstance(mx, (int, float)) and mx > 0 and int(mx) > int(dev or 0):
                        if b.get("contextWindowMax") != int(mx):
                            b["contextWindowMax"] = int(mx)
                            changed = True
                    elif b.get("contextWindowMax") is not None:
                        b.pop("contextWindowMax", None)
                        changed = True
                    opts = sorted({int(v) for v in (dev, mx, prompt)
                                   if isinstance(v, (int, float)) and int(v) > 0})
                    if opts and b.get("contextOptions") != opts:
                        b["contextOptions"] = opts
                        changed = True
                    if isinstance(output, (int, float)) and output > 0 and b.get("maxTokens") != int(output):
                        b["maxTokens"] = int(output)
                        changed = True
                    if changed:
                        b["contextWindowUpdatedAt"] = _now_iso()
                # reasoning 能力（上游 reasoning_effort_config 明确列出的档位）
                if isinstance(ctx, dict):
                    rcap = ctx.get("reasoning")
                    if isinstance(rcap, dict) and rcap.get("supported"):
                        new_rs = {"supportedEfforts": list(rcap.get("supported") or [])}
                        if rcap.get("default"):
                            new_rs["defaultEffort"] = rcap["default"]
                        if b.get("reasoning") != new_rs:
                            b["reasoning"] = new_rs
            rs_map = outcome.get("reasoning") or {}
            if rs_map:
                rs = rs_map.get(native) or rs_map.get(e.get("id"))
                if rs:
                    b["reasoning"] = rs
            rate = outcome.get("rates", {}).get(native, outcome.get("rates", {}).get(e.get("id")))
            if rate is not None and b.get("creditMultiplier") != rate:
                b["creditMultiplier"] = rate
                b["rateUpdatedAt"] = _now_iso()
                updated += 1
    at = _now_iso()
    summary = {pid: {"ok": bool((o or {}).get("ok")), "error": (o or {}).get("error", ""),
                     "count": len((o or {}).get("rates", {}) or {})} for pid, o in outcomes.items()}
    data["rateRefresh"] = {"lastRunAt": at, "durationMs": int((time.time() - started) * 1000), "updatedCount": updated, **summary}
    save_platform(data)
    return {"ok": any(bool((o or {}).get("ok")) for o in outcomes.values()), "updated": updated, **summary, "lastRunAt": at}


def _rate_refresh_settings() -> tuple[bool, int]:
    st = get_platform().get("settings") or {}
    enabled = st.get("rateRefreshEnabled") is not False
    try:
        interval = int(st.get("rateRefreshIntervalMs") or 6 * 3600 * 1000)
    except Exception:
        interval = 6 * 3600 * 1000
    return enabled, max(60000, interval)


async def _rate_refresh_scheduler_loop():
    """后台自动刷新实时倍率：启动后 5 秒先刷一次，之后按 rateRefreshIntervalMs（默认 6 小时）。"""
    try:
        await asyncio.sleep(5)
    except asyncio.CancelledError:
        return
    while True:
        try:
            enabled, _interval = _rate_refresh_settings()
            if enabled:
                await refresh_platform_rates()
        except Exception as exc:
            try:
                from . import error_log as _el
                _el.error("rate_refresh_scheduler_tick_failed", exc, component="rate_refresh", origin="core")
            except Exception:
                pass
        try:
            _, interval = _rate_refresh_settings()
            await asyncio.sleep(max(1.0, interval / 1000.0))
        except asyncio.CancelledError:
            return
