"""A small YAML policy engine: default deny, deny overrides, every rule explained.

Precedence is by effect, never by position: deny > require_approval > allow.
Reordering a file therefore cannot change a decision.

A condition can be true, false or indeterminate (the operator was given a type
it cannot compare). Indeterminate counts against the agent: it makes a deny or
require_approval rule match and stops an allow rule from matching.
"""

from __future__ import annotations

import fnmatch
import hashlib
import re
from dataclasses import dataclass, field
from typing import Any

import yaml

from .detect.sensitive import LABEL_RANK, SEVERITY
from .normalize import Rejected, domain_matches, path_within

EFFECTS = ("deny", "require_approval", "allow")
MISSING = object()
MAX_POLICY_BYTES = 256 * 1024


class PolicyError(ValueError):
    """The policy file is not valid. The message says where."""


class Indeterminate(Exception):
    """An operator could not be applied to the value it was given."""


# --- operators -------------------------------------------------------------


def _as_list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else [value]


def _number(value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise Indeterminate(f"expected a number, got {type(value).__name__}")
    return value


def _strings(value: Any) -> list[str]:
    items = _as_list(value)
    if not all(isinstance(v, str) for v in items):
        raise Indeterminate("expected text")
    return items


def _ranked(table: dict[str, int], value: Any) -> int:
    if not isinstance(value, str) or value not in table:
        raise Indeterminate(f"unknown level {str(value)[:40]!r}")
    return table[value]


def _outside(domains: Any, patterns: Any) -> bool:
    try:
        return any(
            not any(domain_matches(d.rsplit("@", 1)[-1], p) for p in _strings(patterns))
            for d in _strings(domains)
        )
    except Rejected as exc:
        raise Indeterminate(str(exc)) from exc


def _under(paths: Any, prefixes: Any) -> bool:
    try:
        return any(
            path_within(path, prefix, fold_case=True)
            for path in _strings(paths)
            for prefix in _strings(prefixes)
        )
    except Rejected as exc:
        raise Indeterminate(str(exc)) from exc


def _glob(value: Any, patterns: Any) -> bool:
    return any(
        fnmatch.fnmatchcase(v.casefold(), p.casefold()) for v in _strings(value) for p in _strings(patterns)
    )


OPERATORS: dict[str, Any] = {
    "eq": lambda a, b: a == b and isinstance(a, bool) == isinstance(b, bool),
    "ne": lambda a, b: a != b,
    "in": lambda a, b: a in _as_list(b),
    "not_in": lambda a, b: a not in _as_list(b),
    "contains_any": lambda a, b: any(item in _as_list(a) for item in _as_list(b)),
    "gt": lambda a, b: _number(a) > _number(b),
    "gte": lambda a, b: _number(a) >= _number(b),
    "lt": lambda a, b: _number(a) < _number(b),
    "lte": lambda a, b: _number(a) <= _number(b),
    "glob": _glob,
    "any_outside_domains": _outside,
    "all_within_domains": lambda a, b: bool(_as_list(a)) and not _outside(a, b),
    "under_path": _under,
    "label_at_least": lambda a, b: _ranked(LABEL_RANK, a) >= _ranked(LABEL_RANK, b),
    "severity_at_least": lambda a, b: _ranked(SEVERITY, a) >= _ranked(SEVERITY, b),
    "level_at_least": lambda a, b: (
        _ranked({"low": 0, "medium": 1, "high": 2}, a) >= _ranked({"low": 0, "medium": 1, "high": 2}, b)
    ),
}


# --- model -------------------------------------------------------------------


@dataclass(frozen=True)
class Rule:
    id: str
    effect: str
    tools: tuple[str, ...]
    agents: tuple[str, ...]
    tags: tuple[str, ...]
    when: dict[str, Any] | None
    reason: str
    ttl: int | None


@dataclass
class Condition:
    """One node of an evaluated condition tree, kept for the explanation."""

    text: str
    result: bool | None
    children: list[Condition] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"text": self.text, "result": self.result}
        if self.children:
            out["children"] = [c.as_dict() for c in self.children]
        return out


@dataclass
class PolicyDecision:
    effect: str
    rule_id: str | None
    reason: str
    ttl: int | None
    trace: list[dict[str, Any]]

    @property
    def matched(self) -> list[str]:
        return [t["rule"] for t in self.trace if t["matched"]]


_RULE_KEYS = {"id", "effect", "tools", "agents", "tags", "when", "reason", "approval_ttl"}
_ID = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")


class _UniqueKeyLoader(yaml.SafeLoader):
    """SafeLoader that refuses duplicate mapping keys and aliases."""

    def compose_node(self, parent: Any, index: Any) -> Any:
        if self.check_event(yaml.events.AliasEvent):
            raise PolicyError("YAML aliases are not supported")
        return super().compose_node(parent, index)

    def construct_mapping(self, node: Any, deep: bool = False) -> dict[Any, Any]:
        seen = set()
        for key_node, _ in node.value:
            key = self.construct_object(key_node, deep=True)
            if key in seen:
                raise PolicyError(f"duplicate key '{key}' on line {key_node.start_mark.line + 1}")
            seen.add(key)
        return super().construct_mapping(node, deep)


class Policy:
    def __init__(self, name: str, variables: dict[str, Any], rules: list[Rule], source: str) -> None:
        self.name = name
        self.variables = variables
        self.rules = rules
        self.source = source
        self.sha256 = hashlib.sha256(source.encode()).hexdigest()

    # --- loading ---

    @classmethod
    def parse(cls, source: str) -> Policy:
        if len(source.encode("utf-8", "replace")) > MAX_POLICY_BYTES:
            raise PolicyError("policy file is larger than 256 KiB")
        try:
            doc = yaml.load(source, Loader=_UniqueKeyLoader)  # noqa: S506 - subclass of SafeLoader
        except yaml.YAMLError as exc:
            raise PolicyError(f"not valid YAML: {exc}") from exc
        except TypeError as exc:
            raise PolicyError("mapping keys must be plain text") from exc
        if not isinstance(doc, dict):
            raise PolicyError("a policy is a mapping with 'version' and 'rules'")
        unknown = set(doc) - {"version", "name", "vars", "rules"}
        if unknown:
            raise PolicyError(f"unknown top-level key: {sorted(map(str, unknown))[0]}")
        if doc.get("version") != 1:
            raise PolicyError("'version' must be 1")
        variables = doc.get("vars") or {}
        if not isinstance(variables, dict):
            raise PolicyError("'vars' must be a mapping")
        raw_rules = doc.get("rules")
        if not isinstance(raw_rules, list) or not raw_rules:
            raise PolicyError("'rules' must be a non-empty list")
        rules: list[Rule] = []
        for i, raw in enumerate(raw_rules):
            rule = cls._parse_rule(raw, i, variables)
            if any(r.id == rule.id for r in rules):
                raise PolicyError(f"rule id '{rule.id}' is used twice")
            rules.append(rule)
        return cls(str(doc.get("name", "unnamed")), variables, rules, source)

    @staticmethod
    def _parse_rule(raw: Any, index: int, variables: dict[str, Any]) -> Rule:
        where = f"rule {index + 1}"
        if not isinstance(raw, dict):
            raise PolicyError(f"{where}: must be a mapping")
        if not isinstance(raw.get("id"), str) or not _ID.fullmatch(raw["id"]):
            raise PolicyError(f"{where}: 'id' must be lower-case letters, digits and hyphens")
        where = f"rule '{raw['id']}'"
        unknown = set(raw) - _RULE_KEYS
        if unknown:
            # A typo such as "wen:" must not silently widen a rule.
            raise PolicyError(f"{where}: unknown key '{sorted(map(str, unknown))[0]}'")
        if raw.get("effect") not in EFFECTS:
            raise PolicyError(f"{where}: 'effect' must be one of {', '.join(EFFECTS)}")
        if "tools" not in raw:
            raise PolicyError(f"{where}: 'tools' is required (use '*' for every tool)")
        lists: dict[str, tuple[str, ...]] = {}
        for key in ("tools", "agents", "tags"):
            values = _as_list(raw.get(key, "*"))
            if not values or not all(isinstance(v, str) and v for v in values):
                raise PolicyError(f"{where}: '{key}' must be text or a list of text")
            lists[key] = tuple(values)
        ttl = raw.get("approval_ttl")
        if ttl is not None and (not isinstance(ttl, int) or isinstance(ttl, bool) or not 5 <= ttl <= 86_400):
            raise PolicyError(f"{where}: 'approval_ttl' must be 5 to 86400 seconds")
        if ttl is not None and raw["effect"] != "require_approval":
            raise PolicyError(f"{where}: 'approval_ttl' only applies to require_approval")
        when = raw.get("when")
        if "when" in raw:
            _validate_condition(when, variables, where)
        return Rule(
            raw["id"], raw["effect"], lists["tools"], lists["agents"], lists["tags"],
            when, str(raw.get("reason") or raw["id"]), ttl,
        )  # fmt: skip

    # --- evaluation ---

    def evaluate(self, facts: dict[str, Any]) -> PolicyDecision:
        trace: list[dict[str, Any]] = []
        winners: dict[str, Rule] = {}
        for rule in self.rules:
            entry: dict[str, Any] = {"rule": rule.id, "effect": rule.effect, "matched": False}
            trace.append(entry)
            scope = self._scope_miss(rule, facts)
            if scope:
                entry["skipped"] = scope
                continue
            if rule.when is None:
                matched = True
            else:
                condition = self._condition(rule.when, facts)
                entry["conditions"] = condition.as_dict()
                if condition.result is None:
                    entry["indeterminate"] = True
                    matched = rule.effect != "allow"
                else:
                    matched = condition.result
            entry["matched"] = matched
            if matched:
                winners.setdefault(rule.effect, rule)
        for effect in EFFECTS:
            if effect in winners:
                rule = winners[effect]
                ttl = rule.ttl
                if effect == "require_approval":
                    # Several rules may ask for approval; the shortest window wins.
                    ttls = [
                        r.ttl for r, t in zip(self.rules, trace, strict=True)
                        if t["matched"] and r.effect == effect and r.ttl
                    ]  # fmt: skip
                    ttl = min(ttls, default=None)
                return PolicyDecision(effect, rule.id, rule.reason, ttl, trace)
        return PolicyDecision("deny", None, "no rule allows this action (default deny)", None, trace)

    @staticmethod
    def _scope_miss(rule: Rule, facts: dict[str, Any]) -> str | None:
        if not _glob(facts["tool"], list(rule.tools)):
            return "tool"
        if not _glob(facts["agent"]["name"], list(rule.agents)):
            return "agent"
        if rule.tags != ("*",) and not set(rule.tags) & set(facts["agent"].get("tags", [])):
            return "tags"
        return None

    def _condition(self, node: dict[str, Any], facts: dict[str, Any]) -> Condition:
        if "field" in node:
            return self._leaf(node, facts)
        key = next(iter(node))
        if key == "not":
            child = self._condition(node["not"], facts)
            return Condition("not", None if child.result is None else not child.result, [child])
        children = [self._condition(c, facts) for c in node[key]]
        results = [c.result for c in children]
        # Kleene logic: a definite answer beats an unknown one.
        if key == "all":
            result = False if False in results else None if None in results else True
        else:
            result = True if True in results else None if None in results else False
        return Condition(key, result, children)

    def _leaf(self, node: dict[str, Any], facts: dict[str, Any]) -> Condition:
        path, op = node["field"], node["op"]
        actual = lookup(facts, path)
        if op == "exists":
            wanted = node.get("value", True)
            found = actual is not MISSING and actual not in (None, [], "")
            return Condition(f"{path} {'exists' if wanted else 'does not exist'}", found is wanted)
        expected = resolve(node["value"], self.variables)
        shown = f"{path} {op} {_short(expected)}"
        if actual is MISSING or actual is None:
            return Condition(f"{shown} (field absent)", False)
        try:
            return Condition(f"{shown} (was {_short(actual)})", bool(OPERATORS[op](actual, expected)))
        except (Indeterminate, TypeError) as exc:
            return Condition(f"{shown} (cannot compare: {exc})", None)


def rule_lines(source: str) -> list[tuple[int, int]] | None:
    """First and last line (from 0) of every rule in a valid policy, or None when
    the rules are not written one below the other and cannot be cut apart by line."""
    root: Any = yaml.compose(source, Loader=_UniqueKeyLoader)
    rules = next(value for key, value in root.value if key.value == "rules")
    if rules.flow_style:
        return None
    text = source.splitlines()
    out = []
    for item in rules.value:
        first, last = item.start_mark.line, item.end_mark.line
        if last >= len(text) or not text[last][: item.end_mark.column].strip():
            last -= 1
        # The parser counts what follows a rule, blank lines and comments, to it.
        while last > first and (not text[last].strip() or text[last].lstrip().startswith("#")):
            last -= 1
        # "- " stands before the mapping, on the same line in any usual layout.
        if text[first].strip() == "-" or not text[first].lstrip().startswith("-"):
            return None
        out.append((first, last))
    return out


def _validate_condition(node: Any, variables: dict[str, Any], where: str, depth: int = 0) -> None:
    if depth > 8:
        raise PolicyError(f"{where}: conditions nested too deeply")
    if not isinstance(node, dict):
        raise PolicyError(f"{where}: a condition must be a mapping")
    if "field" in node:
        if set(node) - {"field", "op", "value"}:
            raise PolicyError(f"{where}: unexpected key in condition on '{node['field']}'")
        if not isinstance(node["field"], str):
            raise PolicyError(f"{where}: 'field' must be text")
        op = node.get("op")
        if op != "exists" and op not in OPERATORS:
            raise PolicyError(f"{where}: unknown operator '{op}'")
        if op != "exists" and "value" not in node:
            raise PolicyError(f"{where}: operator '{op}' needs a 'value'")
        if op == "exists" and not isinstance(node.get("value", True), bool):
            raise PolicyError(f"{where}: 'exists' takes true or false")
        resolved = resolve(node.get("value"), variables, where)
        if op == "label_at_least" and resolved not in LABEL_RANK:
            raise PolicyError(f"{where}: unknown label '{resolved}'")
        if op == "severity_at_least" and resolved not in SEVERITY:
            raise PolicyError(f"{where}: unknown severity '{resolved}'")
        if op == "level_at_least" and resolved not in ("low", "medium", "high"):
            raise PolicyError(f"{where}: unknown level '{resolved}'")
        return
    if len(node) != 1 or next(iter(node)) not in ("all", "any", "not"):
        raise PolicyError(f"{where}: a condition is one of 'all', 'any', 'not' or a 'field' test")
    key, value = next(iter(node.items()))
    if key == "not":
        _validate_condition(value, variables, where, depth + 1)
        return
    if not isinstance(value, list) or not value:
        raise PolicyError(f"{where}: '{key}' must be a non-empty list")
    for child in value:
        _validate_condition(child, variables, where, depth + 1)


def resolve(value: Any, variables: dict[str, Any], where: str = "policy") -> Any:
    if isinstance(value, str) and value.startswith("$"):
        if value[1:] not in variables:
            raise PolicyError(f"{where}: unknown variable '{value}'")
        return variables[value[1:]]
    return value


def lookup(facts: dict[str, Any], path: str) -> Any:
    node: Any = facts
    for part in path.split("."):
        if not isinstance(node, dict) or part not in node:
            return MISSING
        node = node[part]
    return node


def _short(value: Any) -> str:
    text = ", ".join(map(str, value)) if isinstance(value, list) else str(value)
    if isinstance(value, list):
        text = f"[{text}]"
    return text if len(text) <= 80 else text[:77] + "..."
