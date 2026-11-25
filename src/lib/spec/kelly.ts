/**
 * Stake sizing for the three staking philosophies the desk carries:
 * flat units, fractional Kelly, and the wagerbrain progressions.
 *
 * All three land in the same shape — integer cents plus a unit figure — so a
 * receipt never has to know which one produced it.
 */

import { clampDecimal, fibonacciBankroll, fiveBetLabouchereBankroll, kellyFraction } from './oddsMath.ts';
import {
  CROSS_GAME_CORRELATION_HAIRCUT,
  KELLY_CAP,
  MAX_BANKROLL_PCT_PARLAY,
  MAX_BANKROLL_PCT_SINGLE,
  MAX_PARLAY_UNITS,
  MAX_SINGLE_UNITS,
  MIN_DATA_QUALITY_ACTIONABLE,
} from './devig.ts';
import { UNITS_PER_U, type Cents, type DecimalPrice, type Units } from './types.ts';

export type StakingMode = 'flat' | 'kelly' | 'fibonacci' | 'labouchere';

export interface StakeRequest {
  prob: number;
  price: DecimalPrice;
  bankroll: Cents;
  mode: StakingMode;
  pushProb?: number;
  provenanceTier?: string | null;
  dataQuality?: number;
  baseUnits?: number;
  fibonacciStep?: number;
  labouchereTarget?: Cents;
  labouchereLeg?: number;
}

export interface StakeReceipt {
  mode: StakingMode;
  cents: Cents;
  units: Units;
  bankrollPct: number;
  cappedBy: 'none' | 'unit_cap' | 'bankroll_cap' | 'no_edge' | 'strategy_refusal' | 'provenance_halt';
  note: string;
}

const UNIT_PCT = 0.01;

/** Halts positive Kelly sizing whenever provenance is synthetic, stale, or below quality threshold. */
export function shouldHaltKellyForProvenance(
  provenanceTier?: string | null,
  dataQuality = 1
): boolean {
  if (!Number.isFinite(dataQuality) || dataQuality < MIN_DATA_QUALITY_ACTIONABLE) return true;
  if (!provenanceTier) return false;
  const normalized = provenanceTier.toLowerCase();
  return (
    normalized === 'parity_derived' ||
    normalized === 'stale_snapshot' ||
    normalized === 'model_only' ||
    normalized === 'synthetic' ||
    normalized === 'none'
  );
}

function bound(cents: Cents, bankroll: Cents, maxUnits: number, maxPct: number, mode: StakingMode, note: string): StakeReceipt {
  const unitCap = maxUnits * bankroll * UNIT_PCT;
  const pctCap = maxPct * bankroll;
  const limit = Math.min(unitCap, pctCap);
  const cappedBy = cents > limit ? (unitCap <= pctCap ? 'unit_cap' : 'bankroll_cap') : 'none';
  const finalCents = Math.max(0, Math.round(Math.min(cents, limit)));
  return {
    mode,
    cents: finalCents,
    units: Number((finalCents / (bankroll * UNIT_PCT)).toFixed(2)),
    bankrollPct: Number((finalCents / (bankroll || 1)).toFixed(4)),
    cappedBy,
    note,
  };
}

export function sizeStake(request: StakeRequest): StakeReceipt {
  const price = clampDecimal(request.price);
  const bankroll = Math.max(1, Math.round(request.bankroll));

  if (shouldHaltKellyForProvenance(request.provenanceTier, request.dataQuality ?? 1)) {
    return {
      mode: request.mode,
      cents: 0,
      units: 0,
      bankrollPct: 0,
      cappedBy: 'provenance_halt',
      note: 'Staking halted: synthetic/stale provenance or insufficient data quality.',
    };
  }

  switch (request.mode) {
    case 'fibonacci': {
      const fraction = fibonacciBankroll(price, request.fibonacciStep ?? 1, UNIT_PCT);
      if (fraction == null) {
        return { mode: 'fibonacci', cents: 0, units: 0, bankrollPct: 0, cappedBy: 'strategy_refusal', note: 'Below 2.618 decimal — progression refuses.' };
      }
      return bound(bankroll * fraction, bankroll, MAX_SINGLE_UNITS, MAX_BANKROLL_PCT_SINGLE, 'fibonacci', 'Fibonacci ladder step.');
    }
    case 'labouchere': {
      const ladder = fiveBetLabouchereBankroll(request.labouchereTarget ?? bankroll * UNIT_PCT);
      const leg = ladder[Math.min(request.labouchereLeg ?? 0, ladder.length - 1)];
      return bound(leg, bankroll, MAX_SINGLE_UNITS, MAX_BANKROLL_PCT_SINGLE, 'labouchere', 'Labouchere leg of a five-bet sequence.');
    }
    case 'kelly': {
      const fraction = kellyFraction(request.prob, price, request.pushProb ?? 0);
      if (fraction <= 0) {
        return { mode: 'kelly', cents: 0, units: 0, bankrollPct: 0, cappedBy: 'no_edge', note: 'Belief does not clear the price.' };
      }
      return bound(bankroll * fraction * KELLY_CAP, bankroll, MAX_SINGLE_UNITS, MAX_BANKROLL_PCT_SINGLE, 'kelly', 'Push-aware quarter-Kelly of bankroll.');
    }
    default: {
      const units = request.baseUnits ?? 1;
      return bound(bankroll * UNIT_PCT * units, bankroll, MAX_SINGLE_UNITS, MAX_BANKROLL_PCT_SINGLE, 'flat', 'Flat unit stake.');
    }
  }
}

/**
 * Parlay sizing: 0.15x Kelly, one 3.5% haircut per correlated extra leg, then
 * capped at 2u / 1.5%.
 */
export function sizeParlay(input: { prob: number; price: DecimalPrice; bankroll: Cents; legCount: number }): StakeReceipt {
  const legCount = Math.max(2, input.legCount);
  const haircut = (1 - CROSS_GAME_CORRELATION_HAIRCUT) ** (legCount - 1);
  const fraction = Math.max(0, kellyFraction(input.prob, input.price)) * 0.15 * haircut;
  const cents = input.bankroll * fraction;
  return bound(cents, Math.max(1, Math.round(input.bankroll)), MAX_PARLAY_UNITS, MAX_BANKROLL_PCT_PARLAY, 'kelly',
    `${legCount} legs, ${(haircut * 100).toFixed(1)}% of single-leg Kelly retained.`);
}

export interface CorrelatedLegInput {
  eventId: string;
  marketType: string;
  rawStakeUnits: number;
  /** Pairwise correlation between legs in same event (default 0.65 for ML+Spread, 0.25 for Side+Total). */
  correlation?: number;
}

export interface CorrelatedLegResult {
  eventId: string;
  marketType: string;
  rawStakeUnits: number;
  cappedStakeUnits: number;
  haircutApplied: number;
  cappedByEventLimit: boolean;
}

/**
 * Simultaneous / correlated exposure cap per event.
 * Prevents double-staking on correlated legs within the same event (e.g., Team ML + Team Spread).
 */
export function capCorrelatedKellyStakes(
  legs: readonly CorrelatedLegInput[],
  maxEventUnits = MAX_SINGLE_UNITS
): CorrelatedLegResult[] {
  const byEvent = new Map<string, CorrelatedLegInput[]>();
  for (const leg of legs) {
    const list = byEvent.get(leg.eventId) ?? [];
    list.push(leg);
    byEvent.set(leg.eventId, list);
  }

  return legs.map((leg) => {
    const siblings = byEvent.get(leg.eventId) ?? [leg];
    const active = siblings.filter((s) => s.rawStakeUnits > 0);
    if (leg.rawStakeUnits <= 0 || active.length <= 1) {
      const capped = Math.min(Math.max(0, leg.rawStakeUnits), maxEventUnits);
      return {
        eventId: leg.eventId,
        marketType: leg.marketType,
        rawStakeUnits: leg.rawStakeUnits,
        cappedStakeUnits: Number(capped.toFixed(2)),
        haircutApplied: 1,
        cappedByEventLimit: leg.rawStakeUnits > maxEventUnits,
      };
    }

    const rho = Math.max(0, Math.min(0.95, leg.correlation ?? 0.65));
    const corrScale = 1 / (1 + rho * (active.length - 1));
    const discountedSum = active.reduce((acc, s) => acc + Math.max(0, s.rawStakeUnits) * corrScale, 0);
    const eventCapScale = discountedSum > maxEventUnits ? maxEventUnits / discountedSum : 1;
    const totalScale = corrScale * eventCapScale;

    return {
      eventId: leg.eventId,
      marketType: leg.marketType,
      rawStakeUnits: leg.rawStakeUnits,
      cappedStakeUnits: Number((leg.rawStakeUnits * totalScale).toFixed(2)),
      haircutApplied: Number(totalScale.toFixed(4)),
      cappedByEventLimit: discountedSum > maxEventUnits,
    };
  });
}

export function unitsToCents(units: number, bankroll: Cents): Cents {
  return Math.round(units * UNITS_PER_U * (bankroll * UNIT_PCT) / UNITS_PER_U);
}

export function centsToUnits(cents: Cents, bankroll: Cents): number {
  return Number((cents / (bankroll * UNIT_PCT)).toFixed(2));
}
