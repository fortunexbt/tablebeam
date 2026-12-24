/** What a question means, in a form the engine can run and the page can restate. */

import type { DatePart } from "./dates.ts";
import type { Ratio } from "./exact.ts";

export type Operation = "count" | "distinct" | "sum" | "mean" | "median" | "min" | "max";
export type Comparison = "=" | "≠" | ">" | "≥" | "<" | "≤";

export type Filter =
  /** The cell is one of these texts, ignoring case, accents and spacing. */
  | { kind: "is"; col: number; values: string[]; not: boolean }
  | { kind: "number"; col: number; op: Comparison; value: Ratio; text: string }
  | { kind: "date"; col: number; op: Comparison; from: number; to: number; text: string }
  | { kind: "columns"; col: number; op: Comparison; other: number }
  | { kind: "contains"; col: number; text: string }
  | { kind: "missing"; col: number; not: boolean }
  | { kind: "unit"; col: number; unit: string };

export type Then = "most" | "least" | "sum" | "mean" | "median";

export interface Group { col: number; part: DatePart | null }

export interface Options {
  /** Keep rows that summarise other rows. */
  totals: "leave out" | "include";
  /** Go ahead without the cells that hold digits but no single number. */
  unreadable: "refuse" | "leave out";
}

interface Common { filters: Filter[]; options: Options }

export type Plan = Common & (
  | { kind: "aggregate"; op: Operation; col: number | null; group: Group | null;
      /** A second step over the groups. "most" and "least" name the group; the rest reduce the groups to one number. */
      then: Then | null }
  /** The part of a total (or of a row count) that also meets `part`. */
  | { kind: "share"; col: number | null; part: Filter[]; group: Group | null }
  | { kind: "ratio"; top: number; bottom: number; group: Group | null }
  | { kind: "difference"; col: number; other: number }
  /** The same column added up over two sets of rows, and one taken from the other. */
  | { kind: "gap"; col: number | null; a: Filter; b: Filter }
  | { kind: "range"; col: number }
  /** The rows with the largest or smallest value, named by another column. */
  | { kind: "pick"; show: number; col: number; most: boolean; count: number }
  | { kind: "lookup"; col: number }
);

export const DEFAULTS: Options = { totals: "leave out", unreadable: "refuse" };

const stable = (value: unknown): unknown =>
  typeof value === "bigint" ? value.toString()
    : Array.isArray(value) ? value.map(stable)
      : value && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== "text" || !("op" in value)).sort().map(([k, v]) => [k, stable(v)]))
        : value;

/** Two plans with the same key do the same thing. */
export function planKey(plan: Plan): string {
  const filters = [...plan.filters].map((filter) => JSON.stringify(stable(filter))).sort();
  return JSON.stringify(stable({ ...plan, filters }));
}
