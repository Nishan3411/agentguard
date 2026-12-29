"""Append-only, hash-chained audit log.

Each entry's hash is HMAC-SHA256(key, previous hash + this entry). Editing,
inserting, reordering or deleting an entry breaks every hash after it. Deleting
the newest entries leaves a valid shorter chain, so the head is also written to
an anchor file outside the database; `verify` compares the two.

Limit: someone who controls the whole data directory (database, key and anchor)
can rebuild a consistent log. Copy the head hash elsewhere (`audit head`), or
forward events to another machine, to detect that.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import sqlite3
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .canonical import canonical_bytes
from .db import Database
from .detect.sensitive import redact_tree

GENESIS = "0" * 64


def entry_hash(key: bytes, prev: str, seq: int, ts: float, kind: str, actor: str, payload: str) -> str:
    body = canonical_bytes([prev, seq, repr(ts), kind, actor, payload])
    return hmac.new(key, body, hashlib.sha256).hexdigest()


@dataclass
class Verification:
    ok: bool
    entries: int
    head: str
    error: str | None = None
    broken_seq: int | None = None

    def as_dict(self) -> dict[str, Any]:
        return self.__dict__.copy()


class AuditLog:
    def __init__(self, db: Database, key: bytes, anchor: Path) -> None:
        self.db = db
        self.key = key
        self.anchor = anchor
        self._anchor_lock = threading.Lock()
        self.alert: str | None = None  # set once tampering is seen; anchor then frozen
        self._anchored: tuple[int, str] | None = None
        check = self.verify()
        if not check.ok:
            self.alert = check.error
        elif check.entries:
            self._anchored = (check.entries, check.head)

    def append(
        self, conn: sqlite3.Connection, kind: str, actor: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        """Call inside db.tx(): the entry commits with the change it records."""
        # Read the head from the transaction, not from memory: a rolled-back
        # transaction must not leave a gap.
        row = conn.execute("SELECT seq, hash FROM audit ORDER BY seq DESC LIMIT 1").fetchone()
        seq, prev = (row["seq"] + 1, row["hash"]) if row else (1, GENESIS)
        ts = time.time()
        body = json.dumps(redact_tree(payload), sort_keys=True, ensure_ascii=False)
        digest = entry_hash(self.key, prev, seq, ts, kind, actor, body)
        conn.execute(
            "INSERT INTO audit (seq, ts, kind, actor, payload, prev_hash, hash) VALUES (?,?,?,?,?,?,?)",
            (seq, ts, kind, actor, body, prev, digest),
        )
        return {
            "seq": seq,
            "ts": ts,
            "kind": kind,
            "actor": actor,
            "payload": json.loads(body),
            "hash": digest,
        }

    def write_anchor(self) -> None:
        """Record the committed head outside the database (atomic replace)."""
        with self._anchor_lock:
            row = self.db.one("SELECT seq, hash FROM audit ORDER BY seq DESC LIMIT 1")
            if not row or self.alert:
                return
            if self._anchored:
                # The entry anchored last time must still be there, unchanged.
                seq, digest = self._anchored
                old = self.db.one("SELECT hash FROM audit WHERE seq = ?", seq)
                if old is None or old["hash"] != digest:
                    self.alert = f"entry {seq} changed or disappeared while the gateway was running"
                    return
            mac = hmac.new(self.key, f"{row['seq']}:{row['hash']}".encode(), hashlib.sha256).hexdigest()
            temp = self.anchor.with_suffix(".tmp")
            fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w") as handle:
                json.dump({"seq": row["seq"], "hash": row["hash"], "mac": mac}, handle)
            os.replace(temp, self.anchor)
            self._anchored = (row["seq"], row["hash"])

    def verify(self, expect: str | None = None) -> Verification:
        prev, count = GENESIS, 0
        hashes: dict[int, str] = {}
        anchor = self._read_anchor()
        if isinstance(anchor, str):
            return Verification(False, 0, prev, anchor)
        expect_seen = expect is None
        for row in self.db._connection().execute("SELECT * FROM audit ORDER BY seq"):
            count += 1
            seq = row["seq"]
            if seq != count:
                return Verification(False, count - 1, prev, f"entry {count} is missing", count)
            if row["prev_hash"] != prev:
                return Verification(
                    False, count - 1, prev, f"entry {seq} does not follow entry {seq - 1}", seq
                )
            good = entry_hash(self.key, prev, seq, row["ts"], row["kind"], row["actor"], row["payload"])
            if not hmac.compare_digest(good, row["hash"]):
                return Verification(False, count - 1, prev, f"entry {seq} was altered", seq)
            prev = row["hash"]
            if anchor and anchor["seq"] == seq:
                hashes[seq] = prev
            expect_seen = expect_seen or prev == expect
        if anchor:
            if anchor["seq"] > count:
                return Verification(
                    False, count, prev,
                    f"entries {count + 1} to {anchor['seq']} were removed from the end", count + 1,
                )  # fmt: skip
            if hashes.get(anchor["seq"]) != anchor["hash"]:
                return Verification(False, count, prev, "log does not match its anchor file")
        elif count:
            return Verification(False, count, prev, "the anchor file is missing")
        if not expect_seen:
            return Verification(False, count, prev, "the expected head hash is not in this log")
        return Verification(True, count, prev)

    def _read_anchor(self) -> dict[str, Any] | str | None:
        """The anchor, None if there is none, or a description of what is wrong."""
        try:
            anchor = json.loads(self.anchor.read_text())
            body = f"{anchor['seq']}:{anchor['hash']}".encode()
            mac = hmac.new(self.key, body, hashlib.sha256).hexdigest()
            if not hmac.compare_digest(mac, anchor["mac"]):
                return "the anchor file was altered"
            return anchor
        except FileNotFoundError:
            return None
        except (ValueError, KeyError, TypeError):
            return "the anchor file is unreadable"
