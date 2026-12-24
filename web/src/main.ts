import { csvField, Table } from "../../engine/csv.ts";
import { Beam, type Source } from "./beam.ts";
import { Grid, SUN, WARM, type Picked } from "./grid.ts";
import type { Ask, PageAnswer, PageReport, Reply, TableInfo, Told } from "./protocol.ts";
import { answerLight, fold, marks, numbersIn, odds, tellAnswer, tellClaim, type Light, type Story } from "./story.ts";

interface Case { id: string; table: string; claimed: string; question: string; who: string; note: string }
interface Source_ { file: string; name: string; credit: string; url: string }
export interface Boot { cases: Case[]; tables: Record<string, Source_>; info: TableInfo; answer: PageAnswer; report: PageReport }

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const boot = JSON.parse($("boot").textContent!) as Boot;
const [question, claim, ghost, who, finding, oddsLine, offers, other, told, claims] =
  [$<HTMLTextAreaElement>("question"), $<HTMLInputElement>("claim"), $("ghost"), $("who"), $("finding"), $("odds"), $("offers"), $<HTMLButtonElement>("other"), $("told"), $("claims")];
const menu = $("menu"), still = matchMedia("(prefers-reduced-motion: reduce)");

// ---- the engine, in its worker

const worker = new Worker("/worker.js", { type: "module" });
const waiting = new Map<number, { done: (value: never) => void; failed: (error: Error) => void; more?: (value: never) => void }>();
let calls = 0;
worker.onmessage = ({ data }: MessageEvent<Reply>) => {
  const call = waiting.get(data.id);
  if (!call) return;
  if (!data.ok) { waiting.delete(data.id); call.failed(new Error(data.error)); return; }
  if (data.more) { call.more?.(data.value as never); return; }
  waiting.delete(data.id);
  call.done(data.value as never);
};
type Without<T> = T extends unknown ? Omit<T, "id"> : never;
function engine<K extends Ask["do"]>(message: Extract<Without<Ask>, { do: K }>, more?: (value: Told[K]) => void, transfer: Transferable[] = []): Promise<Told[K]> {
  const id = ++calls;
  return new Promise((done, failed) => {
    waiting.set(id, { done, failed, more });
    worker.postMessage({ ...message, id }, transfer);
  });
}

// ---- what is on the page

const state = {
  table: null as Table | null, info: boot.info, source: null as Source_ | null, name: "", tableId: "", caseId: "",
  question: "", claimed: [] as string[], who: "",
  answer: null as PageAnswer | null, report: null as PageReport | null, pick: 0, part: 0,
  /** The big number is the table's own answer and not a claim. */
  ours: false,
  /** Which of the two numbers is shining. */
  second: false, folded: true, asked: 0,
};
let story: Story | null = null, light: Light = { warm: [], sun: [] }, lit: Uint8Array | null = null;

const grid = new Grid($("grid")), beam = new Beam($<HTMLCanvasElement>("light"));
grid.onMove = () => beam.draw();
beam.scene = () => {
  if (!story || !state.table) return null;
  const from = (element: Element, kind: number): Source => { const box = element.getBoundingClientRect(); return { left: box.left + box.width * 0.02, right: box.right - box.width * 0.02, y: box.bottom - box.height * 0.1, light: kind }; };
  const sources = state.second ? [from(other.querySelector("strong")!, SUN)] : [from(ghost, story.tone === "right" ? SUN : WARM)];
  if (!state.second && story.tone !== "right" && !light.warm.length) sources[0].light = SUN;
  const box = $("grid").getBoundingClientRect();
  return { sources, targets: grid.lit(), clip: new DOMRect(box.left, box.top + 38, box.width, box.height - 38) };
};
addEventListener("resize", () => { fit(); beam.draw(); });
void document.fonts.ready.then(() => { grid.measure(); grid.render(); });

function fit() {
  ghost.textContent = claim.value || claim.placeholder;
  $("numeral").style.setProperty("--digits", String(Math.max(3, [...ghost.textContent].reduce((sum, char) => sum + (/[.,'’ ]/.test(char) ? 0.45 : 1), 0))));
  if (!CSS.supports("field-sizing", "content")) { question.style.height = "auto"; question.style.height = `${question.scrollHeight}px`; }
}

/** The big number is somebody's claim again. */
function unclaim() { state.ours = false; document.body.classList.remove("right"); }

/** Shows a story: its words, its light and the rows worth seeing. */
function show(next: Story, travel: boolean) {
  story = next;
  told.classList.remove("waiting");
  finding.textContent = next.finding;
  oddsLine.textContent = [next.odds, state.claimed.length ? "" : next.details[0] ?? "", next.tone === "unsure" ? next.details[0] ?? "" : ""].filter(Boolean).join(" ");
  other.hidden = !next.other;
  if (next.other) {
    other.querySelector("strong")!.textContent = next.other.text;
    other.querySelector("span")!.textContent = state.second ? `${next.other.label}. Back to ${claim.value}` : next.other.label;
  }
  other.setAttribute("aria-pressed", String(state.second));
  offers.hidden = !next.offers.length;
  offers.replaceChildren(...next.offers.map((offer) => {
    const item = document.createElement("li"), button = document.createElement("button"), label = document.createElement("span");
    button.type = "button";
    label.textContent = offer.label;
    if (offer.value) { const value = document.createElement("strong"); value.textContent = offer.value; button.append(value); }
    button.append(label);
    button.onclick = () => { if (!offer.question) { shine(offer.light!, true); return; } question.value = offer.question; fit(); void ask(); };
    if (offer.light) button.onpointerenter = button.onfocus = () => shine(offer.light!, false, true);
    item.append(button);
    return item;
  }));
  if (document.documentElement.dataset.model !== undefined && state.answer?.kind === "refusal" && state.answer.span) offers.append(rewordOffer());
  document.body.classList.toggle("right", next.tone === "right");
  if (!state.claimed.length) { state.ours = true; claim.value = next.figure; }
  who.textContent = state.claimed.length ? state.who || "The number you were given" : next.whose;
  const count = state.report?.explanations.length ?? 0;
  $("more").textContent = state.claimed.length && count > 1 ? `${count - 1} other ${count === 2 ? "calculation gives" : "calculations give"} this` : "What was used and left out";
  $("more").hidden = !state.answer && !state.report;
  fit();
  shine(state.second && next.other ? next.other.light : next.light, travel);
}

function shine(next: Light, travel: boolean, only = false) {
  const { table, info } = state;
  if (!table) return;
  // The search reports early and again when it's done. The second report mustn't cut the light short.
  if (!travel && !only && next !== light && $("grid").classList.contains("arriving")) {
    if (JSON.stringify(next) === JSON.stringify(light)) return;
    travel = true;
  }
  light = next;
  lit = marks(next, info.rows, info.columns.length);
  const order = state.folded ? fold(lit, info.rows, info.columns.length) : null;
  $("grid").classList.toggle("folded", !!order);
  const can = !!fold(lit, info.rows, info.columns.length), button = $("fold");
  button.hidden = !can;
  button.setAttribute("aria-pressed", String(!!order));
  button.textContent = order ? `Show all ${info.rows.toLocaleString("en-US")} rows` : "Show only the lit rows";
  let start: number | undefined;
  if (!order) {
    const kind = next.warm.length ? WARM : SUN, cols = info.columns.length;
    const first = lit.indexOf(kind);
    if (first >= 0 && travel) start = Math.max(0, Math.floor(first / cols) - 3);
    if (first >= 0 && travel && Math.floor(first / cols) < 6) start = 0;
  } else if (travel) start = 0;
  const root = $("grid");
  root.classList.toggle("arriving", travel);
  root.classList.remove("landed");
  if (travel) { const [shown] = next.warm.length ? next.warm : next.sun; if (shown) grid.reveal(shown[1]); }
  grid.light(lit, order, start);
  if (travel) beam.travel(still.matches, () => { root.classList.add("landed"); root.classList.remove("arriving"); setTimeout(() => root.classList.remove("landed"), 260); });
  else if (!only) beam.travel(true, () => {});
  else beam.draw();
}

function retell(travel: boolean) {
  if (state.claimed.length) {
    if (!state.report) return;
    let next = tellClaim(state.claimed, state.answer, state.report, state.pick);
    const part = state.report.explanations[state.pick]?.parts?.[state.part];
    if (part) {
      const gone = new Set(part.blame.map(([row, col]) => `${row},${col}`));
      const together = /^All [^.]+\. /.exec(state.report.explanations[state.pick].text)?.[0] ?? "";
      next = { ...next, finding: together + part.text.replace(/ Without the slip it comes to .+$/, ""), light: { warm: part.blame.length ? part.blame : part.cells, sun: part.blame.length ? part.cells.filter(([row, col]) => !gone.has(`${row},${col}`)) : [] },
        other: part.corrected ? { text: part.corrected, label: "without the slip", light: { warm: [], sun: part.cells.filter(([row, col]) => !gone.has(`${row},${col}`)) } } : null };
      if (state.report.reason) next.odds = state.report.reason;
    }
    show(next, travel);
  } else if (state.answer) show(tellAnswer(state.answer), travel);
}

/** Puts the question and the number to the engine. */
async function ask(from: { quietly?: boolean } = {}) {
  const mine = ++state.asked;
  state.question = question.value.trim();
  if (state.claimed.length < 2) state.claimed = claim.value.trim() && !state.ours ? [claim.value.trim()] : [];
  state.pick = 0; state.part = 0; state.second = false;
  if (!from.quietly) { state.answer = null; state.report = null; remember(); }
  drawClaims();
  if (!state.question && !state.claimed.length) { blank(); return; }
  if (!from.quietly) told.classList.add("waiting");
  try {
    const answer = state.question ? await engine({ do: "ask", question: state.question }) : null;
    if (mine !== state.asked) return;
    state.answer = answer;
    if (!state.claimed.length) { retell(!from.quietly); return; }
    let shown = !!from.quietly;
    const report = await engine({ do: "explain", claimed: state.claimed, question: state.question, budget: 6000 }, (part) => {
      if (mine !== state.asked || from.quietly || part.reason) return;
      state.report = part; retell(!shown); shown = true;
    });
    if (mine !== state.asked || !report) return;
    const before = JSON.stringify(state.report?.explanations[0]);
    state.report = report;
    if (from.quietly && before === JSON.stringify(report.explanations[0])) return;
    retell(!shown);
  } catch (error) { if (mine === state.asked) say((error as Error).message); }
}

function blank() {
  unclaim();
  who.textContent = "A number you were given";
  claim.value = ""; finding.textContent = "Type the number and it is searched for. Or ask the table a question, or click a column.";
  oddsLine.textContent = ""; other.hidden = true; offers.hidden = true; $("more").hidden = true; $("fold").hidden = true;
  story = null; light = { warm: [], sun: [] }; lit = null;
  fit(); grid.light(null, null, 0); beam.draw();
}

function drawClaims() {
  claims.hidden = state.claimed.length < 2;
  if (claims.hidden) { claims.replaceChildren(); return; }
  claims.replaceChildren(...state.claimed.map((text, i) => {
    const button = document.createElement("button");
    button.type = "button"; button.textContent = text; button.setAttribute("aria-pressed", String(i === state.part));
    button.onclick = () => { state.part = i; state.second = false; claim.value = text; drawClaims(); retell(true); };
    return button;
  }));
}

// ---- tables

async function load(bytes: ArrayBuffer, name: string, source: Source_ | null, tableId = "") {
  const mine = ++state.asked, { buffers, info } = await engine({ do: "open", bytes }, undefined, [bytes]);
  if (mine !== state.asked) return false;
  Object.assign(state, { table: new Table(buffers), info, source, name, tableId, answer: null, report: null });
  const title = $("table-name");
  title.textContent = `${name}, ${info.rows.toLocaleString("en-US")} rows. `;
  if (source) { const link = document.createElement("a"); link.href = source.url; link.textContent = source.credit; title.append(link); }
  grid.open(state.table!, info);
  return true;
}

async function fetchTable(id: string): Promise<ArrayBuffer> {
  const response = await fetch(`/data/${boot.tables[id].file}`);
  if (!response.ok) throw new Error("That table didn't load. Check the connection and try again.");
  const bytes = await response.arrayBuffer(), start = new Uint8Array(bytes, 0, 2);
  if (start[0] !== 0x1f || start[1] !== 0x8b) return bytes;
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

function press(caseId: string, tableId = "") {
  state.caseId = caseId;
  document.querySelectorAll<HTMLElement>(".cases button").forEach((button) => {
    const on = caseId ? button.dataset.case === caseId : button.dataset.table === tableId;
    button.setAttribute("aria-pressed", String(on));
    if (on && button.offsetLeft + button.offsetWidth > button.parentElement!.scrollLeft + button.parentElement!.clientWidth) button.scrollIntoView({ inline: "center", block: "nearest" });
  });
}

async function openTable(id: string, set: { question: string; claimed: string[]; who?: string; caseId?: string }) {
  press(set.caseId ?? "", id);
  told.classList.add("waiting");
  try {
    if (state.tableId !== id && !(await load(await fetchTable(id), boot.tables[id].name, boot.tables[id], id))) return;
    question.value = set.question; state.claimed = set.claimed; state.who = set.who ?? ""; state.folded = true;
    claim.value = set.claimed[0] ?? "";
    unclaim();
    fit();
    await ask();
  } catch (error) { say((error as Error).message); }
}
const openCase = (id: string) => {
  const found = boot.cases.find((item) => item.id === id);
  return found ? openTable(found.table, { question: found.question, claimed: [found.claimed], who: found.who, caseId: id }) : undefined;
};
const STARTERS: Record<string, string> = { earthquakes: "average magnitude where region is Japan", exoplanets: "how many rows by discovery method", penguins: "average body mass g by species" };

document.querySelector(".cases")!.addEventListener("click", (event) => {
  const { case: id, table } = (event.target as Element).closest<HTMLElement>("button")?.dataset ?? {};
  if (id) void openCase(id);
  else if (table) void openTable(table, { question: STARTERS[table] ?? "", claimed: [] });
});

/** The page's address holds the table, question and number, never the cells of a file of yours. */
function remember() {
  if (!state.tableId) { history.replaceState(null, "", location.pathname); return; }
  const found = boot.cases.find((item) => item.id === state.caseId);
  const same = found && found.table === state.tableId && found.question === state.question && state.claimed.join() === found.claimed;
  if (!same) press("", state.tableId);
  const hash = same ? (found.id === boot.cases[0].id ? "" : `#case=${found.id}`) : `#${new URLSearchParams([["table", state.tableId], ["q", state.question], ...state.claimed.map((text) => ["n", text])])}`;
  history.replaceState(null, "", location.pathname + hash);
}
function recall(): boolean {
  const set = new URLSearchParams(location.hash.slice(1)), id = set.get("case"), table = set.get("table");
  if (id && boot.cases.some((item) => item.id === id)) { void openCase(id); return true; }
  if (table && Object.hasOwn(boot.tables, table)) { void openTable(table, { question: set.get("q") ?? "", claimed: set.getAll("n") }); return true; }
  return false;
}
addEventListener("hashchange", () => recall());

// ---- the desk

$("form").addEventListener("submit", (event) => { event.preventDefault(); void ask(); });
question.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); question.blur(); void ask(); } });
question.addEventListener("input", fit);
let typing = 0;
claim.addEventListener("input", () => {
  unclaim();
  state.claimed = claim.value.trim() ? [claim.value.trim()] : []; state.who = "";
  who.textContent = "The number you were given";
  fit(); clearTimeout(typing);
  typing = window.setTimeout(() => void ask(), 380);
});
claim.addEventListener("focus", () => claim.select());
claim.addEventListener("paste", (event) => {
  const text = event.clipboardData?.getData("text/plain") ?? "";
  if (numbersIn(text).length < 2) return;
  event.preventDefault();
  openAnswer(text);
});
other.addEventListener("click", () => { state.second = !state.second; retell(true); });
$("fold").addEventListener("click", () => { state.folded = !state.folded; shine(light, false); const first = lit && !state.folded ? lit.findIndex((mark) => mark > 0) : -1; if (first >= 0) grid.scrollTo(Math.floor(first / state.info.columns.length), !still.matches); });

function rewordOffer(): HTMLElement {
  const item = document.createElement("li"), button = document.createElement("button"), label = document.createElement("span");
  button.type = "button"; label.textContent = "Let the local model put it in the table’s words"; button.append(label);
  button.onclick = async () => {
    button.disabled = true;
    const response = await fetch("/api/reword", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: state.question, columns: state.info.columns.map((column) => column.name) }) });
    const found = await response.json() as { question?: string; error?: string };
    if (found.question) { question.value = found.question; fit(); void ask(); } else { say(found.error ?? "The local model didn’t answer."); button.disabled = false; }
  };
  item.append(button);
  return item;
}

// ---- asking by pointing at the table

function openMenu(near: HTMLElement, items: (HTMLElement | null)[]) {
  menu.replaceChildren(...items.filter((item) => item !== null));
  if (!menu.matches(":popover-open")) menu.showPopover();
  const box = near.getBoundingClientRect(), { offsetWidth: width, offsetHeight: height } = menu;
  const top = box.bottom + 6 + height > innerHeight - 8 ? Math.max(8, box.top - height - 6) : box.bottom + 6;
  menu.style.left = `${Math.min(Math.max(8, box.left), innerWidth - width - 8)}px`;
  menu.style.top = `${top}px`;
}
function choice(text: string, act: () => void): HTMLElement {
  const button = document.createElement("button");
  button.type = "button"; button.textContent = text;
  button.onclick = () => { menu.hidePopover(); act(); };
  return button;
}
const put = (text: string) => { question.value = text; state.claimed = []; claim.value = ""; state.who = ""; unclaim(); fit(); void ask(); };
const line = (text: string) => { const p = document.createElement("p"); p.textContent = text; return p; };

grid.onHeader = (col, element) => {
  const column = state.info.columns[col], { say: name } = column, asked = (text: string) => choice(text, () => put(text));
  const measure = state.answer?.kind === "answer" && !state.answer.partCount && state.answer.beam.used.length === 1 ? state.info.columns[state.answer.beam.used[0]] : null;
  if (column.type === "number" && column.adds) openMenu(element, [`Total ${name}`, `Average ${name}`, `Median ${name}`, `Highest ${name}`, `Lowest ${name}`].map(asked));
  else if (column.type === "empty") openMenu(element, [line(`${column.name} is empty.`)]);
  else {
    openMenu(element, [
      asked(`How many rows by ${column.type === "date" ? `year of ${name}` : name}`),
      measure?.adds ? asked(`Total ${measure.say} by ${column.type === "date" ? `year of ${name}` : name}`) : null,
      measure?.adds ? asked(`Average ${measure.say} by ${column.type === "date" ? `year of ${name}` : name}`) : null,
      column.type === "text" ? asked(`How many different ${name}`) : null,
      column.type === "date" ? asked(`Latest ${name}`) : null, column.type === "date" ? asked(`Earliest ${name}`) : null,
      column.type === "number" ? asked(`Highest ${name}`) : null, column.type === "number" ? asked(`Lowest ${name}`) : null,
    ]);
  }
};
const quoted = (text: string) => (/^[\p{L}\p{N}][\p{L}\p{N} .'-]*$/u.test(text) && !/\b(and|or|by|where|in|is)\b/i.test(text) ? text : `"${text.replaceAll('"', "")}"`);
grid.onCell = ({ row, col, element }: Picked) => {
  const column = state.info.columns[col], text = state.table!.raw(row, col).replace(/\s+/g, " ").trim();
  if (!text) { openMenu(element, [line("This cell is empty."), choice(`How many rows where ${column.say} is blank`, () => put(`How many rows where ${column.say} is blank`))]); return; }
  const test = column.type === "number" ? `${column.say} is ${text}` : `${column.say} is ${quoted(text)}`;
  const asked = question.value.trim(), narrowed = asked && state.answer?.kind === "answer" && !/\bwhere\b/i.test(state.answer.reading) ? `${state.answer.reading} where ${test}` : null;
  openMenu(element, [
    text.length > 24 ? line(text) : null,
    narrowed ? choice(narrowed, () => put(narrowed)) : null,
    choice(`How many rows where ${test}`, () => put(`How many rows where ${test}`)),
    column.type === "number" ? choice(`Explain ${text} from the rest of the table`, () => { claim.value = text; state.claimed = [text]; state.who = ""; question.value = ""; unclaim(); fit(); void ask(); }) : null,
  ]);
};
let stretching = 0;
grid.onStretch = async (col, from, to, element, done) => {
  const mine = ++stretching, found = await engine({ do: "measure", col, from, to });
  if (mine !== stretching) return;
  if (!found) { if (done) grid.clear(); return; }
  const list = document.createElement("dl");
  for (const [name, value] of [["Total", found.sum], ["Average", found.mean], ["Numbers", found.count.toLocaleString("en-US")]]) {
    const dt = document.createElement("dt"), dd = document.createElement("dd");
    dt.textContent = name; dd.textContent = value; list.append(dt, dd);
  }
  openMenu(element, [list, found.summaries.length ? line(`Row ${found.summaries[0] + 1} is a total of other rows, so this counts them twice.`) : null]);
};
menu.addEventListener("toggle", (event) => { if ((event as ToggleEvent).newState === "closed") grid.clear(); });
$("grid").querySelector(".scroller")!.addEventListener("scroll", () => { if (menu.matches(":popover-open")) menu.hidePopover(); }, { passive: true });

// ---- dialogs

const opener = $<HTMLDialogElement>("opener"), answerBox = $<HTMLDialogElement>("answer"), detail = $<HTMLDialogElement>("detail");
for (const dialog of [opener, answerBox, detail]) dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
$("open").addEventListener("click", () => { $("open-trouble").textContent = ""; opener.showModal(); });

async function useOwn(bytes: ArrayBuffer, name: string) {
  if (!(await load(bytes, name, null))) return;
  press(""); state.claimed = []; question.value = ""; claim.value = "";
  history.replaceState(null, "", location.pathname);
  opener.close();
  blank(); drawClaims();
  claim.focus();
}
async function useFile(file: File) {
  try { await useOwn(await file.arrayBuffer(), file.name); }
  catch (error) { $("open-trouble").textContent = (error as Error).message; if (!opener.open) opener.showModal(); }
}
$<HTMLInputElement>("file").addEventListener("change", (event) => { const input = event.target as HTMLInputElement, [file] = input.files ?? []; if (file) void useFile(file); input.value = ""; });
opener.querySelector("form")!.addEventListener("submit", (event) => {
  if ((event as SubmitEvent).submitter?.getAttribute("value") !== "use") return;
  event.preventDefault();
  void (async () => {
    const text = $<HTMLTextAreaElement>("paste-table").value, trouble = $("open-trouble");
    trouble.textContent = "";
    if (!text.trim()) { trouble.textContent = "Paste some cells first, or choose a file."; return; }
    try {
      const link = /^\s*https:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]+)[^\s]*?(?:[#?&]gid=(\d+))?[^\s]*\s*$/.exec(text);
      if (link) {
        const response = await fetch(`https://docs.google.com/spreadsheets/d/${link[1]}/export?format=csv${link[2] ? `&gid=${link[2]}` : ""}`).catch(() => null);
        if (!response?.ok || !/csv/.test(response.headers.get("content-type") ?? "")) throw new Error("That sheet isn’t open to anyone with the link. Change its sharing, or download it as CSV and open the file.");
        await useOwn(await response.arrayBuffer(), "Google Sheet");
      } else await useOwn(new TextEncoder().encode(text).buffer as ArrayBuffer, "Pasted table");
    } catch (error) { trouble.textContent = (error as Error).message; }
  })();
});
document.addEventListener("dragover", (event) => { if (event.dataTransfer?.types.includes("Files")) { event.preventDefault(); document.body.classList.add("dropping"); } });
document.addEventListener("dragleave", (event) => { if (!event.relatedTarget) document.body.classList.remove("dropping"); });
document.addEventListener("drop", (event) => { document.body.classList.remove("dropping"); const file = event.dataTransfer?.files[0]; if (file) { event.preventDefault(); void useFile(file); } });

const answerText = $<HTMLTextAreaElement>("answer-text"), found = $("found");
function openAnswer(text = "") { answerText.value = text; findNumbers(); answerBox.showModal(); }
function findNumbers() {
  const numbers = numbersIn(answerText.value, question.value);
  found.hidden = !numbers.length;
  found.replaceChildren(found.querySelector("legend")!, ...numbers.map((number) => {
    const label = document.createElement("label"), input = document.createElement("input");
    input.type = "checkbox"; input.value = number.text; input.checked = number.likely;
    label.append(input, number.text);
    return label;
  }));
  tally();
}
const ticked = () => [...found.querySelectorAll<HTMLInputElement>("input:checked")].map((input) => input.value);
function tally() { const { length } = ticked(), button = $<HTMLButtonElement>("use-answer"); button.disabled = !length; button.textContent = length ? `Explain ${length === 1 ? "1 number" : `${length} numbers`}` : "Explain"; }
$("paste").addEventListener("click", () => openAnswer());
answerText.addEventListener("input", findNumbers);
found.addEventListener("change", tally);
answerBox.querySelector("form")!.addEventListener("submit", (event) => {
  if ((event as SubmitEvent).submitter?.getAttribute("value") !== "use") return;
  state.claimed = ticked(); state.who = ""; claim.value = state.claimed[0];
  unclaim();
  fit(); void ask();
});

$("more").addEventListener("click", () => {
  const body = $("detail-body"), parts: HTMLElement[] = [], section = (title: string, items: HTMLElement[]) => {
    if (!items.length) return;
    const heading = document.createElement("h3"), list = document.createElement("ul");
    heading.textContent = title; list.append(...items); parts.push(heading, list);
  };
  const item = (text: string, small = "", act?: () => void) => {
    const li = document.createElement("li"), holder = act ? document.createElement("button") : document.createElement("span");
    holder.textContent = text;
    if (act) { (holder as HTMLButtonElement).type = "button"; holder.onclick = () => { detail.close(); act(); }; }
    li.append(holder);
    if (small) { const note = document.createElement("small"); note.textContent = small; li.append(note); }
    return li;
  };
  const { report, answer } = state;
  if (state.claimed.length && report) {
    section("Calculations that give this number", report.explanations.map((one, i) => item(one.text, odds(one.chance), () => { state.pick = i; state.part = 0; state.second = false; retell(true); })));
    parts.push(line(`I tried ${report.searched.toLocaleString("en-US")} calculations${report.exhausted ? ", all I know how to try" : " and ran out of time"}. A match shows what a number is consistent with. It doesn’t show what anyone did.`));
  }
  if (answer?.kind === "answer") {
    section(state.claimed.length ? `What the table says: ${answer.name ?? answer.figure.text}` : "How it was worked out", [
      item(`${answer.reading}, from ${answer.beam.rows.length.toLocaleString("en-US")} of ${state.info.rows.toLocaleString("en-US")} rows.`, answer.working ?? ""),
      ...(answer.figure.complete ? [] : [item(`Exactly, ${answer.figure.exact}.`)]), ...answer.left.map((one) => item(`Left out: ${one.text}`)), ...answer.notes.map((one) => item(one.text)), ...(answer.decides ? [item(answer.decides.text)] : []),
    ]);
    section("Groups", answer.parts.slice(0, 60).map((part) => item(`${part.label}: ${part.figure.text}`, "", () => shine({ warm: [], sun: part.beam.rows.flatMap((row) => (answer.beam.used.length ? answer.beam.used : answer.beam.chose).map((col): [number, number] => [row, col])) }, true))));
  }
  const note = boot.cases.find((one) => one.id === state.caseId)?.note;
  if (note) parts.push(line(note));
  body.replaceChildren(...parts);
  $("save-receipt").hidden = answer?.kind !== "answer";
  detail.showModal();
});
function save(text: string, name: string, type: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type })); link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}
$("save-rows").addEventListener("click", () => {
  const { table, info } = state, cols = info.columns.length;
  if (!table || !lit) return;
  const rows: string[] = [["row", ...table.headers].map(csvField).join(",")];
  for (let row = 0; row < info.rows; row++) if (lit.subarray(row * cols, (row + 1) * cols).some(Boolean)) rows.push([String(row + 1), ...table.headers.map((_, col) => table.raw(row, col))].map(csvField).join(","));
  save(rows.join("\r\n") + "\r\n", "lit-rows.csv", "text/csv");
});
$("save-receipt").addEventListener("click", async () => {
  const { json, note } = await engine({ do: "receipt", question: state.question });
  if (json) save(json, "receipt.json", "application/json"); else say(note);
});

let hush = 0;
function say(text: string) { const toast = $("toast"); toast.textContent = text; toast.classList.add("on"); clearTimeout(hush); hush = window.setTimeout(() => toast.classList.remove("on"), 5200); told.classList.remove("waiting"); }

// ---- first screen: already on the page, so show its light at once and check it quietly

async function start() {
  if (recall()) return;
  const [first] = boot.cases, source = boot.tables[first.table];
  Object.assign(state, { caseId: first.id, claimed: [first.claimed], who: first.who, question: first.question });
  fit();
  if (!(await load(await fetchTable(first.table), source.name, source, first.table))) return;
  Object.assign(state, { answer: boot.answer, report: boot.report });
  retell(true);
  await ask({ quietly: true });
}
void start().catch((error: Error) => say(error.message));

Object.assign(window, { tablebeam: { beam, grid, answerLight } });
