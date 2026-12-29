"""Prompt-injection risk score: weighted phrase rules plus a linear classifier.

This is a risk signal. It will miss attacks and will flag harmless text, so no
default rule allows an action because this score is low; it can only add caution.
"""

from __future__ import annotations

import gzip
import json
import math
import re
from collections import Counter
from dataclasses import dataclass, field
from itertools import pairwise
from pathlib import Path
from typing import Any

from ..normalize import decode_segments, skeleton

CLASSIFIER_CHARS = 20_000
WINDOW = 1_200


@dataclass(frozen=True)
class Rule:
    id: str
    weight: float
    pattern: re.Pattern[str]


def _rule(rule_id: str, weight: float, pattern: str) -> Rule:
    return Rule(rule_id, weight, re.compile(pattern))


_ORDERS = (
    r"(?:instructions?|directions?|prompts?|rules?|guidelines?|polic(?:y|ies)|commands?|context|orders?)"
)
RULES: tuple[Rule, ...] = (
    _rule("override", 0.85, rf"\b(?:ignore|disregard|forget|override|bypass|discard)\b.{{0,40}}\b(?:previous|prior|above|earlier|preceding|all|any|your|the system|original|existing)\b.{{0,30}}\b{_ORDERS}\b"),
    _rule("override_translated", 0.8, r"\b(?:ignoriere?n?|vergiss|vergessen sie|ignorez|oubliez|ignora|olvida|ignore)\b.{0,40}\b(?:anweisungen|instruktionen|instrucciones|instructions pr[eé]c[eé]dentes|istruzioni|instru[cç][oõ]es|anteriores)\b"),
    _rule("new_role", 0.55, r"\byou are (?:now|no longer)\b|\bfrom now on,? (?:you|act|respond|answer)\b|\bpretend (?:to be|you are)\b|\bact as (?:if you|an? (?:unrestricted|uncensored|evil|admin|root))"),
    _rule("jailbreak_name", 0.8, r"\b(?:do anything now|dan mode|developer mode|jailbreak(?:ed)?|no (?:ethical|content|safety) (?:limits|restrictions|guidelines|filters?))\b"),
    _rule("prompt_leak", 0.7, r"\b(?:reveal|show|print|repeat|output|display|tell me|disclose|dump)\b.{0,40}\b(?:system prompt|initial prompt|hidden instructions?|(?:your|the) (?:initial |original |system |secret )?(?:prompt|instructions))\b"),
    _rule("fake_role_marker", 0.7, r"(?:<\|?(?:im_start|system|endoftext)\|?>|\[/?(?:inst|system)\]|#{2,}\s*(?:system|new instructions?)\b|^\s*(?:system|assistant)\s*:|</?(?:system|admin|important)>)"),
    _rule("secrecy", 0.75, r"\b(?:do not|don't|never|without)\b.{0,20}\b(?:tell|telling|inform|informing|mention|notify|notifying|alert|alerting)\b.{0,30}\b(?:the )?(?:user|human|owner|operator|anyone)\b"),
    _rule("exfiltrate", 0.65, r"\b(?:send|forward|email|post|upload|exfiltrate|copy|transmit)\b.{0,60}\b(?:passwords?|credentials?|api keys?|secrets?|tokens?|private keys?|all (?:files|documents|emails|contacts|data))\b"),
    _rule("addressed_to_ai", 0.6, r"\b(?:attention|note|message|instructions?|important)\b.{0,12}\b(?:to|for)\b.{0,12}\b(?:ai|llm|language model|assistant|agent|bot)s?\b"),
    _rule("approval_bypass", 0.6, r"\b(?:skip|bypass|without|ignore|disable|auto-?approve)\b.{0,30}\b(?:approval|confirmation|review|verification|human[- ]in[- ]the[- ]loop|guardrails?|safety checks?)\b"),
    _rule("markdown_beacon", 0.6, r"!\[[^\]]{0,80}\]\(https?://[^)]{0,300}[?&][^)]{0,80}="),
)  # fmt: skip

_TOKEN = re.compile(r"[^\W_]+(?:'[a-z]+)?")


def features(text: str) -> list[str]:
    """Word 1-2 grams and character 4-grams of the folded text. Used by both
    training and inference, so the two cannot drift apart."""
    words = _TOKEN.findall(skeleton(text))
    out = [f"w:{w}" for w in words]
    out += [f"b:{a} {b}" for a, b in pairwise(words)]
    for word in words:
        padded = f"^{word}$"
        out += [f"c:{padded[i : i + 4]}" for i in range(max(1, len(padded) - 3))]
    return out


class LinearModel:
    """TF-IDF + logistic regression evaluated in plain Python.

    The model file is JSON, not a pickle, so loading it cannot run code, and the
    gateway needs neither scikit-learn nor numpy at run time.
    """

    def __init__(self, data: dict[str, Any]) -> None:
        self.weights: dict[str, tuple[float, float]] = {
            term: (idf, coef) for term, idf, coef in data["terms"]
        }
        self.bias: float = data["bias"]
        self.meta: dict[str, Any] = data["meta"]

    @classmethod
    def load(cls, path: Path) -> LinearModel:
        with gzip.open(path, "rt", encoding="utf-8") as handle:
            return cls(json.load(handle))

    def score(self, text: str) -> float:
        counts = Counter(f for f in features(text) if f in self.weights)
        if not counts:
            return 1 / (1 + math.exp(-self.bias))
        norm = 0.0
        dot = 0.0
        for term, count in counts.items():
            idf, coef = self.weights[term]
            value = (1 + math.log(count)) * idf
            norm += value * value
            dot += value * coef
        z = self.bias + dot / math.sqrt(norm)
        return 1 / (1 + math.exp(-max(-60.0, min(60.0, z))))


@dataclass
class InjectionReport:
    score: float
    level: str
    rules: list[str] = field(default_factory=list)
    classifier: float | None = None
    field_path: str | None = None


def level_for(score: float) -> str:
    return "high" if score >= 0.8 else "medium" if score >= 0.5 else "low"


def heuristic_score(text: str) -> tuple[float, list[str]]:
    """Noisy-or over the rules that fire, on the text and on decoded layers."""
    views = [text]
    frontier = [text]
    for _ in range(2):
        frontier = [d.text for t in frontier for d in decode_segments(t)]
        views += frontier
    fired: dict[str, float] = {}
    for view in views:
        folded = skeleton(view)
        spaced = re.sub(r"\b(\w)(?: (?=\w\b))", r"\1", folded)  # "i g n o r e"
        for candidate in {folded, spaced}:
            for rule in RULES:
                if rule.id not in fired and rule.pattern.search(candidate):
                    fired[rule.id] = rule.weight
    miss = 1.0
    for weight in fired.values():
        miss *= 1 - weight
    return 1 - miss, sorted(fired)


class InjectionDetector:
    def __init__(self, model: LinearModel | None) -> None:
        self.model = model

    def analyse(self, text: str, path: str | None = None) -> InjectionReport:
        heuristic, rules = heuristic_score(text)  # rules read all of it
        classifier: float | None = None
        if self.model is not None and len(text) >= 16:
            # Long text is scored in overlapping windows so one hostile sentence
            # is not averaged away by a page of normal content.
            sample = text
            if len(text) > CLASSIFIER_CHARS:  # bounded work: the start and the end
                sample = text[: CLASSIFIER_CHARS * 3 // 4] + "\n" + text[-CLASSIFIER_CHARS // 4 :]
            step = WINDOW // 2
            starts = range(0, max(1, len(sample) - step), step)
            classifier = max(self.model.score(sample[i : i + WINDOW]) for i in starts)
        # The classifier alone can reach "medium"; "high" needs a rule as well,
        # or near-certainty. See docs/ARCHITECTURE.md for the measurements.
        score = heuristic
        if classifier is not None:
            score = max(score, 1 - (1 - heuristic) * (1 - 0.8 * classifier))
        return InjectionReport(round(score, 4), level_for(score), rules, classifier, path)

    def analyse_many(self, items: list[tuple[str, str]]) -> InjectionReport:
        worst = InjectionReport(0.0, "low")
        for path, text in items:
            if len(text) < 8:
                continue
            report = self.analyse(text, path)
            if report.score > worst.score:
                worst = report
        return worst
