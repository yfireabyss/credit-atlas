"""WorkBuddy 网关直连转发：账号轮换、冷却、首块确认、免费窗口与冻结记录。"""
from __future__ import annotations
import asyncio, json, time
from fastapi.responses import StreamingResponse

from ._core import core
from . import direct, free_quota


async def relay_workbuddy(request, vkey: dict, entry: dict, model: str, body: dict, path: str, started: float):
    gw = core("gateway")
    ps = core("platform_state")
    settings = core("config").settings
    data = ps.get_platform()
    accounts = [a for a in data.get("accounts", []) if str(a.get("platform") or "").lower() == "workbuddy"
                and a.get("enabled", True) and a.get("status") != "disabled"]
    accounts = gw._order_accounts(accounts)
    timeout_ms = gw._stream_timeout_ms()
    salt = direct.read_workbuddy_salt(settings.cred_dir, settings.data_dir)
    if not salt:
        raise gw.RelayError(503, "服务暂时不可用，请稍后重试", "upstream_unavailable")
    model_id = entry.get("upstreamModel") or model
    last_err = "没有可用的 WorkBuddy 账号"
    for acc in accounts:
        found = direct.read_vault_document(settings.cred_dir, acc.get("accountId") or "")
        if not found:
            continue
        try:
            if body.get("stream"):
                # 先拿到第一个真实 chunk 再开始向客户端发送，确保账号失败/限流时能无损切换到下一个账号
                agen = direct.chat_direct(found["doc"], salt, model_id, body, timeout_ms)
                first = None
                try:
                    async for c in agen:
                        if c:
                            first = c
                            break
                    if first is None:
                        raise RuntimeError("WorkBuddy 流为空")
                except Exception as e:
                    try: await agen.aclose()
                    except Exception: pass
                    last_err = str(e)[:300]
                    continue
                try:
                    free_quota.note_free_model_window(acc.get("id") or acc.get("accountId"), "workbuddy", model_id,
                                                      (entry.get("binding") or {}))
                except Exception:
                    pass
                async def gen():
                    saw_finish = False
                    cid = first.get("id") or "chatcmpl"
                    try:
                        if (first.get("choices") or [{}])[0].get("finish_reason"):
                            saw_finish = True
                        yield f"data: {json.dumps(first, ensure_ascii=False)}\n\n"
                        it = agen.__aiter__()
                        while True:
                            try:
                                chunk = await asyncio.wait_for(it.__anext__(), timeout=15)
                            except asyncio.TimeoutError:
                                yield ": keep-alive\n\n"
                                continue
                            except StopAsyncIteration:
                                break
                            if not chunk:
                                continue
                            if (chunk.get("choices") or [{}])[0].get("finish_reason"):
                                saw_finish = True
                            yield f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n"
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        pass
                    # 正常结束（含上游中断）后补齐 finish_reason 与 [DONE]，不在 finally 里 yield（避免 GeneratorExit 异常）
                    if not saw_finish:
                        tail = {"id": cid, "object": "chat.completion.chunk", "created": int(time.time()), "model": model,
                                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}
                        yield f"data: {json.dumps(tail, ensure_ascii=False)}\n\n"
                    yield "data: [DONE]\n\n"
                    try:
                        await agen.aclose()
                    except Exception:
                        pass
                    gw.log_request(vkey.get("id"), "workbuddy", model, 200, int((time.monotonic()-started)*1000), owner=vkey.get("owner"), path=path)
                return StreamingResponse(gen(), media_type="text/event-stream", headers={"cache-control": "no-cache, no-transform", "connection": "keep-alive", "x-accel-buffering": "no"})
            result, usage = await direct.chat_complete(found["doc"], salt, model_id, body, timeout_ms)
            if not (result.get("choices") or [{}])[0].get("message"):
                raise RuntimeError("WorkBuddy 返回空消息")
            try:
                free_quota.note_free_model_window(acc.get("id") or acc.get("accountId"), "workbuddy", model_id, entry.get("binding") or {})
            except Exception:
                pass
            gw.log_request(vkey.get("id"), "workbuddy", model, 200, int((time.monotonic()-started)*1000),
                           usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0), path, owner=vkey.get("owner"))
            return result
        except Exception as e:
            msg = str(e)
            last_err = msg[:300]
            gw._mark_cooldown(acc.get("id") or acc.get("accountId"), gw._cooldown_for(msg, 300, 60))
            if "429" in msg:
                try:
                    free_quota.note_free_model_window(acc.get("id") or acc.get("accountId"), "workbuddy", model_id,
                                                      entry.get("binding") or {}, free_quota._parse_reset(msg))
                except Exception:
                    pass
                try:
                    gw._freeze_account_model(acc, model_id, "rate_limit", msg, gw._parse_reset_simple(msg))
                except Exception:
                    pass
            continue
    gw.log_request(vkey.get("id"), "workbuddy", model, 502, int((time.monotonic()-started)*1000), path, error=last_err, owner=vkey.get("owner"))
    raise gw.RelayError(*gw._public_upstream_error(last_err))
