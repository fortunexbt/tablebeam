/** Finds rows that summarise other rows, so nothing is counted twice.
 *
 * A label alone isn't proof ("Total Recall" is a film) and a matching sum alone
 * can be luck, so the two are weighed together:
 *
 * - A cell that reads just "Total", "Subtotal" or "Average" marks the row. If
 *   the row's own figures disagree with the rows it covers, that is reported.
 * - "Total" in a column of repeating categories (the type of an eclipse) is a
 *   category, unless the arithmetic says otherwise.
 * - A longer label ("Total North", "North total") needs matching arithmetic.
 * - An unlabelled row needs its figures to match in several columns at once,
 *   with numbers large enough that chance doesn't explain it.
 */

import type { Table } from "./csv.ts";
import { equal, divide, ratio, subtract, toFixed, places, type Ratio } from "./exact.ts";
import { MISSING, VALUE, sum, value, type Column, type Numbers } from "./columns.ts";

export type SkipKind = "total" | "average" | "heading" | "blank";

export interface Mismatch { col: number; stated: string; actual: string }

export interface Skip {
  row: number;
  kind: SkipKind;
  /** The cell that says so, when one does. */
  labelCol: number | null;
  label: string;
  /** Columns whose figure equals the sum (or mean) of `covers`. */
  proven: number[];
  /** Columns where it doesn't. */
  mismatches: Mismatch[];
  covers: number[];
}

const STRONG_TOTAL = /^(?:(?:grand|overall|sub|column|combined|running|all|world)[ -]?)?(?:sub-?)?totals?(?: \(?all\)?)?\W*$/i;
const STRONG_AVERAGE = /^(?:overall |column |career )?(?:averages?|means?|avg\.?)\W*$/i;
const WEAK_TOTAL = /^(?:grand |sub-?)?totals?\b|\b(?:sub-?)?totals?\W*$|^(?:career|overall|combined|sum|all)\b/i;
const MAX_PATTERN_ROWS = 5000, MAX_BLOCK = 400;

const additive = (columns: Column[]) =>
  columns.filter((c): c is Column & { numbers: Numbers } =>
    c.type === "number" && !c.year && !c.code && !!c.numbers && !c.numbers.conflict && !c.numbers.mixedUnits && !c.numbers.ordinal);

const fixed = (figure: Ratio) => toFixed(figure, Math.min(places(figure) ?? 4, 4));

export interface Summaries {
  skips: Map<number, Skip>;
  /** Labelled rows whose figures don't settle whether they are totals. */
  doubts: Skip[];
  /** Columns where "Total" turned out to be an ordinary value. */
  categories: { col: number; rows: number[] }[];
}

/** How surprising a match is: the bits in the matched figures. The largest
 * column is left out, because a Total column follows from the others. */
function surprise(figures: bigint[]): number {
  const sizes = figures.map((x) => Math.log2(1 + Math.abs(Number(x)))).sort((a, b) => a - b);
  if (sizes.length > 1) sizes.pop();
  return sizes.reduce((total, size) => total + size, 0);
}

/** Rows holding a label, found in one pass over the text and not cell by cell. */
function labelled(table: Table): Map<number, { col: number; text: string; strong: boolean; kind: "total" | "average" }> {
  const { text, starts, ends, cols } = table.buffers;
  const found = new Map<number, { col: number; text: string; strong: boolean; kind: "total" | "average" }>();
  const words = /total|average|\b(?:means?|avg|career|overall|combined|sum|all)\b/gi;
  for (let hit = words.exec(text); hit; hit = words.exec(text)) {
    let low = 0, high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((starts[middle] & 0x7fffffff) <= hit.index) low = middle; else high = middle - 1;
    }
    words.lastIndex = Math.max(words.lastIndex, ends[low]);
    const row = Math.floor(low / cols) - 1, col = low % cols;
    if (row < 0) continue;
    const cell = table.raw(row, col).replace(/\s+/g, " ").trim();
    if (cell.length > 60) continue;
    const kind = STRONG_AVERAGE.test(cell) ? "average" : "total";
    const strong = kind === "average" || STRONG_TOTAL.test(cell);
    if (!strong && !WEAK_TOTAL.test(cell)) continue;
    const known = found.get(row);
    if (!known || (strong && !known.strong)) found.set(row, { col, text: cell, strong, kind });
  }
  return found;
}

export function findSummaries(table: Table, columns: Column[]): Summaries {
  const skips = new Map<number, Skip>();
  const doubts: Skip[] = [];
  const measures = additive(columns);
  const mark = (row: number, kind: SkipKind, extra: Partial<Skip> = {}) =>
    skips.set(row, { row, kind, labelCol: null, label: "", proven: [], mismatches: [], covers: [], ...extra });

  // Blank rows, repeated headers, and headings stretched across every column.
  const heads = table.headers.map((header) => header.trim());
  for (let row = 0; row < table.rows; row++) {
    const first = table.raw(row, 0).trim();
    let same = true, header = first === heads[0], blank = first === "";
    for (let col = 1; col < table.cols && (same || header || blank); col++) {
      const cell = table.raw(row, col).trim();
      same &&= cell === first; header &&= cell === heads[col]; blank &&= cell === "";
    }
    if (blank) mark(row, "blank");
    else if (header && table.cols > 1) mark(row, "heading", { label: "the header again", labelCol: 0 });
    else if (same && table.cols > 2 && /\p{L}{2}/u.test(first)) mark(row, "heading", { label: first, labelCol: 0 });
  }

  const labels = labelled(table);
  for (const row of skips.keys()) labels.delete(row);
  const leaves: number[] = [];
  for (let row = 0; row < table.rows; row++) if (!labels.has(row) && !skips.has(row)) leaves.push(row);
  const order = [...labels.keys()].sort((a, b) => a - b);

  order.forEach((row, position) => {
    const label = labels.get(row)!;
    const previous = position ? order[position - 1] : -1, next = order[position + 1] ?? table.rows;
    const spans = [
      leaves.filter((leaf) => leaf > previous && leaf < row),
      leaves.filter((leaf) => leaf < row),
      leaves,
      leaves.filter((leaf) => leaf > row && leaf < next),
      leaves.filter((leaf) => leaf > row),
    ].filter((span) => span.length >= (label.strong ? 1 : 2));
    let best: { proven: number[]; mismatches: Mismatch[]; covers: number[] } | null = null;
    for (const covers of spans) {
      const proven: number[] = [], mismatches: Mismatch[] = [];
      for (const { index, numbers } of measures) {
        if (numbers.states[row] !== VALUE) continue;
        const { total, count } = sum(numbers, covers);
        if (!count) continue;
        const actual = label.kind === "average" ? divide(total, ratio(BigInt(count))) : total;
        const stated = value(numbers, row);
        if (equal(actual, stated)) { if (stated.n !== 0n) proven.push(index); }
        else mismatches.push({ col: index, stated: fixed(stated), actual: fixed(actual) });
      }
      if (!best || proven.length > best.proven.length) best = { proven, mismatches, covers };
    }
    if (!best) best = { proven: [], mismatches: [], covers: [] };
    const figures = best.proven.map((col) => BigInt(columns[col].numbers!.mantissas[row]));
    const skip: Skip = { row, kind: label.kind, labelCol: label.col, label: label.text, ...best };
    if (label.kind === "average") skip.mismatches = [];
    if (best.proven.length && (label.strong || surprise(figures.length > 1 ? figures : [...figures, 1n << 60n]) >= 8)) skips.set(row, skip);
    else if (label.strong) doubts.push({ ...skip, proven: [], mismatches: [] });
  });

  // Labelled, but nothing adds up: the shape of the label's column decides.
  const categories: Summaries["categories"] = [];
  for (const col of new Set(doubts.map((doubt) => doubt.labelCol!))) {
    const here = doubts.filter((doubt) => doubt.labelCol === col);
    const values = leaves.map((row) => table.raw(row, col).trim().toLowerCase());
    const repeats = new Set(values).size < values.length * 0.7;
    const edge = (row: number) => row >= (leaves.at(-1) ?? 0) || row <= leaves[0];
    if (repeats && here.length > 1) categories.push({ col, rows: here.map((doubt) => doubt.row) });
    else if (!repeats || here.every((doubt) => edge(doubt.row))) for (const doubt of here) skips.set(doubt.row, doubt);
  }
  const unsettled = doubts.filter((doubt) => !skips.has(doubt.row) && !categories.some(({ rows }) => rows.includes(doubt.row)));

  if (table.rows <= MAX_PATTERN_ROWS && measures.length >= 2) findUnlabelled(table, measures, skips);
  return { skips, doubts: unsettled, categories };
}

/** Rows with no label whose figures equal a run of neighbours in several columns at once. */
function findUnlabelled(table: Table, measures: (Column & { numbers: Numbers })[], skips: Map<number, Skip>) {
  const scaled = measures.map(({ numbers }) =>
    Array.from({ length: table.rows }, (_, row) => (numbers.states[row] === VALUE ? BigInt(numbers.mantissas[row]) : 0n)));
  const readable = (row: number) => measures.every(({ numbers }) => numbers.states[row] === VALUE || numbers.states[row] === MISSING);

  const search = (row: number, step: 1 | -1): { covers: number[]; matched: number[] } | null => {
    const totals = measures.map(() => 0n);
    const covers: number[] = [];
    for (let at = row + step; at >= 0 && at < table.rows && covers.length < MAX_BLOCK; at += step) {
      if (skips.has(at)) { if (skips.get(at)!.kind === "heading") break; continue; }
      if (!readable(at)) return null;
      covers.push(at);
      const matched: number[] = [];
      let open = false;
      for (let m = 0; m < measures.length; m++) {
        totals[m] += scaled[m][at];
        if (totals[m] === scaled[m][row]) { if (totals[m] !== 0n) matched.push(m); }
        else if (!positive[m] || totals[m] < scaled[m][row]) open = true;
      }
      if (covers.length > 1 && matched.length > 1) {
        const everyOther = covers.length === table.rows - 1 - skips.size, bits = surprise(matched.map((m) => scaled[m][row]));
        // Published tables have slips in them, so a few columns may disagree if the rest are beyond chance.
        const all = matched.length === measures.filter((_, m) => scaled[m][row] !== 0n).length;
        if (bits >= (all ? (everyOther ? (unnamed(table, row) ? 5 : 10) : 24) : 40)) return { covers, matched };
      }
      if (!open) return null;
    }
    return null;
  };
  const positive = scaled.map((column) => column.every((x) => x >= 0n));

  // From the bottom up, so a region's countries are already settled when the region is tested.
  for (let row = table.rows - 1; row >= 0; row--) {
    if (skips.has(row) || !readable(row)) continue;
    const found = search(row, 1) ?? search(row, -1);
    if (!found) continue;
    const mismatches = measures.flatMap(({ index, numbers }, m): Mismatch[] => {
      if (found.matched.includes(m) || numbers.states[row] !== VALUE) return [];
      const actual = sum(numbers, found.covers).total;
      return equal(actual, value(numbers, row)) ? [] : [{ col: index, stated: fixed(value(numbers, row)), actual: fixed(actual) }];
    });
    skips.set(row, { row, kind: "total", labelCol: null, label: "", proven: found.matched.map((m) => measures[m].index), mismatches, covers: found.covers });
  }
}

/** A row whose first cell is empty although the rows around it have a name there. */
export const unnamed = (table: Table, row: number) =>
  table.raw(row, 0).trim() === "" && [row - 1, row + 1].some((near) => near >= 0 && near < table.rows && table.raw(near, 0).trim() !== "");

/** An unlabelled row whose figure in this one column equals all the others added up. */
export function suspect(numbers: Numbers, rows: number[], table?: Table): number | null {
  const { total } = sum(numbers, rows);
  const nonzero = rows.filter((row) => numbers.states[row] === VALUE && numbers.mantissas[row] != 0);
  if (nonzero.length < 3 || total.n === 0n) return null;
  return nonzero.find((row) => {
    const own = value(numbers, row);
    return equal(subtract(total, own), own) && (nonzero.length >= 5 || (!!table && unnamed(table, row)));
  }) ?? null;
}
