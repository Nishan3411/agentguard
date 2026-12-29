"""Decision latency over HTTP against a real gateway process.

python -m eval.latency [requests per row]

Wall-clock times depend on what else the machine is doing. "cpu ms" is processor
time used by the gateway process per request, which depends on that far less.
"""

from __future__ import annotations

import os
import platform
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import httpx

from demo.gateway import LocalGateway

SENTENCE = "The quarterly review moved to Thursday and the agenda is attached. "
GRANTS: list[dict[str, Any]] = [
    {"tool": "files.read", "args": {"path": {"type": "path", "allowed_paths": ["/docs"]}}},
    {
        "tool": "email.send",
        "args": {
            "to": {"type": "email", "allowed_domains": ["*"]},
            "body": {"type": "string", "max_length": 100_000},
        },
    },
]
CASES = {
    "read, one path": ("files.read", {"path": "/docs/handbook/leave-policy.md"}),
    "email, 1 KB body": ("email.send", {"to": "meera@acme.example", "body": (SENTENCE * 20)[:1024]}),
    "email, 20 KB body": ("email.send", {"to": "meera@acme.example", "body": (SENTENCE * 400)[:20_480]}),
}


def percentile(values: list[float], q: float) -> float:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(len(ordered) * q))]


def cpu_seconds(pid: int) -> float:
    """Processor time a running process has used, from ps ([hh:]mm:ss)."""
    text = subprocess.run(
        ["ps", "-o", "time=", "-p", str(pid)], capture_output=True, text=True, check=True
    ).stdout  # fmt: skip
    total = 0.0
    for part in text.strip().split(":"):
        total = total * 60 + float(part)
    return total


def main() -> int:
    count = int(sys.argv[1]) if len(sys.argv) > 1 else 2000
    with tempfile.TemporaryDirectory() as folder:
        gateway = LocalGateway(Path(folder) / "data", 7461, demo=False).start()
        admin = gateway.person("admin")
        agent = admin.http.post("/api/agents", json={"name": "bench"}).json()
        for grant in GRANTS:
            admin.http.put(f"/api/agents/{agent['id']}/grants", json=grant).raise_for_status()
        headers = {"Authorization": f"Bearer {agent['api_key']}"}

        def client() -> httpx.Client:
            return httpx.Client(base_url=gateway.url, headers=headers, timeout=30)

        def timed(http: httpx.Client, tool: str, args: dict[str, Any]) -> float:
            started = time.perf_counter()
            response = http.post("/v1/actions", json={"tool": tool, "args": args, "session": "bench"})
            elapsed = (time.perf_counter() - started) * 1000
            assert response.json()["decision"] == "allow", response.text
            return elapsed

        assert gateway.process
        pid = gateway.process.pid
        load = ", ".join(f"{v:.0f}" for v in os.getloadavg())
        print(f"load average {load} on {os.cpu_count()} cores")
        print(
            f"{platform.platform()}, Python {platform.python_version()}, {count} requests a row (20 KB: a quarter)"
        )
        print(f"{'case':<34}{'p50 ms':>8}{'p95 ms':>8}{'p99 ms':>8}{'cpu ms':>8}{'req/s':>8}")
        with client() as http:
            floor = []
            used = cpu_seconds(pid)
            for _ in range(count):
                started = time.perf_counter()
                http.get("/healthz")
                floor.append((time.perf_counter() - started) * 1000)
            row("GET /healthz (HTTP floor)", floor, sum(floor) / 1000, cpu_seconds(pid) - used)
            for name, (tool, args) in CASES.items():
                n = count // 4 if "20 KB" in name else count
                for _ in range(50):
                    timed(http, tool, args)
                started, used = time.perf_counter(), cpu_seconds(pid)
                values = [timed(http, tool, args) for _ in range(n)]
                row(name, values, time.perf_counter() - started, cpu_seconds(pid) - used)

        def worker(_: int) -> list[float]:
            with client() as own:
                return [timed(own, *CASES["email, 1 KB body"]) for _ in range(count // 8)]

        started, used = time.perf_counter(), cpu_seconds(pid)
        with ThreadPoolExecutor(8) as pool:
            values = [v for part in pool.map(worker, range(8)) for v in part]
        row("email, 1 KB body, 8 clients", values, time.perf_counter() - started, cpu_seconds(pid) - used)
        started = time.perf_counter()
        result = admin.http.post("/api/audit/verify").json()
        print(
            f"audit verify: {result['entries']} entries in {time.perf_counter() - started:.2f} s, ok={result['ok']}"
        )
        gateway.stop()
    return 0


def row(name: str, values: list[float], seconds: float, cpu: float) -> None:
    cells = "".join(f"{percentile(values, q):>8.2f}" for q in (0.5, 0.95, 0.99))
    print(f"{name:<34}{cells}{cpu * 1000 / len(values):>8.2f}{len(values) / seconds:>8.0f}", flush=True)


if __name__ == "__main__":
    raise SystemExit(main())
