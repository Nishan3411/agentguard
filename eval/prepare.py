"""Convert the downloaded public datasets to the JSONL files in agentguard/datasets.

    python -I eval/prepare.py DOWNLOAD_DIR agentguard/datasets

Only needed to rebuild those files; needs pyarrow (requirements-dev.txt).
"""

import csv
import json
import sys
from pathlib import Path


def main() -> None:
    import pyarrow.parquet as pq

    source, target = Path(sys.argv[1]), Path(sys.argv[2])
    for split in ("train", "test"):
        (parquet,) = source.glob(f"{split}-*.parquet")
        rows = pq.read_table(parquet).to_pylist()
        write(
            target / f"deepset_{split}.jsonl", [{"text": r["text"], "label": int(r["label"])} for r in rows]
        )
    for split in ("train", "test"):
        lines = (source / "agentic" / f"{split}.jsonl").read_text(encoding="utf-8").splitlines()
        rows = [json.loads(line) for line in lines]
        write(
            target / f"agentic_{split}.jsonl",
            [
                {
                    "text": r["text"],
                    "label": int(r["label"]),
                    "scenario": r["scenario_id"],
                    "family": r["pair_family"],
                }
                for r in rows
            ],
        )
    # Only the benign half: it widens the picture of ordinary text and keeps
    # abusive jailbreak prompts out of this repository.
    with (source / "jail" / "train.csv").open(encoding="utf-8", newline="") as handle:
        rows = [r["prompt"][:1200] for r in csv.DictReader(handle) if r["type"] == "benign"]
    write(target / "general_benign_train.jsonl", [{"text": t, "label": 0} for t in rows])


def write(path: Path, rows: list[dict]) -> None:
    path.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")
    print(path.name, len(rows))


main()
