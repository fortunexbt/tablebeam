/** Rebuilds the tables in web/data and the model answers in eval/inputs/gbdi from their publishers.
 *
 *   node scripts/data.ts             download what the repository already pins and check its hashes
 *   node scripts/data.ts --quakes    download the earthquake catalogue again as well
 *
 * Downloads are data and are never run. Sources and licences are in web/data/tables.json and earthquakes.sources.json.
 */

import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseCsv } from "../engine/index.ts";

const root = new URL("..", import.meta.url), at = (path: string) => new URL(path, root);
const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
/** Quoted where the format needs it and otherwise exactly as published. */
const field = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
const csv = (rows: string[][]) => rows.map((row) => row.map(field).join(",")).join("\n") + "\n";
mkdirSync(at("web/data/"), { recursive: true });
mkdirSync(at("eval/inputs/gbdi/"), { recursive: true });

async function get(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

const GBDI = "https://raw.githubusercontent.com/645-t/GBDI-ICLR-2027/df153c464e82d0c63229d0b5399c883d6eb3d505/";
const PINNED: Record<string, string> = {
  "results/qa.json.gz": "380af4fc3398699aff29da14233f5b2a167165babfdd7484b2f3edb2853deeaf",
  "data/radar_t.json.gz": "af7d3a3c0ae47305a9f043012c68492a383621d5221bbe7e61c6809240efd168",
};
interface View { example_id: string; task_id: string; artifact_type: string; question: string; answer: unknown; headers: string[]; rows: string[][] }
interface Run { recipe: string; example_id: string; answer: string; valid_submission: boolean; correct: boolean }

async function models() {
  const files = new Map<string, Uint8Array>();
  for (const [path, hash] of Object.entries(PINNED)) {
    const data = await get(GBDI + path);
    if (sha(data) !== hash) throw new Error(`${path} changed: ${sha(data)}`);
    files.set(path, data);
  }
  const parse = <T>(path: string) => JSON.parse(gunzipSync(files.get(path)!).toString()) as T;
  const views = new Map(parse<View[]>("data/radar_t.json.gz").map((view) => [view.example_id, view]));
  const wrong = new Map<string, { view: string; claimed: string; runs: string[] }>();
  for (const { recipe, example_id, answer, valid_submission, correct } of parse<Run[]>("results/qa.json.gz")) {
    const claimed = String(answer ?? "").trim();
    if (correct || !valid_submission || !recipe.startsWith("baseline-") || !views.has(example_id) || !/^-?\d+(\.\d+)?$/.test(claimed)) continue;
    const key = `${example_id}|${Number(claimed)}`, known = wrong.get(key) ?? { view: example_id, claimed, runs: [] };
    known.runs.push(recipe.replace("baseline-", ""));
    wrong.set(key, known);
  }
  const used = new Set([...wrong.values()].map((item) => item.view));
  const tables = [...views.values()].filter((view) => used.has(view.example_id));
  const packed = gzipSync(JSON.stringify({ answers: [...wrong.values()], views: tables }), { level: 9 });
  writeFileSync(at("eval/inputs/gbdi/wrong-answers.json.gz"), packed);
  const view = (task: string, kind: string) => [...views.values()].find((item) => item.task_id === task && item.artifact_type === kind)!;
  const orders = view("sales", "outliers"), eelgrass = view("northern-hemisphere-eelgrass-habitats", "outliers");
  writeFileSync(at("web/data/orders.csv"), csv([orders.headers, ...orders.rows]));
  writeFileSync(at("web/data/eelgrass.csv"), csv([eelgrass.headers, ...eelgrass.rows]));
  process.stdout.write(`${wrong.size} different wrong numbers over ${tables.length} tables\n`);
}

/** Tables the evaluation already pins, copied so the page can load them. */
function wikipedia() {
  const manifest = JSON.parse(readFileSync(at("eval/inputs/manifest.json"), "utf8")) as { wtq: { tables: Record<string, { file: string; sha256: string }> } };
  for (const [id, name] of [["204_785", "shooting"], ["203_688", "speed-records"], ["203_561", "football-crowds"], ["204_248", "kickboxing"]]) {
    const { file, sha256 } = manifest.wtq.tables[id], data = readFileSync(at(`eval/inputs/${file}`));
    if (sha(data) !== sha256) throw new Error(`${file} doesn't match the manifest`);
    writeFileSync(at(`web/data/${name}.csv`), data);
  }
}

const FIRST = 2012, LAST = 2025;
async function quakes() {
  const rows: string[][] = [["time", "place", "region", "magnitude", "depth_km", "type"]], sources: { url: string; sha256: string }[] = [];
  for (let year = FIRST; year <= LAST; year++) {
    // The catalogue answers at most 20,000 events at a time.
    const url = `https://earthquake.usgs.gov/fdsnws/event/1/query?format=csv&starttime=${year}-01-01&endtime=${year + 1}-01-01&minmagnitude=4.5&orderby=time-asc`;
    const data = await get(url), table = parseCsv(new TextDecoder().decode(data)), col = (name: string) => table.headers.indexOf(name);
    sources.push({ url, sha256: sha(data) });
    for (let row = 0; row < table.rows; row++) {
      const place = table.raw(row, col("place")).trim();
      rows.push([table.raw(row, col("time")).slice(0, 19).replace("T", " "), place, place.split(", ").at(-1)!, table.raw(row, col("mag")), table.raw(row, col("depth")), table.raw(row, col("type"))]);
    }
  }
  writeFileSync(at("web/data/earthquakes.csv.gz"), gzipSync(csv(rows), { level: 9 }));
  writeFileSync(at("web/data/earthquakes.sources.json"), JSON.stringify({ retrieved: new Date().toISOString().slice(0, 10), rows: rows.length - 1, sources }, null, 1) + "\n");
  process.stdout.write(`${rows.length - 1} earthquakes\n`);
}

await models();
wikipedia();
if (process.argv.includes("--quakes") || !existsSync(at("web/data/earthquakes.csv.gz"))) await quakes();
