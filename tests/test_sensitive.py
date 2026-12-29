import base64
import json
from urllib.parse import quote

import pytest

from agentguard.detect.sensitive import (
    find_label,
    luhn_valid,
    redact_text,
    redact_tree,
    scan_text,
    scan_tree,
    verhoeff_valid,
)

CARD = "4111 1111 1111 1111"  # the public Visa test number
AADHAAR = "2341 2341 2346"  # made up, valid check digit
# Token shapes are assembled at run time so that secret scanners do not mistake
# this file for a leak. None of them is a real credential.
FAKE = {
    "aws_access_key": "AKIA" + "IOSFODNN7EXAMPLE",
    "github_token": "gh" + "p_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8",
    "slack_token": "xo" + "xb-" + "123456789012-abcdefGHIJ",
    "stripe_key": "sk" + "_live_" + "4eC39HqLyjWDarjtT1zdp7dc",
    "google_api_key": "AI" + "za" + "SyA1234567890abcdefghijklmnopqrstuv",
}


def types(text):
    return {s.type for s in scan_text(text)}


def test_checksums():
    assert luhn_valid("4111111111111111")
    assert not luhn_valid("4111111111111112")
    assert verhoeff_valid("234123412346")
    assert not verhoeff_valid("234123412347")


@pytest.mark.parametrize(
    ("text", "kind"),
    [
        (CARD, "payment_card"), ("4111-1111-1111-1111", "payment_card"), ("5555555555554444", "payment_card"),
        ("378282246310005", "payment_card"), ("4.1.1.1.1.1.1.1.1.1.1.1.1.1.1.1", "payment_card"),
        (AADHAAR, "aadhaar"), ("PAN: ABCPE1234F", "pan_india"), ("abcpe1234f", "pan_india"),
        ("write to priya@corp.example today", "email"), ("+91 98765 43210", "phone"), ("(415) 555-0132", "phone"),
        ("-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----", "private_key"),
        ("-----BEGIN PRIVATE KEY-----\nMIIE", "private_key"), ("password = hunter2-x9Q", "credential"),
        ("api_key: 'Zx81kQp0a7'", "credential"),
        *[(f"use {value} now", kind) for kind, value in FAKE.items()],
    ],
)  # fmt: skip
def test_detects(text, kind):
    assert kind in types(text)


@pytest.mark.parametrize(
    "text",
    [
        "4111 1111 1111 1112", "order 1234567890123456", "0000 0000 0000 0000", "invoice 2024-10-18 total 1,240.00",
        "2341 2341 2347", "The password field is required", "version 1.2.3.4", "commit 9f86d081884c7d659a2feaa0c55ad015",
        "Reset your password in Settings", "ISBN 978-3-16-148410-0", "a" * 5000,
    ],
)  # fmt: skip
def test_ordinary_text_is_clean(text):
    assert types(text) == set()


@pytest.mark.parametrize(
    "disguise",
    [
        lambda s: "\u200b".join(s),
        lambda s: s.translate({48 + i: 0xFF10 + i for i in range(10)}),  # full-width
        lambda s: s.translate({48 + i: 0x0660 + i for i in range(10)}),  # Arabic-Indic
        lambda s: base64.b64encode(f"card {s}".encode()).decode(),
        lambda s: base64.b64encode(base64.b64encode(f"card {s}".encode())).decode(),
        lambda s: f"card {s}".encode().hex(),
        lambda s: "".join(f"\\x{b:02x}" for b in s.encode()),
        lambda s: "".join(f"%{b:02x}" for b in s.encode()),
        lambda s: quote("".join(f"%{b:02x}" for b in s.encode())),
        lambda s: "".join(f"&#{ord(c)};" for c in s),
        lambda s: "".join(f"\\u{ord(c):04x}" for c in s),
    ],
)
def test_disguised_card_is_found_and_redacted(disguise):
    text = f"before {disguise(CARD)} after"
    assert "payment_card" in types(text)
    clean = redact_text(text)
    assert "payment_card" not in types(clean)
    assert clean.startswith("before ")
    assert clean.endswith(" after")


def test_redaction_keeps_context_but_not_values():
    text = f"Card {CARD}, mail priya@corp.example, key {FAKE['aws_access_key']}"
    clean = redact_text(text)
    assert clean == "Card [payment_card:****1111], mail p***@corp.example, key [aws_access_key:redacted]"


def test_redact_tree_keeps_recipients_only_in_routing_fields():
    args = {"to": ["priya@corp.example"], "body": f"cc rahul@corp.example {CARD}", "n": 4111111111111111}
    clean = redact_tree(args, frozenset({"to"}))
    assert clean["to"] == ["priya@corp.example"]
    assert "rahul" not in clean["body"]
    assert "4111" not in json.dumps(clean["n"])


def test_values_split_over_a_list_and_hidden_in_keys():
    split = {"parts": ["4111", "1111", "1111", "1111"]}
    assert scan_tree(split).types == ["payment_card"]
    assert redact_tree(split) == {"parts": ["[split value: redacted]"]}
    assert scan_tree({"meta": {"4111111111111111": 1}}).types == ["payment_card"]
    assert scan_tree({"n": 4111111111111111}).types == ["payment_card"]


@pytest.mark.parametrize(
    ("text", "label"),
    [
        ("Classification: Confidential\nbody", "confidential"), ("TLP:RED", "restricted"), ("*** CONFIDENTIAL ***", "confidential"),
        ("CОNFIDENTIАL", "confidential"), ("Internal use only", None), ("INTERNAL USE ONLY", "internal"),
        ("This talk was strictly confidential.", "restricted"), ("I am confident", None),
        ("please keep it confidential", None), (base64.b64encode(b"STRICTLY CONFIDENTIAL plan").decode(), "restricted"),
    ],
)  # fmt: skip
def test_labels(text, label):
    assert find_label(text) == label


def test_recipient_is_not_a_finding():
    report = scan_tree({"to": "a@x.example", "body": "hello"}, frozenset({"to"}))
    assert report.count == 0
