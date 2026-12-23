"""Prepare wrong answers that language models gave, from the GBDI result files. They come with no cause.

Source: https://github.com/645-t/GBDI-ICLR-2027, MIT licence, commit df153c464e82d0c63229d0b5399c883d6eb3d505.
The tables in it are RADAR-T, https://huggingface.co/datasets/kenqgu/RADAR, CC BY 4.0.

The files are downloaded into an empty folder, checked against the hashes below and read as data. No code from the
repository is run. The tables stay out of this repository: gbdi.json only holds which answers to look at.

    python3 -I eval/reverse/gbdi.py <empty folder>
"""

import gzip
import hashlib
import json
import re
import sys
import urllib.request
from pathlib import Path

COMMIT = "df153c464e82d0c63229d0b5399c883d6eb3d505"
FILES = {
    "results/qa.json.gz": "380af4fc3398699aff29da14233f5b2a167165babfdd7484b2f3edb2853deeaf",
    "data/radar_t.json.gz": "af7d3a3c0ae47305a9f043012c68492a383621d5221bbe7e61c6809240efd168",
}
NUMBER = re.compile(r"-?\d+(\.\d+)?")


def main() -> None:
    folder = Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    loaded = {}
    for name, expected in FILES.items():
        path = folder / Path(name).name
        if not path.exists():
            with urllib.request.urlopen(f"https://raw.githubusercontent.com/645-t/GBDI-ICLR-2027/{COMMIT}/{name}") as reply:
                path.write_bytes(reply.read())
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise SystemExit(f"{name} is not the file this was written for")
        loaded[name] = json.loads(gzip.decompress(data))
    tables = {item["example_id"]: item for item in loaded["data/radar_t.json.gz"]}
    (folder / "tables").mkdir(exist_ok=True)
    names = {key: f"{at:03}.json" for at, key in enumerate(sorted(tables))}
    for key, item in tables.items():
        table = {"columns": item["headers"], "rows": [["" if cell is None else str(cell) for cell in row] for row in item["rows"]], "question": item["question"], "answer": item["answer"]}
        (folder / "tables" / names[key]).write_text(json.dumps(table, ensure_ascii=False), "utf-8")
    answers: dict[tuple[str, str, bool], int] = {}
    left_out = 0
    for item in loaded["results/qa.json.gz"]:
        # Only the plain runs of each model on its own: the other recipes repeat them with help.
        if not item["recipe"].startswith("baseline-"):
            continue
        answer = str(item["answer"] or "").strip()
        if not NUMBER.fullmatch(answer):
            left_out += 1
            continue
        key = (names[item["example_id"]], answer, bool(item["correct"]))
        answers[key] = answers.get(key, 0) + 1
    listed = [{"table": table, "claimed": claimed, "correct": correct, "runs": runs} for (table, claimed, correct), runs in sorted(answers.items())]
    (folder / "answers.json").write_text(json.dumps(listed), "utf-8")
    wrong = [item for item in listed if not item["correct"]]
    print(f"{len(tables)} tables, {len(wrong)} different wrong numbers, {len(listed) - len(wrong)} right ones, {left_out} answers that are not a single number")


if __name__ == "__main__":
    main()
