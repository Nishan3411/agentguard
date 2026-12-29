"""Authentication, roles and request parsing shared by the routers."""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from typing import Annotated, Any

from fastapi import Depends, Request

from .. import secrets as sec
from ..canonical import MalformedRequest, parse_strict
from ..engine import Agent, Gateway, GatewayError

COOKIE = "agentguard_session"
ROLES = {"viewer": 0, "approver": 1, "admin": 2}


def gateway(request: Request) -> Gateway:
    return request.app.state.gateway


Gw = Annotated[Gateway, Depends(gateway)]


def load_agent(gw: Gateway, agent_id: str) -> Agent:
    row = gw.db.one("SELECT * FROM agents WHERE id = ?", agent_id)
    if row is None:
        raise GatewayError(404, "not_found", "no such agent")
    return Agent(row["id"], row["name"], json.loads(row["tags"]), row["owner_id"], row["status"] == "active")


def current_agent(request: Request, gw: Gw) -> Agent:
    scheme, _, value = request.headers.get("authorization", "").partition(" ")
    parts = sec.split_agent_key(value.strip()) if scheme.lower() == "bearer" else None
    if parts:
        row = gw.db.one("SELECT agent_id, secret_hash, expires_at FROM agent_keys WHERE id = ?", parts[0])
        if (
            row
            and sec.same(row["secret_hash"], sec.digest(parts[1]))
            and (row["expires_at"] is None or row["expires_at"] > time.time())
        ):
            # A disabled agent still authenticates, so its attempts are recorded;
            # the engine refuses every one of them.
            return load_agent(gw, row["agent_id"])
    raise GatewayError(401, "unauthenticated", "a valid agent API key is required")


CurrentAgent = Annotated[Agent, Depends(current_agent)]


def current_user(request: Request, gw: Gw) -> dict[str, Any]:
    token = request.cookies.get(COOKIE)
    if token:
        row = gw.db.one(
            "SELECT u.id, u.username, u.role FROM user_sessions s JOIN users u ON u.id = s.user_id "
            "WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0",
            sec.digest(token), time.time(),
        )  # fmt: skip
        if row:
            if request.method not in ("GET", "HEAD") and request.headers.get("x-agentguard") != "1":
                # A custom header cannot be sent cross-site without a CORS
                # preflight, and this server answers none.
                raise GatewayError(403, "csrf", "missing X-AgentGuard header")
            return row
    raise GatewayError(401, "unauthenticated", "sign in first")


def require(role: str) -> Callable[..., dict[str, Any]]:
    def check(user: Annotated[dict[str, Any], Depends(current_user)]) -> dict[str, Any]:
        if ROLES[user["role"]] < ROLES[role]:
            raise GatewayError(403, "forbidden", f"this needs the {role} role")
        return user

    return check


Viewer = Annotated[dict[str, Any], Depends(require("viewer"))]
Approver = Annotated[dict[str, Any], Depends(require("approver"))]
Admin = Annotated[dict[str, Any], Depends(require("admin"))]


async def strict_body(request: Request) -> dict[str, Any]:
    """Agent payloads go through the strict parser, not the framework's."""
    try:
        body = parse_strict(await request.body())
    except MalformedRequest as exc:
        raise GatewayError(400, "malformed", str(exc)) from exc
    if not isinstance(body, dict):
        raise GatewayError(400, "malformed", "the body must be a JSON object")
    return body


StrictBody = Annotated[dict[str, Any], Depends(strict_body)]
