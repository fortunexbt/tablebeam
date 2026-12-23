#!/usr/bin/env node
/** tablebeam ask | explain | verify | mcp | serve */

import { readFileSync } from "node:fs";
import { ask, readTable, Sheet } from "../engine/index.ts";
import { receiptOf, search, serveStdio } from "../mcp/server.ts";
import { verify, type Receipt } from "../verify/verify.ts";
import { serve } from "./serve.ts";

const HELP = `tablebeam ask <file.csv> "<question>" [--receipt]   answer exactly, with the rows used
tablebeam explain <file.csv> <number>... [--question "<question>"]   what a number is consistent with
tablebeam verify <file.csv> <receipt.json>             redo a receipt without the engine
tablebeam mcp                                          the same tools for an AI agent, over stdio
tablebeam serve [--port 8501] [--host 127.0.0.1]       the page, on this computer`;

const print = (text: string) => process.stdout.write(text + "\n");
const [command, ...rest] = process.argv.slice(2);
const flags = new Map<string, string>(), words: string[] = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === "--receipt") flags.set("receipt", "yes");
  else if (rest[i].startsWith("--")) flags.set(rest[i].slice(2), rest[++i] ?? "");
  else words.push(rest[i]);
}
const open = (path: string) => new Sheet(readTable(readFileSync(path)));
const rowsOf = ({ table }: Sheet) => Array.from({ length: table.rows }, (_, row) => table.headers.map((_, col) => table.raw(row, col)));

async function main(): Promise<number> {
  const [file, ...others] = words;
  if (command === "mcp") { await serveStdio(); return 0; }
  if (command === "serve") { await serve(Number(flags.get("port") ?? 8501), flags.get("host") ?? "127.0.0.1"); return 0; }
  if (command === "ask" && file && others.length) {
    const sheet = open(file), result = ask(sheet, others.join(" "));
    if (result.kind === "refusal") {
      print(result.reason);
      for (const { question, answer } of result.choices) print(`  ${question}${answer ? `: ${answer.name ? `${answer.name}, ` : ""}${answer.text}` : ""}`);
      return 2;
    }
    if (flags.has("receipt")) {
      const made = await receiptOf(sheet, result);
      print(made.receipt ? JSON.stringify(made.receipt, null, 1) : made.receipt_note!);
      return made.receipt ? 0 : 2;
    }
    print(`${result.name ? `${result.name}, ` : ""}${result.figure.text}`);
    if (!result.figure.complete) print(`exactly ${result.figure.exact}`);
    for (const part of result.parts) print(`  ${part.label}: ${part.figure.text}`);
    print(`${result.reading}, from ${result.beam.rows.length.toLocaleString("en-US")} of ${sheet.table.rows.toLocaleString("en-US")} rows`);
    for (const item of [...result.left, ...result.notes]) print(`- ${item.text}`);
    if (result.decides) print(`- ${result.decides.text}`);
    return 0;
  }
  if (command === "explain" && file && others.length) {
    const report = search(open(file), others.length === 1 ? others[0] : others, flags.get("question"), 10000);
    if (report.reason) print(report.reason);
    for (const item of report.explanations) print(`${item.text}\n  ${item.kind.replace("_", " ")}, ${(item.chance * 100).toPrecision(2)}% chance of a lucky match, ${item.cells.length} cells`);
    return report.reason ? 2 : 0;
  }
  if (command === "verify" && file && others.length === 1) {
    const { table } = open(file), sheet = open(file);
    const verdict = await verify(JSON.parse(readFileSync(others[0], "utf8")) as Receipt, { columns: table.headers, rows: rowsOf(sheet) });
    print(verdict.ok ? `Holds. ${verdict.cells.toLocaleString("en-US")} cells read, all ${verdict.rows.toLocaleString("en-US")} rows accounted for.` : "Doesn't hold.");
    for (const line of verdict.failed) print(`- ${line}`);
    for (const line of verdict.trusted) print(`- On trust: ${line}`);
    return verdict.ok ? 0 : 1;
  }
  print(HELP);
  return command && command !== "help" ? 1 : 0;
}

try { process.exitCode = await main(); }
catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
