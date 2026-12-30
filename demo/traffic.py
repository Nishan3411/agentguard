"""Keep the demo office busy: five agents work against a running gateway.

    AGENTGUARD_DATA_DIR=.agentguard-demo python -m demo.traffic [--pace 6]

Needs the data directory written by `demo.history`. Held requests wait for you
in the dashboard. Nothing is ever sent: the tools are simulated. Stop with Ctrl-C.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import random
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "sdk" / "python"))

from agentguard_sdk import AgentGuard, GuardError, ResultNotReported

from .office import Step, pick


def simulated(output: str) -> Callable[..., str]:
    """A tool that does nothing. The SDK sends every parameter, defaults
    included, so the output must not be one."""

    def tool(**_: object) -> str:
        return output

    return tool


def work(url: str, key: str, session: str, steps: list[Step], pace: float) -> None:
    with AgentGuard(url, key, session=session) as guard:
        for step in steps:
            try:
                guard.tool(step.tool)(simulated(step.output))(**step.args)
                outcome = "ran"
            except (GuardError, ResultNotReported) as exc:
                outcome = f"not run: {exc}"
            print(f"{session:<16} {step.tool:<16} {outcome[:90]}", flush=True)
            time.sleep(pace)


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--url", default=os.environ.get("AGENTGUARD_URL", "http://127.0.0.1:7450"))
    parser.add_argument(
        "--data-dir", type=Path, default=Path(os.environ.get("AGENTGUARD_DATA_DIR", ".agentguard"))
    )
    parser.add_argument("--pace", type=float, default=6.0, help="seconds between two requests of one agent")
    options = parser.parse_args()
    file = options.data_dir / "demo-agents.json"
    if not file.is_file():
        raise SystemExit(f"{file} not found: run `python -m demo.history` first")
    keys, r = json.loads(file.read_text()), random.Random()
    slots = threading.BoundedSemaphore(4)  # so waiting requests do not pile up without end

    def job(agent: str, session: str, steps: list[Step]) -> None:
        with slots:
            work(options.url, keys[agent], session, steps, options.pace)

    with contextlib.suppress(KeyboardInterrupt):
        number = int(time.time()) % 100_000
        while True:
            number += 1
            with slots:
                pass  # wait for a free place before starting the next one
            threading.Thread(target=job, args=pick(r, number), daemon=True).start()
            time.sleep(options.pace * 2)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
