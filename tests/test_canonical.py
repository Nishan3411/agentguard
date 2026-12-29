import json

import pytest

from agentguard.canonical import MalformedRequest, action_hash, canonical_bytes, parse_strict


@pytest.mark.parametrize(
    ("body", "why"),
    [
        (b'{"to":"a","to":"b"}', "duplicate"),
        (b'{"a":{"x":1,"x":2}}', "duplicate"),
        (b'{"\\u0074o":"a","to":"b"}', "duplicate"),  # escaped spelling of the same key
        (b'{"n":NaN}', "non-finite"),
        (b'{"n":Infinity}', "non-finite"),
        (b'{"n":1e999}', "non-finite"),
        (b'{"n":9007199254740993}', "safe range"),
        (b'{"s":"\\ud800"}', "surrogate"),
        (b"\xff\xfe", "UTF-8"),
        (b"{", "UTF-8 JSON"),
        (b"[" * 14 + b"]" * 14, "deeper"),
        (b"[" * 200_000, "UTF-8 JSON|deeply"),
        (b"[" + b"1," * 5000 + b"1]", "more than"),
    ],
)
def test_ambiguous_or_huge_json_is_refused(body, why):
    with pytest.raises(MalformedRequest, match=why):
        parse_strict(body)


def test_valid_json_is_unchanged():
    value = {"a": [1, 2.5, None, True, "é\u200b"], "b": {}}
    assert parse_strict(json.dumps(value).encode()) == value


def test_hash_ignores_key_order_but_nothing_else():
    base = action_hash("agt", "s", "t", {"a": 1, "b": [1, 2]})
    assert base == action_hash("agt", "s", "t", {"b": [1, 2], "a": 1})
    different = [
        action_hash("agt2", "s", "t", {"a": 1, "b": [1, 2]}),
        action_hash("agt", "s2", "t", {"a": 1, "b": [1, 2]}),
        action_hash("agt", "s", "t2", {"a": 1, "b": [1, 2]}),
        action_hash("agt", "s", "t", {"a": 1, "b": [2, 1]}),
        action_hash("agt", "s", "t", {"a": "1", "b": [1, 2]}),
        action_hash("agt", "s", "t", {"a": True, "b": [1, 2]}),
        action_hash("agt", "s", "t", {"a": 1, "b": [1, 2], "c": None}),
    ]
    assert len({base, *different}) == len(different) + 1


def test_hash_separates_lookalike_text():
    # Same rendering, different characters: the tool would receive different bytes.
    assert canonical_bytes("a@acme.example") != canonical_bytes("а@acme.example")
    assert canonical_bytes("é") != canonical_bytes("e\u0301")
