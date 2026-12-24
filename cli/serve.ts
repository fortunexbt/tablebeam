/** Serves the built page to this computer, and passes questions to a local model if one is set.
 *
 * LLM_BASE_URL points at an OpenAI-compatible server such as LM Studio or Ollama. The model
 * only ever rewrites a question into words the engine knows. The engine still does the work,
 * so a model can't put a number on the page.
 */

import { createServer, type IncomingMessage } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../web/dist/", import.meta.url));
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".csv": "text/csv; charset=utf-8",
  ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json", ".txt": "text/plain; charset=utf-8", ".gz": "application/gzip",
};
const MAX_BODY = 64 * 1024;

const SYSTEM = `Rewrite a question about a table so that it uses only the table's own column names and values, in one of these forms:
total X by Y; average X where Y is Z; how many rows where X is more than N; Y with the most X; share of X where Y is Z; ratio of X to Z.
Keep every condition. Never answer the question and never add a number that isn't in it. Reply with the rewritten question only.`;

async function body(request: IncomingMessage): Promise<string> {
  let text = "";
  for await (const chunk of request) { text += chunk; if (text.length > MAX_BODY) throw new Error("too large"); }
  return text;
}

async function reword(input: string): Promise<string> {
  const { question, columns } = JSON.parse(input) as { question: string; columns: string[] };
  const answer = await fetch(new URL("chat/completions", process.env.LLM_BASE_URL!.replace(/\/?$/, "/")), {
    method: "POST", signal: AbortSignal.timeout(30000),
    headers: { "content-type": "application/json", ...(process.env.LLM_API_KEY ? { authorization: `Bearer ${process.env.LLM_API_KEY}` } : {}) },
    body: JSON.stringify({
      model: process.env.LLM_MODEL || undefined, temperature: 0, max_tokens: 200,
      messages: [{ role: "system", content: SYSTEM }, { role: "user", content: `Columns: ${columns.map((name) => `"${name}"`).join(", ")}\nQuestion: ${question}` }],
    }),
  });
  if (!answer.ok) throw new Error(`the model answered ${answer.status}`);
  const { choices } = await answer.json() as { choices: { message: { content: string } }[] };
  return choices[0].message.content.trim().split("\n").at(-1)!.replace(/^["']|["']$/g, "").slice(0, 300);
}

/** Resolves once it is listening. The server then keeps the process alive. */
export function serve(port: number, host: string): Promise<void> {
  const model = !!process.env.LLM_BASE_URL;
  const server = createServer(async (request, response) => {
    const send = (status: number, type: string, content: string | Buffer) => {
      response.writeHead(status, { "content-type": type, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-cache" });
      response.end(request.method === "HEAD" ? undefined : content);
    };
    try {
      const path = decodeURIComponent(new URL(request.url ?? "/", "http://local").pathname);
      if (path === "/healthz") return send(200, "text/plain", "ok");
      if (path === "/api/reword") {
        // A page on another site could reach a server on this computer, so only this page's own requests count.
        const origin = request.headers.origin;
        if (!model || request.method !== "POST" || (origin && new URL(origin).host !== request.headers.host)) return send(404, "text/plain", "Not found");
        try { return send(200, "application/json", JSON.stringify({ question: await reword(await body(request)) })); }
        catch (error) { return send(502, "application/json", JSON.stringify({ error: `The local model didn't help: ${error instanceof Error ? error.message : error}` })); }
      }
      if (request.method !== "GET" && request.method !== "HEAD") return send(405, "text/plain", "Method not allowed");
      const file = join(ROOT, normalize(path === "/" ? "/index.html" : extname(path) ? path : `${path}.html`));
      if (!file.startsWith(ROOT)) return send(404, "text/plain", "Not found");
      const content = await readFile(file);
      const type = TYPES[extname(file)] ?? "application/octet-stream";
      return send(200, type, model && file.endsWith("index.html") ? content.toString().replace("<html ", "<html data-model ") : content);
    } catch { return send(404, "text/html; charset=utf-8", await readFile(join(ROOT, "404.html")).catch(() => "Not found")); }
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, host, () => { process.stdout.write(`Tablebeam is at http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}${model ? ", with questions reworded by a local model" : ""}\n`); resolve(); });
  });
}
