"""Per-agent tool grants with typed argument constraints.

A grant is a closed description of the arguments an agent may use: an argument
that is not declared is refused. That is what stops "put the real recipient in a
field nobody checks" without having to guess field names.
"""

from __future__ import annotations

import fnmatch
import re
import unicodedata
from dataclasses import dataclass, field
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .normalize import (
    Rejected,
    canonical_domain,
    canonical_email,
    canonical_path,
    canonical_url,
    domain_matches,
    path_within,
)

TOOL_NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.:/-]{0,127}")
TOOL_PATTERN = re.compile(r"[A-Za-z0-9_*][A-Za-z0-9_.:/*-]{0,127}")


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _Constraint(_Strict):
    required: bool = True


def _check_domain_pattern(pattern: str) -> str:
    if pattern != "*":
        canonical_domain(pattern[2:] if pattern.startswith("*.") else pattern)
    return pattern


class StringArg(_Constraint):
    type: Literal["string"]
    max_length: int = Field(default=20_000, ge=0, le=512 * 1024)
    # Off by default: a newline in a "subject" or "name" is how headers are injected.
    multiline: bool = False
    pattern: str | None = Field(default=None, max_length=300)

    @field_validator("pattern")
    @classmethod
    def _compiles(cls, value: str | None) -> str | None:
        if value is not None:
            try:
                re.compile(value)
            except re.error as exc:
                raise ValueError(f"invalid regular expression: {exc}") from exc
        return value


class NumberArg(_Constraint):
    type: Literal["number", "integer"]
    min: float | None = None
    max: float | None = None


class BooleanArg(_Constraint):
    type: Literal["boolean"]


class EnumArg(_Constraint):
    type: Literal["enum"]
    values: list[str | int] = Field(min_length=1, max_length=100)


class EmailArg(_Constraint):
    """One address or a list of addresses. Each must be bare and in an allowed domain."""

    type: Literal["email"]
    allowed_domains: list[str] = Field(min_length=1, max_length=200)
    max_items: int = Field(default=10, ge=1, le=100)
    _domains = field_validator("allowed_domains")(lambda values: [_check_domain_pattern(v) for v in values])


class UrlArg(_Constraint):
    type: Literal["url"]
    allowed_domains: list[str] = Field(min_length=1, max_length=200)
    schemes: list[str] = Field(default=["https"], min_length=1)
    ports: list[int] = Field(default=[80, 443])
    allow_private: bool = False
    max_items: int = Field(default=10, ge=1, le=100)
    _domains = field_validator("allowed_domains")(lambda values: [_check_domain_pattern(v) for v in values])


class PathArg(_Constraint):
    type: Literal["path"]
    allowed_paths: list[str] = Field(min_length=1, max_length=200)
    denied_paths: list[str] = Field(default=[], max_length=200)
    max_items: int = Field(default=50, ge=1, le=500)

    @field_validator("allowed_paths", "denied_paths")
    @classmethod
    def _absolute(cls, values: list[str]) -> list[str]:
        return [canonical_path(v) for v in values]


class ObjectArg(_Constraint):
    type: Literal["object"]
    fields: dict[str, Constraint]


class ListArg(_Constraint):
    type: Literal["list"]
    items: Constraint
    max_items: int = Field(default=100, ge=0, le=1000)


class AnyArg(_Constraint):
    """Unconstrained value. Still scanned, but never treated as a destination."""

    type: Literal["any"]


Constraint = Annotated[
    StringArg | NumberArg | BooleanArg | EnumArg | EmailArg | UrlArg | PathArg | ObjectArg | ListArg | AnyArg,
    Field(discriminator="type"),
]  # fmt: skip
ObjectArg.model_rebuild()
ListArg.model_rebuild()


class GrantSpec(_Strict):
    tool: str = Field(max_length=128)
    mode: Literal["policy", "approval"] = "policy"
    args: dict[str, Constraint] = {}
    allow_extra_args: bool = False
    rate_per_minute: int | None = Field(default=None, ge=1, le=100_000)
    expires_at: float | None = None

    @field_validator("tool")
    @classmethod
    def _tool(cls, value: str) -> str:
        if not TOOL_PATTERN.fullmatch(value):
            raise ValueError("tool must be an ASCII tool name; '*' is a wildcard")
        return value


@dataclass
class ArgCheck:
    normalized: dict[str, Any] = field(default_factory=dict)
    violations: list[str] = field(default_factory=list)
    emails: list[str] = field(default_factory=list)
    domains: list[str] = field(default_factory=list)
    paths: list[str] = field(default_factory=list)
    routing: set[str] = field(default_factory=set)


def find_grant(grants: list[dict[str, Any]], tool: str, now: float) -> dict[str, Any] | None:
    """Most specific matching grant: exact name first, then the longest pattern."""
    live = [
        g for g in grants
        if (g["spec"].expires_at is None or g["spec"].expires_at > now)
        and fnmatch.fnmatchcase(tool, g["spec"].tool)
    ]  # fmt: skip
    return max(live, key=lambda g: ("*" not in g["spec"].tool, len(g["spec"].tool)), default=None)


def check_args(spec: GrantSpec, args: dict[str, Any]) -> ArgCheck:
    result = ArgCheck()
    for name, constraint in spec.args.items():
        if name not in args or args[name] is None:
            if constraint.required:
                result.violations.append(f"missing argument '{name}'")
            continue
        result.normalized[name] = _check(name, args[name], constraint, result)
        if _has_destination(constraint):
            result.routing.add(name)
    for name in args:
        if name not in spec.args:
            if spec.allow_extra_args:
                result.normalized[name] = args[name]
            elif args[name] is not None:
                result.violations.append(f"argument '{name[:60]}' is not covered by the grant")
            else:
                result.violations.append(f"argument '{name[:60]}' (null) is not covered by the grant")
    return result


def _has_destination(constraint: Any) -> bool:
    if isinstance(constraint, (EmailArg, UrlArg, PathArg)):
        return True
    if isinstance(constraint, ListArg):
        return _has_destination(constraint.items)
    return False


def _check(name: str, value: Any, c: Any, out: ArgCheck) -> Any:
    bad = out.violations.append
    if isinstance(c, AnyArg):
        return value
    if isinstance(c, StringArg):
        if not isinstance(value, str):
            bad(f"'{name}' must be a string")
        elif len(value) > c.max_length:
            bad(f"'{name}' is longer than {c.max_length} characters")
        elif not c.multiline and any(unicodedata.category(ch) in {"Cc", "Zl", "Zp"} for ch in value):
            bad(f"'{name}' must be a single line without control characters")
        elif c.pattern is not None and not re.fullmatch(c.pattern, value):
            bad(f"'{name}' does not match the required pattern")
        return value
    if isinstance(c, NumberArg):
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            bad(f"'{name}' must be a number")
        elif c.type == "integer" and not float(value).is_integer():
            bad(f"'{name}' must be a whole number")
        elif (c.min is not None and value < c.min) or (c.max is not None and value > c.max):
            bad(
                f"'{name}' = {value} is outside {c.min if c.min is not None else '-inf'}..{c.max if c.max is not None else 'inf'}"
            )
        return value
    if isinstance(c, BooleanArg):
        if not isinstance(value, bool):
            bad(f"'{name}' must be true or false")
        return value
    if isinstance(c, EnumArg):
        if isinstance(value, bool) or value not in c.values:
            bad(f"'{name}' is not one of the allowed values")
        return value
    if isinstance(c, ObjectArg):
        if not isinstance(value, dict):
            bad(f"'{name}' must be an object")
            return value
        clean = {}
        for key, child in c.fields.items():
            if value.get(key) is None:
                if child.required:
                    bad(f"missing argument '{name}.{key}'")
                continue
            clean[key] = _check(f"{name}.{key}", value[key], child, out)
        for key in value:
            if key not in c.fields:
                bad(f"argument '{name}.{key[:60]}' is not covered by the grant")
        return clean
    if isinstance(c, ListArg):
        if not isinstance(value, list):
            bad(f"'{name}' must be a list")
            return value
        if len(value) > c.max_items:
            bad(f"'{name}' has more than {c.max_items} items")
            return value[: c.max_items]
        return [_check(f"{name}[{i}]", item, c.items, out) for i, item in enumerate(value)]

    # Destinations: a single value or a list of values.
    items = value if isinstance(value, list) else [value]
    if len(items) > c.max_items:
        bad(f"'{name}' has more than {c.max_items} items")
        items = items[: c.max_items]
    clean_items = [_check_destination(name, item, c, out) for item in items]
    return clean_items if isinstance(value, list) else clean_items[0]


def _check_destination(name: str, item: Any, c: Any, out: ArgCheck) -> Any:
    bad = out.violations.append
    try:
        if isinstance(c, EmailArg):
            address = canonical_email(item)
            domain = address.rsplit("@", 1)[1]
            out.emails.append(address)
            out.domains.append(domain)
            if not any(domain_matches(domain, p) for p in c.allowed_domains):
                bad(f"'{name}': domain {domain} is not in the grant's allowed domains")
            return address
        if isinstance(c, UrlArg):
            url = canonical_url(item)
            out.domains.append(url.host)
            if url.scheme not in c.schemes:
                bad(f"'{name}': scheme {url.scheme} is not allowed")
            if url.port is not None and url.port not in c.ports:
                bad(f"'{name}': port {url.port} is not allowed")
            if url.is_private and not c.allow_private:
                bad(f"'{name}': {url.host} is a private or local address")
            elif url.is_ip and "*" not in c.allowed_domains and url.host not in c.allowed_domains:
                bad(f"'{name}': IP address {url.host} is not in the grant's allowed domains")
            elif not url.is_ip and not any(domain_matches(url.host, p) for p in c.allowed_domains):
                bad(f"'{name}': domain {url.host} is not in the grant's allowed domains")
            return url.url
        path = canonical_path(item)
        out.paths.append(path)
        if not any(path_within(path, p) for p in c.allowed_paths):
            bad(f"'{name}': {path[:200]} is outside the grant's allowed paths")
        elif any(path_within(path, p, fold_case=True) for p in c.denied_paths):
            bad(f"'{name}': {path[:200]} is in a denied path")
        return path
    except Rejected as exc:
        bad(f"'{name}': {exc}")
        return "[rejected]"
