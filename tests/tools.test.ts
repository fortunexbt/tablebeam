import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { call } from "../mcp/server.ts";

const root = fileURLToPath(new URL("..", import.meta.url)), cli = join(root, "cli/tablebeam.ts"), medals = join(root, "web/data/shooting.csv");
const work = mkdtempSync(join(tmpdir(), "tablebeam-"));
after(() => rmSync(work, { recursive: true }));
const run = (...args: string[]) => { const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" }); return { status, stdout, stderr }; };

test("an agent can list the tools and check a claim over stdio", async () => {
  const child = spawn(process.execPath, [cli, "mcp"], { stdio: ["pipe", "pipe", "inherit"] });
  const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
  send({ method: "notifications/initialized" });
  send({ id: 2, method: "tools/list" });
  send({ id: 3, method: "tools/call", params: { name: "check_claim", arguments: { table: { path: medals }, question: "What is the total number of gold medals awarded?", claimed: "66" } } });
  send({ id: 4, method: "tools/call", params: { name: "answer", arguments: { question: "total gold" } } });
  child.stdin.write("not json\n");
  child.stdin.end();
  let text = "";
  for await (const chunk of child.stdout) text += chunk;
  const replies = text.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(replies.map((reply) => reply.id), [1, 2, 3, 4, null]);
  assert.equal(replies[0].result.protocolVersion, "2025-06-18");
  assert.deepEqual(replies[1].result.tools.map((tool: { name: string }) => tool.name), ["answer", "check_claim", "explain_number"]);
  const checked = replies[2].result.structuredContent;
  assert.equal(checked.matches, false);
  assert.equal(checked.exact.answer, "33");
  assert.equal(checked.explanations[0].mistake, "total_row");
  assert.equal(checked.receipt.format, "tablebeam-receipt/1");
  assert.equal(replies[3].result.isError, true);
  assert.equal(replies[4].error.code, -32700);
});

test("an ambiguous question comes back with every reading and no pick", async () => {
  const said = await call("answer", { table: { columns: ["Team", "Rank", "Points"], rows: [["Reds", 1, 90], ["Blues", 2, 80], ["Greens", 3, 70]] }, question: "highest rank" }) as { status: string; readings: { answer: string }[] };
  assert.equal(said.status, "ambiguous");
  assert.deepEqual(said.readings.map((reading) => reading.answer).sort(), ["1", "3"]);
});

test("several numbers from one answer are explained together", async () => {
  const said = await call("explain_number", { table: { path: medals }, claimed: ["66", "64"] }) as { explanations: { mistake: string }[] };
  assert.equal(said.explanations[0].mistake, "total_row");
});

test("a receipt made on the command line verifies there, and a changed table doesn't", () => {
  const slip = join(work, "receipt.json"), changed = join(work, "changed.csv");
  writeFileSync(slip, run("ask", medals, "total gold", "--receipt").stdout);
  const good = run("verify", medals, slip);
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /^Holds\./);
  writeFileSync(changed, readFileSync(medals, "utf8").replace("Venezuela,9", "Venezuela,8"));
  const bad = run("verify", changed, slip);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /isn't the one this receipt was made from/);
});

test("the command line explains a number and says when it can't", () => {
  const found = run("explain", medals, "66", "--question", "total number of gold medals");
  assert.equal(found.status, 0);
  assert.match(found.stdout, /consistent with/i);
  assert.equal(run("explain", medals, "987.65432").status, 2);
  assert.match(run().stdout, /tablebeam ask/);
});
