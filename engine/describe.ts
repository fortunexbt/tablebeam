/** Writes a plan back as a question the parser reads the same way. */

import type { Filter, Plan } from "./plan.ts";
import { planKey } from "./plan.ts";
import { parse, RESERVED } from "./parse.ts";
import { keyOf, stem, words, type Sheet } from "./sheet.ts";

const OPERATIONS = { sum: "Total", mean: "Average", median: "Median" } as const satisfies Record<string, string>;
const OUTER = { sum: "Total", mean: "Average", median: "Median" } as const;
const COMPARISONS = { "=": "is", "≠": "is not", ">": "is more than", "≥": "is at least", "<": "is less than", "≤": "is at most" } as const;
const DATES = { "=": "is in", "≠": "is not", ">": "is after", "≥": "is since", "<": "is before", "≤": "is until" } as const;

export function columnName(sheet: Sheet, col: number, quoted = false): string {
  const { name } = sheet.columns[col];
  const key = words(name).map(stem).join(" ");
  const owners = (sheet.aliases.get(key) ?? []).filter((alias) => alias.full);
  if (!key || owners.length !== 1) return `column ${col + 1}`;
  return quoted || words(name).some((word) => RESERVED.has(word)) || /["“”`]/.test(name) ? `"${name.replace(/["“”`]/g, "")}"` : name;
}

export const quote = (text: string) => `"${text.replace(/["“”`]/g, "").replace(/\s+/g, " ").trim()}"`;

function valueText(text: string, quoted: boolean) {
  const clean = text.replace(/\s+/g, " ").trim();
  return quoted || !keyOf(clean) || words(clean).some((word) => RESERVED.has(word)) || !/^[\p{L}\p{N} '’.&-]+$/u.test(clean) ? quote(clean) : clean;
}

function filterText(sheet: Sheet, filter: Filter, quoted: boolean): string {
  const name = columnName(sheet, filter.col, quoted);
  switch (filter.kind) {
    case "is": return `${name} is ${filter.not ? "not " : ""}${filter.values.map((text) => valueText(text, quoted)).join(" or ")}`;
    case "number": return `${name} ${COMPARISONS[filter.op]} ${filter.text}`;
    case "date": return `${name} ${DATES[filter.op]} ${filter.text}`;
    case "columns": return `${name} ${COMPARISONS[filter.op]} ${columnName(sheet, filter.other, quoted)}`;
    case "contains": return `${name} contains ${quote(filter.text)}`;
    case "missing": return `${name} is ${filter.not ? "not " : ""}blank`;
    case "unit": return `${name} is in ${filter.unit}`;
  }
}

/** Dates and years have a latest, rankings a maximum, and quantities a highest. */
function extreme(sheet: Sheet, col: number, most: boolean): string {
  const column = sheet.columns[col];
  if (column.type === "date" || column.year) return most ? "latest" : "earliest";
  return column.numbers?.ordinal ? (most ? "maximum" : "minimum") : most ? "highest" : "lowest";
}
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

function write(sheet: Sheet, plan: Plan, quoted: boolean): string {
  const name = (col: number) => columnName(sheet, col, quoted);
  const where = (filters: Filter[]) => (filters.length ? ` where ${filters.map((filter) => filterText(sheet, filter, quoted)).join(" and ")}` : "");
  const by = (group: { col: number; part: string | null } | null) =>
    !group ? "" : group.part ? ` by ${group.part}${sheet.columns[group.col].type === "date" ? ` of ${name(group.col)}` : ""}` : ` by ${name(group.col)}`;
  const tail = where(plan.filters)
    + (plan.options.totals === "include" ? " including total rows" : "")
    + (plan.options.unreadable === "leave out" ? " leaving out unreadable cells" : "");
  switch (plan.kind) {
    case "aggregate": {
      const { op, col, group, then } = plan;
      if (then === "most" || then === "least") {
        const target = op === "count" ? "rows" : `${op === "sum" ? "total" : op === "mean" ? "average" : op} ${name(col!)}`;
        return `${name(group!.col)} with the ${op === "count" ? then : then === "most" ? "highest" : "lowest"} ${target}${tail}`;
      }
      const plain = () => {
        if (op === "count") return then ? "number of rows" : "How many rows";
        if (op === "distinct") return `How many different ${name(col!)}`;
        if (op === "min" || op === "max") return capital(extreme(sheet, col!, op === "max")) + ` ${name(col!)}`;
        const word = OPERATIONS[op];
        return `${then ? word.toLowerCase() : word} ${name(col!)}`;
      };
      const inner = plain();
      return `${then ? `${OUTER[then]} of ${inner}` : inner}${by(group)}${tail}`;
    }
    case "share": return `Share of ${plan.col === null ? "rows" : name(plan.col)}${by(plan.group)}${where([...plan.part])}${tail}`;
    case "ratio": return `Ratio of ${name(plan.top)} to ${name(plan.bottom)}${by(plan.group)}${tail}`;
    case "difference": return `Difference between ${name(plan.col)} and ${name(plan.other)}${tail}`;
    case "gap": {
      const only = (filter: Filter) => (filter.kind === "is" ? valueText(filter.values[0], quoted) : "");
      return `Difference in ${name(plan.col!)} between ${only(plan.a)} and ${only(plan.b)}${tail}`;
    }
    case "range": return `Range of ${name(plan.col)}${tail}`;
    case "pick": return `${name(plan.show)} with the ${plan.count > 1 ? `${plan.count} ` : ""}${extreme(sheet, plan.col, plan.most)} ${name(plan.col)}${tail}`;
    case "lookup": return `${name(plan.col)}${tail}`;
  }
}

/** Plain wording if it reads back as the same plan, otherwise with every name quoted. */
export function describe(sheet: Sheet, plan: Plan): string {
  const wanted = planKey(plan);
  const same = (text: string) => {
    const read = parse(text, sheet);
    return read.kind === "plans" && read.plans.length === 1 && planKey(read.plans[0]) === wanted;
  };
  const simple = write(sheet, plan, false);
  return same(simple) ? simple : write(sheet, plan, true);
}
