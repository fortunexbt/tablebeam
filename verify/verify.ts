/** Checks a Tablebeam receipt against a table, without trusting whoever wrote it.
 *
 * This file imports nothing. It reads the numbers in the table itself, applies the
 * conditions itself and does the arithmetic itself, so an error in the engine that
 * made the receipt shows up as a mismatch and not as a second wrong answer.
 *
 * Rows and columns count from 0 in memory and rows from 1 in the receipt's ranges.
 * docs/receipt.md describes the format.
 */

export interface Rows {
  /** The rows that went into the arithmetic, as ranges counted from 1: "1-12 14". */
  keep: string;
  where: Where[];
  /** Rows set aside although no condition excludes them. */
  out: Out[];
  /** Columns that must hold a number for a row to count. */
  needs: number[];
}
export type Where =
  | { col: number; is: "one of" | "not one of"; values: string[] }
  | { col: number; is: "contains"; text: string }
  | { col: number; is: "blank" | "not blank" }
  | { col: number; is: Compare; value: string }
  | { col: number; is: Compare; other: number }
  /** Days, from the first up to but not including the second. */
  | { col: number; is: Compare; day: [string, string] };
export type Compare = "=" | "≠" | ">" | "≥" | "<" | "≤";
export type Out =
  /** The row's number in `col` is the sum (or mean) of the numbers in `of`. */
  | { why: "total" | "average"; row: number; col: number; of: string }
  | { why: "no number" | "blank row" | "heading" | "labelled total" | "unreadable"; rows: string };

type Reduce = "sum" | "mean" | "median" | "min" | "max";
export type Work =
  | { do: "count"; rows: Rows }
  | { do: "distinct" | "value" | Reduce; col: number; rows: Rows }
  | { do: "subtract" | "divide" | "percent"; of: [Work, Work] }
  /** The rows with the highest or lowest number, named by the cell in `show`. Ties at the last place all count. */
  | { do: "rank"; most: boolean; take: number; col: number; show: number; rows: Rows }
  | { do: "groups"; by: number; part: "year" | "quarter" | "month" | "decade" | null; each: "count" | "distinct" | Reduce; col: number | null;
      then: "most" | "least" | "sum" | "mean" | "median" | null; rows: Rows };

export interface Receipt {
  format: "tablebeam-receipt/1";
  /** SHA-256 of JSON.stringify([headers, ...rows]) in UTF-8. */
  table: { sha256: string; columns: number; rows: number };
  question: string;
  reading: string;
  work: Work;
  /** Columns written with a decimal comma. */
  commas: number[];
  /** Cells the producer had to interpret, such as 3 km among metres. The value is a fraction. */
  read: { row: number; col: number; text: string; value: string }[];
  result: { value: string | null; name: string | null; text: string; parts: [string, string][] };
}

export interface Verdict {
  ok: boolean;
  /** Everything that doesn't hold. Empty when ok. */
  failed: string[];
  /** Steps this verifier can't settle alone, which rest on the producer's judgement. */
  trusted: string[];
  /** Cells read and rows accounted for. */
  cells: number;
  rows: number;
}

interface Q { n: bigint; d: bigint }
const gcd = (a: bigint, b: bigint): bigint => (b ? gcd(b, a % b) : a < 0n ? -a : a);
const q = (n: bigint, d = 1n): Q => { const g = (gcd(n, d) || 1n) * (d < 0n ? -1n : 1n); return { n: n / g, d: d / g }; };
const plus = (a: Q, b: Q) => (a.d === b.d ? { n: a.n + b.n, d: a.d } : q(a.n * b.d + b.n * a.d, a.d * b.d));
const over = (a: Q, b: Q) => { if (!b.n) throw new Failure("The work divides by zero."); return q(a.n * b.d, a.d * b.n); };
const order = (a: Q, b: Q) => { const gap = a.n * b.d - b.n * a.d; return gap < 0n ? -1 : gap > 0n ? 1 : 0; };
const same = (a: Q, b: Q) => order(a, b) === 0;
const fraction = (text: string): Q => {
  const m = /^(-?\d+)\/([1-9]\d*)$/.exec(text);
  if (!m) throw new Failure(`"${text}" is not a fraction.`);
  return q(BigInt(m[1]), BigInt(m[2]));
};
const write = (a: Q) => { const r = q(a.n, a.d); return `${r.n}/${r.d}`; };

class Failure extends Error {}

/** A cell that is plainly one number: digits, a sign, grouping, a currency sign or a percent sign. Anything else is null. */
export function plainNumber(cell: string, comma = false): string | null {
  let text = cell.replace(/[\s\u00a0\u202f]/g, "").replace(/[−–]/g, "-").replace(/^(-?)[$£€¥₹]/, "$1").replace(/%$/, "");
  if (comma) text = text.replace(/[.,]/g, (mark) => (mark === "." ? "," : "."));
  if (!/^[+-]?(\d+|\d{1,3}(,\d{3})+)?(\.\d*)?$/.test(text) || !/\d/.test(text)) return null;
  const [whole, rest = ""] = text.replace(/[+,]/g, "").split(".");
  const digits = whole.replace("-", "") + rest;
  return write(q(BigInt((whole.startsWith("-") ? "-" : "") + digits), 10n ** BigInt(rest.length)));
}

const plainText = (text: string) =>
  (text.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().match(/\d+(?:[.,]\d+)*|[\p{L}\p{N}]+/gu) ?? []).map((word) => word.replace(/,(?=\d{3}(\D|$))/g, "")).join(" ")
  || text.trim().toLowerCase();
const tidy = (text: string) => text.replace(/\s+/g, " ").trim();
const day = (cell: string): string | null => {
  const m = /^(\d{4})(?:-(\d\d)(?:-(\d\d))?)?(?:[T ][\d:.]+(?:Z|UTC)?)?$/.exec(cell.trim());
  return m && `${m[1]}-${m[2] ?? "01"}-${m[3] ?? "01"}`;
};
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const partOf = (date: string, part: string) => {
  const [year, month] = [date.slice(0, 4), Number(date.slice(5, 7))];
  return part === "year" ? year : part === "decade" ? `${year.slice(0, 3)}0s` : part === "quarter" ? `Q${Math.ceil(month / 3)} ${year}` : `${MONTHS[month - 1]} ${year}`;
};
const holds = (is: Compare, gap: number) => ({ "=": gap === 0, "≠": gap !== 0, ">": gap > 0, "≥": gap >= 0, "<": gap < 0, "≤": gap <= 0 })[is];

export async function hashTable(columns: string[], rows: string[][]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([columns, ...rows]));
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function ranges(text: string, limit: number): number[] {
  const found: number[] = [];
  for (const piece of text.split(" ").filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(piece);
    const [from, to] = m ? [Number(m[1]), Number(m[2] ?? m[1])] : [0, 0];
    if (from < 1 || to < from || to > limit || from - 1 <= (found.at(-1) ?? -1)) throw new Failure(`"${piece}" is not a range of rows in this table.`);
    for (let row = from; row <= to; row++) found.push(row - 1);
  }
  return found;
}

export async function verify(receipt: Receipt, table: { columns: string[]; rows: string[][] }): Promise<Verdict> {
  const { columns, rows } = table, failed: string[] = [], trusted = new Set<string>(), seen = new Set<string>();
  const verdict = (): Verdict => ({ ok: !failed.length, failed, trusted: [...trusted], cells: seen.size, rows: rows.length });
  if (receipt?.format !== "tablebeam-receipt/1") return { ...verdict(), ok: false, failed: ["This isn't a receipt in the format tablebeam-receipt/1."] };
  if (receipt.table.sha256 !== await hashTable(columns, rows)) return { ...verdict(), ok: false, failed: ["The table isn't the one this receipt was made from."] };

  const given = new Map(receipt.read.map((item) => [`${item.row},${item.col}`, item]));
  const commas = new Set(receipt.commas);
  const cell = (row: number, col: number) => {
    const text = rows[row]?.[col];
    if (text === undefined) throw new Failure(`Row ${row + 1} has no column ${col + 1}.`);
    return text;
  };
  const number = (row: number, col: number): Q | null => {
    const key = `${row},${col}`, item = given.get(key);
    seen.add(key);
    if (item) {
      if (item.text !== cell(row, col)) throw new Failure(`Row ${row + 1} of ${columns[col]} doesn't read "${item.text}".`);
      trusted.add(`Row ${row + 1} of ${columns[col]} reads "${item.text}", taken as ${item.value.replace(/\/1$/, "")}.`);
      return fraction(item.value);
    }
    const plain = plainNumber(cell(row, col), commas.has(col));
    return plain === null ? null : fraction(plain);
  };
  const date = (row: number, col: number) => {
    const read = day(cell(row, col));
    if (!read && cell(row, col).trim()) throw new Failure(`Row ${row + 1} of ${columns[col]} isn't written as year-month-day, so this verifier can't place it.`);
    return read;
  };
  const passes = (row: number, test: Where): boolean => {
    if ("values" in test) return test.values.map(plainText).includes(plainText(cell(row, test.col))) && cell(row, test.col).trim() !== "" ? test.is === "one of" : test.is !== "one of";
    if (test.is === "contains") return cell(row, test.col).toLowerCase().includes(test.text.toLowerCase());
    if (test.is === "blank" || test.is === "not blank") {
      return /^(|-+|–|—|n\/?a|nan|null|none|\.+|\?+|unknown|tba|tbd)$/i.test(cell(row, test.col).trim()) === (test.is === "blank");
    }
    if ("day" in test) {
      const read = date(row, test.col), [from, to] = test.day;
      if (!read) return false;
      const gap = read < from ? -1 : read >= to ? 1 : 0;
      return holds(test.is, gap);
    }
    const left = number(row, test.col), right = "other" in test ? number(row, test.other) : fraction((test as { value: string }).value);
    return left !== null && right !== null && holds(test.is, order(left, right));
  };

  /** Every row of the table must be used, ruled out by a condition, or set aside for a reason that holds. */
  const take = (set: Rows): number[] => {
    const keep = ranges(set.keep, rows.length), state = new Uint8Array(rows.length);
    for (const row of keep) state[row] = 1;
    for (const item of set.out) {
      const aside = "row" in item ? [item.row - 1] : ranges(item.rows, rows.length);
      for (const row of aside) {
        if (state[row]) throw new Failure(`Row ${row + 1} is both used and set aside.`);
        state[row] = 2;
        if (item.why === "no number" && set.needs.every((col) => number(row, col) !== null)) throw new Failure(`Row ${row + 1} is set aside as having no number, but it has one.`);
        if (item.why === "blank row" && rows[row].some((text) => text.trim())) throw new Failure(`Row ${row + 1} is set aside as blank, but it isn't.`);
      }
      if ("row" in item) {
        const parts = ranges(item.of, rows.length).map((row) => number(row, item.col)).filter((value) => value !== null);
        const total = parts.reduce(plus, q(0n)), stated = number(item.row - 1, item.col);
        const expected = item.why === "total" ? total : over(total, q(BigInt(parts.length)));
        if (!stated || !same(stated, expected)) throw new Failure(`Row ${item.row} is set aside as ${item.why === "total" ? "a total" : "an average"} of other rows, but it doesn't equal one.`);
      } else if (item.why !== "no number" && item.why !== "blank row") {
        trusted.add(`${aside.length === 1 ? `Row ${aside[0] + 1} was` : `${aside.length} rows were`} set aside as ${{ heading: "headings", "labelled total": "totals by their label", unreadable: "unreadable" }[item.why]}.`);
      }
    }
    for (let row = 0; row < rows.length; row++) {
      if (state[row] === 2) continue;
      const passed = set.where.every((test) => passes(row, test));
      if (passed && !state[row]) throw new Failure(`Row ${row + 1} meets every condition, but the receipt doesn't account for it.`);
      if (!passed && state[row]) throw new Failure(`Row ${row + 1} was used, but it doesn't meet the conditions.`);
      if (state[row] && set.needs.some((col) => number(row, col) === null)) throw new Failure(`Row ${row + 1} was used, but it has no number this verifier can read.`);
    }
    return keep;
  };

  const reduce = (how: string, col: number | null, kept: number[]): Q => {
    if (how === "count") return q(BigInt(kept.length));
    if (how === "distinct") return q(BigInt(new Set(kept.map((row) => plainText(cell(row, col!))).filter(Boolean)).size));
    return combine(how, kept.map((row) => number(row, col!)!));
  };
  const combine = (how: string, values: Q[]): Q => {
    if (!values.length) throw new Failure("There is nothing to work on.");
    if (how === "sum") return values.reduce(plus);
    if (how === "mean") return over(values.reduce(plus), q(BigInt(values.length)));
    const sorted = [...values].sort(order), middle = sorted.length >> 1;
    if (how === "min" || how === "least") return sorted[0];
    if (how === "max" || how === "most") return sorted.at(-1)!;
    if (how === "median") return sorted.length % 2 ? sorted[middle] : over(plus(sorted[middle - 1], sorted[middle]), q(2n));
    throw new Failure(`This verifier doesn't know how to do "${how}".`);
  };

  type Result = { value: Q | null; name: string | null; parts: [string, string][] };
  const run = (work: Work): Result => {
    const done = (value: Q | null, name: string | null = null, parts: [string, string][] = []): Result => ({ value, name, parts });
    switch (work.do) {
      case "subtract": case "divide": case "percent": {
        const [a, b] = work.of.map((part) => run(part).value);
        if (!a || !b) throw new Failure("Part of the work has no number.");
        if (work.do === "subtract") return done(plus(a, { n: -b.n, d: b.d }));
        const share = over(a, b);
        return done(work.do === "percent" ? q(share.n * 100n, share.d) : share);
      }
      case "count": return done(reduce("count", null, take(work.rows)));
      case "value": {
        const kept = take(work.rows), texts = new Set(kept.map((row) => tidy(cell(row, work.col))));
        if (texts.size !== 1) throw new Failure("The cells don't all say the same thing.");
        return done(work.rows.needs.length ? number(kept[0], work.col) : null, [...texts][0]);
      }
      case "rank": {
        const kept = take(work.rows).map((row) => ({ row, value: number(row, work.col)! })).sort((a, b) => (work.most ? order(b.value, a.value) : order(a.value, b.value)));
        if (!kept.length) throw new Failure("There is nothing to rank.");
        const last = kept[Math.min(work.take, kept.length) - 1].value;
        const top = kept.filter(({ value }) => (work.most ? order(value, last) >= 0 : order(value, last) <= 0));
        const name = (row: number) => tidy(cell(row, work.show)) || "(blank)";
        return done(top[0].value, top.length === 1 ? name(top[0].row) : null, top.length > 1 ? top.map(({ row, value }) => [name(row), write(value)]) : []);
      }
      case "groups": {
        const groups = new Map<string, number[]>();
        for (const row of take(work.rows)) {
          const label = work.part ? partOf(date(row, work.by) ?? "", work.part) : tidy(cell(row, work.by)) || "(blank)";
          const known = groups.get(label);
          if (known) known.push(row); else groups.set(label, [row]);
        }
        const all = [...groups].map(([label, at]) => ({ label, value: reduce(work.each, work.col, at) }));
        if (!work.then) return done(null, null, all.map(({ label, value }) => [label, write(value)]));
        const value = combine(work.then, all.map((item) => item.value));
        const best = all.filter((item) => same(item.value, value));
        return done(value, work.then === "most" || work.then === "least" ? (best.length === 1 ? best[0].label : `${best.length} tied`) : null);
      }
      default: return done(reduce(work.do, work.col, take(work.rows)));
    }
  };

  try {
    const { value, name, parts } = run(receipt.work), { result } = receipt;
    if (result.value !== null && (value === null || !same(value, fraction(result.value)))) failed.push(`The work gives ${value ? write(value).replace(/\/1$/, "") : "no number"}, and the receipt says ${result.value.replace(/\/1$/, "")}.`);
    if (result.value === null && value !== null) failed.push("The work gives a number, and the receipt doesn't state one.");
    if (result.name !== null && result.name !== name) failed.push(`The work names ${name ?? "nothing"}, and the receipt says ${result.name}.`);
    const key = (list: [string, string][]) => JSON.stringify([...list].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    if (key(result.parts) !== key(parts)) failed.push("The groups don't match the receipt.");
    if (value === null && !parts.length && result.name === null) failed.push("The receipt states no result.");
    if (value && !prints(result.text, value)) failed.push(`"${result.text}" isn't how ${write(value)} is written.`);
  } catch (error) {
    failed.push(error instanceof Failure ? error.message : `The receipt is malformed: ${String(error)}`);
  }
  return verdict();
}

/** Whether the printed text is the value, or the value rounded to the places shown. */
function prints(text: string, value: Q): boolean {
  const m = /-?\D{0,5}(\d[\d,]*(?:\.\d+)?)/.exec(text.replace(/[−–]/g, "-"));
  if (!m) return true;
  const shown = m[1].replace(/,/g, ""), places = shown.split(".")[1]?.length ?? 0;
  const size = value.n < 0n ? -value.n : value.n, gap = BigInt(shown.replace(".", "")) * value.d - size * 10n ** BigInt(places);
  return (gap < 0n ? -gap : gap) * 2n <= value.d;
}
