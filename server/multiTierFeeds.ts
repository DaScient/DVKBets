import type {
  ArbBoardResponse,
  ArbOpportunity,
  BookKey,
  BookQuote,
  CrossBookEventAnalysis,
  CrossVenueMarket,
  EvaluatedPlayerProp,
  FeedTelemetry,
  FuturesDivergenceResponse,
  GameSegmentEntry,
  LiveEventAnalysisResponse,
  LiveGameState,
  NewsCatalystAttribution,
  OfficialPlayerAvailability,
  PlayerInjuryStatus,
  PlayerPropQuote,
  PropsBoardResponse,
  ProviderValueBet,
  SegmentsBoardResponse,
  TelemetryComplianceResponse,
  TelemetryStatus,
  ValueBetsResponse,
} from '../src/types/sports.ts';
import type { PredictionItem } from '../src/types/prediction.ts';
import { fetchWorkerHealth, fetchWorkerPredictions } from './dvkWorkerClient.ts';
import { getGroundingCircuitState } from './groundingCircuit.ts';
import {
  americanToRawImplied,
  analyzeCrossBookEfficiency,
  analyzeCrossVenueFutures,
  analyzeLiveState,
  attributeNewsCatalysts,
  checkJurisdictionCompliance,
  evaluatePlayerProps,
  isCorruptTwoWayMoneyline,
  isVerifiedSharpBook,
  listAllJurisdictionRules,
  resolveEffectiveUserState,
} from './predictionsQuant.ts';
import { probToAmericanOdds } from '../src/lib/spec/oddsMath.ts';
import {
  checkMoneylineSpreadSignSanity,
  formatEventDateInTimeZone,
  isLiveInProgressEvent,
  isMainFullGameMoneylineMarket,
  isMainFullGameSpreadMarket,
  isMainFullGameTotalMarket,
  isPregameEvent,
  matchCanonicalEvent,
  matchTwoWayOutcomes,
  matchesSlateDateInTimeZone,
  normalizeEventLifecycleStatus,
  resolveDisplayLeague,
  teamsMatchStrict,
  tokenizeTeamName,
} from './teamMatching.ts';
import {
  crossReferenceInjuryStatus,
  fetchGetOddsBundle,
  fetchOddsApiIoBundle,
  fetchPropLineBundle,
  fetchRealtimeInjuriesAndAvailability,
  fetchRealtimeLiveGames,
  fetchSportsGameOddsBundle,
  fetchTheOddsApiV4Futures,
  fetchTheOddsApiV4Props,
  getPremiumDataTiersStatus,
  getProviderKeys,
  normalizePropMarketType,
  redactSecrets,
  resolveAuthoritativeInjuryStatus,
  type ProviderTelemetryCallback,
} from './providerAdapters.ts';

export { getPremiumDataTiersStatus };

/**
 * Resilient Multi-Tier Sports & Prediction-Market Ingestion Engine
 * - Per-host circuit breakers (closed -> degraded -> open with 60s cooldown)
 * - Strict AbortSignal.timeout() on every external fetch
 * - Tiered TTL caching: 10s live in-play, 60s props/segments, 90s arb boards, 300s futures/RSS
 * - Zero fabrication: missing optional API keys or blocked hosts return honest telemetry
 */

export const TIER_TTL_MS = {
  LIVE_INPLAY: 10_000,
  PROPS_SEGMENTS: 60_000,
  ARB_BOARD: 90_000,
  FUTURES_NEWS: 300_000,
} as const;

export const DESK_DISCLAIMER =
  'Live odds, play-by-play states, and prediction-market order books move rapidly; quoted prices are indicative. Verify live venue terms before execution.';

// ============================================================================
// CIRCUIT BREAKER & TIERED TTL CACHE INFRASTRUCTURE
// ============================================================================

interface CircuitRecord {
  source: string;
  key: string;
  tier: number;
  role: string;
  configured: boolean;
  calls: number;
  fails: number;
  consecutiveFails: number;
  lastLatencyMs: number | null;
  lastSuccessAt: number | null;
  openedUntil: number;
  note: string;
  ttlMs: number;
}

const circuits = new Map<string, CircuitRecord>();

function ensureCircuit(meta: {
  key: string;
  source: string;
  tier: number;
  role: string;
  configured: boolean;
  ttlMs: number;
  note?: string;
}): CircuitRecord {
  const existing = circuits.get(meta.key);
  if (existing) {
    existing.configured = meta.configured;
    if (!meta.configured && meta.note) existing.note = meta.note;
    return existing;
  }
  const rec: CircuitRecord = {
    source: meta.source,
    key: meta.key,
    tier: meta.tier,
    role: meta.role,
    configured: meta.configured,
    calls: 0,
    fails: 0,
    consecutiveFails: 0,
    lastLatencyMs: null,
    lastSuccessAt: null,
    openedUntil: 0,
    note: meta.note || (meta.configured ? 'Ready' : 'Optional API key not configured'),
    ttlMs: meta.ttlMs,
  };
  circuits.set(meta.key, rec);
  return rec;
}

interface CacheEntry<T> {
  value: T;
  storedAt: number;
  expiresAt: number;
}

const ttlCache = new Map<string, CacheEntry<unknown>>();

function getCached<T>(key: string): { hit: boolean; value: T | null; ageMs: number | null } {
  const entry = ttlCache.get(key);
  if (!entry) return { hit: false, value: null, ageMs: null };
  const now = Date.now();
  if (now < entry.expiresAt) {
    return { hit: true, value: entry.value as T, ageMs: now - entry.storedAt };
  }
  return { hit: false, value: entry.value as T, ageMs: now - entry.storedAt };
}

function setCached<T>(key: string, value: T, ttlMs: number): void {
  const now = Date.now();
  if (ttlCache.size > 250) {
    const firstKey = ttlCache.keys().next().value;
    if (firstKey) ttlCache.delete(firstKey);
  }
  ttlCache.set(key, { value, storedAt: now, expiresAt: now + ttlMs });
}

async function guardedFetchJson<T>(options: {
  circuitKey: string;
  source: string;
  tier: number;
  role: string;
  ttlMs: number;
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}): Promise<{ ok: boolean; data: T | null; statusCode: number | null; error?: string }> {
  const rec = ensureCircuit({
    key: options.circuitKey,
    source: options.source,
    tier: options.tier,
    role: options.role,
    configured: true,
    ttlMs: options.ttlMs,
  });

  const now = Date.now();
  if (rec.openedUntil > now) {
    return {
      ok: false,
      data: null,
      statusCode: null,
      error: `Circuit open (${Math.ceil((rec.openedUntil - now) / 1000)}s cooldown)`,
    };
  }

  rec.calls += 1;
  const started = Date.now();
  try {
    const res = await fetch(options.url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'DaScient-DVK-QuantDesk/2.0',
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? 6000),
    });

    rec.lastLatencyMs = Date.now() - started;

    if (!res.ok) {
      rec.fails += 1;
      rec.consecutiveFails += 1;
      rec.note = `HTTP ${res.status} (${res.statusText || 'upstream error'})`;
      if (res.status === 403 || res.status === 429 || rec.consecutiveFails >= 3) {
        rec.openedUntil = Date.now() + 60_000;
      }
      return { ok: false, data: null, statusCode: res.status, error: rec.note };
    }

    const data = (await res.json()) as T;
    rec.consecutiveFails = 0;
    rec.lastSuccessAt = Date.now();
    rec.openedUntil = 0;
    rec.note = 'Nominal';
    return { ok: true, data, statusCode: res.status };
  } catch (err) {
    rec.lastLatencyMs = Date.now() - started;
    rec.fails += 1;
    rec.consecutiveFails += 1;
    const msg = err instanceof Error ? err.message : 'fetch failed';
    rec.note = redactSecrets(msg).slice(0, 120);
    if (rec.consecutiveFails >= 3) {
      rec.openedUntil = Date.now() + 60_000;
    }
    return { ok: false, data: null, statusCode: null, error: rec.note };
  }
}

async function guardedFetchText(options: {
  circuitKey: string;
  source: string;
  tier: number;
  role: string;
  ttlMs: number;
  url: string;
  timeoutMs?: number;
}): Promise<{ ok: boolean; text: string | null; error?: string }> {
  const rec = ensureCircuit({
    key: options.circuitKey,
    source: options.source,
    tier: options.tier,
    role: options.role,
    configured: true,
    ttlMs: options.ttlMs,
  });

  const now = Date.now();
  if (rec.openedUntil > now) {
    return { ok: false, text: null, error: 'Circuit open' };
  }

  rec.calls += 1;
  const started = Date.now();
  try {
    const res = await fetch(options.url, {
      method: 'GET',
      headers: {
        Accept: 'application/rss+xml, application/xml, text/xml, */*',
        'User-Agent': 'DaScient-DVK-QuantDesk/2.0',
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? 5500),
    });
    rec.lastLatencyMs = Date.now() - started;
    if (!res.ok) {
      rec.fails += 1;
      rec.consecutiveFails += 1;
      rec.note = `HTTP ${res.status}`;
      if (res.status === 403 || res.status === 429 || rec.consecutiveFails >= 3) {
        rec.openedUntil = Date.now() + 60_000;
      }
      return { ok: false, text: null, error: rec.note };
    }
    const text = await res.text();
    rec.consecutiveFails = 0;
    rec.lastSuccessAt = Date.now();
    rec.openedUntil = 0;
    rec.note = 'Nominal';
    return { ok: true, text };
  } catch (err) {
    rec.lastLatencyMs = Date.now() - started;
    rec.fails += 1;
    rec.consecutiveFails += 1;
    rec.note = (err instanceof Error ? err.message : 'RSS fetch error').slice(0, 120);
    if (rec.consecutiveFails >= 3) rec.openedUntil = Date.now() + 60_000;
    return { ok: false, text: null, error: rec.note };
  }
}

const recordAdapterTelemetry: ProviderTelemetryCallback = (
  id,
  meta,
  ok,
  latencyMs,
  note
) => {
  const rec = ensureCircuit({
    key: id,
    source: meta.source,
    tier: meta.tier,
    role: meta.role,
    configured: meta.configured,
    ttlMs: meta.ttlMs,
  });
  rec.calls += 1;
  if (latencyMs != null) rec.lastLatencyMs = latencyMs;
  if (ok) {
    rec.consecutiveFails = 0;
    rec.lastSuccessAt = Date.now();
    rec.openedUntil = 0;
    rec.note = redactSecrets(note || 'Healthy');
  } else {
    rec.fails += 1;
    rec.consecutiveFails += 1;
    rec.note = redactSecrets(note || 'Request failed');
    if (rec.consecutiveFails >= 3) {
      rec.openedUntil = Date.now() + 60_000;
    }
  }
};

function registerOptionalKeyTelemetry(): void {
  const keys = getProviderKeys();
  const specs: Array<{
    configured: boolean;
    key: string;
    source: string;
    tier: number;
    role: string;
    ttlMs: number;
    missingNote: string;
  }> = [
    {
      configured: Boolean(keys.oddsApiKey),
      key: 'the_odds_api',
      source: 'The Odds API v4 (Multi-Book, Props & Futures)',
      tier: 1,
      role: 'FanDuel / DraftKings / Fanatics / BetMGM / Pinnacle + Championship Futures',
      ttlMs: TIER_TTL_MS.ARB_BOARD,
      missingNote: 'ODDS_API_KEY not set (using public ESPN + BetsWorker FanDuel + DK adapters)',
    },
    {
      configured: Boolean(keys.oddsApiIoKey),
      key: 'odds_api_io',
      source: 'Odds-API.io v3 (Arbs, Value Bets & Alt Lines)',
      tier: 2,
      role: 'Cross-book /v3/value-bets, /v3/arbitrage-bets, alt lines & player props',
      ttlMs: TIER_TTL_MS.ARB_BOARD,
      missingNote: 'ODDS_API_KEY / ODDS_API_IO_KEY not set (optional tier inactive)',
    },
    {
      configured: Boolean(keys.sportsGameOddsKey),
      key: 'sportsgameodds',
      source: 'SportsGameOdds v2 (Sharp FairOdds, Segments & Live)',
      tier: 2,
      role: 'Sharp fairOdds anchor, 1Q/1H/F5/OT segments, alt lines, live odds & props',
      ttlMs: TIER_TTL_MS.LIVE_INPLAY,
      missingNote: 'SPORTSGAMEODDS_KEY not set (falling back to ESPN live play-by-play)',
    },
    {
      configured: Boolean(keys.getOddsKey),
      key: 'getodds',
      source: 'GetOdds API v1 (Fresh Odds & DFS Props)',
      tier: 2,
      role: 'Fresh sportsbook odds + FanDuel/DK/PrizePicks/Underdog player props',
      ttlMs: TIER_TTL_MS.PROPS_SEGMENTS,
      missingNote: 'GETODDS_API_KEY not set (sportsbook/DFS prop pricing tier inactive)',
    },
    {
      configured: Boolean(keys.realtimeSportsKey),
      key: 'realtime_sports',
      source: 'Realtime Sports API v1 (Live PBP & Injuries)',
      tier: 2,
      role: 'Low-latency live scores/clock & official normalized player availability',
      ttlMs: TIER_TTL_MS.LIVE_INPLAY,
      missingNote: 'REALTIME_SPORTS_KEY not set (using ESPN public summary & injuries)',
    },
    {
      configured: Boolean(keys.propLineKey),
      key: 'propline',
      source: 'PropLine API v1 (Game Lines & Player Props)',
      tier: 1,
      role: 'Bulk h2h/spreads/totals + first-class player props & milestone ladders',
      ttlMs: TIER_TTL_MS.ARB_BOARD,
      missingNote: 'PROPLINE_KEY not set (PropLine bulk odds & props tier inactive)',
    },
    {
      configured: Boolean(
        process.env.PINNACLE_MIRROR_KEY?.trim() ||
          keys.sportsGameOddsKey ||
          keys.oddsApiKey ||
          keys.propLineKey
      ),
      key: 'pinnacle_mirror',
      source: 'Sharp Benchmark Anchor (Pinnacle / SGO Fair)',
      tier: 1,
      role: 'Sharp closing-line no-vig benchmark',
      ttlMs: TIER_TTL_MS.ARB_BOARD,
      missingNote: 'Using cross-book de-vig median as sharp proxy',
    },
  ];

  for (const s of specs) {
    ensureCircuit({
      key: s.key,
      source: s.source,
      tier: s.tier,
      role: s.role,
      configured: s.configured,
      ttlMs: s.ttlMs,
      note: s.configured ? 'Configured & active' : s.missingNote,
    });
  }
}

export function getFeedTelemetrySnapshot(): FeedTelemetry[] {
  registerOptionalKeyTelemetry();
  const now = Date.now();
  return Array.from(circuits.values()).map((rec) => {
    const isOpen = rec.openedUntil > now;
    let status: TelemetryStatus = 'healthy';
    if (isOpen) {
      status = 'open';
    } else if (!rec.configured || rec.consecutiveFails > 0) {
      status = 'degraded';
    }
    const ageMs = rec.lastSuccessAt != null ? now - rec.lastSuccessAt : null;
    const isStale = ageMs != null ? ageMs > rec.ttlMs * 2 : !rec.configured;
    return {
      source: rec.source,
      key: rec.key,
      tier: rec.tier,
      role: rec.role,
      status,
      configured: rec.configured,
      latencyMs: rec.lastLatencyMs,
      ageMs,
      isStale,
      ttlMs: rec.ttlMs,
      calls: rec.calls,
      fails: rec.fails,
      note: rec.note,
    };
  });
}

// ============================================================================
// ENTITY NORMALIZATION & MATCHING HELPERS
// ============================================================================

function normalizeTeamTokens(name: string): string[] {
  return tokenizeTeamName(name);
}

function teamNamesMatch(a: string, b: string): boolean {
  return teamsMatchStrict(a, b);
}

function matchesSlateDate(
  isoStart: string | null | undefined,
  slateDate: string | null | undefined,
  timeZone = 'America/New_York'
): boolean {
  return matchesSlateDateInTimeZone(isoStart, slateDate, timeZone);
}

function parseAmericanNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw !== 0) return Math.round(raw);
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/\u2212/g, '-').trim();
    if (/^even$/i.test(cleaned)) return 100;
    const n = Number(cleaned.replace(/[^0-9+-]/g, ''));
    if (Number.isFinite(n) && n !== 0 && Math.abs(n) >= 100) return Math.round(n);
  }
  return null;
}

// ============================================================================
// UPSTREAM ADAPTERS: ESPN SCOREBOARD, ESPN SUMMARY, DRAFTKINGS, THE ODDS API
// ============================================================================

const ESPN_PATHS: Record<string, { sport: string; league: string; oddsApiKey: string; dkGroup: number }> = {
  nfl: { sport: 'football', league: 'nfl', oddsApiKey: 'americanfootball_nfl', dkGroup: 88808 },
  nba: { sport: 'basketball', league: 'nba', oddsApiKey: 'basketball_nba', dkGroup: 42648 },
  nhl: { sport: 'hockey', league: 'nhl', oddsApiKey: 'icehockey_nhl', dkGroup: 42133 },
  mlb: { sport: 'baseball', league: 'mlb', oddsApiKey: 'baseball_mlb', dkGroup: 84240 },
  ncaaf: { sport: 'football', league: 'college-football', oddsApiKey: 'americanfootball_ncaaf', dkGroup: 87637 },
  ncaab: { sport: 'basketball', league: 'mens-college-basketball', oddsApiKey: 'basketball_ncaab', dkGroup: 92483 },
};

interface EspnScoreboardGame {
  id: string;
  name: string;
  date: string;
  domain: string;
  league: string;
  homeName: string;
  awayName: string;
  homeId: string;
  awayId: string;
  homeScore: number | null;
  awayScore: number | null;
  state: 'pre' | 'in' | 'post';
  period: number | null;
  periodLabel: string;
  clock: string | null;
  down: number | null;
  distance: number | null;
  yardLine: number | null;
  downDistanceText: string | null;
  isRedZone: boolean;
  possessionTeamId: string | null;
  lastPlayText: string | null;
  lastPlayTs: number | null;
  espnQuote: BookQuote | null;
  openTotal: number | null;
  neutralSite: boolean;
  venueName: string | null;
}

export function formatEspnVenueName(venueObj: Record<string, unknown> | null | undefined): string | null {
  if (!venueObj || typeof venueObj !== 'object') return null;
  const fullName = typeof venueObj.fullName === 'string' ? venueObj.fullName.trim() : '';
  const addr = (venueObj.address as Record<string, unknown>) || {};
  const city = typeof addr.city === 'string' ? addr.city.trim() : '';
  const state = typeof addr.state === 'string' ? addr.state.trim() : '';
  const parts = [fullName, city, state].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : null;
}

function parseEspnLineNum(v: unknown): number | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const cleaned = String(v).trim().replace(/^[ou]/i, '').replace(/^\+/, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function parseEspnDetailsSpread(
  details: unknown,
  homeName: string,
  awayName: string,
  homeAbbr?: string,
  awayAbbr?: string
): number | null {
  if (typeof details !== 'string' || !details.trim()) return null;
  const m = details.trim().match(/^([A-Za-z0-9.&'\-\s]{2,28})\s+([+-]?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const label = m[1].trim().toLowerCase();
  const val = Number(m[2]);
  if (!Number.isFinite(val)) return null;
  const matches = (name: string, abbr?: string) => {
    const cands = [abbr, name].filter(Boolean).map((s) => String(s).trim().toLowerCase());
    return cands.some((c) => c === label || (c.length >= 4 && (c.includes(label) || label.includes(c))));
  };
  const isHome = matches(homeName, homeAbbr);
  const isAway = matches(awayName, awayAbbr);
  if (isHome && !isAway) return val;
  if (isAway && !isHome) return -val;
  return null;
}

/**
 * Extracts a merged, sign-verified ESPN BookQuote across ALL entries in `comp.odds` or `pickcenter`,
 * ensuring spreads (`spreads`, `pointSpread`, `details`) and moneylines (`h2h`, `moneyline`, `homeTeamOdds`)
 * are NEVER silently dropped when `odds[0]` only carries `overUnder`.
 */
export function extractEspnBookQuoteFromOddsList(
  oddsArr: Array<Record<string, unknown>>,
  ctx: {
    homeName: string;
    awayName: string;
    homeAbbr?: string;
    awayAbbr?: string;
    nowMs: number;
  }
): { quote: BookQuote | null; openTotal: number | null; signMismatchReason: string | null } {
  const list = Array.isArray(oddsArr) ? oddsArr.filter((o) => o && typeof o === 'object') : [];
  if (list.length === 0) {
    return { quote: null, openTotal: null, signMismatchReason: null };
  }

  let providerName = 'ESPN BET';
  let homeMl: number | null = null;
  let awayMl: number | null = null;
  let rawHomeSpread: number | null = null;
  let rawAwaySpread: number | null = null;
  let spreadHomePrice: number | null = null;
  let spreadAwayPrice: number | null = null;
  let totalNum: number | null = null;
  let overPrice: number | null = null;
  let underPrice: number | null = null;
  let openSpreadVal: number | null = null;
  let openTotalVal: number | null = null;
  let openHomeMl: number | null = null;
  let openAwayMl: number | null = null;
  let verifiedTs: number | null = null;

  for (const o of list) {
    const prov = String((o.provider as Record<string, unknown>)?.name || '').trim();
    if (prov && providerName === 'ESPN BET') providerName = prov;

    const homeTeamOdds = (o.homeTeamOdds as Record<string, unknown>) || {};
    const awayTeamOdds = (o.awayTeamOdds as Record<string, unknown>) || {};
    const mlObj = (o.moneyline as Record<string, unknown>) || {};
    const mlHome = (mlObj.home as Record<string, unknown>) || {};
    const mlAway = (mlObj.away as Record<string, unknown>) || {};
    const psObj = (o.pointSpread as Record<string, unknown>) || {};
    const psHome = (psObj.home as Record<string, unknown>) || {};
    const psAway = (psObj.away as Record<string, unknown>) || {};
    const totObj = (o.total as Record<string, unknown>) || {};
    const totOver = (totObj.over as Record<string, unknown>) || {};
    const totUnder = (totObj.under as Record<string, unknown>) || {};

    if (homeMl == null) {
      homeMl = parseAmericanNumber(
        (mlHome.current as Record<string, unknown>)?.odds ??
          (mlHome.close as Record<string, unknown>)?.odds ??
          (mlHome.open as Record<string, unknown>)?.odds ??
          homeTeamOdds.moneyLine ??
          (homeTeamOdds.current as Record<string, unknown>)?.moneyLine
      );
    }
    if (awayMl == null) {
      awayMl = parseAmericanNumber(
        (mlAway.current as Record<string, unknown>)?.odds ??
          (mlAway.close as Record<string, unknown>)?.odds ??
          (mlAway.open as Record<string, unknown>)?.odds ??
          awayTeamOdds.moneyLine ??
          (awayTeamOdds.current as Record<string, unknown>)?.moneyLine
      );
    }

    const candAwaySpread = parseEspnLineNum(
      (psAway.current as Record<string, unknown>)?.line ??
        (psAway.close as Record<string, unknown>)?.line ??
        (psAway.open as Record<string, unknown>)?.line ??
        awayTeamOdds.spread
    );
    let candHomeSpread = parseEspnLineNum(
      (psHome.current as Record<string, unknown>)?.line ??
        (psHome.close as Record<string, unknown>)?.line ??
        (psHome.open as Record<string, unknown>)?.line ??
        o.spread ??
        homeTeamOdds.spread
    );
    if (candHomeSpread == null && candAwaySpread != null) {
      candHomeSpread = -candAwaySpread;
    }
    if (candHomeSpread == null && typeof o.details === 'string') {
      candHomeSpread = parseEspnDetailsSpread(
        o.details,
        ctx.homeName,
        ctx.awayName,
        ctx.homeAbbr,
        ctx.awayAbbr
      );
    }
    if (rawHomeSpread == null && candHomeSpread != null) {
      rawHomeSpread = candHomeSpread;
      rawAwaySpread = candAwaySpread != null ? candAwaySpread : -candHomeSpread;
    }

    if (spreadHomePrice == null) {
      spreadHomePrice = parseAmericanNumber(
        (psHome.current as Record<string, unknown>)?.odds ??
          (psHome.close as Record<string, unknown>)?.odds ??
          homeTeamOdds.spreadOdds
      );
    }
    if (spreadAwayPrice == null) {
      spreadAwayPrice = parseAmericanNumber(
        (psAway.current as Record<string, unknown>)?.odds ??
          (psAway.close as Record<string, unknown>)?.odds ??
          awayTeamOdds.spreadOdds
      );
    }

    if (totalNum == null) {
      totalNum = parseEspnLineNum(
        o.overUnder ??
          (totOver.current as Record<string, unknown>)?.line ??
          (totOver.close as Record<string, unknown>)?.line ??
          (totOver.open as Record<string, unknown>)?.line
      );
    }
    if (overPrice == null) {
      overPrice = parseAmericanNumber(
        (totOver.current as Record<string, unknown>)?.odds ??
          (totOver.close as Record<string, unknown>)?.odds ??
          o.overOdds
      );
    }
    if (underPrice == null) {
      underPrice = parseAmericanNumber(
        (totUnder.current as Record<string, unknown>)?.odds ??
          (totUnder.close as Record<string, unknown>)?.odds ??
          o.underOdds
      );
    }

    const openObj = (o.open as Record<string, unknown>) || null;
    if (openTotalVal == null) {
      openTotalVal = parseEspnLineNum(
        (openObj?.total as Record<string, unknown>)?.value ??
          (totOver.open as Record<string, unknown>)?.line
      );
    }
    if (openSpreadVal == null) {
      openSpreadVal = parseEspnLineNum(
        (openObj?.spread as Record<string, unknown>)?.value ??
          (psHome.open as Record<string, unknown>)?.line
      );
    }
    if (openHomeMl == null) {
      openHomeMl = parseAmericanNumber(
        (homeTeamOdds.open as Record<string, unknown>)?.moneyLine ??
          (mlHome.open as Record<string, unknown>)?.odds
      );
    }
    if (openAwayMl == null) {
      openAwayMl = parseAmericanNumber(
        (awayTeamOdds.open as Record<string, unknown>)?.moneyLine ??
          (mlAway.open as Record<string, unknown>)?.odds
      );
    }

    if (verifiedTs == null) {
      const rawOddsTs =
        typeof o.lastUpdated === 'string' || typeof o.lastUpdated === 'number'
          ? Date.parse(String(o.lastUpdated))
          : typeof o.updatedAt === 'string' || typeof o.updatedAt === 'number'
            ? Date.parse(String(o.updatedAt))
            : NaN;
      if (Number.isFinite(rawOddsTs) && rawOddsTs > 0) {
        verifiedTs = rawOddsTs;
      }
    }
  }

  const espnSignCheck = checkMoneylineSpreadSignSanity({
    homeMl,
    awayMl,
    homeSpread: rawHomeSpread,
    awaySpread: rawAwaySpread,
    homeTeam: ctx.homeName,
    awayTeam: ctx.awayName,
  });
  const verifiedSpreadNum = espnSignCheck.ok ? rawHomeSpread : null;
  const resolvedOpenTotal = openTotalVal ?? totalNum;
  const hasVerifiedTs = verifiedTs != null;

  const bookKey: BookKey = providerName.toLowerCase().includes('fanduel')
    ? 'fanduel'
    : providerName.toLowerCase().includes('draftkings')
      ? 'draftkings'
      : 'espn';

  const quote: BookQuote = {
    book: bookKey,
    providerLabel: providerName,
    moneyline:
      homeMl != null || awayMl != null
        ? {
            homePrice: homeMl,
            awayPrice: awayMl,
            marketType: 'full_game',
            period: 'full_game',
            participant: 'all',
          }
        : null,
    spread:
      verifiedSpreadNum != null
        ? {
            homePoint: verifiedSpreadNum,
            awayPoint: -verifiedSpreadNum,
            homePrice: spreadHomePrice ?? -110,
            awayPrice: spreadAwayPrice ?? -110,
            marketType: 'full_game',
            period: 'full_game',
            participant: 'all',
          }
        : null,
    total:
      totalNum != null
        ? {
            point: totalNum,
            overPrice: overPrice ?? -110,
            underPrice: underPrice ?? -110,
            marketType: 'full_game',
            period: 'full_game',
            participant: 'all',
          }
        : null,
    openLine: {
      spread: openSpreadVal,
      total: resolvedOpenTotal,
      homeMl: openHomeMl,
      awayMl: openAwayMl,
      recordedAt: ctx.nowMs - 3600_000,
    },
    updatedAt: hasVerifiedTs ? verifiedTs! : 0,
    timestampVerified: hasVerifiedTs,
  };

  return {
    quote,
    openTotal: resolvedOpenTotal,
    signMismatchReason: espnSignCheck.ok ? null : espnSignCheck.reason || 'SIGN_MISMATCH',
  };
}

async function fetchEspnScoreboard(domain: string, slateDate?: string | null): Promise<EspnScoreboardGame[]> {
  const cfg = ESPN_PATHS[domain];
  if (!cfg) return [];

  let dateParam = '';
  if (slateDate) {
    const md = slateDate.match(/(?:(\d{4})[-/])?(\d{1,2})[-/](\d{1,2})/);
    if (md) {
      const year = md[1] || String(new Date().getFullYear());
      const m = String(Number(md[2])).padStart(2, '0');
      const d = String(Number(md[3])).padStart(2, '0');
      dateParam = `?dates=${year}${m}${d}`;
    }
  }

  const cacheKey = `espn:sb:${domain}:${dateParam || 'live'}`;
  const cached = getCached<EspnScoreboardGame[]>(cacheKey);
  if (cached.hit && cached.value) return cached.value;

  const url = `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/scoreboard${dateParam}`;
  const res = await guardedFetchJson<{ events?: Array<Record<string, unknown>> }>({
    circuitKey: 'espn_scoreboard',
    source: 'ESPN Public Scoreboard & Situation',
    tier: 1,
    role: 'Live scores, down/distance, red zone, last play & ESPN odds',
    ttlMs: TIER_TTL_MS.LIVE_INPLAY,
    url,
    timeoutMs: 6000,
  });

  if (!res.ok || !Array.isArray(res.data?.events)) {
    return cached.value || [];
  }

  const now = Date.now();
  const parsed: EspnScoreboardGame[] = [];

  for (const ev of res.data.events) {
    const id = String(ev.id || '');
    const comp = Array.isArray(ev.competitions) ? (ev.competitions[0] as Record<string, unknown>) : null;
    if (!id || !comp) continue;

    const competitors = Array.isArray(comp.competitors) ? (comp.competitors as Array<Record<string, unknown>>) : [];
    const homeComp = competitors.find((c) => c.homeAway === 'home');
    const awayComp = competitors.find((c) => c.homeAway === 'away');
    if (!homeComp || !awayComp) continue;

    const homeTeam = (homeComp.team as Record<string, unknown>) || {};
    const awayTeam = (awayComp.team as Record<string, unknown>) || {};
    const homeName = String(homeTeam.displayName || homeTeam.name || 'Home');
    const awayName = String(awayTeam.displayName || awayTeam.name || 'Away');
    const homeAbbr = typeof homeTeam.abbreviation === 'string' ? homeTeam.abbreviation : undefined;
    const awayAbbr = typeof awayTeam.abbreviation === 'string' ? awayTeam.abbreviation : undefined;

    const statusObj = (comp.status as Record<string, unknown>) || (ev.status as Record<string, unknown>) || {};
    const statusType = (statusObj.type as Record<string, unknown>) || {};
    const rawState = String(statusType.state || 'pre');
    const state: 'pre' | 'in' | 'post' =
      rawState === 'in' ? 'in' : rawState === 'post' ? 'post' : 'pre';

    const situation = (comp.situation as Record<string, unknown>) || null;
    const lastPlay = (situation?.lastPlay as Record<string, unknown>) || null;
    const lastPlayWallclock =
      typeof lastPlay?.wallclock === 'string' ? Date.parse(lastPlay.wallclock) : null;

    const neutralSite = Boolean(comp.neutralSite);
    const venueName = formatEspnVenueName((comp.venue as Record<string, unknown>) || null);
    const oddsArr = Array.isArray(comp.odds) ? (comp.odds as Array<Record<string, unknown>>) : [];
    const extracted = extractEspnBookQuoteFromOddsList(oddsArr, {
      homeName,
      awayName,
      homeAbbr,
      awayAbbr,
      nowMs: now,
    });
    const espnQuote = extracted.quote ? { ...extracted.quote, book: 'espn' as BookKey } : null;
    const openTotal = extracted.openTotal;

    parsed.push({
      id,
      name: neutralSite ? `${awayName} vs ${homeName}` : String(ev.name || `${awayName} at ${homeName}`),
      date: String(ev.date || ''),
      domain,
      league: cfg.league.toUpperCase(),
      homeName,
      awayName,
      homeId: String(homeTeam.id || ''),
      awayId: String(awayTeam.id || ''),
      homeScore: homeComp.score != null && homeComp.score !== '' ? Number(homeComp.score) : null,
      awayScore: awayComp.score != null && awayComp.score !== '' ? Number(awayComp.score) : null,
      state,
      period: typeof statusObj.period === 'number' ? statusObj.period : null,
      periodLabel: String(statusType.shortDetail || statusType.detail || ''),
      clock: typeof statusObj.displayClock === 'string' ? statusObj.displayClock : null,
      down: typeof situation?.down === 'number' ? situation.down : null,
      distance: typeof situation?.distance === 'number' ? situation.distance : null,
      yardLine: typeof situation?.yardLine === 'number' ? situation.yardLine : null,
      downDistanceText:
        typeof situation?.shortDownDistanceText === 'string'
          ? situation.shortDownDistanceText
          : typeof situation?.downDistanceText === 'string'
            ? situation.downDistanceText
            : null,
      isRedZone: Boolean(situation?.isRedZone),
      possessionTeamId: situation?.possession != null ? String(situation.possession) : null,
      lastPlayText: typeof lastPlay?.text === 'string' ? lastPlay.text : null,
      lastPlayTs: Number.isFinite(lastPlayWallclock) ? lastPlayWallclock : null,
      espnQuote,
      openTotal,
      neutralSite,
      venueName,
    });
  }

  setCached(cacheKey, parsed, TIER_TTL_MS.LIVE_INPLAY);
  return parsed;
}

interface ExternalBookBoardRow {
  homeName: string;
  awayName: string;
  start: string;
  quotes: BookQuote[];
}

/**
 * DraftKings Public EventGroup Adapter (best-effort; trips circuit cleanly if 403/429 in cloud IP)
 */
async function fetchDraftKingsPublicQuotes(domain: string): Promise<ExternalBookBoardRow[]> {
  const cfg = ESPN_PATHS[domain];
  if (!cfg) return [];

  const cacheKey = `dk:public:${domain}`;
  const cached = getCached<ExternalBookBoardRow[]>(cacheKey);
  if (cached.hit && cached.value) return cached.value;

  const url = `https://sportsbook-nash.draftkings.com/api/sportscontent/dkusnj/v1/leagues/${cfg.dkGroup}`;
  const res = await guardedFetchJson<Record<string, unknown>>({
    circuitKey: 'draftkings_public',
    source: 'DraftKings Public Board (sportsbook-nash)',
    tier: 1,
    role: 'DraftKings live moneylines, spreads & totals',
    ttlMs: TIER_TTL_MS.ARB_BOARD,
    url,
    timeoutMs: 5500,
  });

  if (!res.ok || !res.data) {
    return [];
  }

  const now = Date.now();
  const events = Array.isArray(res.data.events) ? (res.data.events as Array<Record<string, unknown>>) : [];
  const markets = Array.isArray(res.data.markets) ? (res.data.markets as Array<Record<string, unknown>>) : [];
  const selections = Array.isArray(res.data.selections) ? (res.data.selections as Array<Record<string, unknown>>) : [];

  const selectionsByMarket = new Map<string, Array<Record<string, unknown>>>();
  for (const sel of selections) {
    const mid = String(sel.marketId || '');
    if (!mid) continue;
    const arr = selectionsByMarket.get(mid) || [];
    arr.push(sel);
    selectionsByMarket.set(mid, arr);
  }

  const rows: ExternalBookBoardRow[] = [];

  for (const ev of events) {
    const eid = String(ev.id || '');
    const participants = Array.isArray(ev.participants)
      ? (ev.participants as Array<Record<string, unknown>>)
      : [];
    // Zero positional binding: require explicit venueRole tags rather than assuming participants[0]/[1] order
    const homeP = participants.find((p) => String(p.venueRole || '').toLowerCase() === 'home');
    const awayP = participants.find((p) => String(p.venueRole || '').toLowerCase() === 'away');
    const homeName = String(homeP?.name || '');
    const awayName = String(awayP?.name || '');
    const homeId = homeP?.id != null ? String(homeP.id) : null;
    const awayId = awayP?.id != null ? String(awayP.id) : null;
    if (!homeName || !awayName) continue;

    const evMarkets = markets.filter((m) => String(m.eventId || '') === eid);
    const quote: BookQuote = {
      book: 'draftkings',
      providerLabel: 'DraftKings',
      updatedAt: now,
    };

    for (const m of evMarkets) {
      const mName = String(m.name || '').trim().toLowerCase();
      const sels = selectionsByMarket.get(String(m.id || '')) || [];
      if (sels.length < 2) continue;

      const getOdds = (sel: Record<string, unknown>) =>
        parseAmericanNumber((sel.displayOdds as Record<string, unknown>)?.american ?? sel.oddsAmerican);

      if (isMainFullGameMoneylineMarket(mName) && !quote.moneyline) {
        const matched = matchTwoWayOutcomes(sels, homeName, awayName, {
          getLabel: (s) => String(s.label || ''),
          getCanonicalId: (s) => (s.participantId != null ? String(s.participantId) : null),
          canonicalHomeId: homeId,
          canonicalAwayId: awayId,
        });
        if (matched) {
          quote.moneyline = { homePrice: getOdds(matched.home), awayPrice: getOdds(matched.away) };
        }
      } else if (isMainFullGameSpreadMarket(mName) && !quote.spread) {
        const matched = matchTwoWayOutcomes(sels, homeName, awayName, {
          getLabel: (s) => String(s.label || ''),
          getCanonicalId: (s) => (s.participantId != null ? String(s.participantId) : null),
          canonicalHomeId: homeId,
          canonicalAwayId: awayId,
        });
        if (
          matched &&
          typeof matched.home.points === 'number' &&
          typeof matched.away.points === 'number'
        ) {
          quote.spread = {
            homePoint: matched.home.points,
            awayPoint: matched.away.points,
            homePrice: getOdds(matched.home),
            awayPrice: getOdds(matched.away),
          };
        }
      } else if (isMainFullGameTotalMarket(mName) && !quote.total) {
        const oSel = sels.find((s) => String(s.label || '').toLowerCase().startsWith('over'));
        const uSel = sels.find((s) => String(s.label || '').toLowerCase().startsWith('under'));
        if (oSel && uSel && typeof oSel.points === 'number') {
          quote.total = {
            point: oSel.points,
            overPrice: getOdds(oSel),
            underPrice: getOdds(uSel),
          };
        }
      }
    }

    if (quote.moneyline || quote.spread || quote.total) {
      rows.push({
        homeName,
        awayName,
        start: String(ev.startEventDate || ''),
        quotes: [quote],
      });
    }
  }

  setCached(cacheKey, rows, TIER_TTL_MS.ARB_BOARD);
  return rows;
}

/**
 * The Odds API Multi-Book Adapter (FanDuel, DraftKings, Fanatics, BetMGM, Pinnacle)
 * Activates only when ODDS_API_KEY is configured in process.env.
 */
async function fetchTheOddsApiQuotes(domain: string): Promise<ExternalBookBoardRow[]> {
  const apiKey = process.env.ODDS_API_KEY?.trim();
  const cfg = ESPN_PATHS[domain];
  if (!apiKey || !cfg) {
    registerOptionalKeyTelemetry();
    return [];
  }

  const cacheKey = `oddsapi:v4:${domain}`;
  const cached = getCached<ExternalBookBoardRow[]>(cacheKey);
  if (cached.hit && cached.value) return cached.value;

  const url = `https://api.the-odds-api.com/v4/sports/${encodeURIComponent(cfg.oddsApiKey)}/odds/?apiKey=${encodeURIComponent(apiKey)}&regions=us,eu&markets=h2h,spreads,totals&oddsFormat=american&bookmakers=fanduel,draftkings,fanatics,betmgm,williamhill_us,pinnacle`;
  const res = await guardedFetchJson<Array<Record<string, unknown>>>({
    circuitKey: 'the_odds_api',
    source: 'The Odds API v4 (Multi-Book, Props & Futures)',
    tier: 1,
    role: 'FanDuel / DraftKings / Fanatics / BetMGM / Caesars / Pinnacle',
    ttlMs: TIER_TTL_MS.ARB_BOARD,
    url,
    timeoutMs: 6500,
  });

  if (!res.ok || !Array.isArray(res.data)) {
    return cached.value || [];
  }

  const bookMap: Record<string, BookKey> = {
    fanduel: 'fanduel',
    draftkings: 'draftkings',
    fanatics: 'fanatics',
    betmgm: 'betmgm',
    williamhill_us: 'caesars',
    caesars: 'caesars',
    pinnacle: 'pinnacle_mirror',
  };

  const rows: ExternalBookBoardRow[] = [];
  for (const ev of res.data) {
    const homeName = String(ev.home_team || '');
    const awayName = String(ev.away_team || '');
    const start = String(ev.commence_time || '');
    const bookmakers = Array.isArray(ev.bookmakers) ? (ev.bookmakers as Array<Record<string, unknown>>) : [];
    const quotes: BookQuote[] = [];

    for (const bm of bookmakers) {
      const bKey = bookMap[String(bm.key || '').toLowerCase()];
      if (!bKey) continue;
      const updatedAt = typeof bm.last_update === 'string' ? Date.parse(bm.last_update) || Date.now() : Date.now();
      const quote: BookQuote = {
        book: bKey,
        providerLabel: String(bm.title || bKey),
        updatedAt,
      };
      const mkts = Array.isArray(bm.markets) ? (bm.markets as Array<Record<string, unknown>>) : [];
      for (const mk of mkts) {
        const mkKey = String(mk.key || '');
        const outcomes = Array.isArray(mk.outcomes) ? (mk.outcomes as Array<Record<string, unknown>>) : [];
        if (mkKey === 'h2h') {
          const matched = matchTwoWayOutcomes(outcomes, homeName, awayName, {
            getLabel: (o) => String(o.name || ''),
          });
          const d = outcomes.find((o) => String(o.name || '').toLowerCase() === 'draw');
          if (matched) {
            quote.moneyline = {
              homePrice: parseAmericanNumber(matched.home.price),
              awayPrice: parseAmericanNumber(matched.away.price),
              ...(d ? { drawPrice: parseAmericanNumber(d.price) } : {}),
            };
          }
        } else if (mkKey === 'spreads') {
          const matched = matchTwoWayOutcomes(outcomes, homeName, awayName, {
            getLabel: (o) => String(o.name || ''),
          });
          if (
            matched &&
            typeof matched.home.point === 'number' &&
            typeof matched.away.point === 'number'
          ) {
            quote.spread = {
              homePoint: matched.home.point,
              awayPoint: matched.away.point,
              homePrice: parseAmericanNumber(matched.home.price),
              awayPrice: parseAmericanNumber(matched.away.price),
            };
          }
        } else if (mkKey === 'totals') {
          const o = outcomes.find((x) => String(x.name).toLowerCase() === 'over');
          const u = outcomes.find((x) => String(x.name).toLowerCase() === 'under');
          if (o && u && typeof o.point === 'number') {
            quote.total = {
              point: o.point,
              overPrice: parseAmericanNumber(o.price),
              underPrice: parseAmericanNumber(u.price),
            };
          }
        }
      }
      quotes.push(quote);
    }

    if (quotes.length > 0) {
      rows.push({ homeName, awayName, start, quotes });
    }
  }

  setCached(cacheKey, rows, TIER_TTL_MS.ARB_BOARD);
  return rows;
}

// ============================================================================
// PUBLIC API HANDLER FUNCTIONS FOR SERVER.TS & CHATBOT AGENT
// ============================================================================

function bookQuoteFromPredictionItem(item: PredictionItem): BookQuote | null {
  const odds = item.odds;
  if (!odds) return null;
  const srcLower = String(odds.source || odds.provider || '').toLowerCase();
  const book: BookKey = srcLower.includes('fanduel')
    ? 'fanduel'
    : srcLower.includes('draftkings')
      ? 'draftkings'
      : srcLower.includes('fanatics')
        ? 'fanatics'
        : srcLower.includes('betmgm')
          ? 'betmgm'
          : 'espn';

  const updatedAt = item.prediction?.updated || Date.parse(item.updated) || Date.now();
  return {
    book,
    providerLabel: odds.provider || book,
    moneyline:
      odds.homeMl != null || odds.awayMl != null
        ? { homePrice: odds.homeMl ?? null, awayPrice: odds.awayMl ?? null }
        : null,
    spread:
      odds.spread != null
        ? {
            homePoint: odds.spread,
            awayPoint: -odds.spread,
            homePrice: odds.spreadHomePrice ?? -110,
            awayPrice: odds.spreadAwayPrice ?? -110,
          }
        : null,
    total:
      odds.total != null
        ? {
            point: odds.total,
            overPrice: odds.overPrice ?? -110,
            underPrice: odds.underPrice ?? -110,
          }
        : null,
    updatedAt,
  };
}

/**
 * 1. Cross-Book Arbitrage, Middles & Sharp Efficiency Board (`GET /api/arb`)
 */
export async function buildArbBoard(options: {
  domain?: string;
  slateDate?: string | null;
  books?: BookKey[];
  minRoi?: number;
  includeMiddles?: boolean;
  includeLive?: boolean;
  includeQuarantined?: boolean;
  timeZone?: string;
  nowMs?: number;
}): Promise<ArbBoardResponse> {
  registerOptionalKeyTelemetry();
  const domain = (options.domain || 'all').toLowerCase();
  const slateDate = options.slateDate || null;
  const includeLive = options.includeLive === true;
  const includeQuarantined = options.includeQuarantined === true;
  const timeZone = options.timeZone || 'America/New_York';
  const nowMs = options.nowMs ?? Date.now();
  const requestedBooks: BookKey[] =
    options.books && options.books.length > 0
      ? options.books
      : ['fanduel', 'draftkings', 'fanatics', 'espn'];
  const minRoi = options.minRoi ?? 0;

  const cacheKey = `arbBoard:${domain}:${slateDate || 'all'}:${requestedBooks.join(',')}:${minRoi}:${includeLive ? 'live' : 'pre'}:${includeQuarantined ? 'q' : 'clean'}:${timeZone}`;
  const cached = getCached<ArbBoardResponse>(cacheKey);
  if (cached.hit && cached.value) return cached.value;

  const targetDomains =
    domain === 'all' ? ['nfl', 'nba', 'nhl', 'ncaaf', 'ncaab'] : [domain];

  const [workerPreds, espnLists, dkLists, oddsApiLists, sgoBundle, oioBundle, getOddsBundle, propLineBundle] =
    await Promise.all([
      fetchWorkerPredictions({ domain, limit: 120 }).catch(() => ({ items: [] as PredictionItem[] })),
      Promise.all(targetDomains.map((d) => fetchEspnScoreboard(d, slateDate).catch(() => []))),
      Promise.all(targetDomains.map((d) => fetchDraftKingsPublicQuotes(d).catch(() => []))),
      Promise.all(targetDomains.map((d) => fetchTheOddsApiQuotes(d).catch(() => []))),
      fetchSportsGameOddsBundle(domain, recordAdapterTelemetry).catch(() => ({
        events: [],
        segments: [],
        props: [],
        liveStates: [],
      })),
      fetchOddsApiIoBundle(domain, recordAdapterTelemetry).catch(() => ({
        events: [],
        valueBets: [],
        directArbs: [],
        props: [],
      })),
      fetchGetOddsBundle(domain, recordAdapterTelemetry).catch(() => ({
        events: [],
        props: [],
        booksQueried: [],
      })),
      fetchPropLineBundle(domain, recordAdapterTelemetry).catch(() => ({
        events: [],
        props: [],
        booksQueried: [],
      })),
    ]);

  const workerItems = Array.isArray(workerPreds.items) ? workerPreds.items : [];
  const espnGames = espnLists.flat();
  const dkRows = dkLists.flat();
  const oddsApiRows = oddsApiLists.flat();

  // Normalize events keyed by matchup
  interface UnifiedMatchup {
    eventId: string;
    eventName: string;
    domain: string;
    league: string;
    start: string;
    status: 'scheduled' | 'in_progress' | 'final';
    homeName: string;
    awayName: string;
    homeTeamId?: string;
    awayTeamId?: string;
    neutralSite: boolean;
    venueName?: string | null;
    quotesByBook: Map<BookKey, BookQuote>;
  }

  const unified: UnifiedMatchup[] = [];

  const statusPriority = (s: 'scheduled' | 'in_progress' | 'final') =>
    s === 'final' ? 3 : s === 'in_progress' ? 2 : 1;

  const findOrAddMatchup = (m: {
    eventId: string;
    eventName: string;
    domain: string;
    league: string;
    start: string;
    status?: string | null;
    homeName: string;
    awayName: string;
    homeTeamId?: string;
    awayTeamId?: string;
    neutralSite?: boolean;
    venueName?: string | null;
  }): { slot: UnifiedMatchup; swapped: boolean } => {
    const normalizedStatus = normalizeEventLifecycleStatus(m.status, m.start, null, nowMs);
    for (const u of unified) {
      if (u.domain !== m.domain) continue;
      const match = matchCanonicalEvent(
        {
          homeTeam: u.homeName,
          awayTeam: u.awayName,
          homeTeamId: u.homeTeamId,
          awayTeamId: u.awayTeamId,
          start: u.start,
        },
        {
          homeTeam: m.homeName,
          awayTeam: m.awayName,
          homeTeamId: m.homeTeamId,
          awayTeamId: m.awayTeamId,
          start: m.start,
        }
      );
      if (match.matched) {
        if (statusPriority(normalizedStatus) > statusPriority(u.status)) {
          u.status = normalizedStatus;
        }
        if (!u.start && m.start) u.start = m.start;
        if (!u.homeTeamId && m.homeTeamId) u.homeTeamId = match.swapped ? m.awayTeamId : m.homeTeamId;
        if (!u.awayTeamId && m.awayTeamId) u.awayTeamId = match.swapped ? m.homeTeamId : m.awayTeamId;
        if (!u.venueName && m.venueName) u.venueName = m.venueName;
        if (m.neutralSite) {
          u.neutralSite = true;
          u.eventName = `${u.awayName} vs ${u.homeName}`;
        }
        return { slot: u, swapped: match.swapped };
      }
    }
    const created: UnifiedMatchup = {
      eventId: m.eventId,
      eventName: m.neutralSite ? `${m.awayName} vs ${m.homeName}` : m.eventName,
      domain: m.domain,
      league: resolveDisplayLeague(m.domain, m.league),
      start: m.start,
      status: normalizedStatus,
      homeName: m.homeName,
      awayName: m.awayName,
      homeTeamId: m.homeTeamId,
      awayTeamId: m.awayTeamId,
      neutralSite: Boolean(m.neutralSite),
      venueName: m.venueName ?? null,
      quotesByBook: new Map(),
    };
    unified.push(created);
    return { slot: created, swapped: false };
  };

  /** Flip home/away quote orientation when a provider reverses neutral-site home/away order */
  const orientQuote = (q: BookQuote, swapped: boolean, homeName: string, awayName: string): BookQuote => {
    const oriented: BookQuote = !swapped
      ? q
      : {
          ...q,
          moneyline: q.moneyline
            ? {
                ...q.moneyline,
                homePrice: q.moneyline.awayPrice,
                awayPrice: q.moneyline.homePrice,
                drawPrice: q.moneyline.drawPrice,
              }
            : null,
          spread: q.spread
            ? {
                ...q.spread,
                homePoint: q.spread.awayPoint,
                homePrice: q.spread.awayPrice,
                awayPoint: q.spread.homePoint,
                awayPrice: q.spread.homePrice,
              }
            : null,
          openLine: q.openLine
            ? {
                ...q.openLine,
                homeMl: q.openLine.awayMl ?? null,
                awayMl: q.openLine.homeMl ?? null,
                spread: q.openLine.spread != null ? -q.openLine.spread : null,
              }
            : q.openLine,
        };

    // Pre-calibration Moneyline-to-Spread Sign Sanity Check at ingestion
    if (oriented.spread && oriented.moneyline) {
      const signCheck = checkMoneylineSpreadSignSanity({
        homeMl: oriented.moneyline.homePrice,
        awayMl: oriented.moneyline.awayPrice,
        homeSpread: oriented.spread.homePoint,
        awaySpread: oriented.spread.awayPoint,
        homeTeam: homeName,
        awayTeam: awayName,
      });
      if (!signCheck.ok) {
        return { ...oriented, spread: null };
      }
    }
    return oriented;
  };

  for (const item of workerItems) {
    if (!item.home?.name || !item.away?.name) continue;
    if (item.domain === 'markets' || item.domain === 'world') continue;
    if (!matchesSlateDate(item.start, slateDate, timeZone)) continue;
    const itemVenueName =
      item.venueName ||
      (item.venue?.name
        ? [item.venue.name, item.venue.city].filter(Boolean).join(', ')
        : null);
    const { slot, swapped } = findOrAddMatchup({
      eventId: item.id,
      eventName: item.name,
      domain: item.domain,
      league: item.leagueName || item.domainLabel,
      start: item.start,
      status: item.status?.state || null,
      homeName: item.home.name,
      awayName: item.away.name,
      homeTeamId: item.home.id || undefined,
      awayTeamId: item.away.id || undefined,
      neutralSite: Boolean(item.neutralSite),
      venueName: itemVenueName,
    });
    const bq = bookQuoteFromPredictionItem(item);
    if (bq) slot.quotesByBook.set(bq.book, orientQuote(bq, swapped, slot.homeName, slot.awayName));
  }

  for (const g of espnGames) {
    if (!matchesSlateDate(g.date, slateDate, timeZone)) continue;
    const { slot, swapped } = findOrAddMatchup({
      eventId: g.id,
      eventName: g.name,
      domain: g.domain,
      league: g.league,
      start: g.date,
      status: g.state,
      homeName: g.homeName,
      awayName: g.awayName,
      homeTeamId: g.homeId || undefined,
      awayTeamId: g.awayId || undefined,
      neutralSite: g.neutralSite,
      venueName: g.venueName,
    });
    if (g.espnQuote && !slot.quotesByBook.has('espn')) {
      slot.quotesByBook.set('espn', orientQuote(g.espnQuote, swapped, slot.homeName, slot.awayName));
    }
  }

  // Merge DraftKings Public + The Odds API v4 using ±15m canonical matcher & neutral-site swap orientation
  for (const ext of [...dkRows, ...oddsApiRows]) {
    if (!matchesSlateDate(ext.start, slateDate, timeZone)) continue;
    for (const u of unified) {
      const m = matchCanonicalEvent(
        { homeTeam: u.homeName, awayTeam: u.awayName, start: u.start },
        { homeTeam: ext.homeName, awayTeam: ext.awayName, start: ext.start }
      );
      if (m.matched) {
        for (const q of ext.quotes) {
          u.quotesByBook.set(q.book, orientQuote(q, m.swapped, u.homeName, u.awayName));
        }
        break;
      }
    }
  }

  // Merge SportsGameOdds v2, Odds-API.io v3, GetOdds API v1, and PropLine API v1 events
  const premiumEvents = [
    ...sgoBundle.events,
    ...oioBundle.events,
    ...getOddsBundle.events,
    ...propLineBundle.events,
  ];
  for (const pev of premiumEvents) {
    if (pev.start && !matchesSlateDate(pev.start, slateDate, timeZone)) continue;
    const { slot, swapped } = findOrAddMatchup({
      eventId: pev.eventId,
      eventName: pev.eventName,
      domain: pev.domain,
      league: pev.league,
      start: pev.start || '',
      homeName: pev.homeTeam,
      awayName: pev.awayTeam,
    });
    for (const rawQ of pev.quotes) {
      const q = orientQuote(rawQ, swapped, slot.homeName, slot.awayName);
      const prev = slot.quotesByBook.get(q.book);
      if (!prev) {
        slot.quotesByBook.set(q.book, q);
      } else {
        const merged: BookQuote = {
          ...prev,
          ...(q.updatedAt >= prev.updatedAt ? q : {}),
          moneyline: q.moneyline || prev.moneyline,
          spread: q.spread || prev.spread,
          total: q.total || prev.total,
          altSpreads: q.altSpreads?.length ? q.altSpreads : prev.altSpreads,
          altTotals: q.altTotals?.length ? q.altTotals : prev.altTotals,
          segments: q.segments && Object.keys(q.segments).length > 0 ? { ...(prev.segments || {}), ...q.segments } : prev.segments,
          updatedAt: Math.max(prev.updatedAt, q.updatedAt),
        };
        slot.quotesByBook.set(q.book, merged);
      }
    }
  }

  // Track excluded non-pregame event names so provider direct arbs / value bets don't bypass the pre-game gate
  const excludedEventNames = new Set<string>();

  const booksRespondedSet = new Set<BookKey>();
  const eventBoards: CrossBookEventAnalysis[] = [];

  for (const u of unified) {
    // Default pre-game gate: exclude live/in-progress and finished fixtures unless includeLive is true
    if (!includeLive) {
      if (!isPregameEvent({ status: u.status, start: u.start, nowMs })) {
        excludedEventNames.add(u.eventName.toLowerCase());
        continue;
      }
    } else if (u.status === 'final') {
      excludedEventNames.add(u.eventName.toLowerCase());
      continue;
    }

    const isLive = isLiveInProgressEvent({ status: u.status, start: u.start, nowMs });
    const startLocal = formatEventDateInTimeZone(u.start, timeZone)?.fullLabel ?? null;
    const cleanLeague = resolveDisplayLeague(u.domain, u.league);

    const quotes = Array.from(u.quotesByBook.values());
    for (const q of quotes) booksRespondedSet.add(q.book);

    const filteredQuotes =
      requestedBooks.length > 0
        ? quotes.filter(
            (q) =>
              requestedBooks.includes(q.book) ||
              q.book === 'pinnacle_mirror' ||
              q.book === 'sgo_fair'
          )
        : quotes;

    // Preserve sgo_fair with its authentic book key ('sgo_fair') so predictionsQuant.ts uses it
    // as a verified sharp anchor while excluding synthetic sgo_fair from executable arbs/middles.
    const quotesForAnalysis = filteredQuotes.length > 0 ? filteredQuotes : quotes;

    // Fail-closed live freshness check: if an event is live and its quotes lack a verified
    // timestamp (or exceed live staleness threshold), suppress live +EV / arb alerts downstream.
    const liveHasFreshVerifiedQuotes = !isLive || quotesForAnalysis.some(
      (q) =>
        q.timestampVerified !== false &&
        Number.isFinite(q.updatedAt) &&
        q.updatedAt > 0 &&
        nowMs - q.updatedAt <= 90_000
    );

    const analysis = analyzeCrossBookEfficiency({
      eventId: u.eventId,
      eventName: u.eventName,
      domain: u.domain,
      league: cleanLeague,
      start: u.start,
      startLocal,
      status: u.status,
      isLive,
      neutralSite: u.neutralSite,
      homeName: u.homeName,
      awayName: u.awayName,
      quotes: quotesForAnalysis,
      nowMs,
    });
    // Fail-closed suppression of live arbs & +EV edges when live timestamps are missing/unverified
    if (isLive && !liveHasFreshVerifiedQuotes) {
      analysis.arbs = [];
      analysis.sharpEdges = [];
    }
    // Preserve full book quotes (including segments), venueName, and canonical team IDs in eventBoards
    analysis.books = quotes;
    if (u.venueName) analysis.venueName = u.venueName;
    if (u.homeTeamId) analysis.homeTeamId = u.homeTeamId;
    if (u.awayTeamId) analysis.awayTeamId = u.awayTeamId;
    eventBoards.push(analysis);
  }

  const booksResponded = Array.from(booksRespondedSet);
  const booksUnavailable: Array<{ book: BookKey; reason: string }> = [];
  const keys = getProviderKeys();

  for (const book of requestedBooks) {
    if (!booksRespondedSet.has(book)) {
      if (book === 'fanatics' || book === 'betmgm' || book === 'caesars') {
        booksUnavailable.push({
          book,
          reason:
            keys.oddsApiKey || keys.sportsGameOddsKey || keys.propLineKey
              ? `No active ${book} lines matched for this slate across configured multi-book feeds.`
              : `ODDS_API_KEY / SPORTSGAMEODDS_KEY / PROPLINE_KEY not configured for ${book}.`,
        });
      } else if (book === 'draftkings') {
        const dkCircuit = circuits.get('draftkings_public');
        booksUnavailable.push({
          book,
          reason: dkCircuit?.note
            ? `DraftKings public feed note: ${dkCircuit.note}`
            : 'No matching DraftKings lines returned for this slate.',
        });
      } else if (book === 'pinnacle_mirror') {
        booksUnavailable.push({
          book,
          reason:
            keys.oddsApiKey || keys.sportsGameOddsKey || keys.propLineKey
              ? 'No Pinnacle/SGO Fair sharp quotes returned for this slate.'
              : 'Sharp benchmark key not configured.',
        });
      } else {
        booksUnavailable.push({
          book,
          reason: `No active ${book} lines returned for the requested domain/date.`,
        });
      }
    }
  }

  // Merge computed arbs + Odds-API.io direct verified arbs (deduped, pre-game gated, corrupt quarantined)
  const arbMap = new Map<string, ArbOpportunity>();
  const quarantinedArbs: ArbOpportunity[] = eventBoards.flatMap((b) => b.quarantinedArbs || []);
  const quarantinedQuotesCount = eventBoards.reduce(
    (sum, b) => sum + (b.quarantinedQuotes?.length || 0),
    0
  );

  for (const a of [...eventBoards.flatMap((b) => b.arbs), ...oioBundle.directArbs]) {
    if (!includeLive) {
      if (excludedEventNames.has(a.eventName.toLowerCase())) continue;
      if (a.start && !isPregameEvent({ status: a.status, start: a.start, nowMs })) continue;
    }
    if (a.market === 'moneyline') {
      const corrupt = isCorruptTwoWayMoneyline(a.priceA, a.priceB);
      if (corrupt.corrupt) {
        quarantinedArbs.push({ ...a, quarantined: true, quarantineReason: corrupt.reason });
        continue;
      }
    }
    if (a.roiPct < minRoi) continue;
    const dedupeKey = `${a.eventName.toLowerCase()}:${a.market}:${a.line ?? 'ml'}:${a.bookA}:${a.bookB}`;
    if (!arbMap.has(dedupeKey)) {
      arbMap.set(dedupeKey, {
        ...a,
        league: resolveDisplayLeague(a.domain, a.league),
        startLocal: a.startLocal ?? formatEventDateInTimeZone(a.start, timeZone)?.fullLabel ?? null,
      });
    }
  }
  const arbs = Array.from(arbMap.values()).sort((a, b) => b.roiPct - a.roiPct);

  const middles =
    options.includeMiddles !== false
      ? eventBoards
          .flatMap((b) => b.middles)
          .sort(
            (a, b) =>
              (b.feasibilityScore ?? -999) - (a.feasibilityScore ?? -999) ||
              b.gapPoints - a.gapPoints ||
              a.holdCostPct - b.holdCostPct
          )
      : [];
  const nearArbs = eventBoards
    .flatMap((b) => b.nearArbs)
    .sort((a, b) => a.impliedSum - b.impliedSum)
    .slice(0, 12);
  const sharpEdges = eventBoards
    .flatMap((b) => b.sharpEdges)
    .sort((a, b) => a.edgeVsSharpPts - b.edgeVsSharpPts)
    .slice(0, 15);

  const eventMetaById = new Map(eventBoards.map((ev) => [ev.eventId, ev]));

  // Merge Odds-API.io /v3/value-bets with sharp-vs-retail +EV candidates
  const valueBets: ProviderValueBet[] = oioBundle.valueBets
    .filter((v) => includeLive || !excludedEventNames.has(v.eventName.toLowerCase()))
    .map((v) => ({
      ...v,
      league: resolveDisplayLeague(v.domain, v.league),
      fairOdds: v.fairOdds ?? probToAmericanOdds(v.fairProb),
    }));

  for (const se of sharpEdges) {
    // STRICT INVARIANT: Only verified sharp anchors (Pinnacle or SGO Fair) may produce +EV valueBets.
    if (se.retailBook === se.sharpAnchorBook) continue;
    if (!isVerifiedSharpBook(se.sharpAnchorBook)) continue;
    const edgePct = Number((-se.edgeVsSharpPts).toFixed(2));
    if (edgePct < 1.2) continue;
    const exists = valueBets.some(
      (v) => v.eventName.toLowerCase() === se.eventName.toLowerCase() && v.book === se.retailBook
    );
    if (!exists) {
      const parentEvent = eventMetaById.get(se.eventId);
      const resolvedDomain = se.domain || parentEvent?.domain || (domain === 'all' ? 'sports' : domain);
      const resolvedLeague = resolveDisplayLeague(
        resolvedDomain,
        se.league || parentEvent?.league || null
      );
      const fairOdds = probToAmericanOdds(se.sharpNoVigProb);
      const sourceLabel =
        se.sharpAnchorBook === 'pinnacle_mirror'
          ? 'Pinnacle Sharp'
          : se.sharpAnchorBook === 'sgo_fair'
            ? 'SGO Fair Sharp'
            : se.sharpSourceLabel || se.sharpAnchorBook;

      valueBets.push({
        id: `sharp-ev:${se.eventId}:${se.retailBook}:${se.market}:${se.sideLabel}`,
        eventId: se.eventId,
        eventName: se.eventName,
        domain: resolvedDomain,
        league: resolvedLeague,
        market: se.market,
        selection: se.sideLabel,
        book: se.retailBook,
        bookLabel: se.retailBook.toUpperCase(),
        bookOdds: se.retailPrice,
        fairOdds,
        bookImpliedProb: se.retailImpliedProb,
        fairProb: se.sharpNoVigProb,
        edgePct,
        expectedValueIndex: Number((100 + edgePct).toFixed(2)),
        palpRisk: edgePct > 8.5,
        sourceProvider: sourceLabel,
        isLive: se.isLive ?? parentEvent?.isLive,
        status: parentEvent?.status,
        startLocal: se.startLocal ?? parentEvent?.startLocal ?? null,
        updatedAt: Date.now(),
      });
    }
  }
  valueBets.sort((a, b) => b.edgePct - a.edgePct);

  const response: ArbBoardResponse = {
    ok: true,
    generatedAt: new Date().toISOString(),
    domain,
    slateDate,
    timeZone,
    includeLive,
    requestedBooks,
    booksResponded,
    booksUnavailable,
    totalEventsEvaluated: eventBoards.length,
    arbs,
    middles,
    nearArbs,
    sharpEdges,
    valueBets: valueBets.slice(0, 20),
    segments: sgoBundle.segments.slice(0, 40),
    eventBoards: eventBoards.slice(0, 40),
    ...(includeQuarantined ? { quarantinedArbs: quarantinedArbs.slice(0, 20) } : {}),
    quarantinedQuotesCount: quarantinedQuotesCount + quarantinedArbs.length,
    telemetry: getFeedTelemetrySnapshot(),
    disclaimer: DESK_DISCLAIMER,
  };

  setCached(cacheKey, response, TIER_TTL_MS.ARB_BOARD);
  return response;
}

/**
 * 2. Live In-Play Board & Single-Event Deep State (`GET /api/live` & `GET /api/live/:eventId`)
 */
export async function fetchLiveGamesBoard(domain = 'all'): Promise<{
  games: LiveGameState[];
  telemetry: FeedTelemetry[];
}> {
  registerOptionalKeyTelemetry();
  const d = domain.toLowerCase();
  const targetDomains = d === 'all' ? ['nfl', 'nba', 'nhl', 'ncaaf', 'ncaab'] : [d];

  const [lists, rtLiveGames, sgoBundle] = await Promise.all([
    Promise.all(targetDomains.map((dom) => fetchEspnScoreboard(dom).catch(() => []))),
    fetchRealtimeLiveGames(d, recordAdapterTelemetry).catch(() => [] as LiveGameState[]),
    fetchSportsGameOddsBundle(d, recordAdapterTelemetry).catch(() => ({
      events: [],
      segments: [],
      props: [],
      liveStates: [],
    })),
  ]);
  const allGames = lists.flat();

  const evaluated = allGames.map((g) => {
    // Cross-match freshest play state from Realtime Sports API & live odds timestamp from SportsGameOdds
    const rtMatch = rtLiveGames.find(
      (r) =>
        r.homeTeam &&
        r.awayTeam &&
        teamNamesMatch(r.homeTeam, g.homeName) &&
        teamNamesMatch(r.awayTeam, g.awayName)
    );
    const sgoMatch = sgoBundle.liveStates.find(
      (s) =>
        s.homeTeam &&
        s.awayTeam &&
        teamNamesMatch(s.homeTeam, g.homeName) &&
        teamNamesMatch(s.awayTeam, g.awayName)
    );

    const fresherLastPlayTs =
      rtMatch?.lastPlayTs && (!g.lastPlayTs || rtMatch.lastPlayTs > g.lastPlayTs)
        ? rtMatch.lastPlayTs
        : g.lastPlayTs;
    const fresherLastPlayText =
      rtMatch?.lastPlayText && rtMatch.lastPlayTs === fresherLastPlayTs
        ? rtMatch.lastPlayText
        : g.lastPlayText;
    const espnVerifiedTs =
      g.espnQuote?.timestampVerified !== false && g.espnQuote?.updatedAt && g.espnQuote.updatedAt > 0
        ? g.espnQuote.updatedAt
        : null;
    const sgoVerifiedTs =
      sgoMatch?.oddsUpdatedAt && sgoMatch.oddsUpdatedAt > 0 ? sgoMatch.oddsUpdatedAt : null;
    const liveOddsUpdatedAt =
      sgoVerifiedTs && (!espnVerifiedTs || sgoVerifiedTs > espnVerifiedTs)
        ? sgoVerifiedTs
        : espnVerifiedTs;
    const resolvedState =
      rtMatch?.state === 'in' || sgoMatch?.state === 'in' ? 'in' : g.state;
    const liveTotalVal =
      resolvedState === 'in'
        ? (sgoMatch?.liveTotal ?? g.espnQuote?.total?.point ?? null)
        : null;

    const baseState: LiveGameState = {
      eventId: g.id,
      eventName: g.neutralSite ? `${g.awayName} vs ${g.homeName}` : g.name,
      domain: g.domain,
      league: g.league,
      state: resolvedState,
      period: rtMatch?.period ?? g.period,
      periodLabel: rtMatch?.periodLabel || g.periodLabel,
      clock: rtMatch?.clock || g.clock,
      homeTeam: g.homeName,
      awayTeam: g.awayName,
      neutralSite: g.neutralSite,
      venueName: g.venueName,
      homeScore: rtMatch?.homeScore ?? g.homeScore,
      awayScore: rtMatch?.awayScore ?? g.awayScore,
      possessionTeamId: rtMatch?.possessionTeamId || g.possessionTeamId,
      possessionTeamName:
        g.possessionTeamId === g.homeId
          ? g.homeName
          : g.possessionTeamId === g.awayId
            ? g.awayName
            : null,
      down: rtMatch?.down ?? g.down,
      distance: rtMatch?.distance ?? g.distance,
      yardLine: rtMatch?.yardLine ?? g.yardLine,
      downDistanceText: rtMatch?.downDistanceText || g.downDistanceText,
      isRedZone: Boolean(rtMatch?.isRedZone || g.isRedZone),
      lastPlayText: fresherLastPlayText,
      lastPlayTs: fresherLastPlayTs,
      oddsUpdatedAt: liveOddsUpdatedAt,
      oddsLatencyMs: null,
      pregameTotal: g.openTotal,
      pregameSpread: g.espnQuote?.spread?.homePoint ?? g.espnQuote?.openLine?.spread ?? null,
      pregameHomeMl: g.espnQuote?.moneyline?.homePrice ?? g.espnQuote?.openLine?.homeMl ?? null,
      pregameAwayMl: g.espnQuote?.moneyline?.awayPrice ?? g.espnQuote?.openLine?.awayMl ?? null,
      liveTotal: liveTotalVal,
    };

    return analyzeLiveState(
      baseState,
      g.espnQuote
        ? {
            ...g.espnQuote,
            updatedAt: liveOddsUpdatedAt ?? 0,
            timestampVerified: liveOddsUpdatedAt != null,
          }
        : null,
      {
        pregameTotal: g.openTotal,
        liveTotal: liveTotalVal,
      }
    );
  });

  // Append any Realtime Sports / SportsGameOdds live games not already in ESPN list
  for (const extra of [...rtLiveGames, ...sgoBundle.liveStates]) {
    const exists = evaluated.some(
      (e) =>
        e.homeTeam &&
        e.awayTeam &&
        extra.homeTeam &&
        extra.awayTeam &&
        teamNamesMatch(e.homeTeam, extra.homeTeam) &&
        teamNamesMatch(e.awayTeam, extra.awayTeam)
    );
    if (!exists) {
      evaluated.push(analyzeLiveState(extra, null, { liveTotal: extra.liveTotal }));
    }
  }

  // Sort live in-progress games first, then red-zone, then upcoming
  evaluated.sort((a, b) => {
    const stateScore = (s: LiveGameState['state']) => (s === 'in' ? 2 : s === 'pre' ? 1 : 0);
    const diff = stateScore(b.state) - stateScore(a.state);
    if (diff !== 0) return diff;
    if (a.isRedZone !== b.isRedZone) return a.isRedZone ? -1 : 1;
    return 0;
  });

  return {
    games: evaluated.slice(0, 40),
    telemetry: getFeedTelemetrySnapshot(),
  };
}

export async function fetchLiveEventAnalysis(
  eventId: string,
  domainHint?: string
): Promise<LiveEventAnalysisResponse | null> {
  const safeId = eventId.replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 64);
  if (!safeId) return null;

  const cacheKey = `live:event:${safeId}:${domainHint || 'auto'}`;
  const cached = getCached<LiveEventAnalysisResponse>(cacheKey);
  if (cached.hit && cached.value) return cached.value;

  const board = await fetchLiveGamesBoard(domainHint || 'all');
  const matchedBoardGame = board.games.find((g) => g.eventId === safeId);

  const domainsToTry = domainHint && ESPN_PATHS[domainHint]
    ? [domainHint]
    : matchedBoardGame?.domain && ESPN_PATHS[matchedBoardGame.domain]
      ? [matchedBoardGame.domain]
      : ['nfl', 'nba', 'ncaab', 'nhl', 'ncaaf'];

  let summaryData: Record<string, unknown> | null = null;
  let resolvedDomain = domainsToTry[0];

  for (const dom of domainsToTry) {
    const cfg = ESPN_PATHS[dom];
    if (!cfg) continue;
    const url = `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/summary?event=${encodeURIComponent(safeId)}`;
    const res = await guardedFetchJson<Record<string, unknown>>({
      circuitKey: 'espn_summary',
      source: 'ESPN Public Game Summary (Play-by-Play & Injuries)',
      tier: 1,
      role: 'Live play-by-play timestamps, boxscore stats & injury reports',
      ttlMs: TIER_TTL_MS.LIVE_INPLAY,
      url,
      timeoutMs: 5500,
    });
    if (res.ok && res.data && (res.data.header || res.data.boxscore)) {
      summaryData = res.data;
      resolvedDomain = dom;
      break;
    }
  }

  if (!summaryData && !matchedBoardGame) {
    return null;
  }

  const now = Date.now();
  const header = (summaryData?.header as Record<string, unknown>) || {};
  const comps = Array.isArray(header.competitions) ? (header.competitions[0] as Record<string, unknown>) : null;
  const competitors = Array.isArray(comps?.competitors) ? (comps.competitors as Array<Record<string, unknown>>) : [];
  const homeComp = competitors.find((c) => c.homeAway === 'home');
  const awayComp = competitors.find((c) => c.homeAway === 'away');
  const homeName =
    String(((homeComp?.team as Record<string, unknown>)?.displayName) || matchedBoardGame?.homeTeam || 'Home');
  const awayName =
    String(((awayComp?.team as Record<string, unknown>)?.displayName) || matchedBoardGame?.awayTeam || 'Away');

  // Extract latest play from drives.current.plays or plays[]
  let lastPlayText = matchedBoardGame?.lastPlayText || null;
  let lastPlayTs = matchedBoardGame?.lastPlayTs || null;
  const drives = (summaryData?.drives as Record<string, unknown>) || null;
  const currentDrive = (drives?.current as Record<string, unknown>) || null;
  const drivePlays = Array.isArray(currentDrive?.plays) ? (currentDrive.plays as Array<Record<string, unknown>>) : [];
  const flatPlays = Array.isArray(summaryData?.plays) ? (summaryData.plays as Array<Record<string, unknown>>) : [];
  const latestPlay = drivePlays[drivePlays.length - 1] || flatPlays[flatPlays.length - 1] || null;
  if (latestPlay) {
    if (typeof latestPlay.text === 'string') lastPlayText = latestPlay.text;
    if (typeof latestPlay.wallclock === 'string') {
      const parsedTs = Date.parse(latestPlay.wallclock);
      if (Number.isFinite(parsedTs)) lastPlayTs = parsedTs;
    }
  }

  // Extract odds from pickcenter using unified multi-entry parser so spreads & moneylines are never silently dropped
  const pickcenter = Array.isArray(summaryData?.pickcenter)
    ? (summaryData.pickcenter as Array<Record<string, unknown>>)
    : [];
  const homeTeamMeta = (homeComp?.team as Record<string, unknown>) || {};
  const awayTeamMeta = (awayComp?.team as Record<string, unknown>) || {};
  const homeAbbr = typeof homeTeamMeta.abbreviation === 'string' ? homeTeamMeta.abbreviation : undefined;
  const awayAbbr = typeof awayTeamMeta.abbreviation === 'string' ? awayTeamMeta.abbreviation : undefined;

  const books: BookQuote[] = [];
  for (const pc of pickcenter.slice(0, 3)) {
    const extractedPc = extractEspnBookQuoteFromOddsList([pc], {
      homeName,
      awayName,
      homeAbbr,
      awayAbbr,
      nowMs: now,
    });
    if (extractedPc.quote) {
      books.push(extractedPc.quote);
    }
  }
  // If individual pickcenter entries split total and spread across providers, also merge a composite quote
  if (pickcenter.length > 1 && books.length > 0 && (!books[0].spread || !books[0].moneyline)) {
    const mergedPc = extractEspnBookQuoteFromOddsList(pickcenter, {
      homeName,
      awayName,
      homeAbbr,
      awayAbbr,
      nowMs: now,
    });
    if (mergedPc.quote) {
      books[0] = {
        ...books[0],
        moneyline: books[0].moneyline || mergedPc.quote.moneyline,
        spread: books[0].spread || mergedPc.quote.spread,
        total: books[0].total || mergedPc.quote.total,
      };
    }
  }

  const gameInfo = (summaryData?.gameInfo as Record<string, unknown>) || {};
  const summaryVenueName = formatEspnVenueName(
    (gameInfo.venue as Record<string, unknown>) || (comps?.venue as Record<string, unknown>) || null
  );
  const resolvedVenueName = matchedBoardGame?.venueName || summaryVenueName || null;
  const isNeutral = Boolean(matchedBoardGame?.neutralSite || comps?.neutralSite);
  const defaultEventName = isNeutral ? `${awayName} vs ${homeName}` : `${awayName} at ${homeName}`;
  const baseLiveState: LiveGameState = matchedBoardGame
    ? {
        ...matchedBoardGame,
        neutralSite: isNeutral,
        venueName: resolvedVenueName,
        pregameSpread: matchedBoardGame.pregameSpread ?? books[0]?.spread?.homePoint ?? null,
        pregameHomeMl: matchedBoardGame.pregameHomeMl ?? books[0]?.moneyline?.homePrice ?? null,
        pregameAwayMl: matchedBoardGame.pregameAwayMl ?? books[0]?.moneyline?.awayPrice ?? null,
        lastPlayText,
        lastPlayTs,
      }
    : {
        eventId: safeId,
        eventName: defaultEventName,
        domain: resolvedDomain,
        league: resolvedDomain.toUpperCase(),
        state: 'pre',
        period: null,
        clock: null,
        homeTeam: homeName,
        awayTeam: awayName,
        neutralSite: isNeutral,
        venueName: resolvedVenueName,
        homeScore: homeComp?.score != null ? Number(homeComp.score) : null,
        awayScore: awayComp?.score != null ? Number(awayComp.score) : null,
        possessionTeamId: null,
        down: null,
        distance: null,
        yardLine: null,
        isRedZone: false,
        lastPlayText,
        lastPlayTs,
        oddsUpdatedAt: books[0]?.timestampVerified ? books[0].updatedAt : null,
        oddsLatencyMs: null,
        pregameSpread: books[0]?.spread?.homePoint ?? null,
        pregameHomeMl: books[0]?.moneyline?.homePrice ?? null,
        pregameAwayMl: books[0]?.moneyline?.awayPrice ?? null,
        pregameTotal: books[0]?.total?.point ?? null,
      };

  const liveState = analyzeLiveState(baseLiveState, books[0] || null, {
    pregameTotal: baseLiveState.pregameTotal,
    liveTotal: books[0]?.total?.point ?? baseLiveState.liveTotal,
  });

  const crossBook = analyzeCrossBookEfficiency({
    eventId: safeId,
    eventName: liveState.eventName || defaultEventName,
    domain: resolvedDomain,
    league: resolvedDomain.toUpperCase(),
    start: String(comps?.date || new Date().toISOString()),
    neutralSite: isNeutral,
    homeName,
    awayName,
    quotes: books,
  });

  const result: LiveEventAnalysisResponse = {
    ok: true,
    generatedAt: new Date().toISOString(),
    eventId: safeId,
    eventName: liveState.eventName || `${awayName} at ${homeName}`,
    domain: resolvedDomain,
    league: resolvedDomain.toUpperCase(),
    liveState,
    books,
    sharpBenchmark: crossBook.sharpBenchmark,
    telemetry: getFeedTelemetrySnapshot(),
    disclaimer: DESK_DISCLAIMER,
  };

  setCached(cacheKey, result, TIER_TTL_MS.LIVE_INPLAY);
  return result;
}

/**
 * 3. Player Props, Official Injury Status & Milestone Ladders (`GET /api/props`)
 * Pulls live ESPN scoreboard/summary player leaders & official injury statuses (plus optional GETODDS / ODDS_API_KEY props when set).
 * Zero fabrication: if no sportsbook prop odds key is set, overPrice/underPrice remain null and sourceNote transparently states it.
 */
function normalizeInjuryStatus(raw: string | null | undefined): PlayerInjuryStatus {
  const s = (raw || '').toUpperCase();
  if (s.includes('OUT') || s.includes('IR') || s.includes('INJURED RESERVE')) return 'OUT';
  if (s.includes('DOUBT')) return 'DOUBTFUL';
  if (s.includes('PROB')) return 'PROBABLE';
  if (s.includes('AVAIL') || s.includes('HEALTHY') || s.includes('CLEAR') || s.includes('ACTIVE')) return 'ACTIVE';
  if (s.includes('QUEST') || s.includes('DAY-TO-DAY') || s.includes('GTD')) return 'QUESTIONABLE';
  return 'ACTIVE';
}

export async function fetchPlayerPropsBoard(options: {
  domain?: string;
  player?: string | null;
  team?: string | null;
  market?: string | null;
  query?: string | null;
}): Promise<PropsBoardResponse> {
  registerOptionalKeyTelemetry();
  const domain = (options.domain || 'nfl').toLowerCase();
  const effectiveDomain = ESPN_PATHS[domain] ? domain : 'nfl';

  const cacheKey = `props:board:v2:${effectiveDomain}`;
  const cached = getCached<{ fullProps: EvaluatedPlayerProp[]; baseResponse: PropsBoardResponse }>(cacheKey);
  if (cached.hit && cached.value) {
    return filterPropsResponse(
      cached.value.baseResponse,
      cached.value.fullProps,
      options.player,
      options.team,
      options.market,
      options.query
    );
  }

  const cfg = ESPN_PATHS[effectiveDomain];
  const sbUrl = `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/scoreboard`;
  const [sbRes, workerPreds, sgoBundle, getOddsBundle, oioBundle, propLineBundle, v4Props, rtInjuries] =
    await Promise.all([
      guardedFetchJson<{ events?: Array<Record<string, unknown>> }>({
        circuitKey: 'espn_scoreboard',
        source: 'ESPN Public Scoreboard & Situation',
        tier: 1,
        role: 'Live scores, player stat leaders & injuries',
        ttlMs: TIER_TTL_MS.PROPS_SEGMENTS,
        url: sbUrl,
        timeoutMs: 6000,
      }),
      fetchWorkerPredictions({ domain: effectiveDomain, limit: 30 }).catch(() => ({
        items: [] as PredictionItem[],
      })),
      fetchSportsGameOddsBundle(effectiveDomain, recordAdapterTelemetry).catch(() => ({
        events: [],
        segments: [],
        props: [],
        liveStates: [],
      })),
      fetchGetOddsBundle(effectiveDomain, recordAdapterTelemetry).catch(() => ({
        events: [],
        props: [],
        booksQueried: [],
      })),
      fetchOddsApiIoBundle(effectiveDomain, recordAdapterTelemetry).catch(() => ({
        events: [],
        valueBets: [],
        directArbs: [],
        props: [],
      })),
      fetchPropLineBundle(effectiveDomain, recordAdapterTelemetry).catch(() => ({
        events: [],
        props: [],
        booksQueried: [],
      })),
      fetchTheOddsApiV4Props(effectiveDomain, recordAdapterTelemetry).catch(
        () => [] as PlayerPropQuote[]
      ),
      fetchRealtimeInjuriesAndAvailability(effectiveDomain, recordAdapterTelemetry).catch(
        () => [] as OfficialPlayerAvailability[]
      ),
    ]);

  const fallbackInjuryMap = new Map<
    string,
    { status: PlayerInjuryStatus; detail: string | null; updatedAt?: number | null }
  >();
  for (const item of workerPreds.items || []) {
    const itemTs = item.updated ? Date.parse(item.updated) : null;
    for (const inj of item.context?.injuries || []) {
      if (inj.player) {
        fallbackInjuryMap.set(inj.player.toLowerCase(), {
          status: normalizeInjuryStatus(inj.status),
          detail: inj.detail || inj.status || null,
          updatedAt: Number.isFinite(itemTs) ? itemTs : null,
        });
      }
    }
  }
  const resolvePlayerInjury = (
    playerName: string,
    propFallback?: { status?: PlayerInjuryStatus; detail?: string | null; updatedAt?: number | null }
  ): { status: PlayerInjuryStatus; detail: string | null } => {
    const fb = fallbackInjuryMap.get(playerName.toLowerCase());
    const resolved = resolveAuthoritativeInjuryStatus({
      playerName,
      officialInjuries: rtInjuries,
      fallbackStatus: fb?.status ?? propFallback?.status ?? null,
      fallbackDetail: fb?.detail ?? propFallback?.detail ?? null,
      fallbackUpdatedAt: fb?.updatedAt ?? propFallback?.updatedAt ?? null,
    });
    return { status: resolved.status, detail: resolved.detail };
  };

  const rawProps: PlayerPropQuote[] = [];
  const booksQueriedSet = new Set<string>([
    ...getOddsBundle.booksQueried,
    ...propLineBundle.booksQueried,
  ]);
  const now = Date.now();

  // Authoritative player -> team lookup from official injury reports & explicit BetsWorker injury records
  const playerTeamMap = new Map<string, string>();
  for (const rti of rtInjuries) {
    if (rti.playerName && rti.team) {
      playerTeamMap.set(rti.playerName.toLowerCase(), rti.team);
    }
  }
  for (const item of workerPreds.items || []) {
    for (const inj of item.context?.injuries || []) {
      if (inj.player && inj.team && !playerTeamMap.has(inj.player.toLowerCase())) {
        playerTeamMap.set(inj.player.toLowerCase(), inj.team);
      }
    }
  }

  // 1) Prioritize real live sportsbook / DFS player prop quotes (PropLine, SportsGameOdds, GetOdds, Odds-API.io, The Odds API v4)
  const liveBookProps = [
    ...propLineBundle.props,
    ...sgoBundle.props,
    ...getOddsBundle.props,
    ...oioBundle.props,
    ...v4Props,
  ];
  for (const lp of liveBookProps) {
    const injHit = resolvePlayerInjury(lp.playerName, {
      status: lp.injuryStatus,
      detail: lp.injuryDetail,
      updatedAt: lp.updatedAt,
    });
    const resolvedTeam =
      lp.team && !lp.team.includes('/') && !lp.team.includes('@')
        ? lp.team
        : playerTeamMap.get(lp.playerName.toLowerCase()) || lp.team;
    booksQueriedSet.add(lp.book);
    rawProps.push({
      ...lp,
      team: resolvedTeam,
      injuryStatus: injHit.status,
      injuryDetail: injHit.detail,
    });
  }

  // 1b) Ingest native FanDuel props directly captured by embedded bets_worker.js
  const WORKER_PROP_BUCKET_MAP: Array<{
    key: 'attd' | 'firstTd' | 'lastTd' | 'multiTd' | 'passYdsAlt' | 'recYdsAlt';
    marketType: string;
    label: string;
  }> = [
    { key: 'attd', marketType: 'anytime_td', label: 'Anytime TD' },
    { key: 'firstTd', marketType: 'first_td', label: 'First TD' },
    { key: 'lastTd', marketType: 'last_td', label: 'Last TD' },
    { key: 'multiTd', marketType: 'multi_td', label: '2+ TDs' },
    { key: 'passYdsAlt', marketType: 'passing_yards', label: 'Alt Pass Yds' },
    { key: 'recYdsAlt', marketType: 'receiving_yards', label: 'Alt Rec Yds' },
  ];
  let workerFanDuelPropsCount = 0;
  for (const item of workerPreds.items || []) {
    const bundle = item.props;
    if (!bundle) continue;
    const matchupTag = `${item.away?.abbr || item.away?.name || 'AWAY'}/${item.home?.abbr || item.home?.name || 'HOME'}`;
    for (const bucket of WORKER_PROP_BUCKET_MAP) {
      const rows = Array.isArray(bundle[bucket.key]) ? bundle[bucket.key] : [];
      for (const row of rows) {
        if (!row.player || row.american == null) continue;
        const already = rawProps.some(
          (rp) =>
            rp.playerName.toLowerCase() === row.player.toLowerCase() &&
            rp.marketType === bucket.marketType &&
            rp.book === 'fanduel' &&
            rp.line === (row.line ?? 0.5)
        );
        if (already) continue;
        const injHit = resolvePlayerInjury(row.player);
        booksQueriedSet.add('fanduel');
        workerFanDuelPropsCount += 1;
        const fairProb = row.fair && row.fair > 1 ? Number((1 / row.fair).toFixed(4)) : null;
        const noteParts = [
          `Native BetsWorker FanDuel ${bucket.label}`,
          row.sgm ? 'SGP-eligible' : 'non-SGP',
          row.fair ? `fair dec ${row.fair.toFixed(2)}` : 'one-sided displayed price',
          row.result ? `graded: ${row.result}` : `settlement: ${row.settlement}`,
        ];
        rawProps.push({
          id: `worker-fd-${item.id}-${bucket.key}-${row.player.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${row.line ?? 0.5}`,
          eventId: item.id,
          eventName: item.name,
          domain: item.domain,
          league: item.leagueName || item.domainLabel,
          playerId: row.player.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
          playerName: row.player,
          team: row.team || playerTeamMap.get(row.player.toLowerCase()) || matchupTag,
          position: bucket.key === 'passYdsAlt' ? 'QB' : 'SKILL',
          injuryStatus: injHit.status,
          injuryDetail: injHit.detail,
          marketType: bucket.marketType,
          line: row.line ?? 0.5,
          overPrice: row.american,
          underPrice: null,
          fairOverProb: fairProb,
          ladders: [],
          seasonAvg: null,
          last5Avg: null,
          book: 'fanduel',
          sourceProvider: 'BetsWorker FanDuel',
          updatedAt: bundle.capturedAt ? Date.parse(bundle.capturedAt) || now : now,
          sourceNote: noteParts.join(' · '),
        });
      }
    }
  }

  // 2) Enrich with ESPN live leader baselines (and fallback if a player lacks bookmaker odds)
  const events = Array.isArray(sbRes.data?.events) ? sbRes.data.events : [];
  for (const ev of events.slice(0, 12)) {
    const evId = String(ev.id || '');
    const evName = String(ev.name || '');
    const comp = Array.isArray(ev.competitions) ? (ev.competitions[0] as Record<string, unknown>) : null;
    if (!comp) continue;

    const competitors = Array.isArray(comp.competitors)
      ? (comp.competitors as Array<Record<string, unknown>>)
      : [];
    for (const c of competitors) {
      const teamObj = (c.team as Record<string, unknown>) || {};
      const teamName = String(teamObj.displayName || teamObj.abbreviation || '');
      const leaders = Array.isArray(c.leaders) ? (c.leaders as Array<Record<string, unknown>>) : [];

      for (const cat of leaders) {
        const catName = String(cat.name || '').toLowerCase();
        const topEntry = Array.isArray(cat.leaders) ? (cat.leaders[0] as Record<string, unknown>) : null;
        if (!topEntry) continue;

        const athlete = (topEntry.athlete as Record<string, unknown>) || {};
        const playerName = String(athlete.displayName || athlete.fullName || '');
        const playerId = String(athlete.id || `${evId}-${playerName}`);
        const position = String((athlete.position as Record<string, unknown>)?.abbreviation || '');
        const statVal = typeof topEntry.value === 'number' ? topEntry.value : Number(topEntry.displayValue);
        if (!playerName || !Number.isFinite(statVal) || statVal <= 0) continue;

        let marketType = 'other';
        if (catName.includes('passing')) marketType = 'passing_yards';
        else if (catName.includes('rushing')) marketType = 'rushing_yards';
        else if (catName.includes('receiving')) marketType = 'receiving_yards';
        else if (catName.includes('points')) marketType = 'points';
        else if (catName.includes('rebounds')) marketType = 'rebounds';
        else if (catName.includes('assists')) marketType = 'assists';
        else continue;

        // Guard against ESPN scoreboard season-cumulative totals leaking into single-game prop baselines
        const SINGLE_GAME_MAX: Record<string, number> = {
          passing_yards: 450,
          rushing_yards: 220,
          receiving_yards: 220,
          points: 60,
          rebounds: 25,
          assists: 20,
        };
        if (statVal > (SINGLE_GAME_MAX[marketType] ?? Infinity)) {
          continue;
        }

        if (teamName) {
          playerTeamMap.set(playerName.toLowerCase(), teamName);
          for (const rp of rawProps) {
            if (
              rp.playerName.toLowerCase() === playerName.toLowerCase() &&
              (!rp.team || rp.team.includes('/') || rp.team.includes('@'))
            ) {
              rp.team = teamName;
            }
          }
        }

        // If we already have a live sportsbook prop for this player + market, attach ESPN single-game leader baseline to it
        const existingLive = rawProps.find(
          (rp) =>
            rp.playerName.toLowerCase() === playerName.toLowerCase() &&
            rp.marketType === marketType &&
            rp.overPrice != null
        );
        if (existingLive) {
          existingLive.seasonAvg = Number(statVal.toFixed(1));
          continue;
        }

        const injHit = resolvePlayerInjury(playerName);
        const line = Number((Math.round(statVal * 2) / 2).toFixed(1));

        rawProps.push({
          id: `prop-${evId}-${playerId}-${marketType}`,
          eventId: evId,
          eventName: evName,
          domain: effectiveDomain,
          league: effectiveDomain.toUpperCase(),
          playerId,
          playerName,
          team: teamName,
          position: position || (effectiveDomain === 'nfl' ? 'SKILL' : 'G/F'),
          injuryStatus: injHit.status,
          injuryDetail: injHit.detail,
          marketType,
          line,
          overPrice: null,
          underPrice: null,
          ladders: [],
          seasonAvg: Number(statVal.toFixed(1)),
          last5Avg: null,
          book: 'espn',
          sourceProvider: 'ESPN Leader Baseline',
          updatedAt: now,
          sourceNote: 'ESPN live stat leader baseline (no matching sportsbook prop line returned for this player).',
        });
      }
    }
  }

  // 3) Include active official injured players (exclude cleared/AVAILABLE so cleared players are never flagged)
  const activeOfficialInjuries = rtInjuries.filter((inj) => inj.status !== 'AVAILABLE');
  for (const rtInj of activeOfficialInjuries.slice(0, 12)) {
    const already = rawProps.some(
      (p) => p.playerName.toLowerCase() === rtInj.playerName.toLowerCase()
    );
    if (already) continue;
    const mapped = crossReferenceInjuryStatus(rtInj.playerName, [rtInj]);
    rawProps.push({
      id: `rt-inj-${rtInj.league}-${rtInj.playerId}`,
      eventId: `rt:${rtInj.league}`,
      eventName: `${rtInj.team} (${rtInj.league})`,
      domain: rtInj.domain,
      league: rtInj.league,
      playerId: rtInj.playerId,
      playerName: rtInj.playerName,
      team: rtInj.team,
      position: rtInj.position,
      injuryStatus: mapped?.status || 'ACTIVE',
      injuryDetail: mapped?.detail || `${rtInj.status}: ${rtInj.injury}`,
      marketType: effectiveDomain === 'nfl' ? 'receiving_yards' : 'points',
      line: 0,
      overPrice: null,
      underPrice: null,
      ladders: [],
      seasonAvg: null,
      last5Avg: null,
      book: 'espn',
      sourceProvider: 'Official League Injury Report',
      updatedAt: rtInj.updatedAt,
      sourceNote: `Official availability alert: ${rtInj.status} (${rtInj.injury})`,
    });
  }

  for (const item of (workerPreds.items || []).slice(0, 10)) {
    for (const inj of (item.context?.injuries || []).slice(0, 3)) {
      if (!inj.player) continue;
      const already = rawProps.some(
        (p) => p.playerName.toLowerCase() === inj.player!.toLowerCase()
      );
      if (already) continue;
      // Respect official league clearance: if official report lists player ACTIVE/AVAILABLE, skip stale worker tag
      const resolved = resolvePlayerInjury(inj.player, {
        status: normalizeInjuryStatus(inj.status),
        detail: inj.detail || inj.status || null,
        updatedAt: item.updated ? Date.parse(item.updated) : null,
      });
      if (resolved.status === 'ACTIVE') continue;
      rawProps.push({
        id: `inj-${item.id}-${inj.player}`,
        eventId: item.id,
        eventName: item.name,
        domain: item.domain,
        league: item.leagueName || item.domainLabel,
        playerId: inj.player.toLowerCase().replace(/\s+/g, '-'),
        playerName: inj.player,
        team:
          inj.team ||
          playerTeamMap.get(inj.player.toLowerCase()) ||
          `${item.away?.abbr || item.away?.name || 'AWAY'}/${item.home?.abbr || item.home?.name || 'HOME'}`,
        position: 'INJ',
        injuryStatus: resolved.status,
        injuryDetail: resolved.detail,
        marketType: effectiveDomain === 'nfl' ? 'receiving_yards' : 'points',
        line: 0,
        overPrice: null,
        underPrice: null,
        ladders: [],
        seasonAvg: null,
        last5Avg: null,
        book: 'espn',
        sourceProvider: 'ESPN / BetsWorker',
        updatedAt: now,
        sourceNote: `Official/ESPN injury listing: ${resolved.status} ${resolved.detail || ''}`.trim(),
      });
    }
  }

  const weatherSample = workerPreds.items?.[0]?.context?.weather || null;
  const evaluated = evaluatePlayerProps(rawProps, weatherSample);

  // Sort priced live sportsbook props first (especially those with ladders or edges), then baselines
  evaluated.sort((a, b) => {
    const pricedDiff = (b.overPrice != null ? 1 : 0) - (a.overPrice != null ? 1 : 0);
    if (pricedDiff !== 0) return pricedDiff;
    const edgeDiff = (b.edgePct ?? -99) - (a.edgePct ?? -99);
    if (edgeDiff !== 0) return edgeDiff;
    return b.ladders.length - a.ladders.length;
  });

  const livePricedCount = evaluated.filter((p) => p.overPrice != null).length;
  const keys = getProviderKeys();
  const activePropTiers = [
    workerFanDuelPropsCount > 0 ? 'BetsWorker FanDuel Props' : null,
    keys.propLineKey ? 'PropLine API v1' : null,
    keys.sportsGameOddsKey ? 'SportsGameOdds v2' : null,
    keys.getOddsKey ? 'GetOdds API v1' : null,
    keys.oddsApiKey ? 'Odds-API / v4' : null,
    'Official ESPN/League Injury Report',
  ].filter(Boolean);

  const baseResponse: PropsBoardResponse = {
    ok: true,
    generatedAt: new Date().toISOString(),
    domain: effectiveDomain,
    props: evaluated.slice(0, 60),
    officialInjuries: activeOfficialInjuries.slice(0, 40),
    booksQueried: Array.from(booksQueriedSet),
    sourceNote:
      livePricedCount > 0
        ? `${livePricedCount} live priced sportsbook/DFS player props + ${activeOfficialInjuries.length} official injury alerts merged via ${activePropTiers.join(', ')}.`
        : activePropTiers.length > 0
          ? `Active prop/injury tiers (${activePropTiers.join(', ')}) queried; ${activeOfficialInjuries.length} official injury alerts & ESPN stat baselines returned (live book prop menus open closer to tip/kickoff or require active slate).`
          : 'ESPN live player stat baselines & injury statuses active. Configure PROPLINE_KEY, SPORTSGAMEODDS_KEY, GETODDS_API_KEY, or ODDS_API_KEY for live sportsbook prop pricing.',
    telemetry: getFeedTelemetrySnapshot(),
    disclaimer: DESK_DISCLAIMER,
  };

  setCached(cacheKey, { fullProps: evaluated, baseResponse }, TIER_TTL_MS.PROPS_SEGMENTS);
  return filterPropsResponse(
    baseResponse,
    evaluated,
    options.player,
    options.team,
    options.market,
    options.query
  );
}

const COMBO_FALLBACK_MARKETS: Record<string, string[]> = {
  pra: ['points', 'rebounds', 'assists', 'pra'],
  points_rebounds: ['points', 'rebounds', 'pra'],
  points_assists: ['points', 'assists', 'pra'],
  rebounds_assists: ['rebounds', 'assists', 'pra'],
  assists: ['assists', 'pra', 'points'],
  points: ['points', 'pra', 'three_pointers'],
  rebounds: ['rebounds', 'pra', 'points'],
  three_pointers: ['three_pointers', 'points'],
};

export function filterPropsResponse(
  res: PropsBoardResponse,
  fullProps: EvaluatedPlayerProp[],
  player?: string | null,
  team?: string | null,
  market?: string | null,
  query?: string | null
): PropsBoardResponse {
  const pLow = (player || '').trim().toLowerCase();
  const tLow = (team || '').trim().toLowerCase();
  const rawMarketQuery = (market || query || '').trim();
  const requestedMarket = rawMarketQuery ? normalizePropMarketType(rawMarketQuery) : null;
  const hasMarketFilter = Boolean(requestedMarket && requestedMarket !== 'other');
  const milestoneMatch = rawMarketQuery.match(/\b(\d{1,3})\+\s*([a-z0-9\s]+)?/i);
  const requestedMilestoneThreshold = milestoneMatch ? Number(milestoneMatch[1]) : null;

  if (!pLow && !tLow && !hasMarketFilter) {
    return res;
  }

  const teamTerms = tLow
    ? tLow
        .split(/\s*(?:@|vs\.?|versus|\/)\s*/i)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
    : [];

  // Filter BEFORE slicing to 60 so queried players/teams are never dropped by the board cap
  const byEntity = fullProps.filter((pr) => {
    if (pLow && !pr.playerName.toLowerCase().includes(pLow)) return false;
    if (teamTerms.length > 0) {
      const prTeam = pr.team.toLowerCase();
      const prEv = (pr.eventName || '').toLowerCase();
      const matchedTeam = teamTerms.some((term) => prTeam.includes(term) || prEv.includes(term));
      if (!matchedTeam) return false;
    }
    return true;
  });

  const filteredInjuries =
    pLow || teamTerms.length > 0
      ? (res.officialInjuries || []).filter((inj) => {
          if (pLow && !inj.playerName.toLowerCase().includes(pLow)) return false;
          if (teamTerms.length > 0) {
            const injTeam = inj.team.toLowerCase();
            return teamTerms.some(
              (term) =>
                injTeam.includes(term) ||
                term.includes(injTeam) ||
                teamsMatchStrict(inj.team, term)
            );
          }
          return true;
        })
      : res.officialInjuries;

  if (!hasMarketFilter) {
    return {
      ...res,
      props: byEntity.slice(0, 60),
      officialInjuries: filteredInjuries,
    };
  }

  // 1) Try exact market (and exact milestone threshold if requested)
  const exactMatches = byEntity.filter((pr) => {
    if (pr.marketType !== requestedMarket) return false;
    if (requestedMilestoneThreshold != null) {
      const hasLadder = pr.ladders.some((l) => Math.abs(l.threshold - requestedMilestoneThreshold) <= 0.5);
      const nearLine = Math.abs(pr.line - requestedMilestoneThreshold) <= 1.0;
      return hasLadder || nearLine;
    }
    return true;
  });

  if (exactMatches.length > 0) {
    return {
      ...res,
      props: exactMatches.slice(0, 60),
      officialInjuries: filteredInjuries,
    };
  }

  // 2) Fallback A: Standard main-line O/U market for the same stat/combo category
  const fallbackMarkets = COMBO_FALLBACK_MARKETS[requestedMarket!] || [requestedMarket!, 'points', 'assists', 'rebounds'];
  const mainLineFallback = byEntity
    .filter((pr) => fallbackMarkets.includes(pr.marketType))
    .map((pr) => ({
      ...pr,
      isFallbackMainLine: true,
      fallbackNote: `Exact "${rawMarketQuery}" milestone/combo line unavailable; falling back to standard main-line O/U (${pr.marketType.toUpperCase()} ${pr.line}).`,
    }));

  if (mainLineFallback.length > 0) {
    const note = `Exact "${rawMarketQuery}" milestone/combo string not posted; returned ${mainLineFallback.length} standard main-line O/U props (${[...new Set(mainLineFallback.map((p) => p.marketType))].join(', ')}).`;
    return {
      ...res,
      props: mainLineFallback.slice(0, 60),
      officialInjuries: filteredInjuries,
      fallbackUsed: true,
      fallbackNote: note,
      sourceNote: `${res.sourceNote} | Fallback: ${note}`,
    };
  }

  // 3) Fallback B: Any live-priced standard O/U prop for that player/team/domain so we never return 0 when active markets exist
  const entityAnyPriced = (byEntity.length > 0 ? byEntity : fullProps)
    .filter((pr) => pr.overPrice != null || pr.line > 0)
    .slice(0, 60)
    .map((pr) => ({
      ...pr,
      isFallbackMainLine: true,
      fallbackNote: `Exact "${rawMarketQuery}" prop absent; showing active standard main-line market (${pr.marketType} ${pr.line}).`,
    }));

  if (entityAnyPriced.length > 0) {
    const note = `Exact "${rawMarketQuery}" market absent; surfaced ${entityAnyPriced.length} active standard O/U props as fallback.`;
    return {
      ...res,
      props: entityAnyPriced,
      officialInjuries: filteredInjuries,
      fallbackUsed: true,
      fallbackNote: note,
      sourceNote: `${res.sourceNote} | Fallback: ${note}`,
    };
  }

  return {
    ...res,
    props: byEntity.slice(0, 60),
    officialInjuries: filteredInjuries,
  };
}

/**
 * 4. Cross-Venue Futures & Prediction Markets (`GET /api/futures/divergence`)
 * Real public Polymarket Gamma API + Kalshi public API + BetsWorker / The Odds API futures.
 */
export async function fetchCrossVenueFutures(query?: string | null): Promise<FuturesDivergenceResponse> {
  registerOptionalKeyTelemetry();
  const cacheKey = `futures:crossvenue:${(query || 'all').toLowerCase()}`;
  const cached = getCached<FuturesDivergenceResponse>(cacheKey);
  if (cached.hit && cached.value) return cached.value;

  const [polyRes, kalshiRes, bookFutures] = await Promise.all([
    guardedFetchJson<Array<Record<string, unknown>>>({
      circuitKey: 'polymarket_gamma',
      source: 'Polymarket Gamma API (Public)',
      tier: 1,
      role: 'Real-time prediction market midpoint probabilities & USDC liquidity',
      ttlMs: TIER_TTL_MS.FUTURES_NEWS,
      url: 'https://gamma-api.polymarket.com/markets?active=true&closed=false&limit=40&order=volume24hr&ascending=false',
      timeoutMs: 6500,
    }),
    guardedFetchJson<{ markets?: Array<Record<string, unknown>> }>({
      circuitKey: 'kalshi_public',
      source: 'Kalshi Public Exchange API',
      tier: 1,
      role: 'CFTC-regulated event contract bids/asks & open interest',
      ttlMs: TIER_TTL_MS.FUTURES_NEWS,
      url: 'https://api.elections.kalshi.com/trade-api/v2/markets?status=open&limit=40',
      timeoutMs: 6500,
    }),
    fetchTheOddsApiV4Futures(recordAdapterTelemetry).catch(() => []),
  ]);

  const polyMarkets = Array.isArray(polyRes.data) ? polyRes.data : [];
  const kalshiMarkets = Array.isArray(kalshiRes.data?.markets) ? kalshiRes.data!.markets! : [];

  const inputs: Parameters<typeof analyzeCrossVenueFutures>[0] = [];
  const qLower = (query || '').trim().toLowerCase();
  let sportsbookFuturesMatched = 0;

  // Build real Polymarket entries and cross-match against Kalshi and verified championship outrights ONLY
  for (const pm of polyMarkets) {
    const question = String(pm.question || pm.title || '').trim();
    if (!question) continue;
    if (qLower && !question.toLowerCase().includes(qLower)) continue;

    let yesProb: number | null = null;
    try {
      const prices =
        typeof pm.outcomePrices === 'string'
          ? (JSON.parse(pm.outcomePrices) as unknown[])
          : Array.isArray(pm.outcomePrices)
            ? pm.outcomePrices
            : [];
      if (prices.length > 0) {
        const p0 = Number(prices[0]);
        if (Number.isFinite(p0) && p0 > 0.005 && p0 < 0.995) yesProb = p0;
      }
    } catch {
      // Ignore malformed outcomePrices
    }
    if (yesProb == null) continue;

    const liquidity = Number(pm.liquidityNum ?? pm.liquidity ?? pm.volume24hr ?? 0);
    const slug = typeof pm.slug === 'string' ? pm.slug : null;

    // Try matching a Kalshi market by keyword overlap
    const qTokens = normalizeTeamTokens(question);
    const matchedKalshi = kalshiMarkets.find((km) => {
      const kt = String(km.title || km.subtitle || '').toLowerCase();
      if (!kt) return false;
      const hits = qTokens.filter((t) => kt.includes(t)).length;
      return hits >= 3;
    });

    let kalshiProb: number | undefined;
    let kalshiLiq = 0;
    let kalshiUrl: string | null = null;
    if (matchedKalshi) {
      const yesBid = Number(matchedKalshi.yes_bid ?? matchedKalshi.last_price ?? 0);
      const yesAsk = Number(matchedKalshi.yes_ask ?? matchedKalshi.last_price ?? 0);
      const midCents = yesBid > 0 && yesAsk > 0 ? (yesBid + yesAsk) / 2 : yesBid || yesAsk;
      if (midCents > 0 && midCents < 100) {
        kalshiProb = midCents / 100;
      }
      kalshiLiq = Number(matchedKalshi.liquidity ?? matchedKalshi.open_interest ?? 0);
      if (typeof matchedKalshi.ticker === 'string') {
        kalshiUrl = `https://kalshi.com/markets/${encodeURIComponent(matchedKalshi.ticker)}`;
      }
    }

    // Match strictly against verified sportsbook championship futures outrights (NEVER workerItems or synthetic fallbacks)
    const qLow = question.toLowerCase();
    const matchedFuture = bookFutures.find((bf) => {
      const outLow = bf.outcomeName.toLowerCase();
      const catTag = bf.category.split(' ')[0].toLowerCase();
      return (
        qLow.includes(outLow) &&
        (qLow.includes(catTag) ||
          qLow.includes('super bowl') ||
          qLow.includes('world series') ||
          qLow.includes('stanley cup') ||
          qLow.includes('championship') ||
          qLow.includes('finals'))
      );
    });
    if (matchedFuture) sportsbookFuturesMatched += 1;

    const isSports =
      Boolean(matchedFuture) ||
      /super bowl|nfl|nba|nhl|mlb|world series|stanley cup|champions league|premier league|mvp|heisman|ncaa|ufc|f1/i.test(
        question
      );

    inputs.push({
      id: `xv-poly-${String(pm.id || inputs.length)}`,
      eventTitle: question,
      category: matchedFuture?.category || (isSports ? 'Sports Futures' : 'Macro / World Event'),
      sportsbookBook: matchedFuture?.book ?? null,
      sportsbookOdds: matchedFuture?.americanOdds ?? null,
      sportsbookProb: matchedFuture?.impliedProb ?? null,
      polymarketProb: yesProb,
      polymarketLiquidityUsd: Number.isFinite(liquidity) ? Math.round(liquidity) : 0,
      polymarketUrl: slug ? `https://polymarket.com/event/${slug}` : null,
      kalshiProb,
      kalshiLiquidityUsd: Math.round(kalshiLiq),
      kalshiUrl,
      updatedAt: Date.now(),
    });
  }

  // Add top standalone Kalshi markets not already matched
  for (const km of kalshiMarkets.slice(0, 15)) {
    const title = String(km.title || '').trim();
    if (!title) continue;
    if (qLower && !title.toLowerCase().includes(qLower)) continue;
    if (inputs.some((x) => x.eventTitle.toLowerCase() === title.toLowerCase())) continue;

    const yesBid = Number(km.yes_bid ?? km.last_price ?? 0);
    const yesAsk = Number(km.yes_ask ?? km.last_price ?? 0);
    const midCents = yesBid > 0 && yesAsk > 0 ? (yesBid + yesAsk) / 2 : yesBid || yesAsk;
    if (!Number.isFinite(midCents) || midCents <= 1 || midCents >= 99) continue;

    const kProb = midCents / 100;
    const kLiq = Number(km.liquidity ?? km.open_interest ?? 0);
    const tLow = title.toLowerCase();
    const matchedFuture = bookFutures.find((bf) => tLow.includes(bf.outcomeName.toLowerCase()));
    if (matchedFuture) sportsbookFuturesMatched += 1;

    inputs.push({
      id: `xv-kalshi-${String(km.ticker || inputs.length)}`,
      eventTitle: title,
      category:
        matchedFuture?.category ||
        (/nfl|nba|nhl|mlb|super bowl|ncaa/i.test(title) ? 'Sports Futures' : 'Event Contract'),
      sportsbookBook: matchedFuture?.book ?? null,
      sportsbookOdds: matchedFuture?.americanOdds ?? null,
      sportsbookProb: matchedFuture?.impliedProb ?? null,
      kalshiProb: kProb,
      kalshiLiquidityUsd: Number.isFinite(kLiq) ? Math.round(kLiq) : 0,
      kalshiUrl:
        typeof km.ticker === 'string'
          ? `https://kalshi.com/markets/${encodeURIComponent(km.ticker)}`
          : null,
      updatedAt: Date.now(),
    });
  }

  const markets: CrossVenueMarket[] = analyzeCrossVenueFutures(inputs).slice(0, 30);
  const response: FuturesDivergenceResponse = {
    ok: true,
    generatedAt: new Date().toISOString(),
    markets,
    flaggedCount: markets.filter((m) => m.flaggedDivergence).length,
    sportsbookFuturesMatched,
    telemetry: getFeedTelemetrySnapshot(),
    disclaimer: DESK_DISCLAIMER,
  };

  setCached(cacheKey, response, TIER_TTL_MS.FUTURES_NEWS);
  return response;
}

/**
 * 5. Breaking News, Injury & RSS Sentiment Attribution (`GET /api/intel/news`)
 */
function parseRssItems(
  xml: string,
  defaultSource: string
): Array<{ headline: string; source: string; publishedAt: number | null; url: string | null }> {
  const items: Array<{ headline: string; source: string; publishedAt: number | null; url: string | null }> = [];
  const itemMatches = xml.match(/<item[\s\S]*?<\/item>/gi) || [];

  const extractTag = (block: string, tag: string): string => {
    const rx = new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, 'i');
    const m = block.match(rx);
    return (m?.[1] || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim();
  };

  for (const block of itemMatches.slice(0, 15)) {
    const headline = extractTag(block, 'title');
    if (!headline) continue;
    const rawLink = extractTag(block, 'link');
    const pubDate = extractTag(block, 'pubDate');
    const srcTag = extractTag(block, 'source') || defaultSource;
    const ts = pubDate ? Date.parse(pubDate) : NaN;
    const safeUrl =
      rawLink.startsWith('http://') || rawLink.startsWith('https://') ? rawLink : null;

    items.push({
      headline,
      source: srcTag,
      publishedAt: Number.isFinite(ts) ? ts : null,
      url: safeUrl,
    });
  }
  return items;
}

export async function fetchAttributedNewsCatalysts(options?: {
  domain?: string;
  q?: string | null;
}): Promise<{ catalysts: NewsCatalystAttribution[]; telemetry: FeedTelemetry[] }> {
  registerOptionalKeyTelemetry();
  const domain = (options?.domain || 'all').toLowerCase();
  const cacheKey = `intel:news:${domain}`;
  const cached = getCached<NewsCatalystAttribution[]>(cacheKey);

  let catalysts: NewsCatalystAttribution[] = cached.hit && cached.value ? cached.value : [];

  if (!cached.hit) {
    const espnRssMap: Record<string, string> = {
      nfl: 'https://www.espn.com/espn/rss/nfl/news',
      nba: 'https://www.espn.com/espn/rss/nba/news',
      nhl: 'https://www.espn.com/espn/rss/nhl/news',
      mlb: 'https://www.espn.com/espn/rss/mlb/news',
      soccer: 'https://www.espn.com/espn/rss/soccer/news',
      all: 'https://www.espn.com/espn/rss/news',
    };
    const espnUrl = espnRssMap[domain] || espnRssMap.all;

    const shouldFetchSky = domain === 'all' || domain === 'soccer';
    const [espnRss, googleRss, skyRss, workerPreds, rtInjuries] = await Promise.all([
      guardedFetchText({
        circuitKey: 'espn_rss',
        source: 'ESPN News & Injury RSS',
        tier: 1,
        role: 'Official sports breaking news & injury headlines',
        ttlMs: TIER_TTL_MS.FUTURES_NEWS,
        url: espnUrl,
      }),
      guardedFetchText({
        circuitKey: 'google_news_rss',
        source: 'Google News Sports RSS',
        tier: 2,
        role: 'Beat-reporter & multi-outlet breaking injury alerts',
        ttlMs: TIER_TTL_MS.FUTURES_NEWS,
        url: `https://news.google.com/rss/search?q=${encodeURIComponent(
          domain === 'all' ? 'NFL OR NBA injury report betting line' : `${domain.toUpperCase()} injury report lineup odds`
        )}&hl=en-US&gl=US&ceid=US:en`,
      }),
      shouldFetchSky
        ? guardedFetchText({
            circuitKey: 'sky_sports_rss',
            source: 'Sky Sports RSS',
            tier: 2,
            role: 'Global sports & soccer breaking news',
            ttlMs: TIER_TTL_MS.FUTURES_NEWS,
            url: 'https://www.skysports.com/rss/12040',
          })
        : Promise.resolve({ ok: false, text: null }),
      fetchWorkerPredictions({ domain, limit: 40 }).catch(() => ({ items: [] as PredictionItem[] })),
      fetchRealtimeInjuriesAndAvailability(domain, recordAdapterTelemetry).catch(
        () => [] as OfficialPlayerAvailability[]
      ),
    ]);

    const feedDomain = domain !== 'all' ? domain : null;
    const rawHeadlines: Array<{
      headline: string;
      source: string;
      publishedAt: number | null;
      url: string | null;
      domain?: string | null;
    }> = [
      ...(espnRss.ok && espnRss.text
        ? parseRssItems(espnRss.text, 'ESPN RSS').map((h) => ({ ...h, domain: feedDomain }))
        : []),
      ...(googleRss.ok && googleRss.text
        ? parseRssItems(googleRss.text, 'Google News Beat/RSS').map((h) => ({ ...h, domain: feedDomain }))
        : []),
      ...(skyRss.ok && skyRss.text
        ? parseRssItems(skyRss.text, 'Sky Sports RSS').map((h) => ({ ...h, domain: 'soccer' }))
        : []),
    ];

    // Add BetsWorker context headlines with strict domain, team-ID, startTs, and player entity scoping
    const lineMovements: Array<{
      eventId: string;
      eventName: string;
      domain?: string | null;
      teams: string[];
      teamIds?: string[];
      players?: string[];
      moveTs: number | null;
      startTs?: number | null;
    }> = [];

    for (const item of workerPreds.items || []) {
      // Only populate moveTs if an actual line/price movement timestamp is recorded on the event;
      // NEVER stamp the batch poll clock (item.prediction.updated / item.updated) onto static lines.
      const recordedMoveTs =
        (item.context as { lineMoveTs?: number | null } | undefined)?.lineMoveTs ?? null;
      const moveTs =
        typeof recordedMoveTs === 'number' && Number.isFinite(recordedMoveTs)
          ? recordedMoveTs
          : null;
      const startTs = item.startTs ?? (item.start ? Date.parse(item.start) : null);
      const eventPlayers = (item.context?.injuries || [])
        .map((inj) => inj.player || '')
        .filter((p) => p.trim().length > 0);
      lineMovements.push({
        eventId: item.id,
        eventName: item.name,
        domain: item.domain || null,
        teams: [item.home?.name || '', item.away?.name || ''].filter(Boolean),
        teamIds: [item.home?.id || '', item.away?.id || ''].filter(Boolean),
        players: eventPlayers,
        moveTs,
        startTs: Number.isFinite(startTs) ? startTs : null,
      });
      for (const n of (item.context?.news || []).slice(0, 2)) {
        rawHeadlines.push({
          headline: n.headline,
          source: n.source || 'BetsWorker Intel',
          publishedAt: n.published ? Date.parse(n.published) || null : null,
          url: n.url ?? null,
          domain: item.domain || null,
        });
      }
    }

    // Build stratified catalysts: preserve both confirmed official/ESPN reports and unconfirmed media/beat rumors
    const officialInjuryCatalysts: NewsCatalystAttribution[] = rtInjuries
      .filter((inj) => inj.status === 'OUT' || inj.status === 'DOUBTFUL' || inj.status === 'QUESTIONABLE')
      .slice(0, 12)
      .map((inj) => {
        const matchedMove = lineMovements.find(
          (m) =>
            (!m.domain || !inj.domain || m.domain.toLowerCase() === inj.domain.toLowerCase()) &&
            m.teams.some((t) => teamNamesMatch(t, inj.team))
        );
        const authenticMoveTs =
          matchedMove?.moveTs != null && inj.updatedAt != null && matchedMove.moveTs > inj.updatedAt
            ? matchedMove.moveTs
            : null;
        const lagSec =
          authenticMoveTs != null && inj.updatedAt != null
            ? Math.round((authenticMoveTs - inj.updatedAt) / 1000)
            : null;
        return {
          id: `rt-cat:${inj.league}:${inj.playerId}`,
          headline: `[OFFICIAL ${inj.league}] ${inj.playerName} (${inj.team}, ${inj.position}) listed ${inj.status} — ${inj.injury}`,
          source: 'Official League Injury Report',
          sourceType: 'official_league',
          confirmed: true,
          publishedAt: inj.updatedAt,
          url: null,
          matchedEventId: matchedMove?.eventId || null,
          matchedEventName: matchedMove?.eventName || null,
          domain: inj.domain,
          lineMoveTs: authenticMoveTs,
          reactionSeconds: lagSec,
          catalystCategory: 'injury',
          summary: inj.detail || `${inj.playerName} official status: ${inj.status} (${inj.injury}).`,
        };
      });

    const attributedRss = attributeNewsCatalysts(rawHeadlines, lineMovements, {
      referenceNowMs: Date.now(),
      maxAgeDays: 14,
      dropStale: true,
    });
    const confirmedItems = [
      ...officialInjuryCatalysts,
      ...attributedRss.filter((c) => c.confirmed),
    ].slice(0, 20);
    const unconfirmedMediaItems = attributedRss
      .filter((c) => !c.confirmed)
      .slice(0, 20);
    catalysts = [...confirmedItems, ...unconfirmedMediaItems].slice(0, 40);
    setCached(cacheKey, catalysts, TIER_TTL_MS.FUTURES_NEWS);
  }

  const qLower = (options?.q || '').trim().toLowerCase();
  const filtered = qLower
    ? catalysts.filter(
        (c) =>
          c.headline.toLowerCase().includes(qLower) ||
          (c.matchedEventName || '').toLowerCase().includes(qLower) ||
          c.source.toLowerCase().includes(qLower)
      )
    : catalysts;

  return {
    catalysts: filtered,
    telemetry: getFeedTelemetrySnapshot(),
  };
}

/**
 * 5b. Game Segments Board (1Q / 1H / F5 / First Score / OT) (`GET /api/segments`)
 */
export async function fetchGameSegmentsBoard(domain = 'all'): Promise<SegmentsBoardResponse> {
  registerOptionalKeyTelemetry();
  const normalizedDomain = (domain || 'all').toLowerCase();
  const sgo = await fetchSportsGameOddsBundle(normalizedDomain, recordAdapterTelemetry).catch(() => ({
    events: [],
    segments: [] as GameSegmentEntry[],
    props: [],
    liveStates: [],
  }));

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    domain: normalizedDomain,
    segments: sgo.segments.slice(0, 50),
    telemetry: getFeedTelemetrySnapshot(),
    disclaimer: DESK_DISCLAIMER,
  };
}

/**
 * 5c. Value Bets & Sharp-vs-Retail +EV Board (`GET /api/value-bets`)
 */
export async function fetchProviderValueBets(
  domain = 'all',
  options?: { includeLive?: boolean; timeZone?: string }
): Promise<ValueBetsResponse> {
  const arb = await buildArbBoard({
    domain,
    includeLive: options?.includeLive ?? false,
    timeZone: options?.timeZone,
  });
  return {
    ok: true,
    generatedAt: arb.generatedAt,
    domain: arb.domain,
    valueBets: arb.valueBets || [],
    sharpEdges: arb.sharpEdges || [],
    telemetry: arb.telemetry,
    disclaimer: DESK_DISCLAIMER,
  };
}

/**
 * 6. Full Telemetry & State Compliance Endpoint (`GET /api/telemetry?state=CA`)
 */
export async function buildTelemetryComplianceReport(
  stateCode?: string | null,
  options?: { geoRegion?: string | null; clientTimeZone?: string | null }
): Promise<TelemetryComplianceResponse> {
  registerOptionalKeyTelemetry();
  const [workerHealth, newsData] = await Promise.all([
    fetchWorkerHealth().catch(() => null),
    fetchAttributedNewsCatalysts({ domain: 'all' }).catch(() => ({
      catalysts: [] as NewsCatalystAttribution[],
      telemetry: [] as FeedTelemetry[],
    })),
  ]);

  const workerTelemetry: FeedTelemetry[] = (workerHealth?.sources || []).map((s) => {
    const lowState = s.state.toLowerCase();
    const isOpenOrFailing =
      lowState === 'open' || lowState === 'down' || lowState === 'tripped' || lowState === 'failing';
    return {
      source: `BetsWorker: ${s.name}`,
      key: `worker_${s.key}`,
      tier: s.tier ?? 1,
      role: s.role,
      status: isOpenOrFailing ? 'open' : lowState === 'healthy' ? 'healthy' : 'degraded',
      configured: true,
      latencyMs: s.lastLatencyMs ?? null,
      ageMs: null,
      isStale: isOpenOrFailing,
      calls: s.calls,
      fails: s.fails,
      note: isOpenOrFailing
        ? `Context/Upstream circuit tripped (${s.state}) — degraded mode active`
        : `Worker circuit: ${s.state}`,
    };
  });

  const groundingState = getGroundingCircuitState();
  workerTelemetry.unshift({
    source: 'Live Web Grounding (HTTP 402 Guard)',
    key: 'live_web_grounding',
    tier: 2,
    role: 'Real-time breaking news & injury web grounding',
    status: groundingState.open ? 'open' : 'healthy',
    configured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    latencyMs: null,
    ageMs: null,
    isStale: groundingState.open,
    calls: 0,
    fails: groundingState.open ? 1 : 0,
    note: groundingState.open
      ? groundingState.alert || 'HTTP 402 billing/credit depletion — degraded mode active'
      : 'Grounding circuit nominal',
  });

  if (workerHealth?.subrequests) {
    const sr = workerHealth.subrequests;
    workerTelemetry.unshift({
      source: 'BetsWorker: Subrequest Budget (N3)',
      key: 'worker_subrequests',
      tier: 1,
      role: 'Subrequest quota & phase telemetry',
      status: sr.exhausted ? 'degraded' : 'healthy',
      configured: true,
      latencyMs: null,
      ageMs: null,
      isStale: false,
      calls: sr.requests,
      fails: sr.exhausted ? 1 : 0,
      note: `Used ${sr.used}/${sr.ceiling} (peak ${sr.peak}, exhausted=${sr.exhausted ? 'yes' : 'no'}, active ${sr.activeRequests})`,
    });
  }

  const effectiveState = resolveEffectiveUserState({
    explicitState: stateCode,
    geoRegion: options?.geoRegion,
    clientTimeZone: options?.clientTimeZone,
    envDefault: process.env.USER_DEFAULT_STATE || null,
  });
  const compliance = checkJurisdictionCompliance(effectiveState);

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    defaultState: effectiveState,
    compliance,
    allStates: listAllJurisdictionRules(),
    telemetry: [...getFeedTelemetrySnapshot(), ...workerTelemetry],
    catalysts: newsData.catalysts.slice(0, 15),
  };
}

/**
 * Joins cross-provider sharp benchmarks onto worker PredictionItems using canonical
 * team_id / normalized team-name matching within a ±15-minute commence_time window
 * (handling neutral-site home/away swaps by flipping benchmark probabilities).
 */
export function attachSharpBenchmarksToItems(
  items: PredictionItem[],
  eventBoards: CrossBookEventAnalysis[]
): PredictionItem[] {
  if (!items.length || !eventBoards.length) return items;

  return items.map((item) => {
    if (!item.home?.name || !item.away?.name || item.domain === 'markets' || item.domain === 'world') {
      return item;
    }
    if (item.odds?.prior && item.sharpBenchmark) return item;

    for (const board of eventBoards) {
      if (!board.sharpBenchmark) continue;
      if (board.domain && item.domain && board.domain !== item.domain) continue;

      let boardHome = board.homeName || '';
      let boardAway = board.awayName || '';
      if ((!boardHome || !boardAway) && board.eventName) {
        const atParts = board.eventName.split(/\s+@\s+|\s+at\s+/i);
        if (atParts.length === 2) {
          boardAway = boardAway || atParts[0].trim();
          boardHome = boardHome || atParts[1].trim();
        } else {
          const vsParts = board.eventName.split(/\s+vs\.?\s+/i);
          if (vsParts.length === 2) {
            boardAway = boardAway || vsParts[0].trim();
            boardHome = boardHome || vsParts[1].trim();
          }
        }
      }
      if (!boardHome || !boardAway) continue;

      const match = matchCanonicalEvent(
        {
          homeTeam: item.home.name,
          awayTeam: item.away.name,
          homeTeamId: item.home.id,
          awayTeamId: item.away.id,
          start: item.start,
          startTs: item.startTs,
        },
        {
          homeTeam: boardHome,
          awayTeam: boardAway,
          homeTeamId: board.homeTeamId,
          awayTeamId: board.awayTeamId,
          start: board.start,
        }
      );

      if (!match.matched) continue;

      const sb = board.sharpBenchmark;
      const orientedHomeProb = match.swapped ? sb.awayNoVigProb : sb.homeNoVigProb;
      const orientedAwayProb = match.swapped ? sb.homeNoVigProb : sb.awayNoVigProb;
      const orientedSpread =
        sb.spreadPoint != null ? (match.swapped ? -sb.spreadPoint : sb.spreadPoint) : null;

      const orientedBenchmark = {
        ...sb,
        homeNoVigProb: orientedHomeProb,
        awayNoVigProb: orientedAwayProb,
        spreadPoint: orientedSpread,
      };

      const isVerifiedSharp = sb.verifiedSharp === true || isVerifiedSharpBook(sb.anchorBook);
      const providerLabel =
        sb.anchorBook === 'pinnacle_mirror'
          ? 'Pinnacle Sharp'
          : sb.anchorBook === 'sgo_fair'
            ? 'SGO Fair Sharp'
            : sb.sourceType === 'consensus_devig'
              ? `Retail Consensus (non-sharp, ${sb.anchorBook})`
              : `Retail (${sb.anchorBook})`;

      const existingOdds = item.odds;
      const hadSharpPrior = Boolean(existingOdds?.prior);
      // Only promote verified sharp benchmarks (Pinnacle / SGO Fair) into odds.prior for +EV grading
      const canBuildPrior = isVerifiedSharp && orientedHomeProb != null && orientedAwayProb != null;
      const nextOdds = existingOdds
        ? {
            ...existingOdds,
            prior:
              existingOdds.prior ??
              (canBuildPrior
                ? {
                    provider: providerLabel,
                    homeMl: probToAmericanOdds(orientedHomeProb),
                    awayMl: probToAmericanOdds(orientedAwayProb),
                    implied: {
                      home: orientedHomeProb,
                      away: orientedAwayProb,
                      vig: sb.vigPct != null ? Number((sb.vigPct / 100).toFixed(4)) : 0.025,
                      method: sb.devigMethod || 'shin',
                    },
                  }
                : undefined),
          }
        : existingOdds;

      // Lift Data Quality by +0.12 (matching worker's second-book/sharp-anchor rubric, capped at 1.0)
      // when a verified sharp consensus benchmark attaches to a previously unbenchmarked candidate.
      const liftedDataQuality =
        canBuildPrior && !hadSharpPrior
          ? Number(Math.min(1, Math.max(0, (item.prediction?.dataQuality ?? 0) + 0.12)).toFixed(2))
          : item.prediction?.dataQuality;

      const nextPrediction =
        item.prediction && liftedDataQuality != null && liftedDataQuality !== item.prediction.dataQuality
          ? { ...item.prediction, dataQuality: liftedDataQuality }
          : item.prediction;

      let nextMarkets = item.markets;
      if (item.markets && liftedDataQuality != null && liftedDataQuality !== item.prediction?.dataQuality) {
        nextMarkets = Object.fromEntries(
          Object.entries(item.markets).map(([k, m]) => [k, m ? { ...m, data_quality: liftedDataQuality } : m])
        );
      }

      return {
        ...item,
        neutralSite: Boolean(item.neutralSite || board.neutralSite),
        venueName: item.venueName || board.venueName || null,
        odds: nextOdds,
        prediction: nextPrediction,
        ...(nextMarkets ? { markets: nextMarkets } : {}),
        sharpBenchmark: orientedBenchmark,
        books: item.books?.length ? item.books : board.books,
      };
    }

    return item;
  });
}
