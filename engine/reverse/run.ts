/** Runs a program exactly, away from the search that proposed it.
 *
 * The search works in doubles because it tries tens of thousands of programs.
 * Nothing it finds is reported until this file has repeated the calculation in
 * exact fractions and named the cells it read.
 */

import { add, compare, decimal, divide, multiply, ratio, subtract, type Ratio } from "../exact.ts";
import { isMissing } from "../number.ts";
import { keyOf, type Sheet } from "../sheet.ts";
import { DATA_FRAME_MISSING, headingRows, readCell, totalRows } from "./cells.ts";
import type { Aggregate, Program, Read, Rows, Simple, Step, Where } from "./program.ts";

export type CellAt = [row: number, col: number];
export interface Result {
  value: Ratio | null;
  /** Set when the result is a cell's text or several cells joined together. */
  text: string | null;
  cells: CellAt[];
  /** Cells of the same columns that took no part. */
  excluded: CellAt[];
}

const number = (text: string): Ratio => {
  const [whole, fraction = ""] = text.split(".");
  return decimal(BigInt(whole + fraction), fraction.length);
};
export const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The read that a condition or a plain lookup uses for this column. */
export function plainRead(sheet: Sheet, col: number): Read {
  const column = sheet.columns[col];
  return column.numbers ? "value" : column.type === "date" ? "year" : "first";
}

export function meets(sheet: Sheet, where: Where): (row: number) => boolean {
  const { col, is, value } = where;
  if (is === "=" || is === "≠") {
    const key = keyOf(value);
    return (row) => { const text = sheet.table.raw(row, col); return text.trim() !== "" && (keyOf(text) === key) === (is === "="); };
  }
  const bound = number(value), read = is === "year" ? "year" : plainRead(sheet, col);
  return (row) => {
    const amount = readCell(sheet, row, col, read);
    if (!amount) return false;
    const order = compare(amount, bound);
    return is === "year" ? order === 0 : is === ">" ? order > 0 : is === "≥" ? order >= 0 : is === "<" ? order < 0 : order <= 0;
  };
}

export const rowText = (sheet: Sheet, row: number) => sheet.columns.map(({ index }) => sheet.table.raw(row, index)).join("\u0001");

export function selectRows(sheet: Sheet, rows: Rows, col: number | null): number[] {
  const totals = rows.totals ? null : totalRows(sheet, col), headings = rows.headings ? null : headingRows(sheet);
  let chosen: number[] = [];
  for (let row = 0; row < sheet.table.rows; row++) if (!totals?.has(row) && !headings?.has(row)) chosen.push(row);
  if (rows.first !== undefined) chosen = chosen.slice(0, rows.first);
  if (rows.unique === "rows") {
    const seen = new Set<string>();
    chosen = chosen.filter((row) => { const text = rowText(sheet, row); return !seen.has(text) && !!seen.add(text); });
  }
  for (const where of rows.where) chosen = chosen.filter(meets(sheet, where));
  if (rows.without) chosen = chosen.filter((row) => !rows.without!.includes(row));
  if (rows.twice) chosen = chosen.flatMap((row) => (rows.twice!.includes(row) ? [row, row] : [row]));
  return chosen;
}

const count = (n: number) => ratio(BigInt(n));

function reduce(op: "mean" | "max" | "min" | "median", values: Ratio[]): Ratio | null {
  if (!values.length) return null;
  if (op === "mean") return divide(values.reduce(add), count(values.length));
  const sorted = [...values].sort(compare), middle = sorted.length >> 1;
  if (op === "median") return sorted.length % 2 ? sorted[middle] : divide(add(sorted[middle - 1], sorted[middle]), ratio(2n));
  return op === "min" ? sorted[0] : sorted.at(-1)!;
}

/** Adding hundreds of unlike fractions makes numbers of a hundred thousand digits. Sixty decimals settle any claim. */
const settle = ({ n, d }: Ratio) => decimal((n * 10n ** 60n) / d, 60);
const where = (rows: number[], col: number): CellAt[] => rows.map((row) => [row, col]);
const nothing: Result = { value: null, text: null, cells: [], excluded: [] };

/** The column that names each row, to point at when rows are counted. */
export const labelColumn = (sheet: Sheet) => sheet.columns.find((column) => column.type === "text")?.index ?? 0;

export function aggregate(sheet: Sheet, step: Aggregate, only?: number[]): Result {
  const { op, col, read, blanks } = step;
  const rows = only ?? selectRows(sheet, step.rows, col);
  const target = col ?? labelColumn(sheet);
  const finish = (value: Ratio | null, used: number[], text: string | null = null): Result => {
    const seen = new Set(used), excluded: CellAt[] = [];
    for (let row = 0; row < sheet.table.rows; row++) if (!seen.has(row)) excluded.push([row, target]);
    return { value, text, cells: where(used, target), excluded };
  };
  if (op === "count") return finish(count(rows.length), rows);
  if (col === null) return nothing;
  const raw = (row: number) => sheet.table.raw(row, col);
  if (op === "filled") { const used = rows.filter((row) => !isMissing(raw(row))); return finish(count(used.length), used); }
  if (op === "distinct") {
    const first = new Map<string, number>();
    for (const row of rows) { const key = keyOf(raw(row)); if (key && !isMissing(raw(row)) && !first.has(key)) first.set(key, row); }
    return finish(count(first.size), [...first.values()]);
  }
  if (op === "join") { const used = rows.filter((row) => !DATA_FRAME_MISSING.has(raw(row))); return finish(null, used, used.map(raw).join("")); }
  if (read === "text") {
    const used = rows.filter((row) => (blanks === "skip" ? !isMissing(raw(row)) : raw(row).trim() !== "")).sort((a, b) => byText(raw(a), raw(b)));
    if (!used.length) return nothing;
    const best = used[op === "min" ? 0 : op === "max" ? used.length - 1 : (used.length - 1) >> 1];
    return finish(readCell(sheet, best, col, plainRead(sheet, col)), [best], raw(best).trim());
  }
  const values = new Map<number, Ratio>();
  for (const row of rows) { const amount = readCell(sheet, row, col, read); if (amount) values.set(row, amount); }
  let used = rows.filter((row) => values.has(row));
  if (step.rows.unique === "values") {
    const seen = new Set<string>();
    used = used.filter((row) => { const { n, d } = values.get(row)!; const key = `${n}/${d}`; return !seen.has(key) && !!seen.add(key); });
  }
  if (!used.length) return nothing;
  const amounts = used.map((row) => values.get(row)!);
  if (blanks === "zero" && op !== "sum") for (const row of rows) if (!values.has(row)) amounts.push(ratio(0n));
  if (op === "sum" || op === "mean") {
    // One common denominator keeps this linear in the number of rows.
    const shared = amounts.reduce((most, { d }) => (most % d === 0n ? most : d % most === 0n ? d : most * d), 1n);
    const total = ratio(amounts.reduce((sum, { n, d }) => sum + n * (shared / d), 0n), shared);
    return finish(op === "sum" ? total : divide(total, count(amounts.length)), used);
  }
  if (op === "range") {
    const [low, high] = [reduce("min", amounts)!, reduce("max", amounts)!];
    return finish(subtract(high, low), used.filter((row) => [low, high].some((end) => compare(values.get(row)!, end) === 0)));
  }
  const result = reduce(op, amounts)!;
  const hit = used.filter((row) => compare(values.get(row)!, result) === 0);
  if (op !== "median" || hit.length) return finish(result, hit);
  const sorted = [...used].sort((a, b) => compare(values.get(a)!, values.get(b)!));
  return finish(result, amounts.length === used.length ? [sorted[sorted.length / 2 - 1], sorted[sorted.length / 2]] : used);
}

export function simple(sheet: Sheet, step: Simple): Result {
  if (step.kind === "aggregate") return aggregate(sheet, step);
  return { value: readCell(sheet, step.row, step.col, step.read), text: sheet.table.raw(step.row, step.col).trim(), cells: [[step.row, step.col]], excluded: [] };
}

function runStep(sheet: Sheet, step: Step): Result {
  switch (step.kind) {
    case "aggregate": case "cell": return simple(sheet, step);
    case "combine": {
      const [left, right] = [simple(sheet, step.left), simple(sheet, step.right)];
      if (!left.value || !right.value || (step.how !== "difference" && right.value.n === 0n)) return nothing;
      const seen = new Set<number>(), fresh = ([row, col]: CellAt) => { const key = row * sheet.table.cols + col; return !seen.has(key) && !!seen.add(key); };
      const cells = [...left.cells, ...right.cells].filter(fresh), excluded = [...left.excluded, ...right.excluded].filter(fresh);
      const gap = subtract(left.value, right.value), hundred = ratio(100n);
      const value = step.how === "difference" ? gap : step.how === "ratio" ? divide(left.value, right.value)
        : multiply(divide(step.how === "change" ? gap : left.value, right.value), hundred);
      return { value, text: null, cells, excluded };
    }
    case "grouped": {
      const groups = new Map<string, number[]>();
      for (const row of selectRows(sheet, step.inner.rows, step.inner.col)) {
        const key = keyOf(sheet.table.raw(row, step.by));
        if (!key) continue;
        const known = groups.get(key);
        if (known) known.push(row); else groups.set(key, [row]);
      }
      const parts = [...groups.values()].map((rows) => aggregate(sheet, step.inner, rows)).filter((part) => part.value);
      const value = reduce(step.outer, parts.map((part) => part.value!));
      if (!value) return nothing;
      const chosen = step.outer === "mean" || step.outer === "median" ? parts : parts.filter((part) => compare(part.value!, value) === 0);
      const cells = chosen.flatMap((part) => part.cells), used = new Set(cells.map(([row]) => row));
      const target = step.inner.col ?? labelColumn(sheet), excluded: CellAt[] = [];
      for (let row = 0; row < sheet.table.rows; row++) if (!used.has(row)) excluded.push([row, target]);
      return { value, text: null, cells, excluded };
    }
    case "row_ratios": {
      const parts: Ratio[] = [], cells: CellAt[] = [], excluded: CellAt[] = [];
      for (const row of selectRows(sheet, step.rows, null)) {
        const [top, bottom] = [readCell(sheet, row, step.top, "value"), readCell(sheet, row, step.bottom, "value")];
        const here: CellAt[] = [[row, step.top], [row, step.bottom]];
        if (!top || !bottom || bottom.n === 0n) { excluded.push(...here); continue; }
        parts.push(divide(top, bottom));
        cells.push(...here);
      }
      const value = reduce("mean", parts.length > 200 ? parts.map(settle) : parts);
      return value ? { value: step.percent ? multiply(value, ratio(100n)) : value, text: null, cells, excluded } : nothing;
    }
  }
}

export function run(sheet: Sheet, program: Program): Result {
  const result = runStep(sheet, program.step);
  if (!result.value) return result;
  let { value } = result;
  if (program.times) value = multiply(value, number(program.times));
  if (program.plus) value = add(value, count(program.plus));
  return { ...result, value };
}
