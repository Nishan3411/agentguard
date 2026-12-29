"""The decision pipeline.

    assess()  arguments -> facts      (grants, normalisation, detectors, session taint)
    decide()  facts     -> decision   (grant, then policy, then optional OPA)
    evaluate() records the decision, and opens an approval when one is needed
    claim()    turns one approval into permission for one execution

assess() and decide() have no side effects, so the policy tester and the replay
view run exactly the code that made the original decision.
"""

from __future__ import annotations

import json
import logging
import re
import secrets
import sqlite3
import threading
import time
from collections import deque
from dataclasses import dataclass
from typing import Any

from .audit import AuditLog
from .canonical import action_hash
from .config import Settings
from .db import Database
from .detect.injection import InjectionDetector, level_for
from .detect.sensitive import LABEL_RANK, SEVERITY, leaves, redact_text, redact_tree, scan_tree
from .events import Hub
from .forwarder import Forwarder
from .normalize import path_within
from .opa import OpaClient
from .permissions import TOOL_NAME, GrantSpec, check_args, find_grant
from .policy import EFFECTS, Policy

log = logging.getLogger("agentguard")
CLAIM_WINDOW = 60  # seconds an agent has to use an approval once it is given
SESSION_ID = re.compile(r"[A-Za-z0-9_.:-]{1,128}")


class GatewayError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


@dataclass(frozen=True)
class Agent:
    id: str
    name: str
    tags: list[str]
    owner_id: str
    active: bool


def new_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(10)}"


class Gateway:
    def __init__(
        self,
        settings: Settings,
        db: Database,
        audit: AuditLog,
        detector: InjectionDetector,
        hub: Hub,
        forwarder: Forwarder | None = None,
        opa: OpaClient | None = None,
    ) -> None:
        self.settings = settings
        self.db = db
        self.audit = audit
        self.detector = detector
        self.hub = hub
        self.forwarder = forwarder
        self.opa = opa
        self._policy_cache: tuple[int, Policy] | None = None
        self._rates: dict[str, deque[float]] = {}
        self._rate_lock = threading.Lock()

    # --- audit ---------------------------------------------------------------

    def record(self, conn: sqlite3.Connection, kind: str, actor: str, **payload: Any) -> dict[str, Any]:
        """Add an audit entry inside the current transaction."""
        return self.audit.append(conn, kind, actor, payload)

    def committed(self, *entries: dict[str, Any], event: str | None = None, **data: Any) -> None:
        """After commit: move the anchor, forward, and tell the dashboards."""
        self.audit.write_anchor()
        for entry in entries:
            if self.forwarder:
                self.forwarder.enqueue(entry)
            self.hub.publish("audit", seq=entry["seq"], kind=entry["kind"])
        if event:
            self.hub.publish(event, **data)

    # --- policy and lockdown ----------------------------------------------------

    def active_policy(self) -> tuple[int, Policy]:
        row = self.db.one("SELECT id FROM policy_versions WHERE active = 1")
        if row is None:
            raise GatewayError(503, "no_policy", "no policy is active; every action is refused")
        cached = self._policy_cache
        if cached is None or cached[0] != row["id"]:
            cached = (row["id"], self.policy_version(row["id"]))
            self._policy_cache = cached
        return cached

    def policy_version(self, version: int) -> Policy:
        row = self.db.one("SELECT source FROM policy_versions WHERE id = ?", version)
        if row is None:
            raise GatewayError(404, "not_found", f"no policy version {version}")
        return Policy.parse(row["source"])

    def lockdown(self) -> bool:
        row = self.db.one("SELECT value FROM settings WHERE key = 'lockdown'")
        return bool(row and row["value"] == "on")

    # --- assessment ---------------------------------------------------------------

    def grants(self, agent_id: str) -> list[dict[str, Any]]:
        return [
            {"id": r["id"], "spec": GrantSpec.model_validate_json(r["spec"])}
            for r in self.db.all("SELECT id, spec FROM grants WHERE agent_id = ?", agent_id)
        ]

    def taint(self, agent_id: str, session_id: str | None) -> dict[str, Any]:
        """What this agent has recently been exposed to.

        Covers the session and every other session of the same agent inside the
        window: session ids are chosen by the agent, so a new one must not wash
        off what it has already read.
        """
        since = time.time() - self.settings.taint_window
        rows = self.db.all(
            "SELECT label, injection_level, sensitive_severity, sensitive_types FROM taints "
            "WHERE agent_id = ? AND (ts >= ? OR session_id = ?)",
            agent_id, since, session_id or "",
        )  # fmt: skip
        levels = ("low", "medium", "high")
        return {
            "label": max((r["label"] for r in rows), key=LABEL_RANK.__getitem__, default="public"),
            "injection_level": max((r["injection_level"] for r in rows), key=levels.index, default="low"),
            "sensitive_severity": max(
                (r["sensitive_severity"] for r in rows), key=SEVERITY.__getitem__, default="none"
            ),
            "sensitive_types": sorted({t for r in rows for t in json.loads(r["sensitive_types"])}),
        }

    def resource_label(self, paths: list[str]) -> str:
        best = "public"
        if paths:
            for row in self.db.all("SELECT prefix, label FROM resource_labels"):
                if LABEL_RANK[row["label"]] > LABEL_RANK[best] and any(
                    path_within(p, row["prefix"], fold_case=True) for p in paths
                ):
                    best = row["label"]
        return best

    def assess(self, agent: Agent, tool: str, args: dict[str, Any], session_id: str | None) -> dict[str, Any]:
        now = time.time()
        grant = find_grant(self.grants(agent.id), tool, now)
        violations: list[str] = []
        normalized: dict[str, Any] = {}
        emails: list[str] = []
        domains: list[str] = []
        paths: list[str] = []
        routing: frozenset[str] = frozenset()
        if grant:
            check = check_args(grant["spec"], args)
            violations, normalized = check.violations, check.normalized
            emails, domains, paths = check.emails, check.domains, check.paths
            routing = frozenset(check.routing)
        report = scan_tree(args, ignore_email_in=routing)
        injection = self.detector.analyse_many(list(leaves(args)))
        label = max(report.label, self.resource_label(paths), key=LABEL_RANK.__getitem__)
        local = time.localtime(now)
        facts = {
            "agent": {"id": agent.id, "name": agent.name, "tags": agent.tags},
            "tool": tool,
            "args": redact_tree(normalized, routing),
            "grant": (
                {"id": grant["id"], "tool": grant["spec"].tool, "mode": grant["spec"].mode, "violations": violations}
                if grant else None
            ),
            "signals": {
                "sensitive": {"types": report.types, "count": report.count, "max_severity": report.max_severity},
                "label": label,
                "injection": {
                    "score": injection.score, "level": injection.level, "rules": injection.rules,
                    "classifier": None if injection.classifier is None else round(injection.classifier, 4),
                    "field": injection.field_path,
                },
                "obfuscation": report.obfuscation,
            },
            "destinations": {"emails": emails, "domains": sorted(set(domains)), "paths": paths},
            "session": self.taint(agent.id, session_id),
            "time": {"hour": local.tm_hour, "weekday": local.tm_wday},
        }  # fmt: skip
        return {
            "facts": facts,
            "findings": report.findings,
            "args_view": redact_tree(args, routing),
            "routing": sorted(routing),
            "rate": (grant["id"], grant["spec"].rate_per_minute) if grant else None,
            # Policy matches the unredacted normalised arguments, never the view.
            "live_facts": {**facts, "args": normalized},
        }

    # --- decision --------------------------------------------------------------------

    def decide(self, facts: dict[str, Any], policy: Policy, use_opa: bool = True) -> dict[str, Any]:
        verdict = policy.evaluate(facts)
        out: dict[str, Any] = {
            "decision": verdict.effect, "layer": "policy", "rule_id": verdict.rule_id,
            "reason": verdict.reason, "ttl": verdict.ttl, "trace": verdict.trace,
        }  # fmt: skip
        grant = facts["grant"]
        if grant is None:
            return out | {"decision": "deny", "layer": "grant", "rule_id": None, "ttl": None,
                          "reason": f"the agent has no grant for tool '{facts['tool']}'"}  # fmt: skip
        if grant["violations"]:
            return out | {"decision": "deny", "layer": "grant", "rule_id": None, "ttl": None,
                          "reason": "; ".join(grant["violations"][:5])}  # fmt: skip
        if grant["mode"] == "approval" and verdict.effect == "allow":
            out |= {"decision": "require_approval", "layer": "grant", "rule_id": None,
                    "reason": "the grant asks for approval on every use"}  # fmt: skip
        if self.opa and use_opa and out["decision"] != "deny":
            effect, reason = self.opa.decide(facts)
            if EFFECTS.index(effect) < EFFECTS.index(out["decision"]):
                out |= {"decision": effect, "layer": "opa", "rule_id": None, "reason": reason, "ttl": None}
        return out

    def _over_rate(self, rate: tuple[str, int | None] | None) -> bool:
        if not rate or rate[1] is None:
            return False
        now = time.monotonic()
        with self._rate_lock:
            stamps = self._rates.setdefault(rate[0], deque())
            while stamps and now - stamps[0] > 60:
                stamps.popleft()
            if len(stamps) >= rate[1]:
                return True
            stamps.append(now)
            return False

    @staticmethod
    def check_names(tool: Any, args: Any, session: Any) -> None:
        if not isinstance(tool, str) or not TOOL_NAME.fullmatch(tool):
            raise GatewayError(400, "bad_tool", "tool must be 1-128 ASCII letters, digits and _ . : / -")
        if not isinstance(args, dict):
            raise GatewayError(400, "bad_args", "args must be an object")
        if not isinstance(session, str) or not SESSION_ID.fullmatch(session):
            raise GatewayError(400, "bad_session", "session must be 1-128 letters, digits and _ . : -")

    def evaluate(self, agent: Agent, tool: str, args: dict[str, Any], session: str) -> dict[str, Any]:
        started = time.perf_counter()
        self.check_names(tool, args, session)
        digest = action_hash(agent.id, session, tool, args)
        existing = self.db.one(
            "SELECT id FROM sessions WHERE agent_id = ? AND external_id = ?", agent.id, session
        )
        session_id = existing["id"] if existing else new_id("ses")
        version, policy = self.active_policy()
        assessed = self.assess(agent, tool, args, session_id)
        facts = assessed["facts"]
        outcome = self.decide(assessed["live_facts"], policy)
        if outcome["decision"] != "deny" and self._over_rate(assessed["rate"]):
            outcome |= {"decision": "deny", "layer": "rate_limit", "rule_id": None,
                        "reason": f"more than {assessed['rate'][1]} calls a minute"}  # fmt: skip
        action_id, approval_id = new_id("act"), None
        now = time.time()
        expires_at = None

        with self.db.tx() as conn:
            # Re-read the switches inside the write transaction. An agent disabled
            # while its request was being assessed must not get through.
            status = conn.execute("SELECT status FROM agents WHERE id = ?", (agent.id,)).fetchone()
            if status is None or status["status"] != "active":
                outcome |= {
                    "decision": "deny",
                    "layer": "kill_switch",
                    "rule_id": None,
                    "reason": "this agent is disabled",
                }
            elif self.lockdown():
                outcome |= {
                    "decision": "deny",
                    "layer": "lockdown",
                    "rule_id": None,
                    "reason": "the gateway is in lockdown",
                }
            elif outcome["decision"] == "require_approval":
                pending = conn.execute(
                    "SELECT COUNT(*) FROM approvals WHERE agent_id = ? AND status = 'pending'", (agent.id,)
                ).fetchone()[0]
                if pending >= self.settings.max_pending_per_agent:
                    # Flooding the queue is a way to wear approvers down.
                    outcome |= {"decision": "deny", "layer": "queue_limit", "rule_id": None,
                                "reason": f"this agent already has {pending} requests waiting"}  # fmt: skip
            decision = outcome["decision"]
            conn.execute(
                "INSERT INTO sessions VALUES (?,?,?,?,?) ON CONFLICT (agent_id, external_id) DO UPDATE SET last_at = excluded.last_at",
                (session_id, agent.id, session, now, now),
            )
            row = conn.execute(
                "SELECT id FROM sessions WHERE agent_id = ? AND external_id = ?", (agent.id, session)
            ).fetchone()
            session_id = row["id"]
            conn.execute("UPDATE agents SET last_seen_at = ? WHERE id = ?", (now, agent.id))
            latency = int((time.perf_counter() - started) * 1e6)
            conn.execute(
                "INSERT INTO actions (id, agent_id, session_id, ts, tool, action_hash, args, facts, findings, "
                "decision, layer, rule_id, reason, trace, policy_version, status, latency_us) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    action_id, agent.id, session_id, now, tool, digest,
                    json.dumps(assessed["args_view"], ensure_ascii=False), json.dumps(facts, ensure_ascii=False),
                    json.dumps(assessed["findings"]), decision, outcome["layer"], outcome["rule_id"],
                    redact_text(outcome["reason"], keep=frozenset({"email"})), json.dumps(outcome["trace"]), version,
                    {"allow": "allowed", "deny": "denied", "require_approval": "pending"}[decision], latency,
                ),
            )  # fmt: skip
            if decision == "require_approval":
                approval_id = new_id("apr")
                expires_at = now + (outcome["ttl"] or self.settings.approval_ttl)
                conn.execute(
                    "INSERT INTO approvals (id, action_id, agent_id, action_hash, status, created_at, expires_at) "
                    "VALUES (?,?,?,?,'pending',?,?)",
                    (approval_id, action_id, agent.id, digest, now, expires_at),
                )
            self._taint_from_action(conn, agent, session_id, action_id, facts, decision)
            entry = self.record(
                conn, {"allow": "action.allowed", "deny": "action.denied", "require_approval": "action.held"}[decision],
                f"agent:{agent.name}", action=action_id, approval=approval_id, session=session, tool=tool,
                args=assessed["args_view"], action_hash=digest, layer=outcome["layer"], rule=outcome["rule_id"],
                reason=outcome["reason"], policy_version=version,
                signals={"label": facts["signals"]["label"], "types": facts["signals"]["sensitive"]["types"],
                         "injection": facts["signals"]["injection"]["level"]},
            )  # fmt: skip
        self.committed(entry, event="action", id=action_id, decision=decision, approval=approval_id)
        return {
            "action_id": action_id, "decision": decision, "action_hash": digest,
            "reason": outcome["reason"], "layer": outcome["layer"], "rule_id": outcome["rule_id"],
            "approval_id": approval_id, "expires_at": expires_at, "policy_version": version,
            "signals": facts["signals"], "latency_ms": round((time.perf_counter() - started) * 1000, 3),
        }  # fmt: skip

    def _taint_from_action(
        self, conn: sqlite3.Connection, agent: Agent, session_id: str, action_id: str,
        facts: dict[str, Any], decision: str,
    ) -> None:  # fmt: skip
        """An agent that sends sensitive data already holds it, even if this
        attempt was refused; the next attempt may disguise it better. A labelled
        file counts only when the read was permitted."""
        severity = facts["signals"]["sensitive"]["max_severity"]
        severity = severity if SEVERITY[severity] >= SEVERITY["high"] else "none"
        label = (
            facts["signals"]["label"]
            if decision != "deny" or not facts["destinations"]["paths"]
            else "public"
        )
        if severity == "none" and LABEL_RANK[label] < LABEL_RANK["confidential"]:
            return
        self._add_taint(
            conn,
            agent.id,
            session_id,
            action_id,
            label,
            "low",
            severity,
            facts["signals"]["sensitive"]["types"],
        )

    @staticmethod
    def _add_taint(
        conn: sqlite3.Connection, agent_id: str, session_id: str, action_id: str,
        label: str, injection: str, severity: str, types: list[str],
    ) -> None:  # fmt: skip
        conn.execute(
            "INSERT INTO taints (agent_id, session_id, action_id, ts, label, injection_level, sensitive_severity, sensitive_types) "
            "VALUES (?,?,?,?,?,?,?,?)",
            (agent_id, session_id, action_id, time.time(), label, injection, severity, json.dumps(types)),
        )

    # --- approvals ----------------------------------------------------------------------

    def decide_approval(
        self, approval_id: str, user: dict[str, Any], approve: bool, seen_hash: str, note: str
    ) -> dict[str, Any]:
        """`seen_hash` is the hash of the action the approver had on screen."""
        self.expire_due()
        now = time.time()
        with self.db.tx() as conn:
            row = conn.execute(
                "SELECT p.*, a.owner_id, a.name AS agent_name, x.tool FROM approvals p "
                "JOIN agents a ON a.id = p.agent_id JOIN actions x ON x.id = p.action_id WHERE p.id = ?",
                (approval_id,),
            ).fetchone()
            if row is None:
                raise GatewayError(404, "not_found", "no such approval request")
            if self.settings.four_eyes and row["owner_id"] == user["id"]:
                raise GatewayError(403, "four_eyes", "the owner of an agent cannot approve its actions")
            if seen_hash != row["action_hash"]:
                raise GatewayError(
                    409, "hash_mismatch", "this is not the action you reviewed; reload the request"
                )
            status = "approved" if approve else "rejected"
            expires = now + CLAIM_WINDOW if approve else row["expires_at"]
            changed = conn.execute(
                "UPDATE approvals SET status = ?, decided_by = ?, decided_at = ?, note = ?, expires_at = ? "
                "WHERE id = ? AND status = 'pending' AND expires_at > ?",
                (status, user["username"], now, note, expires, approval_id, now),
            ).rowcount
            if changed != 1:
                raise GatewayError(409, "not_pending", f"this request is already {row['status']}")
            conn.execute("UPDATE actions SET status = ? WHERE id = ?", (status, row["action_id"]))
            entry = self.record(
                conn, f"approval.{status}", f"user:{user['username']}", approval=approval_id,
                action=row["action_id"], action_hash=row["action_hash"], tool=row["tool"],
                agent=row["agent_name"], note=note,
            )  # fmt: skip
        self.committed(entry, event="approval", id=approval_id, status=status)
        return {"id": approval_id, "status": status, "expires_at": expires}

    def expire_due(self) -> int:
        """Anything not decided or not used in time is closed as refused."""
        now = time.time()
        if not self.db.one(
            "SELECT 1 AS x FROM approvals WHERE status IN ('pending','approved') AND expires_at <= ? LIMIT 1",
            now,
        ):
            return 0
        entries = []
        with self.db.tx() as conn:
            due = conn.execute(
                "SELECT id, action_id, status FROM approvals WHERE status IN ('pending','approved') AND expires_at <= ?",
                (now,),
            ).fetchall()
            for row in due:
                conn.execute("UPDATE approvals SET status = 'expired' WHERE id = ?", (row["id"],))
                conn.execute("UPDATE actions SET status = 'expired' WHERE id = ?", (row["action_id"],))
                entries.append(
                    self.record(
                        conn,
                        "approval.expired",
                        "system",
                        approval=row["id"],
                        action=row["action_id"],
                        was=row["status"],
                    )
                )
        self.committed(*entries, event="approval", status="expired")
        return len(entries)

    def approval_for_agent(self, agent: Agent, approval_id: str) -> dict[str, Any]:
        self.expire_due()
        row = self.db.one(
            "SELECT id, action_id, status, expires_at, note, action_hash FROM approvals WHERE id = ? AND agent_id = ?",
            approval_id, agent.id,
        )  # fmt: skip
        if row is None:
            raise GatewayError(404, "not_found", "no such approval request")
        return row

    def cancel(self, agent: Agent, action_id: str) -> dict[str, Any]:
        with self.db.tx() as conn:
            changed = conn.execute(
                "UPDATE approvals SET status = 'cancelled' WHERE action_id = ? AND agent_id = ? AND status IN ('pending','approved')",
                (action_id, agent.id),
            ).rowcount
            if not changed:
                raise GatewayError(409, "not_pending", "nothing to cancel")
            conn.execute("UPDATE actions SET status = 'cancelled' WHERE id = ?", (action_id,))
            entry = self.record(conn, "approval.cancelled", f"agent:{agent.name}", action=action_id)
        self.committed(entry, event="approval", status="cancelled")
        return {"status": "cancelled"}

    def claim(
        self, agent: Agent, action_id: str, tool: str, args: dict[str, Any], session: str
    ) -> dict[str, Any]:
        """Spend an approval. Succeeds at most once, and only for the exact action."""
        self.check_names(tool, args, session)
        self.expire_due()
        row = self.db.one("SELECT * FROM approvals WHERE action_id = ? AND agent_id = ?", action_id, agent.id)
        if row is None:
            raise GatewayError(404, "not_found", "no approval request for this action")
        refusal: tuple[str, str] | None = None
        if action_hash(agent.id, session, tool, args) != row["action_hash"]:
            refusal = ("hash_mismatch", "the action is not the one that was approved; request a new approval")
        elif row["status"] == "approved":
            # The world may have changed while a person was deciding.
            _, policy = self.active_policy()
            stored = self.db.one("SELECT session_id FROM actions WHERE id = ?", action_id)
            assert stored is not None
            again = self.decide(self.assess(agent, tool, args, stored["session_id"])["live_facts"], policy)
            if again["decision"] == "deny":
                refusal = ("now_denied", f"no longer permitted: {again['reason']}")
        now = time.time()
        with self.db.tx() as conn:
            if refusal is None:
                state = conn.execute("SELECT status FROM agents WHERE id = ?", (agent.id,)).fetchone()
                if state is None or state["status"] != "active":
                    refusal = ("agent_disabled", "this agent is disabled")
                elif self.lockdown():
                    refusal = ("lockdown", "the gateway is in lockdown")
            if refusal is None:
                spent = conn.execute(
                    "UPDATE approvals SET status = 'consumed', consumed_at = ? "
                    "WHERE id = ? AND status = 'approved' AND expires_at > ?",
                    (now, row["id"], now),
                ).rowcount
                if spent != 1:
                    current = conn.execute(
                        "SELECT status FROM approvals WHERE id = ?", (row["id"],)
                    ).fetchone()["status"]
                    refusal = ("not_approved", f"this approval is {current}")
            if refusal:
                entry = self.record(conn, "claim.refused", f"agent:{agent.name}", action=action_id, tool=tool,
                                    code=refusal[0], reason=refusal[1])  # fmt: skip
            else:
                conn.execute("UPDATE actions SET status = 'executing' WHERE id = ?", (action_id,))
                entry = self.record(conn, "action.claimed", f"agent:{agent.name}", action=action_id, tool=tool,
                                    approval=row["id"], action_hash=row["action_hash"])  # fmt: skip
        self.committed(entry, event="action", id=action_id)
        if refusal:
            raise GatewayError(409, *refusal)
        return {"action_id": action_id, "status": "executing", "action_hash": row["action_hash"]}

    # --- results -------------------------------------------------------------------------

    def report_result(self, agent: Agent, action_id: str, ok: bool, output: Any) -> dict[str, Any]:
        """Scan what a tool returned and remember it against the agent."""
        action = self.db.one("SELECT * FROM actions WHERE id = ? AND agent_id = ?", action_id, agent.id)
        if action is None:
            raise GatewayError(404, "not_found", "no such action")
        report = scan_tree(output)
        injection = self.detector.analyse_many(list(leaves(output)))
        level = level_for(injection.score)
        excerpt = output if isinstance(output, str) else json.dumps(output, ensure_ascii=False)
        excerpt = redact_text(excerpt)
        summary = {
            "ok": ok, "label": report.label, "types": report.types, "severity": report.max_severity,
            "injection": {"score": injection.score, "level": level, "rules": injection.rules},
            "excerpt": excerpt[:600], "truncated": len(excerpt) > 600,
        }  # fmt: skip
        with self.db.tx() as conn:
            changed = conn.execute(
                "UPDATE actions SET result = ?, status = ? WHERE id = ? AND status IN ('allowed','executing') AND result IS NULL",
                (json.dumps(summary, ensure_ascii=False), "completed" if ok else "failed", action_id),
            ).rowcount
            if changed != 1:
                raise GatewayError(
                    409, "not_running", f"cannot report a result: action is {action['status']}"
                )
            if (
                level != "low"
                or report.label != "public"
                or SEVERITY[report.max_severity] >= SEVERITY["high"]
            ):
                self._add_taint(conn, agent.id, action["session_id"], action_id, report.label, level,
                                report.max_severity, report.types)  # fmt: skip
            entry = self.record(conn, "action.result", f"agent:{agent.name}", action=action_id, tool=action["tool"], ok=ok,
                                label=report.label, types=report.types, injection=level)  # fmt: skip
        self.committed(entry, event="action", id=action_id)
        return {
            "label": report.label, "sensitive_types": report.types,
            "injection": summary["injection"], "session": self.taint(agent.id, action["session_id"]),
        }  # fmt: skip

    # --- replay and dry run ------------------------------------------------------------------

    def dry_run(self, agent: Agent, tool: str, args: dict[str, Any], policy: Policy) -> dict[str, Any]:
        self.check_names(tool, args, "dry-run")
        assessed = self.assess(agent, tool, args, None)
        out = self.decide(assessed["live_facts"], policy)
        return out | {
            "facts": assessed["facts"],
            "findings": assessed["findings"],
            "args": assessed["args_view"],
        }

    def replay(self, actions: list[dict[str, Any]], candidate: Policy) -> dict[str, Any]:
        """Re-decide recorded actions under another policy.

        Stored facts are redacted. To avoid trusting a comparison that redaction
        has skewed, the original policy version is re-run on the same facts; a
        step whose original decision cannot be reproduced is marked unfaithful.
        """
        originals: dict[int, Policy] = {}
        steps = []
        for action in actions:
            facts = json.loads(action["facts"])
            version = action["policy_version"]
            if version not in originals:
                originals[version] = self.policy_version(version)
            baseline = self.decide(facts, originals[version], use_opa=False)
            fixed = action["layer"] in {"kill_switch", "lockdown", "rate_limit", "queue_limit", "opa"}
            after = self.decide(facts, candidate, use_opa=False)
            faithful = fixed or (baseline["decision"], baseline["rule_id"]) == (
                action["decision"],
                action["rule_id"],
            )
            decision = action["decision"] if fixed else after["decision"]
            steps.append({
                "id": action["id"], "ts": action["ts"], "tool": action["tool"],
                "before": {"decision": action["decision"], "rule_id": action["rule_id"], "layer": action["layer"], "reason": action["reason"]},
                "after": {"decision": decision,
                          "rule_id": action["rule_id"] if fixed else after["rule_id"],
                          "layer": action["layer"] if fixed else after["layer"],
                          "reason": action["reason"] if fixed else after["reason"], "trace": after["trace"]},
                "changed": decision != action["decision"], "faithful": faithful, "fixed": fixed,
            })  # fmt: skip
        return {
            "steps": steps,
            "changed": sum(s["changed"] for s in steps),
            "unfaithful": sum(not s["faithful"] for s in steps),
        }
