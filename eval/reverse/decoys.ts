/** Numbers with nothing behind them, shaped like the real answer they stand in for. */

import { random, type Case } from "./lib.ts";

/** Same decimals and trailing zeros as the truth, between half and twice its size, evenly on a log scale. */
export function decoysOf(item: Case, count: number, seed: number): string[] {
  const shape = /^(-?)(\d+)(?:\.(\d+))?(?:\.\.\.)?$/.exec(item.truth);
  if (!shape) return [];
  const [, sign, whole, fraction = ""] = shape;
  // A long fraction is how a computer writes an average. People and models write two places.
  const places = item.truth.endsWith("...") || fraction.length > 4 ? 2 : fraction.length;
  const zeros = places ? 0 : /0*$/.exec(whole)![0].length === whole.length ? 0 : /0*$/.exec(whole)![0].length;
  const size = Number(`${whole}.${fraction || 0}`), step = 10 ** (places ? -places : zeros), next = random(seed);
  if (!size) return [];
  const low = Math.max(1, Math.ceil(size / 2 / step)), high = Math.floor((size * 2) / step);
  if (high <= low) return [];
  return Array.from({ length: count }, () => {
    const at = Math.min(high, Math.max(low, Math.floor(Math.exp(Math.log(low - 0.5) + next() * (Math.log(high + 0.5) - Math.log(low - 0.5))) + 0.5)));
    return sign + (at * step).toFixed(places);
  });
}

export const hash = (text: string) => [...text].reduce((sum, char) => (Math.imul(sum, 31) + char.charCodeAt(0)) | 0, 7);

/** The truth with one digit changed, the slip of a typing finger. No calculation is behind it either. */
export function typosOf(item: Case, count: number, seed: number): string[] {
  const next = random(seed + 1), text = item.truth.replace("...", ""), places = /\.(\d+)/.exec(text)?.[1].length ?? 0;
  const base = places > 2 ? Number(text).toFixed(2) : text, at = [...base.matchAll(/\d/g)].map(({ index }) => index);
  return Array.from({ length: count }, () => {
    const spot = at[Math.floor(next() * at.length)], old = Number(base[spot]), lowest = spot === at[0] && at.length > 1 ? 1 : 0;
    let digit = old;
    while (digit === old) digit = lowest + Math.floor(next() * (10 - lowest));
    return base.slice(0, spot) + digit + base.slice(spot + 1);
  });
}
