import { parseCsv, Sheet, ask, type Answer, type Refusal } from "../engine/index.ts";

export const sheet = (csv: string) => new Sheet(parseCsv(csv));

export function answer(target: Sheet | string, question: string): Answer {
  const result = ask(typeof target === "string" ? sheet(target) : target, question);
  if (result.kind !== "answer") throw new Error(`${question}: ${result.reason}`);
  return result;
}

export function refusal(target: Sheet | string, question: string): Refusal {
  const result = ask(typeof target === "string" ? sheet(target) : target, question);
  if (result.kind !== "refusal") throw new Error(`${question} was answered with ${result.figure.text}`);
  return result;
}

/** Rows counted from 1, as the page prints them. */
export const lit = (result: Answer) => result.beam.rows.map((row) => row + 1);

/** Small, repeatable random numbers, so a failing case can be run again. */
export function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
