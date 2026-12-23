import assert from "node:assert/strict";
import { test } from "node:test";
import { explain, explainSheet, explainStream, run, toSheet, type Explanation, type Request } from "../engine/reverse/index.ts";
import { readAsked } from "../engine/reverse/asked.ts";
import { fits, readClaim } from "../engine/reverse/claim.ts";
import { Ledger } from "../engine/reverse/ledger.ts";
import { Search } from "../engine/reverse/search.ts";
import { ratio } from "../engine/exact.ts";

const csv = (text: string): Request["table"] => {
  const [columns, ...rows] = text.trim().split("\n").map((line) => line.split("|").map((cell) => cell.trim()));
  return { columns, rows };
};
const ask = (table: Request["table"], claimed: string | string[], question = "") => explain({ table, claimed, question, budgetMs: 20000 });
/** The best explanation, which has to be this slip and has to say so about these cells. */
const expect = (table: Request["table"], claimed: string, question: string, mistake: string | null, corrected?: string): Explanation => {
  const [best] = ask(table, claimed, question).explanations;
  assert.ok(best, `nothing found for ${claimed}`);
  assert.equal(best.mistake, mistake, best.text);
  if (corrected !== undefined) assert.equal(best.corrected, corrected);
  assert.match(best.text, /is consistent with/);
  return best;
};

const medals = csv(`
Nation | Region | Gold | Silver | Visitors
Peru | South | 412 | 95 | 1,204
Chile | South | 287 | 133 | 18,911
Kenya | Africa | 530 | 61 | 7,350
Ghana | Africa | 118 | 204 | 22,048
Japan | Asia | 349 | 187 | 9,127
Total | | 1696 | 680 | 58,640
`);

test("a total row counted as data", () => {
  const best = expect(medals, "3392", "Total Gold", "total_row", "1,696");
  assert.equal(best.kind, "mistake");
  assert.deepEqual(best.blame, [[5, 2]]);
  assert.equal(best.cells.length, 6);
  assert.ok(best.chance < 0.05);
  assert.match(best.text, /row 6 \(Total\)/);
});

test("the right answer is called right, with or without the question", () => {
  for (const question of ["Total Gold", ""]) {
    const best = expect(medals, "1,696", question, null);
    assert.equal(best.kind, "correct");
    assert.deepEqual(best.excluded, [[5, 2]]);
  }
});

test("thousands separators misread", () => {
  assert.equal(expect(medals, "57", "Total Visitors", "leading_digits").value, "57");
  expect(medals, "39,729", "Total Visitors", "missed_row", "58,640");
});

test("numbers compared as text", () => {
  const best = expect(medals, "9,127", "Highest Visitors", "text_order", "22,048");
  assert.deepEqual(best.cells, [[4, 4]]);
  assert.deepEqual(best.blame, [[4, 4], [3, 4]]);
  assert.equal(expect(csv("Name | Rank\nA | 9th\nB | 10th\nC | 101st\nD | 23rd\nE | 77th"), "9th", "Maximum Rank", "text_order").value, "9");
});

test("cells joined together where a sum was wanted, and a claim cut short", () => {
  const table = csv("Town | Pop\nA | 1,200\nB | 3,450\nC | 980\nD | n/a\nE | 2,075");
  expect(table, "1,2003,4509802,075", "Total Pop", "joined_text", "7,705");
  expect(table, "1,2003,4509...", "Total Pop", "joined_text", "7,705");
});

test("blanks read as zero, and cells skipped", () => {
  const table = csv("Site | Reading\nA | 412\nB | \nC | 388\nD | n/a\nE | 1,020\nF | 95\nG | 611");
  const best = expect(table, "360.857", "Average Reading", "blank_zero", "505.2");
  assert.deepEqual(best.program.step.kind === "aggregate" && best.program.step.blanks, "zero");
  expect(table, "376.5", "Average Reading", "skipped_cells", "505.2");
});

test("decimal comma taken for a thousands separator", () => {
  const table = csv("Flat | Rent\nA | 18,1\nB | 12,45\nC | 9,8\nD | 22,35\nE | 14,6");
  assert.equal(expect(table, "77.3", "Total Rent", null).kind, "correct");
  expect(table, "3905", "Total Rent", "separator", "77.3");
});

test("lost minus signs", () => {
  const table = csv("Month | Net\nJan | 1,204.50\nFeb | (310.25)\nMar | 988.10\nApr | -75.40\nMay | 412.00");
  expect(table, "2990.25", "Total Net", "sign", "2,218.95");
});

test("stopped early, and rows missed or repeated", () => {
  const rows = Array.from({ length: 130 }, (_, at) => [`P${at + 1}`, String(1000 + ((at * 7919) % 4001))]);
  const table = { columns: ["Part", "Units"], rows }, sum = (list: string[][]) => list.reduce((acc, row) => acc + Number(row[1]), 0);
  const best = expect(table, String(sum(rows.slice(0, 50))), "Total Units", "first_rows");
  assert.equal(best.program.step.kind === "aggregate" && best.program.step.rows.first, 50);
  assert.match(best.text, /only the first 50 rows/);
  const missed = expect(table, String(sum(rows) - Number(rows[77][1])), "Total Units", "missed_row");
  assert.deepEqual(missed.blame, [[77, 1]]);
});

test("averages of averages and of ratios", () => {
  const table = csv(`
Team | Region | Sales | Visits
A | North | 1210 | 90
B | North | 845 | 77
C | North | 990 | 61
D | South | 4075 | 120
E | East | 2330 | 45
F | East | 1985 | 52
`);
  expect(table, "2415.8", "Average Sales", "average_of_averages", "1,905.83");
  const mean = [[1210, 90], [845, 77], [990, 61], [4075, 120], [2330, 45], [1985, 52]].reduce((acc, [a, b]) => acc + a / b, 0) / 6;
  expect(table, mean.toFixed(4), "Ratio of Sales to Visits", "average_of_ratios");
});

test("a condition ignored, nudged or turned round", () => {
  const table = csv(`
City | Country | Price
Lima | Peru | 410
Cusco | Peru | 275
Quito | Ecuador | 530
Loja | Ecuador | 198
Ica | Peru | 316
`);
  assert.equal(expect(table, "1001", "Total Price where Country is Peru", null).kind, "correct");
  expect(table, "1729", "Total Price where Country is Peru", "ignored_filter", "1,001");
  expect(table, "728", "Total Price where Country is Peru", "boundary", "1,001");
  expect(table, "1256", "Total Price where Price more than 316", "boundary", "940");
});

test("the wrong column or operation is named when the question can be read", () => {
  const [wrong] = ask(medals, "680", "Total Gold").explanations;
  assert.equal(wrong.mistake, "wrong_column");
  assert.equal(wrong.kind, "mistake");
  assert.equal(ask(medals, "339.2", "Total Gold").explanations[0].mistake, "wrong_operation");
});

test("a question that can't be read is said so by the kind, and never scored", () => {
  const report = ask(medals, "1696", "roughly how did everybody do across the board, gold-wise?");
  assert.equal(report.explanations[0].kind, "other_reading");
  const alone = ask(medals, "1696");
  assert.deepEqual(report.explanations.map((one) => [one.complexity, one.chance]), alone.explanations.map((one) => [one.complexity, one.chance]));
});

test("a share taken of a doubled whole", () => {
  const best = ask(medals, "15.6%").explanations.find((one) => one.mistake === "total_row");
  assert.ok(best && /as a percentage of/.test(best.text));
});

test("whole numbers past 2^53 stored as floats", () => {
  const table = csv("Name | id\nA | 1531581358035939329\nB | 832578719525064708\nC | 1998841");
  expect(table, "1531581358035939300", "Maximum id", "float_precision", "1531581358035939329");
});

test("a small count is not enough to tell, and the report says so", () => {
  const report = ask(medals, "4");
  assert.match(report.reason!, /^Can't tell\. .*numbers of this size/);
  assert.ok(report.explanations.every((one) => one.chance > 0.1));
  const none = ask(medals, "7213377");
  assert.equal(none.explanations.length, 0);
  assert.match(none.reason!, /None of the/);
});

test("several numbers from one answer pin down one slip", () => {
  const table = csv(`
Club | Won | Drawn | Lost
A | 3 | 1 | 2
B | 2 | 2 | 2
C | 4 | 0 | 1
D | 1 | 3 | 3
Total | 10 | 6 | 8
`);
  const alone = ask(table, "20"), together = ask(table, ["20", "12", "16"]);
  assert.ok(alone.reason, "one small number is not enough");
  const [best] = together.explanations;
  assert.equal(best.mistake, "total_row");
  assert.deepEqual(best.parts!.map(({ value }) => value), ["20", "12", "16"]);
  assert.ok(best.chance < alone.explanations[0].chance / 3, `${best.chance} against ${alone.explanations[0].chance}`);
  assert.match(best.text, /All 3 numbers are consistent with one slip/);
});

test("one slip that leaves some of the numbers right", () => {
  const [best] = ask(medals, ["3392", "530"]).explanations;
  assert.equal(best.mistake, "total_row");
  assert.match(best.text, /which changes 1 of them/);
  assert.deepEqual(best.parts!.map(({ program }) => program.mistakes), [["total_row"], []]);
});

test("every program is JSON and gives its value again when run from it", () => {
  const sheet = toSheet(medals);
  let checked = 0;
  for (const claimed of ["3392", "565.3", "18.6%", "118", "2", "1.4", "58640", "-113"]) {
    for (const one of explainSheet({ sheet, claimed, budgetMs: 20000 }).explanations) {
      const again = run(sheet, JSON.parse(JSON.stringify(one.program)));
      assert.deepEqual(again.cells, one.cells);
      assert.ok(again.text === one.value || (again.value && (one.program.ending || fits(readClaim(claimed), again.value))), one.text);
      checked++;
    }
  }
  assert.ok(checked > 12, String(checked));
});

test("a claim keeps the precision it was written with", () => {
  const near = (claimed: string, n: bigint, d = 1n) => fits(readClaim(claimed), ratio(n, d));
  assert.equal(near("7.77", 7774n, 1000n), "rounded");
  assert.equal(near("7.78", 7774n, 1000n), null);
  assert.equal(near("7.77", 7779n, 1000n), "cut");
  assert.equal(near("1.2 million", 1234567n), "rounded");
  assert.equal(near("1,234,567", 1234568n), null);
  assert.equal(near("$1,234.50", 2469n, 2n), "exact");
  assert.equal(near("The total comes to 1,234.", 1234n), "exact");
  assert.equal(near("0.1", 1n, 10n), "exact");
  assert.equal(readClaim("Did not enter").value, null);
});

test("the stated chance is the rate at which decoys are matched", () => {
  const sheet = toSheet(medals), costs = [2, 4, 6, 8, 10, 12];
  const said = costs.map(() => 0), seen = costs.map(() => 0);
  let n = 0;
  for (let decoy = 100; decoy <= 1600; decoy += 7) {
    const ledger = new Ledger(readClaim(String(decoy)), false), search = new Search(sheet, [ledger], [], Infinity);
    for (const stage of search.stages()) void stage;
    const best = ledger.hits.reduce((least, hit) => Math.min(least, hit.cost), Infinity);
    n++;
    costs.forEach((cost, at) => { said[at] += ledger.chance(cost); seen[at] += best <= cost ? 1 : 0; });
  }
  costs.forEach((cost, at) => {
    const off = Math.abs(said[at] - seen[at]) / n;
    assert.ok(off < 0.06, `at ${cost} bits it says ${(said[at] / n).toFixed(3)} and ${(seen[at] / n).toFixed(3)} match`);
  });
});

test("reports arrive in stages, and a short budget is owned up to", () => {
  const rows = Array.from({ length: 30000 }, (_, at) => [`R${at}`, `G${at % 37}`, String((at * 7919) % 10007), String((at * 104729) % 9973)]);
  const sheet = toSheet({ columns: ["Id", "Group", "Units", "Cost"], rows });
  const total = rows.reduce((sum, row) => sum + Number(row[2]), 0);
  const stages = [...explainStream({ sheet, claimed: String(total), budgetMs: 60000 })];
  assert.ok(stages.length >= 1);
  assert.equal(stages[0].explanations[0].mistake, null);
  assert.equal(stages[0].exhausted, false);
  const hurried = explainSheet({ sheet, claimed: String(total), budgetMs: 1 });
  assert.equal(hurried.exhausted, false);
  assert.ok(hurried.searched < stages.at(-1)!.searched);
});

test("only the parser reads the question", () => {
  const sheet = toSheet(medals);
  assert.deepEqual(readAsked(sheet, "gold gold total sum of everything gold??"), []);
  assert.equal(readAsked(sheet, "Total Gold")[0].shape, "sum");
});

test("empty and unusable claims", () => {
  assert.match(ask(medals, " ").reason!, /no number/);
  assert.match(ask(medals, []).reason!, /no number/);
});
