/**
 * OddsPortal-shaped football adapter.
 *
 * oddsharvester emits one JSON document per (match, market) with a `success[]`
 * array of quote rows and a parallel `failed[]` ledger. This module turns that
 * shape into something the desk can reason over, and it keeps the two upstream
 * disciplines the scraping work is actually about:
 *
 *  - `blocked_outcomes` is honoured per row, so a book that renders a market but
 *    suspends a side never enters the board as a half-quote, and
 *  - provisional rows (partial score only, no final score) are marked, because a
 *    provisional result must never settle a wager.
 *
 * The `success[]`/`failed[]` ledger itself lives in `registry.ts`; this file is
 * pure parsing and settlement maths.
 */

import { additiveDevig, multiplicativeDevig, shinDevig } from '../spec/devig.ts';
import { clampDecimal } from '../spec/oddsMath.ts';
import type { DecimalPrice } from '../spec/types.ts';

export interface FootballTotalQuote {
  line: number;
  over: DecimalPrice;
  under: DecimalPrice;
  book: string;
}

export interface FootballHandicapQuote {
  /** Line applied to the home side. */
  line: number;
  home: DecimalPrice;
  away: DecimalPrice;
  book: string;
}

export interface FootballBook {
  home?: DecimalPrice;
  draw?: DecimalPrice | null;
  away?: DecimalPrice;
  totals: FootballTotalQuote[];
  handicaps: FootballHandicapQuote[];
}

export interface FootballMatch {
  matchLink: string;
  homeTeam: string;
  awayTeam: string;
  league: string;
  matchDate: string | null;
  homeScore: number | null;
  awayScore: number | null;
  periods: Array<[number, number]>;
  provisional: boolean;
  books: Record<string, FootballBook>;
  /** Rows were dropped because the book suspended that outcome. */
  blockedRows: number;
}

export type FootballOutcome =
  | { market: '1x2'; side: '1' | 'X' | '2' }
  | { market: 'draw_no_bet'; side: 'home' | 'away' }
  | { market: 'totals'; side: 'over' | 'under'; line: number }
  | { market: 'handicap'; side: 'home' | 'away'; line: number };

export type Settlement = 'won' | 'half_won' | 'push' | 'half_lost' | 'lost' | 'void';

interface RawRow {
  bookmaker_name?: string;
  period?: string;
  blocked_outcomes?: string[];
  '1'?: string;
  X?: string;
  '2'?: string;
  odds_over?: string;
  odds_under?: string;
  handicap_team_1?: string;
  handicap_team_2?: string;
}

const priceOf = (raw: string | undefined): DecimalPrice | null => {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 1.0001) return null;
  return clampDecimal(value);
};

const lineFromKey = (key: string): number | null => {
  const scoped = /(?:over_under|handicap)_([+-]?\d+(?:_\d+)?)_market$/.exec(key);
  if (scoped) return Number(scoped[1].replace('_', '.'));
  const bare = /^(?:over_under|handicap)_([+-]?\d+(?:_\d+)?)_market$/.exec(key);
  return bare ? Number(bare[1].replace('_', '.')) : null;
};

function parsePeriods(partial: string | null | undefined): Array<[number, number]> {
  if (!partial) return [];
  return partial
    .replace(/[()]/g, '')
    .split(',')
    .map((chunk) => chunk.trim().split(':'))
    .filter((pair) => pair.length === 2)
    .map(([home, away]) => [Number(home) || 0, Number(away) || 0] as [number, number]);
}

export function parseScrapeRows(rows: readonly Record<string, unknown>[]): FootballMatch[] {
  const matches = new Map<string, FootballMatch>();

  for (const row of rows) {
    const matchLink = String(row.match_link ?? '');
    if (!matchLink) continue;

    if (!matches.has(matchLink)) {
      const homeScore = row.home_score == null ? null : Number(row.home_score);
      const awayScore = row.away_score == null ? null : Number(row.away_score);
      matches.set(matchLink, {
        matchLink,
        homeTeam: String(row.home_team ?? ''),
        awayTeam: String(row.away_team ?? ''),
        league: String(row.league_name ?? ''),
        matchDate: row.match_date ? String(row.match_date) : null,
        homeScore: homeScore != null && Number.isFinite(homeScore) ? homeScore : null,
        awayScore: awayScore != null && Number.isFinite(awayScore) ? awayScore : null,
        periods: parsePeriods(row.partial_results as string | null | undefined),
        provisional: homeScore == null || awayScore == null,
        books: {},
        blockedRows: 0,
      });
    }

    const match = matches.get(matchLink) as FootballMatch;
    let booked = false;

    for (const [key, value] of Object.entries(row)) {
      if (!key.endsWith('_market') || !Array.isArray(value)) continue;
      const market = key.slice(0, -'_market'.length);

      for (const entry of value as RawRow[]) {
        const book = String(entry.bookmaker_name ?? '').trim();
        if (!book) continue;
        const blocked = new Set(entry.blocked_outcomes ?? []);
        const bucket = (match.books[book] ??= { totals: [], handicaps: [] });

        if (market === '1x2' || market === 'home_away') {
          if (blocked.has('1') || blocked.has('2')) {
            match.blockedRows += 1;
            continue;
          }
          const home = priceOf(entry['1']);
          const away = priceOf(entry['2']);
          const draw = market === '1x2' && !blocked.has('X') ? priceOf(entry.X) : null;
          if (home != null && away != null) {
            bucket.home = home;
            bucket.away = away;
            bucket.draw = draw;
            booked = true;
          }
          continue;
        }

        if (market.startsWith('over_under')) {
          const line = lineFromKey(key);
          if (blocked.has('odds_over') || blocked.has('odds_under')) {
            match.blockedRows += 1;
            continue;
          }
          const over = priceOf(entry.odds_over);
          const under = priceOf(entry.odds_under);
          if (line != null && over != null && under != null) {
            bucket.totals.push({ line, over, under, book });
            booked = true;
          }
          continue;
        }

        if (market.startsWith('handicap')) {
          if (blocked.has('handicap_team_1') || blocked.has('handicap_team_2')) {
            match.blockedRows += 1;
            continue;
          }
          const line = lineFromKey(key);
          const home = priceOf(entry.handicap_team_1);
          const away = priceOf(entry.handicap_team_2);
          if (line != null && home != null && away != null) {
            bucket.handicaps.push({ line, home, away, book });
            booked = true;
          }
        }
      }
    }

    if (!booked && Object.keys(match.books).length === 0) match.blockedRows += 1;
  }

  return [...matches.values()].filter((match) => Object.keys(match.books).length > 0);
}

/** Truthful book count — a book with only one market is not a book for this purpose. */
export function bookCount(match: FootballMatch): number {
  return Object.values(match.books).filter((book) => book.home != null).length;
}

export function devig1x2(match: FootballMatch, book: string) {
  const quotes = match.books[book];
  if (!quotes?.home || !quotes.away) return null;
  if (quotes.draw != null) {
    return shinDevig([quotes.home, quotes.draw, quotes.away]) ?? multiplicativeDevig([quotes.home, quotes.draw, quotes.away]);
  }
  return multiplicativeDevig([quotes.home, quotes.away]);
}

/** additxSpace helper used by the settlement tests for balanced three-way books. */
export function devig1x2Balanced(match: FootballMatch, book: string) {
  const quotes = match.books[book];
  if (!quotes?.home || !quotes.draw || !quotes.away) return null;
  return additiveDevig([quotes.home, quotes.draw, quotes.away]);
}

function settleHalfOrWhole(diff: number, wantPositive: boolean): 'won' | 'lost' | 'push' {
  if (Math.abs(diff) < 1e-9) return 'push';
  const positive = diff > 0;
  return wantPositive === positive ? 'won' : 'lost';
}

function combineQuarterLegs(legA: 'won' | 'lost' | 'push', legB: 'won' | 'lost' | 'push'): Settlement {
  if (legA === legB) return legA;
  if ((legA === 'won' && legB === 'push') || (legB === 'won' && legA === 'push')) return 'half_won';
  if ((legA === 'lost' && legB === 'push') || (legB === 'lost' && legA === 'push')) return 'half_lost';
  return 'push';
}

function isQuarterLine(line: number): boolean {
  const frac = Math.abs(line % 0.5);
  return Math.abs(frac - 0.25) < 1e-6;
}

export function settle(match: FootballMatch, bet: FootballOutcome): Settlement {
  if (match.provisional || match.homeScore == null || match.awayScore == null) return 'void';
  const home = match.homeScore;
  const away = match.awayScore;

  if (bet.market === '1x2') {
    const winner: '1' | 'X' | '2' = home > away ? '1' : home < away ? '2' : 'X';
    return winner === bet.side ? 'won' : 'lost';
  }

  if (bet.market === 'draw_no_bet') {
    if (home === away) return 'push';
    return (bet.side === 'home') === (home > away) ? 'won' : 'lost';
  }

  if (bet.market === 'totals') {
    const total = home + away;
    if (isQuarterLine(bet.line)) {
      const low = bet.line - 0.25;
      const high = bet.line + 0.25;
      return combineQuarterLegs(
        settleHalfOrWhole(total - low, bet.side === 'over'),
        settleHalfOrWhole(total - high, bet.side === 'over'),
      );
    }
    return settleHalfOrWhole(total - bet.line, bet.side === 'over');
  }

  // Asian handicap (line applied to home side)
  if (isQuarterLine(bet.line)) {
    const low = bet.line - 0.25;
    const high = bet.line + 0.25;
    return combineQuarterLegs(
      settleHalfOrWhole(home + low - away, bet.side === 'home'),
      settleHalfOrWhole(home + high - away, bet.side === 'home'),
    );
  }
  return settleHalfOrWhole(home + bet.line - away, bet.side === 'home');
}

/** Identifies the settled fixture family so a replay can refetch it by name. */
export function fixtureKey(match: FootballMatch): string {
  return `${match.league}:${match.homeTeam} v ${match.awayTeam}`.toLowerCase().replace(/\s+/g, '-');
}
