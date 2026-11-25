/**
 * Closing-line value.
 *
 * CLV is the only honest scoreboard a prediction desk has: it scores the price
 * taken, not the result. A wager that lost but beat the close was a good wager.
 *
 * `LostTruePrice` is the companion yardstick — the de-vigged probability of the
 * side we passed on. Where the sharp anchor disagrees with the retail book, the
 * lost true price says how much of our edge was an artefact of the vig.
 */

import { clampDecimal, implied } from './oddsMath.ts';
import { devigByMethod, multiplicativeDevig, selectDevigMethod } from './devig.ts';
import type { DecimalPrice, DevigMethod, Probability } from './types.ts';

export interface LostTruePrice {
  trueProbHome: number | null;
  trueProbAway: number | null;
  /** Probability we gave up by passing, net of vig. */
  edgeLeftOnTable: number;
  vig: number;
}

export function lostTruePrice(
  homePrice: DecimalPrice | null,
  awayPrice: DecimalPrice | null,
  method: DevigMethod = 'multiplicative'
): LostTruePrice {
  if (homePrice == null || awayPrice == null) {
    return { trueProbHome: null, trueProbAway: null, edgeLeftOnTable: 0, vig: 0 };
  }
  const devig =
    method === 'multiplicative'
      ? multiplicativeDevig([homePrice, awayPrice])
      : devigByMethod([homePrice, awayPrice], method);
  if (!devig) return { trueProbHome: null, trueProbAway: null, edgeLeftOnTable: 0, vig: 0 };

  const [rawHome, rawAway] = [implied(homePrice), implied(awayPrice)];
  const [trueHome, trueAway] = devig.probs;
  // How much of each side's implied probability was vig rather than belief.
  const edgeLeftOnTable = Math.max(rawHome - trueHome, rawAway - trueAway);
  return {
    trueProbHome: trueHome,
    trueProbAway: trueAway,
    edgeLeftOnTable: Number(edgeLeftOnTable.toFixed(4)),
    vig: devig.vig,
  };
}

export interface ClosingRecord {
  betId: string;
  takenPrice: DecimalPrice;
  closingPrice: DecimalPrice | null;
}

export interface ClosingVerdict {
  betId: string;
  clvPct: number | null;
  beatClose: boolean;
  verdict: 'beat_close' | 'lost_to_close' | 'flat' | 'unpriced';
}

export function closingVerdict(record: ClosingRecord): ClosingVerdict {
  if (record.closingPrice == null) {
    return { betId: record.betId, clvPct: null, beatClose: false, verdict: 'unpriced' };
  }
  const clv = (record.takenPrice - record.closingPrice) / record.closingPrice;
  const beatClose = clv > 0;
  return {
    betId: record.betId,
    clvPct: Number((clv * 100).toFixed(2)),
    beatClose,
    verdict: Math.abs(clv) < 1e-6 ? 'flat' : beatClose ? 'beat_close' : 'lost_to_close',
  };
}

export interface ClvSummary {
  n: number;
  priced: number;
  beatRate: number;
  meanClvPct: number;
  /** Below a 1.5% mean the desk is not beating the close and should say so. */
  verdict: 'beating' | 'flat' | 'losing' | 'thin_sample';
}

export const MIN_CLV_SAMPLE = 30;

export function summariseClv(records: readonly ClosingRecord[]): ClvSummary {
  const priced = records.map(closingVerdict).filter((verdict) => verdict.clvPct != null);
  if (priced.length < MIN_CLV_SAMPLE) {
    return { n: records.length, priced: priced.length, beatRate: 0, meanClvPct: 0, verdict: 'thin_sample' };
  }
  const beatRate = priced.filter((verdict) => verdict.beatClose).length / priced.length;
  const meanClvPct = priced.reduce((acc, verdict) => acc + (verdict.clvPct ?? 0), 0) / priced.length;
  const verdict: ClvSummary['verdict'] = meanClvPct > 1.5 ? 'beating' : meanClvPct < -1.5 ? 'losing' : 'flat';
  return { n: records.length, priced: priced.length, beatRate: Number(beatRate.toFixed(3)), meanClvPct: Number(meanClvPct.toFixed(2)), verdict };
}

export interface DeviggedClvVerdict {
  fairCloseProb: Probability;
  fairCloseDecimal: DecimalPrice;
  devigMethod: DevigMethod;
  clvPct: number;
  beatClose: boolean;
  verdict: 'beat_close' | 'at_close' | 'lost_to_close';
}

/**
 * De-vigged Closing Line Value comparing the taken decimal price against the
 * true no-vig closing probability (supporting 2-way and 3-way markets + pushes).
 */
export function deviggedClv(input: {
  takenPrice: DecimalPrice;
  closingPrices: readonly DecimalPrice[];
  sideIndex: number;
  method?: DevigMethod;
  pushProb?: number;
  marketType?: string;
  sport?: string;
}): DeviggedClvVerdict | null {
  const taken = clampDecimal(input.takenPrice);
  const chosenMethod =
    input.method ??
    selectDevigMethod(input.closingPrices, {
      marketType: input.marketType,
      sport: input.sport,
    });
  const dv = devigByMethod(input.closingPrices, chosenMethod);
  if (!dv || input.sideIndex < 0 || input.sideIndex >= dv.probs.length) return null;

  const fairCloseProb = dv.probs[input.sideIndex];
  const push = Math.max(0, Math.min(0.5, input.pushProb ?? 0));
  const lossCloseProb = Math.max(0, 1 - fairCloseProb - push);
  const evPct = (fairCloseProb * (taken - 1) - lossCloseProb) * 100;
  const fairCloseDecimal = clampDecimal(1 / Math.max(1e-6, fairCloseProb));
  const verdict = evPct > 0.5 ? 'beat_close' : evPct < -0.5 ? 'lost_to_close' : 'at_close';

  return {
    fairCloseProb: Number(fairCloseProb.toFixed(4)),
    fairCloseDecimal: Number(fairCloseDecimal.toFixed(4)),
    devigMethod: chosenMethod,
    clvPct: Number(evPct.toFixed(2)),
    beatClose: evPct > 0,
    verdict,
  };
}

/**
 * Sport-specific probability value per 0.5 line movement (crossing key numbers in NFL/NCAAF
 * carries 2-3x the probability mass of a non-key half-point).
 */
export function halfPointWorthProb(sport: string, lineA: number, lineB: number, marketType: string): number {
  const s = sport.toLowerCase();
  const m = marketType.toLowerCase();
  const lo = Math.min(lineA, lineB);
  const hi = Math.max(lineA, lineB);
  const steps = Math.round((hi - lo) * 2);
  if (steps <= 0) return 0;

  let probDelta = 0;
  for (let i = 0; i < steps; i += 1) {
    const mid = lo + (i + 0.5) * 0.5;
    const absMid = Math.abs(mid);
    if (s === 'nfl' || s === 'ncaaf' || s === 'football') {
      if (m === 'total' || m === 'team_total') {
        const keyTotals = [37, 41, 44, 47, 51];
        const nearKey = keyTotals.some((k) => Math.abs(mid - k) <= 0.5);
        probDelta += nearKey ? 0.014 : 0.0085;
      } else {
        if (Math.abs(absMid - 3) <= 0.5) probDelta += s === 'nfl' ? 0.025 : 0.019;
        else if (Math.abs(absMid - 7) <= 0.5) probDelta += s === 'nfl' ? 0.017 : 0.014;
        else if ([6, 10, 14, 4].some((k) => Math.abs(absMid - k) <= 0.5)) probDelta += 0.012;
        else probDelta += 0.0085;
      }
    } else if (s === 'nba' || s === 'ncaab' || s === 'wnba' || s === 'basketball') {
      probDelta += m === 'total' || m === 'team_total' ? 0.009 : 0.012;
    } else if (s === 'nhl' || s === 'hockey') {
      probDelta += 0.048;
    } else if (s === 'mlb' || s === 'baseball') {
      probDelta += 0.036;
    } else if (s === 'soccer') {
      probDelta += 0.075;
    } else {
      probDelta += 0.015;
    }
  }
  return Number(probDelta.toFixed(4));
}

/**
 * Like-for-like CLV when the line moved between bet placement (`takenLine`) and close (`closingLine`).
 */
export function clvWithLineMove(input: {
  sport: string;
  marketType: string;
  takenPrice: DecimalPrice;
  takenLine: number;
  closingLine: number;
  closingPrices: readonly DecimalPrice[];
  sideIndex: number;
  favorableMove: boolean;
}): DeviggedClvVerdict | null {
  const base = deviggedClv({
    takenPrice: input.takenPrice,
    closingPrices: input.closingPrices,
    sideIndex: input.sideIndex,
    marketType: input.marketType,
    sport: input.sport,
  });
  if (!base) return null;
  const lineProbShift = halfPointWorthProb(input.sport, input.takenLine, input.closingLine, input.marketType);
  const adjustedFairProb = Math.max(
    0.01,
    Math.min(0.99, base.fairCloseProb + (input.favorableMove ? lineProbShift : -lineProbShift))
  );
  const taken = clampDecimal(input.takenPrice);
  const evPct = (adjustedFairProb * (taken - 1) - (1 - adjustedFairProb)) * 100;
  const verdict = evPct > 0.5 ? 'beat_close' : evPct < -0.5 ? 'lost_to_close' : 'at_close';
  return {
    fairCloseProb: Number(adjustedFairProb.toFixed(4)),
    fairCloseDecimal: Number(clampDecimal(1 / adjustedFairProb).toFixed(4)),
    devigMethod: base.devigMethod,
    clvPct: Number(evPct.toFixed(2)),
    beatClose: evPct > 0,
    verdict,
  };
}
