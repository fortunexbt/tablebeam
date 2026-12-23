import assert from "node:assert/strict";
import { test } from "node:test";
import { ask, type Sheet } from "../engine/index.ts";
import { NoReceipt, receipt } from "../engine/receipt.ts";
import { hashTable, plainNumber, verify, type Receipt } from "../verify/verify.ts";
import { answer, random, sheet } from "./helpers.ts";

const cells = (target: Sheet) => ({
  columns: target.table.headers,
  rows: Array.from({ length: target.table.rows }, (_, row) => target.table.headers.map((_, col) => target.table.raw(row, col))),
});
const MEDALS = sheet("Nation,Continent,Gold,Silver,Total,Date\nCuba,Americas,3,1,4,2013-02-01\nChile,Americas,2,4,6,2013-05-07\nPeru,Americas,1,,1,2014-01-09\nKenya,Africa,\"1,200\",7,\"1,207\",2015-11-30\nTotal,,\"1,206\",12,\"1,218\",\n");
const QUESTIONS = [
  "total gold", "average gold", "median silver", "highest gold", "how many rows", "how many different continent", "nation with the most gold",
  "nations with the 2 highest silver", "total gold by continent", "continent with the most gold", "average of total gold by continent",
  "share of gold where continent is americas", "ratio of gold to silver", "difference between gold and silver", "range of gold",
  "total gold where silver is at least 4", "total gold where continent is not africa", "gold where nation is chile", "continent where nation is chile",
  "total gold including total rows", "how many rows where gold is more than silver", "total gold by year of date", "total gold where date is after 2013-03-01",
  "how many rows where silver is blank", "difference in gold between cuba and chile",
];

test("the verifier reaches every answer on its own", async () => {
  for (const question of QUESTIONS) {
    const verdict = await verify(await receipt(MEDALS, answer(MEDALS, question)), cells(MEDALS));
    assert.deepEqual(verdict.failed, [], question);
  }
});

test("the total row is proven by adding up, not taken on trust", async () => {
  const verdict = await verify(await receipt(MEDALS, answer(MEDALS, "total gold")), cells(MEDALS));
  assert.deepEqual(verdict.trusted, []);
  assert.equal(verdict.rows, 5);
});

test("a receipt that was changed fails", async () => {
  const honest = await receipt(MEDALS, answer(MEDALS, "total gold where silver is at least 4"));
  const tampered = async (change: (copy: Receipt) => void) => {
    const copy = structuredClone(honest);
    change(copy);
    return (await verify(copy, cells(MEDALS))).failed.join(" ");
  };
  const rows = (copy: Receipt) => (copy.work as Extract<Receipt["work"], { do: "sum" }>).rows;
  assert.equal(await tampered(() => {}), "");
  assert.match(await tampered((copy) => { copy.result.value = "1203/1"; }), /The work gives 1202/);
  assert.match(await tampered((copy) => { copy.result.text = "1,302"; }), /isn't how/);
  assert.match(await tampered((copy) => { rows(copy).keep = "2"; }), /Row 4 meets every condition/);
  assert.match(await tampered((copy) => { rows(copy).keep = "1-2 4"; }), /Row 1 was used, but/);
  assert.match(await tampered((copy) => { rows(copy).keep = "2"; rows(copy).out.push({ why: "no number", rows: "4" }); }), /but it has one/);
  assert.match(await tampered((copy) => { rows(copy).keep = "2"; rows(copy).out.push({ why: "total", row: 4, col: 2, of: "1-3" }); }), /doesn't equal one/);
  assert.match(await tampered((copy) => { rows(copy).where = []; }), /doesn't account for it/);
  assert.match(await tampered((copy) => { (copy.work as { do: string }).do = "mean"; }), /The work gives 601/);
  assert.match(await tampered((copy) => { copy.read.push({ row: 1, col: 2, text: "3", value: "9/1" }); }), /doesn't read/);
  assert.match(await tampered((copy) => { copy.format = "other" as never; }), /format/);
  assert.match(await tampered((copy) => { delete (copy as Partial<Receipt>).commas; copy.work = null as never; }), /malformed/);
});

test("one changed cell breaks the table's hash", async () => {
  const made = await receipt(MEDALS, answer(MEDALS, "total gold")), table = cells(MEDALS);
  table.rows[0][0] = "Cuba ";
  assert.match((await verify(made, table)).failed[0], /isn't the one/);
  // printf '[["a"],["1"]]' | shasum -a 256
  assert.equal(await hashTable(["a"], [["1"]]), "0c9d8bdb17240b3f6d0fab0f2781679a573fadd30c98b6ca0f9adf64f6265f29");
});

test("what the verifier can't read by itself is listed", async () => {
  const mixed = sheet("Road,Length\nA,3 km\nB,400 m\nC,2.5 km\n");
  const verdict = await verify(await receipt(mixed, answer(mixed, "total length")), cells(mixed));
  assert.equal(verdict.ok, true);
  assert.equal(verdict.trusted.length, 3);
  assert.deepEqual(["1,234", "1.5", "-3", "(12)", "12a", "", "1,23", "$1,200.50", "45%"].map((cell) => plainNumber(cell)), ["1234/1", "3/2", "-3/1", null, null, null, null, "2401/2", "45/1"]);
});

test("random tables: every answer verifies, and a nudged one never does", async () => {
  const next = random(3);
  let made = 0;
  for (let round = 0; round < 40; round++) {
    const rows = Array.from({ length: 5 + Math.floor(next() * 20) }, () => [`"${["Oslo", "Lima", "Kyiv"][Math.floor(next() * 3)]}"`, next() < 0.15 ? "n/a" : (next() * 5000).toFixed(2), String(Math.floor(next() * 90))]);
    const target = sheet("City,Cost,Visits\n" + rows.map((row) => row.join(",")).join("\n"));
    for (const question of ["total cost", "average cost where city is lima", "median visits", "city with the most cost", "ratio of cost to visits", "total visits by city"]) {
      const result = ask(target, question);
      if (result.kind !== "answer") continue;
      let one: Receipt;
      try { one = await receipt(target, result); } catch (error) { if (error instanceof NoReceipt) continue; throw error; }
      assert.deepEqual((await verify(one, cells(target))).failed, [], question);
      if (one.result.value) {
        const [n, d] = one.result.value.split("/").map(BigInt);
        assert.equal((await verify({ ...one, result: { ...one.result, value: `${n * 1000n + 1n}/${d * 1000n}` } }, cells(target))).ok, false);
      }
      made++;
    }
  }
  assert.ok(made > 150);
});
