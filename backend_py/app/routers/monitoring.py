"""监控与统计路由：dashboard / query / balances / credits detail / expiring / monitor SSE。"""
from __future__ import annotations

import asyncio
import json
import time
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from ..api_deps import _require_admin
from ..store import balances, credits_detail, dashboard, expiring, monitor_snapshot, usage_query

router = APIRouter()


@router.get("/api/dashboard")
@router.get("/v1/api/dashboard")
async def api_dashboard(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    try:
        return dashboard()
    except Exception as exc:
        return {"date": datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d"),
                "total": 0, "calls": 0, "yesterday": {"total": 0, "calls": 0},
                "byPlatform": [], "byHour": [], "byModel": [], "byAccount": [],
                "trend": [], "accountCount": 0, "error": str(exc)}


@router.get("/api/query")
@router.get("/v1/api/query")
async def api_query(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    q = request.query_params
    try:
        data = usage_query(group=q.get("group", "day"), limit=int(q.get("limit") or 5000),
                           platform=q.get("platform") or "", from_ts=q.get("from") or "",
                           to_ts=q.get("to") or "")
        return {"data": data}
    except Exception:
        return {"data": []}


@router.get("/api/balances")
@router.get("/v1/api/balances")
async def api_balances(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    try:
        return {"data": balances()}
    except Exception:
        return {"data": []}


@router.get("/api/credits/detail")
@router.get("/v1/api/credits/detail")
async def api_credits_detail(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    q = request.query_params
    try:
        return credits_detail(limit=int(q.get("limit") or 500), platform=q.get("platform") or "",
                              month=q.get("month") or "", account_id=q.get("accountId") or "")
    except Exception:
        return {"rows": [], "total": 0, "totalCredit": 0}


@router.get("/api/expiring")
@router.get("/v1/api/expiring")
async def api_expiring(request: Request):
    _, err = _require_admin(request)
    if err:
        return err
    try:
        return {"data": expiring(int(request.query_params.get("days") or 30))}
    except Exception:
        return {"data": []}


@router.get("/api/monitor/stream")
@router.get("/v1/api/monitor/stream")
async def api_monitor_stream(request: Request):
    _, err = _require_admin(request)
    if err:
        return err

    async def events():
        try:
            while True:
                try:
                    snap = monitor_snapshot()
                except Exception:
                    snap = {"ts": int(time.time() * 1000), "recent": []}
                yield f"data: {json.dumps(snap, ensure_ascii=False, default=str)}\n\n"
                await asyncio.sleep(1.5)
        except asyncio.CancelledError:
            return

    return StreamingResponse(events(), media_type="text/event-stream; charset=utf-8",
                             headers={"cache-control": "no-cache, no-transform",
                                      "connection": "keep-alive", "x-accel-buffering": "no"})


