import { devigAuto } from '../spec/devig.ts';
import { clampDecimal, kellyFraction } from '../spec/oddsMath.ts';
import { fadeVerdict } from '../scouting/fade.ts';
import { normalizeIngestedMarketType } from '../marketIsolation.ts';
import {
  STATE_FEATURE_NAMES,
  type ClaimRecord,
  type RlSportKey,
  type RlStateVector,
  type StateFeatureName,
  type TransitionRecord,
} from './types.ts';

export function buildIsolationPartitionKey(sport: RlSportKey, marketType: string): string {
  const trimmed = String(marketType || '').trim().toLowerCase();
  if (!trimmed || trimmed === 'all') {
    return `${sport}::all`;
  }
  const normMarket = normalizeIngestedMarketType(trimmed, { domain: sport.toLowerCase() });
  return `${sport}::${normMarket}`;
}

/**
 * Computes active correlated portfolio exposure at timestamp `atTs` using ONLY
 * prior bets opened before `atTs` whose settlement occurred AFTER `atTs`
 * (strict zero lookahead guarantee).
 */
export function computeConcurrentExposureFraction(
  priorDecisions: ReadonlyArray<{ openTs: number; settledTs: number; stakeFraction: number }>,
  atTs: number,
): number {
  let active = 0;
  for (const prev of priorDecisions) {
    if (prev.openTs <= atTs && prev.settledTs > atTs && prev.stakeFraction > 0) {
      active += prev.stakeFraction;
    }
  }
  return Math.min(1, Math.max(0, active));
}

/**
 * Extracts normalized state vector strictly from information available at `claim.openTs`.
 * NEVER accesses `claim.closingDecimalOdds`, `claim.settledOutcome`, or `claim.settledTs`.
 */
export function extractStateAtOpen(
  claim: ClaimRecord,
  activeExposureFraction: number,
): RlStateVector {
  const dBack = clampDecimal(claim.backDecimalOdds);
  const dOpp = clampDecimal(claim.opposingDecimalOdds);
  const prices =
    claim.drawDecimalOdds != null && claim.drawDecimalOdds > 1.01
      ? [dBack, clampDecimal(claim.drawDecimalOdds), dOpp]
      : [dBack, dOpp];

  const devig = devigAuto(prices, {
    marketType: claim.marketType,
    sport: claim.sport.toLowerCase(),
  });
  const devigMarketProb = devig ? devig.probs[0] : 1 / dBack;
  const modelProb = Math.min(0.98, Math.max(0.02, claim.modelProb));
  const devigEdge = modelProb - devigMarketProb;

  const progress = Math.min(1, Math.max(0, claim.elapsedPct));
  const remaining = Math.max(0, 1 - progress);

  const sportScale =
    claim.sport === 'NBA' ? 16 : claim.sport === 'NFL' ? 14 : claim.sport === 'MLB' ? 4 : 2.5;
  const scoreMarginNorm = Math.max(-2.5, Math.min(2.5, claim.scoreMargin / sportScale));
  const rankVelocity = Math.max(-2.5, Math.min(2.5, claim.momentumVelocity));
  const lineSteamPts = Math.max(-5, Math.min(5, claim.lineSteamPts)) / 5;

  const crowdAccuracy = Math.min(0.75, Math.max(0.25, 0.5 - (claim.crowdBackShare - 0.5) * 0.65));
  const fade = fadeVerdict({
    picks: claim.crowdSample,
    wins: Math.round(claim.crowdSample * crowdAccuracy),
  });
  // Positive crowd_fade_gap indicates crowded public backing (>50% public on BACK side)
  const crowdFadeGap =
    fade.side === 'fade' ? Math.max(0.04, claim.crowdBackShare - 0.5) : claim.crowdBackShare - 0.5;

  const epistemicUnc = Math.min(0.25, Math.max(0.005, claim.epistemicUncertainty));
  const calRel = Math.min(1, Math.max(0, claim.calibrationReliability));
  const exposureNorm = Math.min(1, Math.max(0, activeExposureFraction / 0.25));

  // Favorite-longshot bias proxy (RepresentativeBettor distortion higher at tail probabilities)
  const flBias = Math.sin((devigMarketProb - 0.5) * Math.PI) * 0.5;

  const named: Record<StateFeatureName, number> = {
    devigged_edge: Number(devigEdge.toFixed(6)),
    devigged_market_prob: Number(devigMarketProb.toFixed(6)),
    model_calibrated_prob: Number(modelProb.toFixed(6)),
    game_progress: Number(progress.toFixed(6)),
    remaining_time_norm: Number(remaining.toFixed(6)),
    score_margin_norm: Number(scoreMarginNorm.toFixed(6)),
    rank_velocity: Number(rankVelocity.toFixed(6)),
    line_steam_pts: Number(lineSteamPts.toFixed(6)),
    crowd_fade_gap: Number(crowdFadeGap.toFixed(6)),
    epistemic_uncertainty: Number(epistemicUnc.toFixed(6)),
    calibration_reliability: Number(calRel.toFixed(6)),
    active_exposure_norm: Number(exposureNorm.toFixed(6)),
    favorite_longshot_bias: Number(flBias.toFixed(6)),
  };

  const values = STATE_FEATURE_NAMES.map((k) => named[k]);
  return { values, named };
}

export class SportIsolatedReplayBuffer {
  private readonly partitions = new Map<string, TransitionRecord[]>();

  ingest(claims: readonly ClaimRecord[]): void {
    // Strictly sort chronologically by openTs, tie-breaking by claimId for determinism
    const ordered = [...claims].sort((a, b) => a.openTs - b.openTs || a.claimId.localeCompare(b.claimId));
    const exposureTracker = new Map<string, Array<{ openTs: number; settledTs: number; stakeFraction: number }>>();

    for (const claim of ordered) {
      // Temporal causality invariant: settlement timestamp cannot precede open timestamp
      if (claim.settledTs < claim.openTs) {
        throw new Error(`Temporal causality violation in claim ${claim.claimId}: settledTs < openTs.`);
      }
      const key = buildIsolationPartitionKey(claim.sport, claim.marketType);
      const prior = exposureTracker.get(claim.sport) ?? [];
      const activeExp = computeConcurrentExposureFraction(prior, claim.openTs);
      const state = extractStateAtOpen(claim, activeExp);

      const dBack = clampDecimal(claim.backDecimalOdds);
      const dLay = clampDecimal(claim.layDecimalOdds);
      const backUnitReturn =
        claim.settledOutcome === null ? 0 : claim.settledOutcome === 1 ? dBack - 1 : -1;
      const layUnitReturn =
        claim.settledOutcome === null ? 0 : claim.settledOutcome === 0 ? dLay - 1 : -1;

      const oracleProfitProxy = Math.max(backUnitReturn, layUnitReturn, 0);
      const oracleBackLabel: 0 | 1 =
        backUnitReturn > 0 && backUnitReturn >= layUnitReturn ? 1 : 0;

      const list = this.partitions.get(key) ?? [];
      list.push({
        claim,
        isolationKey: key,
        state,
        backUnitReturn: Number(backUnitReturn.toFixed(6)),
        layUnitReturn: Number(layUnitReturn.toFixed(6)),
        oracleProfitProxy: Number(oracleProfitProxy.toFixed(6)),
        oracleBackLabel,
      });
      this.partitions.set(key, list);

      if (claim.dvkOriginalSide !== 'ABSTAIN' && claim.dvkOriginalUnits > 0) {
        prior.push({
          openTs: claim.openTs,
          settledTs: claim.settledTs,
          stakeFraction: Math.min(0.05, claim.dvkOriginalUnits * 0.01),
        });
        exposureTracker.set(claim.sport, prior);
      }
    }
  }

  getSportTransitions(sport: RlSportKey): TransitionRecord[] {
    const out: TransitionRecord[] = [];
    const prefix = `${sport}::`;
    for (const [key, list] of this.partitions.entries()) {
      if (key.startsWith(prefix)) {
        out.push(...list);
      }
    }
    return out.sort((a, b) => a.claim.openTs - b.claim.openTs || a.claim.claimId.localeCompare(b.claim.claimId));
  }

  getPartitionKeys(sport?: RlSportKey): string[] {
    const keys = Array.from(this.partitions.keys());
    return sport ? keys.filter((k) => k.startsWith(`${sport}::`)) : keys;
  }

  /**
   * Top-20% profit-filtered trajectory mining (Terawong & Cliff, ICAART 2024):
   * Isolates the highest-profit quintile of settled BACK decisions paired with
   * top-quintile LAY/FADE decisions so XGB-DISTILL learns balanced Class-1 vs Class-0 boundaries.
   */
  extractTopQuintileTrajectories(
    transitions: readonly TransitionRecord[],
    topFraction = 0.2,
  ): TransitionRecord[] {
    if (transitions.length === 0) return [];
    const settled = transitions.filter((t) => t.claim.settledOutcome !== null);
    if (settled.length === 0) return [];

    const frac = Math.min(0.4, Math.max(0.15, topFraction));
    const backScore = (t: TransitionRecord) =>
      Math.max(0.004, kellyFraction(t.state.named.model_calibrated_prob, t.claim.backDecimalOdds)) *
      t.backUnitReturn;
    const layScore = (t: TransitionRecord) =>
      Math.max(0.004, kellyFraction(1 - t.state.named.model_calibrated_prob, t.claim.layDecimalOdds)) *
      t.layUnitReturn;

    const backWinners = settled
      .filter((t) => t.oracleBackLabel === 1 && t.backUnitReturn > 0)
      .sort((a, b) => backScore(b) - backScore(a) || a.claim.claimId.localeCompare(b.claim.claimId));
    const layWinners = settled
      .filter((t) => t.oracleBackLabel === 0 && t.layUnitReturn > 0)
      .sort((a, b) => layScore(b) - layScore(a) || a.claim.claimId.localeCompare(b.claim.claimId));

    const keepPerClass = Math.max(6, Math.ceil((settled.length * frac) / 2));
    const topPositives = backWinners.slice(0, keepPerClass);
    const topNegatives = layWinners.slice(0, Math.max(topPositives.length, keepPerClass));

    const seen = new Set<string>();
    const combined: TransitionRecord[] = [];
    for (const row of [...topPositives, ...topNegatives]) {
      if (!seen.has(row.claim.claimId)) {
        seen.add(row.claim.claimId);
        combined.push(row);
      }
    }
    return combined.sort((a, b) => a.claim.openTs - b.claim.openTs);
  }

  /**
   * Continuous CLV/Regret-Weighted Trajectory Mining:
   * Instead of discarding 80% of settled transitions, weights 100% of real settled claims
   * by |r_t - r_baseline| return deviation and closing line value (CLV) magnitude.
   */
  extractRegretWeightedTrajectories(
    transitions: readonly TransitionRecord[],
  ): TransitionRecord[] {
    if (transitions.length === 0) return [];
    return transitions.map((t) => {
      const baselineDevigRet = (t.state.named.devigged_market_prob - 0.5) * 0.5;
      const realizedRet = t.oracleBackLabel === 1 ? t.backUnitReturn : t.layUnitReturn;
      const regret = Math.abs(realizedRet - baselineDevigRet);
      const clvMagnitude = Math.abs(t.state.named.line_steam_pts || 0) * 0.2;
      const sampleWeight = Number((1.0 + Math.min(3.0, regret) + Math.min(2.0, clvMagnitude)).toFixed(4));
      return {
        ...t,
        oracleProfitProxy: sampleWeight,
      };
    });
  }
}

/**
 * Purges any transitions in `prior` whose `settledTs` overlaps or exceeds the
 * earliest `openTs` of `next` so concurrent-slate games never leak outcomes across splits.
 */
export function purgeOverlappingSettlements(
  prior: readonly TransitionRecord[],
  next: readonly TransitionRecord[],
): { purgedPrior: TransitionRecord[]; purgedCount: number } {
  if (prior.length === 0 || next.length === 0) {
    return { purgedPrior: [...prior], purgedCount: 0 };
  }
  const minNextOpen = Math.min(...next.map((t) => t.claim.openTs));
  const purgedPrior = prior.filter((t) => t.claim.settledTs <= minNextOpen);
  return {
    purgedPrior,
    purgedCount: prior.length - purgedPrior.length,
  };
}

/**
 * Verifies zero temporal lookahead in a chronological walk-forward split:
 * every training sample must settle BEFORE or AT the earliest validation openTs.
 */
export function assertZeroLookaheadSplit(
  train: readonly TransitionRecord[],
  validation: readonly TransitionRecord[],
): boolean {
  if (train.length === 0 || validation.length === 0) return true;
  const maxTrainSettled = Math.max(...train.map((t) => t.claim.settledTs));
  const minValOpen = Math.min(...validation.map((t) => t.claim.openTs));
  return maxTrainSettled <= minValOpen;
}
