"""The Python SDK against a real server."""

import asyncio
import threading
import time

import pytest
from agentguard_sdk import (
    ActionDenied,
    AgentGuard,
    ApprovalExpired,
    ApprovalRejected,
    GatewayUnavailable,
    GuardError,
    ResultNotReported,
)

from tests.conftest import EMAIL_GRANT, FakeServer, free_port

OUT = "partner@northwind.example"


@pytest.fixture
def setup(server, new_agent):
    agent = new_agent(
        EMAIL_GRANT, {"tool": "files.read", "args": {"path": {"type": "path", "allowed_paths": ["/docs"]}}}
    )
    guard = AgentGuard(server.url, agent.key, session="sdk")
    calls = []

    @guard.tool("email.send")
    def send(to, body, subject=None):
        calls.append((to, body, subject))
        return "sent"

    yield guard, send, calls
    guard.close()


def answer(approver, verdict, agent_session="sdk", before=None):
    def run():
        for _ in range(200):
            for p in approver.pending():
                if (p["session"] == agent_session and p["agent"].startswith("sdk-")) or p[
                    "session"
                ] == agent_session:
                    if before:
                        before()
                    approver.decide(p, verdict, "because")
                    return
            time.sleep(0.05)

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    return thread


def test_allowed_call_runs_and_is_reported(setup):
    _, send, calls = setup
    assert send(OUT, "hello") == "sent"
    assert calls == [(OUT, "hello", None)]


def test_denied_call_does_not_run(setup):
    _, send, calls = setup
    with pytest.raises(ActionDenied, match="one bare") as error:
        send("a@x.example,b@x.example", "hello")
    assert error.value.decision.layer == "grant"
    assert calls == []


def test_waits_for_approval_then_runs(setup, approver):
    _, send, calls = setup
    answer(approver, "approve")
    assert send(OUT, "CONFIDENTIAL plan") == "sent"
    assert len(calls) == 1


def test_rejection_carries_the_note(setup, approver):
    _, send, calls = setup
    answer(approver, "reject")
    with pytest.raises(ApprovalRejected, match="because"):
        send(OUT, "CONFIDENTIAL plan")
    assert calls == []


def test_arguments_changed_while_waiting_do_not_reach_the_tool(setup, approver):
    _, send, calls = setup
    recipients = [OUT]
    answer(approver, "approve", before=lambda: recipients.append("eve@evil.example"))
    send(recipients, "CONFIDENTIAL plan")
    assert recipients == [OUT, "eve@evil.example"]
    assert calls[0][0] == [OUT]


def test_local_timeout_withdraws_the_request(server, new_agent, approver):
    agent = new_agent(EMAIL_GRANT)
    guard = AgentGuard(server.url, agent.key, session="impatient", approval_timeout=0.3)
    with guard, pytest.raises(ApprovalExpired):
        guard.authorize("email.send", {"to": OUT, "body": "CONFIDENTIAL"})
    assert [p for p in approver.pending() if p["session"] == "impatient"] == []


def test_async_functions(setup, approver):
    guard, _, _ = setup

    @guard.tool("email.send")
    async def send(to: str, body: str) -> str:
        await asyncio.sleep(0)
        return "async sent"

    answer(approver, "approve")

    async def both():
        return await asyncio.gather(send(OUT, "CONFIDENTIAL one"), send("meera@acme.example", "hi"))

    assert asyncio.run(both()) == ["async sent", "async sent"]


def test_unreachable_gateway_fails_closed():
    guard = AgentGuard(f"http://127.0.0.1:{free_port()}", "ag_x", timeout=1)
    ran = []

    @guard.tool("email.send")
    def send(to):
        ran.append(to)

    with pytest.raises(GatewayUnavailable):
        send(OUT)
    assert ran == []


@pytest.mark.parametrize(
    ("status", "body"),
    [
        (200, b"{}"),
        (200, b"not json"),
        (200, b'{"decision":"ALLOW","action_id":"x"}'),
        (200, b"[]"),
        (502, b"{}"),
        (302, b""),
    ],
)
def test_strange_answers_fail_closed(status, body):
    from http.server import BaseHTTPRequestHandler

    class Odd(BaseHTTPRequestHandler):
        def do_POST(self):
            self.send_response(status)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    odd = FakeServer(("127.0.0.1", 0), Odd)
    threading.Thread(target=odd.serve_forever, daemon=True).start()
    guard = AgentGuard(f"http://127.0.0.1:{odd.server_port}", "ag_x")
    with pytest.raises(GuardError):
        guard.authorize("email.send", {})
    odd.shutdown()
    odd.server_close()


def test_wrong_key_fails_closed(server):
    with pytest.raises(ActionDenied, match="API key"):
        AgentGuard(server.url, "ag_wrong").authorize("email.send", {})


def test_values_that_are_not_json_are_refused(setup):
    _, send, calls = setup
    for bad in (object(), float("nan"), b"bytes", {1, 2}):
        with pytest.raises(GuardError, match="plain JSON"):
            send(OUT, bad)
    assert calls == []


def test_tool_errors_propagate_and_are_recorded(setup, admin):
    guard, _, _ = setup

    @guard.tool("files.read")
    def read(path):
        raise FileNotFoundError(path)

    with pytest.raises(FileNotFoundError):
        read("/docs/none.md")
    items = admin.http.get("/api/actions?q=/docs/none.md").json()["items"]
    assert items[0]["status"] == "failed"


def test_output_is_withheld_when_it_cannot_be_scanned(setup, monkeypatch):
    guard, send, calls = setup

    def broken(*_):
        raise GatewayUnavailable("gone")

    monkeypatch.setattr(guard, "report", broken)
    with pytest.raises(ResultNotReported) as error:
        send(OUT, "hello")
    assert error.value.output == "sent"
    assert not isinstance(error.value, GuardError)  # the action did run
    assert len(calls) == 1


def test_variadic_functions_are_refused_at_decoration(setup):
    guard, _, _ = setup
    with pytest.raises(TypeError, match="named parameters"):
        guard.tool("x")(lambda *args: None)
