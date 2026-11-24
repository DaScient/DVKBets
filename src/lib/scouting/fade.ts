/**
 * Community fade (ports `strategies/community_fade.py`).
 *
 * A public pick is a *crowd* signal with a track record, so fading it is only
 * defensible when the crowd's record is both long enough and bad enough. Below
 * the sample floor the module returns "no fade" rather than a coin flip dressed
 * as an edge.
 */

import type { Probability } from '../spec/types.ts';

/** Under this many settled picks the fade is noise. */
export const MIN_FADE_SAMPLE = 25;
/** Crowd accuracy must be at least this far below break-even. */
export const MIN_FADE_GAP = 0.04;

export interface CrowdRecord {
  picks: number;
  wins: number;
}

export interface FadeVerdict {
  side: 'fade' | 'follow' | 'no_fade';
  crowdAccuracy: number;
  gap: number;
  /** Shrunk crowd accuracy pulled toward 0.5 by sample size. */
  shrunkAccuracy: number;
  fadeProb: Probability | null;
  reason: string;
}

/**
 * Shrinks the crowd record toward 50% with a 25-pick prior, then asks whether the
 * remaining gap clears the floor. Fade probability is the complement of the
 * shrunk crowd accuracy, which is the number the fade is actually priced at.
 */
export function fadeVerdict(record: CrowdRecord): FadeVerdict {
  const picks = Math.max(0, record.picks);
  const wins = Math.max(0, Math.min(record.wins, picks));
  const accuracy = picks === 0 ? 0.5 : wins / picks;

  const priorWeight = MIN_FADE_SAMPLE;
  const shrunk = (wins + 0.5 * priorWeight) / (picks + priorWeight);
  const gap = Number((0.5 - shrunk).toFixed(4));

  if (picks < MIN_FADE_SAMPLE) {
    return {
      side: 'no_fade',
      crowdAccuracy: accuracy,
      gap,
      shrunkAccuracy: shrunk,
      fadeProb: null,
      reason: `${picks}/${MIN_FADE_SAMPLE} settled picks — sample too thin to fade.`,
    };
  }

  if (gap >= MIN_FADE_GAP) {
    return {
      side: 'fade',
      crowdAccuracy: accuracy,
      gap,
      shrunkAccuracy: shrunk,
      fadeProb: Number((1 - shrunk).toFixed(4)),
      reason: `Crowd at ${(shrunk * 100).toFixed(1)}% shrunk accuracy over ${picks} picks — fade clears the ${(MIN_FADE_GAP * 100).toFixed(0)} pt floor.`,
    };
  }

  if (gap <= -MIN_FADE_GAP) {
    return {
      side: 'follow',
      crowdAccuracy: accuracy,
      gap,
      shrunkAccuracy: shrunk,
      fadeProb: Number(shrunk.toFixed(4)),
      reason: `Crowd beating break-even at ${(shrunk * 100).toFixed(1)}% — follow rather than fade.`,
    };
  }

  return {
    side: 'no_fade',
    crowdAccuracy: accuracy,
    gap,
    shrunkAccuracy: shrunk,
    fadeProb: null,
    reason: `Crowd only ${(Math.abs(gap) * 100).toFixed(1)} pts off break-even — inside the noise band.`,
  };
}

/** Fair price for a faded side, or null when there is nothing to fade. */
export function fadeFairPrice(verdict: FadeVerdict): number | null {
  if (verdict.side === 'no_fade' || verdict.fadeProb == null || verdict.fadeProb <= 0) return null;
  return Number((1 / verdict.fadeProb).toFixed(3));
}
