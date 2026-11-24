/**
 * Stake gates, exposure limits and settlement accounting.
 *
 * Ported from elonbiz's `checkMaxBet` / `getActiveBet` / `handleBet`. The two
 * behaviours worth having: minimum *and* maximum gates applied before money
 * moves, and open exposure measured against a per-market limit rather than a
 * per-wager one — so ten small wagers cannot quietly become one big one.
 *
 * All money is integer cents and every mutation returns a new ledger, so a
 * caller can retry a settlement without double-counting.
 */

import type { Cents } from '../spec/types.ts';

export interface StakeLimits {
  minStake: Cents;
  maxStake: Cents;
  /** Total open stake allowed per market, per customer. */
  marketLimit: Cents;
  bankroll: Cents;
}

export interface OpenExposure {
  marketId: string;
  customerId: string;
  stake: Cents;
}

export type GateCode =
  | 'ok'
  | 'below_min'
  | 'above_max'
  | 'above_market_limit'
  | 'above_bankroll'
  | 'non_positive';

export interface GateVerdict {
  allowed: boolean;
  code: GateCode;
  stake: Cents;
  /** Headroom in cents after this wager; 0 when blocked. */
  remainingMarket: Cents;
  message: string;
}

export function openExposure(exposures: readonly OpenExposure[], customerId: string, marketId: string): Cents {
  return exposures
    .filter((entry) => entry.customerId === customerId && entry.marketId === marketId)
    .reduce((acc, entry) => acc + entry.stake, 0);
}

export function gateStake(stake: Cents, marketId: string, customerId: string, limits: StakeLimits, exposures: readonly OpenExposure[]): GateVerdict {
  const used = openExposure(exposures, customerId, marketId);
  const remainingMarket = Math.max(0, limits.marketLimit - used);
  const base = { stake, remainingMarket };

  if (!Number.isFinite(stake) || stake <= 0) {
    return { ...base, allowed: false, code: 'non_positive', message: 'Stake must be a positive amount.' };
  }
  if (stake < limits.minStake) {
    return { ...base, allowed: false, code: 'below_min', message: `Minimum stake is ${(limits.minStake / 100).toFixed(2)}.` };
  }
  if (stake > limits.maxStake) {
    return { ...base, allowed: false, code: 'above_max', message: `Maximum single stake is ${(limits.maxStake / 100).toFixed(2)}.` };
  }
  if (stake > remainingMarket) {
    return {
      ...base,
      allowed: false,
      code: 'above_market_limit',
      message: `Only ${(remainingMarket / 100).toFixed(2)} of the ${(limits.marketLimit / 100).toFixed(2)} market limit remains.`,
    };
  }
  if (stake > limits.bankroll) {
    return { ...base, allowed: false, code: 'above_bankroll', message: 'Stake exceeds available balance.' };
  }
  return { ...base, allowed: true, code: 'ok', message: 'Within limits.' };
}

export interface LedgerEntry {
  id: string;
  marketId: string;
  customerId: string;
  stake: Cents;
  referralCode: string | null;
  placedAt: string;
  settledAt: string | null;
}

export interface Ledger {
  bankroll: Cents;
  entries: LedgerEntry[];
}

export interface ReferralSplit {
  stake: Cents;
  referralCredit: Cents;
  house: Cents;
}

/** Flat 1% referral credit, rounded down so the house never over-pays on cents. */
export const REFERRAL_RATE = 0.01;

export function referralSplit(stake: Cents, referralCode: string | null): ReferralSplit {
  if (referralCode == null) return { stake, referralCredit: 0, house: stake };
  const credit = Math.floor(stake * REFERRAL_RATE);
  return { stake, referralCredit: credit, house: stake - credit };
}

/** Places a wager. Returns a new ledger; the input is not mutated. */
export function placeWager(
  ledger: Ledger,
  draft: { id: string; marketId: string; customerId: string; stake: Cents; referralCode?: string | null; placedAt?: string }
): { ledger: Ledger; split: ReferralSplit } {
  const entry: LedgerEntry = {
    id: draft.id,
    marketId: draft.marketId,
    customerId: draft.customerId,
    stake: draft.stake,
    referralCode: draft.referralCode ?? null,
    placedAt: draft.placedAt ?? new Date().toISOString(),
    settledAt: null,
  };
  return {
    ledger: { bankroll: ledger.bankroll - draft.stake, entries: [...ledger.entries, entry] },
    split: referralSplit(draft.stake, entry.referralCode),
  };
}

export type SettlementResult = 'won' | 'lost' | 'push' | 'void';

/**
 * Settles a placed wager. Winnings are stake * (price - 1) on a win, stake back
 * on a push or void, nothing on a loss — all integer cents.
 */
export function settleWager(
  ledger: Ledger,
  wager: { id: string; result: SettlementResult; price: number; settledAt?: string }
): Ledger {
  const index = ledger.entries.findIndex((entry) => entry.id === wager.id);
  if (index === -1) return ledger;
  const entry = ledger.entries[index];
  if (entry.settledAt != null) return ledger;

  const credit =
    wager.result === 'won'
      ? entry.stake + Math.round(entry.stake * (wager.price - 1))
      : wager.result === 'push' || wager.result === 'void'
        ? entry.stake
        : 0;

  const entries = [...ledger.entries];
  entries[index] = { ...entry, settledAt: wager.settledAt ?? new Date().toISOString() };
  return { bankroll: ledger.bankroll + credit, entries };
}

export interface YieldReport {
  settled: number;
  staked: Cents;
  returned: Cents;
  /** Realised margin on staked cents. */
  margin: number;
  /** Annualised from realised margin only, never from open wagers. */
  actualYieldPct: number;
  openStake: Cents;
}

export function yieldReport(ledger: Ledger, settlementReturned: Map<string, Cents>): YieldReport {
  let staked = 0;
  let returned = 0;
  let settled = 0;
  let openStake = 0;

  for (const entry of ledger.entries) {
    if (entry.settledAt == null) {
      openStake += entry.stake;
      continue;
    }
    settled += 1;
    staked += entry.stake;
    returned += settlementReturned.get(entry.id) ?? 0;
  }

  const margin = staked === 0 ? 0 : (returned - staked) / staked;
  return {
    settled,
    staked,
    returned,
    margin: Number(margin.toFixed(4)),
    actualYieldPct: Number((margin * 100).toFixed(2)),
    openStake,
  };
}
