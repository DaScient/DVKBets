/**
 * Top-predictor consensus (ports `strategies/top_predictors.py`).
 *
 * Named predictors publish a pick with odds. The stable signal is not the pick
 * itself but the *range*: when the least confident expert still sits above the
 * consensus of everyone's implied probability, the crowd has priced the name
 * rather than the number.
 *
 * So the decision is a minimum-vs-consensus comparison over a normalised
 * probability band, and the band width is carried through as the confidence
 * interval instead of being collapsed into a single fake number.
 */

import { implied } from '../spec/oddsMath.ts';
import type { DecimalPrice } from '../spec/types.ts';

export interface ExpertCall {
  expertId: string;
  home: DecimalPrice;
  draw?: DecimalPrice | null;
  away: DecimalPrice;
  /** Lifetime hit rate [0,1] where known; 0.5 is neutral. */
  priorAccuracy?: number;
}

export type MarketSide = 'home' | 'draw' | 'away';

export interface ProbabilityBand {
  side: MarketSide;
  lowest: number;
  highest: number;
  span: number;
  consensus: number;
}

export interface TopPredictorDecision {
  band: ProbabilityBand;
  /** Fair odds for the *least* confident expert on the selected side. */
  fairPrice: DecimalPrice;
  disagreeingExperts: number;
  /** lowest / highest — how tightly the field actually agrees on this side. */
  agreement: number;
  actionable: boolean;
  reason: string;
}

/** Under this the field is guessing, so a wide range is not an edge signal. */
export const MIN_RANGE_AGREEMENT = 0.85;

function sideProb(call: ExpertCall, side: MarketSide): number {
  const price = side === 'home' ? call.home : side === 'draw' ? call.draw : call.away;
  if (price == null) return Number.NaN;
  return implied(price);
}

export function buildBand(calls: readonly ExpertCall[], side: MarketSide): ProbabilityBand | null {
  const probs = calls.map((call) => sideProb(call, side)).filter((value) => Number.isFinite(value) && value > 0);
  if (probs.length < 2) return null;
  const lowest = Math.min(...probs);
  const highest = Math.max(...probs);
  const consensus = probs.reduce((acc, value) => acc + value, 0) / probs.length;
  return { side, lowest, highest, span: highest - lowest, consensus };
}

/**
 * A line qualifies only when the field agrees tightly *and* the worst expert's
 * fair price is still better than the market. The minimum alone can never beat
 * the mean, so agreement — not `lowest > consensus` — is the gate, and the
 * market price is what the minimum is measured against.
 */
export function decideTopPredictor(
  calls: readonly ExpertCall[],
  options: { minExperts?: number; marketPrice?: DecimalPrice | null } = {}
): TopPredictorDecision | null {
  const minExperts = options.minExperts ?? 3;
  if (calls.length < minExperts) return null;

  const bands = (['home', 'draw', 'away'] as MarketSide[])
    .map((side) => buildBand(calls, side))
    .filter((band): band is ProbabilityBand => band != null);
  if (bands.length === 0) return null;

  const band = bands.reduce((best, candidate) => (candidate.lowest > best.lowest ? candidate : best));
  const fairPrice = 1 / band.lowest;
  const disagreement = calls.filter((call) => {
    const prob = sideProb(call, band.side);
    return Number.isFinite(prob) && prob < band.consensus;
  }).length;
  const agreeRatio = band.span === 0 ? 1 : band.lowest / band.highest;

  const marketProb = options.marketPrice == null ? null : implied(options.marketPrice);
  const agreed = agreeRatio >= MIN_RANGE_AGREEMENT;
  const beatsMarket = marketProb == null ? true : marketProb < band.lowest;
  const actionable = agreed && beatsMarket;

  let reason: string;
  if (!agreed) {
    reason = `Field agrees to ${(agreeRatio * 100).toFixed(1)}% of its own high — range spans ${(band.span * 100).toFixed(1)} pts, too wide to act on.`;
  } else if (marketProb != null && !beatsMarket) {
    reason = `Market implies ${(marketProb * 100).toFixed(1)}% against a worst expert of ${(band.lowest * 100).toFixed(1)}% — price already at or beyond fair.`;
  } else if (marketProb == null) {
    reason = `Field agrees to ${(agreeRatio * 100).toFixed(1)}%; worst expert ${(band.lowest * 100).toFixed(1)}% — fair price only until a quote exists.`;
  } else {
    reason = `Worst expert ${(band.lowest * 100).toFixed(1)}% against a ${(marketProb * 100).toFixed(1)}% market — clears fair.`;
  }

  return { band, fairPrice: Number(fairPrice.toFixed(3)), disagreeingExperts: disagreement, agreement: Number(agreeRatio.toFixed(4)), actionable, reason };
}

/** Average accuracy excluding the expert under test, so a pick cannot self-certify. */
export function leaveOneOutAccuracy(calls: readonly ExpertCall[], expertId: string, floor = 0.5): number {
  const others = calls.filter((call) => call.expertId !== expertId);
  if (others.length === 0) return floor;
  const total = others.reduce((acc, call) => acc + (call.priorAccuracy ?? floor), 0);
  return total / others.length;
}

export function weightedConsensus(calls: readonly ExpertCall[], floor = 0.5): number | null {
  if (calls.length === 0) return null;
  let weighted = 0;
  let weight = 0;
  for (const call of calls) {
    const accuracy = leaveOneOutAccuracy(calls, call.expertId, floor);
    const prob = sideProb(call, 'home');
    if (!Number.isFinite(prob)) continue;
    weighted += prob * accuracy;
    weight += accuracy;
  }
  return weight === 0 ? null : weighted / weight;
}
