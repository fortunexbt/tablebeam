/** Several numbers from one answer, explained by one slip.
 *
 * A lone small number fits many calculations. Three numbers that all fall into
 * place under the same slip are much harder to get by luck, and the arithmetic
 * for that is done here: the slip is paid for once, each number pays for its
 * own calculation, and the chance is that of independent decoys, one for each
 * number, all being matched under any one slip at the same total cost.
 */

import type { Hit, Ledger, Slip } from "./ledger.ts";

export interface Joint { slip: Slip; hits: Hit[]; cost: number; chance: number }

const BIN = 0.5, BINS = 120;
const parts = (slip: Slip) => (slip.key ? slip.key.split("+") : []);
const within = (inner: Slip, outer: Set<string>) => parts(inner).every((part) => outer.has(part));

function convolve(histograms: Float64Array[]): Float64Array {
  let total = histograms[0];
  for (const next of histograms.slice(1)) {
    const out = new Float64Array(BINS);
    for (let a = 0; a < BINS; a++) if (total[a]) for (let b = 0; a + b < BINS; b++) out[a + b] += total[a] * next[b];
    total = out;
  }
  for (let at = 1; at < BINS; at++) total[at] += total[at - 1];
  return total;
}

export function explainTogether(ledgers: Ledger[], keep: number): Joint[] {
  const slips = new Map<string, Slip>();
  for (const ledger of ledgers) for (const { slip } of ledger.hits) slips.set(slip.key, slip);
  const found: Joint[] = [];
  for (const slip of slips.values()) {
    const allowed = new Set(parts(slip));
    const hits = ledgers.map((ledger) => ledger.hits.filter((hit) => within(hit.slip, allowed)).reduce<Hit | null>((best, hit) => (!best || hit.own < best.own ? hit : best), null));
    if (hits.some((hit) => hit === null) || (slip.key && !hits.some((hit) => hit!.slip.key === slip.key))) continue;
    found.push({ slip, hits: hits as Hit[], cost: slip.cost + hits.reduce((sum, hit) => sum + hit!.own, 0), chance: 1 });
  }
  found.sort((a, b) => a.cost - b.cost);
  found.length = Math.min(found.length, keep);
  if (!found.length) return found;

  // What every slip could have matched, less what it could match without being a slip at all.
  const every = new Map<string, Slip>();
  for (const ledger of ledgers) for (const { slip } of ledger.bySlip!.values()) every.set(slip.key, slip);
  const most = found.at(-1)!.cost;
  const plain = convolve(ledgers.map((ledger) => ledger.histogram((slip) => slip.key === "", BIN, BINS)));
  const chances = found.map(({ cost }) => plain[Math.min(BINS - 1, Math.floor(cost / BIN))]);
  for (const slip of every.values()) {
    if (!slip.key || slip.cost > most) continue;
    const outer = new Set(parts(slip));
    const mine = convolve(ledgers.map((ledger) => ledger.histogram((other) => within(other, outer), BIN, BINS)));
    const lesser = outer.size < 2 ? plain : convolve(ledgers.map((ledger) => ledger.histogram((other) => other.key !== slip.key && within(other, outer), BIN, BINS)));
    found.forEach(({ cost }, at) => {
      const slot = Math.floor((cost - slip.cost) / BIN);
      if (slot >= 0) chances[at] += Math.max(0, mine[Math.min(BINS - 1, slot)] - lesser[Math.min(BINS - 1, slot)]);
    });
  }
  found.forEach((joint, at) => { joint.chance = Math.min(1, chances[at]); });
  return found;
}
