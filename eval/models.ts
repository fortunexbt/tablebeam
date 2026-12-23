/** Asks the solver about wrong numbers that AI models really gave, with no label for what went wrong.
 *
 *   node eval/models.ts        writes eval/models.json
 *
 * The numbers come from results published with GBDI (see eval/inputs/gbdi). Nobody knows how a model
 * reached them, so this measures how often the solver has something to say, not how often it is right.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { Sheet, tableFrom } from "../engine/index.ts";
import { search } from "../mcp/server.ts";

const BUDGET = 2000;
interface Data { answers: { view: string; claimed: string; runs: string[] }[]; views: { example_id: string; artifact_type: string; question: string; headers: string[]; rows: (string | number | null)[][] }[] }
const data = JSON.parse(gunzipSync(readFileSync(new URL("inputs/gbdi/wrong-answers.json.gz", import.meta.url))).toString()) as Data;
const views = new Map(data.views.map((view) => [view.example_id, view]));
const cells = (rows: (string | number | null)[][]) => rows.map((row) => row.map((cell) => (cell === null ? "" : String(cell))));

type Said = "names a mistake" | "a plain calculation" | "can't tell" | "nothing found";
const items: { table: string; claimed: string; runs: number; code: boolean; said: Said; text: string; mistake: string | null; chance: number | null; ms: number }[] = [];
let open = { view: "", sheet: null as Sheet | null };
for (const { view: id, claimed, runs } of [...data.answers].sort((a, b) => a.view.localeCompare(b.view))) {
  const view = views.get(id)!;
  if (open.view !== id) open = { view: id, sheet: new Sheet(tableFrom(view.headers, cells(view.rows))) };
  const start = performance.now(), found = search(open.sheet!, claimed, view.question, BUDGET), [best] = found.explanations;
  items.push({
    table: `${id.slice(4).split("__")[0]}, ${view.artifact_type}`, claimed, runs: runs.length, code: runs.some((run) => run.endsWith("-code")),
    said: !best ? "nothing found" : found.reason ? "can't tell" : best.kind === "mistake" ? "names a mistake" : "a plain calculation",
    text: best?.text ?? "", mistake: found.reason ? null : best?.mistake ?? null, chance: best ? Number(best.chance.toPrecision(2)) : null, ms: Math.round(performance.now() - start),
  });
}
const tally = (list: typeof items) => Object.fromEntries((["names a mistake", "a plain calculation", "can't tell", "nothing found"] as Said[]).map((said) => [said, list.filter((item) => item.said === said).length]));
const times = items.map((item) => item.ms).sort((a, b) => a - b);
const summary = { answers: items.length, all: tally(items), withCode: tally(items.filter((item) => item.code)), withoutCode: tally(items.filter((item) => !item.code)), budgetMs: BUDGET, medianMs: times[times.length >> 1] };
writeFileSync(new URL("models.json", import.meta.url), `${JSON.stringify({ summary, items }, null, 1)}\n`);
process.stdout.write(`${JSON.stringify(summary, null, 1)}\n`);
