"""Builds the TypeScript SDK and runs its own tests against a real server."""

import os
import shutil
import subprocess
from pathlib import Path

import pytest

from tests.conftest import EMAIL_GRANT

SDK = Path(__file__).parent.parent / "sdk" / "typescript"


@pytest.mark.skipif(not (SDK / "node_modules").exists(), reason="run `npm ci` in sdk/typescript first")
def test_typescript_sdk(server, new_agent, approver):
    npm = shutil.which("npm")
    assert npm
    env = {
        **os.environ,
        "GATEWAY": server.url,
        "AGENT_KEY": new_agent(EMAIL_GRANT).key,
        "APPROVER_COOKIE": f"agentguard_session={approver.http.cookies['agentguard_session']}",
    }
    run = subprocess.run([npm, "test"], cwd=SDK, env=env, capture_output=True, text=True, timeout=120)
    assert run.returncode == 0, run.stdout + run.stderr
    assert "fail 0" in run.stdout
