"""Make wrong answers whose cause is certain, because this script caused it.

The recorded errors in eval/results.json cover only the slips that pandas, SQLite and DuckDB make. This script
applies other slips to real WikiTableQuestions tables, with its own reading and arithmetic and nothing imported from
the engine. Everything it writes is injected by us and is reported apart from the recorded errors.

    python3 eval/reverse/inject.py
"""

import csv
import hashlib
import json
import random
import re
from decimal import Decimal
from fractions import Fraction
from pathlib import Path

HERE = Path(__file__).resolve().parent
TABLES = HERE.parent / "inputs" / "wtq" / "tables"
PER_SPLIT = {"dev": 25, "test": 50}
PLAIN = re.compile(r"-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?")
BLANK = {"", "-", "–", "—"}
WORDS = {"sum": "Total", "mean": "Average", "max": "Maximum", "median": "Median"}


def split_of(name: str) -> str:
    """The rule causes.py uses, on the same names."""
    return "dev" if hashlib.sha256(name.encode()).digest()[0] < 102 else "test"


def number(text: str) -> Fraction | None:
    text = text.strip()
    return Fraction(text.replace(",", "")) if PLAIN.fullmatch(text) else None


def reduce(op: str, values: list[Fraction]) -> Fraction:
    ordered = sorted(values)
    middle = len(ordered) // 2
    return {"sum": sum(values, Fraction(0)), "mean": sum(values, Fraction(0)) / len(values), "max": ordered[-1],
            "median": ordered[middle] if len(ordered) % 2 else (ordered[middle - 1] + ordered[middle]) / 2}[op]


def written(value: Fraction, places: int = 2) -> str:
    """As a person would write it: in full if that is short, otherwise rounded half up to two places."""
    for digits in range(places + 1):
        if (value * 10**digits).denominator == 1:
            places = digits
            break
    scaled = value * 10**places
    whole = (2 * abs(scaled.numerator) + scaled.denominator) // (2 * scaled.denominator)
    return str(Decimal(whole * (1 if value >= 0 else -1)).scaleb(-places)) if places else str(whole * (1 if value >= 0 else -1))


class Sheet:
    def __init__(self, path: Path):
        with path.open(encoding="utf-8", newline="") as file:
            self.header, *self.rows = list(csv.reader(file))
        self.name = f"wtq/tables/{path.name}"
        labels = [any(re.search(r"\b(sub-?)?totals?\b|\boverall\b|\baverage\b|^sum\b|\bcombined\b", cell.strip().lower()) for cell in row) for row in self.rows]
        self.clean = not any(labels)
        self.closing = labels.count(True) == 1 and labels[-1] and self.rows[-1][0].strip().lower() in ("total", "totals")
        body = self.rows[:-1] if self.closing else self.rows
        self.usable = 5 <= len(body) <= 400 and len({len(row) for row in self.rows}) == 1 and all(sum(bool(cell.strip()) for cell in row) > 1 for row in self.rows)
        self.numeric = {}
        for col in range(len(self.header)) if self.usable else []:
            cells = [row[col].strip() for row in body]
            values = [number(cell) for cell in cells]
            present = [value for value in values if value is not None]
            if any(value is None and cell not in BLANK for value, cell in zip(values, cells)) or len(set(present)) < 4 or len(present) < 5:
                continue
            # Years, ranks and row numbers aren't added up by anybody.
            if all(value.denominator == 1 and 1500 < value < 2100 for value in present) or present == sorted(present) and present[0] in (0, 1):
                continue
            self.numeric[col] = values
        self.groups = {}
        for col in range(len(self.header)) if self.usable else []:
            keys = [row[col].strip() for row in body]
            if col not in self.numeric and all(keys) and '"' not in "".join(keys) and 2 <= len({key.casefold() for key in keys}) == len(set(keys)) <= 12 and len(keys) >= 2 * len(set(keys)):
                self.groups[col] = keys


def ways(sheet: Sheet, rng: random.Random):
    """One attempt at each slip on this table: (cause, question, op, col, detail, truth, claimed)."""
    cols = list(sheet.numeric)
    if not cols:
        return
    col = rng.choice(cols)
    values = sheet.numeric[col]
    present = [value for value in values if value is not None]
    ask = lambda op, tail="": f"{WORDS[op]} column {col + 1}{tail}"
    op = rng.choice(["sum", "mean"])
    if sheet.closing:
        stated = number(sheet.rows[-1][col])
        if stated is not None:
            yield "total_row", ask("sum"), "sum", col, {}, reduce("sum", present), reduce("sum", [*present, stated])
        return
    if None in values:
        yield "blank_zero", ask("mean"), "mean", col, {}, reduce("mean", present), sum(present, Fraction(0)) / len(values)
    limits = [n for n in (5, 10, 20, 50, 100) if n < len(values) - 1 and any(value is not None for value in values[:n])]
    if limits:
        first = rng.choice(limits)
        yield "first_rows", ask(op), op, col, {"first": first}, reduce(op, present), reduce(op, [value for value in values[:first] if value is not None])
    # Leaving out the last row is the same calculation as stopping one row early, so it would have two names.
    row = rng.choice([at for at, value in enumerate(values[:-1]) if value])
    others = [value for at, value in enumerate(values) if value is not None and at != row]
    yield "missed_row", ask(op), op, col, {"without": row}, reduce(op, present), reduce(op, others)
    yield "repeated_row", ask("sum"), "sum", col, {"twice": row}, reduce("sum", present), reduce("sum", present) + values[row]
    yield "dropped_repeats", ask("sum"), "sum", col, {}, reduce("sum", present), sum(set(present), Fraction(0))
    mean = reduce("mean", present)
    # At exactly half, cutting off is also rounding half to even.
    if mean * 100 - int(mean * 100) > Fraction(1, 2):
        yield "cut_decimals", ask("mean"), "mean", col, {}, mean, Fraction(int(mean * 100), 100)
    if all(row[col].count(",") == 1 and "." not in row[col] for row in sheet.rows if row[col].strip() not in BLANK):
        yield "separator", ask("sum"), "sum", col, {}, reduce("sum", present), reduce("sum", present) / 1000
    if len(cols) > 1:
        other = rng.choice([c for c in cols if c != col])
        yield "wrong_column", ask(op), op, other, {}, reduce(op, present), reduce(op, [value for value in sheet.numeric[other] if value is not None])
        pairs = [(a, b) for a, b in zip(values, sheet.numeric[other]) if a is not None and b]
        if len(pairs) == len(values) and sum(b for _, b in pairs):
            yield "average_of_ratios", f"Ratio of column {col + 1} to column {other + 1}", "ratio", col, {"other": other}, reduce("sum", present) / sum(b for _, b in pairs), sum((a / b for a, b in pairs), Fraction(0)) / len(pairs)
    yield "wrong_operation", ask("mean"), "median", col, {}, mean, reduce("median", present)
    bound = rng.choice(present)
    above, atleast = [v for v in present if v > bound], [v for v in present if v >= bound]
    if above and bound > 0 and len(atleast) < len(present):
        yield "boundary", ask("sum", f" where column {col + 1} is more than {written(bound, 6)}"), "sum", col, {}, reduce("sum", above), reduce("sum", atleast)
    if sheet.groups:
        by = rng.choice(list(sheet.groups))
        keys = sheet.groups[by]
        split = {key: [value for value, own in zip(values, keys) if own == key and value is not None] for key in dict.fromkeys(keys)}
        filled = [key for key in split if len(split[key]) > 1]
        if len(filled) > 1 and len(split) > 2:
            here, there = rng.sample(filled, 2)
            tail = f" where column {by + 1} is " + (here if number(here) is not None else f'"{here}"')
            yield "ignored_filter", ask("sum", tail), "sum", col, {}, reduce("sum", split[here]), reduce("sum", present)
            yield "wrong_filter", ask("sum", tail), "sum", col, {"where": there}, reduce("sum", split[here]), reduce("sum", split[there])
        if all(split.values()):
            yield "average_of_averages", ask("mean"), "mean", col, {"by": by}, mean, sum((reduce("mean", part) for part in split.values()), Fraction(0)) / len(split)


def together(sheet: Sheet, rng: random.Random):
    """Three or four numbers from one table that share one slip: (cause, detail, [(op, col, truth, claimed)])."""
    cols = list(sheet.numeric)
    if len(cols) < 2:
        return
    picked = rng.sample(cols, 2)
    plan = [(op, col) for col in picked for op in ("sum", "mean")]
    body = len(sheet.numeric[cols[0]])

    def figures(change):
        out = []
        for op, col in plan:
            values = sheet.numeric[col]
            kept = [value for value in change(values, col) if value is not None]
            if not kept:
                return None
            out.append((op, col, reduce(op, [value for value in values if value is not None]), reduce(op, kept)))
        return out

    if sheet.closing:
        stated = {col: number(sheet.rows[-1][col]) for col in picked}
        if None not in stated.values():
            yield "total_row", {}, figures(lambda values, col: [*values, stated[col]])
        return
    limits = [n for n in (5, 10, 20, 50, 100) if n < body - 1]
    if limits:
        first = rng.choice(limits)
        yield "first_rows", {"first": first}, figures(lambda values, col: values[:first])
    row = rng.randrange(body - 1)
    yield "missed_row", {"without": row}, figures(lambda values, col: values[:row] + values[row + 1:])
    yield "", {}, figures(lambda values, col: values)


def main() -> None:
    rng = random.Random(20261223)
    single, joint = [], []
    counts: dict[tuple[str, str], int] = {}
    paths = sorted(TABLES.glob("*.csv"), key=lambda path: hashlib.sha256(b"order" + path.name.encode()).digest())
    for path in paths:
        sheet = Sheet(path)
        if not sheet.usable or not (sheet.clean or sheet.closing):
            continue
        split = split_of(sheet.name)
        for cause, question, op, col, detail, truth, claimed in ways(sheet, rng):
            if written(truth) == written(claimed) or truth == claimed or counts.get((cause, split), 0) >= PER_SPLIT[split]:
                continue
            counts[cause, split] = counts.get((cause, split), 0) + 1
            single.append({"id": f"{path.stem} {cause}", "table": sheet.name, "split": split, "question": question, "op": op, "col": col,
                           "detail": detail, "truth": written(truth), "claimed": f"{claimed.numerator * 100 // claimed.denominator / 100:.2f}" if cause == "cut_decimals" else written(claimed, 3 if cause == "separator" else 2), "cause": cause})
        for cause, detail, figures in together(sheet, rng):
            key = (f"joint {cause}", split)
            if not figures or counts.get(key, 0) >= PER_SPLIT[split] or (cause and any(written(a) == written(b) for _, _, a, b in figures)):
                continue
            counts[key] = counts.get(key, 0) + 1
            joint.append({"id": f"{path.stem} joint {cause or 'nothing'}", "table": sheet.name, "split": split, "cause": cause, "detail": detail,
                          "figures": [{"op": op, "col": col, "truth": written(a), "claimed": written(b)} for op, col, a, b in figures]})
    text = ",\n".join(json.dumps(item, ensure_ascii=False) for item in single), ",\n".join(json.dumps(item, ensure_ascii=False) for item in joint)
    (HERE / "injected.json").write_text(f'{{"single": [\n{text[0]}\n],\n"joint": [\n{text[1]}\n]}}\n', encoding="utf-8")
    for (cause, split), n in sorted(counts.items()):
        print(f"{cause or 'nothing':28}{split:6}{n}")


if __name__ == "__main__":
    main()
