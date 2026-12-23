/** Exact rational arithmetic on BigInt, and the decimal text it prints as. */

export interface Ratio { n: bigint; d: bigint }

const gcd = (a: bigint, b: bigint): bigint => {
  if (a < 0n) a = -a;
  while (b) [a, b] = [b, a % b];
  return a;
};

export function ratio(n: bigint, d = 1n): Ratio {
  if (d === 0n) throw new RangeError("division by zero");
  if (d < 0n) { n = -n; d = -d; }
  const common = gcd(n, d) || 1n;
  return { n: n / common, d: d / common };
}

export const add = (a: Ratio, b: Ratio) => ratio(a.n * b.d + b.n * a.d, a.d * b.d);
export const subtract = (a: Ratio, b: Ratio) => ratio(a.n * b.d - b.n * a.d, a.d * b.d);
export const multiply = (a: Ratio, b: Ratio) => ratio(a.n * b.n, a.d * b.d);
export const divide = (a: Ratio, b: Ratio) => ratio(a.n * b.d, a.d * b.n);
export const compare = (a: Ratio, b: Ratio) => {
  const left = a.n * b.d, right = b.n * a.d;
  return left < right ? -1 : left > right ? 1 : 0;
};
export const equal = (a: Ratio, b: Ratio) => a.n === b.n && a.d === b.d;
export const pow10 = (exponent: number) => 10n ** BigInt(exponent);
/** mantissa / 10^scale */
export const decimal = (mantissa: bigint, scale: number) => ratio(mantissa, pow10(scale));

/** Digits after the point if the ratio terminates, otherwise null. */
export function places(value: Ratio): number | null {
  let rest = value.d, twos = 0, fives = 0;
  while (rest % 2n === 0n) { rest /= 2n; twos++; }
  while (rest % 5n === 0n) { rest /= 5n; fives++; }
  return rest === 1n ? Math.max(twos, fives) : null;
}

export const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Decimal text at a fixed number of places, rounding half to even. */
export function toFixed(value: Ratio, digits: number, grouped = true): string {
  const scaled = (value.n < 0n ? -value.n : value.n) * pow10(digits);
  let quotient = scaled / value.d;
  const twice = (scaled % value.d) * 2n;
  if (twice > value.d || (twice === value.d && quotient % 2n === 1n)) quotient++;
  const text = quotient.toString().padStart(digits + 1, "0");
  const whole = text.slice(0, text.length - digits), rest = digits ? "." + text.slice(-digits) : "";
  return (value.n < 0n && quotient ? "-" : "") + (grouped ? group(whole) : whole) + rest;
}

export interface Shown {
  /** What the page prints large. */
  text: string;
  /** True when `text` is the whole value and not a rounding of it. */
  complete: boolean;
  /** The value with nothing dropped: a terminating decimal, or a fraction. */
  exact: string;
}

export function show(value: Ratio, grouped = true): Shown {
  const terminating = places(value);
  if (terminating !== null && terminating <= 6) {
    const text = toFixed(value, terminating, grouped);
    return { text, complete: true, exact: text };
  }
  const magnitude = (value.n < 0n ? -value.n : value.n) / value.d;
  // Small numbers keep four significant digits, large ones keep two decimals.
  let digits = magnitude >= 1000n ? 2 : magnitude >= 1n ? 3 : 4;
  if (magnitude === 0n) {
    let size = value.n < 0n ? -value.n : value.n;
    while (digits < 30 && size * 1000n < value.d * 1n && size) { size *= 10n; digits++; }
  }
  return {
    text: toFixed(value, digits, grouped),
    complete: false,
    exact: terminating !== null && terminating <= 60
      ? toFixed(value, terminating, grouped)
      : `${value.n < 0n ? "-" : ""}${group((value.n < 0n ? -value.n : value.n).toString())}/${group(value.d.toString())}`,
  };
}
