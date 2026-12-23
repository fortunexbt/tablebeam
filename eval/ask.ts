/** Answers the evaluation's questions with the engine, and has the separate verifier redo every answer.
 *
 * Reads lines of {file, title, question} on stdin, relative to eval/inputs/, and writes one line for each.
 */

import { readFileSync } from "node:fs";
import { ask, readTable, Sheet, type Table } from "../engine/index.ts";
import { NoReceipt, receipt } from "../engine/receipt.ts";
import { verify } from "../verify/verify.ts";

const inputs = new URL("inputs/", import.meta.url);
let open = { key: "", sheet: null as Sheet | null, error: "" };

const cells = (table: Table) => ({
  columns: table.headers,
  rows: Array.from({ length: table.rows }, (_, row) => table.headers.map((_, col) => table.raw(row, col))),
});

for (const line of readFileSync(0, "utf8").split("\n").filter(Boolean)) {
  const { file, title, question } = JSON.parse(line) as { file: string; title: string; question: string };
  const key = `${file}\n${title}`;
  if (open.key !== key) {
    open = { key, sheet: null, error: "" };
    try { open.sheet = new Sheet(readTable(readFileSync(new URL(file, inputs))), title); } catch (error) { open.error = (error as Error).message; }
  }
  const { sheet } = open;
  let said: Record<string, unknown>;
  if (!sheet) said = { refused: `load: ${open.error}` };
  else {
    const answer = ask(sheet, question);
    if (answer.kind === "refusal") said = { refused: answer.reason };
    else {
      const { plan } = answer, name = (col: number | null) => (col === null ? null : sheet.columns[col].name);
      const grouped = plan.kind === "aggregate" && plan.group && !plan.then;
      let checked: string[] | null, unchecked = "";
      try {
        const slip = await receipt(sheet, answer), verdict = await verify(JSON.parse(JSON.stringify(slip)), cells(sheet.table));
        checked = verdict.failed;
      } catch (error) {
        if (!(error instanceof NoReceipt)) throw error;
        checked = null; unchecked = error.message;
      }
      said = {
        reading: answer.reading, shown: answer.figure.text, exact: answer.figure.ratio, name: answer.name, checked, unchecked,
        spec: plan.kind === "aggregate" && !plan.then && !plan.filters.length && !plan.group?.part ? [plan.op, name(plan.col), name(plan.group?.col ?? null)] : null,
        parts: grouped ? [...answer.parts.map((part) => [part.label, part.figure.ratio, part.figure.text]), ...answer.empty.map((label) => [label, null, "No value"])] : null,
        left: answer.left.map((item) => item.text), all: !grouped || answer.partCount === answer.parts.length,
      };
    }
  }
  process.stdout.write(`${JSON.stringify(said)}\n`);
}
