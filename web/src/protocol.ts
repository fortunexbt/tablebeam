/** What the page and its worker say to each other. */

import type { Answer, Beam, Buffers, Figure, Refusal } from "../../engine/index.ts";
import type { Explanation, SearchReport } from "../../engine/reverse/index.ts";

export interface ColumnInfo {
  name: string;
  /** The name as a question can use it. */
  say: string;
  type: "number" | "date" | "text" | "empty";
  /** Worth adding up: a quantity, not a year, a code or a place. */
  adds: boolean;
  /** Most digits after the point in any cell, so the points line up. */
  places: number;
  /** Characters the column needs. */
  width: number;
}
export interface TableInfo { rows: number; columns: ColumnInfo[]; summaries: number[] }

export type Ask =
  | { id: number; do: "open"; bytes: ArrayBuffer }
  | { id: number; do: "ask"; question: string }
  | { id: number; do: "explain"; claimed: string[]; question: string; budget: number }
  | { id: number; do: "receipt"; question: string }
  | { id: number; do: "measure"; col: number; from: number; to: number };

export interface Measure { sum: string; mean: string; count: number; summaries: number[] }
export interface Told {
  open: { buffers: Buffers; info: TableInfo };
  ask: PageAnswer;
  explain: PageReport;
  receipt: { json: string | null; note: string };
  measure: Measure | null;
}
export type Reply =
  | { id: number; ok: true; value: unknown; more?: boolean }
  | { id: number; ok: false; error: string };

/** The parts of an answer the page shows, without the plan and its big integers. */
export type PageAnswer =
  | (Pick<Answer, "kind" | "question" | "reading" | "name" | "partCount" | "left" | "notes" | "working" | "naive" | "decides" | "beam"> & { figure: Figure; parts: { label: string; figure: Figure; beam: Beam }[] })
  | Refusal;
export type PageExplanation = Pick<Explanation, "text" | "kind" | "mistake" | "value" | "cells" | "blame" | "corrected" | "chance" | "excluded"> & { parts?: { claimed: string; text: string; cells: [number, number][]; blame: [number, number][]; corrected: string | null }[] };
export interface PageReport { explanations: PageExplanation[]; searched: number; exhausted: boolean; reason?: string; ms: number }

const MOST = 120;
export function forPage(result: Answer | Refusal): PageAnswer {
  if (result.kind === "refusal") return result;
  const { kind, question, reading, name, partCount, left, notes, working, naive, decides, beam, figure, parts } = result;
  return { kind, question, reading, name, partCount, left, notes, working, naive, decides, beam, figure, parts: parts.slice(0, MOST) };
}
export function reportForPage(report: SearchReport, ms: number): PageReport {
  return {
    searched: report.searched, exhausted: report.exhausted, reason: report.reason, ms,
    explanations: report.explanations.map(({ text, kind, mistake, value, cells, blame, corrected, chance, excluded, parts }) => ({
      text, kind, mistake, value, cells, blame, corrected, chance, excluded,
      ...(parts ? { parts: parts.map((part) => ({ claimed: part.claimed, text: part.text, cells: part.cells, blame: part.blame, corrected: part.corrected })) } : {}),
    })),
  };
}
