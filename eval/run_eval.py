"""Evaluate Tablebeam's engine against independent executors.

    python eval/run_eval.py

Reads only the pinned files under eval/inputs/ (checked against
manifest.json) and writes eval/results.json and eval/results.md. Two runs
with the versions in eval/requirements.txt produce byte-identical files.
No model is loaded or called: only the parser and calculations are measured.
"""

from __future__ import annotations

import hashlib
import json
import math
import platform
import re
import sqlite3
import sys
import warnings
from collections import Counter
from decimal import ROUND_DOWN, ROUND_HALF_EVEN, ROUND_HALF_UP, Context, Decimal, localcontext
from fractions import Fraction
from pathlib import Path
from typing import Any

import duckdb
import numpy
import pandas as pd

from executors import (
    ALL, EXECUTORS, Outcome, Spec, ask_tablebeam, classify, compare, duckdb_reference,
    number, reference, run_pandas, run_sqlite, run_duckdb, text,
)

ROOT = Path(__file__).resolve().parent
INPUTS = ROOT / "inputs"
SQL_COLUMN = re.compile(r"\bc\d+(?:_[a-z0-9_]+)?\b")
SHOWN = re.compile(r"[-\u2212]?\d[\d,]*(?:\.\d+)?")
GOLD_NUMBER = re.compile(r"[$£€]?(-?\d{1,3}(?:,\d{3})+|-?\d+)(\.\d+)?(?:st|nd|rd|th|\+)?(?:\s.*)?")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def wilson(successes: int, total: int) -> list[float] | None:
    """95% Wilson score interval, rounded to four decimals."""
    if total == 0:
        return None
    z = 1.959963984540054
    p = successes / total
    centre = (p + z * z / (2 * total)) / (1 + z * z / total)
    margin = z * math.sqrt(p * (1 - p) / total + z * z / (4 * total * total)) / (1 + z * z / total)
    return [round(max(0.0, centre - margin), 4), round(min(1.0, centre + margin), 4)]


def rate(successes: int, total: int) -> dict[str, Any]:
    return {"count": successes, "n": total, "rate": round(successes / total, 4) if total else None,
            "ci95": wilson(successes, total)}


# Ground truth for WikiTableQuestions ------------------------------------------


def squall_truth(record: dict) -> Any:
    """Run the annotated SQL in DuckDB over SQUALL's parsed columns.

    SQUALL's own evaluator (eval/evaluator.js) adds ``agg = 0`` and NOT NULL
    for every referenced column, which drops summary rows such as "Total".
    """
    columns = record["sql_columns"]
    types = {"INTEGER": "BIGINT", "REAL": "DOUBLE", "TEXT": "VARCHAR"}
    names = sorted(columns)
    connection = duckdb.connect()
    try:
        connection.execute("SET threads = 1")
        connection.execute("CREATE TABLE w (" + ", ".join(f"{n} {types[columns[n]['type']]}" for n in names) + ")")
        connection.executemany(f"INSERT INTO w VALUES ({', '.join('?' * len(names))})",
                               list(zip(*(columns[n]["data"] for n in names))))
        referenced = sorted(set(SQL_COLUMN.findall(record["sql"])))
        sql = record["sql"]
        if referenced:
            sql += " where agg = 0 and " + " and ".join(f"{name} is not null" for name in referenced)
        return connection.execute(sql).fetchone()[0]
    finally:
        connection.close()


def pandas_truth(record: dict) -> Any:
    """The same aggregate written in pandas, as an independent cross-check."""
    frame = pd.DataFrame({name: column["data"] for name, column in record["sql_columns"].items()})
    operation, target = re.match(r"select (\w+) \( (\S+) \) from w", record["sql"]).groups()
    if target == "*":
        return len(frame)
    values = frame.loc[pd.to_numeric(frame["agg"]).eq(0), target].dropna()
    if operation == "count":
        return len(values)
    if values.empty:
        return None
    result = getattr(values, {"avg": "mean"}.get(operation, operation))()
    return result.item() if hasattr(result, "item") else result


def gold_number(answers: list[str]) -> tuple[Fraction, int] | None:
    """A single numeric WikiTableQuestions answer and its decimal places.

    Annotators wrote some numbers with a currency sign, an ordinal suffix or
    truncated decimals; those spellings still name the number.
    """
    if len(answers) != 1:
        return None
    match = GOLD_NUMBER.fullmatch(answers[0].strip())
    if not match:
        return None
    whole, fraction = match.group(1).replace(",", ""), match.group(2) or ""
    return Fraction(Decimal(whole + fraction)), max(len(fraction) - 1, 0)


def agrees_with_gold(value: Any, gold: tuple[Fraction, int] | None) -> bool:
    exact = number(value)
    if gold is None or exact is None:
        return False
    target, places = gold
    with localcontext() as context:
        context.prec = 60
        decimal = Decimal(exact.numerator) / Decimal(exact.denominator)
        quantum = Decimal(1).scaleb(-places)
        return any(Fraction(decimal.quantize(quantum, rounding=mode)) == target
                   for mode in (ROUND_HALF_EVEN, ROUND_HALF_UP, ROUND_DOWN))


# Receipts and rounding -------------------------------------------------------


def receipt_failures(outcome: Outcome) -> list[str]:
    """What the separate verifier (verify/verify.ts) found when it redid the answer from its receipt."""
    return outcome.extra["said"]["checked"] or []


def headline_issues(outcome: Outcome, truth: dict[str | None, Fraction | None], operation: str) -> list[str]:
    """A correct value must also display as the truth, rounded to the digits shown.

    Wrong values are already counted as wrong; this isolates the rounding
    between the exact result and the number a person reads.
    """
    issues = []
    for key, shown in outcome.extra["shown"].items():
        value = truth.get(key)
        if value is None or classify(outcome.values[key], value, operation) == "wrong":
            continue
        match = SHOWN.search(shown)
        digits = match.group(0).replace(",", "").replace("\u2212", "-")
        places = len(digits.partition(".")[2])
        with localcontext(Context(prec=80)):
            exact = Decimal(value.numerator) / Decimal(value.denominator)
            right = any(exact.quantize(Decimal(1).scaleb(-places), rounding=mode) == Decimal(digits)
                        for mode in (ROUND_HALF_EVEN, ROUND_HALF_UP))
        if not right:
            issues.append(f"{key}: shows {shown}, the exact value is {text(value)}")
    return issues


# Splits ----------------------------------------------------------------------


def half(table: str) -> str:
    """The parser's rules were written against the "dev" half of the tables only."""
    return "held-out" if int(hashlib.sha256(table.encode()).hexdigest(), 16) % 2 else "dev"


def outcome_text(outcome: Outcome, keys: list[str | None]) -> dict[str, Any]:
    if outcome.error is not None:
        return {"refused": outcome.error}
    return {str(key): text(outcome.values.get(key)) for key in keys} | (
        {"extra_groups": sorted(str(k) for k in outcome.values if k not in keys)}
        if any(k not in keys for k in outcome.values) else {})


def names_gold(outcome: Outcome, answers: list[str]) -> bool:
    """The answer is the name (or the list of names) the annotators gave."""
    said, tidy = outcome.extra["said"], lambda label: " ".join(str(label).casefold().split())  # noqa: E731
    want = {tidy(answer) for answer in answers}
    if len(want) == 1 and {tidy(said["name"]), tidy(said["shown"])} & want:
        return True
    return bool(said["parts"]) and {tidy(label) for label, _, _ in said["parts"]} == want


def run_wtq(manifest: dict) -> dict[str, Any]:
    tables = manifest["wtq"]["tables"]
    records = [json.loads(line) for line in (INPUTS / manifest["wtq"]["questions_file"]).read_text("utf-8").splitlines()]
    questions, specs, excluded, checks, headline, kept = [], [], [], [], [], []

    for record in records:
        gold = gold_number(record["answer"])
        truth = None
        if record["stratum"] == "supported":
            spec = Spec(record["spec"]["operation"], record["spec"]["column"])
            truth_value, check = squall_truth(record), pandas_truth(record)
            truth = number(truth_value)
            if truth_value is not None and truth is None:
                excluded.append({"id": record["id"], "reason": f"SQL result {text(truth_value)} is not a number"})
                continue
            if classify(check, truth, spec.operation) == "wrong":
                excluded.append({"id": record["id"], "reason": f"DuckDB {text(truth_value)} and pandas {text(check)} disagree"})
                continue
            if not agrees_with_gold(truth_value, gold):
                excluded.append({"id": record["id"], "reason": f"SQL truth {text(truth_value)} does not match the "
                                                             f"WikiTableQuestions answer {record['answer']}"})
                continue

        kept.append((record, gold, truth))

    asked, places = [], []
    for record, _, _ in kept:
        table = tables[record["table"]]
        tracks = {"verbatim": record["question"]}
        if record["stratum"] == "supported":
            tracks["canonical"] = Spec(record["spec"]["operation"], record["spec"]["column"]).question()
        for track, question in tracks.items():
            asked.append((table["file"], table["wikipedia_title"], question))
            places.append((record["id"], track))
    answers = dict(zip(places, ask_tablebeam(asked)))

    for record, gold, truth in kept:
        path = INPUTS / tables[record["table"]]["file"]
        content = path.read_bytes()
        supported = record["stratum"] == "supported"
        spec = Spec(record["spec"]["operation"], record["spec"]["column"]) if supported else None
        for track in ("verbatim", "canonical") if supported else ("verbatim",):
            outcome = answers[record["id"], track]
            item = {"id": record["id"], "table": record["table"], "half": half(record["table"]), "stratum": record["stratum"],
                    "track": track, "question": record["question"] if track == "verbatim" else spec.question(),
                    "wtq_answer": record["answer"], "truth": text(truth) if supported else None}
            if outcome.error is not None:
                item["outcome"] = "refused"
                item["detail"] = outcome.error
            else:
                said = outcome.extra["said"]
                item["reading"] = said["reading"]
                item["answer"] = said["name"] or said["shown"]
                value = outcome.values.get(ALL)
                if supported:
                    right = value is not None and classify(value, truth, spec.operation) != "wrong"
                else:
                    right = names_gold(outcome, record["answer"]) or agrees_with_gold(value, gold)
                item["outcome"] = "correct" if right else "wrong"
                checks.append({"split": "wtq", "id": record["id"], "track": track, "failures": receipt_failures(outcome),
                               "unchecked": said["unchecked"]})
                if supported and right:
                    headline += [{"split": "wtq", "id": record["id"], "track": track, "issue": issue}
                                 for issue in headline_issues(outcome, {ALL: truth}, spec.operation)]
            questions.append(item)

        if not supported:
            continue
        outcomes = {"tablebeam": answers[record["id"], "canonical"], "pandas": run_pandas(path, spec),
                    "sqlite": run_sqlite(content, spec), "duckdb": run_duckdb(path, spec)}
        expected = {ALL: truth}
        specs.append({
            "id": record["id"], "table": record["table"], "spec": spec.label(), "reference": text(truth),
            "scores": {name: compare(outcomes[name], expected, spec.operation) for name in EXECUTORS},
            "values": {name: outcome_text(outcomes[name], [ALL]) for name in EXECUTORS},
        })
    return {"questions": questions, "specs": specs, "excluded": excluded,
            "checks": checks, "headline": headline}


def numeric_specs(table: dict) -> list[Spec]:
    specs = []
    for group in [None, *table["groups"]]:
        specs.append(Spec("count", None, group))
        specs.extend(Spec(op, measure, group) for measure in table["measures"] for op in table["operations"])
    return specs


def run_numeric(manifest: dict) -> dict[str, Any]:
    specs, reference_mismatches, checks, headline = [], [], [], []
    asked = [(table["file"], "", spec.question()) for table in manifest["numeric"] for spec in numeric_specs(table)]
    answers = iter(ask_tablebeam(asked))
    for table in manifest["numeric"]:
        path = INPUTS / table["file"]
        content = path.read_bytes()
        for spec in numeric_specs(table):
            truth = reference(content, spec, table)
            if spec.operation != "median" and duckdb_reference(path, spec, table) != truth:
                reference_mismatches.append({"table": table["file"], "spec": spec.label()})
            tablebeam = next(answers)
            if tablebeam.error is None:
                if tablebeam.extra["parsed"] != spec:
                    tablebeam = Outcome(error=f"parser: read the question as {tablebeam.extra['said']['reading']}")
                else:
                    where = f"{table['file']} {spec.label()}"
                    checks.append({"split": "numeric", "id": where, "failures": receipt_failures(tablebeam),
                                   "unchecked": tablebeam.extra["said"]["unchecked"]})
                    headline += [{"split": "numeric", "id": where, "issue": issue}
                                 for issue in headline_issues(tablebeam, truth, spec.operation)]
            outcomes = {"tablebeam": tablebeam, "pandas": run_pandas(path, spec),
                        "sqlite": run_sqlite(content, spec), "duckdb": run_duckdb(path, spec)}
            keys = sorted(truth, key=lambda key: (key is not None, str(key)))
            specs.append({
                "id": f"{table['file']} {spec.label()}", "table": table["file"], "spec": spec.label(),
                "reference": {str(key): text(truth[key]) for key in keys},
                "scores": {name: compare(outcomes[name], truth, spec.operation) for name in EXECUTORS},
                "values": {name: outcome_text(outcomes[name], keys) for name in EXECUTORS},
            })
    return {"specs": specs, "reference_mismatches": reference_mismatches,
            "checks": checks, "headline": headline}


# Metrics and report ----------------------------------------------------------


def question_metrics(items: list[dict]) -> dict[str, Any]:
    n = len(items)
    count = lambda *names: sum(item["outcome"] in names for item in items)  # noqa: E731
    return {
        "n": n,
        "correct": rate(count("correct"), n),
        "refused": rate(count("refused"), n),
        "wrong": rate(count("wrong"), n),
    }


def executor_metrics(specs: list[dict]) -> dict[str, Any]:
    result = {}
    for name in EXECUTORS:
        statuses = [spec["scores"][name]["status"] for spec in specs]
        n = len(statuses)
        result[name] = {
            "n": n,
            "exact": rate(statuses.count("exact"), n),
            "correct": rate(statuses.count("exact") + statuses.count("rounded"), n),
            "silent_wrong": rate(statuses.count("wrong"), n),
            "refused": rate(statuses.count("refused"), n),
        }
    return result


def percent(entry: dict) -> str:
    if entry["n"] == 0:
        return "n/a"
    low, high = entry["ci95"]
    return f"{entry['rate'] * 100:.1f}% ({low * 100:.1f}–{high * 100:.1f})"


def markdown(results: dict) -> str:
    lines = [
        "# Tablebeam engine evaluation results",
        "",
        "Generated by `python eval/run_eval.py` from the pinned files in `eval/inputs/`. "
        "Rates show the 95% Wilson interval in brackets. The Evaluation section of the main "
        "README describes the method and its limits.",
        "",
        f"Inputs manifest SHA-256: `{results['inputs_manifest_sha256']}`. "
        + ", ".join(f"{k} {v}" for k, v in results["versions"].items()) + ".",
        "",
        "## 1. Real questions (WikiTableQuestions with SQUALL SQL)",
        "",
        "| Questions | n | Correct | Refused | Wrong |",
        "|---|---|---|---|---|",
    ]
    for name, metrics in results["questions"]["metrics"].items():
        lines.append(f"| {name} | {metrics['n']} | {percent(metrics['correct'])} | "
                     f"{percent(metrics['refused'])} | {percent(metrics['wrong'])} |")
    lines += ["", "Plain wording asks the same calculation in the README's form, such as `Total Gold`. The rules that "
              "read a question were written against the dev half of the tables. The held-out half was run once, after "
              "they were fixed.", ""]

    for title, key in (("2. Executors on the WikiTableQuestions specs", "wtq"),
                       ("3. Executors on real CSVs with hard number formats", "numeric"),
                       ("4. Executors, both spec sets", "all")):
        lines += [f"## {title}", "", "| Executor | n | Exact | Correct | Silent wrong | Refused |", "|---|---|---|---|---|---|"]
        for name, metrics in results["executors"][key].items():
            lines.append(f"| {name} | {metrics['n']} | {percent(metrics['exact'])} | {percent(metrics['correct'])} | "
                         f"{percent(metrics['silent_wrong'])} | {percent(metrics['refused'])} |")
        lines.append("")
    lines += ["Per table (real CSVs):", "", "| Table | Specs | Tablebeam wrong/refused | pandas wrong/refused | "
              "SQLite wrong/refused | DuckDB wrong/refused |", "|---|---|---|---|---|---|"]
    for table, metrics in results["executors"]["numeric_by_table"].items():
        cells = [f"{m['silent_wrong']['count']}/{m['refused']['count']}" for m in metrics.values()]
        lines.append(f"| {table} | {metrics['tablebeam']['n']} | " + " | ".join(cells) + " |")

    receipts = results["receipts"]
    lines += ["", "## 5. Receipts", "",
              f"Answers: {receipts['answers']}. Redone from their receipt by the separate verifier: {receipts['checked']}. "
              f"Failures: {len(receipts['failures'])}. Without a receipt: {receipts['answers'] - receipts['checked']}.", ""]
    lines += [f"- {f['split']} {f['id']}{' ' + f['track'] if 'track' in f else ''}: {'; '.join(f['failures'])}"
              for f in receipts["failures"]]
    lines += ["", "## 6. Displayed (rounded) values that differ from the exact value rounded", ""]
    lines += [f"- {h['split']} {h['id']}: {h['issue']}" for h in results["headline"]] or ["None."]

    lines += ["", "## 7. Every wrong Tablebeam answer to a real question", ""]
    wrong = [q for q in results["questions"]["items"] if q["outcome"] == "wrong"]
    lines += [f"- {q['id']} ({q['track']}, table {q['table']}): {q['question']!r} read as {q['reading']!r}, "
              f"answered {q['answer']}, truth {q['truth']}, WikiTableQuestions answer {q['wtq_answer']}"
              for q in wrong] or ["None."]

    lines += ["", "## 8. Every spec where an executor is wrong or the executors disagree", "",
              "Values are the executor's raw result; `refused` gives its error. Grouped specs list wrong groups.", ""]
    for split in ("wtq", "numeric"):
        lines += [f"### {split}", "", "| Spec | Reference | Tablebeam | pandas | SQLite | DuckDB |", "|---|---|---|---|---|---|"]
        for spec in results["specs"][split]:
            statuses = [spec["scores"][name]["status"] for name in EXECUTORS]
            if "wrong" not in statuses and len(set(statuses)) == 1:
                continue
            lines.append(f"| {spec['id']} | {summary_reference(spec)} | "
                         + " | ".join(summary_cell(spec, name) for name in EXECUTORS) + " |")
        lines.append("")
    lines += ["## 9. Questions excluded because the ground truth did not hold", ""]
    lines += [f"- {e['id']}: {e['reason']}" for e in results["questions"]["excluded"]] or ["None."]
    lines += ["", "## 10. Reference cross-check (exact fractions against DuckDB DECIMAL)", ""]
    lines += [f"- {m['table']} {m['spec']}" for m in results["reference_mismatches"]] or ["No disagreement."]
    return "\n".join(line.replace("\n", " ") for line in lines) + "\n"


def summary_reference(spec: dict) -> str:
    reference_values = spec["reference"]
    if isinstance(reference_values, str):
        return reference_values
    return reference_values[ALL] if ALL in reference_values else f"{len(reference_values)} groups"


def summary_cell(spec: dict, name: str) -> str:
    score, values = spec["scores"][name], spec["values"][name]
    if score["status"] == "refused":
        return "refused: " + score["detail"].replace("|", "/")[:80]
    if ALL in values:
        shown = values[ALL]
    else:
        wrong = score["wrong_groups"] + score["missing_groups"] + score["unexpected_groups"]
        shown = f"{len(wrong)} groups wrong" + (": " + ", ".join(
            f"{key}={values.get(str(key), 'absent')}" for key in wrong[:3]) if wrong else "")
    return f"{score['status']}: {shown}".replace("|", "/")


def main() -> None:
    warnings.simplefilter("ignore")
    manifest_path = INPUTS / "manifest.json"
    manifest = json.loads(manifest_path.read_text("utf-8"))
    pinned = [(manifest["wtq"]["questions_file"], manifest["wtq"]["questions_sha256"])]
    pinned += [(t["file"], t["sha256"]) for t in manifest["wtq"]["tables"].values()]
    pinned += [(t["file"], t["sha256"]) for t in manifest["numeric"]]
    changed = [name for name, digest in pinned if sha256(INPUTS / name) != digest]
    if changed:
        raise SystemExit(f"Pinned inputs changed: {changed[:5]}")

    wtq, numeric = run_wtq(manifest), run_numeric(manifest)
    items = wtq["questions"]
    pick = lambda stratum, track: [q for q in items if q["stratum"] in stratum and q["track"] == track]  # noqa: E731
    by_table = {}
    for table in manifest["numeric"]:
        by_table[table["file"]] = executor_metrics([s for s in numeric["specs"] if s["table"] == table["file"]])
    checks = wtq["checks"] + numeric["checks"]
    results = {
        "inputs_manifest_sha256": sha256(manifest_path),
        "versions": {
            "python": platform.python_version(), "pandas": pd.__version__, "numpy": numpy.__version__,
            "duckdb": duckdb.__version__, "sqlite": sqlite3.sqlite_version,
        },
        "questions": {
            "metrics": {
                f"{name}, {side}": question_metrics([q for q in pick(stratum, track) if side == "all tables" or q["half"] == side])
                for name, stratum, track in (
                    ("one-column calculations in plain wording", {"supported"}, "canonical"),
                    ("one-column calculations as people asked them", {"supported"}, "verbatim"),
                    ("other questions as people asked them", {"unsupported"}, "verbatim"))
                for side in ("dev", "held-out", "all tables")
            },
            "items": items,
            "excluded": wtq["excluded"],
        },
        "executors": {
            "wtq": executor_metrics(wtq["specs"]),
            "numeric": executor_metrics(numeric["specs"]),
            "all": executor_metrics(wtq["specs"] + numeric["specs"]),
            "numeric_by_table": by_table,
        },
        "receipts": {"answers": len(checks), "checked": sum(not c["unchecked"] for c in checks),
                     "failures": [c for c in checks if c["failures"]],
                     "without": dict(Counter(c["unchecked"] for c in checks if c["unchecked"]))},
        "headline": wtq["headline"] + numeric["headline"],
        "specs": {"wtq": wtq["specs"], "numeric": numeric["specs"]},
        "reference_mismatches": numeric["reference_mismatches"],
    }
    (ROOT / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=1, sort_keys=True) + "\n", "utf-8")
    (ROOT / "results.md").write_text(markdown(results), "utf-8")
    for name, metrics in results["questions"]["metrics"].items():
        print(f"{name}: n={metrics['n']} correct {percent(metrics['correct'])} "
              f"refused {percent(metrics['refused'])} wrong {percent(metrics['wrong'])}")
    for key in ("wtq", "numeric"):
        for name, metrics in results["executors"][key].items():
            print(f"{key} {name}: exact {percent(metrics['exact'])} correct {percent(metrics['correct'])} "
                  f"silent wrong {percent(metrics['silent_wrong'])} refused {percent(metrics['refused'])}")
    print(f"receipt failures {len(results['receipts']['failures'])} of {results['receipts']['checked']} checked; "
          f"display mismatches {len(results['headline'])}; excluded {len(wtq['excluded'])}")


if __name__ == "__main__":
    main()
