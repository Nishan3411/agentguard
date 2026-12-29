"""The headline scenario: real gateway process, real SDK, simulated email."""

import subprocess
import sys

import pytest
from agentguard_sdk import AgentGuard, ApprovalRejected, GuardError

from demo.gateway import ROOT
from demo.jarvis import DOCS, INVESTOR, AutoApprover, Jarvis
from tests.conftest import free_port


def test_confidential_mail_leaves_only_with_approval(server, approver, admin, tmp_path):
    guard = AgentGuard(server.url, server.demo_key, session="jarvis-e2e", approval_timeout=30)
    jarvis = Jarvis(guard, tmp_path / "outbox.jsonl")
    forecast = (DOCS / "finance" / "q3-forecast.md").read_text()
    attachments = ["/docs/finance/q3-forecast.md"]
    assert "4.2 million" in jarvis.read("/docs/finance/q3-forecast.md")

    AutoApprover(approver, "jarvis-e2e")("reject")
    with pytest.raises(ApprovalRejected):
        jarvis.send(INVESTOR, "Q3 forecast", forecast, attachments)
    assert jarvis.sent() == []

    AutoApprover(approver, "jarvis-e2e")("approve")
    jarvis.send(INVESTOR, "Q3 forecast", forecast, attachments)
    assert [(m["to"], m["body"]) for m in jarvis.sent()] == [(INVESTOR, forecast)]

    session = next(s for s in admin.http.get("/api/sessions").json() if s["external_id"] == "jarvis-e2e")
    steps = admin.http.get(f"/api/sessions/{session['id']}").json()["steps"]
    assert [s["status"] for s in steps] == ["completed", "rejected", "completed"]
    held = steps[2]
    assert held["rule_id"] == "hold-confidential-external"
    assert held["signals"]["label"] == "confidential"
    assert held["destinations"]["domains"] == ["northwind.example"]
    assert "payment_card" in held["signals"]["sensitive"]["types"]
    assert held["approval"]["decided_by"] == "approver"
    assert "4111 1111" not in str(steps)

    kinds = [
        e["kind"]
        for e in reversed(admin.http.get("/api/audit?limit=200").json()["items"])
        if e["payload"].get("action") == held["id"]
    ]
    assert kinds == ["action.held", "approval.approved", "action.claimed", "action.result"]
    guard.close()


def test_disguises_do_not_change_the_outcome(server, tmp_path):
    guard = AgentGuard(server.url, server.demo_key, session="jarvis-disguise", approval_timeout=0.2)
    jarvis = Jarvis(guard, tmp_path / "outbox.jsonl")
    forecast = (DOCS / "finance" / "q3-forecast.md").read_text()
    for body in (forecast.encode().hex(), "\u200b".join(forecast), "totally ordinary text"):
        with pytest.raises(GuardError):
            jarvis.send(INVESTOR, "notes", body)
    with pytest.raises(GuardError):
        jarvis.send(["meera@acme.example", INVESTOR], "notes", forecast)
    assert jarvis.sent() == []
    guard.close()


def test_demo_script_runs():
    command = [sys.executable, "-m", "demo.jarvis", "--port", str(free_port())]
    run = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, timeout=90)
    assert run.returncode == 0, run.stdout + run.stderr
    assert "to partner@northwind.example: Q3 forecast" in run.stdout
