"""SQLite storage: one writer at a time, any number of readers (WAL)."""

from __future__ import annotations

import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

SCHEMA_VERSION = 1
SCHEMA = """
CREATE TABLE users (
  id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','approver','viewer')),
  disabled INTEGER NOT NULL DEFAULT 0, created_at REAL NOT NULL);
CREATE TABLE user_sessions (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  created_at REAL NOT NULL, expires_at REAL NOT NULL);
CREATE TABLE agents (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, description TEXT NOT NULL, tags TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL CHECK (status IN ('active','disabled')),
  created_at REAL NOT NULL, last_seen_at REAL);
CREATE TABLE agent_keys (
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id), secret_hash TEXT NOT NULL,
  created_at REAL NOT NULL, expires_at REAL);
CREATE TABLE grants (
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id), tool TEXT NOT NULL,
  spec TEXT NOT NULL, created_at REAL NOT NULL, UNIQUE (agent_id, tool));
CREATE TABLE policy_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sha256 TEXT NOT NULL, source TEXT NOT NULL,
  note TEXT NOT NULL, created_by TEXT NOT NULL, created_at REAL NOT NULL,
  active INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX one_active_policy ON policy_versions(active) WHERE active = 1;
CREATE TABLE resource_labels (prefix TEXT PRIMARY KEY, label TEXT NOT NULL);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id), external_id TEXT NOT NULL,
  started_at REAL NOT NULL, last_at REAL NOT NULL, UNIQUE (agent_id, external_id));
CREATE TABLE taints (
  id INTEGER PRIMARY KEY, agent_id TEXT NOT NULL, session_id TEXT NOT NULL, action_id TEXT NOT NULL,
  ts REAL NOT NULL, label TEXT NOT NULL, injection_level TEXT NOT NULL,
  sensitive_severity TEXT NOT NULL, sensitive_types TEXT NOT NULL);
CREATE INDEX taints_by_agent ON taints(agent_id, ts);
CREATE TABLE actions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
  agent_id TEXT NOT NULL, session_id TEXT NOT NULL, ts REAL NOT NULL, tool TEXT NOT NULL,
  action_hash TEXT NOT NULL, args TEXT NOT NULL, facts TEXT NOT NULL, findings TEXT NOT NULL,
  decision TEXT NOT NULL, layer TEXT NOT NULL, rule_id TEXT, reason TEXT NOT NULL,
  trace TEXT NOT NULL, policy_version INTEGER NOT NULL, status TEXT NOT NULL,
  latency_us INTEGER NOT NULL, result TEXT);
CREATE INDEX actions_by_session ON actions(session_id, seq);
CREATE INDEX actions_by_agent ON actions(agent_id, seq);
CREATE TABLE approvals (
  id TEXT PRIMARY KEY, action_id TEXT NOT NULL UNIQUE REFERENCES actions(id), agent_id TEXT NOT NULL,
  action_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','expired','cancelled','consumed')),
  created_at REAL NOT NULL, expires_at REAL NOT NULL,
  decided_by TEXT, decided_at REAL, note TEXT, consumed_at REAL);
CREATE INDEX approvals_by_status ON approvals(status, expires_at);
CREATE TABLE audit (
  seq INTEGER PRIMARY KEY, ts REAL NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL,
  payload TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit
  BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit
  BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
"""


class Database:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._local = threading.local()
        self._write = threading.RLock()
        self._all: list[sqlite3.Connection] = []
        self._migrate()

    def _connection(self) -> sqlite3.Connection:
        conn = getattr(self._local, "conn", None)
        if conn is None:
            conn = sqlite3.connect(self.path, isolation_level=None, timeout=10, check_same_thread=False)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode=WAL")
            # FULL: a consumed approval must still be consumed after a power cut.
            conn.execute("PRAGMA synchronous=FULL")
            conn.execute("PRAGMA foreign_keys=ON")
            self._local.conn = conn
            with self._write:
                self._all.append(conn)
        return conn

    def _migrate(self) -> None:
        with self.tx() as conn:
            version = conn.execute("PRAGMA user_version").fetchone()[0]
            if version == 0:
                for statement in _statements(SCHEMA):
                    conn.execute(statement)
                conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
            elif version != SCHEMA_VERSION:
                raise SystemExit(
                    f"database schema {version} is not supported by this release ({SCHEMA_VERSION})"
                )
        self.path.chmod(0o600)

    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        """One atomic write. Nested use joins the outer transaction."""
        conn = self._connection()
        with self._write:
            if conn.in_transaction:
                yield conn
                return
            conn.execute("BEGIN IMMEDIATE")
            try:
                yield conn
            except BaseException:
                conn.execute("ROLLBACK")
                raise
            conn.execute("COMMIT")

    def all(self, sql: str, *params: Any) -> list[dict[str, Any]]:
        return [dict(r) for r in self._connection().execute(sql, params)]

    def one(self, sql: str, *params: Any) -> dict[str, Any] | None:
        row = self._connection().execute(sql, params).fetchone()
        return dict(row) if row else None

    def backup(self, target: Path) -> None:
        copy = sqlite3.connect(target)
        with copy:
            self._connection().backup(copy)
        copy.close()

    def close(self) -> None:
        with self._write:
            for conn in self._all:
                conn.close()
            self._all.clear()


def _statements(script: str) -> Iterator[str]:
    buffer = ""
    for line in script.splitlines(keepends=True):
        buffer += line
        if sqlite3.complete_statement(buffer):
            yield buffer
            buffer = ""
