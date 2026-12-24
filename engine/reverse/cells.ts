/** The readings of a column that a careless calculation might use. */

import { VALUE, value as exactValue } from "../columns.ts";
import { readDate } from "../dates.ts";
import { decimal, type Ratio } from "../exact.ts";
import { isMissing, readNumber, toDecimal } from "../number.ts";
import { suspect } from "../totals.ts";
import type { Sheet } from "../sheet.ts";
import type { Mistake, Read } from "./program.ts";

export interface Reading {
  read: Read;
  mistake: Mistake | null;
  /** Extra cost of believing the column can be read this way at all. */
  cost: number;
  values: Float64Array;
  /** 1 where the cell gave a number. */
  has: Uint8Array;
}

/** What pandas.read_csv takes for a missing value, from its documentation. */
export const DATA_FRAME_MISSING = new Set(["", "#N/A", "#N/A N/A", "#NA", "-1.#IND", "-1.#QNAN", "-NaN", "-nan", "1.#IND", "1.#QNAN", "<NA>", "N/A", "NA", "NULL", "NaN", "None", "n/a", "nan", "null"]);
const FRONT = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)/i;
const FIRST = /[-−]?\d[\d,]*(?:\.\d+)?/;
const BARE = /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*$/;

/** A plain numeral such as -12.50 or 1.5e3, exactly. */
function numeral(text: string): Ratio {
  const [, sign, whole, fraction = "", exponent = "0"] = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text)!;
  const scale = fraction.length - Number(exponent);
  const digits = BigInt((sign === "-" ? "-" : "") + (whole + fraction || "0"));
  return scale >= 0 ? decimal(digits, scale) : decimal(digits * 10n ** BigInt(-scale), 0);
}

/** One cell under one reading, exactly. Null when the reading finds no number. */
export function readCell(sheet: Sheet, row: number, col: number, read: Read): Ratio | null {
  const column = sheet.columns[col], { numbers } = column;
  if (read === "value") return numbers?.states[row] === VALUE ? exactValue(numbers, row) : null;
  const cell = sheet.table.raw(row, col);
  if (read === "front") return numeral(FRONT.exec(cell)?.[1] ?? "0");
  if (read === "bare") return BARE.test(cell) ? numeral(cell.trim()) : null;
  if (read === "first") {
    const found = FIRST.exec(cell)?.[0].replace(/,(?=\d{3}(\D|$))/g, "").replace(/,.*$/, "").replace("−", "-");
    return found ? numeral(found) : null;
  }
  if (read === "year") {
    const at = readDate(cell);
    const ms = at?.kind === "date" ? at.moment.ms : (at?.dayFirst ?? at?.monthFirst)?.ms;
    return ms === undefined ? null : decimal(BigInt(new Date(ms).getUTCFullYear()), 0);
  }
  const reading = readNumber(cell);
  if (reading.kind !== "number" || !numbers) return null;
  if (read === "unsigned") {
    const own = numbers.states[row] === VALUE ? exactValue(numbers, row) : null;
    return own && own.n < 0n ? { n: -own.n, d: own.d } : own;
  }
  const mark = read === "swapped" ? (numbers.mark === "." ? "," : ".") : numbers.mark;
  const { body } = reading.numeral;
  if (read === "swapped" && body.split(mark).length > 2) return null;
  const { mantissa, scale } = toDecimal(read === "unscaled" ? { ...reading.numeral, magnitude: 0 } : reading.numeral, mark);
  return decimal(mantissa, scale);
}

const toNumber = (amount: Ratio) => {
  const direct = Number(amount.n) / Number(amount.d);
  return Number.isFinite(direct) ? direct : 0;
};

export function readings(sheet: Sheet, col: number): Reading[] {
  const { rows } = sheet.table, column = sheet.columns[col], { numbers } = column;
  const found: Reading[] = [];
  const build = (read: Read, mistake: Mistake | null, cost: number, cells?: string[]): Reading => {
    const values = new Float64Array(rows), has = new Uint8Array(rows);
    for (let row = 0; row < rows; row++) {
      if (read === "value") {
        if (numbers!.states[row] !== VALUE) continue;
        values[row] = Number(numbers!.mantissas[row]) / 10 ** numbers!.scale;
      } else if (read === "front") values[row] = parseFloat(FRONT.exec(cells![row])?.[1] ?? "0");
      else if (read === "bare") {
        if (!BARE.test(cells![row])) continue;
        values[row] = Number(cells![row]);
      } else {
        const amount = readCell(sheet, row, col, read);
        if (!amount) continue;
        values[row] = toNumber(amount);
      }
      has[row] = 1;
    }
    return { read, mistake, cost, values, has };
  };
  const cells = Array.from({ length: rows }, (_, row) => sheet.table.raw(row, col));
  if (numbers) found.push(build("value", null, 0));
  else {
    const present = cells.filter((cell) => !isMissing(cell)), digits = present.filter((cell) => /\d/.test(cell)).length;
    if (column.type === "date") found.push(build("year", null, 0.5));
    if (digits < 2) return found;
    found.push(build("first", null, column.type === "date" ? 5 : digits * 5 < present.length ? 3 : 1.5));
  }
  const base = found[0];
  /** Worth trying only if it changes something the good reading would have used. */
  const differs = (other: Reading) => {
    for (let row = 0; row < rows; row++) if (base.has[row] && (!other.has[row] || other.values[row] !== base.values[row])) return true;
    return false;
  };
  const offer = (reading: Reading) => { if (reading.has.some(Boolean) && differs(reading)) found.push(reading); };
  offer(build("front", "leading_digits", 0, cells));
  offer(build("bare", "skipped_cells", 0, cells));
  if (numbers) {
    if (cells.some((cell) => /\d[.,]\d/.test(cell))) offer(build("swapped", "separator", 0));
    if (numbers.mantissas.some((amount: number | bigint) => amount < 0)) offer(build("unsigned", "sign", 0));
    if (numbers.converted || cells.some((cell) => /\d\s?(k|m|bn?|t|thousand|million|billion|trillion|lakh|crore)\b/i.test(cell))) offer(build("unscaled", "unit", 0));
  }
  return found;
}

/** Both kinds of row are asked for once per program, so each sheet works them out once. */
const remembered = new WeakMap<Sheet, Map<string, ReadonlySet<number>>>();
function once(sheet: Sheet, key: string, find: () => Set<number>): ReadonlySet<number> {
  let known = remembered.get(sheet);
  if (!known) remembered.set(sheet, (known = new Map()));
  let rows = known.get(key);
  if (!rows) known.set(key, (rows = find()));
  return rows;
}

/** Rows that sum up others, by label, by arithmetic, or in this one column. */
export const totalRows = (sheet: Sheet, col: number | null) => once(sheet, `total${col}`, () => findTotals(sheet, col));
export const headingRows = (sheet: Sheet) => once(sheet, "heading", () => findHeadings(sheet));

function findTotals(sheet: Sheet, col: number | null): Set<number> {
  const { skips, doubts } = sheet.summaries, rows = new Set<number>();
  for (const skip of skips.values()) if (skip.kind === "total" || skip.kind === "average") rows.add(skip.row);
  for (const { row } of doubts) rows.add(row);
  const column = col === null ? null : sheet.columns[col];
  if (column?.numbers && !column.year && !column.numbers.ordinal && !column.numbers.mixedUnits) {
    const extra = suspect(sheet.table, column.numbers, sheet.rows(false).filter((row) => !rows.has(row)));
    if (extra !== null) rows.add(extra);
  }
  return rows;
}

function findHeadings(sheet: Sheet): Set<number> {
  const rows = new Set<number>();
  for (const skip of sheet.summaries.skips.values()) if (skip.kind === "heading" || skip.kind === "blank") rows.add(skip.row);
  // A section name alone in its row ("West", then its teams) among rows that are well filled.
  const { table } = sheet, lone: number[] = [];
  if (table.cols < 3 || table.rows > 20000) return rows;
  let full = 0;
  for (let row = 0; row < table.rows; row++) {
    let filled = 0;
    for (let col = 0; col < table.cols && filled < 3; col++) if (table.raw(row, col).trim()) filled++;
    if (filled === 1) lone.push(row); else if (filled === 3) full++;
  }
  if (lone.length * 4 <= table.rows && full * 4 >= table.rows * 3) for (const row of lone) rows.add(row);
  return rows;
}
