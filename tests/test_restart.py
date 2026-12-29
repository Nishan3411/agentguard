"""State must survive a restart, and SIGTERM must stop the process promptly."""

import subprocess
import sys
import threading
import time

import httpx

from demo.gateway import ROOT, LocalGateway
from tests.conftest import free_port

ARGS = {"to": "partner@northwind.example", "subject": "s", "body": "CONFIDENTIAL plan"}


def cli(data, *args, **extra):
    import os

    env = {**os.environ, "AGENTGUARD_DATA_DIR": str(data), **extra}
    return subprocess.run(
        [sys.executable, "-m", "agentguard", *args], cwd=ROOT, env=env, capture_output=True, text=True
    )


def test_restart(tmp_path, model_path):
    data = tmp_path / "data"
    data.mkdir()
    (data / "injection-model.json.gz").write_bytes(model_path.read_bytes())
    first = LocalGateway(data, free_port()).start()
    headers = {"Authorization": f"Bearer {first.demo_key}"}
    body = {"tool": "email.send", "args": ARGS, "session": "s"}
    pending = httpx.post(f"{first.url}/v1/actions", json=body, headers=headers).json()
    spent = httpx.post(f"{first.url}/v1/actions", json=body, headers=headers).json()
    approver = first.person("approver")
    request = next(p for p in approver.pending() if p["approval_id"] == spent["approval_id"])
    approver.decide(request, "approve")
    claim = f"/v1/actions/{spent['action_id']}/claim"
    assert httpx.post(first.url + claim, json=body, headers=headers).status_code == 200

    # A dashboard stream and a waiting agent are open when SIGTERM arrives.
    def listen():
        try:
            with approver.http.stream("GET", "/api/events") as stream:
                list(stream.iter_lines())
        except httpx.HTTPError:
            pass

    def wait():
        try:
            httpx.get(
                f"{first.url}/v1/approvals/{pending['approval_id']}?wait=25", headers=headers, timeout=30
            )
        except httpx.HTTPError:
            pass

    threads = [threading.Thread(target=f, daemon=True) for f in (listen, wait)]
    for thread in threads:
        thread.start()
    time.sleep(0.5)
    started = time.monotonic()
    assert first.stop() == 0
    assert time.monotonic() - started < 5

    second = LocalGateway(data, first.port).start()
    try:
        assert second.passwords == {}  # nothing is created twice
        second.passwords = first.passwords
        approver = second.person("approver")
        assert [p["approval_id"] for p in approver.pending()] == [pending["approval_id"]]
        assert httpx.post(second.url + claim, json=body, headers=headers).status_code == 409  # still spent
        approver.decide(approver.pending()[0], "approve")
        late = f"/v1/actions/{pending['action_id']}/claim"
        assert httpx.post(second.url + late, json=body, headers=headers).status_code == 200
        backup = cli(data, "backup", str(tmp_path / "copy"))
        assert backup.returncode == 0, backup.stderr
        httpx.post(
            f"{second.url}/v1/actions", json=body, headers=headers
        ).raise_for_status()  # after the backup
    finally:
        assert second.stop() == 0

    good = cli(data, "audit", "verify")
    assert good.returncode == 0, good.stderr
    head = cli(data, "audit", "head").stdout.strip()
    assert cli(data, "audit", "verify", "--expect", head).returncode == 0

    # The backup is a complete data directory: verify it, then run from it.
    assert cli(tmp_path / "copy", "audit", "verify").returncode == 0
    (tmp_path / "copy" / "injection-model.json.gz").write_bytes(model_path.read_bytes())
    third = LocalGateway(tmp_path / "copy", first.port).start()
    try:
        assert httpx.get(f"{third.url}/healthz").json()["status"] == "ok"
        assert httpx.get(f"{third.url}/v1/me", headers=headers).status_code == 200
    finally:
        assert third.stop() == 0


def test_tampered_log_is_reported_after_restart(tmp_path, model_path):
    import sqlite3

    data = tmp_path / "data"
    data.mkdir()
    (data / "injection-model.json.gz").write_bytes(model_path.read_bytes())
    gateway = LocalGateway(data, free_port()).start()
    gateway.stop()
    raw = sqlite3.connect(data / "agentguard.db")
    raw.executescript("DROP TRIGGER audit_no_update; UPDATE audit SET actor = 'nobody' WHERE seq = 2;")
    raw.close()
    result = cli(data, "audit", "verify")
    assert result.returncode == 1
    assert "entry 2 was altered" in result.stderr
    gateway.start()
    try:
        assert httpx.get(f"{gateway.url}/healthz").json()["status"] == "degraded"
    finally:
        gateway.stop()


def test_reset_password_cli(tmp_path, model_path):
    data = tmp_path / "data"
    data.mkdir()
    (data / "injection-model.json.gz").write_bytes(model_path.read_bytes())
    gateway = LocalGateway(data, free_port()).start()
    try:
        out = cli(data, "reset-password", "admin").stdout
        gateway.passwords["admin"] = out.split(": ")[1].strip()
        assert gateway.person("admin").http.get("/api/me").json()["role"] == "admin"
        assert cli(data, "reset-password", "nobody").returncode != 0
    finally:
        gateway.stop()


def test_health_command_uses_an_allowed_host_name(tmp_path, model_path):
    data = tmp_path / "data"
    data.mkdir()
    (data / "injection-model.json.gz").write_bytes(model_path.read_bytes())
    gateway = LocalGateway(
        data, free_port(), env={"AGENTGUARD_ALLOWED_HOSTS": "guard.example,127.0.0.1"}, demo=False
    ).start()
    port = str(gateway.port)
    try:
        good = cli(data, "health", AGENTGUARD_PORT=port, AGENTGUARD_ALLOWED_HOSTS="guard.example")
        assert good.returncode == 0, good.stderr
        assert '"status":"ok"' in good.stdout
        wrong = cli(data, "health", AGENTGUARD_PORT=port, AGENTGUARD_ALLOWED_HOSTS="other.example")
        assert wrong.returncode == 1
    finally:
        gateway.stop()
    assert cli(data, "health", AGENTGUARD_PORT=port).returncode == 1


def test_env_example_lists_every_setting_with_its_default(monkeypatch):
    import os
    import re

    from agentguard.config import Settings

    code = "".join(p.read_text() for p in (ROOT / "agentguard").glob("*.py"))
    used = set(re.findall(r"(?:AGENTGUARD|SENTINELX)_[A-Z_]+", code))
    lines = (ROOT / ".env.example").read_text().splitlines()
    example = dict(line.split("=", 1) for line in lines if line and not line.startswith("#"))
    assert set(example) == used
    for name in list(os.environ):
        if name.startswith(("AGENTGUARD_", "SENTINELX_")):
            monkeypatch.delenv(name)
    for name, value in example.items():
        monkeypatch.setenv(name, value)
    assert Settings.from_env() == Settings()
