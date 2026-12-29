"""Optional second opinion from Open Policy Agent over its REST data API.

OPA can only tighten the built-in decision, and any failure is a deny. Tested
against a fake server that speaks the same API, not against a real OPA.
"""

from __future__ import annotations

from typing import Any

import httpx

EFFECTS = {"allow", "require_approval", "deny"}


class OpaClient:
    def __init__(self, base_url: str, path: str = "agentguard/decision", timeout: float = 2.0) -> None:
        self.url = f"{base_url.rstrip('/')}/v1/data/{path.strip('/')}"
        self._client = httpx.Client(timeout=timeout)

    def decide(self, facts: dict[str, Any]) -> tuple[str, str]:
        """(effect, reason) from {"result": {"effect": ..., "reason": ...}}."""
        try:
            response = self._client.post(self.url, json={"input": facts})
            response.raise_for_status()
            result = response.json().get("result")
        except (httpx.HTTPError, ValueError, AttributeError) as exc:
            return "deny", f"OPA did not answer ({type(exc).__name__}); failing closed"
        if not isinstance(result, dict) or result.get("effect") not in EFFECTS:
            return "deny", "OPA returned no usable decision; failing closed"
        return result["effect"], str(result.get("reason") or "OPA policy")[:300]

    def close(self) -> None:
        self._client.close()
