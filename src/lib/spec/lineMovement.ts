/**
 * Line movement.
 *
 * A price that shortens is money arriving; a price that drifts out is money
 * leaving. Movement is measured on the implied probability of one side so that
 * a book's change of vig cannot be mistaken for a change of opinion.
 *
 * The desk's interest is narrow and honest: is the price we are looking at
 * moving away from us? If it is, the CLV case for taking it now is stronger
 * than the EV case for waiting.
 */

import { implied } from './oddsMath.ts';
import type { DecimalPrice } from './types.ts';

export interface PriceTick {
  /** Epoch milliseconds. */
  at: number;
  price: DecimalPrice;
}

export interface MovementOptions {
  /** A move of this many implied points counts as steam. */
  steamPts?: number;
  /** Window, milliseconds, inside which a large move is steam rather than drift. */
  steamWindowMs?: number;
}

export const DEFAULT_STEAM_PTS = 1.5;
export const DEFAULT_STEAM_WINDOW_MS = 3 * 60 * 1000;

export type MovementDirection = 'in' | 'out' | 'none';
export type MovementVerdict = 'take_now' | 'wait' | 'neutral';

export interface MovementRead {
  ticks: number;
  openingPrice: DecimalPrice;
  currentPrice: DecimalPrice;
  /** Change in implied probability of the tracked side, percentage points. */
  driftPts: number;
  /** 'in' = shortening (money arriving), 'out' = drifting away from us. */
  direction: MovementDirection;
  /** Largest single-interval implied move, percentage points. */
  biggestStepPts: number;
  /** True when a single step inside the steam window moved at least `steamPts`. */
  steam: boolean;
  steamPts: number;
  /** Sign changes in the interval deltas — a book arguing with itself. */
  reversals: number;
  verdict: MovementVerdict;
  note: string;
}

export const MIN_MOVEMENT_TICKS = 2;

/** Reads a single side's price history in time order. Unsorted input is sorted. */
export function readMovement(ticks: readonly PriceTick[], options: MovementOptions = {}): MovementRead | null {
  if (ticks.length < MIN_MOVEMENT_TICKS) return null;
  const steamPts = options.steamPts ?? DEFAULT_STEAM_PTS;
  const steamWindowMs = options.steamWindowMs ?? DEFAULT_STEAM_WINDOW_MS;

  const ordered = [...ticks].sort((left, right) => left.at - right.at);
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  const opening = implied(first.price);
  const current = implied(last.price);
  const driftPts = Number(((current - opening) * 100).toFixed(3));

  const steps: Array<{ pts: number; spanMs: number }> = [];
  for (let index = 1; index < ordered.length; index += 1) {
    const step = implied(ordered[index].price) - implied(ordered[index - 1].price);
    steps.push({ pts: step * 100, spanMs: ordered[index].at - ordered[index - 1].at });
  }
  const biggestStepPts = Number(
    steps.reduce((acc, step) => (Math.abs(step.pts) > Math.abs(acc) ? step.pts : acc), 0).toFixed(3),
  );
  const steam = steps.some((step) => Math.abs(step.pts) >= steamPts && step.spanMs <= steamWindowMs);

  let reversals = 0;
  for (let index = 1; index < steps.length; index += 1) {
    if (steps[index].pts * steps[index - 1].pts < 0) reversals += 1;
  }

  const direction: MovementDirection = Math.abs(driftPts) < 0.01 ? 'none' : driftPts > 0 ? 'in' : 'out';
  // A price shortening on our side will not come back to us; drift may.
  const verdict: MovementVerdict = direction === 'in' ? 'take_now' : direction === 'out' ? 'wait' : 'neutral';

  const note =
    direction === 'none'
      ? 'Price is flat across the track.'
      : direction === 'in'
        ? 'Shortening — money is arriving on this side.'
        : 'Drifting out — the market is losing faith in this side.';

  return {
    ticks: ordered.length,
    openingPrice: first.price,
    currentPrice: last.price,
    driftPts,
    direction,
    biggestStepPts,
    steam,
    steamPts,
    reversals,
    verdict,
    note,
  };
}

/**
 * Movement worked against a bet already placed. A bet is only "moving for" us
 * when the price has shortened since we took it.
 */
export function movementAgainst(
  read: MovementRead,
  takenPrice: DecimalPrice,
): { signedPts: number; against: boolean } {
  const signedPts = Number(((implied(read.currentPrice) - implied(takenPrice)) * 100).toFixed(3));
  return { signedPts, against: signedPts < 0 };
}

/** Steam on the other side of the book is the same steam, seen from behind. */
export function steamAlert(read: MovementRead): { alert: 'steam' | 'watch' | 'quiet'; magnitude: number } {
  const magnitude = Math.abs(read.driftPts);
  if (read.steam && magnitude >= read.steamPts) return { alert: 'steam', magnitude };
  if (magnitude >= read.steamPts / 2) return { alert: 'watch', magnitude };
  return { alert: 'quiet', magnitude };
}
