"""Settings. Every one comes from the environment; see .env.example."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


def _flag(name: str, default: bool = False) -> bool:
    value = os.environ.get(name)
    return default if value is None else value.strip().lower() in {"1", "true", "yes", "on"}


def _int(name: str, default: int, low: int, high: int) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw)
    except ValueError:
        raise SystemExit(f"{name} must be a whole number, got {raw!r}") from None
    if not low <= value <= high:
        raise SystemExit(f"{name} must be between {low} and {high}")
    return value


@dataclass
class Settings:
    data_dir: Path = Path(".agentguard")
    host: str = "127.0.0.1"
    port: int = 7450
    allowed_hosts: list[str] = field(default_factory=lambda: ["127.0.0.1", "localhost", "[::1]"])
    secure_cookies: bool = False
    session_hours: int = 12
    approval_ttl: int = 300
    max_pending_per_agent: int = 20
    taint_window: int = 1800
    four_eyes: bool = False
    max_body: int = 1024 * 1024
    trusted_proxy: str | None = None
    policy_file: Path | None = None
    opa_url: str | None = None
    sentinelx_url: str | None = None
    sentinelx_token: str | None = None
    web_dir: Path = Path(__file__).resolve().parent.parent / "web" / "out"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "agentguard.db"

    @property
    def audit_key_path(self) -> Path:
        return self.data_dir / "audit.key"

    @property
    def anchor_path(self) -> Path:
        return self.data_dir / "audit.anchor"

    @property
    def model_path(self) -> Path:
        return self.data_dir / "injection-model.json.gz"

    @classmethod
    def from_env(cls) -> Settings:
        env = os.environ
        settings = cls(
            data_dir=Path(env.get("AGENTGUARD_DATA_DIR", ".agentguard")),
            host=env.get("AGENTGUARD_HOST", "127.0.0.1"),
            port=_int("AGENTGUARD_PORT", 7450, 1, 65535),
            secure_cookies=_flag("AGENTGUARD_SECURE_COOKIES"),
            session_hours=_int("AGENTGUARD_SESSION_HOURS", 12, 1, 720),
            approval_ttl=_int("AGENTGUARD_APPROVAL_TTL", 300, 5, 86_400),
            max_pending_per_agent=_int("AGENTGUARD_MAX_PENDING", 20, 1, 10_000),
            taint_window=_int("AGENTGUARD_TAINT_WINDOW", 1800, 0, 604_800),
            four_eyes=_flag("AGENTGUARD_FOUR_EYES"),
            trusted_proxy=env.get("AGENTGUARD_TRUSTED_PROXY") or None,
            opa_url=env.get("AGENTGUARD_OPA_URL") or None,
            sentinelx_url=env.get("SENTINELX_URL") or None,
            sentinelx_token=env.get("SENTINELX_TOKEN") or None,
        )
        if env.get("AGENTGUARD_ALLOWED_HOSTS"):
            settings.allowed_hosts = [
                h.strip() for h in env["AGENTGUARD_ALLOWED_HOSTS"].split(",") if h.strip()
            ]
        if env.get("AGENTGUARD_POLICY_FILE"):
            settings.policy_file = Path(env["AGENTGUARD_POLICY_FILE"])
        if env.get("AGENTGUARD_WEB_DIR"):
            settings.web_dir = Path(env["AGENTGUARD_WEB_DIR"])
        return settings
