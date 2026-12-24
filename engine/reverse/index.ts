/** Works backwards from a number to the calculations over a table that give it. */

import { tableFrom } from "../csv.ts";
import { group, show } from "../exact.ts";
import { Sheet } from "../sheet.ts";
import { readAsked, type Asked, type Shape } from "./asked.ts";
import { fits, readClaim, type Claim } from "./claim.ts";
import { figureText, sentence } from "./describe.ts";
import { explainTogether } from "./joint.ts";
import { Ledger, type Hit } from "./ledger.ts";
import { ALL_ROWS, type Aggregate, type Mistake, type Program, type Rows, type Step } from "./program.ts";
import { run, type CellAt, type Result } from "./run.ts";
import { Search } from "./search.ts";

export interface Finding {
  program: Program;
  /** One plain sentence. It says what the number is consistent with, never what somebody did. */
  text: string;
  /** Exact: a decimal, a fraction, or the cell text. */
  value: string;
  cells: CellAt[];
  excluded: CellAt[];
  /** The cells that separate this from the calculation without the slip. */
  blame: CellAt[];
  /** What the calculation gives without the slip. */
  corrected: string | null;
}

export interface Explanation extends Finding {
  /** "correct" if nothing went wrong and it is what the question asks, as far as the question could be read. */
  kind: "correct" | "mistake" | "other_reading";
  /** Names from the catalogue in program.ts, joined with "+". */
  mistake: string | null;
  /** Description length in bits. */
  complexity: number;
  /** Chance that a number of this size with nothing behind it would match a program this simple. */
  chance: number;
  /** One finding for each claimed number, when several were given. The fields above repeat the first. */
  parts?: (Finding & { claimed: string })[];
}

export interface SearchReport {
  explanations: Explanation[];
  searched: number;
  /** Every program in the catalogue's reach was tried. */
  exhausted: boolean;
  /** Set when the honest answer is "can't tell", and says why. */
  reason?: string;
}

export interface Request {
  table: { columns: string[]; rows: string[][] };
  claimed: string | string[];
  question?: string;
  budgetMs: number;
}

/** Above this chance, an explanation is offered as one of many and not as the answer. */
export const CANNOT_TELL = 0.1;
const SHOWN = 8;

export const toSheet = ({ columns, rows }: Request["table"]) => new Sheet(tableFrom(columns, rows));

/** The same calculation with every slip undone, or null if it had none. */
function undo(program: Program, asked: Asked[]): Step | null {
  if (!program.mistakes.length) return null;
  const only = asked.length === 1 ? asked[0] : null;
  const clean = (rows: Rows): Rows => ({ ...ALL_ROWS, where: program.mistakes.some((one) => one === "ignored_filter" || one === "boundary") && only ? only.where : rows.where });
  const fix = (step: Aggregate): Aggregate => ({
    ...step, op: step.op === "join" ? "sum" : step.op === "filled" && program.mistakes.includes("kept_repeats") ? "distinct" : step.op, blanks: "skip",
    read: step.read === "year" || step.read === "first" ? step.read : "value", rows: clean(step.rows),
  });
  const { step } = program;
  switch (step.kind) {
    case "aggregate": return fix(step);
    case "cell": return null;
    case "combine": return { ...step, left: step.left.kind === "aggregate" ? fix(step.left) : step.left, right: step.right.kind === "aggregate" ? fix(step.right) : step.right };
    case "grouped": return program.mistakes.includes("average_of_averages") ? fix(step.inner) : { ...step, inner: fix(step.inner) };
    case "row_ratios": {
      const total = (col: number): Aggregate => ({ kind: "aggregate", op: "sum", col, read: "value", blanks: "skip", rows: clean(step.rows) });
      return { kind: "combine", how: step.percent ? "percent" : "ratio", left: total(step.top), right: total(step.bottom) };
    }
  }
}

function shapeOf(step: Step): { shape: Shape; cols: number[]; rows: Rows | null; by: number | null } {
  switch (step.kind) {
    case "aggregate": return { shape: step.op, cols: step.col === null ? [] : [step.col], rows: step.rows, by: null };
    case "cell": return { shape: "cell", cols: [step.col], rows: null, by: null };
    case "grouped": return { shape: step.inner.op, cols: step.inner.col === null ? [] : [step.inner.col], rows: step.inner.rows, by: step.by };
    case "row_ratios": return { shape: "ratio", cols: [step.top, step.bottom], rows: step.rows, by: null };
    case "combine": {
      const [left, right] = [step.left, step.right].map((side) => side.col), same = left === right;
      const cols = [...new Set([left, right])].filter((col): col is number => col !== null);
      return { shape: step.how === "difference" || step.how === "change" ? "difference" : same ? "share" : "ratio", cols, rows: step.left.kind === "aggregate" ? step.left.rows : null, by: null };
    }
  }
}

/** Ways a program departs from what was asked, against the reading it is closest to. */
function departures({ step, mistakes }: Program, asked: Asked[]): Mistake[] {
  const { shape, cols, rows, by } = shapeOf(step);
  const against = asked.map((one) => {
    const found: Mistake[] = [];
    const undone = mistakes.includes("joined_text") ? "sum" : mistakes.includes("kept_repeats") ? "distinct" : shape;
    if (one.shape !== undone && !(one.shape === "cell" && ["sum", "max", "min", "mean"].includes(undone))) found.push("wrong_operation");
    if (one.cols.length && cols.length && one.cols.join() !== cols.join()) found.push("wrong_column");
    if (rows && !mistakes.includes("ignored_filter") && !mistakes.includes("boundary")) {
      const key = (where: Rows["where"]) => where.filter(({ col }) => col !== one.by).map((each) => JSON.stringify(each)).sort().join();
      if (key(rows.where) !== key(one.where) || (by !== null && by !== one.by && !mistakes.includes("average_of_averages"))) found.push("wrong_filter");
    }
    return found;
  });
  return against.reduce((least, next) => (next.length < least.length ? next : least));
}

class Reporter {
  readonly sheet: Sheet;
  readonly asked: Asked[];
  private readonly question: boolean;
  private readonly checked = new Map<Hit, { finding: Finding; result: Result; program: Program } | null>();

  constructor(sheet: Sheet, asked: Asked[], question: boolean) { this.sheet = sheet; this.asked = asked; this.question = question; }

  /** Repeats the calculation exactly. Null if doubles had led the search astray. */
  verify(hit: Hit, claim: Claim, claimed: string): { finding: Finding; result: Result; program: Program } | null {
    const known = this.checked.get(hit);
    if (known !== undefined) return known;
    const made = this.build(hit, claim, claimed);
    this.checked.set(hit, made);
    return made;
  }

  private build(hit: Hit, claim: Claim, claimed: string) {
    let program = hit.make();
    const result = run(this.sheet, program);
    const spelled = result.text !== null && (claim.open ? result.text.startsWith(claim.text) : result.text.replace(/\s+/g, " ").trim() === claim.text);
    let rounded: string | null = null;
    if (!spelled) {
      if (!result.value) return null;
      const fit = fits(claim, result.value);
      if (!fit || (fit === "cut") !== (program.ending === "cut")) return null;
      if (fit === "float") program = { ...program, ending: "float", mistakes: [...program.mistakes, "float_precision"] };
      if (fit !== "exact") rounded = show(result.value).exact;
    }
    const extra = this.asked.length ? departures(program, this.asked) : [];
    const mended = undo(program, this.asked), intended = mended ? run(this.sheet, { version: 1, step: mended, mistakes: [] }) : null;
    const { cells, excluded } = result;
    const key = ([row, col]: CellAt) => row * this.sheet.table.cols + col;
    const used = new Set(cells.map(key)), should = new Set(intended?.cells.map(key));
    let blame = intended ? [...cells.filter((cell) => !should.has(key(cell))), ...intended.cells.filter((cell) => !used.has(key(cell)))] : [];
    // The right cells, read wrongly.
    if (intended && !blame.length) blame = cells.filter(([row, col]) => !/^\s*-?\d+(\.\d+)?\s*$/.test(this.sheet.table.raw(row, col)));
    const corrected = intended?.value ? figureText(this.sheet, intended.value, mended!) : null;
    const whole = { ...program, mistakes: [...program.mistakes, ...extra] };
    const changed = blame.map(([row]) => row);
    const finding: Finding = {
      program: whole, text: sentence(this.sheet, claimed, whole, changed, program.mistakes.length ? corrected : null, rounded && rounded.length < 30 ? rounded : null),
      value: result.text !== null && !result.value ? result.text : result.value ? show(result.value, false).exact : result.text!, cells, excluded, blame, corrected,
    };
    return { finding, result, program: whole };
  }

  kind(programs: Program[]): Explanation["kind"] {
    if (programs.some(({ mistakes }) => mistakes.length)) {
      // With several readings open, answering a different one isn't yet a mistake.
      return this.asked.length > 1 && programs.every(({ mistakes }) => mistakes.every((one) => one.startsWith("wrong_"))) ? "other_reading" : "mistake";
    }
    return this.question && this.asked.length !== 1 ? "other_reading" : "correct";
  }
}

const odds = (chance: number) => (chance >= 0.95 ? "Nearly every number" : chance >= 0.45 ? `About ${Math.round(chance * 10)} in 10 numbers` : `About 1 in ${Math.round(1 / chance)} numbers`);

/** Reports after every stage of the search, each one at least as good as the last. */
export function* explainStream(request: Omit<Request, "table"> & { sheet: Sheet }): Generator<SearchReport, SearchReport> {
  const { sheet, question = "", budgetMs } = request, started = performance.now();
  const given = (Array.isArray(request.claimed) ? request.claimed : [request.claimed]).map(String);
  const several = Array.isArray(request.claimed) && given.length > 1;
  if (!given.length || given.some((text) => !text.trim())) return { explanations: [], searched: 0, exhausted: true, reason: "There is no number to explain." };
  if (given.length > 24) return { explanations: [], searched: 0, exhausted: true, reason: "Give at most 24 numbers at a time." };
  const claims = given.map(readClaim), ledgers = claims.map((claim) => new Ledger(claim, several));
  const asked = readAsked(sheet, question);
  const search = new Search(sheet, ledgers, asked, started + budgetMs), reporter = new Reporter(sheet, asked, !!question.trim());
  const report = () => (several ? together(reporter, search, given) : alone(reporter, search, given[0]));
  const stages = search.stages();
  while (!stages.next().done) if (!search.done) yield report();
  return report();
}

function alone(reporter: Reporter, search: Search, claimed: string): SearchReport {
  const [ledger] = search.ledgers, { claim } = ledger, explanations: Explanation[] = [], seen = new Set<string>();
  const texts = new Map<number, Set<string>>();
  let cellsShown = 0;
  for (const hit of [...ledger.hits].sort((a, b) => a.cost - b.cost)) {
    if (explanations.length === SHOWN) break;
    const checked = reporter.verify(hit, claim, claimed);
    if (!checked) continue;
    const { finding, program, result } = checked, { step } = program;
    // Two programs that take the same figure from the same cells are one explanation.
    const same = `${finding.value}|${step.kind === "combine" ? step.how : ""}|${result.cells.length}|${result.cells.reduce((hash, [row, col]) => (hash * 31 + row * 1009 + col) | 0, 7)}`;
    if (seen.has(same) || (step.kind === "cell" && ++cellsShown > 2)) continue;
    seen.add(same);
    let chance: number;
    if (program.mistakes.includes("joined_text")) chance = 10 ** -Math.min(claim.text.length, 12);
    else if (claim.value) chance = ledger.chance(hit.cost);
    else {
      const col = result.cells[0]?.[1] ?? 0;
      if (!texts.has(col)) texts.set(col, new Set(Array.from({ length: reporter.sheet.table.rows }, (_, row) => reporter.sheet.table.raw(row, col).replace(/\s+/g, " ").trim()).filter(Boolean)));
      chance = ledger.chanceText(hit.cost, texts.get(col)!);
    }
    explanations.push({ ...finding, kind: reporter.kind([program]), mistake: program.mistakes.join("+") || null, complexity: hit.cost, chance });
  }
  const report: SearchReport = { explanations, searched: search.searched, exhausted: search.done };
  const best = explanations[0];
  if (!best) report.reason = `None of the ${group(String(search.searched))} calculations I tried gives ${claimed.trim()}.`;
  else if (best.chance > CANNOT_TELL) report.reason = `Can't tell. ${odds(best.chance)} of this size would match something this simple by luck. Another number from the same answer would help.`;
  return report;
}

function together(reporter: Reporter, search: Search, given: string[]): SearchReport {
  const explanations: Explanation[] = [];
  for (const joint of explainTogether(search.ledgers, SHOWN * 2)) {
    if (explanations.length === SHOWN) break;
    const checked = joint.hits.map((hit, at) => reporter.verify(hit, search.ledgers[at].claim, given[at]));
    if (checked.some((one) => one === null)) continue;
    const parts = checked.map((one, at) => ({ ...one!.finding, claimed: given[at] }));
    const mistakes = [...new Set(parts.flatMap(({ program }) => program.mistakes))];
    const fresh = (pick: (part: Finding) => CellAt[]) => [...new Map(parts.flatMap(pick).map((cell) => [cell.join(), cell])).values()];
    const cells = fresh((part) => part.cells), used = new Set(cells.map((cell) => cell.join()));
    const affected = parts.filter(({ program }) => program.mistakes.length);
    explanations.push({
      ...parts[0], cells, excluded: fresh((part) => part.excluded).filter((cell) => !used.has(cell.join())), blame: fresh((part) => part.blame),
      text: !mistakes.length ? `All ${parts.length} numbers are consistent with calculations that hold up. ${parts[0].text}`
        : `All ${parts.length} numbers are consistent with one slip${affected.length < parts.length ? `, which changes ${affected.length} of them` : ""}. ${affected[0].text}`,
      kind: reporter.kind(parts.map(({ program }) => program)), mistake: mistakes.join("+") || null, complexity: joint.cost, chance: joint.chance, parts,
    });
  }
  const report: SearchReport = { explanations, searched: search.searched, exhausted: search.done };
  if (!explanations.length) report.reason = "No single slip explains all of these numbers. Try them one at a time.";
  else if (explanations[0].chance > CANNOT_TELL) report.reason = `Can't tell. ${odds(explanations[0].chance)} of these sizes would match something this simple by luck.`;
  return report;
}

export function explainSheet(request: Omit<Request, "table"> & { sheet: Sheet }): SearchReport {
  const stream = explainStream(request);
  for (;;) { const step = stream.next(); if (step.done) return step.value; }
}

export function explain({ table, ...request }: Request): SearchReport {
  const started = performance.now(), sheet = toSheet(table);
  return explainSheet({ ...request, sheet, budgetMs: Math.max(request.budgetMs - (performance.now() - started), 1) });
}

export { run } from "./run.ts";
export { MISTAKES, type Mistake, type Program, type Step } from "./program.ts";
