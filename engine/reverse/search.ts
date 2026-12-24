/** Works through the calculations a table allows, cheapest ideas first.
 *
 * Cost counts choices in bits. Picking one of eight columns costs three, one of
 * 32 groups costs five, and each mistake costs what the catalogue says. If the
 * question could be read, the calculation it asks for is free and everything
 * else pays for how it departs from it.
 */

import { isMissing } from "../number.ts";
import { keyOf, type Sheet } from "../sheet.ts";
import { slips, type Asked, type Shape } from "./asked.ts";
import { DATA_FRAME_MISSING, headingRows, readings, totalRows, type Reading } from "./cells.ts";
import { byText, meets, plainRead, rowText } from "./run.ts";
import type { Ledger, Slip } from "./ledger.ts";
import { MISTAKES, type Aggregate, type Mistake, type Op, type Program, type Rows, type Step, type Where } from "./program.ts";

const NONE: Slip = { key: "", mistakes: [], cost: 0 };
/** Cost of an operation nobody mentioned: commoner ones are cheaper to describe. */
const SHAPE: Record<Shape, number> = {
  sum: 1, count: 1, mean: 1.5, max: 1.5, min: 2, median: 3, distinct: 2.5, filled: 3, range: 3.5, join: 1, cell: 2, share: 3, ratio: 3.5, difference: 3.5,
};
const OTHER_SHAPE = 5, OTHER_COLUMN = 2, ANY_FILTER = 2, UNASKED_FILTER = 3;
const ROUND_COUNTS = [5, 10, 15, 20, 25, 30, 40, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000];
const MAX_GROUPS = 400;

interface Scope { rows: number[]; totals: boolean; headings: boolean; slip: Slip }
interface Mask { where: Where[]; test: ((row: number) => boolean) | null; cost: number; slip: Slip; asked: boolean }
interface Grouping { col: number; codes: Int32Array; labels: string[]; sizes: number[]; cost: number }

export const slip = (...mistakes: Mistake[]): Slip => ({ key: mistakes.join("+"), mistakes, cost: mistakes.reduce((sum, mistake) => sum + MISTAKES[mistake], 0) });
const also = (base: Slip, mistake: Mistake, detail = "", extra = 0): Slip =>
  ({ key: `${base.key}${base.key ? "+" : ""}${mistake}${detail}`, mistakes: [...base.mistakes, mistake], cost: base.cost + MISTAKES[mistake] + extra });

export class Search {
  searched = 0;
  readonly sheet: Sheet;
  readonly ledgers: Ledger[];
  readonly asked: Asked[];
  private readonly deadline: number;
  private readonly shape: Record<Shape, number>;
  private readonly col: number[];
  private readonly headings: ReadonlySet<number>;
  private readonly groupings: Grouping[] = [];
  private readonly cache = new Map<number, Reading[]>();
  private readonly measures: number[];

  constructor(sheet: Sheet, ledgers: Ledger[], asked: Asked[], deadline: number) {
    this.sheet = sheet;
    this.ledgers = ledgers;
    this.asked = asked;
    this.deadline = deadline;
    this.headings = headingRows(sheet);
    this.measures = sheet.columns.filter((column) => column.type !== "empty" && this.readings(column.index).length).map((column) => column.index);
    const choices = Math.log2(Math.max(this.measures.length, 1));
    this.shape = { ...SHAPE };
    this.col = sheet.columns.map((column) => choices + (column.numbers?.ordinal || column.year || column.code ? 2 : 0));
    if (asked.length) {
      for (const shape of Object.keys(SHAPE) as Shape[]) this.shape[shape] = asked.some((one) => one.shape === shape) ? 0 : OTHER_SHAPE;
      if (asked.some((one) => one.cols.length)) this.col = this.col.map((cost, index) => (asked.some((one) => one.cols.includes(index)) ? 0 : cost + OTHER_COLUMN));
    }
    // Look at the asked columns first and at columns of plain numbers next, so a tight budget is spent on them.
    const wordy = (col: number) => (sheet.columns[col].numbers ? 0 : 1);
    this.measures.sort((a, b) => this.col[a] - this.col[b] || wordy(a) - wordy(b) || a - b);
  }

  private readings(col: number) {
    let known = this.cache.get(col);
    if (!known) this.cache.set(col, (known = readings(this.sheet, col)));
    return known;
  }
  private late() { return performance.now() > this.deadline; }

  private offer(value: number, own: number, under: Slip, make: () => Program) {
    this.searched++;
    for (const ledger of this.ledgers) ledger.see(value, own, under, make);
  }

  private readonly scoped = new Map<string, Scope[]>();
  private scopes(col: number | null, blanksMatter: boolean): Scope[] {
    const key = `${col}${blanksMatter}`, known = this.scoped.get(key);
    if (known) return known;
    const totals = totalRows(this.sheet, col), { headings } = this;
    const rows = (withTotals: boolean, withHeadings: boolean) => {
      const list: number[] = [];
      for (let row = 0; row < this.sheet.table.rows; row++) if ((withTotals || !totals.has(row)) && (withHeadings || !headings.has(row))) list.push(row);
      return list;
    };
    const found: Scope[] = [{ rows: rows(false, false), totals: false, headings: false, slip: NONE }];
    if (totals.size) found.push({ rows: rows(true, false), totals: true, headings: false, slip: slip("total_row") });
    if (headings.size && blanksMatter) {
      found.push({ rows: rows(false, true), totals: false, headings: true, slip: slip("heading_row") });
      if (totals.size) found.push({ rows: rows(true, true), totals: true, headings: true, slip: slip("total_row", "heading_row") });
    }
    this.scoped.set(key, found);
    return found;
  }

  /** Conditions the question sets, the slips around them, and no condition at all. */
  private masks(): Mask[] {
    const wanted = this.asked.filter((one) => one.where.length);
    if (!wanted.length) return [{ where: [], test: null, cost: 0, slip: NONE, asked: true }];
    const build = (where: Where[], cost: number, under: Slip, asked: boolean): Mask => {
      const tests = where.map((one) => {
        // Rows are tested many times over, so each condition is settled once.
        const test = meets(this.sheet, one), answers = Uint8Array.from({ length: this.sheet.table.rows }, (_, row) => (test(row) ? 1 : 0));
        return (row: number) => answers[row] === 1;
      });
      return { where, test: tests.length ? (row) => tests.every((test) => test(row)) : null, cost, slip: under, asked };
    };
    const masks = wanted.map((one) => build(one.where, 0, NONE, true));
    masks.push(build([], this.asked.length > wanted.length ? 0 : 3, this.asked.length > wanted.length ? NONE : slip("ignored_filter"), this.asked.length > wanted.length));
    for (const { where } of wanted.slice(0, 2)) for (const other of slips(where)) masks.push(build(other, 0, slip("boundary"), false));
    return masks;
  }

  /** Runs in stages. Each one leaves the ledgers fit to report from. */
  *stages(): Generator<string> {
    const masks = this.masks();
    // The asked columns come first in measures. Counting every column can wait for them on a long table.
    const long = this.sheet.table.rows > 3000;
    if (!long) this.counts(masks);
    for (const col of this.measures) {
      for (const mask of masks) this.column(col, mask);
      if (this.late()) return;
      if (long) yield "column";
    }
    if (long) this.counts(masks);
    yield "columns";
    if (this.late()) return;
    this.findGroupings();
    for (const grouping of this.groupings) { this.groupCounts(grouping); if (this.late()) return; }
    for (const col of this.measures) {
      for (const grouping of this.groupings) { this.grouped(col, grouping); if (this.late()) return; }
      if (long) yield "group";
    }
    yield "groups";
    for (const col of this.measures) { this.cells(col, masks); if (this.late()) return; }
    yield "cells";
    for (const mask of masks) if (!this.pairs(mask)) return;
    this.done = true;
    yield "pairs";
  }
  done = false;

  private program(step: Step, under: Slip, more: Partial<Program> = {}): Program {
    return { version: 1, step, mistakes: [...under.mistakes], ...more };
  }

  private counts(masks: Mask[]) {
    const cost = this.shape.count;
    for (const mask of masks) {
      for (const scope of this.scopes(null, true)) {
        const under = mask.slip === NONE ? scope.slip : scope.slip === NONE ? mask.slip : { key: `${mask.slip.key}+${scope.slip.key}`, mistakes: [...mask.slip.mistakes, ...scope.slip.mistakes], cost: mask.slip.cost + scope.slip.cost };
        const n = mask.test ? scope.rows.filter(mask.test).length : scope.rows.length;
        const rows: Rows = { where: mask.where, totals: scope.totals, headings: scope.headings };
        const step: Aggregate = { kind: "aggregate", op: "count", col: null, read: "value", blanks: "skip", rows };
        this.offer(n, cost + mask.cost, under, () => this.program(step, under));
        const header = also(under, "header_row"), less = also(under, "off_by_one");
        this.offer(n + 1, cost + mask.cost, header, () => this.program(step, header, { plus: 1 }));
        this.offer(n - 1, cost + mask.cost, less, () => this.program(step, less, { plus: -1 }));
        if (!mask.asked || scope.headings) continue;
        const seen = new Set(scope.rows.filter((row) => !mask.test || mask.test(row)).map((row) => rowText(this.sheet, row)));
        if (seen.size < n) {
          const unique = also(under, "dropped_repeats");
          this.offer(seen.size, cost + mask.cost, unique, () => this.program({ ...step, rows: { ...rows, unique: "rows" } }, unique));
        }
      }
    }
    const choices = Math.log2(this.sheet.columns.length);
    const asksColumn = this.asked.some((one) => one.shape === "distinct" || one.shape === "filled");
    for (const { index } of this.sheet.columns) {
      const at = asksColumn && this.asked.some((one) => one.cols.includes(index)) ? 0 : choices;
      for (const mask of masks) for (const scope of this.scopes(null, false)) {
        const keys = new Set<string>();
        let filled = 0;
        for (const row of scope.rows) {
          if (mask.test && !mask.test(row)) continue;
          const text = this.sheet.table.raw(row, index);
          if (isMissing(text)) continue;
          filled++;
          keys.add(text.trim());
        }
        // Spellings are only folded together when the plain count is near enough to matter.
        const distinct = new Set([...keys].map(keyOf)).size;
        const rows: Rows = { where: mask.where, totals: scope.totals, headings: false };
        const step = (op: Op): Aggregate => ({ kind: "aggregate", op, col: index, read: "value", blanks: "skip", rows });
        const under = mask.slip === NONE ? scope.slip : mask.slip;
        if (scope.slip !== NONE && mask.slip !== NONE) continue;
        this.offer(distinct, this.shape.distinct + at + mask.cost, under, () => this.program(step("distinct"), under));
        if (asksColumn && this.shape.distinct === 0 && filled !== distinct) {
          const kept = also(under, "kept_repeats");
          this.offer(filled, at + mask.cost, kept, () => this.program(step("filled"), kept));
        } else this.offer(filled, this.shape.filled + at + mask.cost, under, () => this.program(step("filled"), under));
      }
    }
  }

  private column(col: number, mask: Mask) {
    const list = this.readings(col);
    for (const reading of list) {
      for (const scope of this.scopes(col, reading.read === "front")) {
        // SQL reads every row there is, so headings only come along with any totals.
        if (scope.headings && !scope.totals && totalRows(this.sheet, col).size) continue;
        if (mask.slip !== NONE && (scope.slip !== NONE || reading.mistake)) continue;
        const base = mask.slip !== NONE ? mask.slip : reading.mistake ? also(scope.slip, reading.mistake) : scope.slip;
        const rows = mask.test ? scope.rows.filter(mask.test) : scope.rows;
        this.reduce(col, reading, rows, { where: mask.where, totals: scope.totals, headings: scope.headings }, base, this.col[col] + mask.cost + reading.cost, !reading.mistake && mask.asked && !scope.headings);
      }
    }
    for (const scope of this.scopes(col, false)) {
      if (mask.slip !== NONE && scope.slip !== NONE) continue;
      const rows = mask.test ? scope.rows.filter(mask.test) : scope.rows;
      this.asText(col, rows, { where: mask.where, totals: scope.totals, headings: false }, mask.slip === NONE ? scope.slip : mask.slip, this.col[col] + mask.cost, true);
    }
  }

  /** Every plain aggregate of one set of cells, then the slips that change which cells take part. */
  private reduce(col: number, reading: Reading, rows: number[], kept: Rows, under: Slip, cost: number, slipsToo: boolean) {
    const { values, has, read } = reading, n = rows.length;
    let count = 0, sum = 0, low = Infinity, high = -Infinity;
    for (const row of rows) {
      if (!has[row]) continue;
      const value = values[row];
      count++; sum += value;
      if (value < low) low = value;
      if (value > high) high = value;
    }
    if (!count) return;
    const { shape } = this;
    const step = (op: Op, changes: Partial<Rows> = {}, blanks: Aggregate["blanks"] = "skip"): Aggregate =>
      ({ kind: "aggregate", op, col, read, blanks, rows: { ...kept, ...changes } });
    const plain = (value: number, op: Op, extra = 0) => this.offer(value, shape[op] + cost + extra, under, () => this.program(step(op), under));
    plain(sum, "sum");
    if (read === "front") {
      // SQL's CAST turns a cell with no number into 0 and still counts it.
      const empty = rows.some((row) => { const text = this.sheet.table.raw(row, col); return !/\d/.test(text) || isMissing(text); });
      const digits = this.readings(col)[0];
      const misread = rows.some((row) => digits.has[row] && digits.values[row] !== values[row]);
      const own: Slip = !empty ? under : misread ? also(under, "blank_zero") : { ...under, key: under.key.replace("leading_digits", "blank_zero"), mistakes: under.mistakes.map((one) => (one === "leading_digits" ? "blank_zero" : one)) };
      this.offer(sum / count, shape.mean + cost, own, () => this.program(step("mean"), own));
    } else plain(sum / count, "mean");
    if (count > 1) { plain(high, "max"); plain(low, "min"); plain(high - low, "range"); }
    if (count > 2 && count <= 20000 && read !== "front") {
      const sorted = Float64Array.from(rows.filter((row) => has[row]), (row) => values[row]).sort(), middle = count >> 1;
      plain(count % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2, "median");
    }
    if (count < n && read !== "front") {
      const zero = also(under, "blank_zero");
      this.offer(sum / n, shape.mean + cost, zero, () => this.program(step("mean", {}, "zero"), zero));
      if (low > 0 && count > 1) this.offer(0, shape.min + cost, zero, () => this.program(step("min", {}, "zero"), zero));
    }
    for (const [times, mistake, extra] of [["100", "percent", 0], ["0.01", "percent", 0], ["1000", "scale", 0], ["0.001", "scale", 0], ["1000000", "scale", 1], ["0.000001", "scale", 1]] as const) {
      const moved = also(under, mistake, times, extra), by = Number(times);
      for (const [value, op] of [[sum, "sum"], [sum / count, "mean"], [high, "max"]] as const) this.offer(value * by, shape[op] + cost, moved, () => this.program(step(op), moved, { times }));
    }
    const turned = also(under, "sign");
    if (!under.mistakes.includes("sign")) this.offer(-sum, shape.sum + cost, turned, () => this.program(step("sum"), turned, { times: "-1" }));
    if (!slipsToo) return;

    // Stopped early: at a round number of rows, or anywhere, which costs the choice of where.
    const all: number[] = [];
    const base = this.scopes(col, false)[kept.totals ? 1 : 0].rows, chosen = new Set(rows), choice = Math.log2(Math.max(base.length, 2));
    const cuts = ROUND_COUNTS.filter((limit) => limit < base.length), round = Math.log2(cuts.length + 1);
    let part = 0, seen = 0, top = -Infinity, bottom = Infinity;
    for (let at = 0; at < base.length - 1; at++) {
      const row = base[at];
      if (chosen.has(row) && has[row]) { part += values[row]; seen++; all.push(values[row]); if (values[row] > top) top = values[row]; if (values[row] < bottom) bottom = values[row]; }
      if (!seen || seen === count) continue;
      const first = at + 1, neat = cuts.includes(first), last = first === base.length - 1;
      if (base.length > 5000 && !neat && !last) continue;
      const stopped = also(under, "first_rows", String(first), neat ? round : last ? 0.5 : choice + 1);
      this.offer(part, shape.sum + cost, stopped, () => this.program(step("sum", { first }), stopped));
      this.offer(part / seen, shape.mean + cost, stopped, () => this.program(step("mean", { first }), stopped));
      if (neat) {
        this.offer(top, shape.max + cost, stopped, () => this.program(step("max", { first }), stopped));
        this.offer(bottom, shape.min + cost, stopped, () => this.program(step("min", { first }), stopped));
      }
    }
    if (count > 2 && count <= 2000) {
      for (const row of rows) {
        if (!has[row] || values[row] === 0) continue;
        const missed = also(under, "missed_row", String(row), choice), again = also(under, "repeated_row", String(row), choice);
        this.offer(sum - values[row], shape.sum + cost, missed, () => this.program(step("sum", { without: [row] }), missed));
        this.offer((sum - values[row]) / (count - 1), shape.mean + cost, missed, () => this.program(step("mean", { without: [row] }), missed));
        this.offer(sum + values[row], shape.sum + cost, again, () => this.program(step("sum", { twice: [row] }), again));
      }
    }
    const different = new Set<number>();
    let unique = 0;
    for (const row of rows) if (has[row] && !different.has(values[row])) { different.add(values[row]); unique += values[row]; }
    if (different.size < count) {
      const dropped = also(under, "dropped_repeats", "v");
      this.offer(unique, shape.sum + cost, dropped, () => this.program(step("sum", { unique: "values" }), dropped));
      this.offer(unique / different.size, shape.mean + cost, dropped, () => this.program(step("mean", { unique: "values" }), dropped));
    }
  }

  /** Largest, smallest and middle by spelling, and the cells run together. */
  private asText(col: number, rows: number[], kept: Rows, under: Slip, cost: number, joined: boolean) {
    const { table } = this.sheet, spelled = also(under, "text_order"), good = this.readings(col)[0];
    const texts: { text: string; row: number }[] = [];
    let anyMissing = false;
    for (const row of rows) {
      const text = table.raw(row, col);
      if (text.trim() === "") continue;
      if (isMissing(text)) anyMissing = true;
      texts.push({ text, row });
    }
    if (!texts.length) return;
    let high = -Infinity, low = Infinity;
    if (good) for (const { row } of texts) if (good.has[row]) { high = Math.max(high, good.values[row]); low = Math.min(low, good.values[row]); }
    const read = plainRead(this.sheet, col);
    const value = (row: number) => (good?.read === read && good.has[row] ? good.values[row] : NaN);
    for (const blanks of anyMissing ? (["zero", "skip"] as const) : (["skip"] as const)) {
      const list = blanks === "zero" ? texts : texts.filter(({ text }) => !isMissing(text));
      if (!list.length) continue;
      let least = list[0], most = list[0];
      for (const item of list) { if (item.text < least.text) least = item; if (item.text > most.text) most = item; }
      const tell = (item: { text: string; row: number }, op: Op) => {
        const step: Aggregate = { kind: "aggregate", op, col, read: "text", blanks, rows: kept };
        this.searched++;
        for (const ledger of this.ledgers) ledger.seeText(item.text.replace(/\s+/g, " ").trim(), value(item.row), this.shape[op] + cost, spelled, () => this.program(step, spelled));
      };
      if (value(most.row) !== high) tell(most, "max");
      if (value(least.row) !== low) tell(least, "min");
      if (good && list.length > 2 && this.shape.median < 1) tell([...list].sort((a, b) => byText(a.text, b.text))[(list.length - 1) >> 1], "median");
    }
    if (!joined) return;
    const run = also(under, "joined_text");
    let whole: string | null = null;
    for (const { claim, keep } of this.ledgers.map((ledger) => ({ claim: ledger.claim, keep: ledger.keep.bind(ledger) }))) {
      if (claim.text.length < 4) continue;
      whole ??= texts.filter(({ text }) => !DATA_FRAME_MISSING.has(text)).map(({ text }) => text).join("");
      if (texts.length < 2 || !(claim.open ? whole.startsWith(claim.text) : whole === claim.text)) continue;
      const step: Aggregate = { kind: "aggregate", op: "join", col, read: "text", blanks: "skip", rows: kept };
      keep(this.shape.sum + cost, run, () => this.program(step, run));
    }
  }

  private findGroupings() {
    const { table, columns } = this.sheet, wanted = new Set(this.asked.map((one) => one.by).filter((by) => by !== null));
    const skip = totalRows(this.sheet, null);
    for (const { index, type } of columns) {
      if (type === "empty") continue;
      const byText = new Map<string, number>(), byKey = new Map<string, number>();
      const codes = new Int32Array(table.rows).fill(-1), labels: string[] = [], sizes: number[] = [];
      for (let row = 0; row < table.rows && labels.length <= MAX_GROUPS; row++) {
        if (skip.has(row) || this.headings.has(row)) continue;
        const text = table.raw(row, index);
        let code = byText.get(text);
        if (code === undefined) {
          const key = keyOf(text);
          code = !text.trim() ? -1 : byKey.get(key) ?? labels.length;
          if (code === labels.length) { labels.push(text.trim()); sizes.push(0); byKey.set(key, code); }
          byText.set(text, code);
        }
        codes[row] = code;
        if (code >= 0) sizes[code]++;
      }
      if (labels.length < 2 || labels.length > MAX_GROUPS || (!wanted.has(index) && !sizes.some((size) => size > 1))) continue;
      this.groupings.push({ col: index, codes, labels, sizes, cost: 0 });
    }
    const choices = Math.log2(Math.max(this.groupings.length, 1));
    const extra = this.asked.length && !wanted.size ? UNASKED_FILTER : 0;
    for (const grouping of this.groupings) grouping.cost = wanted.has(grouping.col) ? 0 : ANY_FILTER + choices + extra;
    this.groupings.sort((a, b) => a.cost - b.cost);
  }

  private where = ({ col, labels }: Grouping, code: number): Rows => ({ where: [{ col, is: "=", value: labels[code] }], totals: false, headings: false });

  private groupCounts(grouping: Grouping) {
    const { labels, sizes, cost, col } = grouping, pick = Math.log2(labels.length), all = sizes.reduce((a, b) => a + b, 0);
    const step = (code: number): Aggregate => ({ kind: "aggregate", op: "count", col: null, read: "value", blanks: "skip", rows: this.where(grouping, code) });
    const whole: Aggregate = { kind: "aggregate", op: "count", col: null, read: "value", blanks: "skip", rows: { where: [], totals: false, headings: false } };
    sizes.forEach((size, code) => {
      this.offer(size, this.shape.count + cost + pick, NONE, () => this.program(step(code), NONE));
      const share = (value: number, how: "percent" | "ratio", extra: number) =>
        this.offer(value, this.shape.share + cost + pick + extra, NONE, () => this.program({ kind: "combine", how, left: step(code), right: whole }, NONE));
      if (all === this.scopes(null, false)[0].rows.length) { share((size / all) * 100, "percent", 0); share(size / all, "ratio", 1); }
    });
    const outer = (value: number, how: "mean" | "max" | "min", extra: number) => this.offer(value, this.shape.count + cost + extra, NONE, () =>
      this.program({ kind: "grouped", outer: how, by: col, inner: whole }, NONE));
    outer(all / sizes.length, "mean", 1.5); outer(Math.max(...sizes), "max", 1.5); outer(Math.min(...sizes), "min", 2);
  }

  /** One pass over the rows gives every group's figures at once. */
  private grouped(col: number, grouping: Grouping) {
    if (grouping.col === col) return;
    const { codes, labels, cost } = grouping, size = labels.length, pick = Math.log2(size), wanted = cost === 0;
    const mine = this.col[col] + cost;
    const clean = this.scopes(col, false)[0].rows;
    for (const reading of this.readings(col)) {
      if (reading.mistake && !wanted) continue;
      const { values, has, read } = reading, under = reading.mistake ? slip(reading.mistake) : NONE, own = mine + reading.cost;
      const count = new Float64Array(size), sum = new Float64Array(size), low = new Float64Array(size).fill(Infinity), high = new Float64Array(size).fill(-Infinity);
      let all = 0;
      for (const row of clean) {
        const code = codes[row];
        if (!has[row]) continue;
        const value = values[row];
        all += value;
        if (code < 0) continue;
        count[code]++; sum[code] += value;
        if (value < low[code]) low[code] = value;
        if (value > high[code]) high[code] = value;
      }
      const step = (op: Op, rows: Rows): Aggregate => ({ kind: "aggregate", op, col, read, blanks: "skip", rows });
      const total: Rows = { where: [], totals: false, headings: false };
      const totals = this.scopes(col, false)[1], doubled = totals && !reading.mistake ? totals.rows.reduce((acc, row) => acc + (has[row] ? values[row] : 0), 0) : 0;
      let means = 0, live = 0;
      for (let code = 0; code < size; code++) {
        if (!count[code]) continue;
        live++; means += sum[code] / count[code];
        const rows = this.where(grouping, code);
        const plain = (value: number, op: Op) => this.offer(value, this.shape[op] + own + pick, under, () => this.program(step(op, rows), under));
        plain(sum[code], "sum");
        if (count[code] > 1) { plain(sum[code] / count[code], "mean"); plain(high[code], "max"); plain(low[code], "min"); }
        if (reading.mistake || !all) continue;
        const share = (value: number, how: "percent" | "ratio", extra: number, slipped: Slip, whole: Rows) =>
          this.offer(value, this.shape.share + own + pick + extra, slipped, () => this.program({ kind: "combine", how, left: step("sum", rows), right: step("sum", whole) }, slipped));
        share((sum[code] / all) * 100, "percent", 0, NONE, total);
        share(sum[code] / all, "ratio", 1, NONE, total);
        if (doubled && doubled !== all) share((sum[code] / doubled) * 100, "percent", 0, totals.slip, { ...total, totals: true });
      }
      if (reading.mistake || live < 2) continue;
      const outer = (value: number, how: "mean" | "max" | "min", op: "sum" | "mean", extra: number, slipped: Slip) => this.offer(value, this.shape[how] + own + extra, slipped, () =>
        this.program({ kind: "grouped", outer: how, by: grouping.col, inner: step(op, total) }, slipped));
      outer(means / live, "mean", "mean", 0, slip("average_of_averages"));
      let grand = 0, best = -Infinity, worst = Infinity;
      for (let code = 0; code < size; code++) if (count[code]) { grand += sum[code]; best = Math.max(best, sum[code]); worst = Math.min(worst, sum[code]); }
      outer(grand / live, "mean", "sum", 1.5, NONE); outer(best, "max", "sum", 1.5, NONE); outer(worst, "min", "sum", 1.5, NONE);
      if (size <= 12 || wanted) this.gaps(grouping, sum, count, own, (code) => step("sum", this.where(grouping, code)));
    }
    if (wanted || size <= 40) {
      const lists: number[][] = labels.map(() => []);
      for (const row of clean) if (codes[row] >= 0) lists[codes[row]].push(row);
      lists.forEach((rows, code) => { if (rows.length > 1) this.asText(col, rows, this.where(grouping, code), NONE, mine + pick, wanted); });
    }
  }

  private gaps({ labels }: Grouping, sum: Float64Array, count: Float64Array, own: number, step: (code: number) => Aggregate) {
    if (labels.length > 40) return;
    const pick = 2 * Math.log2(labels.length);
    for (let a = 0; a < labels.length; a++) for (let b = 0; b < labels.length; b++) {
      if (a === b || !count[a] || !count[b]) continue;
      const make = (how: "difference" | "change" | "ratio") => () => this.program({ kind: "combine", how, left: step(a), right: step(b) }, NONE);
      this.offer(sum[a] - sum[b], this.shape.difference + own + pick, NONE, make("difference"));
      if (sum[b]) { this.offer(((sum[a] - sum[b]) / sum[b]) * 100, this.shape.difference + own + pick + 1, NONE, make("change")); this.offer(sum[a] / sum[b], this.shape.ratio + own + pick, NONE, make("ratio")); }
    }
  }

  /** Single cells, their share of the column, and the step from one row to the next. */
  private cells(col: number, masks: Mask[]) {
    const [reading] = this.readings(col), { values, has, read } = reading, scopes = this.scopes(col, false), clean = scopes[0].rows.filter((row) => has[row]);
    if (this.sheet.table.rows > 20000) return;
    const pick = Math.log2(Math.max(clean.length, 2)), own = this.col[col] + reading.cost, sum = clean.reduce((acc, row) => acc + values[row], 0);
    const asked = masks.find((mask) => mask.asked && mask.test);
    const cell = (row: number): Step & { kind: "cell" } => ({ kind: "cell", row, col, read });
    const total: Aggregate = { kind: "aggregate", op: "sum", col, read, blanks: "skip", rows: { where: [], totals: false, headings: false } };
    clean.forEach((row, at) => {
      const choose = asked?.test!(row) ? 0 : pick;
      this.offer(values[row], this.shape.cell + own + choose, NONE, () => this.program(cell(row), NONE));
      if (sum) {
        const share = (whole: number, under: Slip, right: Aggregate) => {
          this.offer((values[row] / whole) * 100, this.shape.share + own + choose, under, () => this.program({ kind: "combine", how: "percent", left: cell(row), right }, under));
          this.offer(values[row] / whole, this.shape.share + own + choose + 1, under, () => this.program({ kind: "combine", how: "ratio", left: cell(row), right }, under));
        };
        share(sum, NONE, total);
        if (scopes[1]) { const more = scopes[1].rows.reduce((acc, other) => acc + (has[other] ? values[other] : 0), 0); if (more !== sum && more) share(more, scopes[1].slip, { ...total, rows: { ...total.rows, totals: true } }); }
      }
      const before = at ? clean[at - 1] : clean.at(-1)!;
      if (before === row) return;
      // The first row is paired with the last, which is how growth over a period is taken.
      const [late, early] = at ? [row, before] : [before, row], gap = values[late] - values[early], far = at ? pick : 1;
      this.offer(gap, this.shape.difference + own + far, NONE, () => this.program({ kind: "combine", how: "difference", left: cell(late), right: cell(early) }, NONE));
      this.offer(-gap, this.shape.difference + own + far, NONE, () => this.program({ kind: "combine", how: "difference", left: cell(early), right: cell(late) }, NONE));
      if (values[early]) this.offer((gap / values[early]) * 100, this.shape.difference + own + far + 1, NONE, () => this.program({ kind: "combine", how: "change", left: cell(late), right: cell(early) }, NONE));
    });
  }

  /** Two columns against each other: in total, row by row, and averaged over rows. */
  private pairs(mask: Mask): boolean {
    if (mask.slip !== NONE) return true;
    // A ratio of ranks or codes is only worth trying if the question names them. Asked columns come first in measures.
    const list = this.measures.filter((col) => { const column = this.sheet.columns[col]; return column.numbers && (this.asked.some((one) => one.cols.includes(col)) || !column.year && !column.code && !column.numbers.ordinal); }).slice(0, 24);
    const pick = Math.log2(Math.max(list.length, 1)), asksPair = this.asked.some((one) => one.cols.length > 1);
    const rowsOf = (col: number) => { const rows = this.scopes(col, false)[0].rows; return mask.test ? rows.filter(mask.test) : rows; };
    const sums = new Map(list.map((col) => { const [{ values, has }] = this.readings(col); return [col, rowsOf(col).reduce((acc, row) => acc + (has[row] ? values[row] : 0), 0)]; }));
    for (const a of list) {
      for (const b of list) {
        if (a === b) continue;
        const named = asksPair && this.asked.some((one) => one.cols[0] === a && one.cols[1] === b);
        const own = mask.cost + (named ? 0 : asksPair ? 2 * pick + OTHER_COLUMN : 2 * pick), [left, right] = [sums.get(a)!, sums.get(b)!];
        const part = (col: number): Aggregate => ({ kind: "aggregate", op: "sum", col, read: "value", blanks: "skip", rows: { where: mask.where, totals: false, headings: false } });
        const make = (how: "percent" | "ratio" | "difference" | "change") => () => this.program({ kind: "combine", how, left: part(a), right: part(b) }, NONE);
        this.offer(left - right, this.shape.difference + own, NONE, make("difference"));
        if (right) {
          this.offer(left / right, this.shape.ratio + own, NONE, make("ratio"));
          this.offer((left / right) * 100, this.shape.ratio + own + 0.5, NONE, make("percent"));
          this.offer((left / right - 1) * 100, this.shape.difference + own + 1, NONE, make("change"));
        }
        const [x, y] = [this.readings(a)[0], this.readings(b)[0]], rows = rowsOf(a);
        if (rows.length > 5000) continue;
        const choose = own + Math.log2(Math.max(rows.length, 2)), at = (row: number, col: number): Step & { kind: "cell" } => ({ kind: "cell", row, col, read: "value" });
        let ratios = 0, n = 0;
        for (const row of rows) {
          if (!x.has[row] || !y.has[row]) continue;
          const one = (how: "ratio" | "difference" | "percent") => () => this.program({ kind: "combine", how, left: at(row, a), right: at(row, b) }, NONE);
          this.offer(x.values[row] - y.values[row], this.shape.difference + choose, NONE, one("difference"));
          if (!y.values[row]) continue;
          const ratio = x.values[row] / y.values[row];
          ratios += ratio; n++;
          this.offer(ratio, this.shape.ratio + choose, NONE, one("ratio"));
          this.offer(ratio * 100, this.shape.ratio + choose + 0.5, NONE, one("percent"));
        }
        if (n < 2) continue;
        const mean = slip("average_of_ratios"), rowsKept: Rows = { where: mask.where, totals: false, headings: false };
        for (const percent of [false, true]) this.offer((ratios / n) * (percent ? 100 : 1), this.shape.ratio + own, mean, () => this.program({ kind: "row_ratios", top: a, bottom: b, percent, rows: rowsKept }, mean));
      }
      if (this.late()) return false;
    }
    return true;
  }
}
