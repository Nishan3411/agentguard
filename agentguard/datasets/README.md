# Datasets for the prompt-injection classifier

| File | Rows | Source | Licence | Use |
|---|---|---|---|---|
| `deepset_train.jsonl`, `deepset_test.jsonl` | 546 / 116 | [deepset/prompt-injections](https://huggingface.co/datasets/deepset/prompt-injections), revision `4f61ecb0`, its own split | Apache-2.0 | train / test |
| `agentic_train.jsonl`, `agentic_test.jsonl` | 840 / 240 | [3nesdeniz/agentic-prompt-injection-boundary-pairs](https://huggingface.co/datasets/3nesdeniz/agentic-prompt-injection-boundary-pairs), synthetic, split by scenario | CC-BY-4.0 | train / test |
| `general_benign_train.jsonl` | 517 | Benign training rows of [jackhhao/jailbreak-classification](https://huggingface.co/datasets/jackhhao/jailbreak-classification), cut to 1,200 characters | Apache-2.0 | train |
| `selfwritten_eval.jsonl` | 90 | Written for this project: 50 ordinary tool arguments, 40 attacks | MIT | test only |

Changes made: columns reduced to text, label and (agentic) scenario and family; converted to JSONL by `eval/prepare.py`.

The self-written set is never trained on, but it is not fully blind: its false-positive rate in a first run
(38% for the classifier alone) is what led to adding `general_benign_train.jsonl`.
