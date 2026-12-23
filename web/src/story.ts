/** Turns a claim, an exact answer and a search report into what the page says and lights. */

import type { PageAnswer, PageExplanation, PageReport } from "./protocol.ts";
import { DARK, SUN, WARM } from "./grid.ts";

type Cells = [number, number][];
export interface Light { warm: Cells; sun: Cells }

export interface Other { text: string; label: string; light: Light }
/** With a question, choosing it asks that. Without one it only moves the light. */
export interface Offer { label: string; value: string; question: string; light: Light | null }

export interface Story {
  /** One or two sentences: what the number is consistent with. */
  finding: string;
  /** What else is worth knowing, a sentence each. */
  details: string[];
  light: Light;
  /** The second number: what the table gives without the slip. */
  other: Other | null;
  /** How surprising the match is, in words. */
  odds: string;
  /** Readings to choose from, when the question has several. */
  offers: Offer[];
  /** "wrong" and "unsure" are lit warm, "right" in sun. */
  tone: "wrong" | "right" | "unsure" | "none";
  /** What the big number shows, and whose it is, when the table is answering. */
  figure: string;
  whose: string;
}

const GROUPS = 4;
const NONE: Light = { warm: [], sun: [] };
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** The sentences a second number on the page already says are left out here. */
const short = (text: string) => text.replace(/ Unrounded, that is [^ ]+\.(?= |$)/, "").replace(/ Without the slip it comes to .+$/, "");
const minus = (cells: Cells, away: Cells): Cells => { const gone = new Set(away.map(([row, col]) => `${row},${col}`)); return cells.filter(([row, col]) => !gone.has(`${row},${col}`)); };

export function answerLight(answer: Extract<PageAnswer, { kind: "answer" }>): Light {
  const { rows, used, chose } = answer.beam;
  const cols = used.length ? used : chose.length ? chose : [];
  return { warm: [], sun: rows.flatMap((row): Cells => cols.map((col) => [row, col])) };
}

export function odds(chance: number): string {
  if (chance < 0.0001) return "Fewer than 1 number in 10,000 of this size would match something this simple by luck.";
  if (chance >= 0.95) return "Nearly any number of this size would match something this simple by luck.";
  if (chance >= 0.4) return `About ${Math.round(chance * 10)} numbers in 10 of this size would match something this simple by luck.`;
  const n = 1 / chance;
  return `About 1 number in ${(n < 20 ? Math.round(n) : Number(n.toPrecision(2))).toLocaleString("en-US")} of this size would match something this simple by luck.`;
}

function refusalOffers(answer: PageAnswer): Offer[] {
  if (answer.kind !== "refusal") return [];
  return answer.choices.map(({ label, question, answer: found }) => ({
    label, question, value: found ? found.name ?? found.text : "",
    light: found ? { warm: [], sun: found.beam.rows.flatMap((row): Cells => (found.beam.used.length ? found.beam.used : found.beam.chose).map((col) => [row, col])) } : null,
  }));
}

/** The page with no claim on it: a question and its exact answer. */
export function tellAnswer(answer: PageAnswer): Story {
  if (answer.kind === "refusal") {
    return {
      finding: answer.reason, details: [], other: null, odds: "", offers: refusalOffers(answer), tone: "none", figure: "", whose: "No answer to that",
      light: { warm: answer.cells.col === null ? [] : answer.cells.rows.map((row) => [row, answer.cells.col!]), sun: [] },
    };
  }
  const { beam, left, notes, decides, naive, reading, figure } = answer;
  const details = [...left.map((item) => item.text), ...notes.map((note) => note.text)];
  if (decides) details.push(decides.text);
  if (!figure.complete) details.push(`Exactly, that is ${figure.exact}.`);
  if (answer.parts.length && !figure.ratio) {
    const [first] = answer.parts, own = (part: typeof first): Light => ({ warm: [], sun: part.beam.rows.flatMap((row): Cells => (beam.used.length ? beam.used : beam.chose).map((col) => [row, col])) });
    return {
      finding: `${reading}, from ${count(beam.rows.length, "row")}.`, details, light: own(first), other: null, odds: "", tone: "right",
      figure: first.figure.ratio ? first.figure.text : first.label, whose: first.figure.ratio ? `${first.label}, 1 of ${count(answer.partCount, "group")}` : `1 of ${answer.partCount.toLocaleString("en-US")}`,
      offers: answer.parts.slice(1, 1 + GROUPS).map((part) => ({ label: part.label, value: part.figure.text, question: "", light: own(part) })),
    };
  }
  const totals = left.filter((item) => item.kind === "total").flatMap((item) => item.rows), whole = answerLight(answer);
  return {
    finding: `${reading}, from ${count(beam.rows.length, "row")}.`, details, light: whole, odds: "", offers: [], tone: "right", figure: answer.name ?? figure.text, whose: answer.name ? `The table says, with ${figure.text}` : "The table says",
    other: naive && totals.length
      ? { text: naive, label: `with ${count(totals.length, "total row")} counted as data`, light: { warm: totals.flatMap((row): Cells => beam.used.map((col) => [row, col])), sun: whole.sun } } : null,
  };
}

export function tellClaim(claimed: string[], answer: PageAnswer | null, report: PageReport, pick = 0): Story {
  const base: Story = { finding: "", details: [], light: NONE, other: null, odds: "", figure: claimed[0], whose: "", offers: refusalOffers(answer ?? ({ kind: "answer" } as PageAnswer)).filter((offer) => offer.value), tone: "unsure" };
  const exact = answer?.kind === "answer" ? answer : null;
  const right: Other | null = exact ? { text: exact.name ?? exact.figure.text, label: "is what the table says", light: answerLight(exact) } : null;
  const chosen: PageExplanation | undefined = report.explanations[pick];
  if (!chosen) return { ...base, finding: report.reason ?? "Nothing I tried gives this number.", details: exact?.decides ? [exact.decides.text] : [], other: right };

  const light: Light = { warm: chosen.blame, sun: minus(chosen.cells, chosen.blame) };
  const story: Story = { ...base, finding: short(chosen.text), light, odds: odds(chosen.chance), tone: "wrong" };
  if (report.reason && pick === 0) {
    story.finding = report.reason;
    story.details = [`The simplest match: ${short(chosen.text).replace(/^./, (letter) => letter.toLowerCase())}`];
    story.odds = "";
    story.tone = "unsure";
    story.other = right;
    return story;
  }
  if (chosen.kind === "mistake") {
    if (!light.warm.length) story.light = { warm: chosen.cells, sun: [] };
    const fixed = minus(chosen.cells, chosen.blame);
    if (exact) story.other = right;
    else if (chosen.corrected) story.other = { text: chosen.corrected, label: "without the slip", light: { warm: [], sun: chosen.mistake?.includes("total_row") || chosen.mistake?.includes("heading") ? fixed : [...chosen.cells, ...chosen.excluded.filter(([row]) => chosen.blame.some(([other]) => other === row))] } };
    return story;
  }
  // The arithmetic is what was asked for. A handful of cells may still carry the whole answer.
  const decides = exact?.decides;
  if (decides?.without && claimed.length === 1) {
    const col = exact!.beam.used[0], far = decides.rows.map((row): [number, number] => [row, col]), rest = minus(chosen.cells, far);
    const [first] = decides.text.split(/ Without (?:it|them) the /);
    return { ...story, finding: `${short(chosen.text)} ${first}`, light: { warm: far, sun: [] }, other: { text: decides.without, label: `without ${decides.rows.length === 1 ? "that cell" : `those ${decides.rows.length} cells`}`, light: { warm: [], sun: rest } } };
  }
  return { ...story, light: { warm: [], sun: chosen.cells }, tone: exact ? "right" : "wrong", details: exact ? exact.left.map((item) => item.text) : [] };
}

/** One byte per cell, so the table can look up its light while scrolling. */
export function marks({ warm, sun }: Light, rows: number, cols: number): Uint8Array {
  const found = new Uint8Array(rows * cols);
  for (const [row, col] of sun) found[row * cols + col] = SUN;
  for (const [row, col] of warm) found[row * cols + col] = WARM;
  return found;
}

/** Folds the table so rows worth seeing are together: every lit row with the one above it, up to a limit.
 * Null when folding would hide little or nothing. */
export function fold(lit: Uint8Array, rows: number, cols: number): number[] | null {
  const rank = new Uint8Array(rows);
  let warm = 0, any = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) rank[row] = Math.max(rank[row], lit[row * cols + col]);
    if (rank[row] === WARM) warm++;
    if (rank[row] !== DARK) any++;
  }
  const want = warm ? WARM : SUN, found = warm || any;
  if (!found || rows < 24 || found > rows * 0.6) return null;
  const order: number[] = [];
  for (let row = 0; row < rows; row++) if (rank[row] >= want || (row + 1 < rows && rank[row + 1] >= want)) order.push(row);
  return order;
}

/** Numbers in a pasted answer, with the ones that are probably dates or list markers left unticked. */
export function numbersIn(text: string, question = ""): { text: string; at: number; likely: boolean }[] {
  const found: { text: string; at: number; likely: boolean }[] = [];
  for (const match of text.matchAll(/(?<![\p{L}\d.,])[-−]?[$£€¥₹]?\d[\d,]*(?:\.\d+)?(?:\s?(?:%|percent\b|thousand\b|million\b|billion\b|trillion\b|bn\b))?(?![\p{L}\d])/gu)) {
    const said = match[0].replace(/,$/, ""), digits = said.replace(/\D/g, "");
    const marker = /(^|\n)\s*$/.test(text.slice(0, match.index)) && /^[.)]\s/.test(text.slice(match.index + match[0].length));
    const year = /^(1[89]|20)\d{2}$/.test(said);
    if (!found.some((item) => item.text === said)) found.push({ text: said, at: match.index, likely: !marker && !year && digits.length > 1 && !question.includes(said) });
  }
  return found.slice(0, 24);
}
