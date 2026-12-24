/** Writes down how an answer was reached, so verify/verify.ts can redo it without this engine. */

import { UNREADABLE, VALUE, value } from "./columns.ts";
import { compare } from "./exact.ts";
import { Run, type Answer } from "./answer.ts";
import type { Filter, Plan } from "./plan.ts";
import type { Sheet } from "./sheet.ts";
import { hashTable, plainNumber, type Out, type Receipt, type Rows, type Where, type Work } from "../verify/verify.ts";

/** Thrown for answers the format can't carry, with the reason to show. */
export class NoReceipt extends Error {}

export function ranges(rows: number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const from = rows[i];
    while (rows[i + 1] === rows[i] + 1) i++;
    parts.push(rows[i] === from ? `${from + 1}` : `${from + 1}-${rows[i] + 1}`);
  }
  return parts.join(" ");
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function where(filter: Filter): Where {
  switch (filter.kind) {
    case "is": return { col: filter.col, is: filter.not ? "not one of" : "one of", values: filter.values };
    case "contains": return { col: filter.col, is: "contains", text: filter.text };
    case "missing": return { col: filter.col, is: filter.not ? "not blank" : "blank" };
    case "number": return { col: filter.col, is: filter.op, value: `${filter.value.n}/${filter.value.d}` };
    case "columns": return { col: filter.col, is: filter.op, other: filter.other };
    case "date": return { col: filter.col, is: filter.op, day: [isoDay(filter.from), isoDay(filter.to)] };
    case "unit": throw new NoReceipt("A receipt can't carry a condition on units yet.");
  }
}

class Writer {
  readonly sheet: Sheet;
  readonly plan: Plan;
  readonly touched = new Map<number, Set<number>>();
  constructor(sheet: Sheet, plan: Plan) { this.sheet = sheet; this.plan = plan; }

  touch(col: number, rows: Iterable<number>) {
    const known = this.touched.get(col) ?? new Set<number>();
    for (const row of rows) known.add(row);
    this.touched.set(col, known);
  }

  rows(filters: Filter[], needs: number[]): Rows {
    const { sheet, plan } = this, run = new Run(sheet, plan), columns = needs.map((col) => sheet.columns[col].numbers!);
    const chosen = run.select(filters);
    const has = (row: number) => columns.every((numbers) => numbers.states[row] === VALUE);
    const keep = chosen.filter(has), rest = chosen.filter((row) => !has(row)), out: Out[] = [];
    const unreadable = rest.filter((row) => columns.some((numbers) => numbers.states[row] === UNREADABLE));
    const empty = rest.filter((row) => !unreadable.includes(row));
    if (empty.length) out.push({ why: "no number", rows: ranges(empty) });
    if (unreadable.length) out.push({ why: "unreadable", rows: ranges(unreadable) });
    const labels: Record<"heading" | "blank row" | "labelled total", number[]> = { heading: [], "blank row": [], "labelled total": [] };
    const totals = plan.options.totals === "include";
    for (const skip of [...sheet.summaries.skips.values()].sort((a, b) => a.row - b.row)) {
      if (skip.kind === "heading") labels.heading.push(skip.row);
      else if (skip.kind === "blank") labels["blank row"].push(skip.row);
      else if (totals) continue;
      else if (skip.proven.length && skip.covers.length) {
        const col = skip.proven[0], covers = [...skip.covers].sort((a, b) => a - b);
        out.push({ why: skip.kind, row: skip.row + 1, col, of: ranges(covers) });
        this.touch(col, [skip.row, ...covers]);
      } else labels["labelled total"].push(skip.row);
    }
    for (const [why, rows] of Object.entries(labels)) if (rows.length) out.push({ why: why as "heading", rows: ranges(rows) });
    for (const col of needs) this.touch(col, chosen);
    for (const filter of filters) {
      if (filter.kind !== "number" && filter.kind !== "columns") continue;
      const all = Array.from({ length: sheet.table.rows }, (_, row) => row);
      this.touch(filter.col, all);
      if (filter.kind === "columns") this.touch(filter.other, all);
    }
    return { keep: ranges(keep), where: filters.map(where), out, needs };
  }

  work(): Work {
    const { plan, sheet } = this, { filters } = plan;
    const dates = (col: number) => { if (sheet.columns[col].type === "date") throw new NoReceipt("A receipt can't carry an answer that is a date yet."); };
    switch (plan.kind) {
      case "aggregate": {
        const { op, col, group, then } = plan, counting = op === "count" || op === "distinct";
        if (col !== null && !counting) dates(col);
        const rows = this.rows(filters, counting ? [] : [col!]);
        if (group) return { do: "groups", by: group.col, part: group.part, each: op, col, then, rows };
        return op === "count" ? { do: "count", rows } : { do: op, col: col!, rows };
      }
      case "share": {
        if (plan.group) throw new NoReceipt("A receipt can't carry a share for every group yet.");
        const needs = plan.col === null ? [] : [plan.col];
        const side = (tests: Filter[]): Work => (plan.col === null ? { do: "count", rows: this.rows(tests, needs) } : { do: "sum", col: plan.col, rows: this.rows(tests, needs) });
        return { do: "percent", of: [side([...filters, ...plan.part]), side(filters)] };
      }
      case "ratio": {
        if (plan.group) throw new NoReceipt("A receipt can't carry a ratio for every group yet.");
        const rows = this.rows(filters, [plan.top, plan.bottom]);
        return { do: "divide", of: [{ do: "sum", col: plan.top, rows }, { do: "sum", col: plan.bottom, rows }] };
      }
      case "difference": return { do: "subtract", of: [
        { do: "sum", col: plan.col, rows: this.rows(filters, [plan.col]) }, { do: "sum", col: plan.other, rows: this.rows(filters, [plan.other]) }] };
      case "gap": {
        const side = (filter: Filter): Work => ({ do: "sum", col: plan.col!, rows: this.rows([...filters, filter], [plan.col!]) });
        return { do: "subtract", of: [side(plan.a), side(plan.b)] };
      }
      case "range": {
        const rows = this.rows(filters, [plan.col]);
        return { do: "subtract", of: [{ do: "max", col: plan.col, rows }, { do: "min", col: plan.col, rows }] };
      }
      case "pick": dates(plan.col); return { do: "rank", most: plan.most, take: plan.count, col: plan.col, show: plan.show, rows: this.rows(filters, [plan.col]) };
      case "lookup": {
        const numeric = sheet.columns[plan.col].type === "number" && !sheet.columns[plan.col].year;
        return { do: "value", col: plan.col, rows: this.rows(filters, numeric ? [plan.col] : []) };
      }
    }
  }
}

export async function receipt(sheet: Sheet, answer: Answer): Promise<Receipt> {
  const writer = new Writer(sheet, answer.plan), work = writer.work(), { table } = sheet;
  if (work.do === "value" && answer.partCount) throw new NoReceipt("A receipt can't carry several different values yet.");
  const commas = sheet.columns.filter((column) => column.numbers?.mark === ",").map((column) => column.index), read: Receipt["read"] = [];
  for (const [col, rows] of writer.touched) {
    const numbers = sheet.columns[col].numbers!;
    for (const row of [...rows].sort((a, b) => a - b)) {
      const text = table.raw(row, col), plain = plainNumber(text, commas.includes(col));
      const own = numbers.states[row] === VALUE ? value(numbers, row) : null;
      const stated = own && `${own.n}/${own.d}`;
      if (stated === plain || !stated) continue;
      if (plain !== null && compare(own!, { n: BigInt(plain.split("/")[0]), d: BigInt(plain.split("/")[1]) }) === 0) continue;
      read.push({ row, col, text, value: stated });
    }
  }
  const named = work.do === "rank" || work.do === "value" || (work.do === "groups" && (work.then === "most" || work.then === "least"));
  const listed = (work.do === "groups" && !work.then) || work.do === "rank";
  if (listed && answer.partCount > answer.parts.length) throw new NoReceipt("There are too many groups for a receipt.");
  const rowsOf = Array.from({ length: table.rows }, (_, row) => Array.from({ length: table.cols }, (_, col) => table.raw(row, col)));
  return {
    format: "tablebeam-receipt/1",
    table: { sha256: await hashTable(table.headers, rowsOf), columns: table.cols, rows: table.rows },
    question: answer.question, reading: answer.reading, work, commas, read,
    result: {
      value: listed && work.do === "groups" ? null : answer.figure.ratio,
      name: work.do === "value" ? (answer.figure.ratio ? null : answer.figure.text) : named ? answer.name : null,
      text: answer.figure.text,
      parts: listed ? answer.parts.map((part) => [part.label, part.figure.ratio!]) : [],
    },
  };
}
