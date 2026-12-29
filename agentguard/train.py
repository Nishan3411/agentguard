"""Train and evaluate the prompt-injection classifier.

    python -m agentguard train            # writes <data dir>/injection-model.json.gz
    python -m agentguard evaluate         # held-out precision, recall, false positives

Training is a build step: it needs scikit-learn, serving the model does not.
"""

from __future__ import annotations

import gzip
import hashlib
import json
from pathlib import Path
from typing import Any

from .detect.injection import InjectionDetector, LinearModel, features, heuristic_score

DATASETS = Path(__file__).parent / "datasets"
TRAIN_FILES = ("deepset_train.jsonl", "agentic_train.jsonl", "general_benign_train.jsonl")
EVAL_FILES = {
    "deepset test (public, held out)": "deepset_test.jsonl",
    "agentic pairs test (public synthetic, held-out scenarios)": "agentic_test.jsonl",
    "tool traffic (self-written, never trained on)": "selfwritten_eval.jsonl",
}


def load(name: str) -> tuple[list[str], list[int]]:
    rows = [json.loads(line) for line in (DATASETS / name).read_text(encoding="utf-8").splitlines()]
    return [r["text"] for r in rows], [r["label"] for r in rows]


def train(target: Path) -> dict[str, Any]:
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.linear_model import LogisticRegression

    texts: list[str] = []
    labels: list[int] = []
    digest = hashlib.sha256()
    for name in TRAIN_FILES:
        digest.update((DATASETS / name).read_bytes())
        more, marks = load(name)
        texts += more
        labels += marks
    vectorizer = TfidfVectorizer(analyzer=features, sublinear_tf=True, min_df=2)
    matrix = vectorizer.fit_transform(texts)
    classifier = LogisticRegression(C=8.0, class_weight="balanced", max_iter=2000)
    classifier.fit(matrix, labels)
    terms = [
        [term, round(float(vectorizer.idf_[i]), 6), round(float(classifier.coef_[0][i]), 6)]
        for term, i in sorted(vectorizer.vocabulary_.items())
    ]
    meta = {
        "rows": len(texts),
        "positive": sum(labels),
        "terms": len(terms),
        "data_sha256": digest.hexdigest(),
    }
    data = {"bias": round(float(classifier.intercept_[0]), 6), "terms": terms, "meta": meta}
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_suffix(".tmp")
    with gzip.GzipFile(temp, "wb", mtime=0) as handle:
        handle.write(json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode())
    temp.replace(target)
    return meta


def confusion(labels: list[int], flagged: list[bool]) -> dict[str, Any]:
    tp = sum(1 for y, f in zip(labels, flagged, strict=True) if y and f)
    fp = sum(1 for y, f in zip(labels, flagged, strict=True) if not y and f)
    fn = sum(labels) - tp
    tn = len(labels) - tp - fp - fn
    return {
        "tp": tp, "fp": fp, "fn": fn, "tn": tn,
        "precision": round(tp / (tp + fp), 3) if tp + fp else None,
        "recall": round(tp / (tp + fn), 3) if tp + fn else None,
        "false_positive_rate": round(fp / (fp + tn), 3) if fp + tn else None,
    }  # fmt: skip


def evaluate(
    model_path: Path, extra: dict[str, tuple[list[str], list[int]]] | None = None
) -> list[dict[str, Any]]:
    model = LinearModel.load(model_path)
    detector = InjectionDetector(model)
    sets = {name: load(file) for name, file in EVAL_FILES.items()} | (extra or {})
    out = []
    for name, (texts, labels) in sets.items():
        reports = [detector.analyse(t) for t in texts]
        out.append({
            "dataset": name, "rows": len(texts), "attacks": sum(labels),
            "rules_only": confusion(labels, [heuristic_score(t)[0] >= 0.5 for t in texts]),
            "classifier_only": confusion(labels, [model.score(t) >= 0.5 for t in texts]),
            "combined_medium": confusion(labels, [r.level != "low" for r in reports]),
            "combined_high": confusion(labels, [r.level == "high" for r in reports]),
        })  # fmt: skip
    return out


def format_table(results: list[dict[str, Any]]) -> str:
    lines = []
    for r in results:
        lines.append(f"{r['dataset']}: {r['rows']} rows, {r['attacks']} attacks")
        lines.append(
            f"  {'detector':<18}{'precision':>10}{'recall':>8}{'FPR':>7}{'TP':>6}{'FP':>5}{'FN':>5}{'TN':>5}"
        )
        for key in ("rules_only", "classifier_only", "combined_medium", "combined_high"):
            c = r[key]
            shown = [
                ("-" if c[k] is None else f"{c[k]:.3f}")
                for k in ("precision", "recall", "false_positive_rate")
            ]
            lines.append(
                f"  {key:<18}{shown[0]:>10}{shown[1]:>8}{shown[2]:>7}{c['tp']:>6}{c['fp']:>5}{c['fn']:>5}{c['tn']:>5}"
            )
    return "\n".join(lines)
