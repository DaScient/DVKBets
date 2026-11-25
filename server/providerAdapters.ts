import type {
  AltLineQuote,
  ArbOpportunity,
  BookKey,
  BookQuote,
  BookSegmentQuotes,
  GameSegmentEntry,
  LiveGameState,
  OfficialPlayerAvailability,
  PlayerInjuryStatus,
  PlayerPropQuote,
  PropLadderRung,
  ProviderValueBet,
} from '../src/types/sports.ts';
import { BOOK_LABELS } from '../src/types/sports.ts';
import { probToAmericanOdds } from '../src/lib/spec/oddsMath.ts';
import {
  checkMoneylineSpreadSignSanity,
  isMainFullGameMoneylineMarket,
  isMainFullGameSpreadMarket,
  isMainFullGameTotalMarket,
  matchTwoWayOutcomes,
  normalizeTeamName,
  scoreTeamLabelMatch,
} from './teamMatching.ts';

/**
 * Pre-calibration Moneyline-to-Spread Sign Sanity Gate applied to every ingested BookQuote
 * before it enters cross-book boards or sharp benchmarks. Quarantines contradictory spreads.
 */
export function sanitizeIngestedBookQuote(
  quote: BookQuote,
  homeTeam: string,
  awayTeam: string
): BookQuote {
  if (!quote.spread || !quote.moneyline) return quote;
  const check = checkMoneylineSpreadSignSanity({
    homeMl: quote.moneyline.homePrice,
    awayMl: quote.moneyline.awayPrice,
    homeSpread: quote.spread.homePoint,
    awaySpread: quote.spread.awayPoint,
    homeTeam,
    awayTeam,
  });
  if (!check.ok) {
    return {
      ...quote,
      spread: null,
      altSpreads: undefined,
    };
  }
  return quote;
}

// =============================================================================
// SECURITY & TELEMETRY CALLBACK BRIDGE
// =============================================================================

export interface ProviderTelemetryCallback {
  (
    id: string,
    meta: { source: string; tier: number; role: string; ttlMs: number; configured: boolean },
    ok: boolean,
    latencyMs: number | null,
    note?: string
  ): void;
}

export function redactSecrets(input: unknown): string {
  const raw = String(input ?? '');
  return raw
    .replace(/([?&](?:apiKey|api_key|key|token)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._\-~+/]+=*/gi, '$1[REDACTED]')
    .slice(0, 220);
}

export function getProviderKeys() {
  const oddsApiKey = process.env.ODDS_API_KEY?.trim() || '';
  const oddsApiIoKey = process.env.ODDS_API_IO_KEY?.trim() || oddsApiKey;
  const sportsGameOddsKey = process.env.SPORTSGAMEODDS_KEY?.trim() || '';
  const getOddsKey = process.env.GETODDS_API_KEY?.trim() || process.env.GETODDS_KEY?.trim() || '';
  const realtimeSportsKey = process.env.REALTIME_SPORTS_KEY?.trim() || '';
  const propLineKey = process.env.PROPLINE_KEY?.trim() || '';
  return {
    oddsApiKey,
    oddsApiIoKey,
    sportsGameOddsKey,
    getOddsKey,
    realtimeSportsKey,
    propLineKey,
  };
}

export function getPremiumDataTiersStatus() {
  const keys = getProviderKeys();
  return {
    oddsApi: {
      configured: Boolean(keys.oddsApiKey || keys.oddsApiIoKey),
      label: 'Odds-API.io / v4',
      role: 'Multi-book odds, +EV value bets, cross-book arbs, props & futures',
    },
    sportsGameOdds: {
      configured: Boolean(keys.sportsGameOddsKey),
      label: 'SportsGameOdds',
      role: 'Sharp fairOdds anchor, 1Q/1H/F5 segments, alt lines, live odds & props',
    },
    getOdds: {
      configured: Boolean(keys.getOddsKey),
      label: 'GetOdds API',
      role: 'Fresh sportsbook lines + FanDuel/DK/PrizePicks/Underdog props',
    },
    realtimeSports: {
      configured: Boolean(keys.realtimeSportsKey),
      label: 'Realtime Sports',
      role: 'Low-latency live game state + official injury & player availability',
    },
    propLine: {
      configured: Boolean(keys.propLineKey),
      label: 'PropLine API',
      role: 'Bulk game lines (h2h/spreads/totals) + first-class player props & ladders',
    },
  };
}

// =============================================================================
// SHARED ODDS, MATCHING & CACHE HELPERS
// =============================================================================

interface CacheBucket<T> {
  data: T;
  fetchedAt: number;
  ttlMs: number;
}

const adapterCache = new Map<string, CacheBucket<unknown>>();
const authBackoffUntil = new Map<string, { until: number; reason: string }>();

function getCached<T>(key: string): T | null {
  const hit = adapterCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.fetchedAt > hit.ttlMs) return null;
  return hit.data as T;
}

function setCached<T>(key: string, data: T, ttlMs: number): T {
  adapterCache.set(key, { data, fetchedAt: Date.now(), ttlMs });
  return data;
}

function isBackedOff(providerKey: string): string | null {
  const entry = authBackoffUntil.get(providerKey);
  if (!entry) return null;
  if (Date.now() < entry.until) return entry.reason;
  authBackoffUntil.delete(providerKey);
  return null;
}

function setBackoff(providerKey: string, durationMs: number, reason: string) {
  authBackoffUntil.set(providerKey, { until: Date.now() + durationMs, reason });
}

export function decimalToAmerican(dec: number | null | undefined): number | null {
  if (dec == null || !Number.isFinite(dec) || dec <= 1.005) return null;
  if (dec >= 2.0) return Math.round((dec - 1) * 100);
  return Math.round(-100 / (dec - 1));
}

export function americanToDecimalLocal(odds: number | null | undefined): number | null {
  if (odds == null || !Number.isFinite(odds) || odds === 0) return null;
  if (odds > 0) return 1 + odds / 100;
  return 1 + 100 / Math.abs(odds);
}

export function parseOddsNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) {
    if (val === 0) return null;
    // Detect decimal odds (e.g. 1.91, 2.35) vs American odds (-110, +145)
    if (val > 1.01 && val < 45 && !Number.isInteger(val)) {
      return decimalToAmerican(val);
    }
    if (Math.abs(val) >= 100) return Math.round(val);
    if (val > 1.01 && val < 30) return decimalToAmerican(val);
    return null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim().toUpperCase();
    if (!trimmed) return null;
    if (trimmed === 'EVEN' || trimmed === 'EV' || trimmed === 'PK') return 100;
    const cleaned = trimmed.replace(/[−–—]/g, '-').replace(/^\+/, '');
    const num = Number(cleaned);
    if (!Number.isFinite(num) || num === 0) return null;
    if (trimmed.startsWith('+') || trimmed.startsWith('-')) {
      return Math.abs(num) >= 100 ? Math.round(num) : null;
    }
    if (num > 1.01 && num < 50) return decimalToAmerican(num);
    if (Math.abs(num) >= 100) return Math.round(num);
  }
  return null;
}

function parseLineNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const cleaned = val.trim().replace(/[−–—]/g, '-').replace(/^\+/, '');
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function normalizeBookKey(raw: string): BookKey | null {
  const s = String(raw || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!s) return null;
  if (s.includes('fanduel')) return 'fanduel';
  if (s.includes('draftkings') || s === 'dk') return 'draftkings';
  if (s.includes('fanatics')) return 'fanatics';
  if (s.includes('betmgm') || s === 'mgm') return 'betmgm';
  if (s.includes('caesars') || s.includes('williamhill')) return 'caesars';
  if (s.includes('pinnacle') || s.includes('circa') || s.includes('bookmaker')) return 'pinnacle_mirror';
  if (s.includes('prizepicks')) return 'prizepicks';
  if (s.includes('underdog')) return 'underdog';
  if (s.includes('espnbet') || s === 'espn') return 'espn';
  if (s === 'sgofair' || s === 'fair') return 'sgo_fair';
  return null;
}

export function mapInjuryStatusToProp(raw: string): PlayerInjuryStatus {
  const u = String(raw || '').toUpperCase().trim();
  if (u.includes('OUT') || u === 'IR' || u.includes('INJURED RESERVE') || u.includes('SUSP')) return 'OUT';
  if (u.includes('DOUBT')) return 'DOUBTFUL';
  if (u.includes('QUEST') || u.includes('DAY') || u === 'DTD' || u.includes('GTD')) return 'QUESTIONABLE';
  if (u.includes('PROB')) return 'PROBABLE';
  return 'ACTIVE';
}

export function normalizeAvailabilityStatus(
  raw: string
): OfficialPlayerAvailability['status'] {
  const u = String(raw || '').toUpperCase().trim();
  if (u.includes('OUT') || u === 'IR' || u.includes('INJURED RESERVE')) return 'OUT';
  if (u.includes('SUSP')) return 'SUSPENDED';
  if (u.includes('DOUBT')) return 'DOUBTFUL';
  if (u.includes('DAY') || u === 'DTD' || u === 'GTD') return 'DAY_TO_DAY';
  if (u.includes('QUEST')) return 'QUESTIONABLE';
  if (u.includes('PROB')) return 'PROBABLE';
  if (u.includes('AVAIL') || u.includes('HEALTHY') || u.includes('ACTIVE') || u.includes('CLEARED')) {
    return 'AVAILABLE';
  }
  return 'AVAILABLE';
}

export function normalizePropMarketType(raw: string): string {
  const s = String(raw || '').toLowerCase().trim();
  // Combo markets MUST be checked BEFORE single-stat substrings
  const hasPts = s.includes('point') || /\bpts\b/.test(s);
  const hasReb = s.includes('rebound') || /\breb\b/.test(s);
  const hasAst = s.includes('assist') || /\bast\b/.test(s);
  if (/\bpra\b/.test(s) || (hasPts && hasReb && hasAst)) return 'pra';
  if ((hasPts && hasReb) || /\bpts[_+\s-]*reb\b/.test(s)) return 'points_rebounds';
  if ((hasPts && hasAst) || /\bpts[_+\s-]*ast\b/.test(s)) return 'points_assists';
  if ((hasReb && hasAst) || /\breb[_+\s-]*ast\b/.test(s)) return 'rebounds_assists';
  if (s.includes('pass') && s.includes('yd')) return 'passing_yards';
  if (s.includes('rush') && s.includes('yd')) return 'rushing_yards';
  if (s.includes('rec') && s.includes('yd')) return 'receiving_yards';
  if (s.includes('reception')) return 'receptions';
  if (s.includes('touchdown') || s.includes('anytime_td') || s.includes('tds')) return 'anytime_td';
  if (s.includes('three') || s.includes('3pt') || s.includes('threes')) return 'three_pointers';
  if (s.includes('rebound')) return 'rebounds';
  if (s.includes('assist')) return 'assists';
  if (s.includes('point') || s === 'pts') return 'points';
  if (s.includes('shot') || s.includes('sog')) return 'shots_on_goal';
  if (s.includes('strikeout') || s.includes('pitcher_k')) return 'strikeouts';
  return s.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'other';
}

function domainToDisplayLeague(domain: string): string {
  const map: Record<string, string> = {
    nfl: 'NFL',
    nba: 'NBA',
    nhl: 'NHL',
    mlb: 'MLB',
    ncaaf: 'NCAAF',
    ncaab: 'NCAAB',
    soccer: 'Soccer',
    ufc: 'UFC',
  };
  return map[domain.toLowerCase()] || domain.toUpperCase();
}

export interface NormalizedEventQuoteBundle {
  eventId: string;
  eventName: string;
  homeTeam: string;
  awayTeam: string;
  domain: string;
  league: string;
  start: string;
  quotes: BookQuote[];
}

export interface SportsGameOddsBundle {
  events: NormalizedEventQuoteBundle[];
  segments: GameSegmentEntry[];
  props: PlayerPropQuote[];
  liveStates: LiveGameState[];
}

export interface OddsApiIoBundle {
  events: NormalizedEventQuoteBundle[];
  valueBets: ProviderValueBet[];
  directArbs: ArbOpportunity[];
  props: PlayerPropQuote[];
}

export interface GetOddsBundle {
  events: NormalizedEventQuoteBundle[];
  props: PlayerPropQuote[];
  booksQueried: string[];
}

export interface SportsbookFutureQuote {
  eventTitle: string;
  outcomeName: string;
  sportKey: string;
  category: string;
  book: BookKey;
  americanOdds: number;
  impliedProb: number;
  updatedAt: number;
}

// =============================================================================
// 1. SPORTSGAMEODDS API v2 ADAPTER (SPORTSGAMEODDS_KEY)
// Multi-book odds, fairOdds sharp anchor, 1Q/1H/F5/OT segments, alt lines, props & live
// =============================================================================

const SGO_LEAGUE_MAP: Record<string, string[]> = {
  nfl: ['NFL'],
  nba: ['NBA'],
  nhl: ['NHL'],
  mlb: ['MLB'],
  ncaaf: ['NCAAF'],
  ncaab: ['NCAAB'],
  all: ['NFL', 'NBA', 'NHL'],
};

function parseSgoSegmentKey(periodId: string): GameSegmentEntry['segment'] | null {
  const p = periodId.toLowerCase();
  if (p === '1q' || p === 'q1' || p === '1p') return '1Q';
  if (p === '1h' || p === 'h1') return '1H';
  if (p === 'f5' || p === '1i5' || p === 'first5') return 'F5';
  if (p === 'ot' || p === 'overtime') return 'Overtime';
  return null;
}

export async function fetchSportsGameOddsBundle(
  domain: string,
  recordTelemetry: ProviderTelemetryCallback
): Promise<SportsGameOddsBundle> {
  const empty: SportsGameOddsBundle = { events: [], segments: [], props: [], liveStates: [] };
  const { sportsGameOddsKey } = getProviderKeys();
  const telMeta = {
    source: 'SportsGameOdds v2',
    tier: 2,
    role: 'Sharp fairOdds anchor, 1Q/1H/F5 segments, alt lines, live odds & props',
    ttlMs: 45_000,
    configured: Boolean(sportsGameOddsKey),
  };

  if (!sportsGameOddsKey) return empty;

  const backoffReason = isBackedOff('sportsgameodds');
  if (backoffReason) {
    recordTelemetry('sportsgameodds', telMeta, false, null, backoffReason);
    return empty;
  }

  const normalizedDomain = (domain || 'all').toLowerCase();
  const cacheKey = `sgo_bundle:${normalizedDomain}`;
  const cached = getCached<SportsGameOddsBundle>(cacheKey);
  if (cached) return cached;

  const leagueIds = SGO_LEAGUE_MAP[normalizedDomain] || SGO_LEAGUE_MAP.all;
  const started = Date.now();
  const out: SportsGameOddsBundle = { events: [], segments: [], props: [], liveStates: [] };
  let anySucceeded = false;
  let lastErrorNote = '';

  await Promise.all(
    leagueIds.map(async (leagueId) => {
      const leagueDomain = leagueId.toLowerCase();
      const url = `https://api.sportsgameodds.com/v2/events?leagueID=${encodeURIComponent(
        leagueId
      )}&oddsAvailable=true&includeAltLines=true&limit=18`;

      try {
        const res = await fetch(url, {
          headers: {
            Accept: 'application/json',
            'x-api-key': sportsGameOddsKey,
            'User-Agent': 'DaScient-QuantDesk/3.0',
          },
          signal: AbortSignal.timeout(7000),
        });

        if (res.status === 401 || res.status === 403) {
          const msg = `Auth rejected (HTTP ${res.status}); pausing SportsGameOdds for 5m`;
          setBackoff('sportsgameodds', 300_000, msg);
          lastErrorNote = msg;
          return;
        }
        if (res.status === 429) {
          const msg = 'Rate limited (HTTP 429); backing off 90s';
          setBackoff('sportsgameodds', 90_000, msg);
          lastErrorNote = msg;
          return;
        }
        if (!res.ok) {
          lastErrorNote = `HTTP ${res.status} on ${leagueId}`;
          return;
        }

        const payload = (await res.json()) as { data?: unknown[]; events?: unknown[] } | unknown[];
        const rawEvents: Record<string, any>[] = Array.isArray(payload)
          ? (payload as Record<string, any>[])
          : Array.isArray((payload as { data?: unknown[] })?.data)
            ? ((payload as { data: Record<string, any>[] }).data)
            : Array.isArray((payload as { events?: unknown[] })?.events)
              ? ((payload as { events: Record<string, any>[] }).events)
              : [];

        anySucceeded = true;
        const now = Date.now();

        for (const ev of rawEvents) {
          const eventId = String(ev.eventID || ev.id || '');
          const homeTeam = String(
            ev.teams?.home?.names?.long ||
              ev.teams?.home?.names?.medium ||
              ev.teams?.home?.name ||
              ''
          ).trim();
          const awayTeam = String(
            ev.teams?.away?.names?.long ||
              ev.teams?.away?.names?.medium ||
              ev.teams?.away?.name ||
              ''
          ).trim();
          if (!eventId || !homeTeam || !awayTeam) continue;

          const eventName = `${awayTeam} @ ${homeTeam}`;
          const start = String(ev.status?.startsAt || ev.startsAt || '');
          const oddsMap: Record<string, any> =
            ev.odds && typeof ev.odds === 'object' ? ev.odds : {};
          const playersMap: Record<string, any> =
            ev.players && typeof ev.players === 'object' ? ev.players : {};

          const bookMap = new Map<BookKey, BookQuote>();
          const getBook = (bk: BookKey, providerLabel?: string): BookQuote => {
            let q = bookMap.get(bk);
            if (!q) {
              q = {
                book: bk,
                providerLabel: providerLabel || BOOK_LABELS[bk],
                sourceProvider: 'SportsGameOdds v2',
                altSpreads: [],
                altTotals: [],
                segments: {},
                updatedAt: now,
              };
              bookMap.set(bk, q);
            }
            return q;
          };

          // Collect player prop pairing across over/under keys
          const propBuckets = new Map<
            string,
            {
              playerId: string;
              playerName: string;
              team: string;
              position: string;
              marketType: string;
              book: BookKey;
              line: number;
              overPrice: number | null;
              underPrice: number | null;
              fairOverProb: number | null;
              fairUnderProb: number | null;
              ladders: PropLadderRung[];
            }
          >();

          const segmentPairBuckets = new Map<
            string,
            {
              segment: GameSegmentEntry['segment'];
              marketType: GameSegmentEntry['marketType'];
              book: BookKey;
              line: number | null;
              sideALabel: string;
              sideAPrice: number | null;
              sideBLabel: string;
              sideBPrice: number | null;
              fairPriceA: number | null;
              fairPriceB: number | null;
            }
          >();

          for (const [oddId, oddObj] of Object.entries(oddsMap)) {
            if (!oddObj || typeof oddObj !== 'object') continue;
            const statId = String(oddObj.statID || oddId.split('-')[0] || '').toLowerCase();
            const statEntityId = String(oddObj.statEntityID || oddId.split('-')[1] || '');
            const periodId = String(oddObj.periodID || oddId.split('-')[2] || 'game').toLowerCase();
            const betTypeId = String(oddObj.betTypeID || oddId.split('-')[3] || '').toLowerCase();
            const sideId = String(oddObj.sideID || oddId.split('-')[4] || '').toLowerCase();

            const fairOdds = parseOddsNumber(oddObj.fairOdds);
            const fairSpread = parseLineNumber(oddObj.fairSpread ?? oddObj.bookSpread);
            const fairTotal = parseLineNumber(oddObj.fairOverUnder ?? oddObj.bookOverUnder);

            const byBookmaker: Record<string, any> =
              oddObj.byBookmaker && typeof oddObj.byBookmaker === 'object'
                ? oddObj.byBookmaker
                : {};

            // 1) Full-game Moneyline / Spread / Total
            // STRICT MARKET ISOLATION: Full-game totals MUST have statEntityId === 'all' so SGO
            // team totals (statEntityId === 'home'/'away', e.g., Over 114.5) NEVER contaminate full-game totals (Under 221).
            if (periodId === 'game' && (statEntityId === 'home' || statEntityId === 'away' || statEntityId === 'all')) {
              const isFullGameTotal = betTypeId === 'ou' && statId === 'points' && statEntityId === 'all';
              const isFullGameSide = statEntityId === 'home' || statEntityId === 'away';

              // Record SGO Fair Consensus as sharp anchor quote
              if (fairOdds != null) {
                const fairQ = getBook('sgo_fair', 'SGO Fair Consensus');
                fairQ.timestampVerified = true;
                if (betTypeId === 'ml' && isFullGameSide) {
                  fairQ.moneyline = fairQ.moneyline || {
                    homePrice: null,
                    awayPrice: null,
                    marketType: 'full_game',
                    period: 'full_game',
                    participant: 'all',
                  };
                  if (sideId === 'home' || statEntityId === 'home') fairQ.moneyline.homePrice = fairOdds;
                  if (sideId === 'away' || statEntityId === 'away') fairQ.moneyline.awayPrice = fairOdds;
                } else if (betTypeId === 'sp' && isFullGameSide && fairSpread != null) {
                  fairQ.spread = fairQ.spread || {
                    homePoint: null,
                    awayPoint: null,
                    homePrice: null,
                    awayPrice: null,
                    marketType: 'full_game',
                    period: 'full_game',
                    participant: 'all',
                  };
                  if (sideId === 'home' || statEntityId === 'home') {
                    fairQ.spread.homePoint = fairSpread;
                    fairQ.spread.homePrice = fairOdds;
                  } else if (sideId === 'away' || statEntityId === 'away') {
                    fairQ.spread.awayPoint = fairSpread;
                    fairQ.spread.awayPrice = fairOdds;
                  }
                } else if (isFullGameTotal && fairTotal != null) {
                  fairQ.total = fairQ.total || {
                    point: fairTotal,
                    overPrice: null,
                    underPrice: null,
                    marketType: 'full_game',
                    period: 'full_game',
                    participant: 'all',
                  };
                  if (sideId === 'over') {
                    fairQ.total.point = fairTotal;
                    fairQ.total.overPrice = fairOdds;
                  } else if (sideId === 'under') {
                    fairQ.total.point = fairTotal;
                    fairQ.total.underPrice = fairOdds;
                  }
                }
              }

              // Record per-bookmaker prices & alt lines
              for (const [rawBookName, bm] of Object.entries(byBookmaker)) {
                if (!bm || bm.available === false) continue;
                const bk = normalizeBookKey(rawBookName);
                if (!bk) continue;
                const price = parseOddsNumber(bm.odds);
                if (price == null) continue;
                const bq = getBook(bk);
                const parsedUpd = bm.lastUpdatedAt ? Date.parse(String(bm.lastUpdatedAt)) : Number.NaN;
                if (Number.isFinite(parsedUpd) && parsedUpd > 0) {
                  bq.updatedAt = Math.max(bq.updatedAt || 0, parsedUpd);
                  bq.timestampVerified = true;
                } else if (bq.timestampVerified == null) {
                  bq.timestampVerified = false;
                }

                if (betTypeId === 'ml' && isFullGameSide) {
                  bq.moneyline = bq.moneyline || {
                    homePrice: null,
                    awayPrice: null,
                    marketType: 'full_game',
                    period: 'full_game',
                    participant: 'all',
                  };
                  if (sideId === 'home' || statEntityId === 'home') bq.moneyline.homePrice = price;
                  if (sideId === 'away' || statEntityId === 'away') bq.moneyline.awayPrice = price;
                } else if (betTypeId === 'sp' && isFullGameSide) {
                  const sp = parseLineNumber(bm.spread ?? oddObj.bookSpread);
                  if (sp != null) {
                    bq.spread = bq.spread || {
                      homePoint: null,
                      awayPoint: null,
                      homePrice: null,
                      awayPrice: null,
                      marketType: 'full_game',
                      period: 'full_game',
                      participant: 'all',
                    };
                    if (sideId === 'home' || statEntityId === 'home') {
                      bq.spread.homePoint = sp;
                      bq.spread.homePrice = price;
                    } else if (sideId === 'away' || statEntityId === 'away') {
                      bq.spread.awayPoint = sp;
                      bq.spread.awayPrice = price;
                    }
                  }
                  if (Array.isArray(bm.altLines) && (sideId === 'home' || statEntityId === 'home')) {
                    for (const alt of bm.altLines.slice(0, 6)) {
                      const pt = parseLineNumber(alt?.spread);
                      const ap = parseOddsNumber(alt?.odds);
                      if (pt != null && ap != null) {
                        const existingAlt = bq.altSpreads!.find((a) => a.point === pt);
                        if (!existingAlt) {
                          bq.altSpreads!.push({ point: pt, sideAPrice: ap, sideBPrice: null });
                        }
                      }
                    }
                  }
                } else if (isFullGameTotal) {
                  const tot = parseLineNumber(bm.overUnder ?? oddObj.bookOverUnder);
                  if (tot != null) {
                    bq.total = bq.total || {
                      point: tot,
                      overPrice: null,
                      underPrice: null,
                      marketType: 'full_game',
                      period: 'full_game',
                      participant: 'all',
                    };
                    if (sideId === 'over') {
                      bq.total.point = tot;
                      bq.total.overPrice = price;
                    } else if (sideId === 'under') {
                      bq.total.point = tot;
                      bq.total.underPrice = price;
                    }
                  }
                  if (Array.isArray(bm.altLines) && sideId === 'over') {
                    for (const alt of bm.altLines.slice(0, 6)) {
                      const pt = parseLineNumber(alt?.overUnder);
                      const ap = parseOddsNumber(alt?.odds);
                      if (pt != null && ap != null) {
                        const existingAlt = bq.altTotals!.find((a) => a.point === pt);
                        if (!existingAlt) {
                          bq.altTotals!.push({ point: pt, sideAPrice: ap, sideBPrice: null });
                        }
                      }
                    }
                  }
                }
              }
              continue;
            }

            // 2) Game Segments (1Q / 1H / F5 / First Score / Overtime)
            const segLabel =
              parseSgoSegmentKey(periodId) ||
              (statId.includes('firstscore') || statId.includes('first_score')
                ? 'First Score'
                : statId.includes('overtime')
                  ? 'Overtime'
                  : null);

            if (segLabel && (statEntityId === 'home' || statEntityId === 'away' || statEntityId === 'all')) {
              const mType: GameSegmentEntry['marketType'] =
                betTypeId === 'sp'
                  ? 'spread'
                  : betTypeId === 'ou'
                    ? 'total'
                    : betTypeId === 'yn'
                      ? 'yes_no'
                      : 'moneyline';

              for (const [rawBookName, bm] of Object.entries(byBookmaker)) {
                if (!bm || bm.available === false) continue;
                const bk = normalizeBookKey(rawBookName);
                if (!bk) continue;
                const price = parseOddsNumber(bm.odds);
                if (price == null) continue;
                const lineVal = parseLineNumber(bm.spread ?? bm.overUnder ?? oddObj.bookSpread ?? oddObj.bookOverUnder);
                const segKey = `${segLabel}:${mType}:${bk}`;
                let bucket = segmentPairBuckets.get(segKey);
                if (!bucket) {
                  bucket = {
                    segment: segLabel,
                    marketType: mType,
                    book: bk,
                    line: lineVal,
                    sideALabel:
                      mType === 'total' ? 'Over' : mType === 'yes_no' ? 'Yes' : homeTeam,
                    sideAPrice: null,
                    sideBLabel:
                      mType === 'total' ? 'Under' : mType === 'yes_no' ? 'No' : awayTeam,
                    sideBPrice: null,
                    fairPriceA: null,
                    fairPriceB: null,
                  };
                  segmentPairBuckets.set(segKey, bucket);
                }

                if (sideId === 'home' || sideId === 'over' || sideId === 'yes') {
                  bucket.sideAPrice = price;
                  if (lineVal != null) bucket.line = lineVal;
                  if (fairOdds != null) bucket.fairPriceA = fairOdds;
                } else if (sideId === 'away' || sideId === 'under' || sideId === 'no') {
                  bucket.sideBPrice = price;
                  if (fairOdds != null) bucket.fairPriceB = fairOdds;
                }

                // Also attach directly onto BookQuote.segments
                const bq = getBook(bk);
                bq.segments = bq.segments || {};
                const segField =
                  segLabel === '1Q' ? 'q1' : segLabel === '1H' ? 'h1' : segLabel === 'F5' ? 'f5' : null;
                if (segField) {
                  const prev = (bq.segments[segField] || {}) as NonNullable<BookSegmentQuotes['q1']>;
                  if (mType === 'total') {
                    if (lineVal != null) prev.point = lineVal;
                    if (sideId === 'over') prev.overPrice = price;
                    if (sideId === 'under') prev.underPrice = price;
                  } else {
                    if (sideId === 'home') {
                      if (lineVal != null) prev.point = lineVal;
                      prev.homePrice = price;
                    }
                    if (sideId === 'away') prev.awayPrice = price;
                  }
                  bq.segments[segField] = prev;
                } else if (segLabel === 'Overtime') {
                  bq.segments.overtime = bq.segments.overtime || {};
                  if (sideId === 'yes') bq.segments.overtime.yesPrice = price;
                  if (sideId === 'no') bq.segments.overtime.noPrice = price;
                } else if (segLabel === 'First Score') {
                  bq.segments.firstScore = bq.segments.firstScore || {};
                  if (sideId === 'home') bq.segments.firstScore.homePrice = price;
                  if (sideId === 'away') bq.segments.firstScore.awayPrice = price;
                }
              }
              continue;
            }

            // 3) Player Props & Milestone Ladders
            const playerMeta = playersMap[statEntityId];
            if (playerMeta && periodId === 'game' && (betTypeId === 'ou' || betTypeId === 'yn')) {
              const playerName = String(
                playerMeta.name || `${playerMeta.firstName || ''} ${playerMeta.lastName || ''}`.trim()
              );
              if (!playerName) continue;
              const teamId = String(playerMeta.teamID || '');
              const teamName =
                teamId && ev.teams?.home?.teamID === teamId
                  ? homeTeam
                  : teamId && ev.teams?.away?.teamID === teamId
                    ? awayTeam
                    : String(playerMeta.teamName || `${awayTeam}/${homeTeam}`);
              const position = String(playerMeta.position || 'PLY');
              const marketType = normalizePropMarketType(statId);
              const fairDec = americanToDecimalLocal(fairOdds);
              const fairProb = fairDec ? Number((1 / fairDec).toFixed(4)) : null;

              for (const [rawBookName, bm] of Object.entries(byBookmaker)) {
                if (!bm || bm.available === false) continue;
                const bk = normalizeBookKey(rawBookName);
                if (!bk) continue;
                const price = parseOddsNumber(bm.odds);
                if (price == null) continue;
                const lineVal = parseLineNumber(bm.overUnder ?? oddObj.bookOverUnder) ?? (betTypeId === 'yn' ? 0.5 : 0);
                const bucketKey = `${statEntityId}:${marketType}:${bk}:${lineVal}`;
                let pb = propBuckets.get(bucketKey);
                if (!pb) {
                  pb = {
                    playerId: statEntityId,
                    playerName,
                    team: teamName,
                    position,
                    marketType,
                    book: bk,
                    line: lineVal,
                    overPrice: null,
                    underPrice: null,
                    fairOverProb: null,
                    fairUnderProb: null,
                    ladders: [],
                  };
                  propBuckets.set(bucketKey, pb);
                }

                if (sideId === 'over' || sideId === 'yes') {
                  pb.overPrice = price;
                  if (fairProb != null) pb.fairOverProb = fairProb;
                  if (Array.isArray(bm.altLines)) {
                    for (const alt of bm.altLines.slice(0, 6)) {
                      const thr = parseLineNumber(alt?.overUnder);
                      const ap = parseOddsNumber(alt?.odds);
                      if (thr != null && ap != null && !pb.ladders.some((l) => l.threshold === thr)) {
                        pb.ladders.push({ threshold: thr, overPrice: ap });
                      }
                    }
                  }
                } else if (sideId === 'under' || sideId === 'no') {
                  pb.underPrice = price;
                  if (fairProb != null) pb.fairUnderProb = fairProb;
                }
              }
            }
          }

          if (bookMap.size > 0) {
            out.events.push({
              eventId: `sgo:${eventId}`,
              eventName,
              homeTeam,
              awayTeam,
              domain: leagueDomain,
              league: leagueId,
              start,
              quotes: Array.from(bookMap.values()).map((q) =>
                sanitizeIngestedBookQuote(q, homeTeam, awayTeam)
              ),
            });
          }

          for (const [segKey, seg] of segmentPairBuckets.entries()) {
            if (seg.sideAPrice == null && seg.sideBPrice == null) continue;
            let edgePct: number | null = null;
            if (seg.sideAPrice != null && seg.fairPriceA != null) {
              const decBook = americanToDecimalLocal(seg.sideAPrice);
              const decFair = americanToDecimalLocal(seg.fairPriceA);
              if (decBook && decFair) {
                edgePct = Number((((1 / decFair) - (1 / decBook)) * 100).toFixed(2));
              }
            }
            out.segments.push({
              id: `sgo-seg:${eventId}:${segKey}`,
              eventId: `sgo:${eventId}`,
              eventName,
              domain: leagueDomain,
              league: leagueId,
              segment: seg.segment,
              marketType: seg.marketType,
              book: seg.book,
              bookLabel: BOOK_LABELS[seg.book],
              line: seg.line,
              sideALabel: seg.sideALabel,
              sideAPrice: seg.sideAPrice,
              sideBLabel: seg.sideBLabel,
              sideBPrice: seg.sideBPrice,
              fairPriceA: seg.fairPriceA,
              fairPriceB: seg.fairPriceB,
              edgePct,
              sourceProvider: 'SportsGameOdds v2',
              updatedAt: now,
            });
          }

          for (const [bkKey, pb] of propBuckets.entries()) {
            if (pb.overPrice == null && pb.underPrice == null) continue;
            let edgePct: number | null = null;
            if (pb.overPrice != null && pb.fairOverProb != null) {
              const dec = americanToDecimalLocal(pb.overPrice);
              if (dec) edgePct = Number(((pb.fairOverProb - 1 / dec) * 100).toFixed(2));
            }
            out.props.push({
              id: `sgo-prop:${eventId}:${bkKey}`,
              eventId: `sgo:${eventId}`,
              eventName,
              domain: leagueDomain,
              league: leagueId,
              playerId: pb.playerId,
              playerName: pb.playerName,
              team: pb.team,
              position: pb.position,
              injuryStatus: 'ACTIVE',
              marketType: pb.marketType,
              line: pb.line,
              overPrice: pb.overPrice,
              underPrice: pb.underPrice,
              fairOverProb: pb.fairOverProb,
              fairUnderProb: pb.fairUnderProb,
              edgePct,
              ladders: pb.ladders.sort((a, b) => a.threshold - b.threshold),
              seasonAvg: null,
              last5Avg: null,
              book: pb.book,
              sourceProvider: 'SportsGameOdds v2',
              updatedAt: now,
              sourceNote: `Live ${BOOK_LABELS[pb.book]} prop via SportsGameOdds v2`,
            });
          }

          // 4) Live Game State extraction if event is live
          const isLive = Boolean(ev.status?.live || (ev.status?.started && !ev.status?.ended));
          if (isLive) {
            const firstQuote = Array.from(bookMap.values())[0];
            const homeScore = parseLineNumber(ev.teams?.home?.score ?? ev.results?.game?.home?.points);
            const awayScore = parseLineNumber(ev.teams?.away?.score ?? ev.results?.game?.away?.points);
            const periodNum = parseLineNumber(ev.status?.period);
            out.liveStates.push({
              eventId: `sgo:${eventId}`,
              eventName,
              domain: leagueDomain,
              league: leagueId,
              state: 'in',
              period: periodNum,
              periodLabel: String(ev.status?.displayShort || ev.status?.displayLong || 'LIVE'),
              clock: ev.status?.clock ? String(ev.status.clock) : null,
              homeTeam,
              awayTeam,
              homeScore,
              awayScore,
              possessionTeamId: null,
              down: null,
              distance: null,
              yardLine: null,
              isRedZone: false,
              lastPlayText: null,
              lastPlayTs: null,
              oddsUpdatedAt: firstQuote?.updatedAt ?? now,
              oddsLatencyMs: null,
              liveTotal: firstQuote?.total?.point ?? null,
            });
          }
        }
      } catch (err) {
        lastErrorNote = redactSecrets(err instanceof Error ? err.message : String(err));
      }
    })
  );

  recordTelemetry(
    'sportsgameodds',
    telMeta,
    anySucceeded,
    Date.now() - started,
    anySucceeded
      ? `${out.events.length} events · ${out.segments.length} segments · ${out.props.length} props`
      : lastErrorNote || 'SportsGameOdds unavailable'
  );

  return setCached(cacheKey, out, 45_000);
}

// =============================================================================
// 2. ODDS-API.IO v3 ADAPTER (ODDS_API_IO_KEY || ODDS_API_KEY)
// /v3/events, /v3/odds/multi, /v3/value-bets, /v3/arbitrage-bets
// =============================================================================

const ODDS_API_IO_SPORT_MAP: Record<string, { sport: string; league?: string }> = {
  nfl: { sport: 'american-football', league: 'usa-nfl' },
  nba: { sport: 'basketball', league: 'usa-nba' },
  nhl: { sport: 'ice-hockey', league: 'usa-nhl' },
  mlb: { sport: 'baseball', league: 'usa-mlb' },
  ncaaf: { sport: 'american-football', league: 'usa-ncaa-regular-season' },
  ncaab: { sport: 'basketball', league: 'usa-ncaa-regular-season' },
};

const ODDS_API_IO_BOOKMAKERS = 'FanDuel,DraftKings,BetMGM,Caesars,Fanatics,Pinnacle';

export async function fetchOddsApiIoBundle(
  domain: string,
  recordTelemetry: ProviderTelemetryCallback
): Promise<OddsApiIoBundle> {
  const empty: OddsApiIoBundle = { events: [], valueBets: [], directArbs: [], props: [] };
  const { oddsApiIoKey } = getProviderKeys();
  const telMeta = {
    source: 'Odds-API.io v3',
    tier: 2,
    role: 'Cross-book odds, /v3/value-bets, /v3/arbitrage-bets & player props',
    ttlMs: 55_000,
    configured: Boolean(oddsApiIoKey),
  };

  if (!oddsApiIoKey) return empty;

  const backoffReason = isBackedOff('odds_api_io');
  if (backoffReason) {
    recordTelemetry('odds_api_io', telMeta, false, null, backoffReason);
    return empty;
  }

  const normalizedDomain = (domain || 'all').toLowerCase();
  const cacheKey = `odds_api_io:${normalizedDomain}`;
  const cached = getCached<OddsApiIoBundle>(cacheKey);
  if (cached) return cached;

  const started = Date.now();
  const out: OddsApiIoBundle = { events: [], valueBets: [], directArbs: [], props: [] };
  let anySucceeded = false;
  let lastErrorNote = '';
  const now = Date.now();

  const targetDomains =
    normalizedDomain === 'all' ? ['nfl', 'nba', 'nhl'] : [normalizedDomain];

  // Fetch value-bets & arbitrage-bets in parallel with event odds
  const [valBetsResult, arbsResult] = await Promise.all([
    // A) /v3/value-bets (FanDuel & DraftKings)
    (async () => {
      const collected: ProviderValueBet[] = [];
      for (const bm of ['FanDuel', 'DraftKings']) {
        try {
          const url = `https://api.odds-api.io/v3/value-bets?apiKey=${encodeURIComponent(
            oddsApiIoKey
          )}&bookmaker=${encodeURIComponent(bm)}&includeEventDetails=true`;
          const res = await fetch(url, {
            headers: { Accept: 'application/json', 'User-Agent': 'DaScient-QuantDesk/3.0' },
            signal: AbortSignal.timeout(6000),
          });
          if (res.status === 401 || res.status === 403) {
            setBackoff(
              'odds_api_io',
              300_000,
              `Auth rejected (HTTP ${res.status}) on api.odds-api.io; key may be scoped to The Odds API v4`
            );
            lastErrorNote = `HTTP ${res.status} auth rejected`;
            return collected;
          }
          if (!res.ok) {
            lastErrorNote = `value-bets HTTP ${res.status}`;
            continue;
          }
          anySucceeded = true;
          const payload = (await res.json()) as unknown;
          const rows: Record<string, any>[] = Array.isArray(payload)
            ? (payload as Record<string, any>[])
            : Array.isArray((payload as { data?: unknown[] })?.data)
              ? ((payload as { data: Record<string, any>[] }).data)
              : [];
          for (const row of rows.slice(0, 12)) {
            const evObj = row.event || row;
            const home = String(evObj.home || evObj.homeTeam || '').trim();
            const away = String(evObj.away || evObj.awayTeam || '').trim();
            const evName =
              home && away ? `${away} @ ${home}` : String(evObj.name || row.eventName || 'Market');
            const evIndex = Number(row.expectedValue ?? row.ev ?? 0);
            const edgePct = evIndex > 50 ? Number((evIndex - 100).toFixed(2)) : Number(evIndex.toFixed(2));
            if (!Number.isFinite(edgePct) || edgePct <= 0.2) continue;

            const rawOdds = parseOddsNumber(row.odds ?? row.bookmakerOdds ?? row.price);
            const dec = americanToDecimalLocal(rawOdds);
            if (rawOdds == null || !dec) continue;
            const bookImpliedProb = Number((1 / dec).toFixed(4));
            const fairProb = Math.min(0.99, Number((bookImpliedProb * (1 + edgePct / 100)).toFixed(4)));
            const fairOdds = probToAmericanOdds(fairProb);
            const bk = normalizeBookKey(String(row.bookmaker || bm)) || 'fanduel';
            const sportRaw = String(evObj.sport || row.sport || normalizedDomain).toLowerCase();
            const inferredDomain = sportRaw.includes('football')
              ? 'nfl'
              : sportRaw.includes('basket')
                ? 'nba'
                : sportRaw.includes('hockey')
                  ? 'nhl'
                  : sportRaw.includes('base')
                    ? 'mlb'
                    : normalizedDomain === 'all'
                      ? 'nfl'
                      : normalizedDomain;

            collected.push({
              id: `oio-vb:${String(row.id || `${evName}:${row.market}:${bm}`)}`,
              eventId: `oio:${String(row.eventId || evObj.id || evName)}`,
              eventName: evName,
              domain: inferredDomain,
              league: String(evObj.league || domainToDisplayLeague(inferredDomain)),
              market: String(row.market?.name || row.market || 'Main'),
              selection: String(row.betSide || row.selection || row.outcome || 'Side'),
              book: bk,
              bookLabel: BOOK_LABELS[bk],
              bookOdds: rawOdds,
              fairOdds,
              bookImpliedProb,
              fairProb,
              edgePct,
              expectedValueIndex: evIndex > 50 ? Number(evIndex.toFixed(2)) : Number((100 + edgePct).toFixed(2)),
              palpRisk: edgePct > 8.5,
              sourceProvider: 'Odds-API.io v3',
              updatedAt: now,
            });
          }
        } catch (err) {
          lastErrorNote = redactSecrets(err instanceof Error ? err.message : String(err));
        }
      }
      return collected;
    })(),

    // B) /v3/arbitrage-bets
    (async () => {
      const collected: ArbOpportunity[] = [];
      if (isBackedOff('odds_api_io')) return collected;
      try {
        const url = `https://api.odds-api.io/v3/arbitrage-bets?apiKey=${encodeURIComponent(
          oddsApiIoKey
        )}&bookmakers=${encodeURIComponent(ODDS_API_IO_BOOKMAKERS)}`;
        const res = await fetch(url, {
          headers: { Accept: 'application/json', 'User-Agent': 'DaScient-QuantDesk/3.0' },
          signal: AbortSignal.timeout(6000),
        });
        if (res.status === 401 || res.status === 403) {
          setBackoff(
            'odds_api_io',
            300_000,
            `Auth rejected (HTTP ${res.status}) on api.odds-api.io`
          );
          return collected;
        }
        if (!res.ok) return collected;
        anySucceeded = true;
        const payload = (await res.json()) as unknown;
        const rows: Record<string, any>[] = Array.isArray(payload)
          ? (payload as Record<string, any>[])
          : Array.isArray((payload as { data?: unknown[] })?.data)
            ? ((payload as { data: Record<string, any>[] }).data)
            : [];

        for (const row of rows.slice(0, 12)) {
          const legs: Record<string, any>[] = Array.isArray(row.legs)
            ? row.legs
            : Array.isArray(row.outcomes)
              ? row.outcomes
              : [];
          if (legs.length !== 2) continue;
          const bkA = normalizeBookKey(String(legs[0]?.bookmaker || ''));
          const bkB = normalizeBookKey(String(legs[1]?.bookmaker || ''));
          if (!bkA || !bkB || bkA === bkB) continue;
          const priceA = parseOddsNumber(legs[0]?.odds ?? legs[0]?.price);
          const priceB = parseOddsNumber(legs[1]?.odds ?? legs[1]?.price);
          const decA = americanToDecimalLocal(priceA);
          const decB = americanToDecimalLocal(priceB);
          if (priceA == null || priceB == null || !decA || !decB) continue;
          // Reject extreme alt-line / blowout / palp quotes worse than -500 or +500
          if (Math.abs(priceA) > 500 || Math.abs(priceB) > 500) continue;

          const impliedSum = 1 / decA + 1 / decB;
          if (impliedSum >= 0.996) continue;
          // Quarantine corrupt two-way moneyline pairs (+X / +X or impliedSum < 0.88)
          if ((priceA > 0 && priceB > 0 && priceA === priceB) || impliedSum < 0.88) continue;
          const roiPct = Number(((1 / impliedSum - 1) * 100).toFixed(2));
          const stakeA100 = Math.round(((1 / decA) / impliedSum) * 100);
          const stakeB100 = 100 - stakeA100;
          const expectedProfit100 = Number((Math.min(stakeA100 * decA, stakeB100 * decB) - 100).toFixed(2));
          const evObj = row.event || row;
          const home = String(evObj.home || '').trim();
          const away = String(evObj.away || '').trim();
          const eventName = home && away ? `${away} @ ${home}` : String(row.eventName || 'Cross-Book Arb');
          const mRaw = String(row.market?.name || row.market || 'moneyline').toLowerCase();
          const market: ArbOpportunity['market'] = mRaw.includes('spread') || mRaw.includes('handicap')
            ? 'spread'
            : mRaw.includes('total') || mRaw.includes('over')
              ? 'total'
              : 'moneyline';

          collected.push({
            id: `oio-arb:${String(row.id || `${eventName}:${bkA}:${bkB}`)}`,
            eventId: `oio:${String(row.eventId || evObj.id || eventName)}`,
            eventName,
            domain: normalizedDomain === 'all' ? 'nfl' : normalizedDomain,
            league: String(evObj.league || domainToDisplayLeague(normalizedDomain)),
            start: String(evObj.date || evObj.startsAt || ''),
            market,
            line: parseLineNumber(row.hdp ?? legs[0]?.hdp),
            sideALabel: String(legs[0]?.side || legs[0]?.name || 'Side A'),
            bookA: bkA,
            priceA,
            decimalA: Number(decA.toFixed(3)),
            sideBLabel: String(legs[1]?.side || legs[1]?.name || 'Side B'),
            bookB: bkB,
            priceB,
            decimalB: Number(decB.toFixed(3)),
            impliedSum: Number(impliedSum.toFixed(4)),
            roiPct,
            stakeA100,
            stakeB100,
            expectedProfit100,
            palpRisk: roiPct > 8.5,
            staleWarning: false,
            maxQuoteAgeMs: 0,
            updatedAt: now,
          });
        }
      } catch (err) {
        lastErrorNote = redactSecrets(err instanceof Error ? err.message : String(err));
      }
      return collected;
    })(),
  ]);

  out.valueBets = valBetsResult;
  out.directArbs = arbsResult;

  // C) /v3/events + /v3/odds/multi (only if not auth-backed-off)
  if (!isBackedOff('odds_api_io')) {
    await Promise.all(
      targetDomains.map(async (dom) => {
        const cfg = ODDS_API_IO_SPORT_MAP[dom];
        if (!cfg) return;
        try {
          const evUrl = `https://api.odds-api.io/v3/events?apiKey=${encodeURIComponent(
            oddsApiIoKey
          )}&sport=${encodeURIComponent(cfg.sport)}${
            cfg.league ? `&league=${encodeURIComponent(cfg.league)}` : ''
          }&status=pending&limit=10`;
          const evRes = await fetch(evUrl, {
            headers: { Accept: 'application/json', 'User-Agent': 'DaScient-QuantDesk/3.0' },
            signal: AbortSignal.timeout(5500),
          });
          if (evRes.status === 401 || evRes.status === 403) {
            setBackoff('odds_api_io', 300_000, `Auth rejected (HTTP ${evRes.status}) on api.odds-api.io`);
            return;
          }
          if (!evRes.ok) return;
          anySucceeded = true;
          const evJson = (await evRes.json()) as unknown;
          const evRows: Record<string, any>[] = Array.isArray(evJson)
            ? (evJson as Record<string, any>[])
            : Array.isArray((evJson as { data?: unknown[] })?.data)
              ? ((evJson as { data: Record<string, any>[] }).data)
              : [];

          const ids = evRows
            .map((e) => String(e.id || e.eventId || ''))
            .filter(Boolean)
            .slice(0, 10);
          if (ids.length === 0) return;

          const multiUrl = `https://api.odds-api.io/v3/odds/multi?apiKey=${encodeURIComponent(
            oddsApiIoKey
          )}&eventIds=${encodeURIComponent(ids.join(','))}&bookmakers=${encodeURIComponent(
            ODDS_API_IO_BOOKMAKERS
          )}`;
          const multiRes = await fetch(multiUrl, {
            headers: { Accept: 'application/json', 'User-Agent': 'DaScient-QuantDesk/3.0' },
            signal: AbortSignal.timeout(6500),
          });
          if (!multiRes.ok) return;
          const multiJson = (await multiRes.json()) as unknown;
          const multiRows: Record<string, any>[] = Array.isArray(multiJson)
            ? (multiJson as Record<string, any>[])
            : Array.isArray((multiJson as { data?: unknown[] })?.data)
              ? ((multiJson as { data: Record<string, any>[] }).data)
              : [];

          for (const ev of multiRows) {
            const homeTeam = String(ev.home || '').trim();
            const awayTeam = String(ev.away || '').trim();
            if (!homeTeam || !awayTeam) continue;
            const eventName = `${awayTeam} @ ${homeTeam}`;
            const eventId = `oio:${String(ev.id || eventName)}`;
            const bookmakersObj: Record<string, any[]> =
              ev.bookmakers && typeof ev.bookmakers === 'object' ? ev.bookmakers : {};
            const quotes: BookQuote[] = [];

            for (const [bmName, markets] of Object.entries(bookmakersObj)) {
              const bk = normalizeBookKey(bmName);
              if (!bk || !Array.isArray(markets)) continue;
              const q: BookQuote = {
                book: bk,
                providerLabel: `${BOOK_LABELS[bk]} (Odds-API.io)`,
                sourceProvider: 'Odds-API.io v3',
                updatedAt: now,
              };

              for (const m of markets) {
                const mName = String(m?.name || '').toLowerCase();
                const oddsArr: Record<string, any>[] = Array.isArray(m?.odds) ? m.odds : [];
                if (oddsArr.length === 0) continue;

                if (isMainFullGameMoneylineMarket(mName) && !q.moneyline) {
                  const first = oddsArr[0];
                  q.moneyline = {
                    homePrice: parseOddsNumber(first?.home),
                    awayPrice: parseOddsNumber(first?.away),
                  };
                } else if (isMainFullGameSpreadMarket(mName) && !q.spread) {
                  const main = oddsArr[0];
                  const hdp = parseLineNumber(main?.hdp);
                  if (hdp != null) {
                    q.spread = {
                      homePoint: hdp,
                      awayPoint: -hdp,
                      homePrice: parseOddsNumber(main?.home),
                      awayPrice: parseOddsNumber(main?.away),
                    };
                  }
                  if (oddsArr.length > 1) {
                    q.altSpreads = oddsArr
                      .slice(1, 6)
                      .map((alt): AltLineQuote | null => {
                        const pt = parseLineNumber(alt?.hdp);
                        if (pt == null) return null;
                        return {
                          point: pt,
                          sideAPrice: parseOddsNumber(alt?.home),
                          sideBPrice: parseOddsNumber(alt?.away),
                        };
                      })
                      .filter((x): x is AltLineQuote => x !== null);
                  }
                } else if (isMainFullGameTotalMarket(mName) && !q.total) {
                  const main = oddsArr[0];
                  const hdp = parseLineNumber(main?.hdp);
                  if (hdp != null) {
                    q.total = {
                      point: hdp,
                      overPrice: parseOddsNumber(main?.over),
                      underPrice: parseOddsNumber(main?.under),
                    };
                  }
                } else if (mName.includes('player')) {
                  const marketType = normalizePropMarketType(mName);
                  for (const row of oddsArr.slice(0, 12)) {
                    const label = String(row?.label || row?.player || '').trim();
                    const hdp = parseLineNumber(row?.hdp ?? row?.line);
                    const overPrice = parseOddsNumber(row?.over);
                    const underPrice = parseOddsNumber(row?.under);
                    if (!label || (overPrice == null && underPrice == null)) continue;
                    out.props.push({
                      id: `oio-prop:${eventId}:${bk}:${label}:${marketType}`,
                      eventId,
                      eventName,
                      domain: dom,
                      league: domainToDisplayLeague(dom),
                      playerId: label.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
                      playerName: label,
                      team: String(row?.team || `${awayTeam}/${homeTeam}`),
                      position: 'PLY',
                      injuryStatus: 'ACTIVE',
                      marketType,
                      line: hdp ?? 0.5,
                      overPrice,
                      underPrice,
                      ladders: [],
                      seasonAvg: null,
                      last5Avg: null,
                      book: bk,
                      sourceProvider: 'Odds-API.io v3',
                      updatedAt: now,
                      sourceNote: `Live ${BOOK_LABELS[bk]} player prop via Odds-API.io v3`,
                    });
                  }
                }
              }

              const sanitizedQ = sanitizeIngestedBookQuote(q, homeTeam, awayTeam);
              if (sanitizedQ.moneyline || sanitizedQ.spread || sanitizedQ.total) {
                quotes.push(sanitizedQ);
              }
            }

            if (quotes.length > 0) {
              out.events.push({
                eventId,
                eventName,
                homeTeam,
                awayTeam,
                domain: dom,
                league: domainToDisplayLeague(dom),
                start: String(ev.date || ''),
                quotes,
              });
            }
          }
        } catch (err) {
          lastErrorNote = redactSecrets(err instanceof Error ? err.message : String(err));
        }
      })
    );
  }

  recordTelemetry(
    'odds_api_io',
    telMeta,
    anySucceeded,
    Date.now() - started,
    anySucceeded
      ? `${out.events.length} events · ${out.valueBets.length} value bets · ${out.directArbs.length} arbs`
      : lastErrorNote || 'No Odds-API.io response'
  );

  return setCached(cacheKey, out, 55_000);
}

// =============================================================================
// 3. THE ODDS API v4 ADAPTER (ODDS_API_KEY) — Player Props & Championship Futures
// =============================================================================

const ODDS_V4_PROP_MARKETS: Record<string, { sportKey: string; markets: string }> = {
  nfl: {
    sportKey: 'americanfootball_nfl',
    markets: 'player_pass_yds,player_rush_yds,player_reception_yds,player_anytime_td',
  },
  nba: {
    sportKey: 'basketball_nba',
    markets: 'player_points,player_rebounds,player_assists,player_threes,player_points_rebounds_assists',
  },
  nhl: {
    sportKey: 'icehockey_nhl',
    markets: 'player_points,player_shots_on_goal',
  },
  mlb: {
    sportKey: 'baseball_mlb',
    markets: 'pitcher_strikeouts,batter_hits',
  },
};

export async function fetchTheOddsApiV4Props(
  domain: string,
  recordTelemetry: ProviderTelemetryCallback
): Promise<PlayerPropQuote[]> {
  const { oddsApiKey } = getProviderKeys();
  const telMeta = {
    source: 'The Odds API v4 (Props)',
    tier: 2,
    role: 'Event-level sportsbook player props (FanDuel, DraftKings, BetMGM)',
    ttlMs: 90_000,
    configured: Boolean(oddsApiKey),
  };

  if (!oddsApiKey) return [];
  const backoffReason = isBackedOff('the_odds_api_v4');
  if (backoffReason) {
    recordTelemetry('the_odds_api_v4_props', telMeta, false, null, backoffReason);
    return [];
  }

  const normalizedDomain = (domain || 'nfl').toLowerCase();
  const cfg = ODDS_V4_PROP_MARKETS[normalizedDomain] || ODDS_V4_PROP_MARKETS.nfl;
  const cacheKey = `odds_v4_props:${cfg.sportKey}`;
  const cached = getCached<PlayerPropQuote[]>(cacheKey);
  if (cached) return cached;

  const started = Date.now();
  const props: PlayerPropQuote[] = [];
  const now = Date.now();

  try {
    const evListUrl = `https://api.the-odds-api.com/v4/sports/${encodeURIComponent(
      cfg.sportKey
    )}/events?apiKey=${encodeURIComponent(oddsApiKey)}`;
    const evRes = await fetch(evListUrl, {
      headers: { Accept: 'application/json', 'User-Agent': 'DaScient-QuantDesk/3.0' },
      signal: AbortSignal.timeout(5500),
    });

    if (evRes.status === 401 || evRes.status === 403) {
      const msg = `Auth rejected (HTTP ${evRes.status}) on api.the-odds-api.com; key may be scoped to Odds-API.io`;
      setBackoff('the_odds_api_v4', 300_000, msg);
      recordTelemetry('the_odds_api_v4_props', telMeta, false, Date.now() - started, msg);
      return [];
    }
    if (!evRes.ok) {
      recordTelemetry('the_odds_api_v4_props', telMeta, false, Date.now() - started, `HTTP ${evRes.status}`);
      return [];
    }

    const evList = (await evRes.json()) as Array<{
      id: string;
      home_team: string;
      away_team: string;
    }>;

    // Fetch up to 3 upcoming events to stay mindful of Odds API v4 credit quotas
    const topEvents = Array.isArray(evList) ? evList.slice(0, 3) : [];
    await Promise.all(
      topEvents.map(async (ev) => {
        try {
          const propUrl = `https://api.the-odds-api.com/v4/sports/${encodeURIComponent(
            cfg.sportKey
          )}/events/${encodeURIComponent(ev.id)}/odds?apiKey=${encodeURIComponent(
            oddsApiKey
          )}&regions=us&markets=${encodeURIComponent(cfg.markets)}&oddsFormat=american`;
          const pRes = await fetch(propUrl, {
            headers: { Accept: 'application/json', 'User-Agent': 'DaScient-QuantDesk/3.0' },
            signal: AbortSignal.timeout(6000),
          });
          if (!pRes.ok) return;
          const pData = (await pRes.json()) as {
            bookmakers?: Array<{
              key: string;
              markets?: Array<{
                key: string;
                outcomes?: Array<{
                  name: string;
                  description?: string;
                  price: number;
                  point?: number;
                }>;
              }>;
            }>;
          };

          const eventName = `${ev.away_team} @ ${ev.home_team}`;
          const bucket = new Map<
            string,
            {
              playerName: string;
              marketType: string;
              book: BookKey;
              line: number;
              overPrice: number | null;
              underPrice: number | null;
            }
          >();

          for (const bm of pData.bookmakers || []) {
            const bk = normalizeBookKey(bm.key);
            if (!bk) continue;
            for (const mk of bm.markets || []) {
              const marketType = normalizePropMarketType(mk.key);
              for (const oc of mk.outcomes || []) {
                const playerName = String(oc.description || '').trim();
                if (!playerName) continue;
                const lineVal = typeof oc.point === 'number' ? oc.point : 0.5;
                const key = `${playerName}:${marketType}:${bk}:${lineVal}`;
                let row = bucket.get(key);
                if (!row) {
                  row = {
                    playerName,
                    marketType,
                    book: bk,
                    line: lineVal,
                    overPrice: null,
                    underPrice: null,
                  };
                  bucket.set(key, row);
                }
                const side = String(oc.name || '').toLowerCase();
                if (side === 'over' || side === 'yes') row.overPrice = Math.round(oc.price);
                if (side === 'under' || side === 'no') row.underPrice = Math.round(oc.price);
              }
            }
          }

          for (const [k, row] of bucket.entries()) {
            if (row.overPrice == null && row.underPrice == null) continue;
            props.push({
              id: `v4-prop:${ev.id}:${k}`,
              eventId: `oddsapi:${ev.id}`,
              eventName,
              domain: normalizedDomain,
              league: domainToDisplayLeague(normalizedDomain),
              playerId: row.playerName.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
              playerName: row.playerName,
              team: `${ev.away_team}/${ev.home_team}`,
              position: 'PLY',
              injuryStatus: 'ACTIVE',
              marketType: row.marketType,
              line: row.line,
              overPrice: row.overPrice,
              underPrice: row.underPrice,
              ladders: [],
              seasonAvg: null,
              last5Avg: null,
              book: row.book,
              sourceProvider: 'The Odds API v4',
              updatedAt: now,
              sourceNote: `Live ${BOOK_LABELS[row.book]} prop via The Odds API v4`,
            });
          }
        } catch {
          // Isolate per-event error
        }
      })
    );

    recordTelemetry(
      'the_odds_api_v4_props',
      telMeta,
      true,
      Date.now() - started,
      `${props.length} props across ${topEvents.length} events`
    );
    return setCached(cacheKey, props, 90_000);
  } catch (err) {
    recordTelemetry(
      'the_odds_api_v4_props',
      telMeta,
      false,
      Date.now() - started,
      redactSecrets(err instanceof Error ? err.message : String(err))
    );
    return [];
  }
}

const ODDS_V4_FUTURES_SPORTS: Array<{ sportKey: string; category: string; label: string }> = [
  { sportKey: 'americanfootball_nfl_super_bowl_winner', category: 'NFL Futures', label: 'Super Bowl' },
  { sportKey: 'basketball_nba_championship_winner', category: 'NBA Futures', label: 'NBA Championship' },
  { sportKey: 'icehockey_nhl_championship_winner', category: 'NHL Futures', label: 'Stanley Cup' },
  { sportKey: 'baseball_mlb_world_series_winner', category: 'MLB Futures', label: 'World Series' },
];

export async function fetchTheOddsApiV4Futures(
  recordTelemetry: ProviderTelemetryCallback
): Promise<SportsbookFutureQuote[]> {
  const { oddsApiKey } = getProviderKeys();
  const telMeta = {
    source: 'The Odds API v4 (Futures)',
    tier: 2,
    role: 'Live sportsbook championship futures for Polymarket/Kalshi arbitrage',
    ttlMs: 180_000,
    configured: Boolean(oddsApiKey),
  };

  if (!oddsApiKey) return [];
  const backoffReason = isBackedOff('the_odds_api_v4');
  if (backoffReason) {
    recordTelemetry('the_odds_api_v4_futures', telMeta, false, null, backoffReason);
    return [];
  }

  const cacheKey = 'odds_v4_futures:all';
  const cached = getCached<SportsbookFutureQuote[]>(cacheKey);
  if (cached) return cached;

  const started = Date.now();
  const results: SportsbookFutureQuote[] = [];
  const now = Date.now();
  let anySucceeded = false;

  await Promise.all(
    ODDS_V4_FUTURES_SPORTS.map(async (item) => {
      try {
        const url = `https://api.the-odds-api.com/v4/sports/${encodeURIComponent(
          item.sportKey
        )}/odds?apiKey=${encodeURIComponent(oddsApiKey)}&regions=us&markets=outrights&oddsFormat=american`;
        const res = await fetch(url, {
          headers: { Accept: 'application/json', 'User-Agent': 'DaScient-QuantDesk/3.0' },
          signal: AbortSignal.timeout(5500),
        });
        if (res.status === 401 || res.status === 403) {
          setBackoff('the_odds_api_v4', 300_000, `Auth rejected (HTTP ${res.status}) on api.the-odds-api.com`);
          return;
        }
        if (!res.ok) return;
        anySucceeded = true;
        const rows = (await res.json()) as Array<{
          sport_title?: string;
          bookmakers?: Array<{
            key: string;
            markets?: Array<{
              key: string;
              outcomes?: Array<{ name: string; price: number }>;
            }>;
          }>;
        }>;

        for (const ev of Array.isArray(rows) ? rows : []) {
          const bestByOutcome = new Map<string, { book: BookKey; price: number; dec: number }>();
          for (const bm of ev.bookmakers || []) {
            const bk = normalizeBookKey(bm.key);
            if (!bk) continue;
            for (const mk of bm.markets || []) {
              if (mk.key !== 'outrights') continue;
              for (const oc of mk.outcomes || []) {
                const dec = americanToDecimalLocal(oc.price);
                if (!dec) continue;
                const prev = bestByOutcome.get(oc.name);
                if (!prev || dec > prev.dec) {
                  bestByOutcome.set(oc.name, { book: bk, price: Math.round(oc.price), dec });
                }
              }
            }
          }

          for (const [outcomeName, best] of bestByOutcome.entries()) {
            results.push({
              eventTitle: `${item.label} Winner: ${outcomeName}`,
              outcomeName,
              sportKey: item.sportKey,
              category: item.category,
              book: best.book,
              americanOdds: best.price,
              impliedProb: Number((1 / best.dec).toFixed(4)),
              updatedAt: now,
            });
          }
        }
      } catch {
        // Isolate per-future error
      }
    })
  );

  recordTelemetry(
    'the_odds_api_v4_futures',
    telMeta,
    anySucceeded,
    Date.now() - started,
    anySucceeded ? `${results.length} championship outright quotes` : 'No futures outrights returned'
  );

  return setCached(cacheKey, results, 180_000);
}

// =============================================================================
// 4. GETODDS API v1 ADAPTER (GETODDS_API_KEY || GETODDS_KEY)
// /api/v1/odds (freshness-tagged) + /api/v1/sportsbook (FD/DK/PrizePicks/Underdog props)
// =============================================================================

const GETODDS_SPORT_MAP: Record<string, string[]> = {
  nfl: ['NFL'],
  nba: ['NBA'],
  nhl: ['NHL'],
  mlb: ['MLB'],
  ncaaf: ['NCAAF'],
  ncaab: ['NCAAB'],
  all: ['NFL', 'NBA', 'NHL'],
};

export async function fetchGetOddsBundle(
  domain: string,
  recordTelemetry: ProviderTelemetryCallback
): Promise<GetOddsBundle> {
  const empty: GetOddsBundle = { events: [], props: [], booksQueried: [] };
  const { getOddsKey } = getProviderKeys();
  const telMeta = {
    source: 'GetOdds API v1',
    tier: 2,
    role: 'Fresh sportsbook lines + FanDuel/DK/PrizePicks/Underdog props',
    ttlMs: 45_000,
    configured: Boolean(getOddsKey),
  };

  if (!getOddsKey) return empty;
  const backoffReason = isBackedOff('getodds');
  if (backoffReason) {
    recordTelemetry('getodds', telMeta, false, null, backoffReason);
    return empty;
  }

  const normalizedDomain = (domain || 'all').toLowerCase();
  const cacheKey = `getodds_bundle:${normalizedDomain}`;
  const cached = getCached<GetOddsBundle>(cacheKey);
  if (cached) return cached;

  const sports = GETODDS_SPORT_MAP[normalizedDomain] || GETODDS_SPORT_MAP.all;
  const started = Date.now();
  const out: GetOddsBundle = { events: [], props: [], booksQueried: [] };
  let anySucceeded = false;
  let lastErrorNote = '';
  const now = Date.now();

  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${getOddsKey}`,
    'X-API-Key': getOddsKey,
    'User-Agent': 'DaScient-QuantDesk/3.0',
  };

  // A) Fresh sportsbook odds (/api/v1/odds)
  await Promise.all(
    sports.map(async (sport) => {
      const dom = sport.toLowerCase();
      try {
        const url = `https://getoddsapi.com/api/v1/odds?sport=${encodeURIComponent(
          sport
        )}&fresh_only=true&limit=100`;
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(6000) });
        if (res.status === 401 || res.status === 403) {
          const bodyText = await res.text().catch(() => '');
          if (bodyText.includes('BOOKMAKER_NOT_SELECTED')) {
            lastErrorNote = 'GetOdds plan requires bookmaker selection';
          } else {
            const msg = `Auth rejected (HTTP ${res.status})`;
            setBackoff('getodds', 300_000, msg);
            lastErrorNote = msg;
          }
          return;
        }
        if (!res.ok) {
          lastErrorNote = `odds HTTP ${res.status}`;
          return;
        }
        anySucceeded = true;
        const json = (await res.json()) as {
          data?: Array<Record<string, any>>;
          meta?: { source?: string };
        };
        const rows = Array.isArray(json?.data) ? json.data : [];

        // Group rows by event_id
        const evGroups = new Map<
          string,
          {
            eventId: string;
            homeTeam: string;
            awayTeam: string;
            start: string;
            books: Map<BookKey, BookQuote>;
          }
        >();

        for (const r of rows) {
          if (r.stale === true) continue; // Honor GetOdds freshness gate
          const home = String(r.home || r.home_team || '').trim();
          const away = String(r.away || r.away_team || '').trim();
          const evId = String(r.event_id || `${away}@${home}`);
          if (!home || !away) continue;

          const bk =
            normalizeBookKey(String(r.bookmaker || r.sportsbook || json?.meta?.source || 'fanduel')) ||
            'fanduel';
          if (!out.booksQueried.includes(BOOK_LABELS[bk])) out.booksQueried.push(BOOK_LABELS[bk]);

          let grp = evGroups.get(evId);
          if (!grp) {
            grp = {
              eventId: `getodds:${evId}`,
              homeTeam: home,
              awayTeam: away,
              start: String(r.starts_at || ''),
              books: new Map(),
            };
            evGroups.set(evId, grp);
          }

          let bq = grp.books.get(bk);
          if (!bq) {
            const obsTs = r.observed_at ? Date.parse(String(r.observed_at)) : now;
            bq = {
              book: bk,
              providerLabel: `${BOOK_LABELS[bk]} (GetOdds)`,
              sourceProvider: 'GetOdds API v1',
              stale: Boolean(r.stale),
              ageSeconds: typeof r.age_seconds === 'number' ? r.age_seconds : null,
              updatedAt: Number.isFinite(obsTs) ? obsTs : now,
            };
            grp.books.set(bk, bq);
          }

          const price = parseOddsNumber(r.american ?? r.decimal ?? r.odds);
          if (price == null) continue;
          const mkt = String(r.market || '').trim().toLowerCase();
          const sideRaw = String(r.side || r.outcome || '').trim();
          const sideLow = sideRaw.toLowerCase();
          const line = parseLineNumber(r.line);

          // Resolve side strictly by canonical team name FIRST (descending-length + qualifier-safe),
          // only falling back to literal 'home'/'away' when the provider omits team names.
          const resolveSide = (): 'home' | 'away' | null => {
            const candidates: Array<{ tag: 'home' | 'away'; name: string; len: number }> = [
              { tag: 'home' as const, name: home, len: normalizeTeamName(home).length },
              { tag: 'away' as const, name: away, len: normalizeTeamName(away).length },
            ].sort((a, b) => b.len - a.len);
            let bestTag: 'home' | 'away' | null = null;
            let bestScore = 0;
            for (const c of candidates) {
              const sc = scoreTeamLabelMatch(sideRaw, c.name);
              if (sc > bestScore) {
                bestScore = sc;
                bestTag = c.tag;
              }
            }
            if (bestTag) return bestTag;
            if (sideLow === 'home') return 'home';
            if (sideLow === 'away') return 'away';
            return null;
          };

          if (isMainFullGameMoneylineMarket(mkt)) {
            const matchedSide = resolveSide();
            if (matchedSide) {
              bq.moneyline = bq.moneyline || { homePrice: null, awayPrice: null };
              if (matchedSide === 'home') bq.moneyline.homePrice = price;
              else bq.moneyline.awayPrice = price;
            }
          } else if (isMainFullGameSpreadMarket(mkt)) {
            const matchedSide = resolveSide();
            if (matchedSide) {
              bq.spread = bq.spread || {
                homePoint: null,
                awayPoint: null,
                homePrice: null,
                awayPrice: null,
              };
              if (matchedSide === 'home') {
                if (line != null) bq.spread.homePoint = line;
                bq.spread.homePrice = price;
              } else {
                if (line != null) bq.spread.awayPoint = line;
                bq.spread.awayPrice = price;
              }
            }
          } else if (isMainFullGameTotalMarket(mkt)) {
            bq.total = bq.total || { point: line, overPrice: null, underPrice: null };
            if (line != null) bq.total.point = line;
            if (sideLow === 'over' || sideLow.startsWith('over ')) bq.total.overPrice = price;
            else if (sideLow === 'under' || sideLow.startsWith('under ')) bq.total.underPrice = price;
          }
        }

        for (const grp of evGroups.values()) {
          const quotes = Array.from(grp.books.values())
            .map((q) => sanitizeIngestedBookQuote(q, grp.homeTeam, grp.awayTeam))
            .filter((q) => q.moneyline || q.spread || q.total);
          if (quotes.length > 0) {
            out.events.push({
              eventId: grp.eventId,
              eventName: `${grp.awayTeam} @ ${grp.homeTeam}`,
              homeTeam: grp.homeTeam,
              awayTeam: grp.awayTeam,
              domain: dom,
              league: sport,
              start: grp.start,
              quotes,
            });
          }
        }
      } catch (err) {
        lastErrorNote = redactSecrets(err instanceof Error ? err.message : String(err));
      }

      // B) Sportsbook & DFS Player Props (/api/v1/sportsbook)
      if (!isBackedOff('getodds')) {
        try {
          const propUrl = `https://getoddsapi.com/api/v1/sportsbook?sport=${encodeURIComponent(
            sport
          )}&bookmakers=fanduel,draftkings,prizepicks,underdog&limit=60`;
          const pRes = await fetch(propUrl, { headers, signal: AbortSignal.timeout(6000) });
          if (pRes.ok) {
            anySucceeded = true;
            const pJson = (await pRes.json()) as { data?: Array<Record<string, any>> } | Array<Record<string, any>>;
            const pRows = Array.isArray(pJson)
              ? pJson
              : Array.isArray(pJson?.data)
                ? pJson.data
                : [];
            for (const pr of pRows.slice(0, 60)) {
              const playerName = String(pr.player_name || pr.player || pr.participant || '').trim();
              if (!playerName) continue;
              const bk = normalizeBookKey(String(pr.bookmaker || pr.sportsbook || 'fanduel')) || 'fanduel';
              if (!out.booksQueried.includes(BOOK_LABELS[bk])) out.booksQueried.push(BOOK_LABELS[bk]);
              const lineVal = parseLineNumber(pr.line ?? pr.threshold ?? pr.point);
              if (lineVal == null) continue;
              const overPrice = parseOddsNumber(pr.over_odds ?? pr.over ?? pr.american ?? pr.odds);
              const underPrice = parseOddsNumber(pr.under_odds ?? pr.under);
              const marketType = normalizePropMarketType(String(pr.market || pr.stat_type || 'other'));
              const home = String(pr.home || pr.home_team || '').trim();
              const away = String(pr.away || pr.away_team || '').trim();

              out.props.push({
                id: `go-prop:${sport}:${bk}:${playerName}:${marketType}:${lineVal}`,
                eventId: `getodds:${String(pr.event_id || `${away}@${home}`)}`,
                eventName: home && away ? `${away} @ ${home}` : `${sport} Player Prop`,
                domain: dom,
                league: sport,
                playerId: playerName.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
                playerName,
                team: String(pr.team || (away && home ? `${away}/${home}` : sport)),
                position: String(pr.position || 'PLY'),
                injuryStatus: 'ACTIVE',
                marketType,
                line: lineVal,
                overPrice: overPrice ?? (bk === 'prizepicks' || bk === 'underdog' ? -119 : null),
                underPrice: underPrice ?? (bk === 'prizepicks' || bk === 'underdog' ? -119 : null),
                ladders: [],
                seasonAvg: null,
                last5Avg: null,
                book: bk,
                sourceProvider: 'GetOdds API v1',
                updatedAt: now,
                sourceNote: `Live ${BOOK_LABELS[bk]} prop via GetOdds API v1`,
              });
            }
          } else if (pRes.status === 403) {
            const txt = await pRes.text().catch(() => '');
            if (txt.includes('BOOKMAKER_NOT_SELECTED')) {
              lastErrorNote = 'GetOdds /sportsbook returned BOOKMAKER_NOT_SELECTED (plan bookmaker filter)';
            }
          }
        } catch {
          // Non-fatal; /odds may still have succeeded
        }
      }
    })
  );

  recordTelemetry(
    'getodds',
    telMeta,
    anySucceeded,
    Date.now() - started,
    anySucceeded
      ? `${out.events.length} events · ${out.props.length} props (${out.booksQueried.join(', ') || 'fresh'})`
      : lastErrorNote || 'GetOdds API unavailable'
  );

  return setCached(cacheKey, out, 45_000);
}

// =============================================================================
// 5. REALTIME SPORTS API v1 ADAPTER (REALTIME_SPORTS_KEY)
// Low-latency live events + official injuries & normalized player-availability
// =============================================================================

const REALTIME_LEAGUE_MAP: Record<string, Array<{ sport: string; league: string; domain: string }>> = {
  nfl: [{ sport: 'football', league: 'nfl', domain: 'nfl' }],
  nba: [{ sport: 'basketball', league: 'nba', domain: 'nba' }],
  nhl: [{ sport: 'hockey', league: 'nhl', domain: 'nhl' }],
  mlb: [{ sport: 'baseball', league: 'mlb', domain: 'mlb' }],
  ncaaf: [{ sport: 'football', league: 'college-football', domain: 'ncaaf' }],
  ncaab: [{ sport: 'basketball', league: 'mens-college-basketball', domain: 'ncaab' }],
  all: [
    { sport: 'football', league: 'nfl', domain: 'nfl' },
    { sport: 'basketball', league: 'nba', domain: 'nba' },
    { sport: 'hockey', league: 'nhl', domain: 'nhl' },
  ],
};

export async function fetchRealtimeLiveGames(
  domain: string,
  recordTelemetry: ProviderTelemetryCallback
): Promise<LiveGameState[]> {
  const { realtimeSportsKey } = getProviderKeys();
  const telMeta = {
    source: 'Realtime Sports API v1',
    tier: 4,
    role: 'Low-latency live scores/clock & official injury/availability feeds',
    ttlMs: 15_000,
    configured: Boolean(realtimeSportsKey),
  };

  if (!realtimeSportsKey) return [];
  const backoffReason = isBackedOff('realtime_sports');
  if (backoffReason) {
    recordTelemetry('realtime_sports', telMeta, false, null, backoffReason);
    return [];
  }

  const normalizedDomain = (domain || 'all').toLowerCase();
  const cacheKey = `rt_live:${normalizedDomain}`;
  const cached = getCached<LiveGameState[]>(cacheKey);
  if (cached) return cached;

  const targets = REALTIME_LEAGUE_MAP[normalizedDomain] || REALTIME_LEAGUE_MAP.all;
  const started = Date.now();
  const games: LiveGameState[] = [];
  let anySucceeded = false;
  let lastErrorNote = '';
  const now = Date.now();

  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${realtimeSportsKey}`,
    'X-API-Key': realtimeSportsKey,
    'User-Agent': 'DaScient-QuantDesk/3.0',
  };

  await Promise.all(
    targets.map(async (t) => {
      try {
        const url = `https://www.realtimesportsapi.com/api/v1/sports/${encodeURIComponent(
          t.sport
        )}/leagues/${encodeURIComponent(t.league)}/events/live`;
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(5500) });
        if (res.status === 401 || res.status === 403) {
          const msg = `Auth rejected (HTTP ${res.status})`;
          setBackoff('realtime_sports', 300_000, msg);
          lastErrorNote = msg;
          return;
        }
        if (!res.ok) {
          lastErrorNote = `live HTTP ${res.status}`;
          return;
        }
        anySucceeded = true;
        const json = (await res.json()) as { data?: unknown[]; events?: unknown[] } | unknown[];
        const rows: Record<string, any>[] = Array.isArray(json)
          ? (json as Record<string, any>[])
          : Array.isArray((json as { data?: unknown[] })?.data)
            ? ((json as { data: Record<string, any>[] }).data)
            : Array.isArray((json as { events?: unknown[] })?.events)
              ? ((json as { events: Record<string, any>[] }).events)
              : [];

        for (const ev of rows) {
          const homeTeam = String(
            ev.homeTeam?.displayName || ev.homeTeam?.name || ev.home?.name || ''
          ).trim();
          const awayTeam = String(
            ev.awayTeam?.displayName || ev.awayTeam?.name || ev.away?.name || ''
          ).trim();
          if (!homeTeam || !awayTeam) continue;

          const lastPlayTsRaw = ev.lastPlay?.timestamp || ev.updatedAt || ev.status?.updatedAt;
          const lastPlayTs = lastPlayTsRaw ? Date.parse(String(lastPlayTsRaw)) : now;

          games.push({
            eventId: `rt:${String(ev.id || ev.eventId || `${awayTeam}@${homeTeam}`)}`,
            eventName: `${awayTeam} @ ${homeTeam}`,
            domain: t.domain,
            league: domainToDisplayLeague(t.domain),
            state: 'in',
            period: parseLineNumber(ev.period ?? ev.status?.period),
            periodLabel: String(
              ev.status?.shortDetail || ev.status?.detail || ev.clock || 'LIVE'
            ),
            clock: ev.clock ? String(ev.clock) : ev.status?.displayClock ? String(ev.status.displayClock) : null,
            homeTeam,
            awayTeam,
            homeScore: parseLineNumber(ev.homeScore ?? ev.homeTeam?.score ?? ev.home?.score),
            awayScore: parseLineNumber(ev.awayScore ?? ev.awayTeam?.score ?? ev.away?.score),
            possessionTeamId: ev.situation?.possession ? String(ev.situation.possession) : null,
            down: parseLineNumber(ev.situation?.down),
            distance: parseLineNumber(ev.situation?.distance),
            yardLine: parseLineNumber(ev.situation?.yardLine),
            downDistanceText: ev.situation?.downDistanceText ? String(ev.situation.downDistanceText) : null,
            isRedZone: Boolean(ev.situation?.isRedZone),
            lastPlayText: ev.lastPlay?.text ? String(ev.lastPlay.text) : null,
            lastPlayTs: Number.isFinite(lastPlayTs) ? lastPlayTs : now,
            oddsUpdatedAt: null,
            oddsLatencyMs: null,
          });
        }
      } catch (err) {
        lastErrorNote = redactSecrets(err instanceof Error ? err.message : String(err));
      }
    })
  );

  recordTelemetry(
    'realtime_sports',
    telMeta,
    anySucceeded,
    Date.now() - started,
    anySucceeded ? `${games.length} live games via Realtime Sports API` : lastErrorNote || 'Unavailable'
  );

  return setCached(cacheKey, games, 15_000);
}

export async function fetchRealtimeInjuriesAndAvailability(
  domain: string,
  recordTelemetry: ProviderTelemetryCallback
): Promise<OfficialPlayerAvailability[]> {
  const { realtimeSportsKey } = getProviderKeys();
  const telMeta = {
    source: 'Realtime Sports (Injuries)',
    tier: 4,
    role: 'Official league injury reports & normalized player availability',
    ttlMs: 120_000,
    configured: Boolean(realtimeSportsKey),
  };

  if (!realtimeSportsKey) return [];
  const backoffReason = isBackedOff('realtime_sports');
  if (backoffReason) {
    recordTelemetry('realtime_sports_injuries', telMeta, false, null, backoffReason);
    return [];
  }

  const normalizedDomain = (domain || 'all').toLowerCase();
  const cacheKey = `rt_injuries:${normalizedDomain}`;
  const cached = getCached<OfficialPlayerAvailability[]>(cacheKey);
  if (cached) return cached;

  const targets = REALTIME_LEAGUE_MAP[normalizedDomain] || REALTIME_LEAGUE_MAP.all;
  const started = Date.now();
  const list: OfficialPlayerAvailability[] = [];
  let anySucceeded = false;
  let lastErrorNote = '';
  const now = Date.now();

  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${realtimeSportsKey}`,
    'X-API-Key': realtimeSportsKey,
    'User-Agent': 'DaScient-QuantDesk/3.0',
  };

  await Promise.all(
    targets.map(async (t) => {
      // Try normalized /player-availability first, fall back to /injuries
      for (const endpoint of ['player-availability', 'injuries']) {
        try {
          const url = `https://www.realtimesportsapi.com/api/v1/sports/${encodeURIComponent(
            t.sport
          )}/leagues/${encodeURIComponent(t.league)}/${endpoint}`;
          const res = await fetch(url, { headers, signal: AbortSignal.timeout(6000) });
          if (res.status === 401 || res.status === 403) {
            setBackoff('realtime_sports', 300_000, `Auth rejected (HTTP ${res.status})`);
            lastErrorNote = `HTTP ${res.status}`;
            return;
          }
          if (!res.ok) continue;
          anySucceeded = true;
          const json = (await res.json()) as Record<string, any> | Array<Record<string, any>>;
          const items: Record<string, any>[] = Array.isArray(json)
            ? json
            : Array.isArray(json?.data)
              ? json.data
              : Array.isArray(json?.players)
                ? json.players
                : Array.isArray(json?.injuries)
                  ? json.injuries
                  : Array.isArray(json?.teams)
                    ? json.teams.flatMap((tm: any) =>
                        (Array.isArray(tm?.injuries) ? tm.injuries : []).map((inj: any) => ({
                          ...inj,
                          teamName: tm.displayName || tm.name || tm.abbreviation,
                        }))
                      )
                    : [];

          for (const item of items.slice(0, 80)) {
            const playerName = String(
              item.playerName ||
                item.player?.displayName ||
                item.player?.fullName ||
                item.athlete?.displayName ||
                item.name ||
                ''
            ).trim();
            if (!playerName) continue;
            const rawStatus = String(item.status || item.availability || item.designation || '').trim();
            if (!rawStatus) continue;
            const status = normalizeAvailabilityStatus(rawStatus);

            const team = String(
              item.teamName || item.team?.displayName || item.team?.name || item.team || ''
            ).trim();
            const injury = String(
              item.injury || item.details?.type || item.type || (status === 'AVAILABLE' ? 'Cleared / Healthy' : 'Undisclosed')
            ).trim();
            const detail = String(
              item.comment ||
                item.shortComment ||
                item.longComment ||
                item.details?.detail ||
                `${status}: ${injury}`
            )
              .trim()
              .slice(0, 180);
            const updRaw = item.updatedAt || item.date;
            const updTs = updRaw ? Date.parse(String(updRaw)) : now;

            list.push({
              playerId: String(item.playerId || item.player?.id || playerName.toLowerCase()),
              playerName,
              team: team || domainToDisplayLeague(t.domain),
              league: domainToDisplayLeague(t.domain),
              domain: t.domain,
              position: String(item.position || item.player?.position?.abbreviation || 'PLY'),
              status,
              injury,
              detail,
              updatedAt: Number.isFinite(updTs) ? updTs : now,
              sourceProvider: 'Realtime Sports API v1',
            });
          }

          if (items.length > 0) break; // No need to call /injuries if /player-availability populated
        } catch (err) {
          lastErrorNote = redactSecrets(err instanceof Error ? err.message : String(err));
        }
      }
    })
  );

  // Also consult official ESPN league injury sheets (NBA / NFL / NHL / MLB) as authoritative
  // source of truth so upgraded/cleared (Probable/Healthy) players immediately override stale tags.
  const espnInjuryEndpoints: Record<string, { url: string; league: string }> = {
    nba: { url: 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries', league: 'NBA' },
    nfl: { url: 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/injuries', league: 'NFL' },
    nhl: { url: 'https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/injuries', league: 'NHL' },
    mlb: { url: 'https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/injuries', league: 'MLB' },
  };
  await Promise.all(
    targets.map(async (t) => {
      const cfg = espnInjuryEndpoints[t.domain];
      if (!cfg) return;
      try {
        const res = await fetch(cfg.url, {
          headers: { Accept: 'application/json', 'User-Agent': 'DaScient-QuantDesk/3.0' },
          signal: AbortSignal.timeout(4500),
        });
        if (!res.ok) return;
        anySucceeded = true;
        const json = (await res.json()) as { injuries?: Array<Record<string, any>> };
        for (const teamBlock of Array.isArray(json?.injuries) ? json.injuries : []) {
          const teamName = String(teamBlock.displayName || teamBlock.team?.displayName || '').trim();
          for (const entry of Array.isArray(teamBlock.injuries) ? teamBlock.injuries : []) {
            const playerName = String(entry.athlete?.displayName || entry.athlete?.fullName || '').trim();
            if (!playerName) continue;
            const status = normalizeAvailabilityStatus(
              String(entry.status || entry.type?.description || '')
            );
            const updTs = entry.date ? Date.parse(String(entry.date)) : now;
            list.push({
              playerId: String(entry.athlete?.id || playerName.toLowerCase()),
              playerName,
              team: teamName || cfg.league,
              league: cfg.league,
              domain: t.domain,
              position: String(entry.athlete?.position?.abbreviation || 'PLY'),
              status,
              injury: String(entry.details?.type || entry.shortComment || 'League Report').trim(),
              detail: String(entry.longComment || entry.shortComment || `${status}`).trim().slice(0, 180),
              updatedAt: Number.isFinite(updTs) ? updTs : now,
              sourceProvider: `Official ${cfg.league} Injury Report (ESPN/League)`,
            });
          }
        }
      } catch {
        // Non-fatal fallback
      }
    })
  );

  // Deduplicate by normalized playerName + league, preferring the newest official timestamp
  const deduped = new Map<string, OfficialPlayerAvailability>();
  for (const row of list) {
    const k = `${row.league}:${row.playerName.toLowerCase()}`;
    const prev = deduped.get(k);
    if (!prev || row.updatedAt >= prev.updatedAt) {
      deduped.set(k, row);
    }
  }
  const finalRows = Array.from(deduped.values());

  recordTelemetry(
    'realtime_sports_injuries',
    telMeta,
    anySucceeded,
    Date.now() - started,
    anySucceeded ? `${finalRows.length} official injury/availability records` : lastErrorNote || 'Unavailable'
  );

  return setCached(cacheKey, finalRows, 120_000);
}

/**
 * Authoritative injury status resolver:
 * 1. Official league / CMS / Realtime Sports reports ALWAYS override lagging prop-feed or RSS tags.
 * 2. If official report upgrades a player to AVAILABLE/HEALTHY or PROBABLE, stale QUESTIONABLE/DTD tags expire immediately.
 * 3. Stale non-official tags older than maxStaleAgeMs (default 12h) expire back to ACTIVE.
 */
export function resolveAuthoritativeInjuryStatus(params: {
  playerName: string;
  officialInjuries: OfficialPlayerAvailability[];
  fallbackStatus?: string | null;
  fallbackDetail?: string | null;
  fallbackUpdatedAt?: number | null;
  nowMs?: number;
  maxFallbackAgeMs?: number;
}): {
  status: PlayerInjuryStatus;
  detail: string | null;
  authoritative: boolean;
} {
  const nowMs = params.nowMs ?? Date.now();
  const maxAge = params.maxFallbackAgeMs ?? 12 * 3600_000;
  const officialHit = crossReferenceInjuryStatus(params.playerName, params.officialInjuries);
  if (officialHit) {
    return {
      status: officialHit.status,
      detail: officialHit.detail,
      authoritative: true,
    };
  }
  if (params.fallbackStatus) {
    const isExpired =
      params.fallbackUpdatedAt != null &&
      Number.isFinite(params.fallbackUpdatedAt) &&
      nowMs - params.fallbackUpdatedAt > maxAge;
    if (!isExpired) {
      return {
        status: mapInjuryStatusToProp(params.fallbackStatus),
        detail: params.fallbackDetail ?? null,
        authoritative: false,
      };
    }
  }
  return { status: 'ACTIVE', detail: null, authoritative: false };
}

export function crossReferenceInjuryStatus(
  playerName: string,
  injuries: OfficialPlayerAvailability[]
): { status: PlayerInjuryStatus; detail: string | null } | null {
  const needle = playerName.toLowerCase().trim();
  if (!needle || injuries.length === 0) return null;
  const hit = injuries.find(
    (inj) =>
      inj.playerName.toLowerCase() === needle ||
      inj.playerName.toLowerCase().includes(needle) ||
      needle.includes(inj.playerName.toLowerCase())
  );
  if (!hit) return null;
  const mapped = mapInjuryStatusToProp(hit.status);
  return {
    status: mapped,
    detail:
      mapped === 'ACTIVE'
        ? `CLEARED / HEALTHY (${hit.sourceProvider})`
        : `${hit.status} (${hit.injury})${hit.detail ? ` — ${hit.detail}` : ''}`,
  };
}

// =============================================================================
// 6. PROPLINE API v1 ADAPTER (https://api.prop-line.com/v1)
// =============================================================================

export interface PropLineBundle {
  events: NormalizedEventQuoteBundle[];
  props: PlayerPropQuote[];
  booksQueried: string[];
}

const PROPLINE_SPORT_CONFIG: Record<string, { sportKey: string; markets: string }> = {
  nfl: {
    sportKey: 'americanfootball_nfl',
    markets: 'h2h,spreads,totals,player_pass_yds,player_rush_yds,player_reception_yds,player_receptions,player_anytime_td',
  },
  nba: {
    sportKey: 'basketball_nba',
    markets: 'h2h,spreads,totals,player_points,player_rebounds,player_assists,player_threes,player_points_rebounds_assists',
  },
  nhl: {
    sportKey: 'icehockey_nhl',
    markets: 'h2h,spreads,totals,player_points,player_shots_on_goal',
  },
  mlb: {
    sportKey: 'baseball_mlb',
    markets: 'h2h,spreads,totals,pitcher_strikeouts,batter_hits',
  },
  ncaaf: {
    sportKey: 'americanfootball_ncaaf',
    markets: 'h2h,spreads,totals',
  },
  ncaab: {
    sportKey: 'basketball_ncaab',
    markets: 'h2h,spreads,totals',
  },
  soccer: {
    sportKey: 'soccer_epl',
    markets: 'h2h,spreads,totals',
  },
  ufc: {
    sportKey: 'mma_mixed_martial_arts',
    markets: 'h2h',
  },
};

export async function fetchPropLineBundle(
  domain: string,
  recordTelemetry: ProviderTelemetryCallback
): Promise<PropLineBundle> {
  const empty: PropLineBundle = { events: [], props: [], booksQueried: [] };
  const { propLineKey } = getProviderKeys();
  const telMeta = {
    source: 'PropLine API v1 (Game Lines & Player Props)',
    tier: 1,
    role: 'Bulk h2h/spreads/totals + first-class player props & milestone ladders',
    ttlMs: 90_000,
    configured: Boolean(propLineKey),
  };

  if (!propLineKey) return empty;

  const backoff = isBackedOff('propline');
  if (backoff) {
    recordTelemetry('propline', telMeta, false, null, backoff);
    return empty;
  }

  const normalizedDomain = (domain || 'all').toLowerCase();
  const targetDomains =
    normalizedDomain === 'all'
      ? ['nfl', 'nba', 'nhl']
      : PROPLINE_SPORT_CONFIG[normalizedDomain]
        ? [normalizedDomain]
        : [];
  if (targetDomains.length === 0) return empty;

  const cacheKey = `propline:${targetDomains.join(',')}`;
  const cached = getCached<PropLineBundle>(cacheKey);
  if (cached) return cached;

  const started = Date.now();
  const eventsOut: NormalizedEventQuoteBundle[] = [];
  const propsOut: PlayerPropQuote[] = [];
  const booksQueriedSet = new Set<string>();
  let anySucceeded = false;
  let lastErrorNote = '';
  const now = Date.now();

  const headers = {
    Accept: 'application/json',
    'X-API-Key': propLineKey,
    'User-Agent': 'DaScient-QuantDesk/3.0',
  };

  await Promise.all(
    targetDomains.map(async (dom) => {
      const cfg = PROPLINE_SPORT_CONFIG[dom];
      if (!cfg) return;

      const marketAttempts =
        cfg.markets !== 'h2h,spreads,totals' ? [cfg.markets, 'h2h,spreads,totals'] : [cfg.markets];

      for (const marketList of marketAttempts) {
        try {
          const url = `https://api.prop-line.com/v1/sports/${encodeURIComponent(
            cfg.sportKey
          )}/odds?markets=${encodeURIComponent(marketList)}&oddsFormat=american&apiKey=${encodeURIComponent(
            propLineKey
          )}`;
          const res = await fetch(url, { headers, signal: AbortSignal.timeout(6500) });

          if (res.status === 401 || res.status === 403) {
            setBackoff('propline', 300_000, `Auth rejected (HTTP ${res.status})`);
            lastErrorNote = `HTTP ${res.status}`;
            return;
          }
          if (res.status === 429) {
            setBackoff('propline', 90_000, 'Rate limited (HTTP 429)');
            lastErrorNote = 'HTTP 429';
            return;
          }
          if ((res.status === 400 || res.status === 422) && marketList !== 'h2h,spreads,totals') {
            // Retry with core game lines if plan tier or sport rejects a specific prop market
            continue;
          }
          if (!res.ok) {
            lastErrorNote = `HTTP ${res.status}`;
            return;
          }

          anySucceeded = true;
          const json = (await res.json()) as Record<string, any> | Array<Record<string, any>>;
          const rawEvents: Record<string, any>[] = Array.isArray(json)
            ? json
            : Array.isArray(json?.data)
              ? json.data
              : Array.isArray(json?.events)
                ? json.events
                : [];

          for (const ev of rawEvents.slice(0, 30)) {
            const eventId = String(ev.id || ev.event_id || ev.eventId || '');
            const homeTeam = String(ev.home_team || ev.homeTeam || '').trim();
            const awayTeam = String(ev.away_team || ev.awayTeam || '').trim();
            if (!homeTeam || !awayTeam) continue;
            const start = String(ev.commence_time || ev.commenceTime || ev.start || '');
            const eventName = `${awayTeam} at ${homeTeam}`;
            const league = domainToDisplayLeague(dom);

            const bookmakers = Array.isArray(ev.bookmakers)
              ? (ev.bookmakers as Record<string, any>[])
              : [];
            const bookQuotes: BookQuote[] = [];

            // Group player props per player + market + book to build milestone ladders cleanly
            const propLadderMap = new Map<
              string,
              {
                playerName: string;
                marketType: string;
                book: BookKey;
                updatedAt: number;
                lines: Map<number, { over: number | null; under: number | null }>;
              }
            >();

            for (const bm of bookmakers) {
              const rawBookKey = String(bm.key || bm.title || bm.name || '');
              const book = normalizeBookKey(rawBookKey);
              if (!book) continue;
              booksQueriedSet.add(book);

              const updRaw = bm.last_update || bm.lastUpdate || bm.updated_at;
              const updatedAt = updRaw && Number.isFinite(Date.parse(String(updRaw)))
                ? Date.parse(String(updRaw))
                : now;

              const quote: BookQuote = {
                book,
                providerLabel: `${BOOK_LABELS[book]} (PropLine)`,
                sourceProvider: 'PropLine API v1',
                updatedAt,
              };

              const markets = Array.isArray(bm.markets) ? (bm.markets as Record<string, any>[]) : [];
              for (const mk of markets) {
                const mkKey = String(mk.key || mk.name || '').toLowerCase();
                const outcomes = Array.isArray(mk.outcomes)
                  ? (mk.outcomes as Record<string, any>[])
                  : [];

                if (mkKey === 'h2h') {
                  const matched = matchTwoWayOutcomes(outcomes, homeTeam, awayTeam, {
                    getLabel: (o) => String(o.name || ''),
                  });
                  if (matched) {
                    quote.moneyline = {
                      homePrice: parseOddsNumber(matched.home.price),
                      awayPrice: parseOddsNumber(matched.away.price),
                    };
                  }
                } else if (mkKey === 'spreads') {
                  const matched = matchTwoWayOutcomes(outcomes, homeTeam, awayTeam, {
                    getLabel: (o) => String(o.name || ''),
                  });
                  const hPt = parseLineNumber(matched?.home?.point);
                  const aPt = parseLineNumber(matched?.away?.point);
                  if (matched && hPt != null && aPt != null) {
                    quote.spread = {
                      homePoint: hPt,
                      awayPoint: aPt,
                      homePrice: parseOddsNumber(matched.home.price),
                      awayPrice: parseOddsNumber(matched.away.price),
                    };
                  }
                } else if (mkKey === 'totals') {
                  const o = outcomes.find((x) => String(x.name || '').toLowerCase() === 'over');
                  const u = outcomes.find((x) => String(x.name || '').toLowerCase() === 'under');
                  const pt = parseLineNumber(o?.point ?? u?.point);
                  if (o && u && pt != null) {
                    quote.total = {
                      point: pt,
                      overPrice: parseOddsNumber(o.price),
                      underPrice: parseOddsNumber(u.price),
                    };
                  }
                } else if (
                  mkKey.startsWith('player_') ||
                  mkKey.startsWith('pitcher_') ||
                  mkKey.startsWith('batter_')
                ) {
                  const marketType = normalizePropMarketType(mkKey);
                  for (const out of outcomes) {
                    const playerName = String(
                      out.description || out.player || out.participant || ''
                    ).trim();
                    if (!playerName) continue;
                    const sideRaw = String(out.name || '').toLowerCase();
                    const pointVal = parseLineNumber(out.point) ?? (marketType === 'anytime_td' ? 0.5 : null);
                    const priceVal = parseOddsNumber(out.price);
                    if (pointVal == null || priceVal == null) continue;

                    const groupKey = `${playerName.toLowerCase()}:${marketType}:${book}`;
                    let group = propLadderMap.get(groupKey);
                    if (!group) {
                      group = {
                        playerName,
                        marketType,
                        book,
                        updatedAt,
                        lines: new Map(),
                      };
                      propLadderMap.set(groupKey, group);
                    }
                    const slot = group.lines.get(pointVal) || { over: null, under: null };
                    if (sideRaw === 'under' || sideRaw === 'no') {
                      slot.under = priceVal;
                    } else {
                      slot.over = priceVal;
                    }
                    group.lines.set(pointVal, slot);
                  }
                }
              }

              const sanitizedQuote = sanitizeIngestedBookQuote(quote, homeTeam, awayTeam);
              if (sanitizedQuote.moneyline || sanitizedQuote.spread || sanitizedQuote.total) {
                bookQuotes.push(sanitizedQuote);
              }
            }

            if (bookQuotes.length > 0) {
              eventsOut.push({
                eventId: eventId || `pl:${dom}:${awayTeam}-${homeTeam}`,
                eventName,
                homeTeam,
                awayTeam,
                domain: dom,
                league,
                start,
                quotes: bookQuotes,
              });
            }

            // Convert grouped prop ladders into normalized PlayerPropQuote entries
            for (const grp of propLadderMap.values()) {
              const sortedLines = Array.from(grp.lines.entries()).sort((a, b) => a[0] - b[0]);
              // Primary line = first line with both Over & Under, else median line
              const primary =
                sortedLines.find(([, prices]) => prices.over != null && prices.under != null) ||
                sortedLines[Math.floor(sortedLines.length / 2)];
              if (!primary) continue;

              const [primaryLine, primaryPrices] = primary;
              const ladders: PropLadderRung[] =
                sortedLines.length > 1
                  ? sortedLines
                      .filter(([, p]) => p.over != null)
                      .map(([threshold, p]) => ({
                        threshold,
                        overPrice: p.over!,
                      }))
                  : [];

              propsOut.push({
                id: `pl-${eventId || dom}-${grp.playerName.toLowerCase().replace(/[^a-z0-9]/g, '')}-${grp.marketType}-${grp.book}`,
                eventId: eventId || `pl:${dom}`,
                eventName,
                domain: dom,
                league,
                playerId: grp.playerName.toLowerCase().replace(/[^a-z0-9]/g, '_'),
                playerName: grp.playerName,
                team: `${awayTeam} @ ${homeTeam}`,
                position: dom === 'nfl' ? 'SKILL' : dom === 'nba' ? 'G/F' : 'PLY',
                injuryStatus: 'ACTIVE',
                marketType: grp.marketType,
                line: primaryLine,
                overPrice: primaryPrices.over,
                underPrice: primaryPrices.under,
                ladders,
                seasonAvg: null,
                last5Avg: null,
                book: grp.book,
                sourceProvider: 'PropLine API v1',
                updatedAt: grp.updatedAt,
                sourceNote: `Live ${BOOK_LABELS[grp.book]} line via PropLine API v1${
                  ladders.length > 0 ? ` (${ladders.length} milestone rungs)` : ''
                }`,
              });
            }
          }

          break; // Succeeded for this domain
        } catch (err) {
          lastErrorNote = redactSecrets(err instanceof Error ? err.message : String(err));
        }
      }
    })
  );

  const bundle: PropLineBundle = {
    events: eventsOut,
    props: propsOut.slice(0, 120),
    booksQueried: Array.from(booksQueriedSet),
  };

  recordTelemetry(
    'propline',
    telMeta,
    anySucceeded,
    Date.now() - started,
    anySucceeded
      ? `${eventsOut.length} events · ${bundle.props.length} props across ${bundle.booksQueried.length} books`
      : lastErrorNote || 'Unavailable'
  );

  return setCached(cacheKey, bundle, 90_000);
}
