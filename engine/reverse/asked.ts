/** The calculations a question asks for, when the forward parser can read it.
 *
 * The parser is a grammar: it accounts for every word or gives nothing back.
 * If it gives nothing, the search runs on the table and the number alone. No
 * word of the question is ever weighed as a hint.
 */

import { places, toFixed } from "../exact.ts";
import { parse } from "../parse.ts";
import type { Filter, Plan } from "../plan.ts";
import type { Sheet } from "../sheet.ts";
import type { Op, Where } from "./program.ts";

export type Shape = Op | "share" | "ratio" | "difference" | "cell";

export interface Asked {
  shape: Shape;
  cols: number[];
  where: Where[];
  /** A figure for each value of this column was asked for. */
  by: number | null;
  /** The groups are then reduced to one figure. */
  then: "mean" | "median" | "min" | "max" | null;
}

function toWhere(filter: Filter): Where | null {
  if (filter.kind === "is" && filter.values.length === 1) return { col: filter.col, is: filter.not ? "≠" : "=", value: filter.values[0] };
  if (filter.kind === "number") return { col: filter.col, is: filter.op, value: toFixed(filter.value, places(filter.value) ?? 6, false) };
  if (filter.kind === "date" && filter.op === "=" && /^\d{4}$/.test(filter.text)) return { col: filter.col, is: "year", value: filter.text };
  return null;
}

function fromPlan(plan: Plan): Asked | null {
  const filters = plan.kind === "share" ? [...plan.filters, ...plan.part] : plan.kind === "gap" ? [] : plan.filters;
  const where = filters.map(toWhere);
  if (where.some((one) => one === null)) return null;
  const base = { where: where as Where[], by: null, then: null };
  const list = (...cols: (number | null)[]) => cols.filter((col): col is number => col !== null);
  switch (plan.kind) {
    case "aggregate": {
      const then = plan.then === "most" ? "max" : plan.then === "least" ? "min" : plan.then === "sum" ? null : plan.then;
      return { ...base, shape: plan.op, cols: list(plan.col), by: plan.group && !plan.group.part ? plan.group.col : null, then };
    }
    case "share": return { ...base, shape: "share", cols: list(plan.col), by: plan.group?.col ?? null };
    case "ratio": return { ...base, shape: "ratio", cols: [plan.top, plan.bottom], by: plan.group?.col ?? null };
    case "difference": return { ...base, shape: "difference", cols: [plan.col, plan.other] };
    case "gap": return { ...base, shape: "difference", cols: list(plan.col), by: plan.a.col };
    case "range": return { ...base, shape: "range", cols: [plan.col] };
    case "pick": return { ...base, shape: plan.most ? "max" : "min", cols: [plan.col] };
    case "lookup": return { ...base, shape: "cell", cols: [plan.col] };
  }
}

export function readAsked(sheet: Sheet, question: string): Asked[] {
  if (!question.trim() || question.length > 400) return [];
  const parsed = parse(question, sheet);
  if (parsed.kind !== "plans" || parsed.plans.length > 8) return [];
  return parsed.plans.map(fromPlan).filter((asked): asked is Asked => asked !== null);
}

const EDGE: Partial<Record<Where["is"], Where["is"]>> = { ">": "≥", "≥": ">", "<": "≤", "≤": "<" };
const FLIP: Partial<Record<Where["is"], Where["is"]>> = { ">": "≤", "≥": "<", "<": "≥", "≤": ">", "=": "≠", "≠": "=" };

/** The condition with one comparison nudged or turned round. */
export const slips = (where: Where[]): Where[][] => where.flatMap((one, at) =>
  [EDGE[one.is], FLIP[one.is]].filter((is) => is !== undefined).map((is) => where.map((other, k) => (k === at ? { ...other, is } : other))));
