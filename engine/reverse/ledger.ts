/** Counts what the search could have matched, not only what it did.
 *
 * Every value the search produces is written down next to the numbers the claim
 * might have been: same sign, same decimals, same trailing zeros, between half
 * and twice its size. The share of those decoys that some program of equal or
 * lower cost reaches is the chance that a number with nothing behind it would
 * have been explained just as well.
 */

import type { Claim } from "./claim.ts";
import type { Program } from "./program.ts";

/** A mistake, or none, together with what it needs to be specified. */
export interface Slip { key: string; mistakes: Program["mistakes"]; cost: number }

export interface Hit { cost: number; own: number; slip: Slip; make: () => Program }

const SPREAD = 2;
/** Rounding to whole numbers is a choice. Rounding decimals is how decimals are written. */
const ROUND_WHOLE = 1.5, ROUND_DECIMAL = 0.3, CUT = 3;
const KEEP = 400;

export class Ledger {
  readonly claim: Claim;
  readonly hits: Hit[] = [];
  /** Cheapest total cost of reaching each decoy, by its position on the claim's grid. */
  private readonly cheapest = new Map<number, number>();
  private readonly texts = new Map<string, number>();
  /** The same without the slip's cost, kept apart by slip, for several claims at once. */
  readonly bySlip: Map<string, { slip: Slip; own: Map<number, number> }> | null;
  private readonly low: number;
  private readonly high: number;
  private readonly slack: number;
  /** Grid points between decoys: a claim of 500 is compared with other multiples of 100. */
  private readonly stride: number;
  private readonly weight: number;
  ceiling = Infinity;

  constructor(claim: Claim, joint: boolean) {
    this.claim = claim;
    this.bySlip = joint ? new Map() : null;
    const place = claim.size / claim.stepSize;
    const digits = claim.value && !claim.fractional && place > 0 && place < 1e15 ? /0*$/.exec(String(Math.round(place)))![0].length : 0;
    this.stride = 10 ** digits;
    this.low = claim.size / SPREAD;
    this.high = claim.size ? claim.size * SPREAD : claim.stepSize * 3;
    this.slack = claim.size * 1e-12;
    let weight = 0;
    const from = Math.max(1, Math.ceil(this.low / claim.stepSize / this.stride)), to = Math.floor(this.high / claim.stepSize / this.stride);
    if (to - from < 5000) for (let at = from; at <= to; at++) weight += Math.log((at + 0.5) / (at - 0.5));
    else weight = Math.log(to / from);
    this.weight = weight + (claim.size ? 0 : 1);
  }

  see(value: number, own: number, slip: Slip, make: () => Program): void {
    const { claim } = this;
    if (!claim.value || (value < 0) !== claim.negative && value !== 0) return;
    const size = value < 0 ? -value : value;
    if (!(size >= this.low - claim.stepSize && size <= this.high + claim.stepSize)) return;
    const place = size / claim.stepSize, near = Math.round(place), off = Math.abs(place - near);
    const exact = off <= 1e-9 + place * 1e-12;
    const extra = exact ? 0 : claim.fractional || claim.stepSize < 1 ? ROUND_DECIMAL : ROUND_WHOLE;
    this.mark(near, own + extra, slip);
    // 10.5 can be written as 10 or as 11.
    if (off > 0.5 - 1e-9) this.mark(near - 1, own + extra, slip);
    if (Math.abs(size - claim.size) <= claim.stepSize / 2 + this.slack) { this.keep(own + extra, slip, make); return; }
    if (exact) return;
    const cut = Math.floor(place);
    if (cut === near) return;
    this.mark(cut, own + CUT, slip);
    if (size >= claim.size && size < claim.size + claim.stepSize) {
      this.keep(own + CUT, slip, () => { const program = make(); return { ...program, ending: "cut", mistakes: [...program.mistakes, "cut_decimals"] }; });
    }
  }

  private mark(at: number, own: number, slip: Slip) {
    if (this.stride > 1 && at % this.stride) return;
    const total = own + slip.cost, known = this.cheapest.get(at);
    if (known === undefined || total < known) this.cheapest.set(at, total);
    if (!this.bySlip) return;
    let group = this.bySlip.get(slip.key);
    if (!group) this.bySlip.set(slip.key, (group = { slip, own: new Map() }));
    const before = group.own.get(at);
    if (before === undefined || own < before) group.own.set(at, own);
  }

  keep(own: number, slip: Slip, make: () => Program) {
    const cost = own + slip.cost;
    if (cost >= this.ceiling) return;
    this.hits.push({ cost, own, slip, make });
    if (this.hits.length < KEEP * 2) return;
    this.hits.sort((a, b) => a.cost - b.cost);
    this.hits.length = KEEP;
    this.ceiling = this.hits[KEEP - 1].cost;
  }

  /** A result that is a cell's own text. */
  seeText(text: string, value: number, own: number, slip: Slip, make: () => Program) {
    const known = this.texts.get(text), total = own + slip.cost;
    if (known === undefined || total < known) this.texts.set(text, total);
    if (this.claim.value === null) { if (this.claim.open ? text.startsWith(this.claim.text) : text === this.claim.text) this.keep(own, slip, make); }
    else if (text === this.claim.text) { this.see(Number.isNaN(value) ? this.claim.size * (this.claim.negative ? -1 : 1) : value, own, slip, make); }
    else if (!Number.isNaN(value)) this.see(value, own, slip, make);
  }

  private share(at: number) { const k = at / this.stride; return k >= 1 ? Math.log((k + 0.5) / (k - 0.5)) / this.weight : 1 / this.weight; }

  /** Chance that a decoy is matched at this cost or less. */
  chance(cost: number): number {
    let sum = 0;
    for (const [at, cheapest] of this.cheapest) if (cheapest <= cost + 1e-9 && this.inside(at)) sum += this.share(at);
    return Math.min(1, sum);
  }

  private inside(at: number) { const size = at * this.claim.stepSize; return size >= this.low && size <= this.high; }

  /** For a claim that is words: the share of the column's cells that would have matched. */
  chanceText(cost: number, cells: Set<string>): number {
    let reached = 0;
    for (const text of cells) if ((this.texts.get(text) ?? Infinity) <= cost + 1e-9) reached++;
    return Math.min(1, Math.max(reached, 1) / Math.max(cells.size, 1));
  }

  /** Decoy shares by own cost, for the slips allowed, as a histogram. */
  histogram(allowed: (slip: Slip) => boolean, bin: number, bins: number): Float64Array {
    const best = new Map<number, number>();
    for (const { slip, own } of this.bySlip!.values()) {
      if (!allowed(slip)) continue;
      for (const [at, cost] of own) if (this.inside(at) && cost < (best.get(at) ?? Infinity)) best.set(at, cost);
    }
    const out = new Float64Array(bins);
    for (const [at, cost] of best) { const slot = Math.floor(cost / bin); if (slot < bins) out[slot] += this.share(at); }
    return out;
  }
}
