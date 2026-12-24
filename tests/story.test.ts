import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readTable, Sheet } from "../engine/index.ts";
import { search } from "../mcp/server.ts";
import { reportForPage } from "../web/src/protocol.ts";
import { fold, marks, numbersIn, odds, tellClaim } from "../web/src/story.ts";
import { answerForPage } from "../web/src/work.ts";

const data = new URL("../web/data/", import.meta.url), read = (name: string) => readFileSync(new URL(name, data));
interface Case { id: string; table: string; claimed: string; question: string }
const cases = JSON.parse(read("cases.json").toString()) as Case[], tables = JSON.parse(read("tables.json").toString()) as Record<string, { file: string }>;
function tell(id: string) {
  const { table, claimed, question } = cases.find((item) => item.id === id)!, sheet = new Sheet(readTable(read(tables[table].file)));
  const story = tellClaim([claimed], question ? answerForPage(sheet, question) : null, reportForPage(search(sheet, claimed, question || undefined, 20000), 0));
  return { sheet, story, warm: story.light.warm.map(([row, col]) => sheet.table.raw(row, col)) };
}

test("the first screen lights the 13 outsized orders and shows the average without them", () => {
  const { sheet, story, warm } = tell("orders");
  assert.equal(warm.length, 13);
  assert.ok(warm.every((text) => Number(text) >= 315000));
  assert.equal(story.other!.text, "3,371.89");
  assert.equal(story.other!.light.sun.length, 121);
  const rows = fold(marks(story.light, sheet.table.rows, sheet.table.cols), sheet.table.rows, sheet.table.cols)!;
  assert.ok(rows.length <= 26 && story.light.warm.every(([row]) => rows.includes(row)));
});

test("541 mph is the last value in alphabetical order, and the table says 4,510", () => {
  const { story, warm } = tell("speed");
  assert.match(story.finding, /text/i);
  assert.ok(warm.some((text) => text.includes("541")));
  assert.match(story.other!.text, /4,510/);
});

test("66 gold medals counts the total row", () => {
  const { story, warm } = tell("shooting");
  assert.deepEqual(warm, ["33"]);
  assert.equal(story.other!.text, "33");
});

test("a number that many calculations give is not pinned on one", () => {
  const { story } = tell("kickboxing");
  assert.equal(story.tone, "unsure");
  assert.match(story.finding, /can't tell/i);
});

test("numbers are found in a pasted answer", () => {
  const found = numbersIn("1. In 2024 sales were $1,204.50, up 12.5% from 1,071.\n2. Units: 48 (north), Q3 and v2 aside.");
  assert.deepEqual(found.filter((item) => item.likely).map((item) => item.text), ["$1,204.50", "12.5%", "1,071", "48"]);
  assert.deepEqual(found.filter((item) => !item.likely).map((item) => item.text), ["1", "2024", "2"]);
});

test("odds are said in numbers a person can picture", () => {
  assert.match(odds(0.00013), /1 number in 7,700/);
  assert.match(odds(0.05), /1 number in 20 /);
  assert.match(odds(0.62), /6 numbers in 10/);
});
