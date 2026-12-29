"""First-run setup: accounts, default policy, and optional demo data."""

from __future__ import annotations

import json
import os
import secrets
import time
from pathlib import Path
from typing import Any

from .engine import Gateway, new_id
from .permissions import GrantSpec
from .policy import Policy
from .secrets import hash_password, new_agent_key, write_private

DEFAULT_POLICY = Path(__file__).resolve().parent.parent / "policies" / "default.yaml"

DEMO_AGENT = "jarvis"
DEMO_GRANTS: list[dict[str, Any]] = [
    {
        "tool": "email.send",
        "args": {
            "to": {"type": "email", "allowed_domains": ["*"], "max_items": 5},
            "subject": {"type": "string", "max_length": 200},
            "body": {"type": "string", "max_length": 50_000, "multiline": True},
            "attachments": {"type": "path", "allowed_paths": ["/docs"], "required": False, "max_items": 10},
        },
        "rate_per_minute": 60,
    },
    {
        "tool": "files.read",
        "args": {"path": {"type": "path", "allowed_paths": ["/docs"], "denied_paths": ["/docs/hr"]}},
    },
    {
        "tool": "web.fetch",
        "args": {"url": {"type": "url", "allowed_domains": ["*.wikipedia.org", "docs.python.org"]}},
    },
    {
        "tool": "files.delete",
        "args": {"path": {"type": "path", "allowed_paths": ["/docs/drafts"]}},
    },
]
DEMO_LABELS = {"/docs/finance": "confidential", "/docs/board": "restricted", "/docs/handbook": "internal"}


def create_user(gw: Gateway, username: str, password: str, role: str, actor: str) -> str:
    user_id = new_id("usr")
    with gw.db.tx() as conn:
        conn.execute(
            "INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?,?,?,?,?)",
            (user_id, username, hash_password(password), role, time.time()),
        )
        entry = gw.record(conn, "user.created", actor, username=username, role=role)
    gw.committed(entry)
    return user_id


def add_policy(gw: Gateway, source: str, note: str, actor: str, activate: bool) -> int:
    policy = Policy.parse(source)
    with gw.db.tx() as conn:
        version = conn.execute(
            "INSERT INTO policy_versions (sha256, source, note, created_by, created_at) VALUES (?,?,?,?,?)",
            (policy.sha256, source, note, actor, time.time()),
        ).lastrowid
        assert version is not None
        entries = [gw.record(conn, "policy.created", actor, version=version, sha256=policy.sha256, note=note)]
        if activate:
            entries.append(_activate(gw, conn, version, actor))
    gw.committed(*entries, event="policy", version=version)
    return version


def activate_policy(gw: Gateway, version: int, actor: str) -> None:
    gw.policy_version(version)  # must exist and still parse
    with gw.db.tx() as conn:
        entry = _activate(gw, conn, version, actor)
    gw.committed(entry, event="policy", version=version)


def _activate(gw: Gateway, conn: Any, version: int, actor: str) -> dict[str, Any]:
    conn.execute("UPDATE policy_versions SET active = 0 WHERE active = 1")
    conn.execute("UPDATE policy_versions SET active = 1 WHERE id = ?", (version,))
    return gw.record(conn, "policy.activated", actor, version=version)


def create_agent(
    gw: Gateway, name: str, description: str, tags: list[str], owner_id: str, actor: str
) -> tuple[str, str]:
    agent_id = new_id("agt")
    key_id, key, digest = new_agent_key()
    now = time.time()
    with gw.db.tx() as conn:
        conn.execute(
            "INSERT INTO agents (id, name, description, tags, owner_id, status, created_at) VALUES (?,?,?,?,?,'active',?)",
            (agent_id, name, description, json.dumps(tags), owner_id, now),
        )
        conn.execute("INSERT INTO agent_keys VALUES (?,?,?,?,NULL)", (key_id, agent_id, digest, now))
        entry = gw.record(conn, "agent.created", actor, agent=name, agent_id=agent_id, key_id=key_id)
    gw.committed(entry, event="agents")
    return agent_id, key


def set_grant(gw: Gateway, agent_id: str, spec: GrantSpec, actor: str) -> None:
    body = spec.model_dump_json(exclude_none=True)
    with gw.db.tx() as conn:
        conn.execute(
            "INSERT INTO grants VALUES (?,?,?,?,?) ON CONFLICT (agent_id, tool) DO UPDATE SET spec = excluded.spec",
            (new_id("gnt"), agent_id, spec.tool, body, time.time()),
        )
        entry = gw.record(conn, "grant.set", actor, agent_id=agent_id, tool=spec.tool, spec=json.loads(body))
    gw.committed(entry, event="agents")


def first_run(gw: Gateway, demo: bool) -> dict[str, str]:
    """Create what is missing. Returns credentials that must be shown once."""
    shown: dict[str, str] = {}
    if gw.db.one("SELECT 1 AS x FROM policy_versions LIMIT 1") is None:
        path = gw.settings.policy_file or DEFAULT_POLICY
        add_policy(gw, path.read_text(encoding="utf-8"), f"Initial policy ({path.name})", "system", True)
    if gw.db.one("SELECT 1 AS x FROM users LIMIT 1") is None:
        password = os.environ.get("AGENTGUARD_ADMIN_PASSWORD") or ""
        if password and len(password) < 12:
            raise SystemExit("AGENTGUARD_ADMIN_PASSWORD must be at least 12 characters")
        if not password:
            password = secrets.token_urlsafe(12)
            shown["admin"] = password
        create_user(gw, "admin", password, "admin", "system")
    if demo and gw.db.one("SELECT 1 AS x FROM agents WHERE name = ?", DEMO_AGENT) is None:
        shown |= _seed_demo(gw)
    return shown


def _seed_demo(gw: Gateway) -> dict[str, str]:
    shown = {}
    for name, role in (("approver", "approver"), ("viewer", "viewer")):
        if gw.db.one("SELECT 1 AS x FROM users WHERE username = ?", name) is None:
            shown[name] = secrets.token_urlsafe(12)
            create_user(gw, name, shown[name], role, "system")
    owner = gw.db.one("SELECT id FROM users WHERE role = 'admin' ORDER BY created_at LIMIT 1")
    assert owner is not None
    agent_id, key = create_agent(
        gw, DEMO_AGENT, "Demo data: a personal assistant that reads documents and sends mail",
        ["assistant", "demo"], owner["id"], "system",
    )  # fmt: skip
    for spec in DEMO_GRANTS:
        set_grant(gw, agent_id, GrantSpec.model_validate(spec), "system")
    with gw.db.tx() as conn:
        for prefix, label in DEMO_LABELS.items():
            conn.execute("INSERT OR REPLACE INTO resource_labels VALUES (?,?)", (prefix, label))
        entry = gw.record(conn, "labels.set", "system", labels=DEMO_LABELS)
    gw.committed(entry)
    # The demo script reads its key from here; the database only has the digest.
    target = gw.settings.data_dir / "demo-agent.key"
    target.unlink(missing_ok=True)
    write_private(target, key.encode())
    return shown
