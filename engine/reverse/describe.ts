/** One plain sentence for each program, saying what the number is consistent with. */

import { withUnit } from "../answer.ts";
import { quote } from "../describe.ts";
import { group, show, type Ratio } from "../exact.ts";
import type { Sheet } from "../sheet.ts";
import { headingRows, totalRows } from "./cells.ts";
import type { Aggregate, Mistake, Op, Program, Rows, Simple, Step, Where } from "./program.ts";

const list = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
const plural = (count: number, word: string) => `${group(String(count))} ${word}${count === 1 ? "" : "s"}`;
const nameOf = (sheet: Sheet, col: number) => { const { name } = sheet.columns[col]; return name.length > 48 ? `${name.slice(0, 45)}...` : name; };
const clip = (text: string) => { const clean = text.replace(/\s+/g, " ").trim(); return clean.length > 40 ? `${clean.slice(0, 37)}...` : clean; };

/** The words that name a row: its first cell that isn't a number, or its number. */
export function rowName(sheet: Sheet, row: number, avoid?: number): string {
  const column = sheet.columns.find(({ index, type }) => index !== avoid && type === "text" && sheet.table.raw(row, index).trim());
  return column ? `row ${row + 1} (${clip(sheet.table.raw(row, column.index))})` : `row ${row + 1}`;
}

const IS: Record<Where["is"], string> = { "=": "is", "≠": "is not", ">": "is more than", "≥": "is at least", "<": "is less than", "≤": "is at most", year: "is in" };
const condition = (sheet: Sheet, rows: Rows) =>
  rows.where.length ? ` where ${rows.where.map(({ col, is, value }) => `${nameOf(sheet, col)} ${IS[is]} ${clip(value)}`).join(" and ")}` : "";

function aggregateText(sheet: Sheet, { op, col, read, rows }: Aggregate): string {
  const name = col === null ? "" : nameOf(sheet, col), where = condition(sheet, rows);
  if (read === "text" && op !== "join") return `the ${name} that comes ${op === "min" ? "first" : op === "max" ? "last" : "in the middle"} in alphabetical order${where}`;
  const said: Record<Op, string> = {
    count: "a count of the rows", filled: `a count of the rows with a ${name}`, distinct: `the number of different ${name} values`, sum: `${name} added up`,
    mean: `the average ${name}`, median: `the median ${name}`, min: `the lowest ${name}`, max: `the highest ${name}`, range: `the gap between the highest and lowest ${name}`,
    join: `the ${name} cells run together as text`,
  };
  return said[op] + where;
}

function simpleText(sheet: Sheet, step: Simple): string {
  return step.kind === "cell" ? `${nameOf(sheet, step.col)} in ${rowName(sheet, step.row, step.col)}` : aggregateText(sheet, step);
}

export function stepText(sheet: Sheet, step: Step): string {
  switch (step.kind) {
    case "aggregate": case "cell": return simpleText(sheet, step);
    case "combine": {
      const [left, right] = [simpleText(sheet, step.left), simpleText(sheet, step.right)];
      if (step.how === "difference") return `${left}, minus ${right}`;
      if (step.how === "change") return `the percentage change from ${right} to ${left}`;
      return step.how === "percent" ? `${left}, as a percentage of ${right}` : `${left}, divided by ${right}`;
    }
    case "grouped": {
      const by = nameOf(sheet, step.by), inner = step.inner.op === "count" ? "row counts" : `${step.inner.op === "mean" ? "averages" : "totals"} of ${nameOf(sheet, step.inner.col!)}`;
      return `the ${{ mean: "average", max: "highest", min: "lowest", median: "median" }[step.outer]} of the ${inner} for each ${by}`;
    }
    case "row_ratios": return `the average of each row's own ${nameOf(sheet, step.top)} divided by ${nameOf(sheet, step.bottom)}${step.percent ? ", as a percentage" : ""}${condition(sheet, step.rows)}`;
  }
}

const mainPart = (step: Step): Aggregate | null =>
  step.kind === "aggregate" ? step : step.kind === "grouped" ? step.inner : step.kind === "combine" ? (step.right.kind === "aggregate" ? step.right : null) : null;

function example(sheet: Sheet, col: number, rows: number[], test: (cell: string) => boolean): string {
  const row = rows.find((at) => test(sheet.table.raw(at, col).trim()));
  return row === undefined ? "" : `, such as ${quote(sheet.table.raw(row, col))} in row ${row + 1}`;
}

/** How the slip shows in this table, naming a cell where one can be pointed at. */
function slipText(sheet: Sheet, mistake: Mistake, program: Program, changed: number[]): string {
  const part = mainPart(program.step), col = part?.col ?? null, { rows } = sheet.table, all = Array.from({ length: rows }, (_, row) => row);
  const named = (at: number[]) => (at.length > 3 ? `${at.length} rows, from ${rowName(sheet, at[0], col ?? undefined)}` : list(at.map((row) => {
    const skip = sheet.summaries.skips.get(row) ?? sheet.summaries.doubts.find((doubt) => doubt.row === row);
    return skip?.label ? `row ${row + 1} (${clip(skip.label)})` : rowName(sheet, row, col ?? undefined);
  })));
  switch (mistake) {
    case "total_row": { const at = [...totalRows(sheet, col)].sort((a, b) => a - b); return `with ${at.length === 1 ? "a total row" : "total rows"} counted as data: ${named(at)}`; }
    case "heading_row": { const at = [...headingRows(sheet)].sort((a, b) => a - b); return `with ${plural(at.length, "row")} counted that ${at.length === 1 ? "is a heading or blank" : "are headings or blank"}`; }
    case "header_row": return "with the column names counted as a row";
    case "text_order": return "which compares the cells as text and not as numbers";
    case "joined_text": return "where a sum should have been taken";
    case "leading_digits": return `reading only the digits at the front of each cell${col === null ? "" : example(sheet, col, changed.length ? changed : all, (cell) => /\d/.test(cell) && !/^[+-]?\d+(\.\d+)?$/.test(cell))}`;
    case "blank_zero": return `with cells that hold no number counted as zero${col === null ? "" : example(sheet, col, all.filter((row) => !totalRows(sheet, col).has(row)), (cell) => !/\d/.test(cell))}`;
    case "skipped_cells": return `skipping cells that aren't plain numerals${col === null ? "" : example(sheet, col, changed.length ? changed : all, (cell) => /\d/.test(cell) && !/^[+-]?\d+(\.\d+)?$/.test(cell))}`;
    case "separator": return `with the comma and the point taken the wrong way round${col === null ? "" : example(sheet, col, all, (cell) => /\d[.,]\d/.test(cell))}`;
    case "sign": return "with minus signs lost";
    case "unit": return `ignoring the units or words such as "million" in the cells`;
    case "float_precision": return "stored as a floating-point number, which can't hold this many digits";
    case "cut_decimals": return "with the extra decimals cut off and not rounded";
    case "first_rows": return `using only the first ${plural(part!.rows.first!, "row")}`;
    case "missed_row": return `leaving out ${rowName(sheet, part!.rows.without![0], col ?? undefined)}`;
    case "repeated_row": return `counting ${rowName(sheet, part!.rows.twice![0], col ?? undefined)} twice`;
    case "dropped_repeats": return part!.rows.unique === "values" ? "counting each repeated value once" : "counting repeated rows once";
    case "kept_repeats": return "with repeats counted each time";
    case "off_by_one": return "and one too few";
    case "average_of_averages": return "which gives small groups the same weight as large ones";
    case "average_of_ratios": return "which gives small rows the same weight as large ones";
    case "scale": return `${Number(program.times) > 1 ? "multiplied" : "divided"} by ${group(String(Number(program.times) > 1 ? Number(program.times) : Math.round(1 / Number(program.times))))}`;
    case "percent": return Number(program.times) > 1 ? "multiplied by 100, as if it were a share" : "divided by 100, as if it were a percentage";
    case "wrong_operation": return "which isn't the calculation asked for";
    case "wrong_column": return "which isn't the column asked about";
    case "wrong_filter": return "which isn't the set of rows asked about";
    case "ignored_filter": return "with the condition in the question ignored";
    case "boundary": return "which takes the condition in the question at a different edge or the wrong way round";
  }
}

export function figureText(sheet: Sheet, value: Ratio, step: Step): string {
  const part = mainPart(step), column = part?.col != null ? sheet.columns[part.col] : null;
  const plainUnit = step.kind === "aggregate" && !["count", "distinct", "filled"].includes(step.op) ? column?.numbers?.unit ?? "" : "";
  return withUnit(show(value, !column?.year && !column?.code).text, plainUnit);
}

export function sentence(sheet: Sheet, claimed: string, program: Program, changed: number[], corrected: string | null, rounded: string | null): string {
  const slips = program.mistakes.map((mistake) => slipText(sheet, mistake, program, changed));
  const shown = claimed.trim().length > 40 ? `${claimed.trim().slice(0, 37)}...` : claimed.trim();
  return `${shown} is consistent with ${stepText(sheet, program.step)}${slips.length ? `, ${slips.join(", and ")}` : ""}.`
    + (rounded ? ` Unrounded, that is ${rounded}.` : "") + (corrected ? ` Without the slip it comes to ${corrected}.` : "");
}
