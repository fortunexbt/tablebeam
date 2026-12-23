/** Works out what each column holds, using every cell in it. */

import type { Table } from "./csv.ts";
import { hasPart, readDate, type DateReading, type Moment } from "./dates.ts";
import { add, decimal, equal, multiply, divide, places, ratio, type Ratio } from "./exact.ts";
import { currencyOf, isMissing, readNumber, toDecimal, unitInfo, type Evidence, type Mark } from "./number.ts";

export const VALUE = 0, MISSING = 1, WORDS = 2, UNREADABLE = 3;
export type State = typeof VALUE | typeof MISSING | typeof WORDS | typeof UNREADABLE;

export interface Numbers {
  /** One State per row. */
  states: Uint8Array;
  /** Value times 10^scale, per row. Plain doubles while every one is a safe integer. */
  mantissas: Float64Array | bigint[];
  scale: number;
  mark: Mark;
  /** True if commas in this column were read as thousands separators. */
  thousands: boolean;
  unit: string;
  /** Rows by written unit, when the column mixes units that can't be converted. */
  mixedUnits: Map<string, number[]> | null;
  converted: string[] | null;
  unitless: number;
  ordinal: boolean;
  footnotes: number;
  /** Set when no single reading of the column's separators exists. */
  conflict: { why: string; rows: number[] } | null;
  reasons: Map<number, string>;
}

export interface Dates {
  states: Uint8Array;
  moments: (Moment | null)[];
  /** Rows whose day and month can't be told apart. */
  ambiguous: number[];
  order: "day first" | "month first" | null;
}

export interface Column {
  index: number;
  header: string;
  /** The header as words, without line breaks. */
  name: string;
  type: "number" | "date" | "text" | "empty";
  /** Four-digit years written as plain integers. */
  year: boolean;
  /** Digits used as a label: leading zeros, or an ID header over distinct values. */
  code: boolean;
  numbers: Numbers | null;
  dates: Dates | null;
  missing: number;
}

export function value(numbers: Numbers, row: number): Ratio {
  return decimal(BigInt(numbers.mantissas[row]), numbers.scale);
}

/** Exact sum of the readable cells in `rows`. */
export function sum(numbers: Numbers, rows: Iterable<number>): { total: Ratio; count: number } {
  const { mantissas, states, scale } = numbers;
  let whole = 0n, count = 0;
  if (mantissas instanceof Float64Array) {
    // Doubles add integers exactly below 2^53, so bank the part-sum before it gets there.
    let part = 0;
    for (const row of rows) {
      if (states[row] !== VALUE) continue;
      const next = part + mantissas[row];
      if (Math.abs(next) > Number.MAX_SAFE_INTEGER) { whole += BigInt(part); part = mantissas[row]; } else part = next;
      count++;
    }
    whole += BigInt(part);
  } else {
    for (const row of rows) if (states[row] === VALUE) { whole += mantissas[row]; count++; }
  }
  return { total: decimal(whole, scale), count };
}

const HEADER_UNIT = /[([]([^()[\]]{1,14})[)\]]\s*$|\s(US\$|USD|EUR|GBP|km\/h|mph|km²|km2)$/;

function headerUnit(name: string): string {
  const found = HEADER_UNIT.exec(name);
  const text = (found?.[1] ?? found?.[2] ?? "").trim();
  if (!text) return "";
  return text === "%" ? "%" : currencyOf(text) ?? unitInfo(text)?.unit ?? "";
}

/** Proof elsewhere in the table that this file writes decimals with a comma. */
function columnEvidence(cells: string[]): Set<Evidence> {
  const seen = new Set<Evidence>();
  for (const cell of cells) {
    if (cell.length > 40 || !/[.,]/.test(cell)) continue;
    const reading = readNumber(cell);
    if (reading.kind === "number") seen.add(reading.numeral.evidence);
  }
  return seen;
}

function readNumbers(cells: string[], name: string, commaElsewhere: boolean): Numbers | null {
  const rows = cells.length;
  const states = new Uint8Array(rows);
  const readings = new Array<ReturnType<typeof readNumber>>(rows);
  const evidence = new Map<Evidence, number[]>();
  const units = new Map<string, number[]>();
  const reasons = new Map<number, string>();
  let good = 0, present = 0, bad = 0, ordinals = 0, footnotes = 0, words = 0;
  for (let row = 0; row < rows; row++) {
    const reading = (readings[row] = readNumber(cells[row]));
    if (reading.kind === "missing") { states[row] = MISSING; continue; }
    present++;
    if (reading.kind === "words") { states[row] = WORDS; words++; continue; }
    if (reading.kind === "unreadable") { states[row] = UNREADABLE; reasons.set(row, reading.why); bad++; continue; }
    good++;
    const { numeral } = reading;
    if (numeral.evidence !== "none") push(evidence, numeral.evidence, row);
    push(units, numeral.unit, row);
    if (numeral.ordinal) ordinals++;
    if (numeral.footnote) footnotes++;
  }
  if (!good || good * 2 < present || bad > good) return null;
  const written = [...units.keys()].filter(Boolean);
  // "12 High Street", "4 Non Blondes": many different words after the digits means names, not units.
  if (written.filter((unit) => !unitInfo(unit) && !currencyOf(unit) && unit !== "%").length > 3) return null;

  const [point, comma, maybePoint, maybeComma] = ([".", ",", ".?", ",?"] as const).map((key) => evidence.get(key) ?? []);
  let conflict: Numbers["conflict"] = null, mark: Mark = ".";
  if (point.length && comma.length) {
    conflict = { why: "mixes decimal commas with decimal points", rows: [comma[0], point[0]] };
  } else if (comma.length) {
    mark = ",";
    if (maybePoint.length) conflict = { why: "mixes decimal commas with points that could be decimals or thousands", rows: [comma[0], maybePoint[0]] };
  } else if (maybePoint.length && maybeComma.length && !point.length) {
    conflict = { why: "uses both a comma and a point before three digits, and nothing shows which is the decimal mark", rows: [maybeComma[0], maybePoint[0]] };
  } else if (maybeComma.length && !point.length && commaElsewhere) {
    conflict = { why: "has a comma before three digits, and other columns in this file use decimal commas", rows: [maybeComma[0]] };
  }

  let unit = "", mixedUnits: Numbers["mixedUnits"] = null, converted: string[] | null = null;
  const byUnit = written.map((name): [string, number[]] => [name, units.get(name)!]).sort((a, b) => b[1].length - a[1].length);
  const values: ({ mantissa: bigint; scale: number } | null)[] = readings.map((reading) =>
    reading.kind === "number" ? toDecimal(reading.numeral, mark) : null);
  if (byUnit.length === 1) unit = byUnit[0][0];
  else if (byUnit.length > 1) {
    const infos = byUnit.map(([name]) => unitInfo(name));
    const dimension = infos[0]?.dimension;
    if (dimension && infos.every((info) => info?.dimension === dimension)) {
      // Convert exactly, to the commonest unit that keeps every value a finite decimal.
      const target = infos.find((to) => infos.every((from) => places(divide(from!.factor, to!.factor)) !== null));
      if (target) {
        unit = target.unit;
        converted = byUnit.map(([name]) => name).filter((name) => name !== unit);
        byUnit.forEach(([name, unitRows]) => {
          const factor = divide(unitInfo(name)!.factor, target.factor);
          if (equal(factor, ratio(1n))) return;
          for (const row of unitRows) {
            const product = multiply(decimal(values[row]!.mantissa, values[row]!.scale), factor);
            const scale = places(product)!;
            values[row] = { mantissa: (product.n * 10n ** BigInt(scale)) / product.d, scale };
          }
        });
      } else mixedUnits = new Map(byUnit);
    } else mixedUnits = new Map(byUnit);
  }
  let scale = 0;
  for (const item of values) if (item && item.scale > scale) scale = item.scale;
  const scaled = values.map((item) => (item ? item.mantissa * 10n ** BigInt(scale - item.scale) : 0n));
  const safe = scaled.every((mantissa) => mantissa <= 9007199254740991n && mantissa >= -9007199254740991n);
  return {
    states, scale, mark, unit: unit || (byUnit.length ? "" : headerUnit(name)), mixedUnits, converted, conflict, reasons, footnotes,
    mantissas: safe ? Float64Array.from(scaled, Number) : scaled,
    thousands: mark === "." && (maybeComma.length > 0 || cells.some((cell, row) => states[row] === VALUE && cell.includes(","))),
    unitless: byUnit.length ? units.get("")?.length ?? 0 : 0,
    ordinal: ordinals * 2 > good,
  };
}

function push<K>(map: Map<K, number[]>, key: K, row: number) {
  const rows = map.get(key);
  if (rows) rows.push(row); else map.set(key, [row]);
}

function readDates(cells: string[]): Dates | null {
  const states = new Uint8Array(cells.length);
  const readings: (DateReading | null)[] = new Array(cells.length).fill(null);
  let good = 0, present = 0, years = 0, mustDay = 0, mustMonth = 0;
  for (let row = 0; row < cells.length; row++) {
    if (isMissing(cells[row])) { states[row] = MISSING; continue; }
    present++;
    const reading = (readings[row] = readDate(cells[row]));
    if (!reading) {
      states[row] = /\d/.test(cells[row]) ? UNREADABLE : WORDS;
      if (present > 50 && good * 2 < present) return null;
      continue;
    }
    good++;
    if (reading.kind === "date") { if (reading.moment.precision === "year") years++; }
    else if (!reading.monthFirst) mustDay++;
    else if (!reading.dayFirst) mustMonth++;
  }
  if (!good || good * 10 < present * 8 || years * 2 > good) return null;
  const order = mustDay && !mustMonth ? "day first" : mustMonth && !mustDay ? "month first" : null;
  const ambiguous: number[] = [];
  const moments = readings.map((reading, row): Moment | null => {
    if (!reading) return null;
    if (reading.kind === "date") return reading.moment;
    const { dayFirst, monthFirst } = reading;
    if (order === "day first") return dayFirst;
    if (order === "month first") return monthFirst;
    if (dayFirst && monthFirst && dayFirst.ms === monthFirst.ms) return dayFirst;
    ambiguous.push(row);
    // The year is the same either way.
    const known = (dayFirst ?? monthFirst)!;
    return { ms: Date.UTC(new Date(known.ms).getUTCFullYear(), 0, 1), precision: "year" };
  });
  return { states, moments, ambiguous, order };
}

const YEAR_HEADER = /\b(years?|seasons?|yr|fy)\b/i;
/** Positions in a ranking: comparable, but never worth adding up. */
const RANK_HEADER = /\b(rank|ranking|position|place|standing|seed)\b|^(rk|pos|no|nr)\.?$|^[#№]$/i;
const CODE_HEADER = /(^|[^a-z])(id|ids|uuid|guid|sku|zip|zipcode|postcode|postal|phone|telephone|isbn|barcode|fips|insee|code)([^a-z]|$)/i;

export function readColumns(table: Table): Column[] {
  const cells = table.headers.map((_, col) => Array.from({ length: table.rows }, (_, row) => table.raw(row, col)));
  const evidence = cells.map(columnEvidence);
  return table.headers.map((header, index): Column => {
    const name = header.replace(/\s+/g, " ").trim() || `Column ${index + 1}`;
    const column = cells[index];
    const missing = column.reduce((count, cell) => count + (isMissing(cell) ? 1 : 0), 0);
    const base = { index, header, name, year: false, code: false, numbers: null, dates: null, missing };
    if (missing === column.length) return { ...base, type: "empty" };
    const dates = readDates(column);
    if (dates) return { ...base, type: "date", dates };
    const commaElsewhere = evidence.some((seen, other) => other !== index && seen.has(",") && !seen.has("."));
    const numbers = readNumbers(column, name, commaElsewhere);
    if (!numbers) return { ...base, type: "text" };

    let years = 0, zeros = 0, whole = 0, plainWhole = 0;
    const distinct = new Set<string>();
    for (let row = 0; row < column.length; row++) {
      if (numbers.states[row] !== VALUE) continue;
      const text = column[row].trim();
      const amount = Number(numbers.mantissas[row]);
      if (numbers.scale === 0 && !text.includes(",")) {
        whole++;
        if (amount >= 1500 && amount < 2100) years++;
      }
      if (/^\d+$/.test(text)) {
        plainWhole++;
        if (text.length > 1 && text[0] === "0") zeros++;
      }
      if (distinct.size < 100000) distinct.add(text);
    }
    const year = !numbers.unit && years === whole && whole > 0 && years * 10 >= (column.length - missing) * 8 && (YEAR_HEADER.test(name) || years > 2);
    if (RANK_HEADER.test(name) && !numbers.unit) numbers.ordinal = true;
    const code = zeros > 0 || (CODE_HEADER.test(name) && plainWhole > 1 && distinct.size === plainWhole);
    // 1, 2, 3 up to the number of rows only says which row it is.
    const present = numbers.states.reduce((count, state) => count + (state === VALUE ? 1 : 0), 0);
    if (!numbers.unit && numbers.scale === 0 && present > 2 && distinct.size === present
      && column.every((_, row) => numbers.states[row] !== VALUE || (numbers.mantissas[row] >= 1 && numbers.mantissas[row] <= present))) numbers.ordinal = true;
    return { ...base, type: "number", year, code, numbers };
  });
}

export const canGroupByPart = (dates: Dates, part: "year" | "quarter" | "month" | "decade") =>
  dates.moments.every((at) => !at || hasPart(at, part));

export const average = (numbers: Numbers, rows: number[]) => {
  const { total, count } = sum(numbers, rows);
  return count ? divide(total, ratio(BigInt(count))) : null;
};

export { add };
