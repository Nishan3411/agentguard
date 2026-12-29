"""Passwords, API keys and session tokens."""

from __future__ import annotations

import hashlib
import hmac
import os
import re
import secrets
from pathlib import Path

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

_hasher = PasswordHasher()  # argon2id, RFC 9106 low-memory profile
_DUMMY = _hasher.hash("agentguard-no-such-user")
_KEY = re.compile(r"ag_([0-9a-f]{12})_([A-Za-z0-9_-]{43})")


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(stored: str | None, password: str) -> bool:
    """Runs the same work for unknown users, so timing does not reveal them."""
    try:
        return _hasher.verify(stored or _DUMMY, password) and stored is not None
    except (VerificationError, InvalidHashError):
        return False


def digest(secret: str) -> str:
    """API keys and session tokens carry 256 random bits, so guessing is not a
    threat and a fast hash is right: argon2 here would add ~30 ms per decision."""
    return hashlib.sha256(secret.encode()).hexdigest()


def new_agent_key() -> tuple[str, str, str]:
    """(key id, full key shown once, digest to store)"""
    key_id = secrets.token_hex(6)
    secret = secrets.token_urlsafe(32)
    return key_id, f"ag_{key_id}_{secret}", digest(secret)


def split_agent_key(value: str) -> tuple[str, str] | None:
    match = _KEY.fullmatch(value)
    return (match.group(1), match.group(2)) if match else None


def same(a: str, b: str) -> bool:
    return hmac.compare_digest(a, b)


def write_private(path: Path, data: bytes) -> None:
    """Create a file readable by its owner only; never overwrite."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as handle:
        handle.write(data)


def load_or_create_key(path: Path) -> bytes:
    try:
        return bytes.fromhex(path.read_text().strip())
    except FileNotFoundError:
        key = secrets.token_bytes(32)
        write_private(path, key.hex().encode())
        return key
