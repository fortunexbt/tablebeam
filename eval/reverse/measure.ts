/** Scores the reverse search. It never sees a label: it gets the table, the claimed number and at most the question.
 *
 *     node eval/reverse/measure.ts dev [wtq numeric grouped right decoys injected joint speed gbdi] [--write] [-v]
 *     node eval/reverse/measure.ts test gbdi --gbdi=<folder made by gbdi.py> --write
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { CANNOT_TELL as CANNOT, explain, explainSheet, explainStream, toSheet, type Explanation, type SearchReport } from "../../engine/reverse/index.ts";
import { readAsked } from "../../engine/reverse/asked.ts";
import { readClaim } from "../../engine/reverse/claim.ts";
import { Ledger } from "../../engine/reverse/ledger.ts";
import { Search } from "../../engine/reverse/search.ts";
import { decoysOf, hash, typosOf } from "./decoys.ts";
import { cases, here, isCause, plainly, quantile, rate, slipsOf, tableOf, wilson, type Case } from "./lib.ts";

interface Injected { id: string; table: string; split: string; question: string; op: string; col: number; detail: Record<string, unknown>; truth: string; claimed: string; cause: string }
interface Joint { id: string; table: string; split: string; cause: string; detail: Record<string, unknown>; figures: { op: string; col: number; truth: string; claimed: string }[] }

const [split, ...flags] = process.argv.slice(2), verbose = flags.includes("-v"), wanted = flags.filter((flag) => !flag.startsWith("-"));
if (split !== "dev" && split !== "test") throw new Error("Name a split: dev or test.");
const say = (text: string) => process.stdout.write(`${text}\n`);
// No limit: a search cut short by a busy machine would score the machine. The speed section says how long it takes.
const BUDGET = 3600000;
const cpu = () => { const { user, system } = process.cpuUsage(); return (user + system) / 1000; };
const share = (hits: number, n: number) => ({ hits, n, rate: hits / Math.max(n, 1), interval: wilson(hits, n) });
/** Saved as soon as a section is done, so the parts can run as separate short jobs. */
function section(name: string, run: () => unknown) {
  if (wanted.length && !wanted.includes(name)) return;
  const result = run(), file = `${here}results.json`;
  if (!flags.includes("--write")) return;
  const known = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Record<string, object> : {};
  known[split] = { ...known[split], [name]: result };
  writeFileSync(file, `${JSON.stringify(known, (_, value) => (typeof value === "number" && !Number.isInteger(value) ? Number(value.toPrecision(4)) : value), 1)}\n`);
}

/** The first call compiles the code. Nobody's second question pays for that. */
for (const item of cases.right.slice(0, 40)) explain({ table: tableOf(item.table), claimed: item.truth, budgetMs: BUDGET });

/** The engines often give the same wrong value to the same question. That is one search. */
const answered = new Map<string, { report: SearchReport; cpu: number; wall: number }>();
function search(key: string, request: Parameters<typeof explain>[0]) {
  let known = answered.get(key);
  if (!known) {
    const wall = performance.now(), busy = cpu(), report = explain(request);
    answered.set(key, (known = { report, cpu: cpu() - busy, wall: performance.now() - wall }));
  }
  return known;
}

interface Tally { n: number; top1: number; top3: number; found: number; said: number; saidRight: number; cpu: number[]; wall: number[]; misses: object[] }
const tally = (): Tally => ({ n: 0, top1: 0, top3: 0, found: 0, said: 0, saidRight: 0, cpu: [], wall: [], misses: [] });
function score(into: Tally, id: string, request: Parameters<typeof explain>[0], right: (one: Explanation) => boolean, more: object) {
  const one = search(`${id}|${request.question ?? ""}|${String(request.claimed)}`, request), { report } = one;
  into.cpu.push(one.cpu); into.wall.push(one.wall);
  const at = report.explanations.findIndex(right);
  into.n++;
  if (at === 0) into.top1++;
  if (at >= 0 && at < 3) into.top3++;
  if (at >= 0) into.found++;
  if (!report.reason) { into.said++; if (at === 0) into.saidRight++; }
  if (at !== 0) into.misses.push({ id, ...more, claimed: String(request.claimed).slice(0, 60), rank: at + 1 || null, answered: !report.reason, best: best(report) });
}
const best = (report: SearchReport) => { const [one] = report.explanations; return one ? { text: one.text, mistake: one.mistake, chance: Number(one.chance.toPrecision(3)) } : null; };
const summary = (t: Tally) => ({
  top1: share(t.top1, t.n), top3: share(t.top3, t.n), found: share(t.found, t.n), answered: share(t.said, t.n), rightWhenAnswered: share(t.saidRight, t.said),
  cpuMs: { median: quantile(t.cpu, 0.5), p95: quantile(t.cpu, 0.95), max: Math.max(...t.cpu) }, wallMs: { median: quantile(t.wall, 0.5), p95: quantile(t.wall, 0.95), max: Math.max(...t.wall) }, misses: t.misses,
});
const line = (name: string, t: Tally) => say(`${name.padEnd(34)} top1 ${rate(t.top1, t.n)}  top3 ${rate(t.top3, t.n)}  answered ${rate(t.said, t.n)}  right when answered ${rate(t.saidRight, t.said)}  cpu ${quantile(t.cpu, 0.5).toFixed(1)} / ${quantile(t.cpu, 0.95).toFixed(1)} ms`);
const showMisses = (t: Tally) => { if (verbose) for (const miss of t.misses) say(`    ${JSON.stringify(miss)}`); };

const WORDING = { none: () => "", verbatim: (item: Case) => item.question, documented: plainly };

for (const set of ["wtq", "numeric", "grouped"] as const) {
  const list = cases.wrong.filter((item) => item.split === split && item.set === set);
  if (list.length) section(set, () => Object.fromEntries(Object.entries(WORDING).flatMap(([wording, ask]) => {
    // The questions for these tables were written in the documented wording to begin with.
    if (set !== "wtq" && wording === "verbatim") return [];
    const all = tally(), byCause = new Map<string, Tally>(), apart = new Map<string, boolean>();
    for (const item of list) {
      const cause = item.cause.join("+"), one = byCause.get(cause) ?? tally();
      byCause.set(cause, one);
      const request = { table: tableOf(item.table), claimed: item.claimed, question: ask(item), budgetMs: BUDGET };
      const before = all.misses.length;
      score(all, item.id, request, (explanation) => isCause(item, explanation), { engine: item.engine, op: item.op, truth: item.truth, cause });
      one.n++;
      if (all.misses.length === before) one.top1++;
      apart.set(`${item.id}|${item.claimed}`, all.misses.length === before);
    }
    line(`${set}, ${wording}`, all);
    const distinct = share([...apart.values()].filter(Boolean).length, apart.size);
    say(`    counting each question and wrong value once: ${rate(distinct.hits, distinct.n)}`);
    showMisses(all);
    return [[wording, { ...summary(all), distinctTop1: distinct, byCause: Object.fromEntries([...byCause].map(([cause, t]) => [cause, share(t.top1, t.n)])), tables: new Set(list.map((item) => item.table)).size }]];
  })));
}

/** A right answer as it would be written down: long averages to two places. */
const figure = ({ truth }: Case) => (/\.\d{4}/.test(truth) ? Number(truth.replace("...", "")).toFixed(2) : truth);
section("right", () => Object.fromEntries(Object.entries(WORDING).map(([wording, ask]) => {
  const list = cases.right.filter((item) => item.split === split), accused: object[] = [];
  let correct = 0, unsure = 0;
  for (const item of list) {
    const report = explain({ table: tableOf(item.table), claimed: figure(item), question: ask(item), budgetMs: BUDGET }), [one] = report.explanations;
    if (one && !one.mistake) correct++;
    if (report.reason) unsure++;
    else if (one.mistake) accused.push({ id: item.id, claimed: figure(item), best: best(report) });
  }
  say(`right answers, ${wording}: no slip in the best explanation ${rate(correct, list.length)}  can't tell ${rate(unsure, list.length)}  told of a slip ${rate(accused.length, list.length)}`);
  if (verbose) for (const one of accused) say(`    ${JSON.stringify(one)}`);
  return [wording, { noSlip: share(correct, list.length), cannotTell: share(unsure, list.length), accused: share(accused.length, list.length), list: accused }];
})));

const LEVELS = [0.01, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5, 0.75];
const COSTS = Array.from({ length: 41 }, (_, at) => at / 2);
section("decoys", () => Object.fromEntries((["none", "documented"] as const).map((wording) => {
  const seen = new Set<string>(), said: Record<string, number[]> = { decoys: [], typos: [] }, bins = Array.from({ length: 10 }, () => ({ n: 0, stated: 0, seen: 0 }));
  const curve = COSTS.map(() => ({ stated: 0, seen: 0 }));
  let n = 0, tables = 0, blamed = 0;
  for (const item of [...cases.right, ...cases.wrong]) {
    const key = `${item.table}|${item.op}|${item.col}`;
    if (item.set !== "wtq" || item.split !== split || seen.has(key) || tableOf(item.table).rows.length > 400) continue;
    seen.add(key);
    const sheet = toSheet(tableOf(item.table)), question = WORDING[wording](item), asked = readAsked(sheet, question);
    const numbers = decoysOf(item, 6, hash(item.id));
    if (numbers.length) tables++;
    for (const [kind, list] of [["decoys", numbers], ["typos", numbers.length ? typosOf(item, 2, hash(item.id)) : []]] as const) for (const claimed of list) {
      const report = explainSheet({ sheet, claimed, question, budgetMs: BUDGET }), [one] = report.explanations;
      said[kind].push(one?.chance ?? 1);
      if (kind === "typos") continue;
      if (!report.reason && one.mistake) blamed++;
      n++;
      const ledger = new Ledger(readClaim(claimed), false), search = new Search(sheet, [ledger], asked, Infinity);
      for (const stage of search.stages()) void stage;
      const least = ledger.hits.reduce((cost, hit) => Math.min(cost, hit.cost), Infinity);
      COSTS.forEach((cost, at) => {
        const stated = ledger.chance(cost), matched = least <= cost + 1e-9 ? 1 : 0, bin = bins[Math.min(9, Math.floor(stated * 10))];
        curve[at].stated += stated; curve[at].seen += matched;
        bin.n++; bin.stated += stated; bin.seen += matched;
      });
    }
  }
  const levels = (list: number[]) => LEVELS.map((level) => ({ level, ...share(list.filter((chance) => chance <= level).length, list.length) }));
  say(`decoys, ${wording}: ${n} numbers for ${tables} calculations`);
  for (const { level, hits, n: all } of levels(said.decoys)) say(`    stated chance of ${level} or less: ${rate(hits, all)}`);
  say(`    one digit changed, ${CANNOT} or less: ${rate(said.typos.filter((chance) => chance <= CANNOT).length, said.typos.length)}`);
  say(`    blamed on a slip: ${rate(blamed, n)}`);
  say(`    stated against seen: ${bins.filter((bin) => bin.n).map((bin) => `${(bin.stated / bin.n).toFixed(3)}/${(bin.seen / bin.n).toFixed(3)}`).join("  ")}`);
  return [wording, {
    numbers: n, calculations: tables, topExplanation: levels(said.decoys), oneDigitChanged: levels(said.typos), blamedOnSlip: share(blamed, n),
    byCost: COSTS.map((bits, at) => ({ bits, stated: curve[at].stated / n, seen: curve[at].seen / n })), bins: bins.map((bin) => ({ n: bin.n, stated: bin.stated / bin.n, seen: bin.seen / bin.n })),
  }];
})));

const injected: { single: Injected[]; joint: Joint[] } = JSON.parse(readFileSync(`${here}injected.json`, "utf8"));
const NEEDS_QUESTION = new Set(["wrong_column", "wrong_operation", "wrong_filter", "ignored_filter", "boundary"]);

function isInjected(item: Injected, { program: { step }, mistake }: Explanation): boolean {
  const named = (NEEDS_QUESTION.has(item.cause) ? (mistake ?? "").split("+") : slipsOf(mistake)).sort().join();
  if (named !== item.cause) return false;
  if (step.kind === "row_ratios") return item.cause === "average_of_ratios" && step.top === item.col && step.bottom === item.detail.other;
  if (step.kind === "grouped") return item.cause === "average_of_averages" && step.inner.col === item.col && step.by === item.detail.by;
  if (step.kind !== "aggregate" || step.op !== item.op || step.col !== item.col) return false;
  const { first, without, twice, where } = step.rows;
  if (item.detail.first !== undefined && first !== item.detail.first) return false;
  if (item.detail.without !== undefined && without?.[0] !== item.detail.without) return false;
  if (item.detail.twice !== undefined && twice?.[0] !== item.detail.twice) return false;
  return item.detail.where === undefined || where[0]?.value === item.detail.where;
}

section("injected", () => {
  const list = injected.single.filter((item) => item.split === split), result: Record<string, object> = {};
  for (const wording of ["none", "documented"] as const) {
    const all = tally();
    for (const cause of [...new Set(list.map((item) => item.cause))].sort()) {
      if (wording === "none" && NEEDS_QUESTION.has(cause)) continue;
      const one = tally();
      for (const item of list) if (item.cause === cause) score(one, item.id, { table: tableOf(item.table), claimed: item.claimed, question: wording === "none" ? "" : item.question, budgetMs: BUDGET }, (explanation) => isInjected(item, explanation), { truth: item.truth });
      line(`injected ${cause}, ${wording}`, one);
      showMisses(one);
      result[`${cause}, ${wording}`] = summary(one);
      for (const field of ["n", "top1", "top3", "found", "said", "saidRight"] as const) all[field] += one[field];
      all.cpu.push(...one.cpu); all.wall.push(...one.wall);
    }
    line(`injected, ${wording}`, all);
    result[`all, ${wording}`] = summary(all);
  }
  return result;
});

section("joint", () => {
  const list = injected.joint.filter((item) => item.split === split), result: Record<string, object> = {};
  const fits = (item: Joint, one: Explanation) => {
    const mistakes = slipsOf(one.mistake);
    if (mistakes.join() !== item.cause) return false;
    return (one.parts ?? [one]).every(({ program: { step } }, at) => {
      const figure = item.figures[at];
      return step.kind === "aggregate" && step.op === figure.op && step.col === figure.col
        && (item.detail.first === undefined || step.rows.first === item.detail.first) && (item.detail.without === undefined || step.rows.without?.[0] === item.detail.without);
    });
  };
  for (const count of [1, 2, 4]) {
    for (const cause of ["total_row", "first_rows", "missed_row", ""]) {
      const one = tally();
      for (const item of list) if (item.cause === cause) {
        const claims = item.figures.slice(0, count).map(({ claimed }) => claimed);
        score(one, item.id, { table: tableOf(item.table), claimed: count === 1 ? claims[0] : claims, budgetMs: BUDGET }, (explanation) => fits(item, explanation), {});
      }
      line(`${count} number${count > 1 ? "s" : ""}, ${cause || "no slip"}`, one);
      showMisses(one);
      result[`${count}, ${cause || "none"}`] = summary(one);
    }
  }
  // Decoys again, several at a time, each shaped like one of the true figures.
  const said: number[] = [];
  for (const item of list) {
    const drawn = item.figures.slice(0, 3).map(({ truth }, at) => decoysOf({ truth } as Case, 2, hash(item.id) + at));
    if (drawn.some((each) => !each.length)) continue;
    for (const turn of [0, 1]) said.push(explain({ table: tableOf(item.table), claimed: drawn.map((each) => each[turn]), budgetMs: BUDGET }).explanations[0]?.chance ?? 1);
  }
  const levels = LEVELS.map((level) => ({ level, ...share(said.filter((chance) => chance <= level).length, said.length) }));
  for (const { level, hits, n } of levels) say(`    three decoys, stated chance of ${level} or less: ${rate(hits, n)}`);
  return { ...result, decoys: levels };
});

// Processor time, because this ran on a busy machine. Building the sheet is included.
section("speed", () => {
  const timed = (table: { columns: string[]; rows: string[][] }, claimed: string) => {
    const start = cpu(), steps = explainStream({ sheet: toSheet(table), claimed, budgetMs: 600000 });
    let step = steps.next();
    const early = cpu() - start;
    let found = step.value.explanations.length ? early : NaN;
    while (!step.done) { step = steps.next(); if (Number.isNaN(found) && step.value.explanations.length) found = cpu() - start; }
    return { rows: table.rows.length, columns: table.columns.length, searched: step.value.searched, foundMs: found, doneMs: cpu() - start };
  };
  const typical: ReturnType<typeof timed>[] = [], large: Record<string, object> = {};
  // The time hardly depends on the number, so every table of this size can take part, question or not.
  for (const name of readdirSync(`${here}../inputs/wtq/tables`).sort()) {
    const table = tableOf(`wtq/tables/${name}`);
    if (table.rows.length >= 100 && table.rows.length <= 600) typical.push(timed(table, "1234"));
  }
  for (const item of cases.wrong) if (item.set !== "wtq" && !large[item.table]) large[item.table] = timed(tableOf(item.table), item.claimed);
  const rows = Array.from({ length: 100000 }, (_, at) => [`R${at}`, `G${at % 37}`, String((at * 7919) % 10007), ((at * 104729) % 9973 / 100).toFixed(2), String(2000 + (at % 20))]);
  large["made up, 100,000 rows"] = timed({ columns: ["Id", "Group", "Units", "Cost", "Year"], rows }, String(rows.reduce((sum, row) => sum + Number(row[2]), 0)));
  const times = typical.map(({ doneMs }) => doneMs);
  say(`tables of 100 to 600 rows: ${typical.length}, processor time ${quantile(times, 0.5).toFixed(0)} ms median, ${quantile(times, 0.95).toFixed(0)} p95, ${Math.max(...times).toFixed(0)} most`);
  for (const [name, one] of Object.entries(large)) say(`    ${name} ${JSON.stringify(one)}`);
  return { tables: typical.length, medianMs: quantile(times, 0.5), p95Ms: quantile(times, 0.95), mostMs: Math.max(...times), large };
});

// Answers from language models that were wrong, with no cause on record. There is nothing to score but how often the
// search answers at all, next to how often it answers for a number with nothing behind it.
const folder = flags.find((flag) => flag.startsWith("--gbdi="))?.slice(7);
if (folder) section("gbdi", () => {
  type Answer = { table: string; claimed: string; correct: boolean; runs: number };
  const answers: Answer[] = JSON.parse(readFileSync(`${folder}/answers.json`, "utf8")), result: Record<string, object> = {};
  for (const correct of [false, true]) {
    const list = answers.filter((item) => item.correct === correct), times: number[] = [], named: Record<string, number> = {}, examples: object[] = [];
    let said = 0, slip = 0, none = 0, tried = 0, lucky = 0;
    for (const item of list) {
      const table = JSON.parse(readFileSync(`${folder}/tables/${item.table}`, "utf8")) as { columns: string[]; rows: string[][]; answer: string; question: string };
      const request = { table: { columns: table.columns, rows: table.rows }, budgetMs: BUDGET }, busy = cpu();
      const report = explain({ ...request, claimed: item.claimed }), [one] = report.explanations;
      times.push(cpu() - busy);
      if (!one) none++;
      if (!report.reason) {
        said++;
        if (one.mistake) slip++;
        named[one.mistake ?? "no slip"] = (named[one.mistake ?? "no slip"] ?? 0) + 1;
        if (one.chance < 0.001) examples.push({ table: item.table, truth: table.answer, claimed: item.claimed, best: best(report) });
      }
      for (const claimed of decoysOf({ truth: item.claimed } as Case, 1, hash(item.table + item.claimed))) { tried++; if (!explain({ ...request, claimed }).reason) lucky++; }
    }
    const name = correct ? "right" : "wrong";
    say(`language models, ${name}: answered ${rate(said, list.length)}  named a slip ${rate(slip, list.length)}  nothing found ${rate(none, list.length)}  decoys answered ${rate(lucky, tried)}  cpu ${quantile(times, 0.5).toFixed(1)} / ${quantile(times, 0.95).toFixed(1)} ms`);
    say(`    ${JSON.stringify(named)}`);
    if (verbose) for (const one of examples) say(`    ${JSON.stringify(one)}`);
    result[name] = { answered: share(said, list.length), namedSlip: share(slip, list.length), nothingFound: share(none, list.length), decoysAnswered: share(lucky, tried), slips: named, cpuMs: { median: quantile(times, 0.5), p95: quantile(times, 0.95) } };
  }
  return result;
});
