import json
import sqlite3

import pytest

from agentguard.audit import AuditLog, entry_hash
from agentguard.db import Database


@pytest.fixture
def log(tmp_path):
    db = Database(tmp_path / "a.db")
    audit = AuditLog(db, b"k" * 32, tmp_path / "audit.anchor")
    add(audit, 10)
    return audit


def add(audit, count):
    for i in range(count):
        with audit.db.tx() as conn:
            audit.append(conn, "test", "tester", {"i": i})
        audit.write_anchor()


def tamper(audit, sql, *params):
    """What someone with write access to the file could do."""
    raw = sqlite3.connect(audit.db.path)
    raw.executescript("DROP TRIGGER IF EXISTS audit_no_update; DROP TRIGGER IF EXISTS audit_no_delete;")
    raw.execute(sql, params)
    raw.commit()
    raw.close()


def test_intact_chain_verifies(log):
    result = log.verify()
    assert result.ok
    assert result.entries == 10


@pytest.mark.parametrize(
    ("sql", "expected"),
    [
        ("UPDATE audit SET payload = '{\"i\": 99}' WHERE seq = 4", "entry 4 was altered"),
        ("UPDATE audit SET actor = 'someone' WHERE seq = 4", "entry 4 was altered"),
        ("UPDATE audit SET ts = ts + 1 WHERE seq = 4", "entry 4 was altered"),
        ("DELETE FROM audit WHERE seq = 4", "entry 4 is missing"),
        ("DELETE FROM audit WHERE seq = 1", "entry 1 is missing"),
        ("DELETE FROM audit WHERE seq > 7", "entries 8 to 10 were removed from the end"),
        ("DELETE FROM audit", "entries 1 to 10 were removed from the end"),
    ],
)
def test_tampering_is_located(log, sql, expected):
    tamper(log, sql)
    result = log.verify()
    assert not result.ok
    assert expected in result.error


def test_rehashing_without_the_key_is_detected(log):
    rows = log.db.all("SELECT * FROM audit ORDER BY seq")
    prev = rows[2]["hash"]
    for row in rows[3:]:
        payload = json.dumps({"i": "forged"}) if row["seq"] == 4 else row["payload"]
        prev_hash, prev = (
            prev,
            entry_hash(b"guess" * 8, prev, row["seq"], row["ts"], row["kind"], row["actor"], payload),
        )
        tamper(
            log,
            "UPDATE audit SET payload=?, prev_hash=?, hash=? WHERE seq=?",
            payload,
            prev_hash,
            prev,
            row["seq"],
        )
    assert log.verify().error == "entry 4 was altered"


def test_anchor_tampering(log):
    anchor = json.loads(log.anchor.read_text())
    log.anchor.write_text(json.dumps(anchor | {"seq": 5}))
    assert "anchor file was altered" in log.verify().error
    log.anchor.unlink()
    assert "anchor file is missing" in log.verify().error


def test_truncation_while_running_freezes_the_anchor(log):
    tamper(log, "DELETE FROM audit WHERE seq > 7")
    add(log, 6)  # the log grows past the old head again
    assert "entry 10 changed or disappeared" in log.alert
    assert not log.verify().ok


def test_rollback_of_database_and_anchor_needs_an_outside_copy(log, tmp_path):
    """The documented limit, and the documented remedy."""
    old_anchor = log.anchor.read_text()
    add(log, 5)
    head = log.verify().head
    tamper(log, "DELETE FROM audit WHERE seq > 10")
    log.anchor.write_text(old_anchor)
    assert log.verify().ok
    assert "expected head" in log.verify(expect=head).error


def test_the_application_cannot_edit_entries(log):
    for sql in ("UPDATE audit SET kind = 'x'", "DELETE FROM audit"):
        with pytest.raises(sqlite3.IntegrityError, match="append-only"), log.db.tx() as conn:
            conn.execute(sql)


def test_rolled_back_change_leaves_no_gap(log):
    with pytest.raises(RuntimeError), log.db.tx() as conn:
        log.append(conn, "test", "tester", {})
        raise RuntimeError
    add(log, 1)
    assert log.verify().entries == 11


def test_payload_is_redacted(log):
    with log.db.tx() as conn:
        entry = log.append(
            conn, "test", "tester", {"args": {"to": "priya@corp.example", "body": "4111 1111 1111 1111"}}
        )
    stored = log.db.one("SELECT payload FROM audit WHERE seq = ?", entry["seq"])["payload"]
    assert "priya" not in stored
    assert "4111 1111" not in stored
    assert "corp.example" in stored
