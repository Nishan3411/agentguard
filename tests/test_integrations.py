"""OPA and SentinelX, each against a small fake that speaks the real protocol."""

import json
import threading
import time
from http.server import BaseHTTPRequestHandler

import pytest

from agentguard.forwarder import Forwarder
from agentguard.opa import OpaClient
from tests.conftest import FakeServer


@pytest.fixture
def fake():
    """A server whose behaviour a test sets with `fake.reply = (status, body)`."""

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            self.server.seen.append((self.path, self.headers.get("Authorization"), body))
            status, reply = self.server.reply
            if callable(reply):
                reply = reply(body)
            data = reply if isinstance(reply, bytes) else json.dumps(reply).encode()
            self.send_response(status)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_):
            pass

    server = FakeServer(("127.0.0.1", 0), Handler)
    server.seen, server.reply = [], (200, {})
    server.url = f"http://127.0.0.1:{server.server_port}"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server
    server.shutdown()
    server.server_close()


def send(lab, body="hi"):
    return lab.run("email.send", to="p@northwind.example", subject="s", body=body)


def test_opa_can_tighten_but_not_loosen(lab, fake):
    lab.gw.opa = OpaClient(fake.url)
    fake.reply = (200, {"result": {"effect": "deny", "reason": "not on a Sunday"}})
    result = send(lab)
    assert (result["decision"], result["layer"], result["reason"]) == ("deny", "opa", "not on a Sunday")
    path, _, body = fake.seen[0]
    assert path == "/v1/data/agentguard/decision"
    assert body["input"]["tool"] == "email.send"
    fake.reply = (200, {"result": {"effect": "allow"}})
    assert send(lab)["decision"] == "allow"
    assert send(lab, "CONFIDENTIAL")["rule_id"] == "hold-confidential-external"
    before = len(fake.seen)
    assert send(lab, "AKIA" + "IOSFODNN7EXAMPLE")["rule_id"] == "deny-secrets-leaving"
    assert len(fake.seen) == before  # already denied, nothing to ask


@pytest.mark.parametrize(
    "reply",
    [
        (500, {}),
        (200, {}),
        (200, {"result": True}),
        (200, {"result": {"effect": "ok"}}),
        (200, b"x"),
        (200, []),
    ],
)
def test_opa_failures_deny(lab, fake, reply):
    lab.gw.opa = OpaClient(fake.url)
    fake.reply = reply
    result = send(lab)
    assert (result["decision"], result["layer"]) == ("deny", "opa")
    assert "failing closed" in result["reason"]


def test_opa_unreachable_denies(lab):
    lab.gw.opa = OpaClient("http://127.0.0.1:9", timeout=0.5)
    assert send(lab)["layer"] == "opa"


def wait_for(condition):
    deadline = time.monotonic() + 8
    while not condition():
        assert time.monotonic() < deadline
        time.sleep(0.02)


def test_forwarder_sends_redacted_events_in_the_sentinelx_shape(lab, fake):
    lab.gw.forwarder = Forwarder(fake.url, "token-123")
    send(lab, "CONFIDENTIAL 4111 1111 1111 1111")
    send(lab, "AKIA" + "IOSFODNN7EXAMPLE")
    wait_for(lambda: lab.gw.forwarder.sent == 2)
    path, auth, _ = fake.seen[0]
    assert (path, auth) == ("/api/v1/ingest/events", "Bearer token-123")
    events = [e for _, _, batch in fake.seen for e in batch]
    fields = {
        "timestamp",
        "source",
        "host",
        "user",
        "action",
        "outcome",
        "severity",
        "src_ip",
        "message",
        "attributes",
    }
    assert set(events[0]) == fields
    assert [e["action"] for e in events] == ["action.held", "action.denied"]
    assert [e["severity"] for e in events] == ["medium", "high"]
    assert [e["outcome"] for e in events] == ["unknown", "failure"]
    assert events[0]["timestamp"].endswith("Z")
    assert "1111 1111" not in json.dumps(events)


def test_forwarder_outage_never_blocks_and_recovers(lab, fake):
    fake.reply = (503, {})
    lab.gw.forwarder = Forwarder(fake.url, None, retry=0.05)
    started = time.monotonic()
    for _ in range(5):
        assert send(lab)["decision"] == "allow"
    assert time.monotonic() - started < 2
    wait_for(lambda: lab.gw.forwarder.last_error)
    fake.reply = (200, {})
    wait_for(lambda: lab.gw.forwarder.sent == 5)
    assert lab.gw.forwarder.dropped == 0


def test_forwarder_drops_what_the_receiver_calls_invalid(lab, fake):
    fake.reply = (400, {})
    lab.gw.forwarder = Forwarder(fake.url, None, retry=0.05)
    send(lab)
    wait_for(lambda: lab.gw.forwarder.dropped == 1)
    assert lab.gw.forwarder.status()["queued"] == 0
