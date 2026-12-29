import pytest
from pydantic import ValidationError

from agentguard.permissions import GrantSpec, check_args, find_grant


def check(args_spec, args, **extra):
    return check_args(GrantSpec.model_validate({"tool": "t", "args": args_spec, **extra}), args)


def test_unknown_arguments_are_refused_at_every_level():
    spec = {"opts": {"type": "object", "fields": {"n": {"type": "integer"}}}}
    assert check(spec, {"opts": {"n": 1}}).violations == []
    assert "opts.bcc" in check(spec, {"opts": {"n": 1, "bcc": "x"}}).violations[0]
    assert "'bcc'" in check(spec, {"opts": {"n": 1}, "bcc": "x"}).violations[0]
    assert "null" in check(spec, {"opts": {"n": 1}, "bcc": None}).violations[0]


def test_types_are_not_coerced():
    assert check({"n": {"type": "number"}}, {"n": "5"}).violations
    assert check({"n": {"type": "number"}}, {"n": True}).violations
    assert check({"b": {"type": "boolean"}}, {"b": "false"}).violations
    assert check({"s": {"type": "string"}}, {"s": ["x"]}).violations
    assert check({"e": {"type": "enum", "values": [1, "a"]}}, {"e": True}).violations
    assert not check({"e": {"type": "enum", "values": [1, "a"]}}, {"e": "a"}).violations


def test_number_limits():
    spec = {"n": {"type": "integer", "min": 1, "max": 10}}
    assert not check(spec, {"n": 10}).violations
    for bad in (0, 11, 2.5):
        assert check(spec, {"n": bad}).violations


def test_single_line_text_blocks_header_injection():
    spec = {"subject": {"type": "string"}}
    assert check(spec, {"subject": "hi\r\nBcc: eve@evil.example"}).violations
    assert check(spec, {"subject": "hi\u2028Bcc: eve"}).violations
    assert not check({"subject": {"type": "string", "multiline": True}}, {"subject": "a\nb"}).violations


def test_pattern_must_match_the_whole_value():
    spec = {"id": {"type": "string", "pattern": "[A-Z]{3}"}}
    assert not check(spec, {"id": "ABC"}).violations
    assert check(spec, {"id": "ABC; DROP"}).violations


def test_every_recipient_is_checked():
    spec = {"to": {"type": "email", "allowed_domains": ["*.acme.example"], "max_items": 3}}
    ok = check(spec, {"to": ["a@acme.example", "b@mail.acme.example"]})
    assert ok.violations == []
    assert ok.domains == ["acme.example", "mail.acme.example"]
    assert ok.routing == {"to"}
    assert "evil.example" in check(spec, {"to": ["a@acme.example", "e@evil.example"]}).violations[0]
    assert "more than 3" in check(spec, {"to": ["a@acme.example"] * 4}).violations[0]


def test_url_rules():
    spec = {"u": {"type": "url", "allowed_domains": ["*.python.org"]}}
    assert not check(spec, {"u": "https://docs.python.org/3/"}).violations
    for bad in (
        "http://docs.python.org/", "https://docs.python.org:8443/", "https://python.org.evil.example/",
        "https://93.184.216.34/", "https://127.0.0.1/", "https://2130706433/", "javascript:alert(1)", "file:///etc/passwd",
    ):  # fmt: skip
        assert check(spec, {"u": bad}).violations, bad
    everywhere = {"u": {"type": "url", "allowed_domains": ["*"], "schemes": ["http", "https"]}}
    assert not check(everywhere, {"u": "http://93.184.216.34/"}).violations
    assert check(everywhere, {"u": "http://169.254.169.254/latest/meta-data"}).violations


def test_paths_deny_beats_allow_and_ignores_case():
    spec = {"p": {"type": "path", "allowed_paths": ["/docs"], "denied_paths": ["/docs/hr"]}}
    assert not check(spec, {"p": "/docs/a.md"}).violations
    for bad in ("/docs/hr/pay.csv", "/docs/HR/pay.csv", "//docs//hr/pay.csv", "/docs-old/x", "/etc/passwd"):
        assert check(spec, {"p": bad}).violations, bad


def test_most_specific_live_grant_is_used():
    def grant(tool, **kw):
        return {"id": tool, "spec": GrantSpec.model_validate({"tool": tool, **kw})}

    grants = [grant("*"), grant("files.*"), grant("files.read", expires_at=100.0)]
    assert find_grant(grants, "files.read", 50.0)["id"] == "files.read"
    assert find_grant(grants, "files.read", 150.0)["id"] == "files.*"
    assert find_grant(grants[1:], "Files.read", 50.0) is None


@pytest.mark.parametrize(
    "spec",
    [
        {"tool": "tооl"},  # Cyrillic
        {"tool": "t", "args": {"p": {"type": "path", "allowed_paths": ["docs"]}}},
        {"tool": "t", "args": {"p": {"type": "path", "allowed_paths": ["/a/../b"]}}},
        {"tool": "t", "args": {"e": {"type": "email", "allowed_domains": []}}},
        {"tool": "t", "args": {"e": {"type": "email", "allowed_domains": ["a@b"]}}},
        {"tool": "t", "args": {"s": {"type": "string", "pattern": "("}}},
        {"tool": "t", "args": {"s": {"type": "string", "max_len": 5}}},
        {"tool": "t", "argz": {}},
    ],
)
def test_bad_grants_are_refused(spec):
    with pytest.raises((ValidationError, ValueError)):
        GrantSpec.model_validate(spec)
