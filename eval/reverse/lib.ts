import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readTable } from "../../engine/index.ts";
import type { Request, SearchReport } from "../../engine/reverse/index.ts";

export interface Case {
  id: string; set: "wtq" | "numeric" | "grouped"; table: string; split: "dev" | "test"; question: string; op: string; col: number | null;
  group: [number, string] | null; truth: string; engine: string; claimed: string; text: boolean; cause: string[];
}
export const here = fileURLToPath(new URL(".", import.meta.url));
export const cases: { wrong: Case[]; right: Case[]; unlabelled: Case[]; skipped: Case[] } = JSON.parse(readFileSync(`${here}cases.json`, "utf8"));

const tables = new Map<string, Request["table"]>();
export function tableOf(file: string): Request["table"] {
  let known = tables.get(file);
  if (!known) {
    const table = readTable(readFileSync(`${here}../inputs/${file}`));
    known = { columns: table.headers, rows: Array.from({ length: table.rows }, (_, row) => table.headers.map((_, col) => table.raw(row, col))) };
    tables.set(file, known);
  }
  return known;
}

const PLAIN: Record<string, string> = { sum: "Total", mean: "Average", median: "Median", min: "Minimum", max: "Maximum" };
/** The documented wording for the same calculation. The column goes by number, so a header can't be misread. */
export const plainly = (item: Case) => {
  const { columns } = tableOf(item.table), where = item.group ? ` where column ${item.group[0] + 1} is "${item.group[1]}"` : "";
  void columns;
  return item.op === "count" ? "How many rows are there" : `${PLAIN[item.op]} column ${item.col! + 1}${where}`;
};

export function wilson(hits: number, n: number): [number, number] {
  if (!n) return [0, 1];
  const z = 1.959963984540054, p = hits / n, scale = 1 + (z * z) / n;
  const middle = (p + (z * z) / (2 * n)) / scale, half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / scale;
  return [Math.max(0, middle - half), Math.min(1, middle + half)];
}
export const rate = (hits: number, n: number) => { const [low, high] = wilson(hits, n); return `${hits}/${n} = ${((100 * hits) / Math.max(n, 1)).toFixed(1)}% (${(100 * low).toFixed(1)} to ${(100 * high).toFixed(1)})`; };
export const quantile = (list: number[], at: number) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(at * list.length))] ?? NaN;

/** Names the search uses for departures from the question. They describe the calculation and aren't causes. */
export const slipsOf = (mistake: string | null) => (mistake ?? "").split("+").filter((one) => one && !one.startsWith("wrong_"));

/** Right only if the operation, the column and the whole set of slips are the labelled ones. */
export function isCause(item: Case, explanation: SearchReport["explanations"][number]): boolean {
  const { step } = explanation.program;
  if (step.kind !== "aggregate") return false;
  const op = step.op === "join" ? "sum" : step.op;
  if (op !== item.op || (item.op !== "count" && step.col !== item.col)) return false;
  const where = step.rows.where;
  if (item.group ? where.length !== 1 || where[0].col !== item.group[0] : where.length) return false;
  return slipsOf(explanation.mistake).sort().join() === [...item.cause].sort().join();
}

/** A small seeded generator, so every run draws the same numbers. */
export function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
