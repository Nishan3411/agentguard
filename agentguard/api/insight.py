"""/api: read-only views the dashboard needs beyond single records.

Nothing here records, holds or changes anything.
"""

from __future__ import annotations

import json
import time
from collections import Counter, defaultdict
from typing import Any

from fastapi import APIRouter
from pydantic import Field

from ..canonical import MalformedRequest, validate_tree
from ..detect.injection import RULES
from ..detect.sensitive import DETECTORS, redact_text, scan_tree
from ..engine import CLAIM_WINDOW, GatewayError
from ..policy import Policy, rule_lines
from .common import Gw, Viewer
from .console import Body

router = APIRouter(prefix="/api")

MAX_ROWS = 5_000
MAX_POINTS = 1_000
DECISIONS = ("allow", "require_approval", "deny")


def _split() -> dict[str, int]:
    return dict.fromkeys(DECISIONS, 0)


@router.get("/analytics")
def analytics(user: Viewer, gw: Gw, hours: int = 24) -> dict[str, Any]:
    """Counts over the most recent actions in a window, and one point per action."""
    gw.expire_due()
    hours = max(1, min(hours, 720))
    now = time.time()
    rows = gw.db.all(
        "SELECT x.id, x.ts, x.tool, x.decision, x.layer, x.rule_id, x.reason, x.status, x.facts, x.findings, "
        "a.name AS agent FROM actions x JOIN agents a ON a.id = x.agent_id WHERE x.ts >= ? "
        "ORDER BY x.seq DESC LIMIT ?", now - hours * 3600, MAX_ROWS + 1)  # fmt: skip
    truncated, rows = len(rows) > MAX_ROWS, rows[:MAX_ROWS]
    agents: dict[str, dict[str, int]] = defaultdict(_split)
    tools: dict[str, dict[str, Any]] = {}
    types: dict[str, dict[str, Any]] = {}
    rules: dict[tuple[str, str | None, str], dict[str, Any]] = {}
    labels: dict[str, dict[str, int]] = defaultdict(_split)
    levels: dict[str, dict[str, int]] = defaultdict(_split)
    marks: Counter[str] = Counter()
    points: list[dict[str, Any]] = []
    for row in rows:
        facts = json.loads(row["facts"])
        signals, decision = facts["signals"], row["decision"]
        agents[row["agent"]][decision] += 1
        tool = tools.setdefault(row["tool"], {**_split(), "last_at": row["ts"], "agents": set()})
        tool[decision] += 1
        tool["agents"].add(row["agent"])
        for kind, severity in {(f["type"], f["severity"]) for f in json.loads(row["findings"])}:
            types.setdefault(kind, {**_split(), "severity": severity})[decision] += 1
        labels[signals["label"]][decision] += 1
        levels[signals["injection"]["level"]][decision] += 1
        marks.update(signals["obfuscation"])
        key = (row["layer"], row["rule_id"], decision)
        rules.setdefault(key, {"n": 0, "reason": row["reason"]})["n"] += 1
        if len(points) < MAX_POINTS:
            points.append({
                "id": row["id"], "ts": row["ts"], "tool": row["tool"], "agent": row["agent"], "decision": decision,
                "status": row["status"], "layer": row["layer"], "rule_id": row["rule_id"],
                "score": round(signals["injection"]["score"], 3),
            })  # fmt: skip
    closed = gw.db.all(
        "SELECT status, decided_by, decided_at - created_at AS seconds FROM approvals WHERE created_at >= ?",
        now - hours * 3600)  # fmt: skip
    waits = sorted(r["seconds"] for r in closed if r["seconds"] is not None)
    people: dict[str, dict[str, int]] = defaultdict(lambda: {"approved": 0, "rejected": 0})
    for r in closed:
        if r["decided_by"]:
            people[r["decided_by"]]["rejected" if r["status"] == "rejected" else "approved"] += 1
    return {
        "hours": hours, "until": now, "total": len(rows), "truncated": truncated, "points": points,
        "agents": [{"name": k, **v} for k, v in sorted(agents.items())],
        "tools": [{"tool": k, **v, "agents": sorted(v["agents"])} for k, v in sorted(tools.items())],
        "types": [{"type": k, **v} for k, v in sorted(types.items())],
        "rules": sorted(
            ({"layer": k[0], "rule_id": k[1], "decision": k[2], **v} for k, v in rules.items()),
            key=lambda r: -r["n"],
        ),
        "labels": labels, "injection": levels, "obfuscation": dict(marks),
        "approvals": {
            "status": Counter(r["status"] for r in closed),
            "people": [{"name": k, **v} for k, v in sorted(people.items())],
            "median_seconds": waits[len(waits) // 2] if waits else None,
            "slowest_seconds": waits[-1] if waits else None,
        },
    }  # fmt: skip


@router.get("/settings")
def settings(user: Viewer, gw: Gw) -> dict[str, Any]:
    """The limits and detectors in force. Addresses, tokens and file paths stay out."""
    s = gw.settings
    model = gw.detector.model
    return {
        "limits": {
            "approval_ttl": s.approval_ttl, "claim_window": CLAIM_WINDOW, "max_pending_per_agent": s.max_pending_per_agent,
            "taint_window": s.taint_window, "session_hours": s.session_hours, "max_body": s.max_body,
            "four_eyes": s.four_eyes, "secure_cookies": s.secure_cookies,
        },
        "detectors": [{"type": d.type, "severity": d.severity, "checked": d.check is not None} for d in DETECTORS],
        "injection_rules": [{"id": r.id, "weight": r.weight} for r in RULES],
        "classifier": model.meta if model else None,
        "forwarder": gw.forwarder.status() if gw.forwarder else None,
        "opa": gw.opa is not None,
    }  # fmt: skip


class Text(Body):
    text: str = Field(max_length=50_000)


@router.post("/scan")
def scan(body: Text, user: Viewer, gw: Gw) -> dict[str, Any]:
    """What the detectors see in a text. It is not stored."""
    try:
        validate_tree(body.text)
    except MalformedRequest as exc:
        raise GatewayError(400, "malformed", str(exc)) from exc
    report = scan_tree({"text": body.text})
    injection = gw.detector.analyse(body.text)
    return {
        "masked": redact_text(body.text), "label": report.label, "findings": report.findings,
        "obfuscation": report.obfuscation,
        "injection": {"score": injection.score, "level": injection.level, "rules": injection.rules,
                      "classifier": injection.classifier},
    }  # fmt: skip


class Source(Body):
    source: str = Field(max_length=256 * 1024)


@router.post("/policy-parse")
def policy_parse(body: Source, user: Viewer) -> dict[str, Any]:
    """A policy file as data, with the lines each rule occupies, so an editor can
    replace one rule and leave the rest of the file, comments included, alone."""
    policy = Policy.parse(body.source)
    lines = rule_lines(body.source)
    return {
        "name": policy.name, "vars": policy.variables,
        "rules": [
            {"id": r.id, "effect": r.effect, "tools": r.tools, "agents": r.agents, "tags": r.tags, "when": r.when,
             "reason": r.reason, "approval_ttl": r.ttl, "lines": lines[i] if lines else None}
            for i, r in enumerate(policy.rules)
        ],
    }  # fmt: skip
