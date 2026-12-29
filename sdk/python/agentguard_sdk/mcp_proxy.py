"""MCP proxy: enforce AgentGuard decisions between an MCP client and a stdio server.

    AGENTGUARD_URL=http://127.0.0.1:7450 AGENTGUARD_API_KEY=ag_... \\
      python -m agentguard_sdk.mcp_proxy --name files -- python my_server.py

Put this command where the client configuration had `python my_server.py`. A tool
`read` on this server is checked as `mcp.files.read`.

Requests are allow-listed by method. tools/call, resources/read and prompts/get
need a decision; list and session methods pass; anything else is refused, so a
method added to MCP later is blocked until someone has looked at it.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import fnmatch
import json
import os
import sys
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from . import ActionDenied, AgentGuard, Decision, GuardError

MAX_LINE = 8 * 1024 * 1024
GATED = {"tools/call", "resources/read", "prompts/get"}
PASSED = {
    "initialize", "ping", "tools/list", "resources/list", "resources/templates/list",
    "prompts/list", "completion/complete", "logging/setLevel",
}  # fmt: skip
Message = dict[str, Any]


class BadMessage(ValueError):
    pass


def parse(line: bytes) -> Message:
    def unique(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        out = dict(pairs)
        if len(out) != len(pairs):
            # The server's parser might pick the other value.
            raise BadMessage("duplicate key")
        return out

    try:
        message = json.loads(line, object_pairs_hook=unique)
    except BadMessage:
        raise
    except (ValueError, RecursionError) as exc:
        raise BadMessage("not valid JSON") from exc
    if not isinstance(message, dict):
        raise BadMessage("batches are not supported")
    return message


def log(text: str) -> None:
    print(f"[agentguard] {text}", file=sys.stderr, flush=True)


class Proxy:
    def __init__(self, guard: AgentGuard, name: str, to_client: asyncio.StreamWriter) -> None:
        self.guard = guard
        self.name = name
        self.to_client = to_client
        self.server: asyncio.subprocess.Process | None = None
        self.held: dict[Any, asyncio.Task[None]] = {}  # waiting for a decision
        self.running: dict[Any, Decision] = {}  # forwarded, result not seen yet
        self.listing: set[Any] = set()
        self.pool = ThreadPoolExecutor(64, thread_name_prefix="agentguard")

    async def thread(self, call: Callable[..., Any], *args: Any) -> Any:
        return await asyncio.get_running_loop().run_in_executor(self.pool, call, *args)

    async def send_client(self, message: Message) -> None:
        self.to_client.write(json.dumps(message, ensure_ascii=False).encode() + b"\n")
        await self.to_client.drain()

    async def send_server(self, message: Message) -> None:
        # Always our own serialisation, never the client's bytes: the server gets
        # exactly the message that was checked.
        assert self.server
        assert self.server.stdin
        self.server.stdin.write(json.dumps(message, ensure_ascii=False).encode() + b"\n")
        await self.server.stdin.drain()

    async def fail(self, request_id: Any, code: int, text: str) -> None:
        await self.send_client({"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": text}})

    async def refuse(self, request: Message, text: str) -> None:
        if request["method"] == "tools/call":
            # A tool error, not a protocol error, so the model can read the reason.
            result = {
                "content": [{"type": "text", "text": f"Blocked by AgentGuard: {text}"}],
                "isError": True,
            }
            await self.send_client({"jsonrpc": "2.0", "id": request["id"], "result": result})
        else:
            await self.fail(request["id"], -32000, f"Blocked by AgentGuard: {text}")

    # --- client to server ---

    async def from_client(self, line: bytes) -> None:
        try:
            message = parse(line)
        except BadMessage as exc:
            await self.fail(None, -32700, f"refused: {exc}")
            return
        method, request_id = message.get("method"), message.get("id")
        if method is None:  # an answer to a request the server made
            await self.send_server(message)
        elif request_id is None:
            await self.notification(message)
        elif not isinstance(request_id, (str, int)) or isinstance(request_id, bool):
            await self.fail(None, -32600, "refused: request id must be text or a number")
        elif request_id in self.held or request_id in self.running or request_id in self.listing:
            await self.fail(request_id, -32600, "refused: this request id is still in use")
        elif method in GATED:
            self.held[request_id] = asyncio.create_task(self.gated(message))
        elif method in PASSED:
            if method == "tools/list":
                self.listing.add(request_id)
            await self.send_server(message)
        else:
            await self.fail(request_id, -32601, f"AgentGuard does not pass the method {str(method)[:80]!r}")

    async def notification(self, message: Message) -> None:
        method = message["method"]
        if method == "notifications/cancelled":
            target = (message.get("params") or {}).get("requestId")
            task = self.held.get(target) if isinstance(target, (str, int)) else None
            if task:
                task.cancel()  # never reached the server, so nothing to tell it
                return
        if isinstance(method, str) and method.startswith("notifications/"):
            await self.send_server(message)
        else:
            log(f"dropped a {str(method)[:80]!r} message without an id")

    def action(self, request: Message) -> tuple[str, dict[str, Any], Message]:
        """(tool name to check, arguments to check, params to forward)"""
        params = request.get("params")
        if not isinstance(params, dict):
            raise ActionDenied("params must be an object")
        token = (
            (params.get("_meta") or {}).get("progressToken")
            if isinstance(params.get("_meta"), dict)
            else None
        )
        meta: Message = {} if token is None else {"_meta": {"progressToken": token}}
        # Only fields that were checked are forwarded.
        if request["method"] == "resources/read":
            uri = {"uri": params.get("uri")}
            return f"mcp.{self.name}.resources.read", uri, {**uri, **meta}
        name, args = params.get("name"), params.get("arguments")
        if not isinstance(name, str) or not isinstance(args if args is not None else {}, dict):
            raise ActionDenied("a call needs a text 'name' and object 'arguments'")
        prefix = "prompts." if request["method"] == "prompts/get" else ""
        forward = {"name": name, **({} if args is None else {"arguments": args}), **meta}
        return f"mcp.{self.name}.{prefix}{name}", args or {}, forward

    async def gated(self, request: Message) -> None:
        request_id = request["id"]
        decision: Decision | None = None
        try:
            tool, args, forward = self.action(request)
            decision = await self.thread(self.guard.check, tool, args)
            if decision.decision == "deny":
                raise ActionDenied(decision.reason)
            if decision.decision == "require_approval":
                log(f"{tool} is waiting for approval ({decision.approval_id}): {decision.reason}")
                status, note = "pending", ""
                while status == "pending":
                    status, note = await self.thread(self.guard.poll, decision, 20.0)
                if status != "approved":
                    raise ActionDenied(f"approval {status}" + (f" ({note})" if note else ""))
                await self.thread(self.guard.claim, decision, tool, args)
            self.running[request_id] = decision
            await self.send_server(
                {"jsonrpc": "2.0", "id": request_id, "method": request["method"], "params": forward}
            )
        except asyncio.CancelledError:
            if decision:
                with contextlib.suppress(GuardError):
                    await self.thread(self.guard.cancel, decision)
        except GuardError as exc:
            await self.refuse(request, str(exc))
        finally:
            self.held.pop(request_id, None)

    # --- server to client ---

    async def from_server(self, line: bytes) -> None:
        try:
            message = parse(line)
        except BadMessage as exc:
            log(f"dropped a server message: {exc}")
            return
        request_id = message.get("id")
        if "method" not in message and isinstance(request_id, (str, int)):
            if request_id in self.running:
                decision = self.running.pop(request_id)
                failed = "error" in message or bool((message.get("result") or {}).get("isError"))
                output = message.get("result", message.get("error"))
                try:
                    await self.thread(self.guard.report, decision, not failed, output)
                except GuardError as exc:
                    await self.fail(
                        request_id, -32000, f"AgentGuard withheld the output: it could not be scanned ({exc})"
                    )
                    return
            elif request_id in self.listing:
                self.listing.discard(request_id)
                if isinstance(message.get("result"), dict):
                    try:
                        message["result"]["tools"] = await self.visible(message["result"].get("tools") or [])
                    except GuardError as exc:
                        await self.fail(
                            request_id, -32000, f"AgentGuard could not check the tool list: {exc}"
                        )
                        return
        await self.send_client(message)

    async def visible(self, tools: list[Any]) -> list[Any]:
        """Hide tools without a grant and tools whose description reads like an
        injection. Hiding is a convenience; the check on tools/call is the rule."""
        granted = (await self.thread(self.guard.whoami))["tools"]
        kept = []
        for tool in tools:
            name = f"mcp.{self.name}.{tool.get('name')}"
            if not any(fnmatch.fnmatchcase(name, pattern) for pattern in granted):
                continue
            report = await self.thread(self.guard.scan, json.dumps(tool, ensure_ascii=False))
            if report["level"] == "high":
                log(
                    f"hid {name}: its description looks like a prompt injection ({', '.join(report['rules'])})"
                )
                continue
            kept.append(tool)
        return kept

    # --- lifecycle ---

    async def run(self, command: list[str], from_client: asyncio.StreamReader) -> int:
        # The server must not learn the key that authorises calls to it.
        env = {k: v for k, v in os.environ.items() if k != "AGENTGUARD_API_KEY"}
        self.server = await asyncio.create_subprocess_exec(
            *command, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, env=env, limit=MAX_LINE
        )
        assert self.server.stdout
        down = asyncio.create_task(pump(self.server.stdout, self.from_server))
        up = asyncio.create_task(pump(from_client, self.from_client))
        await asyncio.wait({up, down}, return_when=asyncio.FIRST_COMPLETED)
        for task in list(self.held.values()):
            task.cancel()
        if self.server.returncode is None:
            assert self.server.stdin
            self.server.stdin.close()
            try:
                await asyncio.wait_for(self.server.wait(), 5)
            except TimeoutError:
                self.server.kill()
        for task in (up, down):
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        self.pool.shutdown(wait=False, cancel_futures=True)
        return self.server.returncode or 0


async def pump(reader: asyncio.StreamReader, handle: Callable[[bytes], Any]) -> None:
    while True:
        try:
            line = await reader.readline()
        except ValueError:
            log(f"closing: a message was larger than {MAX_LINE} bytes")
            return
        if not line:
            return
        if line.strip():
            await handle(line)


async def amain(options: argparse.Namespace) -> int:
    url, key = os.environ.get("AGENTGUARD_URL", "http://127.0.0.1:7450"), os.environ.get("AGENTGUARD_API_KEY")
    if not key:
        log("AGENTGUARD_API_KEY is not set")
        return 2
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader(limit=MAX_LINE)
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    transport, protocol = await loop.connect_write_pipe(asyncio.streams.FlowControlMixin, sys.stdout)
    writer = asyncio.StreamWriter(transport, protocol, None, loop)
    with AgentGuard(
        url, key, session=options.session or f"mcp-{options.name}-{uuid.uuid4().hex[:8]}"
    ) as guard:
        return await Proxy(guard, options.name, writer).run(options.command, reader)


def main() -> int:
    parser = argparse.ArgumentParser(
        prog="agentguard_sdk.mcp_proxy", description="AgentGuard proxy for a stdio MCP server"
    )
    parser.add_argument("--name", required=True, help="server name used in tool names: mcp.<name>.<tool>")
    parser.add_argument("--session", help="session id shown in the dashboard")
    parser.add_argument("command", nargs="+", help="the MCP server command, after --")
    return asyncio.run(amain(parser.parse_args()))


if __name__ == "__main__":
    raise SystemExit(main())
