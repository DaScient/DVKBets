/**
 * Scouting composite: expert band + crowd fade + feed trust -> one sized call.
 *
 * The composite refuses in more situations than it fires, on purpose. A
 * recommendation is withheld when the feed was degraded, when the best available
 * price does not clear the worst expert, or when the price is parity-derived and
 * therefore still carrying the other leg's vig.
 */

import { boundStake } from '../spec/devig.ts';
import { breakEvenProb, evPerUnit } from '../spec/oddsMath.ts';
import type { Cents, DecimalPrice } from '../spec/types.ts';
import { fadeVerdict, type CrowdRecord } from './fade.ts';
import { MIN_TRUSTED_SUCCESS_RATE } from './registry.ts';
import { decideTopPredictor, MIN_RANGE_AGREEMENT, type ExpertCall, type MarketSide } from './topPredictor.ts';

export type Recommendation = 'bet' | 'lean' | 'no_bet';

export interface ScoutingInput {
  sport: string;
  matchRef: string;
  expertCalls: readonly ExpertCall[];
  crowd?: CrowdRecord | null;
  /** Best price actually available to us for the side the model likes. */
  availablePrice?: DecimalPrice | null;
  priceSource?: 'live_book' | 'recent_snapshot' | 'stale_snapshot' | 'parity_derived';
  scrapeSuccessRate?: number;
  settlementHint?: string | null;
  bankrollCents?: Cents;
}

export interface ScoutingRecommendation {
  matchRef: string;
  sport: string;
  decision: Recommendation;
  side: MarketSide | null;
  /** Fair price from the least confident expert; the bar any quote must clear. */
  fairPrice: DecimalPrice | null;
  /** Best price we could actually take, if any. */
  availablePrice: DecimalPrice | null;
  edgePts: number | null;
  ev: number | null;
  units: number;
  cautions: string[];
  blockers: string[];
  reason: string;
  fadeNote: string | null;
  settlementHint: string | null;
}

export function recommendFromScouting(input: ScoutingInput): ScoutingRecommendation {
  const blockers: string[] = [];
  const cautions: string[] = [];
  const base: ScoutingRecommendation = {
    matchRef: input.matchRef,
    sport: input.sport,
    decision: 'no_bet',
    side: null,
    fairPrice: null,
    availablePrice: input.availablePrice ?? null,
    edgePts: null,
    ev: null,
    units: 0,
    cautions,
    blockers,
    reason: '',
    fadeNote: null,
    settlementHint: input.settlementHint ?? null,
  };

  const decision = decideTopPredictor(input.expertCalls, { marketPrice: input.availablePrice ?? null });
  if (!decision) {
    blockers.push('Need at least three named predictors to form a range.');
    return { ...base, reason: 'Thin predictor field.' };
  }

  base.side = decision.band.side;
  base.fairPrice = decision.fairPrice;

  const degradedFeed = input.scrapeSuccessRate != null && input.scrapeSuccessRate < MIN_TRUSTED_SUCCESS_RATE;
  if (degradedFeed) cautions.push(`Source run only ${input.scrapeSuccessRate?.toFixed(0)}% clean — treat book count as a floor, not a census.`);
  if (input.priceSource === 'stale_snapshot') cautions.push('Price is a stale snapshot; refresh before staking.');
  if (input.priceSource === 'parity_derived') cautions.push('Price is parity-derived and still carries the opposite leg’s vig.');
  if (input.settlementHint) cautions.push(input.settlementHint);

  if (input.crowd) {
    const fade = fadeVerdict(input.crowd);
    if (fade.side !== 'no_fade') base.fadeNote = fade.reason;
    if (fade.side === 'fade' && decision.band.side !== 'home') cautions.push('Crowd is on the other side — fade and model disagree.');
  }

  const available = input.availablePrice ?? null;
  if (available == null && decision.agreement < MIN_RANGE_AGREEMENT) {
    blockers.push(decision.reason);
    return { ...base, reason: 'Range too wide to act on.' };
  }
  if (available == null) {
    cautions.push('No tradable price yet — fair price only.');
    return { ...base, decision: 'lean', reason: decision.reason };
  }
  if (!decision.actionable) {
    blockers.push(decision.reason);
    return { ...base, reason: 'Best price does not clear the field.' };
  }

  // Fair probability minus the price's implied probability: positive means the
  // market is paying more than the field's least confident expert makes fair.
  const edgePts = Number((breakEvenProb(decision.fairPrice) - breakEvenProb(available)).toFixed(4));
  const ev = Number(evPerUnit(decision.band.lowest, available).toFixed(4));
  if (edgePts <= 0) {
    blockers.push(`Best price ${available} is shorter than the fair ${decision.fairPrice}.`);
    return { ...base, edgePts, ev, reason: 'Market already at or beyond fair.' };
  }

  if (input.priceSource === 'parity_derived' || input.priceSource === 'stale_snapshot') {
    blockers.push(`Positive Kelly sizing halted: ${input.priceSource} quote is not a live bookmaker price.`);
    return {
      ...base,
      decision: 'lean',
      edgePts,
      ev,
      units: 0,
      reason: `${decision.reason} Sizing halted pending live book confirmation.`,
    };
  }

  const sized = boundStake({
    prob: decision.band.lowest,
    price: available,
    bankroll: input.bankrollCents ?? 100_000,
  });
  const unitPenalty = degradedFeed ? 0.5 : 1;
  const units = Number((sized.units * unitPenalty).toFixed(2));

  return {
    ...base,
    decision: units >= 0.2 ? 'bet' : 'lean',
    edgePts,
    ev,
    units,
    reason: decision.reason,
  };
}
