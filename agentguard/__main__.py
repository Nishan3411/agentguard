"""Command line: serve, train, evaluate, audit, backup, reset-password."""

from __future__ import annotations

import argparse
import json
import logging
import secrets
import sys
from pathlib import Path
from types import FrameType

import uvicorn

from .app import build_gateway, create_app
from .audit import AuditLog
from .config import Settings
from .db import Database
from .events import Hub
from .secrets import hash_password, load_or_create_key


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
    Server(config, gw.hub).run()
    return 0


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


def main() -> int:
    parser = argparse.ArgumentParser(prog="agentguard", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("serve", help="run the gateway and dashboard")
    run.add_argument("--demo", action="store_true", help="add a demo agent, approver and viewer")
    commands.add_parser("train", help="train the prompt-injection classifier")
    evaluate = commands.add_parser("evaluate", help="measure the classifier on held-out data")
    evaluate.add_argument("--json", action="store_true")
    audit = commands.add_parser("audit", help="check the audit log")
    audit.add_argument("action", choices=["verify", "head"])
    audit.add_argument("--expect", help="a head hash saved earlier; it must still be in the log")
    backup = commands.add_parser("backup", help="copy the database while the gateway runs")
    backup.add_argument("target", type=Path)
    reset = commands.add_parser("reset-password", help="set a new random password for a user")
    reset.add_argument("username")
    options = parser.parse_args()

    settings = Settings.from_env()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)

    if options.command == "serve":
        return serve(settings, options.demo)
    if options.command == "train":
        from .train import train

        print(json.dumps(train(settings.model_path)))
        return 0
    if options.command == "evaluate":
        from .train import evaluate as run_evaluation
        from .train import format_table

        results = run_evaluation(settings.model_path)
        print(json.dumps(results, indent=2) if options.json else format_table(results))
        return 0
    if options.command == "audit":
        return audit_command(settings, options.action, options.expect)
    if options.command == "backup":
        if options.target.exists():
            raise SystemExit(f"{options.target} already exists")
        open_audit(settings).db.backup(options.target)
        options.target.chmod(0o600)
        print(
            f"Database copied to {options.target}. Keep {settings.audit_key_path} with it: the log cannot be verified without it."
        )
        return 0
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
