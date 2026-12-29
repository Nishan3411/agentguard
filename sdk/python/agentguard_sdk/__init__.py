"""Guard tool functions with an AgentGuard gateway.

    guard = AgentGuard("http://127.0.0.1:7450", api_key, session="chat-42")

    @guard.tool("email.send")
    def send_email(to: str, subject: str, body: str) -> str: ...

    send_email("a@example.com", "Hi", "...")   # checked, maybe held, then run

The wrapped function runs only after the gateway says so. Every other outcome,
including a gateway that cannot be reached, raises and the function does not run.
"""

from __future__ import annotations

import asyncio
import contextlib
import functools
import inspect
import json
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, ParamSpec, TypeVar

import httpx

__all__ = [
    "ActionDenied",
    "AgentGuard",
    "ApprovalExpired",
    "ApprovalRejected",
    "Decision",
    "GatewayUnavailable",
    "GuardError",
    "ResultNotReported",
]

P = ParamSpec("P")
R = TypeVar("R")


class GuardError(Exception):
    """The action did not run."""


class ActionDenied(GuardError):
    def __init__(self, message: str, decision: Decision | None = None) -> None:
        super().__init__(message)
        self.decision = decision


class ApprovalRejected(ActionDenied):
    """A person refused the action."""


class ApprovalExpired(ActionDenied):
    """Nobody decided in time, or the approval was withdrawn."""


class GatewayUnavailable(GuardError):
    """The gateway could not be reached or gave an unusable answer."""


class ResultNotReported(Exception):
    """The action DID run, but its output could not be scanned. Do not retry
    blindly. The unscanned output is in `.output`; it was withheld on purpose."""

    def __init__(self, message: str, output: Any) -> None:
        super().__init__(message)
        self.output = output


@dataclass(frozen=True)
class Decision:
    action_id: str
    decision: str
    reason: str
    rule_id: str | None = None
    layer: str | None = None
    approval_id: str | None = None
    signals: dict[str, Any] = field(default_factory=dict)


class AgentGuard:
    def __init__(
        self,
        url: str,
        api_key: str,
        session: str | None = None,
        timeout: float = 10.0,
        approval_timeout: float | None = None,
        on_pending: Callable[[Decision], None] | None = None,
    ) -> None:
        """`approval_timeout` limits the wait for a person; the gateway's own
        expiry applies either way. `on_pending` is told when a wait begins."""
        self.session = session or f"py-{uuid.uuid4().hex[:12]}"
        self.approval_timeout = approval_timeout
        self.on_pending = on_pending
        self._http = httpx.Client(
            base_url=url.rstrip("/"), timeout=timeout, headers={"Authorization": f"Bearer {api_key}"}
        )

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> AgentGuard:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    # --- protocol ---

    def _call(self, method: str, path: str, body: Any = None, timeout: float | None = None) -> dict[str, Any]:
        try:
            content = None if body is None else json.dumps(body, allow_nan=False).encode()
            response = self._http.request(
                method, path, content=content, headers={"Content-Type": "application/json"},
                timeout=timeout if timeout is not None else httpx.USE_CLIENT_DEFAULT,
            )  # fmt: skip
        except httpx.HTTPError as exc:
            raise GatewayUnavailable(f"AgentGuard is unreachable ({type(exc).__name__})") from exc
        try:
            data = response.json()
        except ValueError as exc:
            raise GatewayUnavailable(
                f"AgentGuard sent an unreadable answer (HTTP {response.status_code})"
            ) from exc
        if response.status_code >= 500 or not isinstance(data, dict):
            raise GatewayUnavailable(f"AgentGuard failed (HTTP {response.status_code})")
        if response.status_code >= 400:
            raise ActionDenied(str(data.get("error", {}).get("message", f"HTTP {response.status_code}")))
        return data

    def whoami(self) -> dict[str, Any]:
        """This agent's name, status and granted tool patterns."""
        return self._call("GET", "/v1/me")

    def scan(self, text: str) -> dict[str, Any]:
        """Prompt-injection risk of a text: {"score", "level", "rules"}."""
        return self._call("POST", "/v1/scan", {"text": text})

    def check(self, tool: str, args: dict[str, Any]) -> Decision:
        """Ask for a decision without waiting or running anything."""
        data = self._call("POST", "/v1/actions", {"tool": tool, "args": args, "session": self.session})
        if data.get("decision") not in ("allow", "deny", "require_approval") or "action_id" not in data:
            raise GatewayUnavailable("AgentGuard gave no usable decision")
        return Decision(
            data["action_id"], data["decision"], str(data.get("reason", "")), data.get("rule_id"),
            data.get("layer"), data.get("approval_id"), data.get("signals") or {},
        )  # fmt: skip

    def authorize(self, tool: str, args: dict[str, Any]) -> Decision:
        """Return only when the action may run now; raise otherwise."""
        decision = self.check(tool, args)
        if decision.decision == "allow":
            return decision
        if decision.decision == "deny":
            raise ActionDenied(f"{tool} was denied: {decision.reason}", decision)
        if self.on_pending:
            self.on_pending(decision)
        status, note = self._wait(decision)
        if status == "rejected":
            raise ApprovalRejected(
                f"{tool} was rejected by an approver" + (f": {note}" if note else ""), decision
            )
        if status != "approved":
            raise ApprovalExpired(f"{tool} was not approved in time ({status})", decision)
        self.claim(decision, tool, args)
        return decision

    def claim(self, decision: Decision, tool: str, args: dict[str, Any]) -> None:
        """Spend an approval. The gateway hashes these arguments again, so an
        approval works once, and only for the action the approver saw."""
        body = {"tool": tool, "args": args, "session": self.session}
        self._call("POST", f"/v1/actions/{decision.action_id}/claim", body)

    def cancel(self, decision: Decision) -> None:
        """Withdraw a request, so that a late approval cannot be used."""
        self._call("POST", f"/v1/actions/{decision.action_id}/cancel", {})

    def poll(self, decision: Decision, wait: float) -> tuple[str, str]:
        """(status, approver's note), waiting up to `wait` seconds for a decision."""
        path = f"/v1/approvals/{decision.approval_id}?wait={wait:.2f}"
        data = self._call("GET", path, timeout=wait + 10)
        return str(data.get("status")), str(data.get("note") or "")

    def _wait(self, decision: Decision) -> tuple[str, str]:
        deadline = None if self.approval_timeout is None else time.monotonic() + self.approval_timeout
        while True:
            left = 20.0 if deadline is None else min(20.0, deadline - time.monotonic())
            if left <= 0:
                with contextlib.suppress(GuardError):
                    self.cancel(decision)
                return "timeout", ""
            status, note = self.poll(decision, left)
            if status != "pending":
                return status, note

    def report(self, decision: Decision, ok: bool, output: Any) -> dict[str, Any]:
        """Send a tool's output to be scanned; it affects this agent's later calls."""
        return self._call(
            "POST", f"/v1/actions/{decision.action_id}/result", {"ok": ok, "output": _jsonable(output)}
        )

    # --- wrapping ---

    def tool(self, name: str) -> Callable[[Callable[P, R]], Callable[P, R]]:
        """Decorator for a sync or async function. Arguments must be JSON values."""

        def wrap(func: Callable[P, R]) -> Callable[P, R]:
            signature = inspect.signature(func)
            if any(
                p.kind is p.POSITIONAL_ONLY or p.kind is p.VAR_POSITIONAL
                for p in signature.parameters.values()
            ):
                raise TypeError(f"{func.__name__}: guarded tools need named parameters")

            def freeze(args: Any, kwargs: Any) -> tuple[dict[str, Any], dict[str, Any]]:
                bound = signature.bind(*args, **kwargs)
                bound.apply_defaults()
                named: dict[str, Any] = {}
                for key, value in bound.arguments.items():
                    if signature.parameters[key].kind is inspect.Parameter.VAR_KEYWORD:
                        named.update(value)
                    else:
                        named[key] = value
                # Two independent copies made now: what is checked is what runs,
                # even if the caller changes a list while an approval is pending.
                try:
                    text = json.dumps(named, allow_nan=False)
                except (TypeError, ValueError) as exc:
                    raise GuardError(f"{name}: arguments must be plain JSON values ({exc})") from exc
                checked = {k: v for k, v in json.loads(text).items() if v is not None}
                return checked, json.loads(text)

            if inspect.iscoroutinefunction(func):

                @functools.wraps(func)
                async def guarded_async(*args: P.args, **kwargs: P.kwargs) -> Any:
                    checked, frozen = freeze(args, kwargs)
                    decision = await asyncio.to_thread(self.authorize, name, checked)
                    try:
                        output = await func(**frozen)  # type: ignore[call-arg]
                    except BaseException as exc:
                        await asyncio.to_thread(self._report_quietly, decision, False, repr(exc))
                        raise
                    await asyncio.to_thread(self._report_or_withhold, decision, output)
                    return output

                return guarded_async  # type: ignore[return-value]

            @functools.wraps(func)
            def guarded(*args: P.args, **kwargs: P.kwargs) -> R:
                checked, frozen = freeze(args, kwargs)
                decision = self.authorize(name, checked)
                try:
                    output = func(**frozen)  # type: ignore[call-arg]
                except BaseException as exc:
                    self._report_quietly(decision, False, repr(exc))
                    raise
                self._report_or_withhold(decision, output)
                return output

            return guarded

        return wrap

    def _report_or_withhold(self, decision: Decision, output: Any) -> None:
        try:
            self.report(decision, True, output)
        except GuardError as exc:
            raise ResultNotReported(
                f"the action ran, but its output could not be scanned: {exc}", output
            ) from exc

    def _report_quietly(self, decision: Decision, ok: bool, output: Any) -> None:
        try:
            self.report(decision, ok, output)
        except GuardError:
            pass


def _jsonable(value: Any) -> Any:
    try:
        text = json.dumps(value, allow_nan=False)
    except (TypeError, ValueError):
        text = json.dumps(str(value))
    if len(text) > 400_000:  # keep the start and the end; the gateway caps bodies
        plain = value if isinstance(value, str) else text
        return plain[:300_000] + "\n[...]\n" + plain[-50_000:]
    return json.loads(text)
