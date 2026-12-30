"""Fixtures: an in-process gateway for unit tests, a real server process for the rest."""

from __future__ import annotations

import os
import socket
import uuid
from collections.abc import Callable, Iterator
from http.server import ThreadingHTTPServer
from pathlib import Path
from socketserver import TCPServer
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from agentguard.api.common import load_agent
from agentguard.app import build_gateway
from agentguard.config import Settings
from agentguard.permissions import GrantSpec
from agentguard.seed import first_run, set_grant
from agentguard.train import train
from demo.gateway import LocalGateway, Person


class FakeServer(ThreadingHTTPServer):
    """http.server looks up its own host name on start, which can take 30 s on a laptop."""

    def server_bind(self) -> None:
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


PORTS = range(7465, 7500)  # the range assigned to this project


def free_port() -> int:
    # Each parallel worker starts looking at its own place, or two would pick the same port at once.
    start = int(os.environ.get("PYTEST_XDIST_WORKER", "gw0")[2:]) * 8 % len(PORTS)
    for port in [*PORTS[start:], *PORTS[:start]]:
        with socket.socket() as probe:
            try:
                probe.bind(("127.0.0.1", port))
            except OSError:
                continue
            return port
    raise RuntimeError("no free port in the test range")


@pytest.fixture(scope="session")
def model_path(tmp_path_factory: pytest.TempPathFactory) -> Path:
    path = tmp_path_factory.mktemp("model") / "injection-model.json.gz"
    train(path)
    return path


@pytest.fixture
def lab(tmp_path: Path, model_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[SimpleNamespace]:
    """A gateway object with the demo agent, no HTTP involved."""
    monkeypatch.setenv("AGENTGUARD_ADMIN_PASSWORD", "correct horse battery")
    settings = Settings(data_dir=tmp_path / "data")
    settings.data_dir.mkdir()
    settings.model_path.write_bytes(model_path.read_bytes())
    gw = build_gateway(settings)
    first_run(gw, demo=True)
    row = gw.db.one("SELECT id FROM agents WHERE name = 'jarvis'")
    assert row
    user = gw.db.one("SELECT id, username, role FROM users WHERE username = 'approver'")

    def agent() -> Any:
        return load_agent(gw, row["id"])

    def run(tool: str, session: str = "s1", **args: Any) -> dict[str, Any]:
        return gw.evaluate(agent(), tool, args, session)

    def grant(**spec: Any) -> None:
        set_grant(gw, row["id"], GrantSpec.model_validate(spec), "test")

    yield SimpleNamespace(gw=gw, agent=agent, run=run, grant=grant, user=user, settings=settings)
    if gw.forwarder:
        gw.forwarder.close()
    gw.db.close()


@pytest.fixture(scope="session")
def server(tmp_path_factory: pytest.TempPathFactory, model_path: Path) -> Iterator[LocalGateway]:
    """`python -m agentguard serve --demo` as a separate process."""
    data = tmp_path_factory.mktemp("server") / "data"
    data.mkdir()
    (data / "injection-model.json.gz").write_bytes(model_path.read_bytes())
    gateway = LocalGateway(data, free_port()).start()
    yield gateway
    assert gateway.stop() == 0


@pytest.fixture(scope="session")
def admin(server: LocalGateway) -> Person:
    return server.person("admin")


@pytest.fixture(scope="session")
def approver(server: LocalGateway) -> Person:
    return server.person("approver")


@pytest.fixture
def new_agent(admin: Person, request: pytest.FixtureRequest) -> Callable[..., SimpleNamespace]:
    """Register an agent over HTTP, so tests do not share taint or queues."""

    def make(*grants: dict[str, Any]) -> SimpleNamespace:
        stem = "".join(c if c.isascii() and c.isalnum() else "-" for c in request.node.name.lower())[5:35]
        name = f"{stem}-{uuid.uuid4().hex[:8]}"
        made = admin.http.post("/api/agents", json={"name": name.strip("-")}).raise_for_status().json()
        for spec in grants:
            admin.http.put(f"/api/agents/{made['id']}/grants", json=spec).raise_for_status()
        http = httpx.Client(
            base_url=str(admin.http.base_url),
            headers={"Authorization": f"Bearer {made['api_key']}"},
            timeout=30,
        )
        return SimpleNamespace(id=made["id"], name=made["name"], key=made["api_key"], http=http)

    return make


EMAIL_GRANT: dict[str, Any] = {
    "tool": "email.send",
    "args": {
        "to": {"type": "email", "allowed_domains": ["*"]},
        "subject": {"type": "string", "required": False},
        "body": {"type": "string", "multiline": True},
    },
}
