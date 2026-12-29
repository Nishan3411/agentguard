"""/api: the interface used by the dashboard."""

from __future__ import annotations

import asyncio
import json
import secrets
import sqlite3
import threading
import time
from collections.abc import AsyncIterator
from typing import Any, Literal

from fastapi import APIRouter, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from .. import secrets as sec
from .. import seed
from ..canonical import MalformedRequest, validate_tree
from ..engine import GatewayError
from ..normalize import Rejected, canonical_path
from ..permissions import GrantSpec
from ..policy import Policy, PolicyError
from .common import COOKIE, Admin, Approver, Gw, Viewer, load_agent

router = APIRouter(prefix="/api")


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


# --- sign in -------------------------------------------------------------------


LIMITS = {"user": 5, "addr": 20}


class Throttle:
    """Slows password guessing: 5 failures for one name, or 20 from one address,
    within 30 seconds. The address limit is higher because people share one."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._failures: dict[tuple[str, str], list[float]] = {}

    def check(self, user: str, addr: str) -> None:
        now = time.monotonic()
        with self._lock:
            for key in (("user", user), ("addr", addr)):
                recent = [t for t in self._failures.get(key, []) if now - t < 30]
                if recent:
                    self._failures[key] = recent
                else:
                    self._failures.pop(key, None)
                if len(recent) >= LIMITS[key[0]]:
                    raise GatewayError(429, "throttled", "too many attempts; wait 30 seconds")

    def fail(self, user: str, addr: str) -> None:
        now = time.monotonic()
        with self._lock:
            if len(self._failures) > 10_000:
                self._failures = {k: v for k, v in self._failures.items() if now - v[-1] < 30}
            for key in (("user", user), ("addr", addr)):
                self._failures.setdefault(key, []).append(now)


class Login(Body):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


@router.post("/login")
def login(body: Login, request: Request, response: Response, gw: Gw) -> dict[str, Any]:
    throttle: Throttle = request.app.state.throttle
    address = request.client.host if request.client else "unknown"
    keys = (body.username.casefold(), address)
    throttle.check(*keys)
    row = gw.db.one("SELECT * FROM users WHERE username = ? AND disabled = 0", body.username)
    if not sec.verify_password(row["password_hash"] if row else None, body.password) or row is None:
        throttle.fail(*keys)
        with gw.db.tx() as conn:
            # The name is only recorded when it exists: people type passwords there.
            entry = gw.record(
                conn, "user.login_failed", f"user:{row['username']}" if row else "unknown", src_ip=address
            )
        gw.committed(entry)
        raise GatewayError(401, "bad_credentials", "wrong username or password")
    token = secrets.token_urlsafe(32)
    now = time.time()
    lifetime = gw.settings.session_hours * 3600
    with gw.db.tx() as conn:
        conn.execute("DELETE FROM user_sessions WHERE expires_at <= ?", (now,))
        conn.execute(
            "INSERT INTO user_sessions VALUES (?,?,?,?)", (sec.digest(token), row["id"], now, now + lifetime)
        )
        entry = gw.record(conn, "user.login", f"user:{row['username']}", src_ip=address)
    gw.committed(entry)
    response.set_cookie(
        COOKIE,
        token,
        max_age=lifetime,
        httponly=True,
        samesite="strict",
        secure=gw.settings.secure_cookies,
        path="/",
    )
    return {"username": row["username"], "role": row["role"]}


@router.post("/logout")
def logout(request: Request, response: Response, user: Viewer, gw: Gw) -> dict[str, Any]:
    with gw.db.tx() as conn:
        conn.execute("DELETE FROM user_sessions WHERE token_hash = ?", (sec.digest(request.cookies[COOKIE]),))
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@router.get("/me")
def me(user: Viewer) -> dict[str, Any]:
    return {"username": user["username"], "role": user["role"]}


# --- overview and live events ---------------------------------------------------


@router.get("/overview")
def overview(user: Viewer, gw: Gw, hours: int = 24) -> dict[str, Any]:
    gw.expire_due()
    hours = max(1, min(hours, 168))
    now = time.time()
    since = now - hours * 3600
    counts = {
        r["decision"]: r["n"]
        for r in gw.db.all(
            "SELECT decision, COUNT(*) AS n FROM actions WHERE ts >= ? GROUP BY decision", since
        )
    }
    width = hours * 3600 / 24
    buckets = [{"start": since + i * width, "allow": 0, "require_approval": 0, "deny": 0} for i in range(24)]
    for r in gw.db.all(
        "SELECT CAST((ts - ?) / ? AS INTEGER) AS b, decision, COUNT(*) AS n FROM actions WHERE ts >= ? GROUP BY b, decision",
        since, width, since,
    ):  # fmt: skip
        buckets[max(0, min(23, r["b"]))][r["decision"]] = r["n"]
    latencies = [
        r["latency_us"] for r in gw.db.all("SELECT latency_us FROM actions ORDER BY seq DESC LIMIT 1000")
    ]
    latencies.sort()
    _, policy = gw.active_policy()
    return {
        "counts": {k: counts.get(k, 0) for k in ("allow", "require_approval", "deny")},
        "pending": gw.db.one("SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending'")["n"],  # type: ignore[index]
        "agents": gw.db.all("SELECT status, COUNT(*) AS n FROM agents GROUP BY status"),
        "buckets": buckets,
        "top_reasons": gw.db.all(
            "SELECT decision, layer, rule_id, COUNT(*) AS n, MAX(reason) AS reason FROM actions "
            "WHERE ts >= ? AND decision != 'allow' GROUP BY decision, layer, rule_id ORDER BY n DESC LIMIT 6", since),
        "latency_ms": {
            "p50": latencies[len(latencies) // 2] / 1000, "p95": latencies[int(len(latencies) * 0.95)] / 1000, "n": len(latencies),
        } if latencies else None,
        "lockdown": gw.lockdown(),
        "policy": {"version": gw.active_policy()[0], "name": policy.name},
        "audit_alert": gw.audit.alert,
        "classifier": gw.detector.model.meta if gw.detector.model else None,
        "forwarder": gw.forwarder.status() if gw.forwarder else None,
        "opa": gw.opa is not None,
    }  # fmt: skip


@router.get("/events")
async def events(request: Request, user: Viewer, gw: Gw) -> StreamingResponse:
    async def stream() -> AsyncIterator[str]:
        sub = gw.hub.subscribe()
        ends = time.time() + 600  # then the browser reconnects and is re-authenticated
        try:
            yield 'retry: 2000\ndata: {"type":"hello"}\n\n'
            while time.time() < ends:
                try:
                    event = await asyncio.wait_for(sub.queue.get(), 15)
                except TimeoutError:
                    yield ": keep-alive\n\n"
                    continue
                if event is None:
                    return
                yield f"data: {json.dumps(event)}\n\n"
        finally:
            sub.close()

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


class Lockdown(Body):
    on: bool


@router.post("/lockdown")
def set_lockdown(body: Lockdown, user: Admin, gw: Gw) -> dict[str, Any]:
    with gw.db.tx() as conn:
        conn.execute(
            "INSERT INTO settings VALUES ('lockdown', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            ("on" if body.on else "off",),
        )
        entry = gw.record(conn, "lockdown.on" if body.on else "lockdown.off", f"user:{user['username']}")
    gw.committed(entry, event="lockdown", on=body.on)
    return {"lockdown": body.on}


# --- agents, keys and grants --------------------------------------------------------


class NewAgent(Body):
    name: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,62}$")
    description: str = Field(default="", max_length=300)
    tags: list[str] = Field(default=[], max_length=20)


def _agent_view(gw: Any, row: dict[str, Any]) -> dict[str, Any]:
    now = time.time()
    return {
        **{k: row[k] for k in ("id", "name", "description", "status", "created_at", "last_seen_at")},
        "tags": json.loads(row["tags"]),
        "grants": [
            json.loads(g["spec"])
            for g in gw.db.all("SELECT spec FROM grants WHERE agent_id = ? ORDER BY tool", row["id"])
        ],
        "keys": [
            {"id": k["id"], "created_at": k["created_at"], "expires_at": k["expires_at"]}
            for k in gw.db.all(
                "SELECT * FROM agent_keys WHERE agent_id = ? AND (expires_at IS NULL OR expires_at > ?)",
                row["id"],
                now,
            )
        ],
        "exposure": gw.taint(row["id"], None),
    }


@router.get("/agents")
def agents(user: Viewer, gw: Gw) -> list[dict[str, Any]]:
    return [_agent_view(gw, r) for r in gw.db.all("SELECT * FROM agents ORDER BY name")]


@router.post("/agents", status_code=201)
def new_agent(body: NewAgent, user: Admin, gw: Gw) -> dict[str, Any]:
    try:
        agent_id, key = seed.create_agent(
            gw, body.name, body.description, body.tags, user["id"], f"user:{user['username']}"
        )
    except sqlite3.IntegrityError:
        raise GatewayError(409, "exists", f"an agent named '{body.name}' already exists") from None
    return {"id": agent_id, "name": body.name, "api_key": key}


class Rotate(Body):
    grace_seconds: int = Field(default=0, ge=0, le=86_400)


@router.post("/agents/{agent_id}/rotate")
def rotate(agent_id: str, body: Rotate, user: Admin, gw: Gw) -> dict[str, Any]:
    agent = load_agent(gw, agent_id)
    key_id, key, digest = sec.new_agent_key()
    now = time.time()
    with gw.db.tx() as conn:
        conn.execute(
            "UPDATE agent_keys SET expires_at = ? WHERE agent_id = ? AND (expires_at IS NULL OR expires_at > ?)",
            (now + body.grace_seconds, agent_id, now + body.grace_seconds),
        )
        conn.execute("INSERT INTO agent_keys VALUES (?,?,?,?,NULL)", (key_id, agent_id, digest, now))
        entry = gw.record(
            conn,
            "agent.key_rotated",
            f"user:{user['username']}",
            agent=agent.name,
            key_id=key_id,
            grace_seconds=body.grace_seconds,
        )
    gw.committed(entry, event="agents")
    return {"api_key": key}


class Status(Body):
    status: Literal["active", "disabled"]


@router.post("/agents/{agent_id}/status")
def set_status(agent_id: str, body: Status, user: Admin, gw: Gw) -> dict[str, Any]:
    """The per-agent kill switch. Disabling also withdraws everything still open."""
    agent = load_agent(gw, agent_id)
    with gw.db.tx() as conn:
        conn.execute("UPDATE agents SET status = ? WHERE id = ?", (body.status, agent_id))
        cancelled = 0
        if body.status == "disabled":
            conn.execute(
                "UPDATE actions SET status = 'cancelled' WHERE id IN "
                "(SELECT action_id FROM approvals WHERE agent_id = ? AND status IN ('pending','approved'))", (agent_id,))  # fmt: skip
            cancelled = conn.execute(
                "UPDATE approvals SET status = 'cancelled' WHERE agent_id = ? AND status IN ('pending','approved')",
                (agent_id,),
            ).rowcount
        kind = "agent.disabled" if body.status == "disabled" else "agent.enabled"
        entry = gw.record(
            conn, kind, f"user:{user['username']}", agent=agent.name, cancelled_approvals=cancelled
        )
    gw.committed(entry, event="approval", status="cancelled")
    return {"status": body.status, "cancelled_approvals": cancelled}


@router.put("/agents/{agent_id}/grants")
def put_grant(agent_id: str, body: GrantSpec, user: Admin, gw: Gw) -> dict[str, Any]:
    load_agent(gw, agent_id)
    seed.set_grant(gw, agent_id, body, f"user:{user['username']}")
    return body.model_dump(exclude_none=True)


@router.delete("/agents/{agent_id}/grants")
def delete_grant(agent_id: str, tool: str, user: Admin, gw: Gw) -> dict[str, Any]:
    agent = load_agent(gw, agent_id)
    with gw.db.tx() as conn:
        if not conn.execute("DELETE FROM grants WHERE agent_id = ? AND tool = ?", (agent_id, tool)).rowcount:
            raise GatewayError(404, "not_found", "no such grant")
        entry = gw.record(conn, "grant.removed", f"user:{user['username']}", agent=agent.name, tool=tool)
    gw.committed(entry, event="agents")
    return {"ok": True}


# --- actions, sessions, replay --------------------------------------------------------

_ACTION = (
    "SELECT x.*, a.name AS agent, s.external_id AS session, p.id AS approval_id, p.status AS approval_status, "
    "p.expires_at, p.decided_by, p.decided_at, p.note, p.consumed_at FROM actions x JOIN agents a ON a.id = x.agent_id "
    "JOIN sessions s ON s.id = x.session_id LEFT JOIN approvals p ON p.action_id = x.id "
)


def _action_view(row: dict[str, Any], full: bool) -> dict[str, Any]:
    keys = ["id", "seq", "ts", "tool", "agent", "agent_id", "session", "session_id", "decision", "layer", "rule_id",
            "reason", "status", "policy_version", "latency_us", "approval_id"]  # fmt: skip
    out = {k: row[k] for k in keys}
    facts = json.loads(row["facts"])
    out["signals"] = facts["signals"]
    out["destinations"] = facts["destinations"]
    if full:
        out |= {
            "args": json.loads(row["args"]), "facts": facts, "findings": json.loads(row["findings"]),
            "trace": json.loads(row["trace"]), "action_hash": row["action_hash"],
            "result": json.loads(row["result"]) if row["result"] else None,
            "approval": {
                "id": row["approval_id"], "status": row["approval_status"], "expires_at": row["expires_at"],
                "decided_by": row["decided_by"], "decided_at": row["decided_at"], "note": row["note"], "consumed_at": row["consumed_at"],
            } if row["approval_id"] else None,
        }  # fmt: skip
    return out


@router.get("/actions")
def actions(
    user: Viewer, gw: Gw, decision: str | None = None, agent: str | None = None, session: str | None = None,
    q: str | None = None, before: int | None = None, limit: int = 50,
) -> dict[str, Any]:  # fmt: skip
    gw.expire_due()
    where, params = ["1=1"], []
    for column, value in (("x.decision", decision), ("a.name", agent), ("x.session_id", session)):
        if value:
            where.append(f"{column} = ?")
            params.append(value)
    if q:
        where.append("(instr(lower(x.tool), ?) OR instr(lower(x.reason), ?) OR instr(lower(x.args), ?))")
        params += [q.lower()[:100]] * 3
    if before:
        where.append("x.seq < ?")
        params.append(before)  # type: ignore[arg-type]
    limit = max(1, min(limit, 200))
    rows = gw.db.all(f"{_ACTION} WHERE {' AND '.join(where)} ORDER BY x.seq DESC LIMIT ?", *params, limit + 1)
    return {"items": [_action_view(r, False) for r in rows[:limit]], "more": len(rows) > limit}


@router.get("/actions/{action_id}")
def action(action_id: str, user: Viewer, gw: Gw) -> dict[str, Any]:
    gw.expire_due()
    row = gw.db.one(f"{_ACTION} WHERE x.id = ?", action_id)
    if row is None:
        raise GatewayError(404, "not_found", "no such action")
    return _action_view(row, True)


@router.get("/sessions")
def sessions(user: Viewer, gw: Gw, limit: int = 100) -> list[dict[str, Any]]:
    return gw.db.all(
        "SELECT s.id, s.external_id, s.started_at, s.last_at, a.name AS agent, COUNT(x.id) AS actions, "
        "SUM(x.decision = 'deny') AS denied, SUM(x.decision = 'require_approval') AS held "
        "FROM sessions s JOIN agents a ON a.id = s.agent_id JOIN actions x ON x.session_id = s.id "
        "GROUP BY s.id ORDER BY s.last_at DESC LIMIT ?", max(1, min(limit, 500)))  # fmt: skip


@router.get("/sessions/{session_id}")
def session_detail(session_id: str, user: Viewer, gw: Gw) -> dict[str, Any]:
    rows = gw.db.all(f"{_ACTION} WHERE x.session_id = ? ORDER BY x.seq LIMIT 500", session_id)
    if not rows:
        raise GatewayError(404, "not_found", "no such session")
    return {
        "id": session_id,
        "external_id": rows[0]["session"],
        "agent": rows[0]["agent"],
        "steps": [_action_view(r, True) for r in rows],
    }


class PolicyChoice(Body):
    version: int | None = None
    source: str | None = Field(default=None, max_length=256 * 1024)


def _chosen(gw: Any, choice: PolicyChoice) -> Policy:
    if choice.source is not None:
        return Policy.parse(choice.source)
    return gw.policy_version(choice.version) if choice.version else gw.active_policy()[1]


@router.post("/sessions/{session_id}/replay")
def replay_session(session_id: str, body: PolicyChoice, user: Viewer, gw: Gw) -> dict[str, Any]:
    rows = gw.db.all("SELECT * FROM actions WHERE session_id = ? ORDER BY seq LIMIT 500", session_id)
    if not rows:
        raise GatewayError(404, "not_found", "no such session")
    return gw.replay(rows, _chosen(gw, body))


# --- approvals ----------------------------------------------------------------------------


@router.get("/approvals")
def approvals(user: Viewer, gw: Gw, status: str = "pending", limit: int = 50) -> list[dict[str, Any]]:
    gw.expire_due()
    where = "p.status = 'pending'" if status == "pending" else "p.status != 'pending'"
    order = "p.expires_at" if status == "pending" else "p.created_at DESC"
    rows = gw.db.all(f"{_ACTION} WHERE {where} ORDER BY {order} LIMIT ?", max(1, min(limit, 200)))
    return [_action_view(r, True) for r in rows]


class Verdict(Body):
    decision: Literal["approve", "reject"]
    action_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    note: str = Field(default="", max_length=500)


@router.post("/approvals/{approval_id}")
def decide(approval_id: str, body: Verdict, user: Approver, gw: Gw) -> dict[str, Any]:
    return gw.decide_approval(approval_id, user, body.decision == "approve", body.action_hash, body.note)


# --- policies -----------------------------------------------------------------------------------


@router.get("/policies")
def policies(user: Viewer, gw: Gw) -> list[dict[str, Any]]:
    return gw.db.all(
        "SELECT id, sha256, note, created_by, created_at, active FROM policy_versions ORDER BY id DESC"
    )


@router.get("/policies/{version}")
def policy(version: int, user: Viewer, gw: Gw) -> dict[str, Any]:
    row = gw.db.one("SELECT * FROM policy_versions WHERE id = ?", version)
    if row is None:
        raise GatewayError(404, "not_found", f"no policy version {version}")
    return row | {"rules": _rules(Policy.parse(row["source"]))}


def _rules(policy: Policy) -> list[dict[str, Any]]:
    return [{"id": r.id, "effect": r.effect, "tools": r.tools, "reason": r.reason} for r in policy.rules]


class NewPolicy(Body):
    source: str = Field(max_length=256 * 1024)
    note: str = Field(default="", max_length=200)
    activate: bool = False


@router.post("/policies", status_code=201)
def new_policy(body: NewPolicy, user: Admin, gw: Gw) -> dict[str, Any]:
    version = seed.add_policy(gw, body.source, body.note, f"user:{user['username']}", body.activate)
    return {"id": version, "active": body.activate}


@router.post("/policies/{version}/activate")
def activate(version: int, user: Admin, gw: Gw) -> dict[str, Any]:
    seed.activate_policy(gw, version, f"user:{user['username']}")
    return {"id": version, "active": True}


class DryRun(PolicyChoice):
    agent_id: str
    tool: str = Field(max_length=128)
    args: dict[str, Any] = {}


@router.post("/policy-test")
def policy_test(body: DryRun, user: Viewer, gw: Gw) -> dict[str, Any]:
    """Decide without recording, holding or changing anything."""
    try:
        validate_tree(body.args)
    except MalformedRequest as exc:
        raise GatewayError(400, "malformed", str(exc)) from exc
    return gw.dry_run(load_agent(gw, body.agent_id), body.tool, body.args, _chosen(gw, body))


@router.post("/policy-impact")
def policy_impact(body: PolicyChoice, user: Viewer, gw: Gw) -> dict[str, Any]:
    """What a candidate policy would have done to the last 500 actions."""
    rows = gw.db.all("SELECT * FROM actions ORDER BY seq DESC LIMIT 500")
    out = gw.replay(rows, _chosen(gw, body))
    for step in out["steps"]:
        step["after"].pop("trace")
    return {**out, "steps": [s for s in out["steps"] if s["changed"]][:100], "total": len(rows)}


# --- labels ------------------------------------------------------------------------------------------


class Label(Body):
    prefix: str = Field(max_length=500)
    label: Literal["public", "internal", "confidential", "restricted"]


@router.get("/labels")
def labels(user: Viewer, gw: Gw) -> list[dict[str, Any]]:
    return gw.db.all("SELECT * FROM resource_labels ORDER BY prefix")


@router.put("/labels")
def put_label(body: Label, user: Admin, gw: Gw) -> dict[str, Any]:
    try:
        prefix = canonical_path(body.prefix)
    except Rejected as exc:
        raise GatewayError(422, "invalid", str(exc)) from exc
    with gw.db.tx() as conn:
        conn.execute("INSERT OR REPLACE INTO resource_labels VALUES (?,?)", (prefix, body.label))
        entry = gw.record(conn, "label.set", f"user:{user['username']}", prefix=prefix, label=body.label)
    gw.committed(entry)
    return {"prefix": prefix, "label": body.label}


@router.delete("/labels")
def delete_label(prefix: str, user: Admin, gw: Gw) -> dict[str, Any]:
    with gw.db.tx() as conn:
        if not conn.execute("DELETE FROM resource_labels WHERE prefix = ?", (prefix,)).rowcount:
            raise GatewayError(404, "not_found", "no such label")
        entry = gw.record(conn, "label.removed", f"user:{user['username']}", prefix=prefix)
    gw.committed(entry)
    return {"ok": True}


# --- audit --------------------------------------------------------------------------------------------


@router.get("/audit")
def audit(
    user: Viewer, gw: Gw, before: int | None = None, kind: str | None = None, limit: int = 100
) -> dict[str, Any]:
    limit = max(1, min(limit, 500))
    rows = gw.db.all(
        "SELECT seq, ts, kind, actor, payload, prev_hash, hash FROM audit WHERE (? IS NULL OR seq < ?) "
        "AND (? IS NULL OR kind LIKE ? || '%') ORDER BY seq DESC LIMIT ?", before, before, kind, kind, limit + 1)  # fmt: skip
    return {
        "items": [r | {"payload": json.loads(r["payload"])} for r in rows[:limit]],
        "more": len(rows) > limit,
    }


@router.post("/audit/verify")
def verify(user: Viewer, gw: Gw) -> dict[str, Any]:
    result = gw.audit.verify()
    if result.ok and gw.audit.alert:
        return result.as_dict() | {"ok": False, "error": gw.audit.alert}
    return result.as_dict()


# --- users -----------------------------------------------------------------------------------------------


class NewUser(Body):
    username: str = Field(pattern=r"^[a-z0-9][a-z0-9_.-]{0,62}$")
    password: str = Field(min_length=12, max_length=256)
    role: Literal["admin", "approver", "viewer"]


class UserChange(Body):
    role: Literal["admin", "approver", "viewer"] | None = None
    disabled: bool | None = None
    password: str | None = Field(default=None, min_length=12, max_length=256)


@router.get("/users")
def users(user: Admin, gw: Gw) -> list[dict[str, Any]]:
    return gw.db.all("SELECT id, username, role, disabled, created_at FROM users ORDER BY username")


@router.post("/users", status_code=201)
def new_user(body: NewUser, user: Admin, gw: Gw) -> dict[str, Any]:
    try:
        user_id = seed.create_user(gw, body.username, body.password, body.role, f"user:{user['username']}")
    except sqlite3.IntegrityError:
        raise GatewayError(409, "exists", f"a user named '{body.username}' already exists") from None
    return {"id": user_id}


@router.patch("/users/{user_id}")
def change_user(user_id: str, body: UserChange, user: Admin, gw: Gw) -> dict[str, Any]:
    with gw.db.tx() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if row is None:
            raise GatewayError(404, "not_found", "no such user")
        if user_id == user["id"] and (body.disabled or (body.role and body.role != "admin")):
            raise GatewayError(409, "last_admin", "you cannot remove your own admin access")
        if body.role:
            conn.execute("UPDATE users SET role = ? WHERE id = ?", (body.role, user_id))
        if body.disabled is not None:
            conn.execute("UPDATE users SET disabled = ? WHERE id = ?", (int(body.disabled), user_id))
        if body.password:
            conn.execute(
                "UPDATE users SET password_hash = ? WHERE id = ?", (sec.hash_password(body.password), user_id)
            )
        if body.password or body.disabled:
            conn.execute("DELETE FROM user_sessions WHERE user_id = ?", (user_id,))
        entry = gw.record(conn, "user.changed", f"user:{user['username']}", username=row["username"], role=body.role,
                          disabled=body.disabled, new_password=body.password is not None)  # fmt: skip
    gw.committed(entry)
    return {"ok": True}


def policy_error(exc: PolicyError) -> GatewayError:
    return GatewayError(422, "invalid_policy", str(exc))
