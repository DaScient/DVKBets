/**
 * Conformance harness.
 *
 * Three kinds of vector live here and they are not the same claim:
 *
 *  - PORT vectors assert the desk reproduces an upstream behaviour exactly,
 *  - HOUSE vectors pin a desk rule so a refactor cannot move it silently, and
 *  - SPAN vectors check a property rather than a value, and are what catches a
 *    port that copies a bug faithfully (a one-legged arb that sums implied
 *    probabilities to 1.0 "passes" any pure value assert).
 *
 * Statuses: `pass`, `fail`, `divergence` (deliberate, recorded, non-blocking) and
 * `invalid` (the vector itself was malformed — a bad vector must not look like a
 * passing rule).
 */

import { dutchReceipt, arbPercentage, arbStakes, evaluateMiddleEconomics, kalshiTradeFeeUsd } from './arb.ts';
import { closingVerdict, clvWithLineMove, deviggedClv, lostTruePrice } from './clv.ts';
import { CARRIER_FIELD } from './embedding.ts';
import { additiveDevig, devigByMethod, devigValidated, judgeEdge, multiplicativeDevig, powerDevig, shinDevig, shrinkToMarket, boundStake } from './devig.ts';
import {
  breakEvenProb,
  clampDecimal,
  decimalToAmerican,
  decimalToFractional,
  evPerUnit,
  fibonacciBankroll,
  fiveBetLabouchereBankroll,
  kellyFraction,
  kellyStake,
  parseAmerican,
  parlayDecimal,
  splitQuarterLineEv,
} from './oddsMath.ts';
import { capCorrelatedKellyStakes, sizeStake, type CorrelatedLegInput } from './kelly.ts';
import { evaluateSportMarketDistribution } from './sportModels.ts';
import { listProvenance, provenanceFor, SPEC_PARITY } from './provenance.ts';
import type { DevigMethod, DecimalPrice } from './types.ts';
import type { MarketPeriod, MarketType } from '../../types/prediction.ts';
import { admitSnapshots, type LiveSnapshot } from '../live/snapshot.ts';
import { bookCount, settle, type FootballMatch, type FootballOutcome, parseScrapeRows } from '../scouting/football.ts';
import { fadeVerdict } from '../scouting/fade.ts';
import { resolveQuote } from '../scouting/oddsFallback.ts';
import { recommendFromScouting } from '../scouting/recommend.ts';
import { ScrapeBuffer } from '../scouting/registry.ts';
import { gateStake } from '../desk/settlement.ts';
import { estimatePreparation, requireConfirm, type PreparationItem } from './spend.ts';
import { auditModelCard, confirmGate, consensusWithMargin, returnScore, tallyBacktest } from './houseRules.ts';
import { movementAgainst, readMovement, steamAlert, type PriceTick } from './lineMovement.ts';
import {
  applyCalibration,
  expectedCalibrationError,
  findLeakage,
  fitIsotonic,
  fitSigmoid,
  logLoss,
  reportCalibration,
  reliability,
  splitForCalibration,
  type CalibrationSample,
} from './calibration.ts';
import { assessBacktest } from './backtest.ts';

export type VectorGroup =
  | 'odds.decimal'
  | 'odds.american.parse'
  | 'odds.american.to'
  | 'odds.fractional.to'
  | 'odds.parlay'
  | 'kelly.full'
  | 'kelly.stake'
  | 'bankroll.fibonacci'
  | 'bankroll.labouchere'
  | 'arb.percentage'
  | 'arb.stakes'
  | 'arb.dutch'
  | 'devig.multiplicative'
  | 'devig.method'
  | 'devig.sanity'
  | 'edge.verdict'
  | 'stake.bound'
  | 'clv.lost_true_price'
  | 'clv.verdict'
  | 'inplay.admit'
  | 'source.parse'
  | 'source.ledger'
  | 'scouting.fade'
  | 'scouting.fallback'
  | 'scouting.recommend'
  | 'stake.exposure'
  | 'spec.house'
  | 'agent.spend'
  | 'sport.settle'
  | 'movement.drift'
  | 'movement.steam'
  | 'calibration.reliability'
  | 'calibration.fit'
  | 'backtest.walk_forward'
  | 'odds.push_ev'
  | 'odds.quarter_line'
  | 'kelly.correlated'
  | 'kelly.provenance_halt'
  | 'clv.devigged_move'
  | 'sport.distribution'
  | 'arb.middle'
  | 'futures.kalshi_fee';

export type VectorKind = 'port' | 'house' | 'span';
export type VectorStatus = 'pass' | 'fail' | 'divergence' | 'invalid';

export interface Vector {
  id: string;
  group: VectorGroup;
  rule: string;
  kind: VectorKind;
  description: string;
  input: Record<string, unknown>;
  expected?: unknown;
  tolerance?: number;
  /** A deliberate, documented difference from upstream. */
  divergence?: string;
}

export interface VectorResult {
  id: string;
  group: VectorGroup;
  rule: string;
  kind: VectorKind;
  status: VectorStatus;
  actual: unknown;
  expected: unknown;
  delta: number | null;
  note: string | null;
  provenance: ReturnType<typeof provenanceFor>;
}

const deepEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => deepEqual(value, b[index]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const aKeys = Object.keys(a as object).sort();
    const bKeys = Object.keys(b as object).sort();
    if (!deepEqual(aKeys, bKeys)) return false;
    return aKeys.every((key) => deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
  }
  return false;
};

const numericDelta = (a: unknown, b: unknown): number | null => {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b);
  return null;
};

/** Tolerance-aware comparison; arrays and objects compare elementwise. */
const matchesWithin = (actual: unknown, expected: unknown, tolerance: number): boolean => {
  const delta = numericDelta(actual, expected);
  if (delta != null) return delta <= tolerance;
  if (Array.isArray(actual) && Array.isArray(expected)) {
    return actual.length === expected.length && actual.every((value, index) => matchesWithin(value, expected[index], tolerance));
  }
  if (actual && expected && typeof actual === 'object' && typeof expected === 'object') {
    const actualKeys = Object.keys(actual as object).sort();
    const expectedKeys = Object.keys(expected as object).sort();
    if (!deepEqual(actualKeys, expectedKeys)) return false;
    return actualKeys.every((key) =>
      matchesWithin((actual as Record<string, unknown>)[key], (expected as Record<string, unknown>)[key], tolerance));
  }
  return actual === expected;
};

const asPrices = (input: Record<string, unknown>): DecimalPrice[] => (input.prices as number[]) ?? [];

const num = (input: Record<string, unknown>, key: string, fallback = 0): number =>
  typeof input[key] === 'number' ? (input[key] as number) : fallback;

const str = (input: Record<string, unknown>, key: string): string | null =>
  typeof input[key] === 'string' ? (input[key] as string) : null;

type Runner = (input: Record<string, unknown>) => unknown;

const RUNNERS: Record<VectorGroup, Runner> = {
  'odds.decimal': (input) => clampDecimal(num(input, 'p')),
  'odds.american.parse': (input) => parseAmerican(str(input, 'raw') ?? ''),
  'odds.american.to': (input) => decimalToAmerican(num(input, 'd')),
  'odds.fractional.to': (input) => decimalToFractional(num(input, 'd')),
  'odds.parlay': (input) => parlayDecimal(asPrices(input)),
  'kelly.full': (input) => kellyFraction(num(input, 'p'), num(input, 'd')),
  'kelly.stake': (input) => kellyStake(num(input, 'p'), num(input, 'd'), num(input, 'bankroll'), num(input, 'multiplier', 0.25)),
  'bankroll.fibonacci': (input) => fibonacciBankroll(num(input, 'd'), num(input, 'n'), num(input, 'unit', 0.01)),
  'bankroll.labouchere': (input) => fiveBetLabouchereBankroll(num(input, 'target')),
  'arb.percentage': (input) => {
    const result = arbPercentage(asPrices(input));
    return result ? { overround: result.overround, edgePct: result.edgePct } : null;
  },
  'arb.stakes': (input) => arbStakes(num(input, 'total'), asPrices(input)),
  'arb.dutch': (input) => {
    const receipt = dutchReceipt(num(input, 'total'), asPrices(input));
    return receipt ? { stakes: receipt.stakes, profits: receipt.profits, balanced: receipt.balanced, guaranteed: receipt.guaranteed } : null;
  },
  'devig.multiplicative': (input) => multiplicativeDevig(asPrices(input))?.probs ?? null,
  'devig.method': (input) => devigByMethod(asPrices(input), (str(input, 'method') ?? 'multiplicative') as DevigMethod)?.probs ?? null,
  'devig.sanity': (input) => {
    const prices = asPrices(input);
    const out = devigValidated(prices, {
      marketType: str(input, 'marketType') ?? undefined,
      sport: str(input, 'sport') ?? undefined,
      method: (str(input, 'method') ?? undefined) as DevigMethod | undefined,
    });
    if (!out.ok) {
      return { ok: false, method: null, allBelowBreakEven: false, sum: null };
    }
    const sum = out.result.probs.reduce((acc, v) => acc + v, 0);
    const allBelowBreakEven = out.result.probs.every((p, idx) => p < 1 / prices[idx]);
    return {
      ok: true,
      method: out.result.method,
      allBelowBreakEven,
      sum: Number(sum.toFixed(6)),
    };
  },
  'edge.verdict': (input) => judgeEdge({
    rawProb: num(input, 'rawProb'),
    calibratedProb: num(input, 'calibratedProb'),
    marketProb: num(input, 'marketProb'),
    price: num(input, 'price'),
    source: (str(input, 'source') ?? 'none') as 'fanduel' | 'espn' | 'none',
    dataQuality: num(input, 'dataQuality', 1),
    netAgreement: num(input, 'netAgreement', 1),
  }),
  'stake.bound': (input) => {
    const bounds = boundStake({
      prob: num(input, 'prob'),
      price: num(input, 'price'),
      bankroll: num(input, 'bankroll'),
      haircut: input.haircut as number | undefined,
    });
    return { units: bounds.units, cappedBy: bounds.cappedBy };
  },
  'clv.lost_true_price': (input) => {
    const lost = lostTruePrice(num(input, 'home'), num(input, 'away'));
    return { trueProbHome: lost.trueProbHome, trueProbAway: lost.trueProbAway };
  },
  'clv.verdict': (input) => closingVerdict({ betId: 'v', takenPrice: num(input, 'taken'), closingPrice: num(input, 'closing') }),
  'inplay.admit': (input) => {
    const admission = admitSnapshots((input.snapshots as LiveSnapshot[]) ?? [], { strict: input.strict === true });
    return { admitted: admission.admitted.length, rejected: admission.rejected.map((rejection) => rejection.reason) };
  },
  'source.parse': (input) => {
    const matches = parseScrapeRows((input.rows as Record<string, unknown>[]) ?? []);
    return {
      matches: matches.length,
      books: matches.reduce((acc, match) => acc + bookCount(match), 0),
      blockedRows: matches.reduce((acc, match) => acc + match.blockedRows, 0),
    };
  },
  'source.ledger': (input) => {
    const buffer = new ScrapeBuffer<{ ok: boolean }>();
    buffer.request(num(input, 'requested'));
    for (let i = 0; i < num(input, 'succeeded'); i += 1) buffer.ok({ ok: true });
    for (let i = 0; i < num(input, 'failed'); i += 1) buffer.fail(`u${i}`, 'parsing', 'boom');
    const result = buffer.finalize();
    return { successRate: result.stats.successRate, degraded: result.stats.degraded };
  },
  'scouting.fade': (input) => fadeVerdict({ picks: num(input, 'picks'), wins: num(input, 'wins') }).side,
  'scouting.fallback': (input) => {
    const resolved = resolveQuote({
      livePrice: input.livePrice as number | null | undefined,
      oppositeLivePrice: input.opposite as number | null | undefined,
      snapshots: input.snapshots as Array<{ price: number; ageMinutes: number; book: string }> | undefined,
    });
    return { rung: resolved.rung, usable: resolved.usable, derived: resolved.derived };
  },
  'scouting.recommend': (input) => {
    const result = recommendFromScouting({
      sport: str(input, 'sport') ?? 'football',
      matchRef: 'v',
      expertCalls: input.expertCalls as Parameters<typeof recommendFromScouting>[0]['expertCalls'],
      crowd: input.crowd as Parameters<typeof recommendFromScouting>[0]['crowd'],
      availablePrice: input.availablePrice as number | null | undefined,
      priceSource: input.priceSource as Parameters<typeof recommendFromScouting>[0]['priceSource'],
      scrapeSuccessRate: input.scrapeSuccessRate as number | undefined,
      bankrollCents: input.bankrollCents as number | undefined,
    });
    return { decision: result.decision, blockers: result.blockers.length > 0, units: result.units, edgePts: result.edgePts };
  },
  'agent.spend': (input) => {
    const estimate = estimatePreparation((input.items as PreparationItem[]) ?? [], num(input, 'held', 0), num(input, 'creditPrice', 1), {
      now: num(input, 'now', 1_000_000),
      ttlMs: num(input, 'ttlMs', 0),
    });
    const verdict = requireConfirm(estimate, (input.confirmed as number | null | undefined) ?? null, {
      balance: (input.balance as number | null | undefined) ?? null,
    });
    return {
      allowed: verdict.allowed,
      code: verdict.code,
      cost: verdict.cost,
      cached: estimate.cached,
      expired: estimate.expired,
      toFetch: estimate.toFetch,
      message: verdict.message,
    };
  },
  'spec.house': (input) => {
    switch (input.case) {
      case 'returnScore':
        return returnScore((input.returns as number[]) ?? []);
      case 'tally':
        return tallyBacktest({
          trainDays: num(input, 'trainDays'),
          testDays: num(input, 'testDays'),
          bettingDays: num(input, 'bettingDays'),
          stakes: (input.stakes as number[]) ?? [],
          results: (input.results as number[]) ?? [],
          startingCash: num(input, 'startingCash'),
        });
      case 'consensus':
        return consensusWithMargin((input.probs as number[]) ?? [], num(input, 'alpha'));
      case 'confirm':
        return confirmGate({ costCents: num(input, 'costCents'), currency: 'USD' });
      case 'modelCard':
        return auditModelCard((input.card as Record<string, never>) ?? {});
      default:
        return null;
    }
  },
  'stake.exposure': (input) => {
    const gate = gateStake(
      num(input, 'stake'),
      (input.marketId as string) ?? 'market',
      (input.customerId as string) ?? 'customer',
      {
        minStake: num(input, 'minStake'),
        maxStake: num(input, 'maxStake'),
        marketLimit: num(input, 'marketLimit'),
        bankroll: num(input, 'bankroll'),
      },
      (input.exposures as Array<{ marketId: string; customerId: string; stake: number }>) ?? [],
    );
    return { allowed: gate.allowed, code: gate.code, remainingMarket: gate.remainingMarket };
  },
  'sport.settle': (input) => {
    const match = (input.match as FootballMatch) ?? ({ provisional: false, homeScore: 0, awayScore: 0 } as FootballMatch);
    return settle(match, input.bet as FootballOutcome);
  },
  'movement.drift': (input) => {
    const read = readMovement((input.ticks as PriceTick[]) ?? [], {
      steamPts: num(input, 'steamPts', 1.5),
      steamWindowMs: num(input, 'steamWindowMs', 180_000),
    });
    if (!read) return { read: null };
    const against = num(input, 'takenPrice', 0) > 0 ? movementAgainst(read, num(input, 'takenPrice')) : null;
    return {
      driftPts: read.driftPts,
      direction: read.direction,
      verdict: read.verdict,
      biggestStepPts: read.biggestStepPts,
      reversals: read.reversals,
      against: against ? against.against : null,
    };
  },
  'movement.steam': (input) => {
    const read = readMovement((input.ticks as PriceTick[]) ?? [], { steamPts: num(input, 'steamPts', 1.5) });
    if (!read) return { alert: 'none' };
    return steamAlert(read);
  },
  'calibration.reliability': (input) => {
    const samples = (input.samples as CalibrationSample[]) ?? [];
    const bins = reliability(samples, num(input, 'bins', 10));
    return {
      bins: bins.map((bin) => ({ n: bin.n, gap: bin.gap })),
      ece: expectedCalibrationError(bins),
      brier: reportCalibration(samples).brier,
      logLoss: logLoss(samples),
      verdict: reportCalibration(samples).verdict,
    };
  },
  'calibration.fit': (input) => {
    const samples = (input.samples as CalibrationSample[]) ?? [];
    const split = splitForCalibration(samples.length, num(input, 'holdout', 0.5));
    const fitRows = split.fit.map((index) => samples[index]);
    if (input.method === 'none') {
      return { leak: findLeakage(split).length, applied: samples.map((sample) => sample.predicted) };
    }
    const calibrator = input.method === 'isotonic' ? fitIsotonic(fitRows) : fitSigmoid(fitRows);
    const probes = (input.probes as number[]) ?? [];
    return { leak: findLeakage(split).length, applied: probes.map((probe) => applyCalibration(calibrator, probe)) };
  },
  'backtest.walk_forward': (input) => {
    const assessment = assessBacktest({
      trainDays: num(input, 'trainDays'),
      testDays: num(input, 'testDays'),
      bettingDays: num(input, 'bettingDays'),
      stakes: (input.stakes as number[]) ?? [],
      results: (input.results as number[]) ?? [],
      startingCash: num(input, 'startingCash', 100_000),
    });
    return { flags: assessment.flags, clean: assessment.clean, usable: assessment.usable, bets: assessment.tally?.betCount ?? 0 };
  },
  'odds.push_ev': (input) => {
    const pWin = num(input, 'pWin');
    const pPush = num(input, 'pPush', 0);
    const d = num(input, 'd');
    return {
      ev: Number(evPerUnit(pWin, d, pPush).toFixed(6)),
      breakEvenWinProb: Number(breakEvenProb(d, pPush).toFixed(6)),
      kelly: Number(kellyFraction(pWin, d, pPush).toFixed(6)),
    };
  },
  'odds.quarter_line': (input) => {
    const ev = splitQuarterLineEv({
      winProb: num(input, 'winProb'),
      halfWinProb: num(input, 'halfWinProb', 0),
      pushProb: num(input, 'pushProb', 0),
      halfLossProb: num(input, 'halfLossProb', 0),
      lossProb: input.lossProb != null ? num(input, 'lossProb') : undefined,
      price: num(input, 'price'),
    });
    return {
      ev: Number(ev.toFixed(6)),
    };
  },
  'kelly.correlated': (input) => {
    const legs = (input.legs as CorrelatedLegInput[]) ?? [];
    const maxEventUnits = num(input, 'maxEventUnits', 2.5);
    const capped = capCorrelatedKellyStakes(legs, maxEventUnits);
    return {
      cappedStakeUnits: capped.map((c) => c.cappedStakeUnits),
      totalUnits: Number(capped.reduce((acc, c) => acc + c.cappedStakeUnits, 0).toFixed(4)),
    };
  },
  'kelly.provenance_halt': (input) => {
    const out = sizeStake({
      prob: num(input, 'prob'),
      price: num(input, 'price'),
      bankroll: num(input, 'bankroll', 100_000),
      mode: 'kelly',
      pushProb: num(input, 'pushProb', 0),
      provenanceTier: str(input, 'provenanceTier') ?? undefined,
      dataQuality: input.dataQuality != null ? num(input, 'dataQuality') : undefined,
    });
    return { units: out.units, cappedBy: out.cappedBy };
  },
  'clv.devigged_move': (input) => {
    if (input.mode === 'devigged_only') {
      const out = deviggedClv({
        takenPrice: num(input, 'takenPrice'),
        closingPrices: asPrices({ prices: input.closingPrices }),
        sideIndex: num(input, 'sideIndex', 0),
        marketType: str(input, 'marketType') ?? undefined,
        sport: str(input, 'sport') ?? undefined,
      });
      return out ? { fairCloseProb: out.fairCloseProb, clvPct: out.clvPct, beatClose: out.beatClose } : null;
    }
    const out = clvWithLineMove({
      sport: str(input, 'sport') ?? 'nfl',
      marketType: str(input, 'marketType') ?? 'spread',
      takenPrice: num(input, 'takenPrice'),
      takenLine: num(input, 'takenLine'),
      closingLine: num(input, 'closingLine'),
      closingPrices: asPrices({ prices: input.closingPrices }),
      sideIndex: num(input, 'sideIndex', 0),
      favorableMove: input.favorableMove !== false,
    });
    return out
      ? {
          fairCloseProb: out.fairCloseProb,
          clvPct: out.clvPct,
          beatClose: out.beatClose,
          verdict: out.verdict,
        }
      : null;
  },
  'sport.distribution': (input) => {
    const out = evaluateSportMarketDistribution({
      sportKey: str(input, 'sport') ?? 'nfl',
      marketType: (str(input, 'marketType') ?? 'spread') as MarketType,
      period: (str(input, 'period') ?? 'full_game') as MarketPeriod,
      side: (str(input, 'side') ?? 'home') as 'home' | 'away' | 'draw' | 'over' | 'under',
      line: input.line != null ? num(input, 'line') : undefined,
      projectedHomeMargin: num(input, 'projectedHomeMargin', 0),
      projectedTotal: num(input, 'projectedTotal', 0),
    });
    const sum = out.winProb + out.lossProb + out.pushProb + out.halfWinProb + out.halfLossProb;
    return {
      winProb: Number(out.winProb.toFixed(4)),
      lossProb: Number(out.lossProb.toFixed(4)),
      pushProb: Number(out.pushProb.toFixed(4)),
      sum: Number(sum.toFixed(6)),
      scoringUnit: out.scoringUnit,
      distributionModel: out.distributionModel,
    };
  },
  'arb.middle': (input) =>
    evaluateMiddleEconomics({
      decimalA: num(input, 'decimalA'),
      decimalB: num(input, 'decimalB'),
      gapPoints: num(input, 'gapPoints'),
      pushLeg: (str(input, 'pushLeg') as 'A' | 'B' | null) ?? null,
    }),
  'futures.kalshi_fee': (input) =>
    kalshiTradeFeeUsd(
      num(input, 'contracts'),
      num(input, 'priceDollars'),
      (str(input, 'role') as 'taker' | 'maker') ?? 'taker',
      num(input, 'multiplier', 1)
    ),
};

interface SpanCheck {
  validate: (vector: Vector, actual: unknown) => string | null;
}

const SPAN_CHECKS: Partial<Record<VectorGroup, SpanCheck>> = {
  'arb.percentage': {
    validate: (_vector, actual) => {
      const value = actual as { overround: number; edgePct: number } | null;
      if (!value) return null;
      return value.overround > 0.5 && value.overround < 2 ? null : 'overround outside a plausible band';
    },
  },
  'arb.dutch': {
    validate: (_vector, actual) => {
      const value = actual as { stakes: number[]; profits: number[]; balanced: boolean } | null;
      if (!value) return null;
      if (new Set(value.profits).size > 2) return 'payouts span more than one cent — dutch not balanced';
      return value.balanced ? null : 'balanced flag disagrees with payout spread';
    },
  },
  'devig.method': {
    validate: (_vector, actual) => {
      const probs = actual as number[] | null;
      if (!probs) return null;
      const sum = probs.reduce((acc, value) => acc + value, 0);
      return Math.abs(sum - 1) < 1e-6 ? null : `de-vigged probabilities sum to ${sum.toFixed(6)}`;
    },
  },
  'kelly.full': {
    validate: (vector, actual) => {
      const fraction = actual as number;
      const { p, d } = vector.input as { p: number; d: number };
      const ev = evPerUnit(p, d);
      if (fraction > 1e-12 && ev <= 0) return 'positive Kelly on a non-positive EV price';
      if (fraction < -1e-12 && ev >= 0) return 'negative Kelly on a positive EV price';
      return null;
    },
  },
  'stake.bound': {
    validate: (vector, actual) => {
      const value = actual as { units: number };
      const bankroll = num(vector.input, 'bankroll');
      if (value.units > 3) return 'units above the 3u cap';
      if (value.units > 0.02 * bankroll) return 'units above the 2% bankroll cap';
      return null;
    },
  },
  'sport.distribution': {
    validate: (vector, actual) => {
      const value = actual as { winProb: number; lossProb: number; pushProb: number; sum: number };
      if (!value) return 'missing distribution output';
      if (Math.abs(value.sum - 1) > 1e-3) return `probabilities sum to ${value.sum} (must be 1.0)`;
      if (value.winProb < 0 || value.lossProb < 0 || value.pushProb < 0) return 'negative probability mass';
      const minPush = typeof vector.input.minPushProb === 'number' ? vector.input.minPushProb : null;
      if (minPush != null && value.pushProb < minPush) {
        return `pushProb ${value.pushProb} below required minimum ${minPush}`;
      }
      return null;
    },
  },
};

export function runVector(vector: Vector): VectorResult {
  const base = {
    id: vector.id,
    group: vector.group,
    rule: vector.rule,
    kind: vector.kind,
    expected: vector.expected ?? null,
    provenance: provenanceFor(vector.rule),
  };

  const runner = RUNNERS[vector.group];
  if (!runner) {
    return { ...base, status: 'invalid', actual: null, delta: null, note: `No runner for group ${vector.group}` };
  }

  let actual: unknown;
  try {
    actual = runner(vector.input);
  } catch (error) {
    return { ...base, status: 'fail', actual: null, delta: null, note: `Threw: ${(error as Error).message}` };
  }

  const propertyOnly = vector.expected === null && vector.kind === 'span';
  if (vector.expected !== undefined && !propertyOnly) {
    const tolerance = vector.tolerance ?? 0;
    const matches = tolerance > 0 ? matchesWithin(actual, vector.expected, tolerance) : deepEqual(actual, vector.expected);

    if (!matches) {
      const delta = numericDelta(actual, vector.expected);
      return {
        ...base,
        status: vector.divergence ? 'divergence' : 'fail',
        actual,
        delta,
        note: vector.divergence ?? (delta != null ? `delta ${delta}` : 'value mismatch'),
      };
    }
  }

  const span = SPAN_CHECKS[vector.group];
  if (span) {
    const problem = span.validate(vector, actual);
    if (problem) return { ...base, status: 'fail', actual, delta: null, note: problem };
  }

  return { ...base, status: 'pass', actual, delta: numericDelta(actual, vector.expected), note: null };
}

export interface ConformanceRun {
  runAt: string;
  vectors: number;
  passed: number;
  failed: number;
  divergences: number;
  invalid: number;
  results: VectorResult[];
}

export function runVectors(vectors: readonly Vector[]): ConformanceRun {
  const results = vectors.map(runVector);
  return {
    runAt: new Date().toISOString(),
    vectors: results.length,
    passed: results.filter((result) => result.status === 'pass').length,
    failed: results.filter((result) => result.status === 'fail').length,
    divergences: results.filter((result) => result.status === 'divergence').length,
    invalid: results.filter((result) => result.status === 'invalid').length,
    results,
  };
}

/** Failures block; divergences and invalid vectors are reported but do not fail the build. */
export function runPassed(run: ConformanceRun): boolean {
  return run.failed === 0;
}

export interface ProvenanceAudit {
  rules: number;
  missing: string[];
  unreferenced: string[];
}

/** Every rule a vector or parity entry names must have provenance, and vice versa. */
export function auditProvenance(vectors: readonly Vector[]): ProvenanceAudit {
  const rules = new Set([...vectors.map((vector) => vector.rule), ...SPEC_PARITY.map((entry) => entry.rule)]);
  const missing = [...rules].filter((rule) => provenanceFor(rule) == null);
  const unreferenced = listProvenance()
    .map((entry) => entry.ruleId)
    .filter((ruleId) => !rules.has(ruleId));
  return { rules: rules.size, missing, unreferenced };
}

const PARITY_INPUTS: Array<Record<string, unknown>> = [
  { a: 1.5, d: 1.5, p: 0.5, legs: [1.9, 2.1, 1.75], n: 0, t: 100, unit: 0.01 },
  { a: 2.0, d: 2.0, p: 0.55, legs: [1.44, 1.33], n: 1, t: 250, unit: 0.02 },
  { a: 2.618, d: 2.618, p: 0.42, legs: [1.25, 3.4], n: 5, t: 50, unit: 0.01 },
  { a: 3.0, d: 3.0, p: 0.38, legs: [1.01, 6.25], n: 4, t: 400, unit: 0.01 },
  { a: 4.5, d: 4.5, p: 0.25, legs: [1.86, 1.98], n: 11, t: 20, unit: 0.01 },
  { a: 1.9091, d: 1.9091, p: 0.6, legs: [2.1, 1.8], n: 2, t: 75, unit: 0.01 },
];

/** Upstream-twin parity, run directly rather than through a vector file. */
export interface ParityResult {
  id: string;
  rule: string;
  status: VectorStatus;
  expected: number | number[] | null;
  actual: number | number[] | null;
  delta: number | null;
  note: string | null;
}

const FIBONACCI_LADDER = [1, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 100];

/** Faithful transcription of each upstream function, defects included. */
const UPSTREAM_TWINS: Record<string, (input: Record<string, unknown>) => number | number[] | null> = {
  'wagerbrain.decimal_odds': (input) => num(input, 'a'),
  // upstream: (d-1)*100 for d>2 else -100/(d-1)
  'wagerbrain.american_odds': (input) => {
    const d = num(input, 'd');
    return d > 2 ? (d - 1) * 100 : -100 / (d - 1);
  },
  'wagerbrain.parlay_odds': (input) => (input.legs as number[]).reduce((acc, leg) => acc * leg, 1),
  // upstream basic_kelly_criterion: ((b*(1-p))-p)/b — sign inverted
  'wagerbrain.basic_kelly': (input) => {
    const b = num(input, 'd') - 1;
    const p = num(input, 'p');
    return ((b * (1 - p) - p) / b);
  },
  // upstream fibonacci_bankroll, including the fib[-1] clamp
  'wagerbrain.fibonacci_bankroll': (input) => {
    const d = num(input, 'd');
    if (d <= 2.618) return 0;
    const raw = input.n as number;
    const index = raw > FIBONACCI_LADDER.length ? FIBONACCI_LADDER[FIBONACCI_LADDER.length - 1] : raw;
    return num(input, 'unit', 0.01) * (FIBONACCI_LADDER[index] ?? 0);
  },
  'wagerbrain.labouchere': (input) => [0.1, 0.2, 0.4, 0.2, 0.1].map((share) => Number(input.t) * share),
  'dvk.devig_two_way_sums_to_one': () => 1,
  'dvk.ev_matches_kelly_numerator': (input) => {
    const p = num(input, 'p');
    const b = num(input, 'd') - 1;
    return p * b - (1 - p);
  },
};

/** Each entry takes its arguments in its own order; parlay and labouchere differ. */
function callLocal(id: string, local: unknown, input: Record<string, unknown>): number | number[] {
  const fn = local as (...values: unknown[]) => number | number[];
  switch (id) {
    case 'wagerbrain.parlay_odds':
      return fn(input.legs as number[]);
    case 'wagerbrain.labouchere':
      return fn(num(input, 't'));
    case 'wagerbrain.fibonacci_bankroll':
      return (fn as (d: number, n: number, unit: number) => number | null)(num(input, 'd'), num(input, 'n'), num(input, 'unit', 0.01)) ?? 0;
    case 'wagerbrain.decimal_odds':
      return fn(num(input, 'a'));
    case 'wagerbrain.american_odds':
      return fn(num(input, 'd'));
    case 'dvk.devig_two_way_sums_to_one':
      return fn(num(input, 'a'), num(input, 'b'));
    case 'dvk.ev_matches_kelly_numerator':
      return fn(num(input, 'p'), num(input, 'd'));
    default:
      return fn(num(input, 'p'), num(input, 'd'));
  }
}

export function runParity(): ParityResult[] {
  return SPEC_PARITY.map((entry) => {
    const twin = UPSTREAM_TWINS[entry.id];
    const note = 'divergence' in entry ? String(entry.divergence) : null;
    if (!twin) {
      return { id: entry.id, rule: entry.rule, status: 'invalid' as VectorStatus, expected: null, actual: null, delta: null, note: 'no upstream twin' };
    }

    let worst: { expected: number | number[] | null; actual: number | number[] | null; delta: number | null } = { expected: null, actual: null, delta: null };

    for (const input of PARITY_INPUTS) {
      try {
        const expected = twin(input);
        const actual = callLocal(entry.id, entry.local, input);

        if (Array.isArray(expected) && Array.isArray(actual)) {
          const delta = expected.reduce((acc, value, index) => Math.max(acc, Math.abs(value - (actual[index] ?? Number.NaN))), 0);
          if (worst.delta == null || delta > worst.delta) worst = { expected, actual, delta };
          continue;
        }

        const delta = numericDelta(actual, expected);
        if (delta != null && (worst.delta == null || delta > worst.delta)) worst = { expected: expected as number, actual: actual as number, delta };
      } catch {
        return { id: entry.id, rule: entry.rule, status: 'fail' as VectorStatus, expected: null, actual: null, delta: null, note: null };
      }
    }

    const failed = worst.delta != null && worst.delta > entry.tolerance;
    return {
      id: entry.id,
      rule: entry.rule,
      status: (failed ? (note ? 'divergence' : 'fail') : 'pass') as VectorStatus,
      expected: worst.expected,
      actual: worst.actual,
      delta: worst.delta,
      note,
    };
  });
}

/**
 * Collapses common carrier forms; the carrier field is a mirror, never a second
 * decision — the price is always the price that was quoted.
 */
export function normaliseCarrier(raw: unknown): { price: number | null; carrier: string | null } {
  if (raw == null) return { price: null, carrier: null };
  if (typeof raw === 'number') return { price: raw, carrier: null };
  if (typeof raw === 'object') {
    const carried = raw as { price?: unknown; field?: unknown };
    return {
      price: typeof carried.price === 'number' ? carried.price : null,
      carrier: typeof carried.field === 'string' ? carried.field : null,
    };
  }
  return { price: null, carrier: null };
}

export { shinDevig, powerDevig, additiveDevig, shrinkToMarket };
