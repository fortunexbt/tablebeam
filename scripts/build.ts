/** Builds web/dist: bundles the page, renders the first screen into the HTML and writes the evaluation page. */

import { build } from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readTable, Sheet } from "../engine/index.ts";
import { explainStream } from "../engine/reverse/index.ts";
import { afterPoint, LIGHT_CLASS, tracks } from "../web/src/grid.ts";
import type { Boot } from "../web/src/main.ts";
import { evaluation } from "./evaluation.ts";
import { reportForPage } from "../web/src/protocol.ts";
import { fold, marks, tellClaim } from "../web/src/story.ts";
import { answerForPage, describeTable } from "../web/src/work.ts";

const root = new URL("..", import.meta.url), at = (path: string) => new URL(path, root), read = (path: string) => readFileSync(at(path), "utf8");
const escape = (text: string) => text.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);
const ROWS = 34;

rmSync(at("web/dist/"), { recursive: true, force: true });
mkdirSync(at("web/dist/data/"), { recursive: true });
await build({
  entryPoints: { main: at("web/src/main.ts").pathname, worker: at("web/src/worker.ts").pathname }, outdir: at("web/dist/").pathname,
  bundle: true, format: "esm", minify: true, target: ["es2022", "safari17"], legalComments: "none", logLevel: "warning",
});

const cases = JSON.parse(read("web/data/cases.json")) as Boot["cases"], tables = JSON.parse(read("web/data/tables.json")) as Boot["tables"];
for (const { file } of Object.values(tables)) cpSync(at(`web/data/${file}`), at(`web/dist/data/${file}`));
cpSync(at("web/static/"), at("web/dist/"), { recursive: true });
writeFileSync(at("web/dist/styles.css"), (await build({ entryPoints: [at("web/styles.css").pathname], minify: true, write: false, loader: { ".woff2": "file" }, external: ["*.woff2"] })).outputFiles[0].text);

// The first screen's words, rows and light, made by the same code the worker runs.
const [first] = cases, sheet = new Sheet(readTable(readFileSync(at(`web/data/${tables[first.table].file}`))));
const steps = explainStream({ sheet, claimed: first.claimed, question: first.question, budgetMs: 60000 });
let step = steps.next();
while (!step.done) step = steps.next();
const info = describeTable(sheet), answer = answerForPage(sheet, first.question), report = reportForPage(step.value, 0), story = tellClaim([first.claimed], answer, report);
const cols = info.columns.length, lit = marks(story.light, info.rows, cols), order = fold(lit, info.rows, cols) ?? Array.from({ length: info.rows }, (_, row) => row);
const { template, least } = tracks(info);
const head = `<div class="head" role="row"><div class="th corner" role="columnheader" aria-label="Row"></div>${info.columns.map((column) => `<button type="button" class="th${column.type === "number" ? " number" : ""}" role="columnheader">${escape(column.name)}</button>`).join("")}</div>`;
const rows = order.slice(0, ROWS).map((row, i) => `<div class="row${row - (order[i - 1] ?? -1) > 1 ? " after-fold" : ""}" role="row" style="transform:translateY(calc(38px + ${i} * var(--row)))"><div role="rowheader">${row + 1}</div>${info.columns.map((column, col) => {
  const text = sheet.table.raw(row, col), number = column.type === "number";
  return `<div role="gridcell" class="${number ? "number" : ""} ${LIGHT_CLASS[lit[row * cols + col]]}" style="--after:${number ? afterPoint(text, column.places) : 0}">${escape(text)}</div>`;
}).join("")}</div>`).join("");

const button = (item: Boot["cases"][number]) => `<button type="button" class="said" data-case="${item.id}" aria-pressed="${item === first}" title="${escape(tables[item.table].name)}">${item.claimed}</button>`;
const samples: [string, string][] = [["earthquakes", "104,323 earthquakes"], ["exoplanets", "Exoplanets"], ["penguins", "Penguins"]];
const digits = [...first.claimed].reduce((sum, char) => sum + (/[.,]/.test(char) ? 0.45 : 1), 0);
const fill: Record<string, string> = {
  question: escape(first.question), who: escape(first.who), claim: first.claimed, finding: escape(story.finding), odds: escape(story.odds),
  other: escape(story.other!.text), "other-label": escape(story.other!.label), "table-name": `${escape(tables[first.table].name)}, ${info.rows} rows. <a href="${tables[first.table].url}">${escape(tables[first.table].credit)}</a>`,
  fold: `Show all ${info.rows} rows`, more: report.explanations.length > 1 ? `${report.explanations.length - 1} other calculations give this` : "What was used and left out",
  "grid-style": `--tracks:${template};--least:${least}px`, rows: `${head}<div class="rows">${rows}</div>`,
  cases: `<p>Wrong numbers on record</p>${cases.map(button).join("")}<p>Tables to ask</p>${samples.map(([id, name]) => `<button type="button" data-table="${id}" aria-pressed="false">${name}</button>`).join("")}`,
  boot: JSON.stringify({ cases, tables, info, answer, report } satisfies Boot).replaceAll("<", "\\u003c"),
};
const page = read("web/index.html").replace('id="numeral"', `id="numeral" style="--digits:${digits}"`).replace(/<!--([a-z-]+)-->/g, (whole, name: string) => fill[name] ?? whole);
if (/<!--[a-z-]+-->/.test(page)) throw new Error(`Nothing fills ${/<!--[a-z-]+-->/.exec(page)![0]}`);
writeFileSync(at("web/dist/index.html"), page);
try { writeFileSync(at("web/dist/evaluation.html"), evaluation()); } catch (error) { console.error("No evaluation page yet:", (error as Error).message); }
