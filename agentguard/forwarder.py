"""Optional copy of audit entries to SentinelX. Never blocks or changes a decision."""

from __future__ import annotations

import logging
import socket
import threading
from collections import deque
from datetime import UTC, datetime
from typing import Any

import httpx

log = logging.getLogger("agentguard.forwarder")
_SEVERITY = {
    "action.denied": "high", "action.held": "medium", "claim.refused": "high",
    "user.login_failed": "medium", "lockdown.on": "critical", "agent.disabled": "high",
    "approval.rejected": "medium",
}  # fmt: skip
_OUTCOME = {
    "action.denied": "failure", "claim.refused": "failure", "user.login_failed": "failure",
    "approval.rejected": "failure", "approval.expired": "failure", "action.held": "unknown",
}  # fmt: skip


def to_event(entry: dict[str, Any], host: str) -> dict[str, Any]:
    payload = entry["payload"]
    return {
        "timestamp": datetime.fromtimestamp(entry["ts"], UTC).isoformat().replace("+00:00", "Z"),
        "source": "agentguard",
        "host": host,
        "user": entry["actor"],
        "action": entry["kind"],
        "outcome": _OUTCOME.get(entry["kind"], "success"),
        "severity": _SEVERITY.get(entry["kind"], "info"),
        "src_ip": payload.get("src_ip", ""),
        "message": f"{entry['kind']} by {entry['actor']}: {payload.get('reason') or payload.get('tool') or ''}".strip(
            ": "
        ),
        "attributes": {
            "seq": str(entry["seq"]),
            "audit_hash": entry["hash"],
            **{k: str(v)[:500] for k, v in payload.items() if isinstance(v, (str, int, float))},
        },
    }


class Forwarder:
    BATCH = 200
    CAPACITY = 10_000

    def __init__(self, url: str, token: str | None, retry: float = 1.0) -> None:
        self.url = url.rstrip("/") + "/api/v1/ingest/events"
        self.token = token
        self.retry = retry
        self.host = socket.gethostname()
        self.sent = 0
        self.dropped = 0
        self.last_error: str | None = None
        self._queue: deque[dict[str, Any]] = deque()
        self._wake = threading.Condition()
        self._stop = False
        self._thread = threading.Thread(target=self._run, name="sentinelx-forwarder", daemon=True)
        self._thread.start()

    def enqueue(self, entry: dict[str, Any]) -> None:
        with self._wake:
            if len(self._queue) >= self.CAPACITY:
                self._queue.popleft()
                self.dropped += 1
            self._queue.append(to_event(entry, self.host))
            self._wake.notify()

    def _run(self) -> None:
        delay = self.retry
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        with httpx.Client(timeout=5, headers=headers) as client:
            while True:
                with self._wake:
                    while not self._queue and not self._stop:
                        self._wake.wait()
                    if not self._queue:
                        return
                    batch = [self._queue.popleft() for _ in range(min(self.BATCH, len(self._queue)))]
                try:
                    response = client.post(self.url, json=batch)
                    if response.status_code in (400, 413, 422):
                        # The receiver will never accept this batch; retrying would block the rest.
                        self.dropped += len(batch)
                        self.last_error = f"rejected with HTTP {response.status_code}"
                        log.error("SentinelX rejected %d events (HTTP %d)", len(batch), response.status_code)
                        continue
                    response.raise_for_status()
                    self.sent += len(batch)
                    self.last_error = None
                    delay = self.retry
                except httpx.HTTPError as exc:
                    self.last_error = type(exc).__name__
                    log.warning(
                        "SentinelX unavailable (%s); %d events waiting", type(exc).__name__, len(batch)
                    )
                    with self._wake:
                        self._queue.extendleft(reversed(batch))
                        while len(self._queue) > self.CAPACITY:
                            self._queue.popleft()
                            self.dropped += 1
                        if self._stop:
                            return
                        self._wake.wait_for(lambda: self._stop, timeout=delay)
                    delay = min(delay * 2, 60)

    def close(self) -> None:
        with self._wake:
            self._stop = True
            self._wake.notify_all()
        self._thread.join(timeout=6)

    def status(self) -> dict[str, Any]:
        return {
            "sent": self.sent,
            "dropped": self.dropped,
            "queued": len(self._queue),
            "last_error": self.last_error,
        }
