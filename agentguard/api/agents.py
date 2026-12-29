"""/v1: the interface used by SDKs and the MCP proxy."""

from __future__ import annotations

import asyncio
import time
from typing import Any

from fastapi import APIRouter, Request
from starlette.concurrency import run_in_threadpool

from ..detect.sensitive import leaves
from ..engine import GatewayError
from .common import CurrentAgent, Gw, StrictBody

router = APIRouter(prefix="/v1")
MAX_WAIT = 25.0


def _fields(body: dict[str, Any], allowed: set[str]) -> None:
    unknown = set(body) - allowed
    if unknown:
        raise GatewayError(400, "malformed", f"unknown field: {sorted(unknown)[0][:60]}")


@router.get("/me")
def me(agent: CurrentAgent, gw: Gw) -> dict[str, Any]:
    return {
        "id": agent.id, "name": agent.name, "active": agent.active,
        "tools": [g["spec"].tool for g in gw.grants(agent.id)],
    }  # fmt: skip


@router.post("/actions")
def evaluate(agent: CurrentAgent, gw: Gw, body: StrictBody) -> dict[str, Any]:
    _fields(body, {"tool", "args", "session"})
    return gw.evaluate(agent, body.get("tool"), body.get("args", {}), body.get("session", "default"))  # type: ignore[arg-type]


@router.post("/actions/{action_id}/claim")
def claim(action_id: str, agent: CurrentAgent, gw: Gw, body: StrictBody) -> dict[str, Any]:
    _fields(body, {"tool", "args", "session"})
    return gw.claim(agent, action_id, body.get("tool"), body.get("args", {}), body.get("session", "default"))  # type: ignore[arg-type]


@router.post("/actions/{action_id}/cancel")
def cancel(action_id: str, agent: CurrentAgent, gw: Gw) -> dict[str, Any]:
    return gw.cancel(agent, action_id)


@router.post("/actions/{action_id}/result")
def result(action_id: str, agent: CurrentAgent, gw: Gw, body: StrictBody) -> dict[str, Any]:
    _fields(body, {"ok", "output"})
    if not isinstance(body.get("ok"), bool):
        raise GatewayError(400, "malformed", "'ok' must be true or false")
    return gw.report_result(agent, action_id, body["ok"], body.get("output"))


@router.post("/scan")
def scan(agent: CurrentAgent, gw: Gw, body: StrictBody) -> dict[str, Any]:
    """Score text without recording an action (the MCP proxy checks tool descriptions)."""
    _fields(body, {"text"})
    report = gw.detector.analyse_many(list(leaves(body.get("text"))))
    return {"score": report.score, "level": report.level, "rules": report.rules}


@router.get("/approvals/{approval_id}")
async def approval(
    approval_id: str, request: Request, agent: CurrentAgent, gw: Gw, wait: float = 0.0
) -> dict[str, Any]:
    """Status of an approval. `wait` long-polls until it is decided."""
    deadline = time.monotonic() + max(0.0, min(wait, MAX_WAIT))
    sub = gw.hub.subscribe()  # before the first read, so no decision is missed
    try:
        while True:
            row = await run_in_threadpool(gw.approval_for_agent, agent, approval_id)
            left = deadline - time.monotonic()
            if row["status"] != "pending" or left <= 0 or gw.hub.closed:
                return row
            until = min(left, max(0.05, row["expires_at"] - time.time() + 0.05))
            end = time.monotonic() + until
            while (remaining := end - time.monotonic()) > 0:
                try:
                    event = await asyncio.wait_for(sub.queue.get(), remaining)
                except TimeoutError:
                    break
                if event is None or event["type"] in ("approval", "resync"):
                    break
            if await request.is_disconnected():
                return row
    finally:
        sub.close()
