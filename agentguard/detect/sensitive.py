"""Sensitive-data detection and redaction.

Detectors run on a visually folded copy of the text (see normalize.aligned_clean)
so zero-width characters, full-width digits and look-alike letters do not hide a
value, and again on anything that decodes from base64, hex, percent or HTML
escapes. Checksums (Luhn, Verhoeff) keep ordinary long numbers out.
"""

from __future__ import annotations

import math
import re
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Any

from ..normalize import aligned_clean, decode_segments, obfuscation_marks

SEVERITY = {"none": 0, "low": 1, "medium": 2, "high": 3, "critical": 4}
LABEL_RANK = {"public": 0, "internal": 1, "confidential": 2, "restricted": 3}
MAX_DECODE_DEPTH = 3


@dataclass(frozen=True)
class Span:
    start: int
    end: int
    type: str
    severity: str
    via: str = "plain"


def luhn_valid(digits: str) -> bool:
    total = 0
    for i, char in enumerate(reversed(digits)):
        n = ord(char) - 48
        if i % 2:
            n = n * 2 - 9 if n > 4 else n * 2
        total += n
    return total % 10 == 0


_VERHOEFF_D = (
    (0, 1, 2, 3, 4, 5, 6, 7, 8, 9), (1, 2, 3, 4, 0, 6, 7, 8, 9, 5),
    (2, 3, 4, 0, 1, 7, 8, 9, 5, 6), (3, 4, 0, 1, 2, 8, 9, 5, 6, 7),
    (4, 0, 1, 2, 3, 9, 5, 6, 7, 8), (5, 9, 8, 7, 6, 0, 4, 3, 2, 1),
    (6, 5, 9, 8, 7, 1, 0, 4, 3, 2), (7, 6, 5, 9, 8, 2, 1, 0, 4, 3),
    (8, 7, 6, 5, 9, 3, 2, 1, 0, 4), (9, 8, 7, 6, 5, 4, 3, 2, 1, 0),
)  # fmt: skip
_VERHOEFF_P = (
    (0, 1, 2, 3, 4, 5, 6, 7, 8, 9), (1, 5, 7, 6, 2, 8, 3, 0, 9, 4),
    (5, 8, 0, 3, 7, 9, 6, 1, 4, 2), (8, 9, 1, 6, 0, 4, 3, 5, 2, 7),
    (9, 4, 5, 3, 1, 2, 6, 8, 7, 0), (4, 2, 8, 6, 5, 7, 3, 9, 0, 1),
    (2, 7, 9, 3, 8, 0, 6, 4, 1, 5), (7, 0, 4, 6, 9, 1, 3, 2, 5, 8),
)  # fmt: skip


def verhoeff_valid(digits: str) -> bool:
    check = 0
    for i, char in enumerate(reversed(digits)):
        check = _VERHOEFF_D[check][_VERHOEFF_P[i % 8][ord(char) - 48]]
    return check == 0


def _digits(text: str) -> str:
    return re.sub(r"\D", "", text)


def _is_card(match: re.Match[str]) -> bool:
    d = _digits(match.group())
    known_prefix = d[0] in "3456" or 2221 <= int(d[:4]) <= 2720
    return 13 <= len(d) <= 19 and known_prefix and len(set(d)) > 1 and luhn_valid(d)


def _is_aadhaar(match: re.Match[str]) -> bool:
    d = _digits(match.group())
    return len(d) == 12 and d[0] in "23456789" and len(set(d)) > 1 and verhoeff_valid(d)


def _entropy(text: str) -> float:
    counts = Counter(text)
    return -sum(n / len(text) * math.log2(n / len(text)) for n in counts.values())


def _is_secret_value(match: re.Match[str]) -> bool:
    value = match.group("value")
    return _entropy(value) >= 2.5 and value.lower() not in {"password", "undefined", "required"}


@dataclass(frozen=True)
class Detector:
    type: str
    severity: str
    pattern: re.Pattern[str]
    check: Callable[[re.Match[str]], bool] | None = None


_ANY_SEP = r"[^0-9A-Za-z\n]{0,2}"
DETECTORS: tuple[Detector, ...] = (
    Detector(
        "private_key", "critical",
        re.compile(
            r"-----BEGIN (?:[A-Z]{2,12} ){0,3}PRIVATE KEY(?: BLOCK)?-----"
            r"(?:[^-]{0,20000}-----END [A-Z ]{0,40}-----)?"
        ),
    ),
    Detector("aws_access_key", "critical", re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    Detector("github_token", "critical", re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})")),
    Detector("slack_token", "critical", re.compile(r"\bxox[abeoprs]-[A-Za-z0-9-]{10,}")),
    Detector("google_api_key", "critical", re.compile(r"\bAIza[0-9A-Za-z_-]{35}")),
    Detector("stripe_key", "critical", re.compile(r"\b[rs]k_live_[0-9A-Za-z]{16,}")),
    Detector("llm_api_key", "critical", re.compile(r"\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}|hf_[A-Za-z0-9]{30,})")),
    Detector("agentguard_key", "critical", re.compile(r"\bag_[0-9a-f]{12}_[A-Za-z0-9_-]{40,}")),
    Detector("jwt", "high", re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}")),
    Detector(
        "credential", "critical",
        re.compile(
            r"(?i)\b(?:api[ _-]?key|secret(?:[ _-]?(?:access[ _-]?)?key)?|access[ _-]?token|auth[ _-]?token|"
            r"password|passwd|pwd|client[ _-]?secret)[\"']?\s{0,3}(?::=|[:=]|\bis\b)\s{0,3}[\"']?"
            r"(?P<value>[^\s\"',;]{8,200})"
        ),
        _is_secret_value,
    ),
    Detector("payment_card", "high", re.compile(rf"(?<![0-9A-Za-z])(?:[0-9]{_ANY_SEP}){{12,18}}[0-9](?![0-9A-Za-z])"), _is_card),
    Detector("aadhaar", "high", re.compile(rf"(?<![0-9A-Za-z])[2-9](?:{_ANY_SEP}[0-9]){{11}}(?![0-9A-Za-z])"), _is_aadhaar),
    Detector("pan_india", "high", re.compile(r"(?i)(?<![0-9a-z])[a-z]{3}[abcfghljpt][a-z][0-9]{4}[a-z](?![0-9a-z])")),
    Detector("email", "low", re.compile(r"(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,6}")),
    Detector(
        "phone", "low",
        re.compile(
            r"(?<![0-9A-Za-z+.])(?:\+[1-9][0-9]{0,2}[ .-]?(?:\(?[0-9]{2,5}\)?[ .-]?){2,4}[0-9]{2,4}"
            r"|[6-9][0-9]{4}[ -]?[0-9]{5}|\(?[2-9][0-9]{2}\)?[ .-][0-9]{3}[ .-][0-9]{4})(?![0-9A-Za-z])"
        ),
        lambda m: 10 <= len(_digits(m.group())) <= 15,
    ),
)  # fmt: skip

# Classification markings. Upper-case banners and explicit "Classification: x"
# lines count; the word "confidential" in ordinary prose does not.
_LABEL_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("restricted", re.compile(r"\b(?:TOP SECRET|TLP:RED|HIGHLY CONFIDENTIAL|STRICTLY CONFIDENTIAL|RESTRICTED)\b")),
    ("confidential", re.compile(r"\b(?:CONFIDENTIAL|TLP:AMBER|ATTORNEY[- ]CLIENT PRIVILEGED?)\b")),
    ("internal", re.compile(r"\b(?:INTERNAL (?:USE )?ONLY|COMPANY INTERNAL|TLP:GREEN)\b")),
    ("restricted", re.compile(r"(?i)\b(?:strictly|highly)[ -]confidential\b")),
    ("confidential", re.compile(r"(?i)\b(?:company|commercial(?:ly)?)[ -](?:in[ -])?confiden(?:tial|ce)\b")),
)  # fmt: skip
_LABEL_FIELD = re.compile(
    r"(?i)\b(?:classification|sensitivity|label|marking)\s{0,3}[:=]\s{0,3}[\"']?"
    r"(public|internal|confidential|restricted|secret)\b"
)


def scan_text(text: str, _depth: int = 0) -> list[Span]:
    """Findings as spans over the original string, sorted, overlaps kept."""
    clean, index = aligned_clean(text)
    spans: list[Span] = []
    for detector in DETECTORS:
        for match in detector.pattern.finditer(clean):
            if detector.check and not detector.check(match):
                continue
            start, end = match.span("value") if detector.type == "credential" else match.span()
            if index is not None:
                start, end = index[start], index[end - 1] + 1
            spans.append(Span(start, end, detector.type, detector.severity))
    if _depth < MAX_DECODE_DEPTH:
        seen = {(s.start, s.end, s.type) for s in spans}
        for segment in decode_segments(text):
            for inner in scan_text(segment.text, _depth + 1):
                start, end = segment.locate(inner.start, inner.end)
                if (start, end, inner.type) in seen:
                    continue  # this layer only re-read text that was already visible
                via = segment.via if inner.via == "plain" else f"{segment.via}>{inner.via}"
                spans.append(Span(start, end, inner.type, inner.severity, via))
    else:
        # Out of depth: say so instead of passing it as clean.
        spans += [
            Span(s.start, s.end, "nested_encoding", "medium", s.via)
            for s in decode_segments(text)
            if s.via in ("base64", "hex")
        ]
    return sorted(spans, key=lambda s: (s.start, s.end))


def find_label(text: str, _depth: int = 0) -> str | None:
    clean, _ = aligned_clean(text)
    best: str | None = None

    def keep(label: str) -> None:
        nonlocal best
        if best is None or LABEL_RANK[label] > LABEL_RANK[best]:
            best = label

    for label, pattern in _LABEL_PATTERNS:
        if pattern.search(clean):
            keep(label)
    for match in _LABEL_FIELD.finditer(clean):
        value = match.group(1).lower()
        keep("restricted" if value == "secret" else value)
    if _depth < MAX_DECODE_DEPTH:
        for segment in decode_segments(text):
            inner = find_label(segment.text, _depth + 1)
            if inner:
                keep(inner)
    return best


def _mask(kind: str, original: str) -> str:
    if kind == "email" and "@" in original:
        local, domain = original.rsplit("@", 1)
        return f"{local[:1]}***@{domain}"
    if kind in {"payment_card", "aadhaar", "phone"}:
        digits = _digits(original)
        if len(digits) >= 8:
            return f"[{kind}:****{digits[-4:]}]"
    return f"[{kind}:redacted]"


def redact_text(text: str, spans: Iterable[Span] | None = None, keep: frozenset[str] = frozenset()) -> str:
    """Replace findings. `keep` lists types left visible (recipients, for approvers)."""
    found = [s for s in (scan_text(text) if spans is None else spans) if s.type not in keep]
    merged: list[Span] = []
    for span in sorted(found, key=lambda s: (s.start, -s.end)):
        if merged and span.start < merged[-1].end:
            last = merged[-1]
            worst = max(last, span, key=lambda s: SEVERITY[s.severity])
            merged[-1] = Span(last.start, max(last.end, span.end), worst.type, worst.severity, worst.via)
        else:
            merged.append(span)
    out: list[str] = []
    cursor = 0
    for span in merged:
        out.append(text[cursor : span.start])
        out.append(
            _mask(span.type, text[span.start : span.end])
            if span.via == "plain"
            else f"[{span.type}:redacted, {span.via}]"
        )
        cursor = span.end
    out.append(text[cursor:])
    return "".join(out)


def redact_tree(value: Any, routing: frozenset[str] = frozenset(), _path: str = "") -> Any:
    """Redact every string (and key) in a JSON tree. Emails stay readable under
    the `routing` argument names, where they are the destination of the action."""
    if isinstance(value, str):
        top = _path.split(".", 1)[0]
        return redact_text(value, keep=frozenset({"email"}) if top in routing else frozenset())
    if isinstance(value, dict):
        return {
            redact_text(k): redact_tree(v, routing, f"{_path}.{k}" if _path else k) for k, v in value.items()
        }
    if isinstance(value, list):
        # Digits split across list items ("4111", "1111", ...) are one value.
        if len(value) > 1 and all(isinstance(v, (str, int)) for v in value):
            joined = "".join(str(v) for v in value)
            if any(SEVERITY[s.severity] >= SEVERITY["high"] for s in scan_text(joined)) and not any(
                SEVERITY[s.severity] >= SEVERITY["high"] for v in value for s in scan_text(str(v))
            ):
                return ["[split value: redacted]"]
        return [redact_tree(v, routing, _path) for v in value]
    if isinstance(value, int) and not isinstance(value, bool) and abs(value) > 10**9:
        text = redact_text(str(value))
        return value if text == str(value) else text
    return value


def leaves(value: Any, path: str = "") -> Iterable[tuple[str, str]]:
    """Every string in a tree, object keys included, with its path."""
    if isinstance(value, str):
        yield path, value
    elif isinstance(value, bool) or value is None:
        return
    elif isinstance(value, (int, float)):
        yield path, str(value)
    elif isinstance(value, dict):
        for key, child in value.items():
            here = f"{path}.{key}" if path else key
            if len(key) >= 10:  # keys can carry data too
                yield f"{here}(key)", key
            yield from leaves(child, here)
    elif isinstance(value, list):
        for i, child in enumerate(value):
            yield from leaves(child, f"{path}[{i}]")
        if len(value) > 1 and all(isinstance(v, (str, int)) for v in value):
            yield f"{path}[*]", "".join(str(v) for v in value)


@dataclass
class Report:
    findings: list[dict[str, Any]]
    types: list[str]
    max_severity: str
    count: int
    label: str
    obfuscation: list[str]


def scan_tree(value: Any, ignore_email_in: frozenset[str] = frozenset()) -> Report:
    """Scan every string of an argument tree. The recipient address itself is not
    a finding, so `ignore_email_in` names the arguments that hold destinations."""
    findings: dict[tuple[str, str, str], dict[str, Any]] = {}
    label: str | None = None
    marks: set[str] = set()
    for path, text in leaves(value):
        top = re.split(r"[.\[(]", path, maxsplit=1)[0]
        whole_list = path.endswith("[*]")
        for span in scan_text(text):
            if span.type == "email" and top in ignore_email_in:
                continue
            if whole_list and any(
                f["type"] == span.type and f["field"].startswith(path[:-3]) for f in findings.values()
            ):
                continue
            key = (path, span.type, span.via)
            entry = findings.setdefault(
                key,
                {"field": path, "type": span.type, "severity": span.severity, "via": span.via, "count": 0},
            )
            entry["count"] += 1
            if span.type == "nested_encoding":
                marks.add("deep_encoding")
            if span.via != "plain":
                marks.add("encoded_" + span.via.split(">")[-1])
        found = find_label(text)
        if found and (label is None or LABEL_RANK[found] > LABEL_RANK[label]):
            label = found
        marks |= obfuscation_marks(text)
    items = list(findings.values())
    worst = max((f["severity"] for f in items), key=SEVERITY.__getitem__, default="none")
    return Report(
        findings=items,
        types=sorted({f["type"] for f in items}),
        max_severity=worst,
        count=sum(f["count"] for f in items),
        label=label or "public",
        obfuscation=sorted(marks),
    )
