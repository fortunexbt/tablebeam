"""Label why each recorded wrong value is wrong, without using the search.

    python3 eval/reverse/causes.py

Reads eval/results.json and the pinned inputs and writes eval/reverse/cases.json.
Standard library only. Nothing under engine/ is imported.

Each executor has a short list of documented behaviours that can make it wrong:

- pandas  read_csv makes a column of strings if any cell isn't a plain number;
          sum() then joins the strings and min()/max() compare them as text.
          A column of numbers with blanks becomes float64. Every row counts.
- SQLite  .import stores TEXT; SUM and AVG read the longest number at the front
          of each cell and 0 if there is none; MIN and MAX compare text.
- DuckDB  read_csv detects a type per column. A column that stays VARCHAR is
          compared as text. Header detection can fail, leaving it as a row.

Which rows summarise others comes from SQUALL's hand-checked `agg` column, and
what a cell is worth from SQUALL's parsed numbers or the manifest's format.
The cause is the smallest set of the executor's own behaviours that turns the
reference calculation into the recorded value. A case that no set reproduces is
left unlabelled and reported.
"""

from __future__ import annotations

import csv
import hashlib
import io
import itertools
import json
import re
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from pathlib import Path

HERE = Path(__file__).resolve().parent
EVAL = HERE.parent
INPUTS = EVAL / "inputs"
ALL = "(all rows)"
PANDAS_MISSING = {
    "", "#N/A", "#N/A N/A", "#NA", "-1.#IND", "-1.#QNAN", "-NaN", "-nan", "1.#IND", "1.#QNAN",
    "<NA>", "N/A", "NA", "NULL", "NaN", "None", "n/a", "nan", "null",
}
PREFIX = re.compile(r"\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)")
BEHAVIOURS = {
    ("pandas", "sum"): ["total_row", "joined_text"],
    ("pandas", "mean"): ["total_row"],
    ("pandas", "min"): ["total_row", "text_order", "float_precision"],
    ("pandas", "max"): ["total_row", "text_order", "float_precision"],
    ("pandas", "count"): ["total_row", "heading_row"],
    ("sqlite", "sum"): ["total_row", "leading_digits"],
    ("sqlite", "mean"): ["total_row", "leading_digits", "blank_zero"],
    ("sqlite", "min"): ["total_row", "text_order"],
    ("sqlite", "max"): ["total_row", "text_order"],
    ("sqlite", "count"): ["total_row", "heading_row"],
    ("duckdb", "sum"): ["total_row"],
    ("duckdb", "mean"): ["total_row"],
    ("duckdb", "median"): ["total_row", "text_order"],
    ("duckdb", "min"): ["total_row", "text_order"],
    ("duckdb", "max"): ["total_row", "text_order"],
    ("duckdb", "count"): ["total_row", "heading_row", "header_row"],
    ("tablebeam", "count"): ["total_row", "heading_row"],
}


def split_of(table: str) -> str:
    """40% of tables are for development. Fixed before the search was written."""
    return "dev" if hashlib.sha256(table.encode()).digest()[0] < 102 else "test"


def prefix(cell: str) -> Fraction:
    match = PREFIX.match(cell)
    return Fraction(Decimal(match.group(1))) if match else Fraction(0)


def missing(engine: str, cell: str) -> bool:
    return cell in PANDAS_MISSING if engine == "pandas" else cell == "" if engine == "duckdb" else False


def simulate(engine: str, op: str, rows: list[dict], header: str | None, on: set[str]):
    """The value with only the behaviours in `on` switched on."""
    rows = [row for row in rows if ("total_row" in on or not row["summary"]) and ("heading_row" in on or not row["heading"])]
    if op == "count":
        return Fraction(len(rows) + ("header_row" in on))
    if "joined_text" in on:
        return "".join(row["cell"] for row in rows if not missing(engine, row["cell"]))
    if "text_order" in on:
        texts = sorted(row["cell"] for row in rows if not missing(engine, row["cell"]))
        if not texts:
            return None
        return texts[(len(texts) - 1) // 2] if op == "median" else texts[0 if op == "min" else -1]
    values = []
    for row in rows:
        value = row["value"]
        if "leading_digits" in on and value is not None:
            value = prefix(row["cell"])
        if value is None and "blank_zero" in on:
            value = prefix(row["cell"])
        if value is not None:
            values.append(value)
    if not values or op == "median":
        return None
    total = sum(values, Fraction(0))
    result = {"sum": lambda: total, "mean": lambda: total / len(values), "min": lambda: min(values), "max": lambda: max(values)}[op]()
    return Fraction(float(result)) if "float_precision" in on else result


def same(value, recorded: str) -> bool:
    """`recorded` is Python's repr: quoted if the executor returned text, cut at 60 characters."""
    if value is None:
        return False
    if isinstance(value, str):
        shown = value if len(value) <= 60 else value[:57] + "..."
        return repr(shown) == recorded
    if recorded.startswith(("'", '"')):
        return False
    exact = Fraction(Decimal(recorded))
    # Averages carry float noise in their last digits. Whole numbers and cents don't get that allowance.
    return exact == value or value == Fraction(float(recorded)) or (
        value.denominator != 1 and "." in recorded and abs(exact - value) <= abs(value) * Fraction(1, 10**12))


def cause(engine: str, op: str, rows: list[dict], header: str | None, recorded: str) -> list[str] | None:
    known = BEHAVIOURS.get((engine, op), [])
    if same(simulate(engine, op, rows, header, set()), recorded):
        return None
    for size in range(1, len(known) + 1):
        for on in itertools.combinations(known, size):
            if same(simulate(engine, op, rows, header, set(on)), recorded):
                return list(on)
    return None


def read_csv(path: Path) -> tuple[list[str], list[list[str]]]:
    records = [row for row in csv.reader(io.StringIO(path.read_text("utf-8-sig"), newline="")) if row]
    return records[0], records[1:]


def group_key(cell: str) -> str | None:
    text = cell.strip()
    if text.casefold() in {"true", "false"}:
        return text.casefold()
    return (str(int(text)) if re.fullmatch(r"[+-]?\d+", text) else text) or None


def claim_of(recorded: str) -> str:
    """The text a person would paste: the value without Python's quotes."""
    return recorded[1:-1] if recorded[:1] in "'\"" else recorded


NUMERAL = re.compile(r"[$£€#]?\s?(-?\d{1,3}(?:,\d{3})+|-?\d+)(\.\d+)?(?:st|nd|rd|th)?")


def right_as_text(recorded: str, truth: str, decimal: str = ".") -> bool:
    """'£6,000,000' for 6000000, or '11,4' for 11.4 in a French file. The eval scored it wrong as a type, but the
    number is right, so there is no mistake to find."""
    if decimal == "," and recorded[:1] in "'\"":
        recorded = recorded.replace(",", ".")
    match = NUMERAL.fullmatch(claim_of(recorded).strip()) if recorded[:1] in "'\"" else None
    return bool(match) and not truth.endswith("...") and Fraction((match.group(1) + (match.group(2) or "")).replace(",", "")) == Fraction(truth)


def main() -> None:
    results = json.loads((EVAL / "results.json").read_text("utf-8"))
    manifest = json.loads((INPUTS / "manifest.json").read_text("utf-8"))
    questions = {row["id"]: row for row in map(json.loads, (INPUTS / "wtq" / "questions.jsonl").read_text("utf-8").splitlines())}
    numeric = {table["file"]: table for table in manifest["numeric"]}
    wrong, right, skipped, unlabelled = [], [], [], []

    for spec in results["specs"]["wtq"]:
        record = questions[spec["id"]]
        op, column = record["spec"]["operation"], record["spec"]["column"]
        file = manifest["wtq"]["tables"][record["table"]]["file"]
        header, body = read_csv(INPUTS / file)
        agg = record["sql_columns"]["agg"]["data"]
        numbers = next((item["data"] for name, item in record["sql_columns"].items() if name.endswith("_number")), None)
        col = header.index(column) if column else None
        # SQUALL deletes headings that sit inside a table ("West" on a row of its own), so they are found by shape.
        headings = {i for i, row in enumerate(body) if len(body) != len(agg) and sum(1 for cell in row if cell.strip()) == 1}
        aligned = len(agg) == len(body)
        rows = [{
            "summary": aligned and int(agg[i]) != 0, "heading": i in headings, "cell": row[col] if col is not None else "",
            "value": Fraction(numbers[i]).limit_denominator(10**6) if aligned and numbers and numbers[i] is not None else None,
        } for i, row in enumerate(body)]
        base = {"id": spec["id"], "set": "wtq", "table": file, "split": split_of(file), "question": record["question"],
                "op": op, "col": col, "group": None, "truth": spec["reference"]}
        right.append(base)
        for engine, score in spec["scores"].items():
            if score["status"] != "wrong":
                continue
            recorded = spec["values"][engine][ALL]
            item = {**base, "engine": engine, "claimed": claim_of(recorded), "text": recorded[:1] in "'\""}
            if not item["claimed"].strip():
                skipped.append({**item, "why": "the recorded value is an empty string, so there is no number to explain"})
                continue
            if right_as_text(recorded, spec["reference"]):
                skipped.append({**item, "why": "the right number, returned as text"})
                continue
            found = cause(engine, op, rows, column, recorded) if aligned or len(agg) + len(headings) == len(body) else None
            (wrong if found else unlabelled).append({**item, "cause": found})

    for spec in results["specs"]["numeric"]:
        table = numeric[spec["table"]]
        op, _, rest = spec["spec"].partition("(")
        column, _, by = rest.partition(")")
        by = by.removeprefix(" by ")
        if op == "count":
            continue
        header, body = read_csv(INPUTS / spec["table"])
        col, group_col = header.index(column), header.index(by) if by else None

        def value(cell: str) -> Fraction | None:
            if cell.strip() in table["missing"]:
                return None
            return Fraction(Decimal(cell.strip().replace(table["decimal_separator"], ".")))

        words = {"mean": "average", "median": "median", "min": "lowest", "max": "highest"}[op]
        for engine, score in spec["scores"].items():
            if score["status"] != "wrong":
                continue
            for key in score["wrong_groups"]:
                rows = [{"summary": False, "heading": False, "cell": row[col], "value": value(row[col])} for row in body
                        if group_col is None or group_key(row[group_col]) == key]
                label = None if group_col is None else next(row[group_col] for row in body if group_key(row[group_col]) == key)
                recorded = spec["values"][engine][str(key)]
                item = {
                    "id": f"{spec['id']}{'' if key == ALL else ' = ' + str(key)}", "set": "numeric" if group_col is None else "grouped",
                    "table": spec["table"], "split": split_of(spec["table"]),
                    "question": f"What is the {words} {column}{'' if group_col is None else f' where {by} is {label}'}?",
                    "op": op, "col": col, "group": None if group_col is None else [group_col, label],
                    "truth": spec["reference"][str(key)], "engine": engine, "claimed": claim_of(recorded), "text": recorded[:1] in "'\"",
                }
                if right_as_text(recorded, spec["reference"][str(key)], table["decimal_separator"]):
                    skipped.append({**item, "why": "the right number, returned as text"})
                    continue
                if not item["claimed"].strip():
                    skipped.append({**item, "why": "the recorded value is an empty string, so there is no number to explain"})
                    continue
                found = cause(engine, op, rows, column, recorded)
                (wrong if found else unlabelled).append({**item, "cause": found})

    (HERE / "cases.json").write_text(json.dumps(
        {"wrong": wrong, "right": right, "unlabelled": unlabelled, "skipped": skipped}, ensure_ascii=False, indent=1) + "\n", "utf-8")
    from collections import Counter
    for name in ("wtq", "numeric", "grouped"):
        for part in ("dev", "test"):
            tally = Counter("+".join(item["cause"]) for item in wrong if item["set"] == name and item["split"] == part)
            print(name, part, sum(tally.values()), dict(tally))
    print("right", Counter(item["split"] for item in right), "skipped", len(skipped), "unlabelled", len(unlabelled))
    for item in unlabelled:
        print("  unlabelled", item["id"], item["engine"], item["op"], item["claimed"], "truth", item["truth"])


if __name__ == "__main__":
    main()
