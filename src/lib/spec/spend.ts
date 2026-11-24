/**
 * The agent spending contract.
 *
 * A metered odds feed charges per request, so an agent that "just gets the data"
 * can spend real money inside one tool call and tell the user afterwards. A tool
 * description asking the model to check the price first is not a guardrail — if
 * the only thing between a user and the bill is a sentence in a docstring, the
 * money gets spent eventually.
 *
 * So: the estimate is exact and free, and the spending tool refuses to run until
 * the caller says the quoted figure back. The refusal names the real number.
 * A preparation that costs nothing needs no confirmation — the rule exists to
 * prevent surprise spending, not to add ceremony to a free download.
 *
 * The confirmation is a **cap, not an equality**. Items already cached are
 * priced at zero because they will not be fetched, so the real cost can come in
 * *under* the quote (a concurrent caller warmed the cache, a retry follows a
 * partial failure). Refusing a cheaper run teaches an agent that confirming
 * correctly does not work. Only the overspend direction refuses.
 */

import type { Cents } from './types.ts';

/** Credits one metered odds item costs. Pinned, not guessed. */
export const CREDIT_PER_ITEM = 1;
/** Below this a preparation is treated as free and needs no confirmation. */
export const FREE_COST_FLOOR: Cents = 0;

export interface PreparationItem {
  kind: 'event' | 'market' | 'snapshot';
  id: string;
  /** true when the item comes from a free source. */
  free: boolean;
  /** Epoch ms this item was cached, when the cache has it at all. */
  fetchedAt?: number | null;
}

export interface PreparationEstimate {
  toFetch: number;
  /** Items that will not be fetched: cached items plus honoured claims. */
  held: number;
  /** Of `held`, the ones the cache can actually vouch for. */
  cached: number;
  /** Cached items past the TTL — fetched again, and reported so. */
  expired: number;
  free: number;
  cost: Cents;
  items: PreparationItem[];
}

export interface EstimateOptions {
  now?: number;
  ttlMs?: number;
}

function fresh(item: PreparationItem, now: number, ttlMs: number): boolean {
  return item.fetchedAt != null && now - item.fetchedAt <= ttlMs;
}

/**
 * Price a preparation without spending. Cached items are held, so they are
 * neither fetched nor charged; `held` stays as a hint for sources the cache
 * cannot see, and the two are combined rather than one overriding the other.
 */
export function estimatePreparation(
  items: readonly PreparationItem[],
  held = 0,
  creditPrice: Cents = CREDIT_PER_ITEM,
  options: EstimateOptions = {},
): PreparationEstimate {
  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? 0;
  const cached = items.filter((item) => fresh(item, now, ttlMs)).length;
  const expired = items.filter((item) => item.fetchedAt != null && !fresh(item, now, ttlMs)).length;
  // A claim can only cover items the cache does not already vouch for.
  const uncached = items.length - cached;
  const claimedHeld = Math.max(0, Math.min(held, uncached));
  const metered = items.filter((item) => !item.free).length;
  const meteredCached = items.filter((item) => !item.free && fresh(item, now, ttlMs)).length;
  const meteredClaimed = Math.min(claimedHeld, metered - meteredCached);
  const heldTotal = cached + claimedHeld;
  return {
    toFetch: items.length - heldTotal,
    held: heldTotal,
    cached,
    expired,
    free: items.filter((item) => item.free).length - (heldTotal - meteredCached - meteredClaimed),
    cost: Math.max(0, metered - meteredCached - meteredClaimed) * Math.max(0, creditPrice),
    items: [...items],
  };
}

export type SpendVerdict =
  | { allowed: true; code: 'ok' | 'free' | 'under'; cost: Cents; message: string; overConfirmed: Cents }
  | {
      allowed: false;
      code: 'unconfirmed' | 'mismatch' | 'insufficient' | 'invalid';
      cost: Cents;
      quoted: Cents | null;
      shortfall: Cents;
      message: string;
    };

export interface SpendContext {
  /** Credits the caller actually holds; null when that is unknown. */
  balance: Cents | null;
}

/**
 * The gate. `confirmed` is the figure the caller echoes back from
 * `estimatePreparation` — absent, wrong, or unaffordable all refuse.
 */
export function requireConfirm(estimate: PreparationEstimate, confirmed: Cents | null | undefined, context: SpendContext = { balance: null }): SpendVerdict {
  const cost = estimate.cost;
  if (!Number.isFinite(cost) || cost < 0) {
    return { allowed: false, code: 'invalid', cost: 0, quoted: confirmed ?? null, shortfall: 0, message: 'Estimate carried no usable cost.' };
  }
  if (cost <= FREE_COST_FLOOR) {
    return { allowed: true, code: 'free', cost, message: 'No metered items — nothing to confirm.', overConfirmed: 0 };
  }
  if (confirmed == null) {
    return {
      allowed: false,
      code: 'unconfirmed',
      cost,
      quoted: null,
      shortfall: cost,
      message: `This preparation costs ${cost} credits. Re-run with confirm_cost=${cost} to spend it.`,
    };
  }
  if (confirmed < cost) {
    return {
      allowed: false,
      code: 'mismatch',
      cost,
      quoted: confirmed,
      shortfall: cost - confirmed,
      message: `Confirmed ${confirmed} credits but the real cost is ${cost}; ${cost - confirmed} short.`,
    };
  }
  if (context.balance != null && context.balance < cost) {
    return {
      allowed: false,
      code: 'insufficient',
      cost,
      quoted: confirmed,
      shortfall: cost - context.balance,
      message: `Balance ${context.balance} credits cannot cover ${cost}.`,
    };
  }
  if (confirmed > cost) {
    return { allowed: true, code: 'under', cost, message: `Confirmed ${confirmed} credits, spending ${cost}.`, overConfirmed: confirmed - cost };
  }
  return { allowed: true, code: 'ok', cost, message: `Confirmed ${cost} credits.`, overConfirmed: 0 };
}
