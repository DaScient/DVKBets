/**
 * The small house rules that make the rest of the kernel auditable: a return
 * score for settlement reviews, a backtest tally, the consensus margin the desk
 * deliberately does *not* port, an agent confirmation gate, and a model card.
 *
 * Each is a few lines because each is a *policy*, not an algorithm — that is the
 * point: policy hidden inside a bettor class cannot be reviewed.
 */

import type { Cents } from './types.ts';

/** sqrt(365) * mean / sd of daily returns; a flat series scores 0, not infinity. */
export function returnScore(dailyReturns: readonly number[]): number {
  if (dailyReturns.length < 2) return 0;
  const mean = dailyReturns.reduce((acc, value) => acc + value, 0) / dailyReturns.length;
  const variance = dailyReturns.reduce((acc, value) => acc + (value - mean) ** 2, 0) / (dailyReturns.length - 1);
  const sd = Math.sqrt(variance);
  if (!Number.isFinite(sd) || sd === 0) return 0;
  return Number(((Math.sqrt(365) * mean) / sd).toFixed(6));
}

export interface BacktestTally {
  trainDays: number;
  testDays: number;
  bettingDays: number;
  betCount: number;
  staked: Cents;
  profit: Cents;
  yieldPct: number;
  roiPct: number;
  finalCash: Cents;
}

export interface BacktestInput {
  trainDays: number;
  testDays: number;
  bettingDays: number;
  stakes: readonly Cents[];
  /** Profit or loss per bet, same order as `stakes`. */
  results: readonly Cents[];
  startingCash: Cents;
}

/** Per-market tally. Yield is per unit staked; ROI is per unit of starting cash. */
export function tallyBacktest(input: BacktestInput): BacktestTally {
  const staked = input.stakes.reduce((acc, value) => acc + value, 0);
  const profit = input.results.reduce((acc, value) => acc + value, 0);
  return {
    trainDays: input.trainDays,
    testDays: input.testDays,
    bettingDays: input.bettingDays,
    betCount: input.stakes.length,
    staked,
    profit,
    yieldPct: staked === 0 ? 0 : Number(((profit / staked) * 100).toFixed(4)),
    roiPct: input.startingCash === 0 ? 0 : Number(((profit / input.startingCash) * 100).toFixed(4)),
    finalCash: input.startingCash + profit,
  };
}

/** Upstream subtracts alpha from the consensus mean. Kept here so the desk can
 * opt in per call even though `weightedConsensus` returns the raw mean. */
export function consensusWithMargin(probs: readonly number[], alpha: number): number {
  if (probs.length === 0) return 0;
  const mean = probs.reduce((acc, value) => acc + value, 0) / probs.length;
  return Number((mean - alpha).toFixed(6));
}

export interface ConfirmEstimate {
  /** Wall-clock preparation cost the agent must show before spending. */
  costCents: Cents;
  currency: 'USD';
}

export interface ConfirmGate extends ConfirmEstimate {
  requiresConfirm: true;
  summary: string;
}

export function confirmGate(estimate: ConfirmEstimate): ConfirmGate {
  return {
    ...estimate,
    requiresConfirm: true,
    summary: `Prepare for ${(estimate.costCents / 100).toFixed(2)} ${estimate.currency} — confirm before spending.`,
  };
}

export const MODEL_CARD_FIELDS = [
  'name',
  'owner',
  'treeMethod',
  'classWeights',
  'calibrated',
  'scoring',
  'trainWindow',
] as const;

export interface ModelCard {
  name: string;
  owner: string;
  treeMethod: string;
  classWeights: boolean;
  calibrated: boolean;
  scoring: readonly string[];
  trainWindow: string;
}

/** A card is complete only when every field is filled and scoring is non-empty. */
export function auditModelCard(card: Partial<ModelCard>): { complete: boolean; missing: string[] } {
  const missing: string[] = [];
  for (const field of MODEL_CARD_FIELDS) {
    const value = card[field];
    if (value == null || value === '') missing.push(field);
    else if (Array.isArray(value) && value.length === 0) missing.push(field);
  }
  return { complete: missing.length === 0, missing };
}
