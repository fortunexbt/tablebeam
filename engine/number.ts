/** Reads one cell as a number, or says exactly why it can't.
 *
 * A comma can be a thousands separator or a decimal mark, and one cell can't
 * always say which. So a cell is first split into sign, digits and unit, and
 * its column decides what the separators mean from the evidence in all cells.
 */

import { ratio, type Ratio } from "./exact.ts";

export type Mark = "." | ",";

/** What the separators in a numeral prove about the decimal mark. */
export type Evidence = "none" | "." | "," | ".?" | ",?";

export interface Numeral {
  negative: boolean;
  /** Digits and separators, as written, without spaces or apostrophes. */
  body: string;
  exponent: number;
  evidence: Evidence;
  /** Power of ten from a word such as "million". */
  magnitude: number;
  unit: string;
  ordinal: boolean;
  footnote: boolean;
}

export type Reading =
  | { kind: "number"; numeral: Numeral }
  | { kind: "missing" }
  /** Words with no digits in them: nothing numeric was written down. */
  | { kind: "words" }
  /** Digits that don't amount to one exact number. */
  | { kind: "unreadable"; why: string };

const MISSING = new Set([
  "", "-", "--", "---", "–", "—", "——", "―", "−", ".", "..", "...", "…", "?", "??", "n/a", "na", "n.a.", "#n/a", "null", "none",
  "nan", "nil", "\\n", "<na>", "#null!", "tbd", "tba", "unknown", "*",
]);

export const isMissing = (cell: string) => {
  if (cell.length > 12) return cell.trim() === "";
  return MISSING.has(cell.trim().toLowerCase());
};

const CURRENCY_SIGNS: Record<string, string> = {
  "$": "$", "us$": "US$", "usd": "US$", "usd$": "US$", "$us": "US$", "a$": "A$", "au$": "A$", "aud": "A$", "c$": "C$", "ca$": "C$",
  "cad": "C$", "nz$": "NZ$", "nzd": "NZ$", "hk$": "HK$", "hkd": "HK$", "s$": "S$", "sgd": "S$", "r$": "R$", "brl": "R$",
  "£": "£", "gbp": "£", "€": "€", "eur": "€", "euro": "€", "euros": "€", "¥": "¥", "jpy": "¥", "yen": "¥", "cny": "CN¥", "rmb": "CN¥",
  "₹": "₹", "inr": "₹", "rs": "₹", "rs.": "₹", "₩": "₩", "krw": "₩", "₽": "₽", "rub": "₽", "chf": "CHF", "sek": "SEK", "nok": "NOK",
  "dkk": "DKK", "kr": "kr", "zł": "zł", "pln": "zł", "₺": "₺", "try": "₺", "mxn": "MXN", "zar": "ZAR", "₿": "BTC", "btc": "BTC",
  "eth": "ETH", "usdc": "USDC", "usdt": "USDT",
};
export const currencyOf = (text: string): string | undefined => CURRENCY_SIGNS[text.toLowerCase()];
export const isCurrency = (unit: string) => Object.values(CURRENCY_SIGNS).includes(unit);

const MAGNITUDES: Record<string, number> = {
  hundred: 2, thousand: 3, million: 6, mn: 6, mln: 6, mil: 6, billion: 9, bn: 9, bln: 9, trillion: 12, tn: 12, lakh: 5, crore: 7,
};
/** Single letters only mean a magnitude beside a currency: 6 m is six metres. */
const MONEY_LETTERS: Record<string, number> = { k: 3, m: 6, b: 9, t: 12 };

const [r, q] = [ratio, (n: number, d = 1) => ratio(BigInt(n), BigInt(d))];
/** Exact by definition, so converting inside one dimension loses nothing. */
const UNITS: Record<string, { unit: string; dimension: string; factor: Ratio }> = {};
const define = (dimension: string, unit: string, factor: Ratio, ...names: string[]) => {
  for (const name of [unit, ...names]) UNITS[name] = { unit, dimension, factor };
};
define("length", "m", q(1), "metre", "metres", "meter", "meters");
define("length", "km", q(1000), "kilometre", "kilometres", "kilometer", "kilometers", "kms");
define("length", "cm", q(1, 100));
define("length", "mm", q(1, 1000));
define("length", "mi", q(1609344, 1000), "mile", "miles");
define("length", "ft", q(3048, 10000), "foot", "feet");
define("length", "in", q(254, 10000), "inch", "inches");
define("length", "yd", q(9144, 10000), "yard", "yards", "yds");
define("mass", "kg", q(1), "kilogram", "kilograms", "kgs");
define("mass", "g", q(1, 1000), "gram", "grams");
define("mass", "mg", q(1, 1000000));
define("mass", "t", q(1000), "tonne", "tonnes");
define("mass", "lb", r(45359237n, 100000000n), "lbs", "pound", "pounds");
define("time", "s", q(1), "sec", "secs", "second", "seconds");
define("time", "min", q(60), "mins", "minute", "minutes");
define("time", "h", q(3600), "hr", "hrs", "hour", "hours");
define("time", "days", q(86400), "day");
define("volume", "L", q(1), "l", "litre", "litres", "liter", "liters");
define("volume", "ml", q(1, 1000), "mL");
define("speed", "km/h", q(1), "kph", "kmh");
define("speed", "mph", q(1609344, 1000000));
define("area", "km²", q(1), "km2", "sq km");
define("area", "ha", q(1, 100), "hectare", "hectares");
define("area", "sq mi", r(2589988110336n, 1000000000000n));

export const unitInfo = (unit: string) => UNITS[unit] ?? UNITS[unit.toLowerCase()];

export function normaliseUnit(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim().replace(/\.$/, "");
  return currencyOf(clean) ?? unitInfo(clean)?.unit ?? clean.toLowerCase();
}

function evidenceOf(body: string): Evidence | null {
  if (/^\d+$/.test(body)) return "none";
  if (/^\d*\.\d+$/.test(body) || /^\d+\.$/.test(body)) return /^[1-9]\d{0,2}\.\d{3}$/.test(body) ? ".?" : ".";
  if (/^\d*,\d+$/.test(body)) return /^[1-9]\d{0,2},\d{3}$/.test(body) ? ",?" : ",";
  if (/^\d{1,3}(,\d{3})+\.\d+$/.test(body) || /^\d{1,3}(,\d{3}){2,}$/.test(body)) return ".";
  if (/^\d{1,2}(,\d{2})+,\d{3}(\.\d+)?$/.test(body)) return ".";
  if (/^\d{1,3}(\.\d{3})+,\d+$/.test(body) || /^\d{1,3}(\.\d{3}){2,}$/.test(body)) return ",";
  return null;
}

const plain = (negative: boolean, body: string, evidence: Evidence): Reading => ({
  kind: "number", numeral: { negative, body, exponent: 0, evidence, magnitude: 0, unit: "", ordinal: false, footnote: false },
});

const unreadable = (why: string): Reading => ({ kind: "unreadable", why });

export function readNumber(cell: string): Reading {
  if (/^-?\d+$/.test(cell)) return cell[0] === "-" ? plain(true, cell.slice(1), "none") : plain(false, cell, "none");
  if (isMissing(cell)) return { kind: "missing" };
  let text = cell.replace(/[\s\u00a0\u202f\u2009]+/g, " ").trim();
  if (!/\d/.test(text)) return { kind: "words" };

  // Wikipedia-style notes hang off the number: 2013†3, 6,000[a], 41*
  const bare = text.replace(/(?:\s*(?:\[[^\]\s]{1,8}\]|[*†‡§¶]+\d{0,2}))+$/u, "");
  const footnote = bare !== text && /\d/.test(bare);
  if (footnote) text = bare;

  let negative = false;
  const wrapped = /^\((.*)\)$/.exec(text);
  if (wrapped) { text = wrapped[1].trim(); negative = true; }

  const match = /^([^\d]*?)([+\-−–]?)\s?([^\d+\-−–.,]*?)\s?(\d[\d.,' ]*\d|\d|[.,]\d+)(e[+-]?\d+)?\s?([^\d]*)$/iu.exec(text);
  if (!match) return unreadable("holds more than one number");
  const [, lead, sign, inner, digits, exponent] = match;
  let tail = match[6].trim();
  if (sign && sign !== "+") {
    if (negative) return unreadable("is negative twice");
    negative = true;
  }

  let unit = "", magnitude = 0, ordinal = false;
  const before = (lead + inner).trim();
  if (before) {
    const currency = currencyOf(before.replace(/\s/g, ""));
    if (currency) unit = currency;
    else if (/^(#|no\.?|№)$/i.test(before)) ordinal = true;
    else if (/^(~|≈|c\.?|ca\.?|circa|approx\.?|approximately|about|around|<|>|≤|≥|over|under|up to|at least|more than|less than)$/i.test(before)) {
      return unreadable("is an estimate or a bound");
    } else return unreadable("has words before the number");
  }
  let body = digits.replace(/['’]/g, " ");
  if (body.includes(" ")) {
    if (!/^\d{1,3}( \d{3})+([.,]\d+)?$/.test(body)) return unreadable("holds more than one number");
    body = body.replaceAll(" ", "");
  }
  if (tail.startsWith("+")) return unreadable("is a lower bound");
  if (/^(st|nd|rd|th)$/i.test(tail) && /^\d+$/.test(body)) { ordinal = true; tail = ""; }
  if (tail) {
    const words = tail.split(" ");
    const size = MAGNITUDES[words[0].toLowerCase().replace(/\.$/, "")] ?? (unit || currencyOf(words[1] ?? "") ? MONEY_LETTERS[words[0].toLowerCase()] : undefined);
    if (size !== undefined) { magnitude = size; words.shift(); }
    tail = words.join(" ");
  }
  if (tail) {
    if (unit) {
      if (currencyOf(tail) !== unit) return unreadable("has words after the amount");
    } else if (/^[\p{L}°%‰²³/µ. -]{1,24}$/u.test(tail) && tail.split(" ").length <= 3) unit = normaliseUnit(tail);
    else return unreadable("has more than a unit after the number");
  }
  const evidence = evidenceOf(body);
  if (evidence === null) return unreadable("has separators in places neither convention uses");
  if (wrapped && !unit && evidence === "none" && body.length < 4) return unreadable("could be a note or a negative");
  return {
    kind: "number",
    numeral: { negative, body, exponent: exponent ? Number(exponent.slice(1)) : 0, evidence, magnitude, unit, ordinal, footnote },
  };
}

export interface Decimal { mantissa: bigint; scale: number }

export function toDecimal(numeral: Numeral, mark: Mark): Decimal {
  const other = mark === "." ? "," : ".";
  const [whole, fraction = ""] = numeral.body.replaceAll(other, "").split(mark);
  let mantissa = BigInt(whole + fraction || "0");
  let scale = fraction.length - numeral.magnitude - numeral.exponent;
  if (scale < 0) { mantissa *= 10n ** BigInt(-scale); scale = 0; }
  return { mantissa: numeral.negative ? -mantissa : mantissa, scale };
}
