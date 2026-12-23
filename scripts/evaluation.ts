/** The /evaluation page, written from the committed results so its numbers can't drift from them. */

import { readFileSync } from "node:fs";

const read = (path: string) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
const escape = (text: string) => text.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);
const whole = (n: number) => n.toLocaleString("en-US");
const percent = (hits: number, n: number) => `${((100 * hits) / n).toFixed(1)}%`;

/** One cell for each case, in the page's own light: sun for right, warm for wrong, outline for no answer. */
export function cells(groups: { kind: "sun" | "warm" | "dim"; count: number }[], label: string, across = 60): string {
  const size = 10, gap = 2, total = groups.reduce((sum, group) => sum + group.count, 0), rows = Math.ceil(total / across);
  let at = 0;
  const paths = groups.map(({ kind, count }) => {
    let d = "";
    for (let i = 0; i < count; i++, at++) d += `M${(at % across) * (size + gap)} ${Math.floor(at / across) * (size + gap)}h${size}v${size}h-${size}z`;
    return d && `<path class="${kind}" d="${d}"/>`;
  });
  return `<svg class="tally" viewBox="0 0 ${across * (size + gap) - gap} ${rows * (size + gap) - gap}" role="img" aria-label="${escape(label)}">${paths.join("")}</svg>`;
}

interface Rate { count: number; n: number }
interface Forward {
  questions: { metrics: Record<string, { n: number; correct: Rate; refused: Rate; wrong: Rate }>; items: { id: string; table: string; track: string; stratum: string; question: string; reading?: string; answer?: string; truth: string | null; wtq_answer: string[]; outcome: string }[] };
  executors: Record<"wtq" | "numeric" | "all", Record<string, { n: number; correct: Rate; silent_wrong: Rate; refused: Rate }>>;
  receipts: { answers: number; checked: number; failures: unknown[] };
}
const PROGRAMS: Record<string, string> = { tablebeam: "Tablebeam", pandas: "pandas", sqlite: "SQLite", duckdb: "DuckDB" };

function forward(): string {
  const { questions, executors, receipts } = read("eval/results.json") as Forward;
  const strips = Object.entries(executors.all).map(([name, { n, correct, silent_wrong, refused }]) => `<div class="strip"><h3>${PROGRAMS[name]}</h3>
    ${cells([{ kind: "sun", count: correct.count }, { kind: "warm", count: silent_wrong.count }, { kind: "dim", count: refused.count }], `${PROGRAMS[name]}: ${correct.count} right, ${silent_wrong.count} wrong, ${refused.count} refused of ${n}`)}
    <p>${percent(correct.count, n)} right, <b class="warm">${percent(silent_wrong.count, n)} wrong</b>, ${percent(refused.count, n)} refused</p></div>`).join("");
  const rows = Object.entries(questions.metrics).filter(([name]) => !name.endsWith("all tables")).map(([name, { n, correct, refused, wrong }]) => {
    const [what, half] = name.split(/, (?=dev|held)/);
    return `<tr><th scope="row">${escape(what.replace(/^./, (letter) => letter.toUpperCase()))}<small>${half === "dev" ? "tables I wrote the rules against" : "tables held out until the rules were fixed"}</small></th><td>${whole(n)}</td><td>${percent(correct.count, n)}</td><td>${percent(refused.count, n)}</td><td>${percent(wrong.count, n)}</td></tr>`;
  }).join("");
  const wrong = questions.items.filter((item) => item.outcome === "wrong");
  const failures = wrong.map((item) => `<tr><td>${escape(item.question)}</td><td>${escape(item.answer ?? "")}<small>read as ${escape(item.reading ?? "")}</small></td><td>${escape(item.truth && item.truth !== "None" ? item.truth : item.wtq_answer.slice(0, 4).join(", "))}</td></tr>`).join("");
  return `<section><h2>Asked a question, how often is it right?</h2>
  <p>The same ${whole(executors.all.tablebeam.n)} calculations over published tables went to four programs with their default settings. A wrong answer here is one given without any warning. Setting column types by hand would change the numbers for all of them.</p>
  <div class="strips">${strips}</div>
  <p class="key"><span class="sun"></span> right <span class="warm"></span> wrong <span class="dim"></span> refused</p>
  <p>Questions in people’s own words are much harder. These come from WikiTableQuestions, where people wrote questions about Wikipedia tables. Tablebeam mostly refuses them, and it should be judged on the last column.</p>
  <div class="wide"><table><thead><tr><th scope="col">Questions</th><th scope="col">Asked</th><th scope="col">Right</th><th scope="col">Refused</th><th scope="col">Wrong</th></tr></thead><tbody>${rows}</tbody></table></div>
  <p>A separate verifier that shares no code with the engine redid ${whole(receipts.checked)} of the ${whole(receipts.answers)} answers from their receipts and found ${receipts.failures.length === 1 ? "1 that doesn’t hold" : `${receipts.failures.length || "none"} that don’t hold`}. The other ${whole(receipts.answers - receipts.checked)} are of a kind the receipt can’t carry yet.</p>
  <details><summary>All ${whole(wrong.length)} wrong answers to questions</summary><div class="wide"><table class="wordy"><thead><tr><th scope="col">Question</th><th scope="col">Tablebeam said</th><th scope="col">Recorded answer</th></tr></thead><tbody>${failures}</tbody></table></div></details></section>`;
}

interface Share { hits: number; n: number; rate: number }
interface Score { top1: Share; top3: Share; answered: Share; rightWhenAnswered: Share; misses: { cause?: string; engine?: string; claimed: string; truth?: string; answered: boolean; best: { text: string; mistake: string | null; chance: number } | null }[] }
interface Models { answered: Share; namedSlip: Share; nothingFound: Share; decoysAnswered: Share }
interface Backwards {
  wtq: Record<"none" | "verbatim" | "documented", Score & { distinctTop1: Share; tables: number }>;
  right: Record<string, { noSlip: Share; cannotTell: Share; accused: Share }>;
  decoys: Record<string, { numbers: number; topExplanation: (Share & { level: number })[]; blamedOnSlip: Share }>;
  injected: Record<string, Score>; joint: Record<string, Score>;
  speed: { tables: number; medianMs: number; p95Ms: number; large: Record<string, { rows: number; doneMs: number }> };
  gbdi?: { wrong: Models; right: Models };
}

const of = ({ hits, n }: Share) => `<b>${percent(hits, n)}</b> (${whole(hits)} of ${whole(n)})`;
const strip = (share: Share, what: string) => `<div class="strip">${cells([{ kind: "sun", count: share.hits }, { kind: "dim", count: share.n - share.hits }], `${what}: ${share.hits} of ${share.n}`)}<p>${what}: ${of(share)}</p></div>`;
const seconds = (ms: number) => (ms < 1000 ? `${Math.round(ms)} milliseconds` : `${(ms / 1000).toFixed(1)} seconds`);

/** Every figure here is from the half of the tables the search was not tuned on. */
function backwards(): string {
  const { wtq, right, decoys, injected, joint, speed, gbdi } = (read("eval/reverse/results.json") as { test: Backwards }).test;
  const asked = wtq.verbatim, alone = wtq.none, lucky = decoys.none.topExplanation.find((item) => item.level === 0.1)!;
  const misses = asked.misses.filter((miss) => miss.answered);
  const several = [1, 2, 4].map((count) => `<tr><th scope="row">${count === 1 ? "One number" : `${count} numbers together`}</th>${["total_row", "first_rows", "missed_row"].map((cause) => `<td>${percent(joint[`${count}, ${cause}`].top1.hits, joint[`${count}, ${cause}`].top1.n)}</td>`).join("")}</tr>`).join("");
  return `<section><h1>How often does it name the right mistake?</h1>
  <p>pandas, SQLite and DuckDB gave wrong answers to real questions about Wikipedia tables, and I could work out why each one was wrong. The search was given the table, the wrong number and the question, and never the cause. These tables were held out while I built it.</p>
  <div class="strips">${strip(asked.top1, "Its first explanation is the true cause")}${strip(asked.top3, "The true cause is in its first three")}</div>
  <p>Without the question, only the table and the number, the first explanation is right for ${of(alone.top1)}. Several of these numbers come from the same table and question. Counting each question and wrong value once, the first explanation is right for ${of(asked.distinctTop1)}.</p>
  <h3>How often does it explain a number that means nothing?</h3>
  <p>I made up ${whole(decoys.none.numbers)} numbers of the same size and shape as real answers. It should say it can’t tell. It offered an explanation for ${of(lucky)}, and blamed a mistake for ${of(decoys.none.blamedOnSlip)}. Given correct answers with their questions, it wrongly named a mistake for ${of(right.verbatim.accused)}.</p>
  <h3>Several numbers are worth far more than one</h3>
  <p>Here I made the mistakes myself, so the cause is certain, and gave the search no question. The table shows how often its first explanation was the mistake I made.</p>
  <div class="wide"><table><thead><tr><th scope="col">Given</th><th scope="col">Total row counted</th><th scope="col">Only the first rows</th><th scope="col">One row missed</th></tr></thead><tbody>${several}</tbody></table></div>
  <p>Over every mistake I planted, with one number and the question, the first explanation was right for ${of(injected["all, documented"].top1)}.</p>
  <p>A search takes ${seconds(speed.medianMs)} of processor time on a typical table of 100 to 600 rows, and ${seconds(Math.max(...Object.values(speed.large).filter((one) => one.rows >= 100000).map((one) => one.doneMs)))} on one of 100,000. The page stops it after 6 seconds and says when it ran out of time.</p>
  ${misses.length ? `<details><summary>All ${whole(misses.length)} times it named the wrong cause</summary><div class="wide"><table class="wordy"><thead><tr><th scope="col">Number</th><th scope="col">It said</th><th scope="col">Recorded cause</th></tr></thead><tbody>${misses.map((miss) => `<tr><td>${escape(miss.claimed)}</td><td>${escape(miss.best?.text ?? "")}</td><td>${escape((miss.cause || "other").replaceAll("_", " ").replaceAll("+", " and "))}<small>${escape(PROGRAMS[miss.engine ?? ""] ?? miss.engine ?? "")}</small></td></tr>`).join("")}</tbody></table></div></details>` : ""}</section>
  ${gbdi ? `<section><h2>On numbers AI models got wrong</h2>
  <p>The GBDI benchmark published ${whole(gbdi.wrong.answered.n)} wrong numbers that language models gave about tables with planted faults, such as a missing cell or an outlier. Nobody recorded how the models got there. So this shows how often Tablebeam has something to say, not how often it is right.</p>
  ${cells([{ kind: "warm", count: gbdi.wrong.namedSlip.hits }, { kind: "sun", count: gbdi.wrong.answered.hits - gbdi.wrong.namedSlip.hits }, { kind: "dim", count: gbdi.wrong.answered.n - gbdi.wrong.answered.hits }], "One cell for each wrong number", 84)}
  <p>It names a mistake for ${of(gbdi.wrong.namedSlip)}. For another ${whole(gbdi.wrong.answered.hits - gbdi.wrong.namedSlip.hits)} the number is a plain calculation over the table, so the fault is in the data and not in the arithmetic. For the rest it can’t tell or finds nothing. Made-up numbers of the same shape got an explanation ${of(gbdi.wrong.decoysAnswered)} of the time, which is the rate to compare with.</p></section>` : ""}`;
}

export const evaluation = () => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>How often Tablebeam is right</title>
<meta name="description" content="How often Tablebeam names the mistake behind a wrong number, how often it blames one that isn’t there, and every answer it got wrong.">
<meta name="theme-color" content="#22376b">
<link rel="canonical" href="https://tablebeam-eight.vercel.app/evaluation">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="preload" href="/anek-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/styles.css">
</head>
<body class="paper">
<header class="bar"><a class="mark" href="/">Tablebeam</a><nav><a href="/">Back to the table</a> <a href="https://github.com/fortunexbt/tablebeam/tree/main/eval">Data and scripts</a></nav></header>
<main>
${backwards()}
${forward()}
</main>
</body>
</html>
`;
