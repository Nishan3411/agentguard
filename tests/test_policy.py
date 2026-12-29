import itertools
import random
from pathlib import Path

import pytest

from agentguard.policy import Policy, PolicyError

DEFAULT = Path(__file__).parent.parent / "policies" / "default.yaml"


def facts(**changes):
    base = {
        "agent": {"id": "a", "name": "jarvis", "tags": ["assistant"]},
        "tool": "email.send",
        "args": {},
        "signals": {
            "sensitive": {"types": [], "count": 0, "max_severity": "none"},
            "label": "public",
            "injection": {"score": 0.0, "level": "low"},
            "obfuscation": [],
        },
        "destinations": {"emails": [], "domains": [], "paths": []},
        "session": {
            "label": "public",
            "injection_level": "low",
            "sensitive_severity": "none",
            "sensitive_types": [],
        },
        "time": {"hour": 10, "weekday": 1},
    }
    for path, value in changes.items():
        node = base
        *parents, last = path.split("__")
        for part in parents:
            node = node[part]
        node[last] = value
    return base


def policy(rules, head="version: 1\n"):
    return Policy.parse(head + "rules:\n" + rules)


def test_default_is_deny():
    p = policy("  - {id: a, effect: allow, tools: files.read}\n")
    result = p.evaluate(facts())
    assert (result.effect, result.rule_id) == ("deny", None)
    assert result.trace[0]["skipped"] == "tool"


def test_deny_overrides_in_every_order():
    rules = [
        "  - {id: open, effect: allow, tools: '*'}\n",
        "  - {id: ask, effect: require_approval, tools: '*'}\n",
        "  - {id: closed, effect: deny, tools: 'email.*'}\n",
    ]
    for order in itertools.permutations(rules):
        assert policy("".join(order)).evaluate(facts()).rule_id == "closed"
    for order in itertools.permutations(rules[:2]):
        assert policy("".join(order)).evaluate(facts()).rule_id == "ask"


def test_adding_a_deny_rule_never_loosens_a_decision():
    """Property check over random policies: deny is monotonic."""
    rng = random.Random(7)
    rank = {"deny": 0, "require_approval": 1, "allow": 2}
    for _ in range(300):
        rules = [
            f"  - {{id: r{i}, effect: {rng.choice(list(rank))}, tools: '{rng.choice(['*', 'email.*', 'files.*'])}', "
            f"when: {{field: time.hour, op: {rng.choice(['lt', 'gte'])}, value: {rng.randint(0, 23)}}}}}\n"
            for i in range(rng.randint(1, 6))
        ]
        f = facts(time__hour=rng.randint(0, 23))
        before = policy("".join(rules)).evaluate(f).effect
        extra = f"  - {{id: extra, effect: deny, tools: '*', when: {{field: time.hour, op: gte, value: {rng.randint(0, 23)}}}}}\n"
        rules.insert(rng.randint(0, len(rules)), extra)
        assert rank[policy("".join(rules)).evaluate(f).effect] <= rank[before]


def test_conditions_that_cannot_be_evaluated_count_against_the_agent():
    condition = "when: {field: args.amount, op: gt, value: 100}"
    p = policy(
        f"  - {{id: ok, effect: allow, tools: '*'}}\n  - {{id: big, effect: deny, tools: '*', {condition}}}\n"
    )
    assert p.evaluate(facts(args={"amount": 5})).effect == "allow"
    assert p.evaluate(facts(args={"amount": 500})).effect == "deny"
    result = p.evaluate(facts(args={"amount": "5"}))  # text where a number belongs
    assert result.effect == "deny"
    assert result.trace[1]["indeterminate"] is True
    only = policy(
        "  - {id: small, effect: allow, tools: '*', when: {field: args.amount, op: lt, value: 100}}\n"
    )
    assert only.evaluate(facts(args={"amount": "5"})).effect == "deny"


def test_not_does_not_turn_unknown_into_true():
    p = policy("  - {id: a, effect: allow, tools: '*', when: {not: {field: args.n, op: gt, value: 1}}}\n")
    assert p.evaluate(facts(args={"n": 0})).effect == "allow"
    assert p.evaluate(facts(args={"n": "zero"})).effect == "deny"


def test_tool_and_agent_scope_ignore_case_and_respect_tags():
    p = policy(
        "  - {id: all, effect: allow, tools: '*'}\n"
        "  - {id: mail, effect: deny, tools: 'EMAIL.*', agents: 'Jar*'}\n"
        "  - {id: tagged, effect: deny, tools: '*', tags: finance}\n"
    )
    assert p.evaluate(facts()).rule_id == "mail"
    assert p.evaluate(facts(tool="x")).rule_id == "all"
    assert p.evaluate(facts(tool="x", agent__tags=["finance"])).rule_id == "tagged"


def test_shortest_approval_window_wins():
    p = policy(
        "  - {id: a, effect: require_approval, tools: '*', approval_ttl: 600}\n"
        "  - {id: b, effect: require_approval, tools: '*', approval_ttl: 60}\n"
    )
    assert p.evaluate(facts()).ttl == 60


@pytest.mark.parametrize(
    ("source", "message"),
    [
        ("", "mapping"),
        ("version: 2\nrules: []", "version"),
        ("version: 1\nrules: []", "non-empty"),
        ("version: 1\nrules:\n  - {id: a, effect: permit, tools: '*'}", "effect"),
        ("version: 1\nrules:\n  - {id: a, effect: allow}", "tools"),
        ("version: 1\nrules:\n  - {id: a, effect: deny, tools: '*', wen: {}}", "unknown key 'wen'"),
        ("version: 1\nrules:\n  - {id: a, effect: deny, effect: allow, tools: '*'}", "duplicate key"),
        (
            "version: 1\nrules:\n  - {id: a, effect: deny, tools: '*'}\n  - {id: a, effect: deny, tools: '*'}",
            "twice",
        ),
        (
            "version: 1\nrules:\n  - {id: a, effect: deny, tools: '*', when: {field: x, op: like, value: 1}}",
            "operator",
        ),
        (
            "version: 1\nrules:\n  - {id: a, effect: deny, tools: '*', when: {field: x, op: eq, value: $nope}}",
            "variable",
        ),
        ("version: 1\nrules:\n  - {id: a, effect: deny, tools: '*', when: }", "condition"),
        ("version: 1\nrules:\n  - {id: a, effect: deny, tools: '*', when: {all: []}}", "non-empty"),
        (
            "version: 1\nrules:\n  - {id: a, effect: deny, tools: '*', when: {field: x, op: label_at_least, value: secret}}",
            "label",
        ),
        ("version: 1\nrules: !!python/object/apply:os.system ['id']", "YAML"),
        ("version: 1\nvars: {a: &x [1], b: *x}\nrules:\n  - {id: a, effect: deny, tools: '*'}", "alias"),
        ("version: 1\nrules:\n  - {id: a, effect: allow, tools: '*', approval_ttl: 60}", "approval_ttl"),
    ],
)
def test_bad_policies_are_refused_with_a_reason(source, message):
    with pytest.raises(PolicyError, match=message):
        Policy.parse(source)


def test_default_policy_decisions():
    p = Policy.parse(DEFAULT.read_text())
    outside = {"destinations__domains": ["evil.example"]}
    assert (
        p.evaluate(facts(destinations__domains=["mail.acme.example"], signals__label="confidential")).effect
        == "allow"
    )
    assert p.evaluate(facts(**outside)).effect == "allow"
    assert p.evaluate(facts(**outside, signals__label="confidential")).rule_id == "hold-confidential-external"
    assert (
        p.evaluate(facts(**outside, signals__sensitive__max_severity="critical")).rule_id
        == "deny-secrets-leaving"
    )
    assert p.evaluate(facts(**outside, session__label="restricted")).rule_id == "hold-after-confidential-read"
    assert p.evaluate(facts(session__injection_level="high")).rule_id == "hold-after-injected-content"
    assert p.evaluate(facts(tool="shell.exec")).rule_id == "deny-shell"
    assert p.evaluate(facts(tool="unheard.of")).effect == "deny"


def test_explanation_shows_the_values_compared():
    p = Policy.parse(DEFAULT.read_text())
    result = p.evaluate(facts(destinations__domains=["evil.example"], signals__label="confidential"))
    entry = next(t for t in result.trace if t["rule"] == "hold-confidential-external")
    assert (
        "signals.label label_at_least confidential (was confidential)"
        in entry["conditions"]["children"][0]["text"]
    )
