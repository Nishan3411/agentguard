"""Strict JSON parsing and the canonical action hash.

An approval is only as good as the thing it is bound to. Two parsers that
disagree about the same bytes are a classic bypass (approve one value, run the
other), so anything ambiguous is rejected here instead of being interpreted.
"""

from __future__ import annotations

import hashlib
import json
import math
from typing import Any

MAX_DEPTH = 12
MAX_NODES = 5_000
MAX_STRING = 512 * 1024
MAX_SAFE_INT = 2**53 - 1


class MalformedRequest(ValueError):
    """The payload is ambiguous or outside the accepted limits."""


def _no_duplicates(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in pairs:
        if key in out:
            raise MalformedRequest(f"duplicate JSON key: {key[:60]!r}")
        out[key] = value
    return out


def _no_constants(name: str) -> Any:
    raise MalformedRequest(f"non-finite number: {name}")


def parse_strict(raw: bytes | str) -> Any:
    """Parse JSON, refusing duplicate keys, NaN, lone surrogates and huge trees."""
    try:
        text = raw.decode("utf-8") if isinstance(raw, bytes) else raw
        value = json.loads(text, object_pairs_hook=_no_duplicates, parse_constant=_no_constants)
    except MalformedRequest:
        raise
    except RecursionError as exc:
        raise MalformedRequest("nested too deeply") from exc
    except ValueError as exc:
        raise MalformedRequest("body is not valid UTF-8 JSON") from exc
    validate_tree(value)
    return value


def validate_tree(value: Any) -> None:
    nodes = 0
    stack: list[tuple[Any, int]] = [(value, 0)]
    while stack:
        node, depth = stack.pop()
        nodes += 1
        if nodes > MAX_NODES:
            raise MalformedRequest(f"more than {MAX_NODES} values")
        if depth > MAX_DEPTH:
            raise MalformedRequest(f"nested deeper than {MAX_DEPTH} levels")
        if isinstance(node, str):
            _check_string(node)
        elif isinstance(node, bool) or node is None:
            pass
        elif isinstance(node, int):
            # Above 2^53 a JavaScript tool would silently see a different number.
            if abs(node) > MAX_SAFE_INT:
                raise MalformedRequest("integer outside the safe range (2^53 - 1)")
        elif isinstance(node, float):
            if not math.isfinite(node):
                raise MalformedRequest("non-finite number")
        elif isinstance(node, dict):
            for key, child in node.items():
                if not isinstance(key, str):
                    raise MalformedRequest("object keys must be strings")
                _check_string(key)
                stack.append((child, depth + 1))
        elif isinstance(node, list):
            stack.extend((child, depth + 1) for child in node)
        else:
            raise MalformedRequest(f"unsupported type: {type(node).__name__}")


def _check_string(text: str) -> None:
    if len(text) > MAX_STRING:
        raise MalformedRequest(f"string longer than {MAX_STRING} characters")
    if any(0xD800 <= ord(c) <= 0xDFFF for c in text) if not text.isascii() else False:
        raise MalformedRequest("lone surrogate in string")


def canonical_bytes(value: Any) -> bytes:
    """Sorted keys, no whitespace, UTF-8. No Unicode normalisation: the hash
    covers exactly what the tool will receive, look-alike characters included."""
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False
    ).encode("utf-8")


def action_hash(agent_id: str, session: str, tool: str, args: Any) -> str:
    """Identity of one proposed action. Changing any argument changes it."""
    payload = {"v": 1, "agent": agent_id, "session": session, "tool": tool, "args": args}
    return hashlib.sha256(canonical_bytes(payload)).hexdigest()
