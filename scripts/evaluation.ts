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

const PROGRAMS: Record<string, string> = { pandas: "pandas", sqlite: "SQLite", duckdb: "DuckDB" };

interface Share { hits: number; n: number; rate: number }
interface Score { top1: Share; top3: Share; answered: Share; rightWhenAnswered: Share; misses: { cause?: string; engine?: string; claimed: string; truth?: string; answered: boolean; best: { text: string; mistake: string | null; chance: number } | null }[] }
type Backwards = { wtq: Record<"none" | "verbatim" | "documented", Score & { distinctTop1: Share; tables: number }> };

const of = ({ hits, n }: Share) => `<b>${percent(hits, n)}</b> (${whole(hits)} of ${whole(n)})`;
const strip = (share: Share, what: string) => `<div class="strip">${cells([{ kind: "sun", count: share.hits }, { kind: "dim", count: share.n - share.hits }], `${what}: ${share.hits} of ${share.n}`, Math.ceil(share.n / 2))}<p>${what}: ${of(share)}</p></div>`;

/** Every figure here is from the half of the tables the search was not tuned on. */
function backwards(): string {
  const { wtq } = (read("eval/reverse/results.json") as { test: Backwards }).test, asked = wtq.verbatim, alone = wtq.none;
  const misses = alone.misses.filter((miss) => miss.answered);
  return `<section><h1>How often does it name the right mistake?</h1>
  <p>pandas, SQLite and DuckDB gave wrong answers to real questions about Wikipedia tables, and each wrong value could be traced to what the program does with the file. The search got the table and the wrong number, and never the cause. These ${whole(alone.tables)} tables were held out while it was built.</p>
  <div class="strips">${strip(alone.top1, "Its first explanation is the true cause")}${strip(alone.top3, "The true cause is in its first three")}</div>
  <p>The three programs often give the same wrong value, so these ${whole(alone.top1.n)} values hold ${whole(alone.distinctTop1.n)} different cases. Counting each once, the first explanation is right for ${of(alone.distinctTop1)}.</p>
  <p>It was sure enough to answer for ${of(alone.answered)}, and right in ${of(alone.rightWhenAnswered)} of those. For the others it said it can’t tell and listed what it had found. Small counts are often ambiguous, because many calculations give 10.</p>
  <p>Given the question in its original words as well, the first explanation is right for ${of(asked.top1)}, or ${of(asked.distinctTop1)} counting each case once.</p>
  ${misses.length ? `<details><summary>All ${whole(misses.length)} times it was sure and wrong</summary><div class="wide"><table class="wordy"><thead><tr><th scope="col">Number</th><th scope="col">It said</th><th scope="col">Recorded cause</th></tr></thead><tbody>${misses.map((miss) => `<tr><td>${escape(miss.claimed)}</td><td>${escape(miss.best?.text ?? "")}</td><td>${escape((miss.cause || "other").replaceAll("_", " ").replaceAll("+", " and "))}<small>${escape(PROGRAMS[miss.engine ?? ""] ?? miss.engine ?? "")}</small></td></tr>`).join("")}</tbody></table></div></details>` : ""}</section>
  <section><h2>On numbers AI models got wrong</h2>
  <p>The GBDI benchmark published 1,097 different wrong numbers from language models. Nobody recorded how the models reached them, so I can’t say how often an explanation is the true one. The search answered for 15.2% of them. It also answered for 6.1% of made-up numbers of the same shape. Most of those questions need several steps, which it doesn’t cover.</p></section>
  <section><h2>What isn’t measured</h2>
  <p>I have no held-out score for several numbers at once, for correct answers, for values split into groups, or for the chance shown beside each match. The exact answers haven’t been scored on questions in people’s own words.</p>
  <p>The held-out tables aren’t fully blind. The kinds of error in them were known when the list of mistakes was chosen.</p></section>`;
}

export const evaluation = () => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>How often Tablebeam is right</title>
<meta name="description" content="How often Tablebeam names the mistake behind a wrong number, and every time it was sure and wrong.">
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
</main>
</body>
</html>
`;
