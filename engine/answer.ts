/** Runs a plan exactly and keeps the cells that made the result. */

import { MISSING, UNREADABLE, VALUE, WORDS, canGroupByPart, sum, value, type Column, type Numbers } from "./columns.ts";
import { MONTH_NAMES, partKey, partLabel, showDate } from "./dates.ts";
import { compare, divide, equal, multiply, ratio, show, subtract, toFixed, type Ratio, type Shown } from "./exact.ts";
import { isCurrency, isMissing } from "./number.ts";
import { DEFAULTS, type Comparison, type Filter, type Group, type Plan, type Then } from "./plan.ts";
import { columnName, describe, quote } from "./describe.ts";
import { parse } from "./parse.ts";
import { keyOf, type Sheet } from "./sheet.ts";
import { suspect, type Skip } from "./totals.ts";

/** `used` cells went into the arithmetic; `chose` cells decided which rows took part. */
export interface Beam { rows: number[]; used: number[]; chose: number[] }

export interface LeftOut {
  kind: "total" | "heading" | "blank" | "missing" | "words" | "unreadable";
  rows: number[];
  col: number | null;
  text: string;
}

export interface Note { tone: "plain" | "caution"; text: string; rows?: number[]; col?: number }

export interface Figure extends Shown {
  unit: string;
  /** Exact value as numerator/denominator, for anything that wants to recompute it. */
  ratio: string | null;
}

export interface Part { label: string; figure: Figure; beam: Beam }

export interface Answer {
  kind: "answer";
  question: string;
  /** The question as the engine understood it. */
  reading: string;
  figure: Figure;
  /** A name when the question asked which, for example the nation with the most gold. */
  name: string | null;
  parts: Part[];
  partCount: number;
  /** Groups that hold no value, so they have no part. */
  empty: string[];
  beam: Beam;
  left: LeftOut[];
  notes: Note[];
  /** The arithmetic written out, when it is short enough to check by eye. */
  working: string | null;
  /** What the figure would be with the summary rows left in, when there are any. */
  naive: string | null;
  /** The fewest rows that decide the answer, and what happens without them. */
  decides: { rows: number[]; text: string; /** The figure with those rows gone, when they stand far apart from the rest. */ without?: string } | null;
  plan: Plan;
}

export interface Choice {
  label: string;
  question: string;
  /** Filled in when the choice is one reading of an ambiguous question. */
  answer?: { text: string; name: string | null; beam: Beam };
}

export interface Refusal {
  kind: "refusal";
  question: string;
  reason: string;
  /** Cells the reason is about. */
  cells: { rows: number[]; col: number | null };
  choices: Choice[];
  /** The part of the question that wasn't understood. */
  span: { at: number; end: number } | null;
}

class Refused extends Error {
  readonly choices: Choice[];
  readonly cells: Refusal["cells"];
  constructor(reason: string, choices: Choice[] = [], cells: Refusal["cells"] = { rows: [], col: null }) {
    super(reason);
    this.choices = choices;
    this.cells = cells;
  }
}

const MAX_PARTS = 500, MAX_WORKING = 12;
export const plural = (count: number, word: string, many = word + "s") => `${count.toLocaleString("en-US")} ${count === 1 ? word : many}`;
const list = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

const holds = (op: Comparison, order: number) =>
  op === "=" ? order === 0 : op === "≠" ? order !== 0 : op === ">" ? order > 0 : op === "≥" ? order >= 0 : op === "<" ? order < 0 : order <= 0;

export function withUnit(shown: string, unit: string): string {
  if (!unit) return shown;
  if (isCurrency(unit) && !/^[A-Z]{3,}$|^kr$|^zł$/.test(unit)) return shown.startsWith("-") ? `-${unit}${shown.slice(1)}` : unit + shown;
  return unit === "%" || unit === "°" ? shown + unit : `${shown} ${unit}`;
}

function figure(amount: Ratio, unit = "", grouped = true): Figure {
  const shown = show(amount, grouped);
  return { text: withUnit(shown.text, unit), exact: withUnit(shown.exact, unit), complete: shown.complete, unit, ratio: `${amount.n}/${amount.d}` };
}
const words = (text: string): Figure => ({ text, exact: text, complete: true, unit: "", ratio: null });

export class Run {
  readonly sheet: Sheet;
  readonly plan: Plan;
  readonly left: LeftOut[] = [];
  readonly notes: Note[] = [];

  constructor(sheet: Sheet, plan: Plan) { this.sheet = sheet; this.plan = plan; }

  column(col: number): Column { return this.sheet.columns[col]; }
  cell(row: number, col: number) { return this.sheet.table.raw(row, col).replace(/\s+/g, " ").trim(); }
  ask(changes: object, label: string): Choice {
    const question = describe(this.sheet, { ...this.plan, ...changes } as Plan);
    return { label, question };
  }
  options(changes: Partial<Plan["options"]>) { return { options: { ...this.plan.options, ...changes } }; }

  /** The column's numbers, once its separators and units allow one reading. */
  numbers(col: number, rows: number[], purpose: string): Numbers {
    const column = this.column(col), { name, numbers } = column;
    if (!numbers) {
      const held = column.type === "date" ? "dates" : column.type === "empty" ? "nothing" : "text";
      throw new Refused(`${name} holds ${held}, so it has no ${purpose}.`, column.type === "text"
        ? [this.ask({ kind: "aggregate", op: "count", col: null, group: { col, part: null }, then: null }, `Count rows by ${name}`)] : []);
    }
    if (numbers.conflict) {
      const { why, rows: seen } = numbers.conflict;
      throw new Refused(`${name} ${why}: ${list(seen.map((row) => `row ${row + 1} reads ${quote(this.cell(row, col))}`))}. Each reading gives a different answer.`,
        [], { rows: seen, col });
    }
    const chosen = new Set(rows);
    if (numbers.mixedUnits) {
      const here = [...numbers.mixedUnits].map(([unit, at]): [string, number[]] => [unit, at.filter((row) => chosen.has(row))]).filter(([, at]) => at.length);
      if (here.length > 1) {
        throw new Refused(`${name} mixes units that can't be added together: ${list(here.slice(0, 4).map(([unit, at]) => `${plural(at.length, "row")} in ${unit}`))}.`,
          here.slice(0, 3).map(([unit]) => this.ask({ filters: [...this.plan.filters, { kind: "unit", col, unit }] }, `Only the rows in ${unit}`)),
          { rows: here.slice(1).flatMap(([, at]) => at), col });
      }
    }
    const bad = rows.filter((row) => numbers.states[row] === UNREADABLE);
    if (bad.length) {
      const why = numbers.reasons.get(bad[0]) ?? "isn't one number";
      if (this.plan.options.unreadable === "refuse") {
        throw new Refused(`Row ${bad[0] + 1} of ${name} reads ${quote(this.cell(bad[0], col))}, which ${why}`
          + (bad.length > 1 ? `, and ${plural(bad.length - 1, "other cell")} can't be read either. ` : ". ")
          + "I won't guess what it's worth.",
          [this.ask(this.options({ unreadable: "leave out" }), `Leave out ${bad.length === 1 ? "that cell" : `those ${bad.length} cells`}`)], { rows: bad, col });
      }
      this.leave({ kind: "unreadable", rows: bad, col, text: `${plural(bad.length, "cell")} in ${name} can't be read as one number, for example ${quote(this.cell(bad[0], col))} in row ${bad[0] + 1}.` });
    }
    const wordy = rows.filter((row) => numbers.states[row] === WORDS);
    if (wordy.length) {
      const seen = [...new Set(wordy.map((row) => this.cell(row, col)))];
      this.leave({ kind: "words", rows: wordy, col, text: `${plural(wordy.length, "cell")} in ${name} ${wordy.length === 1 ? "has" : "have"} words and no number: ${seen.length > 3 ? `${seen.slice(0, 3).map(quote).join(", ")} and others` : list(seen.map(quote))}.` });
    }
    const blank = rows.filter((row) => numbers.states[row] === MISSING);
    if (blank.length) this.leave({ kind: "missing", rows: blank, col, text: `${plural(blank.length, "row")} ${blank.length === 1 ? "has" : "have"} no ${name}.` });

    if (numbers.mark === ",") this.note(`Commas in ${name} are decimal marks here: ${this.sample(col, rows, /,/)}.`);
    else if (numbers.thousands) this.note(`Commas in ${name} separate thousands, as in ${this.sample(col, rows, /,/)}.`);
    if (numbers.converted) this.note(`${name} mixes units, so ${list(numbers.converted)} were converted to ${numbers.unit} exactly.`, "caution");
    if (numbers.unitless && numbers.unit && !numbers.mixedUnits) this.note(`${plural(numbers.unitless, "cell")} in ${name} ${numbers.unitless === 1 ? "has" : "have"} no unit and ${numbers.unitless === 1 ? "was" : "were"} read as ${numbers.unit}.`, "caution");
    if (numbers.footnotes) this.note(`Footnote marks were ignored in ${plural(numbers.footnotes, "cell")} of ${name}.`);
    return numbers;
  }

  sample(col: number, rows: number[], pattern: RegExp) {
    const row = rows.find((at) => pattern.test(this.cell(at, col)));
    return row === undefined ? "other rows" : quote(this.cell(row, col));
  }
  unit(numbers: Numbers, rows: number[]) {
    if (!numbers.mixedUnits) return numbers.unit;
    return [...numbers.mixedUnits].find(([, at]) => at.some((row) => rows.includes(row)))?.[0] ?? "";
  }
  leave(item: LeftOut) { if (!this.left.some((other) => other.text === item.text)) this.left.push(item); }
  note(text: string, tone: Note["tone"] = "plain", rows?: number[], col?: number) {
    if (!this.notes.some((other) => other.text === text)) this.notes.push({ tone, text, rows, col });
  }

  matches(filter: Filter): (row: number) => boolean {
    const column = this.column(filter.col), { table } = this.sheet;
    if (filter.kind === "is") {
      const keys = new Set(filter.values.map(keyOf));
      return (row) => { const text = table.raw(row, filter.col); return text.trim() === "" ? filter.not : keys.has(keyOf(text)) !== filter.not; };
    }
    if (filter.kind === "contains") {
      const part = filter.text.toLowerCase();
      return (row) => table.raw(row, filter.col).toLowerCase().includes(part);
    }
    if (filter.kind === "missing") return (row) => isMissing(table.raw(row, filter.col)) !== filter.not;
    if (filter.kind === "unit") {
      const rows = new Set(column.numbers?.mixedUnits?.get(filter.unit) ?? []);
      return column.numbers?.mixedUnits ? (row) => rows.has(row) : () => true;
    }
    if (filter.kind === "date") {
      const { moments, ambiguous } = column.dates!;
      const yearly = /^\d{4}$/.test(filter.text);
      if (ambiguous.length && !yearly) this.refuseAmbiguous(filter.col);
      return (row) => {
        const at = moments[row]?.ms;
        if (at === undefined) return false;
        const { op, from, to } = filter;
        return op === "=" ? at >= from && at < to : op === "≠" ? at < from || at >= to : op === ">" ? at >= to : op === "≥" ? at >= from : op === "<" ? at < from : at < to;
      };
    }
    const rows = Array.from({ length: table.rows }, (_, row) => row);
    const known = (numbers: Numbers) => { if (numbers.conflict) this.numbers(filter.col, rows, "comparison"); return numbers; };
    const numbers = known(column.numbers!);
    if (filter.kind === "columns") {
      const other = known(this.column(filter.other).numbers!);
      return (row) => numbers.states[row] === VALUE && other.states[row] === VALUE && holds(filter.op, compare(value(numbers, row), value(other, row)));
    }
    return (row) => numbers.states[row] === VALUE && holds(filter.op, compare(value(numbers, row), filter.value));
  }

  refuseAmbiguous(col: number): never {
    const { ambiguous } = this.column(col).dates!;
    throw new Refused(`${this.column(col).name} doesn't show whether the day or the month comes first: row ${ambiguous[0] + 1} reads ${quote(this.cell(ambiguous[0], col))} and no row settles it. Years are safe to ask about.`,
      [], { rows: ambiguous, col });
  }

  /** Rows that take part, after summaries are set aside and conditions applied. */
  select(filters: Filter[], from?: number[]): number[] {
    const tests = filters.map((filter) => this.matches(filter));
    for (const filter of filters) {
      const column = this.column(filter.col);
      if (filter.kind === "number" || filter.kind === "date" || filter.kind === "columns") {
        const states = column.numbers?.states ?? column.dates!.states;
        const unsure = (from ?? this.sheet.rows(false)).filter((row) => states[row] === UNREADABLE);
        if (unsure.length) this.note(`${plural(unsure.length, "row")} couldn't be tested against the condition on ${column.name}, for example ${quote(this.cell(unsure[0], filter.col))}, and didn't count as a match.`, "caution", unsure, filter.col);
      }
      if (filter.kind === "is" && filter.not) {
        const blank = (from ?? this.sheet.rows(false)).filter((row) => this.cell(row, filter.col) === "");
        if (blank.length) this.note(`${plural(blank.length, "row")} with no ${column.name} ${blank.length === 1 ? "counts" : "count"} as not ${filter.values.map(quote).join(" or ")}.`, "caution", blank, filter.col);
      }
      if (filter.kind === "is" && !filter.not) {
        const spelled = new Set<string>(), keys = new Set(filter.values.map(keyOf));
        for (const row of from ?? this.sheet.rows(false)) { const text = this.cell(row, filter.col); if (keys.has(keyOf(text))) spelled.add(text); }
        if (spelled.size > filter.values.length) this.note(`${column.name} spells this ${spelled.size} ways: ${list([...spelled].slice(0, 4).map(quote))}. All were matched.`, "caution");
      }
    }
    return (from ?? this.base()).filter((row) => tests.every((test) => test(row)));
  }

  base(): number[] {
    const { skips, doubts, categories } = this.sheet.summaries;
    const include = this.plan.options.totals === "include";
    const doubt = doubts[0];
    if (doubt && !include) {
      const name = this.column(doubt.labelCol!).name;
      throw new Refused(`Row ${doubt.row + 1} reads ${quote(doubt.label)} in ${name}, but its figures don't equal the other rows added up. It could be a summary or an ordinary row.`, [
        this.ask(this.options({ totals: "include" }), "Count it as an ordinary row"),
        this.ask({ filters: [...this.plan.filters, { kind: "is", col: doubt.labelCol!, values: [doubt.label], not: true }], ...this.options({ totals: "include" }) }, "Leave it out"),
      ], { rows: [doubt.row], col: doubt.labelCol });
    }
    for (const { col, rows } of categories) this.note(`${plural(rows.length, "row")} read "Total" in ${this.column(col).name}. Nothing adds up to them, so they count as ordinary rows.`, "caution", rows, col);
    const of = (kinds: Skip["kind"][]) => [...skips.values()].filter((skip) => kinds.includes(skip.kind));
    const totals = of(["total", "average"]);
    if (totals.length && include) this.note(`${plural(totals.length, "summary row")} ${totals.length === 1 ? "is" : "are"} included because you asked, so some values count twice.`, "caution", totals.map((skip) => skip.row));
    if (totals.length && !include) this.leave({ kind: "total", rows: totals.map((skip) => skip.row), col: totals[0].labelCol, text: this.explainTotals(totals) });
    const headings = of(["heading"]), blanks = of(["blank"]);
    if (headings.length) this.leave({ kind: "heading", rows: headings.map((skip) => skip.row), col: 0, text: `${plural(headings.length, "row")} ${headings.length === 1 ? "is a heading" : "are headings"} inside the table, for example ${quote(headings[0].label)} in row ${headings[0].row + 1}.` });
    if (blanks.length) this.leave({ kind: "blank", rows: blanks.map((skip) => skip.row), col: null, text: `${plural(blanks.length, "row")} ${blanks.length === 1 ? "is" : "are"} blank.` });
    return this.sheet.rows(include);
  }

  explainTotals(totals: Skip[]): string {
    const [first] = totals;
    const word = first.kind === "average" ? "average" : "sum";
    const span = first.covers.length > 1 && first.covers.at(-1)! - first.covers[0] === first.covers.length - 1 || first.covers[0] - first.covers.at(-1)! === first.covers.length - 1
      ? `rows ${Math.min(...first.covers) + 1} to ${Math.max(...first.covers) + 1}` : plural(first.covers.length, "other row");
    if (totals.length > 1) {
      const names = totals.slice(0, 3).map((skip) => (skip.label ? quote(skip.label) : quote(this.cell(skip.row, 0))));
      return `${totals.length} rows summarise other rows: ${list(names)}${totals.length > 3 ? " and others" : ""}. Counting them would count their parts twice.`;
    }
    const label = first.label ? `Row ${first.row + 1} reads ${quote(first.label)}` : `Row ${first.row + 1} has no label`;
    if (!first.proven.length) return `${label}. Its figures don't match the rows above, so check it.`;
    return `${label} and ${first.label ? "" : "yet it "}equals the ${word} of ${span}${first.proven.length === 1 ? ` in ${this.column(first.proven[0]).name}` : ` in ${first.proven.length} columns`}.`;
  }

  /** A stated total that doesn't match its own rows is worth more than the answer. */
  checkStated(col: number, rows: number[]) {
    for (const skip of this.sheet.summaries.skips.values()) {
      const wrong = skip.mismatches.find((mismatch) => mismatch.col === col);
      if (wrong && this.plan.options.totals !== "include") {
        this.note(`Row ${skip.row + 1} gives ${wrong.stated} for ${this.column(col).name}, but the rows it summarises add up to ${wrong.actual}. Either the table is wrong there or that column isn't one to add up.`, "caution", [skip.row], col);
      }
      const numbers = this.column(col).numbers!;
      if (skip.kind === "total" && !skip.proven.length && this.plan.options.totals !== "include" && numbers.states[skip.row] === VALUE && rows.length === this.sheet.rows(false).length) {
        const stated = value(numbers, skip.row), actual = sum(numbers, rows).total;
        const where: Filter = { kind: "is", col: skip.labelCol!, values: [skip.label], not: true };
        throw new Refused(`Row ${skip.row + 1} reads ${quote(skip.label)} and gives ${figure(stated, numbers.unit).text}, but the other rows add up to ${figure(actual, numbers.unit).text}. Something is counted twice, or missing.`, [
          this.ask({ filters: [...this.plan.filters, where], ...this.options({ totals: "include" }) }, `Add up the rows (${figure(actual, numbers.unit).text})`),
          this.ask({ kind: "lookup", col, filters: [{ ...where, not: false }], ...this.options({ totals: "include" }) }, `Take the table's word (${figure(stated, numbers.unit).text})`),
        ], { rows: [skip.row], col });
      }
    }
  }

  guardSuspect(col: number, rows: number[]) {
    if (this.plan.options.totals === "include" || rows.length !== this.sheet.rows(false).length) return;
    const numbers = this.column(col).numbers!;
    if (numbers.ordinal || this.column(col).year || numbers.mixedUnits) return;
    const row = suspect(this.sheet.table, numbers, rows);
    if (row === null) return;
    const without = subtract(sum(numbers, rows).total, value(numbers, row));
    const label = this.sheet.columns.find((column) => column.type === "text" && this.cell(row, column.index));
    throw new Refused(`Row ${row + 1} has ${this.cell(row, col)} for ${this.column(col).name}, exactly what every other row adds up to. That's what a total row looks like, but nothing labels it.`, [
      this.ask(this.options({ totals: "include" }), "Count it as an ordinary row"),
      ...(label ? [this.ask({ filters: [...this.plan.filters, { kind: "is", col: label.index, values: [this.cell(row, label.index)], not: true }] }, `Leave it out (the rest total ${figure(without, numbers.unit).text})`)] : []),
    ], { rows: [row], col });
  }

  reduce(op: "sum" | "mean" | "median" | "min" | "max", numbers: Numbers, rows: number[]): { value: Ratio; used: number[] } | null {
    const present = rows.filter((row) => numbers.states[row] === VALUE);
    if (!present.length) return null;
    if (op === "sum" || op === "mean") {
      const { total, count } = sum(numbers, present);
      return { value: op === "sum" ? total : divide(total, ratio(BigInt(count))), used: present };
    }
    const { mantissas } = numbers;
    const order = (a: number, b: number) => (mantissas[a] < mantissas[b] ? -1 : mantissas[a] > mantissas[b] ? 1 : 0);
    if (op === "median") {
      const sorted = [...present].sort(order), middle = sorted.length >> 1;
      const ends = sorted.length % 2 ? [sorted[middle]] : [sorted[middle - 1], sorted[middle]];
      return { value: this.reduce("mean", numbers, ends)!.value, used: ends };
    }
    let best = present[0];
    for (const row of present) if (op === "max" ? order(row, best) > 0 : order(row, best) < 0) best = row;
    return { value: value(numbers, best), used: present.filter((row) => mantissas[row] === mantissas[best]) };
  }

  groups(group: Group, rows: number[]): { label: string; rows: number[]; order: number }[] {
    const column = this.column(group.col), found = new Map<string | number, { label: string; rows: number[]; order: number }>();
    if (group.part) {
      const { dates, numbers } = column;
      if (dates?.ambiguous.length && (group.part === "month" || group.part === "quarter")) this.refuseAmbiguous(group.col);
      if (dates && !canGroupByPart(dates, group.part)) throw new Refused(`Some cells in ${column.name} give only a year, so they can't be placed in a ${group.part}.`);
      for (const row of rows) {
        const ms = dates ? dates.moments[row]?.ms : numbers!.states[row] === VALUE ? Date.UTC(Number(numbers!.mantissas[row]), 0, 1) : undefined;
        const key = ms === undefined ? "blank" : partKey(ms, group.part);
        const known = found.get(key);
        if (known) known.rows.push(row);
        else found.set(key, { label: key === "blank" ? "(no date)" : partLabel(key as number, group.part), rows: [row], order: key === "blank" ? Infinity : (key as number) });
      }
      return [...found.values()].sort((a, b) => a.order - b.order);
    }
    const spellings = new Map<string, Set<string>>();
    for (const row of rows) {
      const text = this.cell(row, group.col), known = found.get(text);
      if (known) known.rows.push(row);
      else {
        found.set(text, { label: text || "(blank)", rows: [row], order: found.size });
        const key = keyOf(text);
        spellings.set(key, (spellings.get(key) ?? new Set()).add(text));
      }
    }
    const split = [...spellings.values()].filter((texts) => texts.size > 1);
    if (split.length) this.note(`${column.name} spells the same name different ways, and each spelling is its own group: ${list([...split[0]].map(quote))}${split.length > 1 ? `, and ${plural(split.length - 1, "more name")}` : ""}.`, "caution");
    return [...found.values()];
  }

  grouped(col: number): boolean { return !this.column(col).year && !this.column(col).code; }
}

const cols = (filters: Filter[]) => [...new Set(filters.flatMap((filter) => (filter.kind === "columns" ? [filter.col, filter.other] : [filter.col])))];
const LABELS = { sum: "total", mean: "average", median: "median", min: "lowest value", max: "highest value" } as const;

function solve(run: Run): Pick<Answer, "figure" | "name" | "parts" | "partCount" | "empty" | "beam" | "working"> {
  const { plan } = run;
  const chose = cols(plan.filters);
  const done = (figureValue: Figure, beam: Beam, extra: Partial<Answer> = {}) =>
    ({ figure: figureValue, name: null, parts: [], partCount: 0, empty: [], working: null, beam, ...extra });
  const none = (what: string): never => { throw new Refused(what); };
  const needRows = (rows: number[]) => rows.length || none("No row meets those conditions.");

  switch (plan.kind) {
    case "aggregate": {
      const rows = run.select(plan.filters);
      const { op, col, group, then } = plan;
      if (op === "count" || op === "distinct") {
        const tally = (at: number[]) => (op === "count" ? at.length : new Set(at.map((row) => keyOf(run.cell(row, col!))).filter(Boolean)).size);
        const used = op === "distinct" ? [col!] : [];
        if (!group) return done(figure(ratio(BigInt(tally(rows)))), { rows, used, chose });
        const parts = run.groups(group, rows).map((item) => ({ label: item.label, amount: ratio(BigInt(tally(item.rows))), rows: item.rows }));
        return finishGroups(run, parts, group, then, "", used, [...chose, group.col]);
      }
      const column = run.column(col!);
      if (column.type === "date" && (op === "min" || op === "max")) {
        if (group) return none("Earliest and latest dates by group aren't supported yet.");
        if (column.dates!.ambiguous.length) run.refuseAmbiguous(col!);
        const dated = rows.filter((row) => column.dates!.moments[row]);
        needRows(dated);
        const ms = (row: number) => column.dates!.moments[row]!.ms;
        const best = dated.reduce((a, b) => ((op === "max" ? ms(b) > ms(a) : ms(b) < ms(a)) ? b : a));
        if (dated.length < rows.length) run.leave({ kind: "missing", rows: rows.filter((row) => !dated.includes(row)), col: col!, text: `${plural(rows.length - dated.length, "row")} ${rows.length - dated.length === 1 ? "has" : "have"} no readable ${column.name}.` });
        return done(words(showDate(column.dates!.moments[best]!)), { rows: dated.filter((row) => ms(row) === ms(best)), used: [col!], chose });
      }
      const numbers = run.numbers(col!, rows, LABELS[op]);
      if (column.code && op !== "min" && op !== "max") throw new Refused(`${column.name} holds codes, not quantities (row 1 reads ${quote(run.cell(0, col!))}), so their ${LABELS[op]} means nothing.`);
      if (numbers.ordinal && op === "sum") throw new Refused(`${column.name} holds places such as ${quote(run.cell(rows[0] ?? 0, col!))}. Adding places together means nothing.`, [run.ask({ op: "mean" }, `Average ${column.name}`)]);
      if (column.year && op === "sum") run.note(`${column.name} holds years. A sum of years is rarely what anyone wants.`, "caution");
      if (numbers.unit === "%" && op === "mean") run.note("This averages the percentages as they stand. It isn't weighted by what each one is a percentage of.", "caution");
      if (numbers.unit === "%" && op === "sum") run.note("Percentages only add up when they share the same whole.", "caution");
      if (!group && op !== "min") run.guardSuspect(col!, rows);
      if (op === "sum") run.checkStated(col!, rows);
      const unit = run.unit(numbers, rows), readable = !column.year && !column.code;
      if (group) {
        const parts = run.groups(group, rows).map((item) => {
          const result = run.reduce(op, numbers, item.rows);
          return { label: item.label, amount: result?.value ?? null, rows: result?.used ?? [], order: item.order };
        });
        return finishGroups(run, parts, group, then, unit, [col!], [...chose, group.col], readable);
      }
      const result = run.reduce(op, numbers, rows) ?? none(rows.length ? `Every ${column.name} in those rows is empty.` : "No row meets those conditions.");
      return done(figure(result.value, unit, readable), { rows: result.used, used: [col!], chose }, { working: working(run, op, col!, result.used, numbers, result.value) });
    }

    case "share": {
      const whole = run.select(plan.filters);
      const numbers = plan.col === null ? null : run.numbers(plan.col, whole, "share");
      if (numbers) run.guardSuspect(plan.col!, whole);
      const amount = (rows: number[]) => (numbers ? sum(numbers, rows).total : ratio(BigInt(rows.length)));
      const total = amount(whole);
      if (total.n === 0n) return none("The whole adds up to zero, so there is no share to take.");
      if (numbers && whole.some((row) => numbers.states[row] === VALUE && numbers.mantissas[row] < 0)) run.note("Some values are negative, so shares can pass 100%.", "caution");
      const percent = (rows: number[]) => multiply(divide(amount(rows), total), ratio(100n));
      const used = plan.col === null ? [] : [plan.col];
      const live = (rows: number[]) => (numbers ? rows.filter((row) => numbers.states[row] === VALUE) : rows);
      if (plan.group) {
        const parts = run.groups(plan.group, whole).map((item) => ({ label: item.label, amount: percent(item.rows), rows: live(item.rows), order: item.order }));
        return finishGroups(run, parts, plan.group, null, "%", used, [plan.group.col]);
      }
      const rows = run.select(plan.part, whole);
      const unit = numbers ? run.unit(numbers, whole) : "";
      return done(figure(percent(rows), "%"), { rows: live(rows), used, chose: cols(plan.part) },
        { working: `${figure(amount(rows), unit).exact} ÷ ${figure(total, unit).exact}` });
    }

    case "ratio": {
      const rows = run.select(plan.filters);
      const [top, bottom] = [run.numbers(plan.top, rows, "ratio"), run.numbers(plan.bottom, rows, "ratio")];
      run.guardSuspect(plan.top, rows);
      run.guardSuspect(plan.bottom, rows);
      // A row with only one of the two numbers would skew the ratio.
      const both = rows.filter((row) => top.states[row] === VALUE && bottom.states[row] === VALUE);
      if (both.length < rows.length) run.note(`Only the ${plural(both.length, "row")} with both numbers ${both.length === 1 ? "is" : "are"} used.`, "caution");
      run.note("This divides one total by the other. It isn't the average of each row's own ratio.");
      const unit = top.unit && bottom.unit ? (top.unit === bottom.unit ? "" : `${top.unit} per ${bottom.unit}`) : top.unit;
      const amount = (at: number[]) => { const under = sum(bottom, at).total; return under.n === 0n ? null : divide(sum(top, at).total, under); };
      const used = [plan.top, plan.bottom];
      if (plan.group) {
        const parts = run.groups(plan.group, both).map((item) => ({ label: item.label, amount: amount(item.rows), rows: item.rows, order: item.order }));
        return finishGroups(run, parts, plan.group, null, unit, used, [...chose, plan.group.col]);
      }
      const result = amount(both) ?? none(`${run.column(plan.bottom).name} adds up to zero, so nothing can be divided by it.`);
      return done(figure(result, unit), { rows: both, used, chose },
        { working: `${figure(sum(top, both).total, top.unit).exact} ÷ ${figure(sum(bottom, both).total, bottom.unit).exact}` });
    }

    case "difference": {
      const rows = run.select(plan.filters);
      const [a, b] = [run.numbers(plan.col, rows, "total"), run.numbers(plan.other, rows, "total")];
      if (a.unit !== b.unit) return none(`${run.column(plan.col).name} is in ${a.unit || "plain numbers"} and ${run.column(plan.other).name} is in ${b.unit || "plain numbers"}, so they can't be subtracted.`);
      run.guardSuspect(plan.col, rows);
      run.guardSuspect(plan.other, rows);
      const [left, right] = [sum(a, rows).total, sum(b, rows).total];
      return done(figure(subtract(left, right), a.unit), { rows: rows.filter((row) => a.states[row] === VALUE || b.states[row] === VALUE), used: [plan.col, plan.other], chose },
        { working: `${figure(left, a.unit).exact} − ${figure(right, b.unit).exact}` });
    }

    case "gap": {
      const [first, second] = [run.select([...plan.filters, plan.a]), run.select([...plan.filters, plan.b])];
      const numbers = run.numbers(plan.col!, [...first, ...second], "total");
      const [left, right] = [first, second].map((rows) => sum(numbers, rows));
      if (!left.count || !right.count) return none("One side has no numbers, so there is no difference to take.");
      return done(figure(subtract(left.total, right.total), run.unit(numbers, [...first, ...second])),
        { rows: [...first, ...second].filter((row) => numbers.states[row] === VALUE).sort((a, b) => a - b), used: [plan.col!], chose: [...new Set([...chose, plan.a.col])] },
        { working: `${figure(left.total, numbers.unit).exact} − ${figure(right.total, numbers.unit).exact}` });
    }

    case "range": {
      const rows = run.select(plan.filters);
      const numbers = run.numbers(plan.col, rows, "range");
      run.guardSuspect(plan.col, rows);
      const [high, low] = [run.reduce("max", numbers, rows), run.reduce("min", numbers, rows)];
      if (!high || !low) return none("No row meets those conditions.");
      const unit = run.unit(numbers, rows);
      return done(figure(subtract(high.value, low.value), unit), { rows: [...new Set([...high.used, ...low.used])].sort((a, b) => a - b), used: [plan.col], chose },
        { working: `${figure(high.value, unit).exact} − ${figure(low.value, unit).exact}` });
    }

    case "pick": {
      const rows = run.select(plan.filters);
      const column = run.column(plan.col);
      let ranked: { row: number; amount: Ratio }[], shown: (row: number) => Figure;
      if (column.type === "date") {
        if (column.dates!.ambiguous.length) run.refuseAmbiguous(plan.col);
        const { moments } = column.dates!;
        ranked = rows.filter((row) => moments[row]).map((row) => ({ row, amount: ratio(BigInt(moments[row]!.ms)) }));
        shown = (row) => words(showDate(moments[row]!));
      } else {
        const numbers = run.numbers(plan.col, rows, "ranking");
        if (plan.most) run.guardSuspect(plan.col, rows);
        ranked = rows.filter((row) => numbers.states[row] === VALUE).map((row) => ({ row, amount: value(numbers, row) }));
        shown = (row) => figure(value(numbers, row), run.unit(numbers, rows), !column.year && !column.code);
      }
      needRows(ranked.map(({ row }) => row));
      ranked.sort((a, b) => (plan.most ? compare(b.amount, a.amount) : compare(a.amount, b.amount)));
      const last = ranked[Math.min(plan.count, ranked.length) - 1].amount;
      // Ties share the place, so nobody is dropped by the order of the file.
      const top = ranked.filter(({ amount }) => (plan.most ? compare(amount, last) >= 0 : compare(amount, last) <= 0));
      if (top.length > plan.count) run.note(`${plural(top.length, "row")} qualify because of a tie at ${shown(top.at(-1)!.row).text}.`, "caution");
      const used = [plan.col], name = (row: number) => run.cell(row, plan.show) || "(blank)";
      const parts = top.map(({ row }) => ({ label: name(row), figure: shown(row), beam: { rows: [row], used, chose: [plan.show] } }));
      return done(shown(top[0].row), { rows: top.map(({ row }) => row).sort((a, b) => a - b), used, chose: [...new Set([plan.show, ...chose])] },
        { name: top.length === 1 ? name(top[0].row) : null, parts: top.length > 1 ? parts.slice(0, MAX_PARTS) : [], partCount: top.length > 1 ? top.length : 0 });
    }

    case "lookup": {
      const rows = run.select(plan.filters);
      needRows(rows);
      const column = run.column(plan.col);
      const texts = new Map<string, number[]>();
      for (const row of rows) texts.set(run.cell(row, plan.col), [...(texts.get(run.cell(row, plan.col)) ?? []), row]);
      const beam = { rows, used: [plan.col], chose };
      if (column.type === "number" && column.numbers && !column.year) {
        if (texts.size > 1) {
          throw new Refused(`${plural(rows.length, "row")} match, with different values for ${column.name}. Which figure do you want?`,
            (["sum", "mean", "max", "min"] as const).map((op) => run.ask({ kind: "aggregate", op, col: plan.col, group: null, then: null }, `${{ sum: "Total", mean: "Average", max: "Highest", min: "Lowest" }[op]} ${column.name}`)),
            { rows, col: plan.col });
        }
        const numbers = run.numbers(plan.col, rows, "value");
        const only = run.reduce("max", numbers, rows);
        if (only) return done(figure(only.value, run.unit(numbers, rows), !column.code), beam);
      }
      if (texts.size === 1) return done(words([...texts.keys()][0] || "(blank)"), beam);
      const parts = [...texts].map(([text, at]) => ({ label: text || "(blank)", figure: words(plural(at.length, "row")), beam: { rows: at, used: [plan.col], chose } }));
      return done(words(`${texts.size.toLocaleString("en-US")} different`), beam, { parts: parts.slice(0, MAX_PARTS), partCount: parts.length });
    }
  }
}

function finishGroups(
  run: Run, all: { label: string; amount: Ratio | null; rows: number[]; order?: number }[], group: Group,
  then: Then | null, unit: string, used: number[], chose: number[], readable = true,
): ReturnType<typeof solve> {
  const live = all.filter((item): item is typeof item & { amount: Ratio } => item.amount !== null);
  const empty = all.filter((item) => item.amount === null);
  if (empty.length) run.note(`${plural(empty.length, "group")} ${empty.length === 1 ? "has" : "have"} no value: ${empty.length > 4 ? `${empty.slice(0, 3).map((item) => item.label).join(", ")} and others` : list(empty.map((item) => item.label))}.`, "caution");
  if (!live.length) throw new Refused("No row meets those conditions.");
  if (!group.part && !run.column(group.col).year) live.sort((a, b) => compare(b.amount, a.amount));
  else if (run.column(group.col).year && !group.part) live.sort((a, b) => a.label.localeCompare(b.label, "en", { numeric: true }));
  const beam = (rows: number[]): Beam => ({ rows: [...rows].sort((a, b) => a - b), used, chose: [...new Set(chose)] });
  const parts = live.slice(0, MAX_PARTS).map((item): Part => ({ label: item.label, figure: figure(item.amount, unit, readable), beam: beam(item.rows) }));
  const base = { parts, partCount: live.length, empty: empty.map((item) => item.label), working: null };
  if (then === "most" || then === "least") {
    const best = live.reduce((a, b) => ((then === "most" ? compare(b.amount, a.amount) > 0 : compare(b.amount, a.amount) < 0) ? b : a));
    const tied = live.filter((item) => equal(item.amount, best.amount));
    if (tied.length > 1) run.note(`${list(tied.slice(0, 5).map((item) => item.label))} tie at ${figure(best.amount, unit, readable).text}.`, "caution");
    return { ...base, figure: figure(best.amount, unit, readable), name: tied.length === 1 ? best.label : `${tied.length} tied`, beam: beam(tied.flatMap((item) => item.rows)) };
  }
  const rows = live.flatMap((item) => item.rows);
  if (then) {
    const sorted = live.map((item) => item.amount).sort(compare), middle = sorted.length >> 1;
    const total = sorted.reduce((a, b) => ratio(a.n * b.d + b.n * a.d, a.d * b.d));
    const two = ratio(2n);
    const amount = then === "sum" ? total : then === "mean" ? divide(total, ratio(BigInt(sorted.length)))
      : sorted.length % 2 ? sorted[middle] : divide(ratio(sorted[middle - 1].n * sorted[middle].d + sorted[middle].n * sorted[middle - 1].d, sorted[middle - 1].d * sorted[middle].d), two);
    return { ...base, figure: figure(amount, unit, readable), name: null, beam: beam(rows), working: then === "mean" ? `${figure(total, unit).exact} ÷ ${plural(sorted.length, "group")}` : null };
  }
  const label = `${live.length.toLocaleString("en-US")} ${live.length === 1 ? "group" : "groups"}`;
  return { ...base, figure: words(label), name: null, beam: beam(rows) };
}

function working(run: Run, op: "sum" | "mean" | "median" | "min" | "max", col: number, rows: number[], numbers: Numbers, result: Ratio): string | null {
  if (op === "min" || op === "max" || rows.length < 2 || rows.length > MAX_WORKING) return null;
  const terms = rows.map((row) => toFixed(value(numbers, row), Math.min(numbers.scale, 6), true)).map((text) => (text.startsWith("-") ? `(${text})` : text));
  void run; void col; void result;
  return op === "sum" ? terms.join(" + ") : `(${terms.join(" + ")}) ÷ ${rows.length}`;
}

const removed = (rows: number[]) => (rows.length === 1 ? `row ${rows[0] + 1}` : `${rows.length.toLocaleString("en-US")} rows`);

/** How many of the largest values stand clear of the rest: at most one in eight, with a tenfold gap below them. */
function farApart({ mantissas }: Numbers, order: number[]): number {
  let widest = 10, count = 0;
  for (let i = 1; i <= order.length / 8; i++) {
    const [above, below] = [Number(mantissas[order[i - 1]]), Number(mantissas[order[i]])];
    if (below <= 0) break;
    if (above / below >= widest) { widest = above / below; count = i; }
  }
  return count;
}

/** What would change the answer: the runner-up, the cell at the edge, or the few rows that carry the total. */
export function decides(sheet: Sheet, plan: Plan, answer: Pick<Answer, "beam" | "parts" | "name" | "figure">): Answer["decides"] {
  if (plan.kind !== "aggregate" && plan.kind !== "pick") return null;
  const col = plan.col, numbers = col === null ? null : sheet.columns[col].numbers;
  const unit = numbers?.unit ?? "", readable = col === null || (!sheet.columns[col].year && !sheet.columns[col].code);
  const exact = (part: { figure: Figure }) => { const [n, d] = part.figure.ratio!.split("/"); return ratio(BigInt(n), BigInt(d)); };

  if (plan.kind === "aggregate" && (plan.then === "most" || plan.then === "least")) {
    const [first, second] = answer.parts.map((part) => ({ part, amount: exact(part) }))
      .sort((a, b) => (plan.then === "most" ? compare(b.amount, a.amount) : compare(a.amount, b.amount)));
    if (!second || equal(first.amount, second.amount)) return null;
    const lead = plan.then === "most" ? subtract(first.amount, second.amount) : subtract(second.amount, first.amount);
    const text = `${second.part.label} is next with ${second.part.figure.text}, ${withUnit(show(lead, readable).text, unit)} ${plan.then === "most" ? "behind" : "more"}.`;
    if (plan.then === "least" || (plan.op !== "sum" && plan.op !== "count")) return { rows: first.part.beam.rows, text };
    // Taking the largest rows first is the fewest that can close a gap made of sums.
    const rows = first.part.beam.rows.map((row) => ({ row, amount: numbers ? value(numbers, row) : ratio(1n) })).sort((a, b) => compare(b.amount, a.amount));
    let rest = first.amount;
    const taken: number[] = [];
    for (const { row, amount } of rows) {
      if (compare(rest, second.amount) <= 0 || amount.n <= 0n) break;
      rest = subtract(rest, amount);
      taken.push(row);
    }
    return { rows: taken, text: `${text} Without ${removed(taken)}, ${first.part.label} would no longer lead.` };
  }
  if (!numbers || col === null) return null;
  const rows = plan.kind === "pick" || plan.op === "min" || plan.op === "max"
    ? execute(sheet, { kind: "aggregate", op: "sum", col, group: null, then: null, filters: plan.filters, options: { ...plan.options, unreadable: "leave out" } }, "", false) : null;
  if (plan.kind === "pick" || plan.op === "min" || plan.op === "max") {
    if (plan.kind === "aggregate" && plan.group) return null;
    if (rows?.kind !== "answer" || answer.beam.rows.length > 1) return null;
    const [own] = answer.beam.rows, high = plan.kind === "pick" ? plan.most : plan.op === "max";
    const others = rows.beam.rows.filter((row) => row !== own);
    if (!others.length) return null;
    const next = others.reduce((a, b) => ((high ? compare(value(numbers, b), value(numbers, a)) > 0 : compare(value(numbers, b), value(numbers, a)) < 0) ? b : a));
    const shown = figure(value(numbers, next), unit, readable).text;
    return { rows: [own], text: `One cell decides this. Without row ${own + 1} the answer would be ${shown}, from row ${next + 1}.` };
  }
  if (plan.kind !== "aggregate" || plan.group || (plan.op !== "sum" && plan.op !== "mean")) return null;
  const used = answer.beam.rows;
  if (used.length < 4 || used.some((row) => numbers.mantissas[row] < 0)) return null;
  const whole = sum(numbers, used).total;
  if (whole.n === 0n) return null;
  const { mantissas } = numbers;
  const order = [...used].sort((a, b) => (mantissas[a] > mantissas[b] ? -1 : mantissas[a] < mantissas[b] ? 1 : a - b));
  const total = used.reduce((all, row) => all + BigInt(mantissas[row]), 0n), taken: number[] = [];
  const far = farApart(numbers, order);
  if (far) {
    const top = order.slice(0, far), rest = order.slice(far), next = figure(value(numbers, rest[0]), unit, readable).text;
    const times = Math.floor(Number(BigInt(mantissas[top.at(-1)!]) / BigInt(mantissas[rest[0]])));
    const { total: left, count } = sum(numbers, rest);
    const part = toFixed(multiply(divide(sum(numbers, top).total, whole), ratio(100n)), 0);
    const without = figure(plan.op === "sum" ? left : divide(left, ratio(BigInt(count))), unit, readable).text;
    return {
      rows: top.sort((a, b) => a - b), without,
      text: `${plural(far, "cell")} ${far === 1 ? "is" : "are"} at least ${times.toLocaleString("en-US")} times the next largest, ${next}, and ${far === 1 ? "holds" : "hold"} ${part}% of the total. `
        + `Without ${far === 1 ? "it" : "them"} the ${plan.op === "sum" ? "total" : "average"} is ${without}.`,
    };
  }
  for (let part = 0n; part * 2n <= total; ) {
    const row = order[taken.length];
    part += BigInt(mantissas[row]);
    taken.push(row);
  }
  if (plan.op !== "sum" || taken.length * 4 > used.length) return null;
  return { rows: taken, text: `${plural(taken.length, "row")} of ${used.length.toLocaleString("en-US")} ${taken.length === 1 ? "makes" : "make"} up more than half the total.` };
}

/** The unfiltered figure with every row in it, which is what a plain column sum reports. */
function naive(sheet: Sheet, plan: Plan, answer: Figure): string | null {
  if (plan.kind !== "aggregate" || plan.group || plan.options.totals === "include") return null;
  if (![...sheet.summaries.skips.values()].some((skip) => skip.kind === "total" || skip.kind === "average")) return null;
  try {
    const { figure: other } = solve(new Run(sheet, { ...plan, options: { ...plan.options, totals: "include" } }));
    return other.ratio === answer.ratio ? null : other.text;
  } catch { return null; }
}

export function execute(sheet: Sheet, plan: Plan, question = describe(sheet, plan), deciding = true): Answer | Refusal {
  const run = new Run(sheet, plan);
  try {
    const result = solve(run);
    return { kind: "answer", question, reading: describe(sheet, plan), plan, left: run.left, notes: run.notes, naive: naive(sheet, plan, result.figure), decides: deciding ? decides(sheet, plan, result) : null, ...result };
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { kind: "refusal", question, reason: error.message, cells: error.cells, choices: error.choices, span: null };
  }
}

/** Letters to change to turn one word into the other, given up on after 2. */
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(row[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = row;
  }
  return previous[b.length];
}

function correction(sheet: Sheet, question: string, span: { at: number; end: number }, word: string): Choice | null {
  const known = new Set<string>();
  for (const key of sheet.aliases.keys()) if (!key.includes(" ")) known.add(key);
  for (const key of sheet.valueIndex().keys()) if (!key.includes(" ")) known.add(key);
  for (const name of ["total", "average", "median", "highest", "lowest", "share", "ratio", "difference", "where", "between"]) known.add(name);
  const lower = word.toLowerCase();
  if (lower.length < 3) return null;
  let best: string | null = null, close = lower.length > 5 ? 3 : 2;
  for (const name of known) {
    if (name.length < 3 || name === lower) continue;
    const away = distance(lower, name);
    if (away < close) { close = away; best = name; }
  }
  if (!best) return null;
  const fixed = question.slice(0, span.at) + best + question.slice(span.end);
  return parse(fixed, sheet).kind === "plans" ? { label: fixed, question: fixed } : null;
}

export function ask(sheet: Sheet, question: string): Answer | Refusal {
  const clean = question.trim();
  const refuse = (reason: string, choices: Choice[] = [], span: Refusal["span"] = null): Refusal =>
    ({ kind: "refusal", question: clean, reason, cells: { rows: [], col: null }, choices, span });
  if (!clean) return refuse("Ask for a total, an average, a count or a comparison.");
  const parsed = parse(clean, sheet);
  if (parsed.kind === "plans") {
    if (parsed.plans.length === 1) return execute(sheet, parsed.plans[0], clean);
    const results = parsed.plans.map((plan) => execute(sheet, plan));
    // Two readings that light the same cells and give the same figure aren't a real choice.
    const answers = results.filter((result): result is Answer => result.kind === "answer");
    const signature = (answer: Answer) => `${answer.name}|${answer.figure.ratio ?? answer.figure.text}|${answer.name === null ? answer.partCount : 0}|${answer.beam.used}|${answer.beam.rows.length}|${answer.beam.rows[0]}`;
    if (answers.length === results.length && new Set(answers.map(signature)).size === 1) return { ...answers[0], question: clean };
    const readings = parsed.plans.map((plan) => describe(sheet, plan));
    return refuse(`That can be read ${parsed.plans.length === 2 ? "two ways" : `${parsed.plans.length} ways`}, and I won't pick one for you.`,
      readings.slice(0, 5).map((reading, i) => {
        const result = results[i];
        return { label: reading, question: reading, ...(result.kind === "answer" ? { answer: { text: result.figure.text, name: result.name, beam: result.beam } } : {}) };
      }));
  }
  const measures = sheet.columns.filter((column) => column.type === "number" && !column.year && !column.code && !column.numbers!.ordinal);
  const offers: Choice[] = [];
  const offer = (plan: Plan) => { const text = describe(sheet, plan); offers.push({ label: text, question: text }); };
  const base = { filters: [], options: DEFAULTS };
  if (parsed.kind === "incomplete") {
    const only = sheet.columns.find((column) => keyOf(column.name) === keyOf(clean));
    if (only?.type === "number") {
      for (const op of ["sum", "mean", "max"] as const) offer({ kind: "aggregate", op, col: only.index, group: null, then: null, ...base });
      return refuse(`What about ${only.name}?`, offers);
    }
    if (only) {
      offer({ kind: "aggregate", op: "count", col: null, group: { col: only.index, part: null }, then: null, ...base });
      return refuse(`What about ${only.name}?`, offers);
    }
    return refuse("That question stops before it asks for a figure.", measures.slice(0, 2).map((column) => ({ label: `Total ${columnName(sheet, column.index)}`, question: `Total ${columnName(sheet, column.index)}` })));
  }
  const { word, at, end } = parsed;
  const fixed = correction(sheet, clean, { at, end }, word);
  if (fixed) return refuse(`I don't know "${word}". Did you mean this?`, [fixed], { at, end });
  if (/^\s*(how many|count|(what is |what's )?(the )?(total )?number of)\b/i.test(clean)) {
    const rows = sheet.rows(false).length;
    return refuse(`"${word}" isn't a column or a value in this table, so I can't tell what to count.`, [{ label: `Count all ${plural(rows, "row")}`, question: "How many rows" }], { at, end });
  }
  if (measures.length) offer({ kind: "aggregate", op: "sum", col: measures[0].index, group: null, then: null, ...base });
  return refuse(`I can't place the word "${word}". It isn't a column, a value in this table or an instruction I know, and it might change the answer.`, offers, { at, end });
}

export { MONTH_NAMES, type Plan };
