"""Command line: serve, health, train, evaluate, audit, backup, reset-password."""

from __future__ import annotations

import argparse
import http.client
import json
import logging
import secrets
import signal
import sys
from dataclasses import replace
from pathlib import Path
from types import FrameType

import uvicorn

from .app import build_gateway, create_app
from .audit import AuditLog
from .config import Settings
from .db import Database
from .events import Hub
from .secrets import hash_password, load_or_create_key, write_private


class Server(uvicorn.Server):
    """Ends live streams as soon as a signal arrives, so shutdown is prompt."""

    def __init__(self, config: uvicorn.Config, hub: Hub) -> None:
        super().__init__(config)
        self.hub = hub

    def handle_exit(self, sig: int, frame: FrameType | None) -> None:
        self.hub.close()
        super().handle_exit(sig, frame)


def serve(settings: Settings, demo: bool) -> int:
    from .seed import first_run

    settings.data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    if not settings.model_path.exists():
        try:
            from .train import train

            print("Training the prompt-injection classifier (first run only)...", flush=True)
            train(settings.model_path)
        except ImportError:
            print("scikit-learn is not installed: running with phrase rules only", file=sys.stderr)
    gw = build_gateway(settings)
    shown = first_run(gw, demo)
    if shown:
        print("\nAccounts created. These passwords are shown once:")
        for name, password in shown.items():
            print(f"  {name:<10} {password}")
        print()
    config = uvicorn.Config(
        create_app(gw), host=settings.host, port=settings.port, log_level="warning",
        timeout_graceful_shutdown=10, server_header=False,
        # X-Forwarded-For is believed only from the proxy named in the settings.
        proxy_headers=settings.trusted_proxy is not None, forwarded_allow_ips=settings.trusted_proxy,
    )  # fmt: skip
    print(f"AgentGuard is listening on http://{settings.host}:{settings.port}", flush=True)
    # uvicorn re-raises the signal after a clean shutdown; exit 0 instead of "killed".
    for number in (signal.SIGTERM, signal.SIGINT):
        signal.signal(number, lambda *_: sys.exit(0))
    Server(config, gw.hub).run()
    return 0


def health_command(settings: Settings) -> int:
    """Used by the container health check. Sends a Host the gateway accepts,
    so it keeps working when AGENTGUARD_ALLOWED_HOSTS lists only a public name."""
    name = next((h for h in settings.allowed_hosts if "*" not in h), "localhost")
    address = "127.0.0.1" if settings.host in {"0.0.0.0", ""} else settings.host  # noqa: S104 (a comparison, not a bind)
    conn = http.client.HTTPConnection(address, settings.port, timeout=4)
    try:
        conn.request("GET", "/healthz", headers={"Host": name})
        response = conn.getresponse()
        print(response.read().decode())
        return 0 if response.status == 200 else 1
    except OSError as exc:
        print(f"unreachable: {exc}", file=sys.stderr)
        return 1
    finally:
        conn.close()


def open_audit(settings: Settings) -> AuditLog:
    if not settings.db_path.exists() or not settings.audit_key_path.exists():
        raise SystemExit(f"no AgentGuard data in {settings.data_dir}")
    db = Database(settings.db_path)
    return AuditLog(db, load_or_create_key(settings.audit_key_path), settings.anchor_path)


def audit_command(settings: Settings, action: str, expect: str | None) -> int:
    result = open_audit(settings).verify(expect)
    if action == "head":
        print(result.head)
        return 0 if result.ok else 1
    if result.ok:
        print(f"OK: {result.entries} entries, chain intact\nhead {result.head}")
        return 0
    print(f"FAILED: {result.error}", file=sys.stderr)
    return 1


def backup_command(settings: Settings, target: Path) -> int:
    """A complete, verifiable copy: database, audit key and matching anchor."""
    source = open_audit(settings)
    target.mkdir(parents=True, mode=0o700, exist_ok=False)
    copy = replace(settings, data_dir=target)
    source.db.backup(copy.db_path)
    write_private(copy.audit_key_path, source.key.hex().encode())
    audit = AuditLog(Database(copy.db_path), source.key, copy.anchor_path)
    audit.alert = None  # the anchor for the copy does not exist yet
    audit.write_anchor()
    result = audit.verify()
    if not result.ok:
        print(f"Copied, but the audit log does not verify: {result.error}", file=sys.stderr)
        return 1
    print(f"Backup written to {target} ({result.entries} audit entries verified).")
    print("It contains the audit key and personal data: store it like a secret.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(prog="agentguard", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("serve", help="run the gateway and dashboard")
    run.add_argument("--demo", action="store_true", help="add a demo agent, approver and viewer")
    commands.add_parser("health", help="ask the running gateway whether it is healthy")
    commands.add_parser("train", help="train the prompt-injection classifier")
    evaluate = commands.add_parser("evaluate", help="measure the classifier on held-out data")
    evaluate.add_argument("--json", action="store_true")
    audit = commands.add_parser("audit", help="check the audit log")
    audit.add_argument("action", choices=["verify", "head"])
    audit.add_argument("--expect", help="a head hash saved earlier; it must still be in the log")
    backup = commands.add_parser("backup", help="copy all state while the gateway runs")
    backup.add_argument("target", type=Path, help="a new directory")
    reset = commands.add_parser("reset-password", help="set a new random password for a user")
    reset.add_argument("username")
    options = parser.parse_args()

    settings = Settings.from_env()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)

    if options.command == "serve":
        return serve(settings, options.demo)
    if options.command == "health":
        return health_command(settings)
    if options.command == "train":
        from .train import train

        print(json.dumps(train(settings.model_path)))
        return 0
    if options.command == "evaluate":
        from .train import evaluate as run_evaluation
        from .train import format_table

        if not settings.model_path.is_file():
            raise SystemExit(f"no model in {settings.data_dir}: run 'python -m agentguard train' first")
        results = run_evaluation(settings.model_path)
        print(json.dumps(results, indent=2) if options.json else format_table(results))
        return 0
    if options.command == "audit":
        return audit_command(settings, options.action, options.expect)
    if options.command == "backup":
        return backup_command(settings, options.target)
    password = secrets.token_urlsafe(12)
    log = open_audit(settings)
    with log.db.tx() as conn:
        changed = conn.execute(
            "UPDATE users SET password_hash = ? WHERE username = ?",
            (hash_password(password), options.username),
        ).rowcount
        if not changed:
            raise SystemExit(f"no user named {options.username}")
        conn.execute(
            "DELETE FROM user_sessions WHERE user_id = (SELECT id FROM users WHERE username = ?)",
            (options.username,),
        )
        log.append(conn, "user.password_reset", "cli", {"username": options.username})
    log.write_anchor()
    print(f"New password for {options.username}: {password}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
