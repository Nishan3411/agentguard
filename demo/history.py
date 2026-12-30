"""Fill a NEW data directory with a week of demo history.

    AGENTGUARD_DATA_DIR=.agentguard-demo python -m demo.history
    AGENTGUARD_DATA_DIR=.agentguard-demo python -m agentguard serve

Every decision is made by the real gateway code. Only the clock is moved, so the
week is there at once, and the people who approve are part of the script. The
audit log starts with an entry that says so. The same seed gives the same week,
apart from random ids and keys.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import random
import secrets
import sys
import time
from typing import Any

from agentguard import seed
from agentguard.api.common import load_agent
from agentguard.app import build_gateway
from agentguard.config import Settings
from agentguard.engine import Gateway, GatewayError
from agentguard.permissions import GrantSpec
from agentguard.secrets import write_private

from .office import AGENTS, Step, pick

DAYS = 7
TICKETS_RULE = """
  # The support desk needs its ticket system. Nobody else gets it.
  - id: allow-tickets
    effect: allow
    tools: "tickets.*"
    tags: [support]
    reason: The support desk works on tickets
"""


class Clock:
    """Stands in for time.time() while history is written."""

    def __init__(self, start: float) -> None:
        self.now = start

    def __call__(self) -> float:
        return self.now


def play(gw: Gateway, clock: Clock, agent_id: str, session: str, steps: list[Step], person: dict[str, Any],
         r: random.Random, leave_open: bool = False) -> None:  # fmt: skip
    for step in steps:
        agent = load_agent(gw, agent_id)
        clock.now += r.uniform(2, 25)
        out = gw.evaluate(agent, step.tool, step.args, session)
        if out["decision"] == "deny":
            continue
        if out["decision"] == "require_approval":
            if leave_open:
                return
            if step.verdict == "silence":
                clock.now += 3700
                gw.expire_due()
                continue
            clock.now += r.uniform(8, 240)
            gw.decide_approval(
                out["approval_id"], person, step.verdict == "approve", out["action_hash"], step.note
            )
            if step.verdict != "approve":
                continue
            clock.now += r.uniform(0.2, 2)
            try:
                gw.claim(agent, out["action_id"], step.tool, step.args, session)
            except GatewayError:
                continue
        clock.now += r.uniform(0.1, 1.5)
        gw.report_result(agent, out["action_id"], True, step.output)


def write(settings: Settings, days: int = DAYS) -> tuple[Gateway, dict[str, str]]:
    r, real = random.Random(20261230), time.time
    end = real()
    clock = Clock(end - days * 86_400)
    time.time = clock  # type: ignore[assignment]
    try:
        gw = build_gateway(settings)
        with gw.db.tx() as conn:
            entry = gw.record(
                conn,
                "demo.history",
                "system",
                note="Demo data. What follows was written at once with a moved clock.",
            )
        gw.committed(entry)
        shown = seed.first_run(gw, demo=True)
        admin = gw.db.one("SELECT id, username FROM users WHERE username = 'admin'")
        approver = gw.db.one("SELECT id, username FROM users WHERE username = 'approver'")
        assert admin
        assert approver
        jarvis = gw.db.one("SELECT id FROM agents WHERE name = 'jarvis'")
        assert jarvis
        ids = {"jarvis": jarvis["id"]}
        keys = {"jarvis": (settings.data_dir / "demo-agent.key").read_text().strip()}
        for name, (about, tags, grants) in AGENTS.items():
            ids[name], keys[name] = seed.create_agent(gw, name, about, tags, admin["id"], "user:admin")
            for spec in grants:
                seed.set_grant(gw, ids[name], GrantSpec.model_validate(spec), "user:admin")
        write_private(settings.data_dir / "demo-agents.json", json.dumps(keys).encode())

        base = seed.DEFAULT_POLICY.read_text(encoding="utf-8")
        hour = base.replace("approval_ttl: 300", "approval_ttl: 3600").replace(
            "approval_ttl: 600", "approval_ttl: 3600"
        )
        changes = [
            (2, hour, "Give approvers an hour to answer"),
            (6, hour + TICKETS_RULE, "Let the support desk use its ticket system"),
        ]
        number = 0
        start = clock.now
        for day in range(days + 1):
            date = dt.datetime.fromtimestamp(start + day * 86_400).replace(hour=0, minute=0, second=0)
            busy = 17 if date.weekday() < 5 else 5
            opening = date.timestamp() + 8 * 3600
            for i in range(busy):
                at = opening + (i + r.random()) * 10 * 3600 / busy
                if at < start or at > end - 2 * 3600:
                    continue
                number += 1
                clock.now = max(clock.now + 60, at)
                if changes and number > changes[0][0]:
                    _, source, note = changes.pop(0)
                    seed.add_policy(gw, source, note, "user:admin", True)
                agent, session, steps = pick(r, number)
                play(gw, clock, ids[agent], session, steps, approver, r)
        # The last hours, whatever time of day it is now, ending in open requests.
        for back in (100, 80, 62, 47, 35, 24):
            number += 1
            clock.now = max(clock.now + 20, end - back * 60)
            agent, session, steps = pick(r, number)
            play(gw, clock, ids[agent], session, steps, approver, r)
        from .office import bill, forecast, refund

        for back, agent, script in (
            (9, "finance-clerk", bill),
            (6, "jarvis", forecast),
            (3, "support-desk", refund),
        ):
            number += 1
            clock.now = max(clock.now + 5, end - back * 60)
            play(
                gw,
                clock,
                ids[agent],
                f"open-{number:03}",
                script(random.Random(1)),
                approver,
                r,
                leave_open=True,
            )
        return gw, shown
    finally:
        time.time = real


def main() -> int:
    settings = Settings.from_env()
    if settings.db_path.exists():
        print(
            f"{settings.data_dir} already holds a database. Choose another AGENTGUARD_DATA_DIR.",
            file=sys.stderr,
        )
        return 1
    settings.data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    if not settings.model_path.exists():
        from agentguard.train import train

        train(settings.model_path)
    os.environ.setdefault("AGENTGUARD_ADMIN_PASSWORD", (admin := secrets.token_urlsafe(12)))
    gw, shown = write(settings)
    count = gw.db.one("SELECT COUNT(*) AS n FROM actions")
    ok = gw.audit.verify()
    gw.db.close()
    assert count
    print(
        f"{count['n']} actions over {DAYS} days in {settings.data_dir}; audit log {'intact' if ok.ok else ok.error}"
    )
    print("\nAccounts. These passwords are shown once:")
    if os.environ["AGENTGUARD_ADMIN_PASSWORD"] == admin:
        shown = {"admin": admin, **shown}
    for name, password in shown.items():
        print(f"  {name:<10} {password}")
    return 0 if ok.ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
