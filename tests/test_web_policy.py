"""The dashboard and the site explain policies in the browser with their own copy
of the rules engine. It must agree with the gateway, and what the builder writes
back must mean the same as what it read."""

import json
import random
import shutil
import subprocess
from pathlib import Path

import pytest

from agentguard.policy import Policy, rule_lines

ROOT = Path(__file__).parent.parent
DEFAULT = (ROOT / "policies" / "default.yaml").read_text()
AWKWARD = """version: 1
vars: {inside: ["acme.example", "*.acme.example"]}
rules:
  # keep me
  - id: nested
    effect: deny
    tools: ["email.*", web.post]
    agents: [jarvis, "ops-*"]
    reason: "Quotes: \\"yes\\", a # and a: colon"
    when:
      any:
        - not: {field: destinations.domains, op: all_within_domains, value: $inside}
        - all:
            - {field: args.amount, op: gt, value: 100}
            - not:
                any:
                  - {field: agent.tags, op: contains_any, value: [finance, "yes"]}
                  - {field: time.hour, op: lt, value: 7}
  - id: odd-types
    effect: require_approval
    tools: "*"
    tags: [demo]
    approval_ttl: 60
    when: {field: args.amount, op: gte, value: 50}
  - id: paths
    effect: allow
    tools: files.*
    when: {field: destinations.paths, op: under_path, value: [/docs, /tmp/a b]}
  - id: exists
    effect: allow
    tools: "*.send"
    when: {field: args.note, op: exists, value: false}
  - {id: flow, effect: allow, tools: x.y}
"""


def facts(r: random.Random) -> dict:
    level = r.choice(["low", "medium", "high"])
    return {
        "agent": {"name": r.choice(["jarvis", "ops-runner", "Other"]), "tags": r.sample(["demo", "finance", "yes"], r.randint(0, 3))},
        "tool": r.choice(["email.send", "web.post", "shell.exec", "files.read", "files.delete", "payments.create", "x.y", "crm.read"]),
        "args": r.choice([{}, {"amount": 60}, {"amount": 200.5}, {"amount": "many"}, {"note": "", "amount": None}, {"note": "n"}]),
        "signals": {
            "sensitive": {"types": [], "max_severity": r.choice(["none", "low", "medium", "high", "critical"])},
            "label": r.choice(["public", "internal", "confidential", "restricted"]),
            "injection": {"level": level}, "obfuscation": r.choice([[], ["bidi_control"], ["encoded_hex", "mixed_script"]]),
        },
        "destinations": {
            "domains": r.sample(["acme.example", "mail.acme.example", "evilacme.example", "northwind.example"], r.randint(0, 2)),
            "paths": r.choice([[], ["/docs/a.md"], ["/docs-private/a"], ["/DOCS/x", "/etc"], ["/tmp/a b/c"]]),
        },
        "session": {"label": r.choice(["public", "confidential"]), "injection_level": level, "sensitive_severity": r.choice(["none", "high"])},
        "time": {"hour": r.randint(0, 23)},
    }  # fmt: skip


def as_data(rule) -> dict:
    return {
        "id": rule.id, "effect": rule.effect, "tools": rule.tools, "agents": rule.agents, "tags": rule.tags,
        "when": rule.when, "reason": rule.reason, "approval_ttl": rule.ttl,
    }  # fmt: skip


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
@pytest.mark.parametrize("source", [DEFAULT, AWKWARD], ids=["default", "awkward"])
def test_the_browser_engine_agrees_with_the_gateway(source):
    policy, r = Policy.parse(source), random.Random(5)
    lines = rule_lines(source)
    cases = [facts(r) for _ in range(1500)]
    job = {
        "source": source, "vars": policy.variables, "facts": cases,
        "rules": [{**as_data(rule), "lines": lines[i]} for i, rule in enumerate(policy.rules)],
    }  # fmt: skip
    ran = subprocess.run(
        ["node", "scripts/policy-cases.ts"],
        cwd=ROOT / "web",
        input=json.dumps(job),
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert ran.returncode == 0, ran.stderr
    out = json.loads(ran.stdout)
    seen = set()
    for case, got in zip(cases, out["decisions"], strict=True):
        want = policy.evaluate(case)
        seen.add(want.rule_id)
        assert (got["effect"], got["rule"], got["matched"]) == (want.effect, want.rule_id, want.matched), case
        assert got["unclear"] == [t["rule"] for t in want.trace if t.get("indeterminate")]
    assert len(seen) >= 4
    for i, text in enumerate(out["rewritten"]):
        assert Policy.parse(text).rules == policy.rules, text
        assert ("# keep me" in text) == ("# keep me" in source)
        assert text.count("#") == source.count("#")
        assert Policy.parse(out["removed"][i]).rules == [x for k, x in enumerate(policy.rules) if k != i]
    assert [x.id for x in Policy.parse(out["added"]).rules] == [*(x.id for x in policy.rules), "added"]
