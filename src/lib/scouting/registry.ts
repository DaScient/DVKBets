/**
 * Source registry and the two-sided scrape ledger.
 *
 * Ported from oddsharvester's `ScrapeResult` / `ScrapeStats` / `ErrorType`
 * models. The point of the port is the one behaviour that matters for trust: a
 * scrape is never reported "clean" while rows sit in `failed[]`, and the success
 * rate divides by the *requested* URL count, not by the successful one — so a
 * run that silently loses half its pages cannot look perfect.
 *
 * Both fields are load-bearing downstream: `rankCandidates` receives the failure
 * count and widens its interval from it.
 */

import type { DecimalPrice } from '../spec/types.ts';

export type ErrorType =
  | 'navigation'
  | 'parsing'
  | 'market_extraction'
  | 'header_not_found'
  | 'rate_limited'
  | 'page_not_found'
  | 'listing_page'
  | 'unknown';

export type ScrapeCommand = 'upcoming' | 'historic' | 'live' | 'community' | 'team' | 'search';

export type SourceEmission = 'match_odds' | 'live_snapshot' | 'listing';

export interface SourceMeta {
  id: string;
  sport: string;
  label: string;
  commands: ScrapeCommand[];
  markets: string[];
  periods: string[];
  emits: SourceEmission;
  /** Books the source is known to render. Used only for coverage hints, never for filtering. */
  knownBooks: string[];
  notes: string;
}

export interface ScrapeFailure {
  url: string;
  errorType: ErrorType;
  message: string;
}

export interface ScrapeStats {
  totalUrls: number;
  successful: number;
  failed: number;
  /** successful / totalUrls * 100 — divides by requested, per upstream. */
  successRate: number;
  durationMs: number;
  /** True when rows failed; a UI must not render this run as clean. */
  degraded: boolean;
}

export interface ScrapeResult<T> {
  success: T[];
  failed: ScrapeFailure[];
  stats: ScrapeStats;
  partialResults: boolean;
  capturedAt: string;
}

export class ScrapeBuffer<T> {
  private readonly success: T[] = [];
  private readonly failed: ScrapeFailure[] = [];
  private readonly startedAt = Date.now();
  private requested = 0;

  request(count = 1): void {
    this.requested += count;
  }

  ok(row: T): void {
    this.success.push(row);
  }

  fail(url: string, errorType: ErrorType, message: string): void {
    this.failed.push({ url, errorType, message });
  }

  finalize(): ScrapeResult<T> {
    const totalUrls = Math.max(this.requested, this.success.length + this.failed.length);
    const successRate = totalUrls === 0 ? 0 : (this.success.length / totalUrls) * 100;
    return {
      success: this.success,
      failed: this.failed,
      stats: {
        totalUrls,
        successful: this.success.length,
        failed: this.failed.length,
        successRate: Number(successRate.toFixed(1)),
        durationMs: Date.now() - this.startedAt,
        degraded: this.failed.length > 0,
      },
      partialResults: this.failed.length > 0,
      capturedAt: new Date().toISOString(),
    };
  }
}

/** Anything under this is too thin to price against; the desk says so rather than guessing. */
export const MIN_TRUSTED_SUCCESS_RATE = 70;

export function isTrusted(result: Pick<ScrapeResult<unknown>, 'stats'>): boolean {
  return !result.stats.degraded && result.stats.successRate >= MIN_TRUSTED_SUCCESS_RATE;
}

export const SOURCE_REGISTRY: SourceMeta[] = [
  {
    id: 'oddsportal-football',
    sport: 'football',
    label: 'OddsPortal football (oddsharvester)',
    commands: ['upcoming', 'historic', 'live'],
    markets: ['1x2', 'home_away', 'over_under', 'handicap'],
    periods: ['FullTime', 'FirstHalf'],
    emits: 'match_odds',
    knownBooks: ['Betclic.fr', 'bwin.fr', 'Unibet.fr', 'Winamax', 'Stake.com', 'Bets.io'],
    notes: 'Three-way and totals with blocked-outcome suspension; provisional rows never settle.',
  },
  {
    id: 'oddsportal-basketball',
    sport: 'basketball',
    label: 'OddsPortal basketball (oddsharvester)',
    commands: ['upcoming', 'historic', 'live'],
    markets: ['home_away', 'over_under'],
    periods: ['FullIncludingOT', 'FirstHalf'],
    emits: 'match_odds',
    knownBooks: ['Betclic.fr', 'bwin.fr', 'Unibet.fr', 'Winamax'],
    notes: 'Two-way only — no draw leg. NBA primary, NCAAB secondary.',
  },
  {
    id: 'oddsportal-baseball',
    sport: 'baseball',
    label: 'OddsPortal baseball (oddsharvester)',
    commands: ['upcoming', 'historic'],
    markets: ['home_away', 'over_under', 'handicap'],
    periods: ['FullIncludingOT'],
    emits: 'match_odds',
    knownBooks: ['bwin.fr', 'Unibet.fr', 'Winamax'],
    notes: 'Run lines arrive as handicap; totals cluster on .5 lines.',
  },
  {
    id: 'oddsportal-tennis',
    sport: 'tennis',
    label: 'OddsPortal tennis (oddsharvester)',
    commands: ['upcoming', 'live'],
    markets: ['home_away', 'over_under', 'asian_handicap'],
    periods: ['FullIncludingOT', 'Set1'],
    emits: 'match_odds',
    knownBooks: ['Betclic.fr', 'Winamax', 'Unibet.fr'],
    notes: 'Retirements void pre-match bets; score-only rows arrive as live snapshots.',
  },
  {
    id: 'oddsportal-listings',
    sport: 'multi',
    label: 'OddsPortal listings (oddsharvester)',
    commands: ['upcoming', 'live', 'team', 'search', 'community'],
    markets: [],
    periods: [],
    emits: 'listing',
    knownBooks: [],
    notes: 'Link discovery only; no prices. Feeds the upcoming/live queue.',
  },
];

export function sourcesForSport(sport: string): SourceMeta[] {
  return SOURCE_REGISTRY.filter((source) => source.sport === sport);
}

export function sourcesForCommand(command: ScrapeCommand): SourceMeta[] {
  return SOURCE_REGISTRY.filter((source) => source.commands.includes(command));
}

/** Cheapest leg across every book quoting the side — the fallback ladder's raw material. */
export function bestPrice(prices: ReadonlyArray<DecimalPrice | null | undefined>): DecimalPrice | null {
  const usable = prices.filter((price): price is DecimalPrice => price != null && Number.isFinite(price) && price > 1.0001);
  return usable.length === 0 ? null : Math.max(...usable);
}

export function coveredMarkets(result: ScrapeResult<{ market?: string }>): string[] {
  const markets = new Set<string>();
  for (const row of result.success) if (row.market) markets.add(row.market);
  return [...markets].sort();
}
