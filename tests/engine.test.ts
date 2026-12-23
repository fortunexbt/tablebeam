import assert from "node:assert/strict";
import { test } from "node:test";
import { readNumber, toDecimal } from "../engine/number.ts";
import { readDate } from "../engine/dates.ts";
import { ask, csvField, describe, parseCsv, planKey, TableError } from "../engine/index.ts";
import { answer, lit, random, refusal, sheet } from "./helpers.ts";

const MEDALS = "Nation,Gold,Silver,Bronze,Total\nCuba,3,1,2,6\nChile,2,4,1,7\nPeru,1,1,1,3\nTotal,6,6,4,16\n";

test("cells become exact numbers, or say why not", () => {
  const read = (cell: string) => {
    const reading = readNumber(cell);
    if (reading.kind !== "number") return reading.kind;
    const { mantissa, scale } = toDecimal(reading.numeral, reading.numeral.evidence === "," ? "," : ".");
    return `${mantissa}e-${scale}${reading.numeral.unit && ` ${reading.numeral.unit}`}`;
  };
  assert.deepEqual(["1,234,567", "0.1", "-3", "−3", "(1,200)", "$1.2 million", "$5k", "6 m", "12%", "2013†3", "1e3", "1 234 567"].map(read),
    ["1234567e-0", "1e-1", "-3e-0", "-3e-0", "-1200e-0", "1200000e-0 $", "5000e-0 $", "6e-0 m", "12e-0 %", "2013e-0", "1000e-0", "1234567e-0"]);
  assert.deepEqual(["", "n/a", "—", "Free", "3–2", "20+", "~40", "12 of 15", "1,23,4"].map(read),
    ["missing", "missing", "missing", "words", "unreadable", "unreadable", "unreadable", "unreadable", "unreadable"]);
});

test("0.1 + 0.2 is 0.3, and long sums don't drift", () => {
  assert.equal(answer("a,x\np,0.1\nq,0.2\n", "total x").figure.exact, "0.3");
  const rows = Array.from({ length: 1000 }, (_, i) => `r${i},0.01`).join("\n");
  assert.equal(answer(`a,x\n${rows}\n`, "total x").figure.exact, "10");
  assert.equal(answer("a,x\np,9007199254740993\nq,1.5\n", "total x").figure.exact, "9,007,199,254,740,994.5");
});

test("a column decides what its commas mean", () => {
  assert.equal(answer("a,x\np,\"1,234\"\nq,\"1,234,567\"\n", "total x").figure.text, "1,235,801");
  assert.equal(answer("a;x\np;1,25\nq;2,5\n", "total x").figure.text, "3.75");
  assert.match(refusal("a;x\np;1,25\nq;1.75\n", "total x").reason, /reading gives a different answer/);
});

test("units convert inside a dimension and refuse across dimensions", () => {
  assert.equal(answer("a,x\np,3 km\nq,40 m\n", "total x").figure.text, "3.04 km");
  const mixed = refusal("a,price\np,$3\nq,€4\n", "total price");
  assert.match(mixed.reason, /mixes units/);
  assert.equal(mixed.choices.length, 2);
});

test("a total row is left out, named, and kept when asked for", () => {
  const medals = sheet(MEDALS), result = answer(medals, "total gold");
  assert.equal(result.figure.text, "6");
  assert.deepEqual(lit(result), [1, 2, 3]);
  assert.equal(result.naive, "12");
  assert.equal(result.left[0].kind, "total");
  assert.equal(answer(medals, "total gold including total rows").figure.text, "12");
  assert.equal(answer(medals, "nation with the most gold").name, "Cuba");
});

test("an unlabelled total is found by its arithmetic", () => {
  assert.equal(answer("a,x,y\np,31,204\nq,17,391\nr,45,118\n,93,713\n", "total y").figure.text, "713");
  assert.match(refusal("a,x\np,31\nq,17\nr,45\nt,9\ns,102\n", "total x").reason, /what a total row looks like/);
});

test("a film called Total Recall is a film", () => {
  const films = sheet("Film,Gross\nTotal Recall,119\nJaws,472\nAlien,104\n");
  assert.equal(answer(films, "total gross").figure.text, "695");
});

test("a total that disagrees with its rows is not used quietly", () => {
  const wrong = refusal("a,x\np,5\nq,7\nTotal,13\n", "total x");
  assert.match(wrong.reason, /add up to 12/);
  assert.deepEqual(wrong.cells.rows, [2]);
});

test("every word counts, or the question is refused by that word", () => {
  const medals = sheet(MEDALS);
  for (const [question, word] of [["total gold for women", "women"], ["total gold excluding relays", "relays"], ["average gold adjusted for population", "adjusted"]]) {
    const result = refusal(medals, question);
    assert.ok(result.reason.includes(`"${word}"`), result.reason);
    assert.equal(question.slice(result.span!.at, result.span!.end), word);
  }
});

test("an unclear question gets every reading with its answer", () => {
  const both = refusal("Team,Rank,Points\nReds,1,90\nBlues,2,80\nGreens,3,70\n", "highest rank");
  assert.equal(both.choices.length, 2);
  assert.deepEqual(both.choices.map((choice) => choice.answer?.text).sort(), ["1", "3"]);
});

test("filters, groups and two steps", () => {
  const sales = sheet("Region,Month,Units,Price\nNorth,Jan,10,2\nNorth,Feb,20,3\nSouth,Jan,5,4\nSouth,Feb,15,5\nEast,Jan,40,1\n");
  assert.equal(answer(sales, "total units where region is north").figure.text, "30");
  assert.equal(answer(sales, "how many rows where units is at least 15").figure.text, "3");
  assert.deepEqual(answer(sales, "total units by region").parts.map((part) => [part.label, part.figure.text]), [["East", "40"], ["North", "30"], ["South", "20"]]);
  assert.equal(answer(sales, "region with the most units").name, "East");
  assert.equal(answer(sales, "share of units where region is south").figure.text, "22.222%");
  assert.equal(answer(sales, "ratio of units to price").figure.text, "6");
});

test("dates group by the part asked for, and unclear ones are refused", () => {
  assert.deepEqual(answer("d,x\n2024-01-31,10\n2024-02-01,25\n2024-02-09,30\n", "total x by month").parts.map((part) => part.figure.text), ["10", "55"]);
  assert.match(refusal("d,x\n03/04/2024,1\n05/06/2024,2\n", "total x by month").reason, /day or the month comes first/);
  assert.equal(readDate("30/02/2024"), null);
  assert.equal((readDate("7/16/2004 1:05 PM") as { monthFirst: { ms: number } }).monthFirst.ms, Date.UTC(2004, 6, 16, 13, 5));
});

test("a few cells far above the rest are named, with the answer without them", () => {
  const rows = Array.from({ length: 20 }, (_, i) => `r${i},${100 + i}`).join("\n");
  const result = answer(`a,x\n${rows}\ns,50000\n`, "average x");
  assert.deepEqual(result.decides!.rows, [20]);
  assert.equal(result.decides!.without, "109.5");
  assert.equal(answer(`a,x\n${rows}\ns,900\n`, "average x").decides?.without, undefined);
});

test("broken files say which line is broken", () => {
  assert.throws(() => parseCsv("a,b\n1,2\n3,4,5\n"), (error: Error) => error instanceof TableError && /Line 3/.test(error.message));
  assert.throws(() => parseCsv('a,b\n"1,2\n'), /never closed/);
  assert.throws(() => parseCsv(""), /empty/);
});

test("exported cells can't run as formulas", () => {
  assert.deepEqual(["=1+1", "@x", "-3.5", "a,b", 'say "hi"'].map(csvField), ["'=1+1", "'@x", "-3.5", '"a,b"', '"say ""hi"""']);
});

/** Random tables, to test what must hold for every answer. */
function anyTable(next: () => number) {
  const names = ["Oslo", "Lima", "Kyiv", "Bonn", "Quito", "Accra"], size = 4 + Math.floor(next() * 12);
  return Array.from({ length: size }, () => [names[Math.floor(next() * 6)], ["a", "b", "c"][Math.floor(next() * 3)], next() < 0.1 ? "" : (next() * 900).toFixed(Math.floor(next() * 3)), String(Math.floor(next() * 50))]);
}
const csv = (rows: string[][]) => [["City", "Kind", "Cost", "Visits"], ...rows].map((row) => row.join(",")).join("\n") + "\n";
const QUESTIONS = ["total cost", "average cost", "median visits", "total cost by city", "city with the most visits", "highest cost", "how many rows where kind is a",
  "total visits where cost is at least 300", "share of visits where kind is b", "ratio of cost to visits", "how many different city", "average of total visits by kind"];

test("the restated question asks for the same thing", () => {
  const next = random(7);
  for (let round = 0; round < 40; round++) {
    const target = sheet(csv(anyTable(next)));
    for (const question of QUESTIONS) {
      const first = ask(target, question);
      if (first.kind !== "answer") continue;
      const again = answer(target, describe(target, first.plan));
      assert.equal(planKey(again.plan), planKey(first.plan), question);
      assert.deepEqual(again.figure, first.figure);
    }
  }
});

test("cells in the dark can change without changing the answer", () => {
  const next = random(11);
  let checked = 0;
  for (let round = 0; round < 60; round++) {
    const rows = anyTable(next);
    for (const question of ["total cost where kind is a", "average visits where city is lima", "total visits where kind is b"]) {
      const before = ask(sheet(csv(rows)), question);
      if (before.kind !== "answer") continue;
      const used = new Set(before.beam.rows), col = before.beam.used[0];
      const changed = rows.map((row, at) => (used.has(at) ? row : row.map((cell, i) => (i === col ? "7.25" : cell))));
      const after = ask(sheet(csv(changed)), question);
      assert.equal(after.kind === "answer" && after.figure.exact, before.figure.exact, question);
      checked++;
    }
  }
  assert.ok(checked > 80);
});
