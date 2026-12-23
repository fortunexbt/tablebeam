/** The Model Context Protocol over standard input and output, with three tools.
 *
 * Each message is one line of JSON. Nothing is sent anywhere: files are read from
 * this computer and answers go back to the program that asked.
 */

import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { ask, parseCsv, readTable, Sheet, tableFrom, type Answer, type Refusal } from "../engine/index.ts";
import { NoReceipt, receipt } from "../engine/receipt.ts";
import { explainStream, type Explanation, type SearchReport } from "../engine/reverse/index.ts";
import { fits, readClaim } from "../engine/reverse/claim.ts";
import type { Receipt } from "../verify/verify.ts";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_BUDGET = 3000, MAX_BUDGET = 30000, SHOWN_CELLS = 200;

interface TableInput { path?: string; csv?: string; columns?: string[]; rows?: (string | number | boolean | null)[][] }

const TABLE = {
  type: "object",
  description: "Give one of: path (a CSV, TSV or similar file on this computer), csv (the text itself), or columns with rows.",
  properties: {
    path: { type: "string" },
    csv: { type: "string" },
    columns: { type: "array", items: { type: "string" } },
    rows: { type: "array", items: { type: "array", items: { type: ["string", "number", "boolean", "null"] } } },
  },
};
const QUESTION = { type: "string", description: "One question in plain words that names columns, for example: total sales by region where year is 2024" };
const CLAIMED = {
  description: "The number to explain, as it was written. Give every number from the same answer as a list: together they identify a calculation far better than one.",
  anyOf: [{ type: "string" }, { type: "array", items: { type: "string" }, maxItems: 24 }],
};

export const TOOLS = [
  {
    name: "answer",
    description: "Answer a question about a table exactly, with the cells used and a receipt that can be checked independently. Total rows, blanks and unreadable cells are left out and named. "
      + "If the question has more than one reading, all of them come back with their answers and none is picked. Ask the user which one they meant.",
    inputSchema: { type: "object", properties: { table: TABLE, question: QUESTION }, required: ["table", "question"] },
  },
  {
    name: "check_claim",
    description: "Check a number against a table and a question before you state it. Says whether it matches the exact answer, and if not, which calculations are consistent with it.",
    inputSchema: { type: "object", properties: { table: TABLE, question: QUESTION, claimed: { type: "string", description: "The number to check, as it was written." } }, required: ["table", "question", "claimed"] },
  },
  {
    name: "explain_number",
    description: "Work backwards from a number to the calculations over the table that give it, including common mistakes such as adding a total row. "
      + "Each one comes with the chance that a number like this would match by luck. A match shows what a number is consistent with, not what anyone did.",
    inputSchema: {
      type: "object",
      properties: { table: TABLE, claimed: CLAIMED, question: QUESTION, budget_ms: { type: "number", description: `Time to search, up to ${MAX_BUDGET}. Default ${DEFAULT_BUDGET}.` } },
      required: ["table", "claimed"],
    },
  },
].map((tool) => ({ ...tool, annotations: { readOnlyHint: true, openWorldHint: false } }));

class BadInput extends Error {}

export function loadTable(input: TableInput | undefined): Sheet {
  if (input?.path) return new Sheet(readTable(readFileSync(input.path)));
  if (input?.csv) return new Sheet(parseCsv(input.csv));
  if (input?.columns && input.rows) return new Sheet(tableFrom(input.columns, input.rows.map((row) => row.map((cell) => (cell === null ? "" : String(cell))))));
  throw new BadInput("table needs a path, csv text, or columns with rows.");
}

const header = (sheet: Sheet, col: number) => sheet.columns[col].name;
/** Cells by address, rows counted from 1 with the header left out. */
const cells = (sheet: Sheet, found: [number, number][]) => ({
  count: found.length,
  first: found.slice(0, SHOWN_CELLS).map(([row, col]) => ({ row: row + 1, column: header(sheet, col), text: sheet.table.raw(row, col) })),
});

export async function receiptOf(sheet: Sheet, result: Answer): Promise<{ receipt: Receipt | null; receipt_note?: string }> {
  try { return { receipt: await receipt(sheet, result) }; }
  catch (error) {
    if (error instanceof NoReceipt) return { receipt: null, receipt_note: error.message };
    throw error;
  }
}

function told(sheet: Sheet, result: Answer | Refusal) {
  if (result.kind === "refusal") {
    return {
      status: result.choices.some((choice) => choice.answer) ? "ambiguous" : "refused", reason: result.reason,
      readings: result.choices.map(({ label, question, answer }) => ({ reading: label, ask: question, ...(answer ? { answer: answer.name ?? answer.text, value: answer.text } : {}) })),
    };
  }
  return {
    status: "answered", reading: result.reading, answer: result.name ?? result.figure.text, value: result.figure.text, exact: result.figure.exact,
    ...(result.parts.length ? { groups: result.parts.map((part) => ({ name: part.label, value: part.figure.text })) } : {}),
    rows_used: result.beam.rows.length, columns_used: result.beam.used.map((col) => header(sheet, col)),
    left_out: result.left.map((item) => item.text), notes: result.notes.map((note) => note.text),
    ...(result.decides ? { what_decides_it: result.decides.text } : {}),
  };
}

const shown = (sheet: Sheet, item: Explanation) => ({
  explanation: item.text, kind: item.kind, mistake: item.mistake, value: item.value, corrected: item.corrected, chance_of_a_lucky_match: Number(item.chance.toPrecision(2)),
  cells: cells(sheet, item.cells), cells_that_make_the_difference: cells(sheet, item.blame), program: item.program,
});

export function search(sheet: Sheet, claimed: string | string[], question: string | undefined, budget = DEFAULT_BUDGET): SearchReport {
  const steps = explainStream({ sheet, claimed, question, budgetMs: Math.min(Math.max(budget, 50), MAX_BUDGET) });
  for (;;) { const step = steps.next(); if (step.done) return step.value; }
}

const report = (sheet: Sheet, found: SearchReport) => ({
  verdict: found.reason ?? found.explanations[0].text, conclusive: !found.reason, searched: found.searched, search_finished: found.exhausted,
  explanations: found.explanations.map((item) => shown(sheet, item)),
});

type Arguments = { table?: TableInput; question?: string; claimed?: string | string[]; budget_ms?: number };

export async function call(name: string, input: Arguments): Promise<object> {
  const text = (value: unknown, field: string) => { if (typeof value !== "string" || !value.trim()) throw new BadInput(`${field} is missing.`); return value; };
  if (name === "answer") {
    const question = text(input.question, "question"), sheet = loadTable(input.table), result = ask(sheet, question);
    return { ...told(sheet, result), ...(result.kind === "answer" ? await receiptOf(sheet, result) : {}) };
  }
  if (name === "check_claim") {
    const question = text(input.question, "question"), claimed = text(input.claimed, "claimed"), sheet = loadTable(input.table);
    const result = ask(sheet, question), exact = told(sheet, result);
    if (result.kind === "refusal") return { matches: null, exact, ...report(sheet, search(sheet, claimed, question)) };
    const claim = readClaim(claimed), [n, d] = (result.figure.ratio ?? "").split("/");
    const matches = d && claim.value ? fits(claim, { n: BigInt(n), d: BigInt(d) }) !== null : [result.name, result.figure.text].some((one) => one?.toLowerCase() === claim.text.toLowerCase());
    const base = { matches, exact, ...(await receiptOf(sheet, result)) };
    return matches ? base : { ...base, ...report(sheet, search(sheet, claimed, question)) };
  }
  if (name === "explain_number") {
    const claimed = Array.isArray(input.claimed) ? input.claimed.map(String) : text(input.claimed === undefined ? undefined : String(input.claimed), "claimed");
    const sheet = loadTable(input.table);
    return report(sheet, search(sheet, claimed, input.question, input.budget_ms));
  }
  throw new BadInput(`There is no tool called ${name}.`);
}

interface Message { jsonrpc: "2.0"; id?: string | number | null; method?: string; params?: Record<string, unknown> }

export async function handle(message: Message): Promise<object | null> {
  const { id, method, params = {} } = message;
  const reply = (result: object) => ({ jsonrpc: "2.0", id, result });
  if (id === undefined || id === null) return null;
  switch (method) {
    case "initialize": {
      const asked = String(params.protocolVersion);
      return reply({
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "tablebeam", version: "3.0.0" },
        instructions: "Use answer for any figure taken from a table. Use check_claim before you repeat a number you worked out some other way. When a result is ambiguous, ask which reading was meant.",
      });
    }
    case "ping": return reply({});
    case "tools/list": return reply({ tools: TOOLS });
    case "tools/call": {
      try {
        const result = await call(String(params.name), (params.arguments ?? {}) as Arguments);
        return reply({ content: [{ type: "text", text: JSON.stringify(result, null, 1) }], structuredContent: result, isError: false });
      } catch (error) {
        return reply({ content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true });
      }
    }
    default: return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown method ${method}` } };
  }
}

export async function serveStdio() {
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    let answer: object | null;
    try { answer = await handle(JSON.parse(line) as Message); }
    catch { answer = { jsonrpc: "2.0", id: null, error: { code: -32700, message: "That line isn't JSON." } }; }
    if (answer) process.stdout.write(JSON.stringify(answer) + "\n");
  }
}
