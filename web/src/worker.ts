import { ask, readTable, Sheet, TableError } from "../../engine/index.ts";
import { NoReceipt, receipt } from "../../engine/receipt.ts";
import { explainStream } from "../../engine/reverse/index.ts";
import { reportForPage, type Ask, type Reply } from "./protocol.ts";
import { answerForPage, describeTable, measure } from "./work.ts";

let sheet: Sheet | null = null;
/** A newer search ends the one before it. */
let searching = 0;

const post = (reply: Reply) => self.postMessage(reply);
const breathe = () => new Promise<void>((resolve) => { const { port1, port2 } = new MessageChannel(); port1.onmessage = () => { port1.close(); resolve(); }; port2.postMessage(0); });

async function run(message: Ask): Promise<unknown> {
  if (message.do === "open") {
    searching++;
    const next = new Sheet(readTable(new Uint8Array(message.bytes)));
    sheet = next;
    return { buffers: next.table.buffers, info: describeTable(next) };
  }
  if (!sheet) throw new TableError("No table is open.");
  const open = sheet;
  if (message.do === "ask") return answerForPage(open, message.question);
  if (message.do === "measure") return measure(open, message.col, message.from, message.to);
  if (message.do === "receipt") {
    const result = ask(open, message.question);
    if (result.kind === "refusal") return { json: null, note: result.reason };
    try { return { json: JSON.stringify(await receipt(open, result), null, 1), note: "" }; }
    catch (error) { if (error instanceof NoReceipt) return { json: null, note: error.message }; throw error; }
  }
  const mine = ++searching, started = performance.now();
  const steps = explainStream({ sheet: open, claimed: message.claimed.length > 1 ? message.claimed : message.claimed[0], question: message.question, budgetMs: message.budget });
  for (;;) {
    const step = steps.next(), report = reportForPage(step.value, performance.now() - started);
    if (mine !== searching) return null;
    if (step.done) return report;
    if (report.explanations.length) post({ id: message.id, ok: true, value: report, more: true });
    await breathe();
  }
}

self.onmessage = async ({ data }: MessageEvent<Ask>) => {
  try { post({ id: data.id, ok: true, value: await run(data) }); }
  catch (error) {
    if (!(error instanceof TableError)) console.error(error);
    post({ id: data.id, ok: false, error: error instanceof TableError ? error.message : "Something went wrong inside the engine. The table is still open." });
  }
};
