"""Live event fan-out from worker threads to server-sent-event streams."""

from __future__ import annotations

import asyncio
import threading
from typing import Any

QUEUE_SIZE = 500


class Subscription:
    def __init__(self, hub: Hub, loop: asyncio.AbstractEventLoop) -> None:
        self.hub = hub
        self.loop = loop
        self.queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue(QUEUE_SIZE)

    def _put(self, event: dict[str, Any] | None) -> None:
        if self.queue.full():
            # A slow reader must not grow memory. Drop its backlog and tell it to reload.
            while not self.queue.empty():
                self.queue.get_nowait()
            if event is not None:
                event = {"type": "resync"}
        self.queue.put_nowait(event)

    def close(self) -> None:
        self.hub.remove(self)


class Hub:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subs: set[Subscription] = set()
        self.closed = False

    def subscribe(self) -> Subscription:
        sub = Subscription(self, asyncio.get_running_loop())
        with self._lock:
            self._subs.add(sub)
            closed = self.closed
        if closed:
            sub._put(None)
        return sub

    def remove(self, sub: Subscription) -> None:
        with self._lock:
            self._subs.discard(sub)

    def publish(self, event: str, /, **data: Any) -> None:
        self._send({"type": event, **data})

    def close(self) -> None:
        """End every stream so a graceful shutdown does not wait for them."""
        self.closed = True
        self._send(None)

    def _send(self, event: dict[str, Any] | None) -> None:
        with self._lock:
            targets = list(self._subs)
        for sub in targets:
            try:
                sub.loop.call_soon_threadsafe(sub._put, event)
            except RuntimeError:  # its event loop has already stopped
                self.remove(sub)
