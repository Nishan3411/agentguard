"""Start a private gateway for the demo, and act as a human through the real API."""

from __future__ import annotations

import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parent.parent


class Person:
    """A signed-in dashboard user."""

    def __init__(self, url: str, username: str, password: str) -> None:
        self.http = httpx.Client(base_url=url, headers={"X-AgentGuard": "1"}, timeout=30)
        self.http.post("/api/login", json={"username": username, "password": password}).raise_for_status()

    def pending(self) -> list[dict[str, Any]]:
        return self.http.get("/api/approvals").raise_for_status().json()

    def decide(self, approval: dict[str, Any], decision: str, note: str = "") -> httpx.Response:
        return self.http.post(
            f"/api/approvals/{approval['approval_id']}",
            json={"decision": decision, "action_hash": approval["action_hash"], "note": note},
        )


class LocalGateway:
    def __init__(
        self, data_dir: Path, port: int, env: dict[str, str] | None = None, demo: bool = True
    ) -> None:
        self.data_dir, self.port, self.demo = data_dir, port, demo
        self.url = f"http://127.0.0.1:{port}"
        self.env = env or {}
        self.passwords: dict[str, str] = {}
        self.process: subprocess.Popen[str] | None = None

    def start(self) -> LocalGateway:
        command = [sys.executable, "-m", "agentguard", "serve", *(["--demo"] if self.demo else [])]
        clean = {k: v for k, v in os.environ.items() if not k.startswith(("AGENTGUARD_", "SENTINELX_"))}
        env = {
            **clean,
            "AGENTGUARD_DATA_DIR": str(self.data_dir),
            "AGENTGUARD_PORT": str(self.port),
            **self.env,
        }
        log = self.data_dir.parent / f"gateway-{self.port}.log"
        with log.open("a") as sink:
            offset = sink.tell()
            self.process = subprocess.Popen(
                command, cwd=ROOT, env=env, stdout=sink, stderr=subprocess.STDOUT, text=True
            )
        deadline = time.monotonic() + 120  # the first start after installing can be slow
        while time.monotonic() < deadline:
            if self.process.poll() is not None:
                raise RuntimeError(f"gateway exited:\n{log.read_text()[offset:]}")
            try:
                if httpx.get(f"{self.url}/healthz", timeout=2).status_code == 200:
                    break
            except httpx.HTTPError:
                time.sleep(0.1)
        else:
            self.stop()
            raise RuntimeError("gateway did not start")
        for name, password in re.findall(r"^  (\w+)\s+(\S+)$", log.read_text()[offset:], re.M):
            self.passwords[name] = password
        return self

    def person(self, username: str) -> Person:
        return Person(self.url, username, self.passwords[username])

    @property
    def demo_key(self) -> str:
        return (self.data_dir / "demo-agent.key").read_text().strip()

    def stop(self) -> int:
        assert self.process
        if self.process.poll() is None:
            self.process.send_signal(signal.SIGTERM)
        return self.process.wait(timeout=20)
