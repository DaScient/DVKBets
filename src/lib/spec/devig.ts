/**
 * Vig removal, shrinkage, edge gating and stake bounding.
 *
 * The house constants here are a *mirror* of `server/dvkMath.ts:SPEC_CONSTANTS`
 * rather than a move: the live audit path keeps its own copy until the parity
 * harness proves the kernel reproduces it exactly, so no running endpoint
 * changes owners in the same step that it gains a new one.
 *
 * Contract carried over from the spec, unchanged:
 *  - de-vig is single-book and proportional; a price is never derived from a
 *    sharper book,
 *  - calibration is a linear shrink of the raw model probability toward the
 *    de-vigged market probability,
 *  - >8.5 pt calibrated edge or >12% calibrated EV is a model-error refusal,
 *  - stakes are quarter-Kelly, capped at 3u / 2% bankroll.
 */

import { clampDecimal, evPerUnit, implied, kellyFraction } from './oddsMath.ts';
import { ODDS_EPSILON, type DevigMethod, type DecimalPrice } from './types.ts';

export const MAX_EDGE_GATE = 0.085;
export const MAX_EV_GATE = 0.12;
export const KELLY_CAP = 0.25;
export const MAX_SINGLE_UNITS = 3.0;
export const MAX_PARLAY_UNITS = 2.0;
export const MAX_BANKROLL_PCT_SINGLE = 0.02;
export const MAX_BANKROLL_PCT_PARLAY = 0.015;
export const CROSS_GAME_CORRELATION_HAIRCUT = 0.035;
export const MIN_DATA_QUALITY_ACTIONABLE = 0.80;
export const MIN_NET_AGREEMENT_ACTIONABLE = 0.5;
export const DEFAULT_CALIBRATION_TEMPERATURE = 1.02;

export const EDGE_THRESHOLD = { fanduel: 0.025, espn: 0.035, none: 0.035 } as const;

export const LAMBDA_BY_MARKET = {
  moneyline: { fanduel: 0.55, espn: 0.45, none: 0.3 },
  '1x2': { fanduel: 0.5, espn: 0.4, none: 0.28 },
  draw_no_bet: { fanduel: 0.5, espn: 0.4, none: 0.28 },
  spread: { fanduel: 0.45, espn: 0.35, none: 0.25 },
  asian_handicap: { fanduel: 0.42, espn: 0.34, none: 0.24 },
  puck_line: { fanduel: 0.42, espn: 0.34, none: 0.24 },
  run_line: { fanduel: 0.42, espn: 0.34, none: 0.24 },
  total: { fanduel: 0.3, espn: 0.25, none: 0.2 },
  team_total: { fanduel: 0.28, espn: 0.24, none: 0.18 },
} as const;

export const LAMBDA_FALLBACK = { fanduel: 0.75, espn: 0.6, none: 0.4 } as const;

export type MarketSourceKey = 'fanduel' | 'espn' | 'none';

export function resolveShrinkageLambda(market: string, source: MarketSourceKey): number {
  const table = LAMBDA_BY_MARKET[market as keyof typeof LAMBDA_BY_MARKET];
  return table ? table[source] : LAMBDA_FALLBACK[source];
}

export interface DevigResult {
  probs: number[];
  /** Signed: >0 is vig, <0 is a genuine arbitrage across the same book. */
  overround: number;
  vig: number;
  method: DevigMethod;
}

function normalise(raw: number[], method: DevigMethod): DevigResult | null {
  const total = raw.reduce((acc, value) => acc + value, 0);
  if (!Number.isFinite(total) || total <= ODDS_EPSILON) return null;
  return {
    probs: raw.map((value) => value / total),
    overround: total,
    vig: Math.max(0, total - 1),
    method,
  };
}

/** Single-book proportional normalisation. The desk default everywhere. */
export function multiplicativeDevig(prices: readonly DecimalPrice[]): DevigResult | null {
  if (prices.length < 2) return null;
  return normalise(prices.map((price) => implied(clampDecimal(price))), 'multiplicative');
}

/** Equal vig per leg. Useful for near-even three-way markets. */
export function additiveDevig(prices: readonly DecimalPrice[]): DevigResult | null {
  if (prices.length < 2) return null;
  const raw = prices.map((price) => implied(clampDecimal(price)));
  const excess = (raw.reduce((acc, value) => acc + value, 0) - 1) / raw.length;
  const adjusted = raw.map((value) => Math.max(ODDS_EPSILON, value - excess));
  const total = adjusted.reduce((acc, value) => acc + value, 0);
  return {
    probs: adjusted.map((value) => value / total),
    overround: raw.reduce((acc, value) => acc + value, 0),
    vig: Math.max(0, raw.reduce((acc, value) => acc + value, 0) - 1),
    method: 'additive',
  };
}

/** Power de-vig: solves for k such that sum(p_i^k) == 1. Longshot bias aware. */
export function powerDevig(prices: readonly DecimalPrice[]): DevigResult | null {
  if (prices.length < 2) return null;
  const raw = prices.map((price) => implied(clampDecimal(price)));
  const total = raw.reduce((acc, value) => acc + value, 0);
  if (total <= 1 + ODDS_EPSILON) return normalise(raw, 'power');
  let low = 1;
  let high = 2;
  for (let i = 0; i < 60; i += 1) {
    const mid = (low + high) / 2;
    const sum = raw.reduce((acc, value) => acc + value ** mid, 0);
    if (sum > 1) low = mid;
    else high = mid;
  }
  const k = (low + high) / 2;
  const adjusted = raw.map((value) => value ** k);
  return normalise(adjusted, 'power');
}

/**
 * True Shin (1993) insider-trading model de-vigging for any n-way market (2-way, 3-way 1x2, props).
 * Solves for the unique insider-proportion parameter z in (0, 1) such that:
 *   sum_i p_i(z) = 1, where p_i(z) = (sqrt(z^2 + 4 * (1 - z) * pi_i^2 / S) - z) / (2 * (1 - z))
 *   with pi_i = 1 / d_i and S = sum_i pi_i.
 * Prevents longshot probability inflation on 3-way soccer, MMA, and high-overround markets.
 */
export function shinDevig(prices: readonly DecimalPrice[]): DevigResult | null {
  if (prices.length < 2) return null;
  const raw = prices.map((price) => implied(clampDecimal(price)));
  const booked = raw.reduce((acc, value) => acc + value, 0);
  if (booked <= 1 + ODDS_EPSILON) return normalise(raw, 'shin');

  const evalProbs = (z: number): number[] => {
    const denom = 2 * (1 - z);
    if (denom <= ODDS_EPSILON) return raw.map((v) => v / booked);
    return raw.map((pi) => {
      const disc = z * z + (4 * (1 - z) * pi * pi) / booked;
      return Math.max(0, (Math.sqrt(disc) - z) / denom);
    });
  };

  let low = 0;
  let high = 0.999999;
  for (let i = 0; i < 80; i += 1) {
    const mid = (low + high) / 2;
    const sum = evalProbs(mid).reduce((acc, value) => acc + value, 0);
    if (sum > 1) low = mid;
    else high = mid;
    if (Math.abs(sum - 1) < 1e-12) break;
  }

  const solved = evalProbs((low + high) / 2);
  const sum = solved.reduce((acc, value) => acc + value, 0);
  const probs = sum > 0 ? solved.map((p) => p / sum) : raw.map((p) => p / booked);
  return { probs, overround: booked, vig: Math.max(0, booked - 1), method: 'shin' };
}

export function devigByMethod(prices: readonly DecimalPrice[], method: DevigMethod): DevigResult | null {
  switch (method) {
    case 'additive':
      return additiveDevig(prices);
    case 'power':
      return powerDevig(prices);
    case 'shin':
      return shinDevig(prices);
    default:
      return multiplicativeDevig(prices);
  }
}

/**
 * Selects the optimal de-vigging protocol for the market structure:
 *  - 3+ way markets (1x2, futures), high overround (>6%), or heavy favorite/longshot skew (max/min >= 3.0)
 *    -> 'shin'
 *  - Moderate skew (max/min >= 2.0) or overround > 4.5% -> 'power'
 *  - Balanced 2-way lines -> 'multiplicative'
 */
export function selectDevigMethod(
  prices: readonly DecimalPrice[],
  context?: { marketType?: string; sport?: string }
): DevigMethod {
  const valid = prices.filter((p) => Number.isFinite(p) && p > 1.0001);
  if (valid.length >= 3) return 'shin';
  const m = (context?.marketType ?? '').toLowerCase();
  const sp = (context?.sport ?? '').toLowerCase();
  if (m === '1x2' || m === 'player_props' || sp === 'mma' || sp === 'boxing' || sp === 'soccer') {
    return 'shin';
  }
  if (valid.length === 2) {
    const booked = 1 / valid[0] + 1 / valid[1];
    const ratio = Math.max(valid[0], valid[1]) / Math.min(valid[0], valid[1]);
    if (booked - 1 > 0.06 || ratio >= 3.0) return 'shin';
    if (booked - 1 > 0.045 || ratio >= 2.0) return 'power';
  }
  return 'multiplicative';
}

export function devigAuto(
  prices: readonly DecimalPrice[],
  context?: { marketType?: string; sport?: string }
): DevigResult | null {
  return devigByMethod(prices, selectDevigMethod(prices, context));
}

export interface DevigSanityCheck {
  ok: boolean;
  reason: string | null;
  overround: number | null;
}

/**
 * Hard market-feed sanity check:
 * 1. Exhaustive normalization: sum(p_i) == 1.0000 +/- 1e-4.
 * 2. Complete book check: overround >= 0.99 (rejects 3-way markets missing the Draw leg,
 *    where 1/d_H + 1/d_A < 0.99 would inflate devig_prob above break-even).
 * 3. Strict vig monotonicity: whenever book overround > 1, every outcome MUST satisfy
 *    devig_prob_i < breakeven_prob_i (= 1 / d_i). If devig_prob_i >= 1 / d_i, reject feed.
 */
export function assertDevigSanity(
  prices: readonly DecimalPrice[],
  probs: readonly number[],
  overround?: number | null
): DevigSanityCheck {
  if (!Array.isArray(prices) || !Array.isArray(probs) || prices.length < 2 || prices.length !== probs.length) {
    return { ok: false, reason: 'De-vig cardinality mismatch: fewer than 2 outcomes or mismatched lengths.', overround: null };
  }
  const rawImplied = prices.map((p) => implied(clampDecimal(p)));
  const computedOverround = overround != null && Number.isFinite(overround)
    ? overround
    : rawImplied.reduce((acc, v) => acc + v, 0);

  if (!Number.isFinite(computedOverround) || computedOverround < 0.99) {
    return {
      ok: false,
      reason: `Incomplete market book (overround ${(computedOverround * 100).toFixed(2)}% < 99.0%): missing outcome leg (e.g. 3-way Draw omitted).`,
      overround: Number.isFinite(computedOverround) ? computedOverround : null,
    };
  }

  const probSum = probs.reduce((acc, v) => acc + v, 0);
  if (!Number.isFinite(probSum) || Math.abs(probSum - 1) > 1e-4) {
    return {
      ok: false,
      reason: `De-vig probabilities fail exhaustive normalization (sum=${probSum.toFixed(6)} != 1.0).`,
      overround: computedOverround,
    };
  }

  if (computedOverround > 1 + ODDS_EPSILON) {
    for (let i = 0; i < prices.length; i += 1) {
      const be = rawImplied[i];
      if (!Number.isFinite(probs[i]) || probs[i] <= 0 || probs[i] >= be - 1e-9) {
        return {
          ok: false,
          reason: `De-vig invariant violation on outcome #${i}: devig_prob (${(probs[i] * 100).toFixed(2)}%) >= break-even (${(be * 100).toFixed(2)}%).`,
          overround: computedOverround,
        };
      }
    }
  }

  return { ok: true, reason: null, overround: computedOverround };
}

/** Runs optimal de-vigging and enforces assertDevigSanity; rejects feed on violation. */
export function devigValidated(
  prices: readonly DecimalPrice[],
  context?: { marketType?: string; sport?: string; method?: DevigMethod }
): { ok: true; result: DevigResult } | { ok: false; reason: string; overround: number | null } {
  const result = context?.method
    ? devigByMethod(prices, context.method)
    : devigAuto(prices, context);
  if (!result) {
    return { ok: false, reason: 'De-vig failed: insufficient valid decimal prices.', overround: null };
  }
  const sanity = assertDevigSanity(prices, result.probs, result.overround);
  if (!sanity.ok) {
    return { ok: false, reason: sanity.reason || 'De-vig sanity check failed.', overround: sanity.overround };
  }
  return { ok: true, result };
}

function clampProb(p: number): number {
  return Math.min(0.995, Math.max(0.005, p));
}

function logit(p: number): number {
  const c = clampProb(p);
  return Math.log(c / (1 - c));
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

/**
 * Standalone out-of-sample temperature calibration (independent of market odds).
 * Softens model overconfidence when T > 1 without pulling toward any sportsbook line.
 */
export function temperatureScaleProb(
  rawProb: number,
  temperature = DEFAULT_CALIBRATION_TEMPERATURE
): number {
  const t = Number.isFinite(temperature) && temperature > 0.2 ? temperature : 1;
  return Number(Math.min(0.99, Math.max(0.01, sigmoid(logit(rawProb) / t))).toFixed(4));
}

/**
 * Temperature scaling for a 3-way (Win / Draw / Loss) probability simplex.
 * Guarantees p_H + p_D + p_A == 1.0000 identically in 3-way space.
 */
export function temperatureScaleThreeWay(
  probs: readonly [number, number, number],
  temperature = DEFAULT_CALIBRATION_TEMPERATURE
): [number, number, number] {
  const t = Number.isFinite(temperature) && temperature > 0.2 ? temperature : 1;
  const invT = 1 / t;
  const scaled = probs.map((p) => Math.max(1e-6, p) ** invT);
  const sum = scaled[0] + scaled[1] + scaled[2];
  const h = Number((scaled[0] / sum).toFixed(4));
  const d = Number((scaled[1] / sum).toFixed(4));
  const a = Number(Math.max(0.0001, 1 - h - d).toFixed(4));
  return [h, d, a];
}

/**
 * Log-odds pooling between a standalone-calibrated model probability and a verified
 * de-vigged market probability in the SAME outcome arity space (2-way with 2-way,
 * 3-way with 3-way).
 *   logit(p_blend) = (1 - lambda) * logit(p_market) + lambda * logit(p_model)
 */
export function blendLogOdds(modelProb: number, marketProb: number, lambda: number): number {
  const w = Math.min(1, Math.max(0, lambda));
  const blended = sigmoid((1 - w) * logit(marketProb) + w * logit(modelProb));
  return Number(Math.min(0.99, Math.max(0.01, blended)).toFixed(4));
}

/** prob_calibrated = market + lambda * (raw - market) */
export function shrinkToMarket(rawProb: number, marketProb: number, lambda: number): number {
  const bounded = Math.min(0.99, Math.max(0.01, rawProb));
  const shrunk = marketProb + lambda * (bounded - marketProb);
  return Number(Math.min(0.99, Math.max(0.01, shrunk)).toFixed(4));
}

export interface EdgeVerdict {
  rawEdge: number;
  calibratedEdge: number;
  threshold: number;
  passes: boolean;
  gates: string[];
}

export function judgeEdge(input: {
  rawProb: number;
  calibratedProb: number;
  marketProb: number;
  price: DecimalPrice;
  source: MarketSourceKey;
  dataQuality: number;
  netAgreement: number;
  pushProb?: number;
}): EdgeVerdict {
  const threshold = EDGE_THRESHOLD[input.source];
  const rawEdge = Number((input.rawProb - input.marketProb).toFixed(4));
  const calibratedEdge = Number((input.calibratedProb - input.marketProb).toFixed(4));
  const gates: string[] = [];
  const pushProb = input.pushProb ?? 0;
  const breakEven = (1 - pushProb) / clampDecimal(input.price);
  const calEv = evPerUnit(input.calibratedProb, input.price, pushProb);

  if (pushProb === 0 && input.marketProb >= breakEven - 1e-6) {
    gates.push('DEVIG_INVARIANT_VIOLATION');
  }
  if (calibratedEdge > MAX_EDGE_GATE) gates.push('EDGE_ABOVE_MAX_PLAUSIBLE');
  if (calEv > MAX_EV_GATE) {
    gates.push('EV_ABOVE_MAX_PLAUSIBLE');
  }
  if (input.dataQuality < MIN_DATA_QUALITY_ACTIONABLE) gates.push('LOW_DATA_QUALITY');
  if (input.netAgreement < MIN_NET_AGREEMENT_ACTIONABLE) gates.push('SIGNAL_CONFLICT');

  const passes = calibratedEdge >= threshold && calEv > 0 && gates.length === 0;
  return { rawEdge, calibratedEdge, threshold, passes, gates };
}

export interface StakeBounds {
  /** Units, already quarter-Kelly. */
  units: number;
  /** Bankroll fraction, already capped. */
  bankrollPct: number;
  cappedBy: 'none' | 'unit_cap' | 'bankroll_cap';
}

/**
 * Quarter-Kelly stake, then bound by both caps. Both caps bind; whichever
 * binds first is reported so the receipt can say why a stake is not bigger.
 * `bankroll` is expressed in bankroll units (e.g., 100 units when 1u = 1% of bankroll).
 */
export function boundStake(input: {
  prob: number;
  price: DecimalPrice;
  bankroll: number;
  haircut?: number;
  pushProb?: number;
}): StakeBounds {
  const appliedHaircut = input.haircut ?? 1;
  const rawUnits =
    Math.max(0, kellyFraction(input.prob, input.price, input.pushProb ?? 0)) *
    KELLY_CAP *
    appliedHaircut *
    input.bankroll;

  const byUnits = Math.min(rawUnits, MAX_SINGLE_UNITS);
  const byBankroll = Math.min(byUnits, MAX_BANKROLL_PCT_SINGLE * input.bankroll);

  let cappedBy: StakeBounds['cappedBy'] = 'none';
  if (rawUnits > MAX_SINGLE_UNITS) cappedBy = 'unit_cap';
  else if (byUnits > MAX_BANKROLL_PCT_SINGLE * input.bankroll) cappedBy = 'bankroll_cap';

  return {
    units: Number(byBankroll.toFixed(2)),
    bankrollPct: Number((byBankroll / (input.bankroll || 1)).toFixed(4)),
    cappedBy,
  };
}
