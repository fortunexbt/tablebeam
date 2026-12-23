/** Reads the claimed answer: its value, and how much rounding it was written with. */

import { decimal, multiply, pow10, ratio, type Ratio } from "../exact.ts";
import { readNumber, toDecimal } from "../number.ts";

export interface Claim {
  /** The claim as given, without outer quotes or spaces. */
  text: string;
  /** The claim was cut short with an ellipsis, so only its start is known. */
  open: boolean;
  value: Ratio | null;
  /** The same as a double, always ≥ 0, with the sign kept apart. */
  size: number;
  negative: boolean;
  /** One step of the last digit that carries information. */
  step: Ratio;
  stepSize: number;
  /** Digits were written after the point. */
  fractional: boolean;
  percent: boolean;
}

/** Doubles print up to 17 digits and the last ones are noise. */
const NOISE = 15;

/** "The total is $1,234." holds one number, so that is the claim. */
function onlyNumber(text: string): string {
  if (readNumber(text).kind === "number") return text;
  const found = text.match(/[-−–(]?\s?[$£€¥₹]?\s?\d[\d,.']*(?:e[+-]?\d+)?\)?(?:\s?(?:%|percent|thousand|million|billion|trillion))?/giu) ?? [];
  if (found.length !== 1 || !/[a-z]{2}/i.test(text.replace(found[0], ""))) return text;
  return found[0].replace(/[.,]$/, "").trim();
}

export function readClaim(claimed: string): Claim {
  let text = claimed.replace(/\s+/g, " ").trim().replace(/^["'“‘](.*)["'”’]$/u, "$1");
  const open = /(\.\.\.|…)$/.test(text);
  if (open) text = text.replace(/(\.\.\.|…)$/, "");
  const none: Claim = { text, open, value: null, size: NaN, negative: false, step: ratio(1n), stepSize: 1, fractional: false, percent: false };
  if (open) return none;
  const spoken = onlyNumber(text.replace(/^(about|around|roughly|approximately|approx\.?|circa|ca?\.|~|≈)\s*/i, "")).replace(/\s?percent$/i, "%");
  const reading = readNumber(spoken);
  if (reading.kind !== "number") return none;
  const { numeral } = reading;
  const mark = numeral.evidence === "," ? "," : ".";
  const { mantissa, scale } = toDecimal(numeral, mark);
  const value = decimal(mantissa < 0n ? -mantissa : mantissa, scale);
  const written = (numeral.body.split(mark)[1] ?? "").length, shift = numeral.exponent + numeral.magnitude - written;
  const digits = numeral.body.replace(/\D/g, "").replace(/^0+/, "");
  // 1,200,000 may be a rounded figure. 1,200 is taken as it stands.
  const zeros = written || numeral.exponent ? 0 : /0*$/.exec(digits)![0].length;
  const exponent = shift + Math.max(zeros >= 3 && digits.length > zeros ? zeros : 0, digits.length - NOISE + 1, 0);
  const step = exponent < 0 ? ratio(1n, pow10(-exponent)) : ratio(pow10(exponent));
  return {
    text, open, value, negative: mantissa < 0n, step, fractional: written > 0 && shift < 0, percent: numeral.unit === "%",
    size: Number(value.n) / Number(value.d), stepSize: exponent < 0 ? 1 / 10 ** -exponent : 10 ** exponent,
  };
}

/** Whether a calculated value would be written as this claim, and how. */
export function fits(claim: Claim, exact: Ratio): "exact" | "rounded" | "cut" | "float" | null {
  const { value, step } = claim;
  if (!value) return null;
  if ((exact.n < 0n) !== claim.negative && exact.n !== 0n && value.n !== 0n) return null;
  const size: Ratio = { n: exact.n < 0n ? -exact.n : exact.n, d: exact.d };
  const gap = ratio(size.n * value.d - value.n * size.d, size.d * value.d);
  if (gap.n === 0n) return "exact";
  if (exact.d === 1n && size.n > 9007199254740991n && Number(size.n) === claim.size) return "float";
  const twice = multiply(gap, ratio(2n * step.d, step.n));
  if (twice.n <= twice.d && -twice.n <= twice.d) return "rounded";
  return gap.n > 0n && twice.n < 2n * twice.d ? "cut" : null;
}
