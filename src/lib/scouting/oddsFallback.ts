/**
 * Stale-odds fallback ladder (ports `strategies/odds_fallback.py`).
 *
 * When a book stops quoting, the desk still needs a number — but it must say
 * which rung of the ladder produced it. Rungs are ordered from strongest to
 * weakest and the chain stops at the first usable one:
 *
 *   1. live quote from the book        (direct)
 *   2. recent same-book snapshot       (decayed, weight < 1)
 *   3. older snapshot inside the cutoff (decayed hard, still same book)
 *   4. parity-derived opposite side    (arithmetic, *not* a market price)
 *   5. nothing                         (refuse to price)
 *
 * Rung 4 is deliberately last and always flagged: a derived price inherits the
 * vig of the leg it was derived from, so it can never be treated as an unvigned
 * market price without going through the de-vig again.
 */

import { clampDecimal } from '../spec/oddsMath.ts';
import type { DecimalPrice } from '../spec/types.ts';

/** Per-minute decay coefficient on snapshot weight (η=0.05 => ~0.61 at 10m, ~0.22 at 30m, <0.15 past 38m). */
export const DEFAULT_DECAY_ETA = 0.05;
/** Hard cutoff — beyond this a snapshot is not offered at all. */
export const DEFAULT_MAX_AGE_MINUTES = 45;
export const MIN_USABLE_WEIGHT = 0.15;

export interface SnapshotQuote {
  price: DecimalPrice;
  ageMinutes: number;
  book: string;
}

export type LadderRung = 'live_book' | 'recent_snapshot' | 'stale_snapshot' | 'parity_derived' | 'none';

export interface LadderResult {
  rung: LadderRung;
  price: DecimalPrice | null;
  /** 1.0 for a live quote, less for snapshots, null for derived. */
  weight: number | null;
  /** True when only one side of the pair is present and the other was derived. */
  derived: boolean;
  reason: string;
  usable: boolean;
}

/** Exponential recency weight. η=0.05 keeps a 10-minute-old quote at ~0.61 and drops below 0.15 past 38m. */
export function decayWeight(ageMinutes: number, eta = DEFAULT_DECAY_ETA): number {
  if (!Number.isFinite(ageMinutes) || ageMinutes <= 0) return 1;
  return Number(Math.exp(-eta * ageMinutes).toFixed(4));
}

/** Recency-weighted average across same-book snapshots. */
export function weightedQuote(quotes: readonly SnapshotQuote[], eta = DEFAULT_DECAY_ETA): number | null {
  const usable = quotes.filter((quote) => Number.isFinite(quote.price) && quote.price > 1.0001);
  if (usable.length === 0) return null;
  let weighted = 0;
  let weight = 0;
  for (const quote of usable) {
    const w = decayWeight(quote.ageMinutes, eta);
    weighted += clampDecimal(quote.price) * w;
    weight += w;
  }
  return weight === 0 ? null : Number((weighted / weight).toFixed(3));
}

/**
 * Parity: deriving the other side buys a number at the cost of a double vig. The
 * complementary price is 1/(1 - 1/price) only in a fair two-way book, so the
 * result is returned unvignned-looking and marked `derived`.
 */
export function parityPrice(price: DecimalPrice): DecimalPrice | null {
  const decimal = clampDecimal(price);
  const impliedOther = 1 - 1 / decimal;
  if (impliedOther <= 0.0001) return null;
  return Number((1 / impliedOther).toFixed(3));
}

export function resolveQuote(input: {
  livePrice?: DecimalPrice | null;
  snapshots?: readonly SnapshotQuote[];
  oppositeLivePrice?: DecimalPrice | null;
  maxAgeMinutes?: number;
  eta?: number;
}): LadderResult {
  if (input.livePrice != null && Number.isFinite(input.livePrice) && input.livePrice > 1.0001) {
    return { rung: 'live_book', price: clampDecimal(input.livePrice), weight: 1, derived: false, reason: 'Live quote from the book.', usable: true };
  }

  const cutoff = input.maxAgeMinutes ?? DEFAULT_MAX_AGE_MINUTES;
  const inRange = (input.snapshots ?? []).filter((quote) => quote.ageMinutes <= cutoff);

  const recent = inRange.filter((quote) => decayWeight(quote.ageMinutes, input.eta) >= MIN_USABLE_WEIGHT);
  const recentPrice = weightedQuote(recent, input.eta);
  if (recentPrice != null) {
    return {
      rung: 'recent_snapshot',
      price: recentPrice,
      weight: decayWeight(Math.min(...recent.map((quote) => quote.ageMinutes)), input.eta),
      derived: false,
      reason: `No live quote — ${recent.length} snapshot(s) inside the ${cutoff}m window, recency weighted.`,
      usable: true,
    };
  }

  const stalePrice = weightedQuote(inRange, input.eta);
  if (stalePrice != null) {
    return {
      rung: 'stale_snapshot',
      price: stalePrice,
      weight: decayWeight(Math.min(...inRange.map((quote) => quote.ageMinutes)), input.eta),
      derived: false,
      reason: `Only stale snapshots inside the ${cutoff}m cutoff — weight below usable floor.`,
      usable: false,
    };
  }

  if (input.oppositeLivePrice != null) {
    const derived = parityPrice(input.oppositeLivePrice);
    if (derived != null) {
      return {
        rung: 'parity_derived',
        price: derived,
        weight: null,
        derived: true,
        reason: 'Derived from the opposite side — carries that leg’s vig.',
        usable: true,
      };
    }
  }

  return { rung: 'none', price: null, weight: null, derived: false, reason: 'No quote and nothing to derive from.', usable: false };
}

/** Gaps in an ordered line set; a jump above `maxGap` means the ladder is broken. */
export function ladderGaps(lines: readonly number[], maxGap = 2): Array<{ after: number; before: number; size: number }> {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const gaps: Array<{ after: number; before: number; size: number }> = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const size = Number((sorted[i] - sorted[i - 1]).toFixed(2));
    if (size > maxGap) gaps.push({ after: sorted[i], before: sorted[i - 1], size });
  }
  return gaps;
}
