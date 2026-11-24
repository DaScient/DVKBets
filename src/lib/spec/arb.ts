/**
 * Arbitrage detection and dutch staking.
 *
 * Ported from sedemmler/wagerbrain `strats/arb.py`, where `arb_percentage`
 * ended in a bare `pass` and happily divided a one-legged "arb" by its own
 * implied price — reporting a 100% edge. Arity is enforced here.
 *
 * Stakes are integer cents split by the largest-remainder method so the legs
 * sum to the total exactly; a dutch that is off by a cent is a dutch that loses
 * money on one outcome.
 */

import { implied } from './oddsMath.ts';
import type { Cents, DecimalPrice } from './types.ts';

export interface ArbPercentage {
  /** Sum of implied probabilities. Below 1 is an arb. */
  overround: number;
  implied: number[];
  /** 1 - overround, positive only when arb. */
  edgePct: number;
}

/** Returns null for fewer than two legs — the upstream defect. */
export function arbPercentage(prices: readonly DecimalPrice[]): ArbPercentage | null {
  if (prices.length < 2) return null;
  const impliedPrices = prices.map(implied);
  const overround = impliedPrices.reduce((acc, value) => acc + value, 0);
  return {
    overround: Number(overround.toFixed(6)),
    implied: impliedPrices,
    edgePct: Number(((1 - overround) * 100).toFixed(3)),
  };
}

export function isArb(prices: readonly DecimalPrice[], minEdgePct = 0): boolean {
  const percentage = arbPercentage(prices);
  return percentage != null && percentage.edgePct > minEdgePct;
}

function largestRemainderSplit(total: Cents, weights: readonly number[]): Cents[] {
  const sum = weights.reduce((acc, value) => acc + value, 0);
  if (sum <= 0) return weights.map(() => 0);
  const exact = weights.map((weight) => (weight / sum) * total);
  const floors = exact.map((value) => Math.floor(value));
  let remaining = total - floors.reduce((acc, value) => acc + value, 0);
  const order = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder);
  for (const { index } of order) {
    if (remaining <= 0) break;
    floors[index] += 1;
    remaining -= 1;
  }
  return floors;
}

/** Leg stakes so every outcome returns the same profit. */
export function arbStakes(totalCents: Cents, prices: readonly DecimalPrice[]): Cents[] | null {
  const percentage = arbPercentage(prices);
  if (!percentage) return null;
  return largestRemainderSplit(Math.max(0, Math.round(totalCents)), percentage.implied);
}

export interface DutchReceipt {
  stakes: Cents[];
  totalStake: Cents;
  /** Profit if each leg wins, in cents. Constant when the dutch is balanced. */
  profits: Cents[];
  balanced: boolean;
  balancedToCents: Cents;
  guaranteed: boolean;
  edgePct: number;
}

export function dutchReceipt(totalCents: Cents, prices: readonly DecimalPrice[]): DutchReceipt | null {
  const stakes = arbStakes(totalCents, prices);
  const percentage = arbPercentage(prices);
  if (!stakes || !percentage) return null;

  const totalStake = stakes.reduce((acc, value) => acc + value, 0);
  const profits = stakes.map((stake, index) => Math.round(stake * prices[index]) - totalStake);
  const spread = Math.max(...profits) - Math.min(...profits);

  return {
    stakes,
    totalStake,
    profits,
    balanced: spread <= 1,
    balancedToCents: spread,
    guaranteed: Math.min(...profits) > 0,
    edgePct: percentage.edgePct,
  };
}
