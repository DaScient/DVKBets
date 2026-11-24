/**
 * Price conversion, EV and staking arithmetic.
 *
 * Ported from sedemmler/wagerbrain (`odds.py`, `bankroll.py`) with the two
 * defects that repo carries fixed in place:
 *
 *  - `arb_percentage` had no arity guard, so a one-legged arb divided by a
 *    single implied price and reported a 100% edge. Fixed here in `arb.ts`.
 *  - `fibonacci_bankroll` clamped `bet_num` to `fib[-1]` (a *stake*, not an
 *    index) and compared against `len(fib)` instead of `len(fib) - 1`, so any
 *    bet_num >= 12 indexed past the end. Fixed here with `fibIndex`.
 *
 * Everything downstream (kelly, parlay, arb, CLV) calls through this module so
 * there is exactly one place where a price becomes a probability.
 */

import { MIN_DECIMAL_PRICE, ODDS_EPSILON, type AmericanPrice, type DecimalPrice, type OddsFormat } from './types.ts';

const round = (value: number, digits: number): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/** American strings may arrive as "+145", "-110", "145". */
export function parseAmerican(raw: string | number | null | undefined): AmericanPrice | null {
  if (raw == null) return null;
  const text = String(raw).trim().replace(/[\s,]/g, '').toUpperCase();
  if (text === '') return null;
  if (text === 'EVEN' || text === 'EV' || text === 'PK' || text === 'PICK') return 100;
  const match = /^([+-]?)(\d+(?:\.\d+)?)$/.exec(text);
  if (!match) return null;
  const sign = match[1];
  const magnitude = Number(match[2]);
  if (!Number.isFinite(magnitude) || magnitude === 0) return null;
  if (sign === '-') return -magnitude;
  if (sign === '+') return magnitude;
  return magnitude >= 100 ? magnitude : -magnitude;
}

export function clampDecimal(value: number): DecimalPrice {
  if (!Number.isFinite(value)) return MIN_DECIMAL_PRICE;
  return Math.max(MIN_DECIMAL_PRICE, value);
}

export function americanToDecimal(price: AmericanPrice): DecimalPrice {
  if (!Number.isFinite(price) || price === 0) return MIN_DECIMAL_PRICE;
  return clampDecimal(price > 0 ? price / 100 + 1 : 100 / Math.abs(price) + 1);
}

/**
 * Decimal -> American with canonical pick'em symmetry: decimal === 2.00 -> +100
 * (aligned with server/dvkMath.ts and server/predictionsQuant.ts; diverges from
 * wagerbrain's `d <= 2` which returned -100 at 2.0).
 */
export function decimalToAmerican(price: DecimalPrice): AmericanPrice {
  const decimal = clampDecimal(price);
  if (decimal < 2 - ODDS_EPSILON) return round(-100 / (decimal - 1), 2);
  return round((decimal - 1) * 100, 2);
}

/**
 * Convert an implied/fair win probability (0 < p < 1) to integer American odds
 * with canonical pick'em symmetry (p = 0.5 -> +100). Returns null for out-of-range
 * or missing probabilities.
 */
export function probToAmericanOdds(prob: number | null | undefined): number | null {
  if (prob == null || !Number.isFinite(prob) || prob <= 0 || prob >= 1) return null;
  if (Math.abs(prob - 0.5) < ODDS_EPSILON) return 100;
  if (prob > 0.5) return -Math.round((prob / (1 - prob)) * 100);
  return Math.round(((1 - prob) / prob) * 100);
}

export function fractionalToDecimal(numerator: number, denominator: number): DecimalPrice {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return MIN_DECIMAL_PRICE;
  }
  return clampDecimal(numerator / denominator + 1);
}

export function decimalToFractional(price: DecimalPrice): { numerator: number; denominator: number } {
  const target = clampDecimal(price) - 1;
  let best = { numerator: 1, denominator: 1, error: Math.abs(target - 1) };
  for (const denominator of [1, 2, 3, 4, 5, 10, 20, 25, 50, 100]) {
    const numerator = Math.max(1, Math.round(target * denominator));
    const error = Math.abs(target - numerator / denominator);
    if (error < best.error - ODDS_EPSILON) best = { numerator, denominator, error };
  }
  return { numerator: best.numerator, denominator: best.denominator };
}

export function toDecimal(value: number | string | null | undefined, format: OddsFormat): DecimalPrice | null {
  if (value == null) return null;
  if (format === 'american') {
    const parsed = parseAmerican(value);
    return parsed == null ? null : americanToDecimal(parsed);
  }
  const numeric = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(numeric)) return null;
  return clampDecimal(numeric);
}

export function toAmerican(value: number | string | null | undefined, format: OddsFormat): AmericanPrice | null {
  if (format === 'american') return parseAmerican(value as string | number | null | undefined);
  const decimal = toDecimal(value, format);
  return decimal == null ? null : decimalToAmerican(decimal);
}

/** Multiplicative parlay of legs already in decimal form. */
export function parlayDecimal(prices: readonly DecimalPrice[]): DecimalPrice {
  return prices.reduce((acc, price) => acc * clampDecimal(price), 1);
}

/** Single-leg implied probability, vig included. */
export function implied(price: DecimalPrice): number {
  return 1 / clampDecimal(price);
}

export function parlayImplied(prices: readonly DecimalPrice[]): number {
  return prices.reduce((acc, price) => acc * implied(price), 1);
}

export function profitOf(stake: number, price: DecimalPrice): number {
  return stake * (clampDecimal(price) - 1);
}

export function payoutOf(stake: number, price: DecimalPrice): number {
  return stake * clampDecimal(price);
}

/**
 * Push-aware Expected Value per 1 unit staked:
 *   EV = P(win) * (d - 1) - P(loss) * 1 + P(push) * 0
 * where P(loss) = max(0, 1 - P(win) - P(push)).
 * Reduces identically to p * (d - 1) - (1 - p) when pushProb === 0.
 */
export function evPerUnit(prob: number, price: DecimalPrice, pushProb = 0): number {
  const b = clampDecimal(price) - 1;
  const pPush = Math.max(0, Math.min(1 - Math.max(0, prob), Number.isFinite(pushProb) ? pushProb : 0));
  const pLoss = Math.max(0, 1 - prob - pPush);
  return prob * b - pLoss;
}

export function evOf(stake: number, prob: number, price: DecimalPrice, pushProb = 0): number {
  return stake * evPerUnit(prob, price, pushProb);
}

/**
 * Exact Asian quarter-line (±0.25, ±0.75) split-stake Expected Value:
 *   EV = P(win)*(d-1) + P(halfWin)*0.5*(d-1) - P(halfLoss)*0.5 - P(loss)*1
 */
export function splitQuarterLineEv(input: {
  winProb: number;
  halfWinProb?: number;
  pushProb?: number;
  halfLossProb?: number;
  lossProb?: number;
  price: DecimalPrice;
}): number {
  const b = clampDecimal(input.price) - 1;
  const pWin = Math.max(0, input.winProb);
  const pHalfWin = Math.max(0, input.halfWinProb ?? 0);
  const pPush = Math.max(0, input.pushProb ?? 0);
  const pHalfLoss = Math.max(0, input.halfLossProb ?? 0);
  const pLoss =
    input.lossProb != null
      ? Math.max(0, input.lossProb)
      : Math.max(0, 1 - pWin - pHalfWin - pPush - pHalfLoss);
  return pWin * b + pHalfWin * 0.5 * b - pHalfLoss * 0.5 - pLoss;
}

/**
 * Push-adjusted unconditional break-even win probability:
 *   P_BE(win) = (1 - P(push)) / d
 * Reduces identically to 1 / d when pushProb === 0.
 */
export function breakEvenProb(price: DecimalPrice, pushProb = 0): number {
  const pPush = Math.max(0, Math.min(0.999, Number.isFinite(pushProb) ? pushProb : 0));
  return (1 - pPush) / clampDecimal(price);
}

/**
 * Push-aware full-Kelly fraction of bankroll:
 *   f* = (b * P(win) - P(loss)) / b, where P(loss) = 1 - P(win) - P(push).
 * Negative when the price is short of the belief; reduces to (b*p - (1-p))/b when pushProb === 0.
 */
export function kellyFraction(prob: number, price: DecimalPrice, pushProb = 0): number {
  const b = clampDecimal(price) - 1;
  if (b <= 0) return 0;
  const pPush = Math.max(0, Math.min(1 - Math.max(0, prob), Number.isFinite(pushProb) ? pushProb : 0));
  const pLoss = Math.max(0, 1 - prob - pPush);
  return (b * prob - pLoss) / b;
}

export const KELLY_HOUSE_MULTIPLIER = 0.25;

export function kellyStake(
  prob: number,
  price: DecimalPrice,
  bankroll: number,
  multiplier = KELLY_HOUSE_MULTIPLIER,
  pushProb = 0
): number {
  return Math.max(0, kellyFraction(prob, price, pushProb) * bankroll * multiplier);
}

export function americanToImplied(price: AmericanPrice): number {
  return implied(americanToDecimal(price));
}

/** wagerbrain uses 0-indexed bet_num against this ladder; preserved deliberately. */
const FIBONACCI_LADDER = [1, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 100] as const;

export function fibIndex(betNum: number): number {
  const index = Math.trunc(betNum);
  if (!Number.isFinite(index) || index < 0) return 0;
  return Math.min(index, FIBONACCI_LADDER.length - 1);
}

/**
 * Staircase stake sizing. Upstream returns `None` below 2.618 decimal — that
 * refusal is the strategy contract, so it surfaces as `null` rather than 0.
 */
export function fibonacciBankroll(price: DecimalPrice, betNum = 1, unitSize = 0.01): number | null {
  if (clampDecimal(price) <= 2.618) return null;
  return unitSize * FIBONACCI_LADDER[fibIndex(betNum)];
}

const LABOUCHERE_LADDER = [0.1, 0.2, 0.4, 0.2, 0.1] as const;

/** Splits a target win into a five-leg sequence that sums to exactly the target. */
export function fiveBetLabouchereBankroll(target: number): number[] {
  return LABOUCHERE_LADDER.map((share) => target * share);
}
