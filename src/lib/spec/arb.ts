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

export interface MiddleEconomics {
  windowType: 'double_win' | 'win_push';
  stakeA100: number;
  stakeB100: number;
  missLossWorst: number;
  windowNetProfit: number;
  breakevenWindowProbPct: number;
}

/**
 * Evaluates $100 equalized-loss middle economics:
 * - windowType: 'double_win' for >= 1.0-pt full middles (both legs can win on an integer margin)
 *   vs. 'win_push' for 0.5-pt half-middles (one leg wins, integer leg pushes).
 * - Equalizes miss payout across both sides: stakeA100 * decA ~= stakeB100 * decB.
 * - breakevenWindowProbPct = missLossWorst / (windowNetProfit + missLossWorst) * 100.
 */
export function evaluateMiddleEconomics(params: {
  decimalA: DecimalPrice;
  decimalB: DecimalPrice;
  gapPoints: number;
  pushLeg?: 'A' | 'B' | null;
}): MiddleEconomics | null {
  const { decimalA, decimalB, gapPoints, pushLeg = null } = params;
  if (
    !Number.isFinite(decimalA) ||
    !Number.isFinite(decimalB) ||
    decimalA <= 1 ||
    decimalB <= 1 ||
    !Number.isFinite(gapPoints) ||
    gapPoints <= 0
  ) {
    return null;
  }

  const invA = 1 / decimalA;
  const invB = 1 / decimalB;
  const impliedSum = invA + invB;

  const stakeA100 = Number(((invA / impliedSum) * 100).toFixed(2));
  const stakeB100 = Number((100 - stakeA100).toFixed(2));

  const netIfAOnly = stakeA100 * decimalA - 100;
  const netIfBOnly = stakeB100 * decimalB - 100;
  const missLossWorst = Number(Math.max(0, -Math.min(netIfAOnly, netIfBOnly)).toFixed(2));

  const windowType: MiddleEconomics['windowType'] = gapPoints >= 1.0 - 1e-6 ? 'double_win' : 'win_push';
  let rawWindowNet = 0;
  if (windowType === 'double_win') {
    rawWindowNet = stakeA100 * decimalA + stakeB100 * decimalB - 100;
  } else if (pushLeg === 'A') {
    rawWindowNet = stakeB100 * (decimalB - 1);
  } else if (pushLeg === 'B') {
    rawWindowNet = stakeA100 * (decimalA - 1);
  } else {
    rawWindowNet = Math.min(stakeA100 * (decimalA - 1), stakeB100 * (decimalB - 1));
  }
  const windowNetProfit = Number(Math.max(0, rawWindowNet).toFixed(2));
  const denom = windowNetProfit + missLossWorst;
  const breakevenWindowProbPct =
    denom > 0 ? Number(((missLossWorst / denom) * 100).toFixed(2)) : 100;

  return {
    windowType,
    stakeA100,
    stakeB100,
    missLossWorst,
    windowNetProfit,
    breakevenWindowProbPct,
  };
}

/**
 * Kalshi quadratic fee schedule:
 * ceil_centicent(multiplier * coeff * contracts * P * (1 - P))
 * where coeff = 0.07 (taker) or 0.0175 (maker).
 */
export function kalshiTradeFeeUsd(
  contracts: number,
  priceDollars: number,
  role: 'taker' | 'maker' = 'taker',
  multiplier = 1
): number {
  if (!Number.isFinite(contracts) || contracts <= 0) return 0;
  if (!Number.isFinite(priceDollars) || priceDollars <= 0 || priceDollars >= 1) return 0;
  const safeMult = Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 0;
  if (safeMult === 0) return 0;
  const coeff = role === 'maker' ? 0.0175 : 0.07;
  const raw = safeMult * coeff * contracts * priceDollars * (1 - priceDollars);
  return Math.ceil(Math.max(0, raw) * 10_000 - 1e-9) / 10_000;
}

