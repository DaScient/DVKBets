import type {
  EventOdds,
  InjuryContextItem,
  PredictionAlternative,
  PredictionItem,
  PredictionSignal,
} from '../src/types/prediction.ts';
import { enforceMarketIsolationOnItem, isPregameCutoffExpired } from '../src/lib/marketIsolation.ts';
import { evaluateSportMarketDistribution, scoringUnitForSport } from '../src/lib/spec/sportModels.ts';
import { americanToDecimal, multiplicativeDevigTwoWay } from './dvkMath.ts';
import { checkMoneylineSpreadSignSanity, matchTwoWayOutcomes, teamsMatchStrict } from './teamMatching.ts';

/**
 * Faithful Node.js fallback implementation of bets_worker.js's ESPN + FanDuel pipeline.
 * Runs ONLY when sports.aristocles24.workers.dev returns empty/failedDomains (e.g. Cloudflare
 * Worker 50-subrequest limit). Uses strictly allowlisted public ESPN & FanDuel endpoints.
 */

const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports';
const FD_BASE = 'https://sbapi.nj.sportsbook.fanduel.com/api';
const FD_KEY = 'FhMFpcPWXMeyZxOx';
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

interface SportConfig {
  key: string;
  label: string;
  sport: string;
  leagueSlug: string;
  leagueName: string;
  espnPath: string;
  fdPage?: string;
  priors: {
    ha: number;
    total: number;
    marginScale: number;
    spreadScale: number;
    totalScale: number;
    outdoor: boolean;
  };
}

export const SUPPORTED_FALLBACK_SPORTS: Record<string, SportConfig> = {
  nfl: {
    key: 'nfl',
    label: 'NFL',
    sport: 'football',
    leagueSlug: 'nfl',
    leagueName: 'NFL',
    espnPath: 'football/nfl',
    fdPage: 'nfl',
    priors: { ha: 58, total: 45.5, marginScale: 24, spreadScale: 7.5, totalScale: 7.5, outdoor: true },
  },
  ncaaf: {
    key: 'ncaaf',
    label: 'College Football',
    sport: 'football',
    leagueSlug: 'ncaaf',
    leagueName: 'NCAA Football',
    espnPath: 'football/college-football',
    fdPage: 'ncaaf',
    priors: { ha: 62, total: 55, marginScale: 26, spreadScale: 9.0, totalScale: 9.0, outdoor: true },
  },
  nba: {
    key: 'nba',
    label: 'NBA',
    sport: 'basketball',
    leagueSlug: 'nba',
    leagueName: 'NBA',
    espnPath: 'basketball/nba',
    fdPage: 'nba',
    priors: { ha: 62, total: 224, marginScale: 26, spreadScale: 7.0, totalScale: 11.0, outdoor: false },
  },
  ncaab: {
    key: 'ncaab',
    label: 'College Basketball',
    sport: 'basketball',
    leagueSlug: 'ncaab',
    leagueName: "NCAA Men's Basketball",
    espnPath: 'basketball/mens-college-basketball',
    fdPage: 'ncaab',
    priors: { ha: 66, total: 143, marginScale: 28, spreadScale: 6.5, totalScale: 9.5, outdoor: false },
  },
  nhl: {
    key: 'nhl',
    label: 'NHL',
    sport: 'hockey',
    leagueSlug: 'nhl',
    leagueName: 'NHL',
    espnPath: 'hockey/nhl',
    fdPage: 'nhl',
    priors: { ha: 50, total: 6.1, marginScale: 22, spreadScale: 1.5, totalScale: 1.4, outdoor: false },
  },
  mlb: {
    key: 'mlb',
    label: 'MLB',
    sport: 'baseball',
    leagueSlug: 'mlb',
    leagueName: 'MLB',
    espnPath: 'baseball/mlb',
    fdPage: 'mlb',
    priors: { ha: 46, total: 8.6, marginScale: 30, spreadScale: 2.1, totalScale: 2.3, outdoor: true },
  },
};

const domainCache = new Map<string, { items: PredictionItem[]; expiresAt: number }>();
const localEventStore = new Map<string, PredictionItem>();

function applyFallbackCutoff(item: PredictionItem, nowMs = Date.now()): PredictionItem {
  if (
    !isPregameCutoffExpired({
      startTs: item.startTs,
      start: item.start,
      statusState: item.status?.state,
      domain: item.domain,
      nowMs,
    })
  ) {
    return item;
  }
  let nextMarkets = item.markets;
  if (item.markets) {
    nextMarkets = Object.fromEntries(
      Object.entries(item.markets).map(([k, m]) => [k, m ? { ...m, verdict: 'pass' as const, stake_units: 0 } : m])
    );
  }
  return {
    ...item,
    status:
      item.status?.state === 'pre'
        ? { ...item.status, state: 'in', detail: 'LIVE / EXPIRED (cutoff reached)' }
        : item.status,
    ...(nextMarkets ? { markets: nextMarkets } : {}),
    prediction: { ...item.prediction, verdict: 'pass', stakeUnits: 0 },
  };
}

export function getLocalFallbackEventById(id: string): PredictionItem | null {
  const item = localEventStore.get(id);
  return item ? applyFallbackCutoff(item, Date.now()) : null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function round(v: number, digits = 2): number {
  const m = Math.pow(10, digits);
  return Math.round(v * m) / m;
}

function logistic(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

function fmtAmerican(n: number | null | undefined): string | null {
  if (n == null || !Number.isFinite(n)) return null;
  const r = Math.round(n);
  return r > 0 ? `+${r}` : `${r}`;
}

function expectedValue(p: number, american: number, pushProb = 0): number {
  const dec = americanToDecimal(american);
  if (!dec) return -1;
  const pPush = Math.max(0, Math.min(0.5, pushProb));
  const lose = Math.max(0, 1 - p - pPush);
  return p * (dec - 1) - lose;
}

function computeStakeUnits(p: number, american: number, confidence: number, pushProb = 0): number {
  const dec = americanToDecimal(american);
  if (!dec || dec <= 1) return 0;
  const b = dec - 1;
  const pPush = Math.max(0, Math.min(0.5, pushProb));
  const lose = Math.max(0, 1 - p - pPush);
  const kelly = (p * b - lose) / b;
  if (!Number.isFinite(kelly) || kelly <= 0) return 0;
  const scaled = kelly * 0.25 * (confidence / 60) * 10;
  return round(clamp(scaled, 0, 3), 1);
}

function bandFor(confidence: number): { label: string; note: string } {
  if (confidence >= 78) {
    return {
      label: 'high',
      note: 'High conviction — multiple independent signals agree with a live market edge.',
    };
  }
  if (confidence >= 62) {
    return {
      label: 'strong',
      note: 'Strong — corroborated edge, but lineup or market volatility remains.',
    };
  }
  if (confidence >= 45) {
    return {
      label: 'notable',
      note: 'Notable — model and market diverge beyond noise; size down.',
    };
  }
  return {
    label: 'lean',
    note: 'Lean — thin or conflicting evidence; informational only.',
  };
}

function parseRecord(rec?: string | null): { wins: number; losses: number; pct: number | null; games: number } {
  if (!rec) return { wins: 0, losses: 0, pct: null, games: 0 };
  const m = String(rec).match(/^(\d+)-(\d+)(?:-(\d+))?/);
  if (!m) return { wins: 0, losses: 0, pct: null, games: 0 };
  const w = Number(m[1]);
  const l = Number(m[2]);
  const t = Number(m[3] || 0);
  const games = w + l + t;
  if (games <= 0) return { wins: 0, losses: 0, pct: null, games: 0 };
  return { wins: w, losses: l, pct: (w + 0.5 * t) / games, games };
}

function teamKey(name: string): string {
  return (name || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface FdRunner {
  name: string;
  side: string | null;
  american: number | null;
  handicap: number | null;
}

interface FdBoardEntry {
  eventId: string;
  name: string;
  startTs: number;
  url: string;
  markets: Record<string, FdRunner[]>;
}

const FD_WANTED = new Set([
  'MONEY_LINE',
  'MATCH_HANDICAP_(2-WAY)',
  'TOTAL_POINTS_(OVER/UNDER)',
]);

async function fetchJsonSafe(url: string, headers: Record<string, string>, timeoutMs = 8000): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        ...headers,
      },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFanDuelBoard(fdPage: string): Promise<FdBoardEntry[]> {
  const url = `${FD_BASE}/content-managed-page?page=CUSTOM&customPageId=${encodeURIComponent(
    fdPage
  )}&_ak=${FD_KEY}&timezone=America%2FNew_York`;

  const raw = (await fetchJsonSafe(url, { referer: 'https://sportsbook.fanduel.com/' })) as {
    attachments?: {
      events?: Record<string, { name?: string; openDate?: string }>;
      markets?: Record<
        string,
        {
          eventId?: string | number;
          marketType?: string;
          runners?: Array<{
            runnerName?: string;
            runnerStatus?: string;
            handicap?: number;
            result?: { type?: string };
            winRunnerOdds?: {
              americanDisplayOdds?: { americanOdds?: number; americanOddsInt?: number };
            };
          }>;
        }
      >;
    };
  } | null;

  if (!raw?.attachments) return [];
  const eventsMap = raw.attachments.events || {};
  const marketsMap = raw.attachments.markets || {};

  const board = new Map<string, FdBoardEntry>();

  for (const m of Object.values(marketsMap)) {
    if (!m.marketType || !FD_WANTED.has(m.marketType)) continue;
    const evId = String(m.eventId ?? '');
    const ev = eventsMap[evId];
    if (!ev?.name) continue;

    const runners: FdRunner[] = (m.runners || [])
      .filter((r) => r.runnerStatus === 'ACTIVE')
      .map((r) => ({
        name: r.runnerName || '',
        side: r.result?.type || null,
        american:
          r.winRunnerOdds?.americanDisplayOdds?.americanOdds ??
          r.winRunnerOdds?.americanDisplayOdds?.americanOddsInt ??
          null,
        handicap: r.handicap ?? null,
      }));
    if (runners.length < 2) continue;

    const existing = board.get(evId) || {
      eventId: evId,
      name: ev.name,
      startTs: ev.openDate ? Date.parse(ev.openDate) : 0,
      url: `https://sportsbook.fanduel.com/event/${evId}`,
      markets: {},
    };
    existing.markets[m.marketType] = runners;
    board.set(evId, existing);
  }

  return Array.from(board.values());
}

function matchFdEntry(
  homeName: string,
  awayName: string,
  startTs: number,
  board: FdBoardEntry[]
): FdBoardEntry | null {
  for (const entry of board) {
    if (entry.startTs && startTs && Math.abs(entry.startTs - startTs) > 48 * 3600_000) continue;
    const parts = entry.name.split(/\s+(?:@|at|vs\.?|v\.?)\s+/i);
    if (parts.length === 2) {
      const [p1, p2] = parts;
      if (
        (teamsMatchStrict(p1, awayName) && teamsMatchStrict(p2, homeName)) ||
        (teamsMatchStrict(p1, homeName) && teamsMatchStrict(p2, awayName))
      ) {
        return entry;
      }
      continue;
    }
    if (teamsMatchStrict(entry.name, homeName) && teamsMatchStrict(entry.name, awayName)) {
      return entry;
    }
  }
  return null;
}

function buildFdOdds(homeName: string, awayName: string, fdEntry: FdBoardEntry): EventOdds | null {
  const ml = fdEntry.markets.MONEY_LINE || [];
  const mlMatched = matchTwoWayOutcomes(ml, homeName, awayName, {
    getLabel: (r) => r.name || '',
    getSideHint: (r) => (r.side === 'HOME' ? 'home' : r.side === 'AWAY' ? 'away' : null),
  });
  const homeR = mlMatched?.home ?? null;
  const awayR = mlMatched?.away ?? null;

  if (!homeR && !awayR && !fdEntry.markets['TOTAL_POINTS_(OVER/UNDER)']) return null;

  const spreadR = fdEntry.markets['MATCH_HANDICAP_(2-WAY)'] || [];
  const totalR = fdEntry.markets['TOTAL_POINTS_(OVER/UNDER)'] || [];

  const dv = multiplicativeDevigTwoWay(homeR?.american, awayR?.american);
  // CRITICAL: Bind spread runners strictly by canonical team name (no positional side hints)
  const spreadMatched = matchTwoWayOutcomes(spreadR, homeName, awayName, {
    getLabel: (r) => r.name || '',
  });
  const homeSpread = spreadMatched?.home ?? null;
  const awaySpread = spreadMatched?.away ?? null;

  const signCheck = checkMoneylineSpreadSignSanity({
    homeMl: homeR?.american ?? null,
    awayMl: awayR?.american ?? null,
    homeSpread: homeSpread?.handicap ?? null,
    awaySpread: awaySpread?.handicap ?? null,
    homeTeam: homeName,
    awayTeam: awayName,
  });

  const overR =
    totalR.find((r) => r.name.toLowerCase().startsWith('o') || r.side?.toLowerCase() === 'over') ||
    null;
  const underR =
    totalR.find((r) => r.name.toLowerCase().startsWith('u') || r.side?.toLowerCase() === 'under') ||
    null;

  return {
    provider: 'FanDuel',
    url: fdEntry.url,
    homeMl: homeR?.american ?? null,
    awayMl: awayR?.american ?? null,
    implied: dv ? { home: dv.probA, away: dv.probB, vig: dv.vig } : null,
    spread: signCheck.ok ? (homeSpread?.handicap ?? null) : null,
    spreadHomePrice: signCheck.ok ? (homeSpread?.american ?? null) : null,
    spreadAwayPrice: signCheck.ok ? (awaySpread?.american ?? null) : null,
    signMismatch: signCheck.ok ? null : signCheck.reason,
    total: overR?.handicap ?? underR?.handicap ?? null,
    overPrice: overR?.american ?? null,
    underPrice: underR?.american ?? null,
    homeFav: (homeR?.american ?? 0) < (awayR?.american ?? 0),
    source: 'fanduel',
  };
}

function buildEspnEmbeddedOdds(rawOdds: Record<string, unknown> | undefined): EventOdds | null {
  if (!rawOdds) return null;
  const homeTeamOdds = rawOdds.homeTeamOdds as { moneyLine?: number; spreadOdds?: number; favorite?: boolean } | undefined;
  const awayTeamOdds = rawOdds.awayTeamOdds as { moneyLine?: number; spreadOdds?: number } | undefined;
  const homeMl = typeof homeTeamOdds?.moneyLine === 'number' ? homeTeamOdds.moneyLine : null;
  const awayMl = typeof awayTeamOdds?.moneyLine === 'number' ? awayTeamOdds.moneyLine : null;
  const dv = multiplicativeDevigTwoWay(homeMl, awayMl);
  const rawSpread = typeof rawOdds.spread === 'number' ? rawOdds.spread : null;
  const signCheck = checkMoneylineSpreadSignSanity({
    homeMl,
    awayMl,
    homeSpread: rawSpread,
  });
  const spread = signCheck.ok ? rawSpread : null;
  const total = typeof rawOdds.overUnder === 'number' ? rawOdds.overUnder : null;
  const overPrice = typeof rawOdds.overOdds === 'number' ? rawOdds.overOdds : total != null ? -110 : null;
  const underPrice = typeof rawOdds.underOdds === 'number' ? rawOdds.underOdds : total != null ? -110 : null;

  if (homeMl == null && awayMl == null && spread == null && total == null) return null;
  const providerObj = rawOdds.provider as { name?: string } | undefined;

  return {
    provider: providerObj?.name ? `ESPN (${providerObj.name})` : 'ESPN Odds',
    url: null,
    homeMl,
    awayMl,
    implied: dv ? { home: dv.probA, away: dv.probB, vig: dv.vig } : null,
    spread,
    spreadHomePrice: signCheck.ok
      ? (typeof homeTeamOdds?.spreadOdds === 'number' ? homeTeamOdds.spreadOdds : spread != null ? -110 : null)
      : null,
    spreadAwayPrice: signCheck.ok
      ? (typeof awayTeamOdds?.spreadOdds === 'number' ? awayTeamOdds.spreadOdds : spread != null ? -110 : null)
      : null,
    signMismatch: signCheck.ok ? null : signCheck.reason,
    total,
    overPrice,
    underPrice,
    homeFav: Boolean(homeTeamOdds?.favorite),
    source: 'espn',
  };
}

function scoreInjuryList(list: InjuryContextItem[]): number {
  let s = 0;
  for (const i of list) {
    const st = (i.status || '').toLowerCase();
    if (/out|ir|suspension/.test(st)) s += 1;
    else if (/doubt|question|gtd/.test(st)) s += 0.6;
    else if (/day-to-day|probable/.test(st)) s += 0.3;
  }
  return s;
}

function runWorkerEnsemble(
  cfg: SportConfig,
  homeName: string,
  awayName: string,
  homeRecStr: string | null,
  awayRecStr: string | null,
  odds: EventOdds | null,
  statusState: string,
  teamInjuries: InjuryContextItem[] = [],
  neutralSite = false
): PredictionItem['prediction'] {
  const hRec = parseRecord(homeRecStr);
  const aRec = parseRecord(awayRecStr);

  const homeRating = 1500 + ((hRec.pct ?? 0.5) - 0.5) * 420 * Math.min(1, hRec.games / 8);
  const awayRating = 1500 + ((aRec.pct ?? 0.5) - 0.5) * 420 * Math.min(1, aRec.games / 8);
  const ha = neutralSite ? 0 : cfg.priors.ha;

  const eloHomeProb = 1 / (1 + Math.pow(10, -(homeRating + ha - awayRating) / 400));
  const ratingQuality = clamp(Math.min(hRec.games, aRec.games) / 10, 0.15, 0.9);

  const signals: PredictionSignal[] = [];
  let dataPoints = 0;

  signals.push({
    key: 'rating',
    label: 'Season strength (Elo-class)',
    weight: 0.10,
    quality: round(ratingQuality, 2),
    prob: round(eloHomeProb, 3),
    agree: eloHomeProb >= 0.5 ? 'home' : 'away',
    detail: neutralSite
      ? `Neutral site ${Math.round(homeRating)} vs ${Math.round(awayRating)} (0 home adj). Records ${
          homeRecStr || 'n/a'
        } / ${awayRecStr || 'n/a'}.`
      : `Home ${Math.round(homeRating)} vs ${Math.round(awayRating)} (+${ha} home adj). Records ${
          homeRecStr || 'n/a'
        } / ${awayRecStr || 'n/a'}.`,
    samples: [],
  });
  if (hRec.games > 0 && aRec.games > 0) dataPoints++;

  if (hRec.pct != null && aRec.pct != null) {
    const formProb = clamp(0.5 + (hRec.pct - aRec.pct) * 0.45, 0.15, 0.85);
    signals.push({
      key: 'form',
      label: 'Recent form',
      weight: 0.04,
      quality: 0.45,
      prob: round(formProb, 3),
      agree: formProb >= 0.5 ? 'home' : 'away',
      detail: `Season rate ${Math.round(hRec.pct * 100)}% vs ${Math.round(aRec.pct * 100)}%`,
      samples: [],
    });
    dataPoints++;

    const profileProb = clamp(0.5 + (hRec.pct - aRec.pct) * 0.25, 0.25, 0.75);
    signals.push({
      key: 'profile',
      label: 'Scoring profile',
      weight: 0.03,
      quality: 0.4,
      prob: round(profileProb, 3),
      agree: profileProb >= 0.5 ? 'home' : 'away',
      detail: `Scoring rate profile: home ${Math.round(hRec.pct * 100)}% vs away ${Math.round(
        aRec.pct * 100
      )}%.`,
      samples: [],
    });
    dataPoints++;
  }

  const market = odds?.implied || null;
  if (market && odds) {
    signals.push({
      key: 'market',
      label: `Market consensus (${odds.provider})`,
      weight: 0.72,
      quality: round(clamp(1 - (market.vig || 0) * 6, 0.35, 1), 2),
      prob: round(market.home, 3),
      agree: market.home >= 0.5 ? 'home' : 'away',
      detail: `De-vigged ${Math.round(market.home * 100)}% / ${Math.round(market.away * 100)}% (vig ${round(
        (market.vig || 0) * 100,
        1
      )}%) · ML ${fmtAmerican(odds.homeMl)} / ${fmtAmerican(odds.awayMl)}.`,
      samples: [],
    });
    dataPoints++;
  }

  // Calibrated log-odds ensemble pooling (avoids linear probability compression toward 0.50)
  const logit = (p: number) => {
    const c = clamp(p, 0.03, 0.97);
    return Math.log(c / (1 - c));
  };
  const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
  const usable = signals.filter((s) => s.prob != null && (s.weight ?? 0) > 0);
  const wsum = usable.reduce((acc, s) => acc + (s.weight ?? 0) * (0.35 + 0.65 * (s.quality ?? 0.5)), 0);
  let model = market ? clamp(market.home, 0.04, 0.96) : 0.5;
  if (wsum > 0) {
    const weightedLogOdds =
      usable.reduce((acc, s) => acc + logit(s.prob as number) * (s.weight ?? 0) * (0.35 + 0.65 * (s.quality ?? 0.5)), 0) /
      wsum;
    model = clamp(sigmoid(weightedLogOdds), 0.03, 0.97);
  }

  const coverage = clamp(dataPoints / 5, 0, 1);
  const dataQuality = clamp(coverage * 0.6 + (market ? 0.3 : 0), 0.05, 1);
  const shrink = 1 - (1 - dataQuality) * 0.42;
  if (market && Number.isFinite(market.home)) {
    const mAnchor = clamp(market.home, 0.04, 0.96);
    model = clamp(sigmoid((1 - shrink) * logit(mAnchor) + shrink * logit(model)), 0.04, 0.96);
  } else {
    model = clamp(0.5 + (model - 0.5) * shrink, 0.04, 0.96);
  }

  const pickSide: 'home' | 'away' = model >= 0.5 ? 'home' : 'away';
  const voters = usable.filter((s) => s.key !== 'market');
  const agree = voters.filter((s) => s.agree === pickSide).length;
  const dissent = voters.filter((s) => s.agree && s.agree !== pickSide).length;
  const marketAgrees = market ? (market.home >= 0.5 ? 'home' : 'away') === pickSide : null;

  let confidence = 20 + coverage * 22 + Math.min(agree, 4) * 4.5;
  if (market) confidence += 10;
  if (dissent) confidence -= dissent * 5.5;
  if (marketAgrees === false) confidence -= 3;
  if (statusState !== 'pre') confidence -= 6;
  if (odds?.source === 'fanduel') confidence += 4;
  confidence = clamp(confidence, 6, 96);
  if (agree < 2) confidence = Math.min(confidence, 58);

  // Market quotes: ML, Spread, Total (each carries its own two-way de-vigged implied price)
  interface QuoteCandidate {
    market: string;
    pick: string;
    line: number | null;
    price: number;
    prob: number;
    implied: number | null;
    ev: number;
    modelTotal?: number;
  }

  const sportUnit = scoringUnitForSport(cfg.key);

  const quotes: QuoteCandidate[] = [];
  if (odds?.homeMl != null && odds?.awayMl != null) {
    const price = pickSide === 'home' ? odds.homeMl : odds.awayMl;
    const p = pickSide === 'home' ? model : 1 - model;
    const mlImplied = market ? (pickSide === 'home' ? market.home : market.away) : null;
    quotes.push({
      market: 'moneyline',
      pick: pickSide,
      line: null,
      price,
      prob: p,
      implied: mlImplied,
      ev: expectedValue(p, price, 0),
    });
  }

  const rawModelMargin = (homeRating + ha - awayRating) / cfg.priors.marginScale;
  const spreadSigma = Math.max(2.2, cfg.priors.total * 0.16);
  const marketAnchorMargin =
    odds?.spread != null && !odds?.signMismatch
      ? -odds.spread
      : market && Number.isFinite(market.home)
        ? logit(market.home) * spreadSigma * 0.58
        : null;
  const hasReliableRecordSample = hRec.games >= 10 && aRec.games >= 10;
  const isBlowoutInwardPull =
    marketAnchorMargin != null &&
    Math.abs(marketAnchorMargin) >= 1.25 * spreadSigma &&
    Math.abs(rawModelMargin) < Math.abs(marketAnchorMargin);
  const residualSlope = isBlowoutInwardPull ? 0.05 * dataQuality : 0.10 * dataQuality;
  const boundedMarginResidual =
    marketAnchorMargin != null && hasReliableRecordSample
      ? clamp((rawModelMargin - marketAnchorMargin) * residualSlope, -0.25 * spreadSigma, 0.25 * spreadSigma)
      : 0;
  const modelMargin =
    marketAnchorMargin != null ? marketAnchorMargin + boundedMarginResidual : rawModelMargin;

  let spreadPushProb = 0;
  if (odds?.spread != null && !odds?.signMismatch) {
    const edgePts = modelMargin + odds.spread;
    const side = edgePts >= 0 ? 'home' : 'away';
    const spreadLine = side === 'home' ? odds.spread : -odds.spread;
    const spreadMarketType =
      cfg.key === 'nhl' ? 'puck_line' : cfg.key === 'mlb' ? 'run_line' : 'spread';
    const dist = evaluateSportMarketDistribution({
      sportKey: cfg.key,
      marketType: spreadMarketType,
      line: odds.spread,
      side,
      projectedHomeMargin: modelMargin,
      projectedTotal: odds.total ?? cfg.priors.total,
    });
    spreadPushProb = dist.pushProb;
    const price = side === 'home' ? odds.spreadHomePrice : odds.spreadAwayPrice;
    const spreadDv = multiplicativeDevigTwoWay(odds.spreadHomePrice, odds.spreadAwayPrice);
    if (price != null) {
      const p = clamp(dist.winProb, 0.05, 0.95 - spreadPushProb);
      quotes.push({
        market: spreadMarketType,
        pick: side,
        line: spreadLine,
        price,
        prob: p,
        implied: spreadDv ? (side === 'home' ? spreadDv.probA : spreadDv.probB) : null,
        ev: expectedValue(p, price, spreadPushProb),
      });
    }
  }

  const totalInjLoad = scoreInjuryList(teamInjuries);
  const injTotalAdj = -clamp(totalInjLoad * 0.005, 0, 0.04);

  let totalPushProb = 0;
  if (odds?.total != null) {
    // Mirror updated bets_worker.js: anchor 88% to market total + 12% prior, apply combined injury load
    const anchorTotal = odds.total * 0.88 + cfg.priors.total * 0.12;
    const modelTotal = anchorTotal * (1 + injTotalAdj);
    const edgePts = modelTotal - odds.total;
    const side = edgePts >= 0 ? 'over' : 'under';
    const dist = evaluateSportMarketDistribution({
      sportKey: cfg.key,
      marketType: 'total',
      line: odds.total,
      side,
      projectedHomeMargin: modelMargin,
      projectedTotal: modelTotal,
    });
    totalPushProb = dist.pushProb;
    const price = side === 'over' ? odds.overPrice : odds.underPrice;
    const totalDv = multiplicativeDevigTwoWay(odds.overPrice, odds.underPrice);
    if (price != null) {
      const p = clamp(dist.winProb, 0.05, 0.95 - totalPushProb);
      quotes.push({
        market: 'total',
        pick: side,
        line: odds.total,
        price,
        prob: p,
        implied: totalDv ? (side === 'over' ? totalDv.probA : totalDv.probB) : null,
        ev: expectedValue(p, price, totalPushProb),
        modelTotal: round(modelTotal, 1),
      });
    }
  }

  const ranked = quotes.sort((a, b) => b.ev - a.ev);
  const best = ranked[0] || null;
  const mlQuote = quotes.find((q) => q.market === 'moneyline') || null;
  const probability = mlQuote ? mlQuote.prob : model;
  const implied = market ? (pickSide === 'home' ? market.home : market.away) : null;
  const edge = implied != null ? probability - implied : null;
  const chosenImplied = best?.implied ?? null;
  const chosenEdge = best && chosenImplied != null ? best.prob - chosenImplied : null;
  const bestPushProb =
    best?.market === 'total'
      ? totalPushProb
      : best?.market === 'spread' || best?.market === 'puck_line' || best?.market === 'run_line'
        ? spreadPushProb
        : 0;

  for (const s of signals) {
    if (!s.scope) s.scope = 'side';
  }
  let marketSignals: string[] | null = null;
  if (best?.market === 'total' && odds) {
    confidence = Math.min(confidence, 55);
    marketSignals = [];
    const totalDv = multiplicativeDevigTwoWay(odds.overPrice, odds.underPrice);
    if (totalDv) {
      signals.push({
        key: 'totalAnchor',
        label: 'Total market anchor',
        weight: 0.5,
        quality: 0.9,
        prob: round(clamp(totalDv.probA, 0.1, 0.9), 3),
        agree: totalDv.probA > 0.5 ? 'over' : totalDv.probA < 0.5 ? 'under' : best.pick,
        scope: 'total',
        detail: `De-vigged over ${Math.round(totalDv.probA * 100)}% / under ${Math.round(
          totalDv.probB * 100
        )}% at ${odds.total}.`,
        samples: [],
      });
      marketSignals.push('totalAnchor');
    }
    if (totalInjLoad > 0) {
      signals.push({
        key: 'injuryTotal',
        label: 'Combined injury load',
        weight: 0.1,
        quality: 0.8,
        prob: round(clamp(0.5 + injTotalAdj, 0.1, 0.9), 3),
        agree: injTotalAdj < 0 ? 'under' : 'over',
        scope: 'total',
        detail: `${round(totalInjLoad, 1)} availability points across both rosters (${round(
          injTotalAdj * 100,
          2
        )}% scoring adj).`,
        samples: [],
      });
      marketSignals.push('injuryTotal');
    }
  }

  let verdict: 'bet' | 'lean' | 'pass' = 'pass';
  if (best && best.ev > 0.02 && confidence >= 18) verdict = 'bet';
  else if (best && best.ev > -0.01) verdict = 'lean';

  const band = bandFor(confidence);
  const stake =
    best && verdict === 'bet' && statusState === 'pre'
      ? computeStakeUnits(best.prob, best.price, confidence, bestPushProb)
      : 0;

  const pickName =
    best?.pick === 'over'
      ? 'Over'
      : best?.pick === 'under'
        ? 'Under'
        : (best?.pick || pickSide) === 'home'
          ? homeName
          : awayName;

  const isSpreadLike =
    best?.market === 'spread' || best?.market === 'puck_line' || best?.market === 'run_line';

  const selectedSpreadMargin = isSpreadLike
    ? round(best?.pick === 'away' ? -modelMargin : modelMargin, 1)
    : null;
  const spreadEdgePts =
    isSpreadLike && selectedSpreadMargin != null && best?.line != null
      ? round(selectedSpreadMargin + best.line, 1)
      : null;

  const reasoning: string[] = [];
  if (isSpreadLike && selectedSpreadMargin != null && best?.line != null) {
    const marginSigned = `${selectedSpreadMargin > 0 ? '+' : ''}${selectedSpreadMargin}`;
    const signedLine = `${best.line > 0 ? '+' : ''}${best.line}`;
    const marginDesc =
      selectedSpreadMargin < 0
        ? `projected loss by ${Math.abs(selectedSpreadMargin).toFixed(1)} ${sportUnit}`
        : selectedSpreadMargin > 0
          ? `projected win by ${selectedSpreadMargin.toFixed(1)} ${sportUnit}`
          : `projected pick'em`;
    const cushionText =
      spreadEdgePts != null ? ` (${spreadEdgePts > 0 ? '+' : ''}${spreadEdgePts} ${sportUnit} cushion)` : '';
    reasoning.push(
      `${pickName} projected margin ${marginSigned} ${sportUnit} (${marginDesc}) vs posted ${pickName} ${signedLine}${cushionText}.`
    );
  }
  reasoning.push(
    `${pickSide === 'home' ? homeName : awayName} rated ${Math.round(
      probability * 100
    )}% to win by the side ensemble (${agree} independent signals aligned, ${dissent} dissenting)${
      best && best.market !== 'moneyline' ? ` — side read only, the pick is a ${best.market}` : ''
    }.`
  );
  if (market && edge != null) {
    reasoning.push(
      `Market says ${Math.round((implied ?? 0.5) * 100)}% — model ${
        edge >= 0 ? 'disagrees upward' : 'is more cautious'
      } by ${round(Math.abs(edge) * 100, 1)}%.`
    );
  }
  if (best && chosenImplied != null && chosenEdge != null) {
    reasoning.push(
      `Selected ${best.market} de-vig says ${Math.round(chosenImplied * 100)}% — ${round(
        Math.abs(chosenEdge) * 100,
        1
      )}% from the model${bestPushProb > 0 ? ` (push ${(bestPushProb * 100).toFixed(1)}%)` : ''}.`
    );
  }
  if (best?.market === 'total' && best.modelTotal != null) {
    reasoning.push(`Projected total ${best.modelTotal} ${sportUnit} vs posted ${best.line}.`);
  }

  const alternatives: PredictionAlternative[] = ranked.slice(1, 3).map((q) => ({
    market: q.market,
    pick: q.pick,
    line: q.line,
    price: q.price,
    implied: q.implied ?? null,
    ev: round(q.ev, 3),
  }));

  return {
    market: best?.market || 'moneyline',
    pick: best?.pick || pickSide,
    pickName,
    line: best?.line ?? null,
    price: best?.price ?? null,
    american: best ? fmtAmerican(best.price) : null,
    prob: best ? best.prob : model,
    modelHomeProb: model,
    impliedProb: chosenImplied,
    edge: chosenEdge,
    edgePts:
      best?.market === 'total' && best.modelTotal != null && best.line != null
        ? round(best.pick === 'over' ? best.modelTotal - best.line : best.line - best.modelTotal, 1)
        : isSpreadLike && odds?.spread != null
          ? round(best.pick === 'home' ? modelMargin + odds.spread : -(modelMargin + odds.spread), 1)
          : null,
    projectedValue:
      best?.market === 'total'
        ? best.modelTotal ?? null
        : isSpreadLike
          ? round(best.pick === 'away' ? -modelMargin : modelMargin, 1)
          : null,
    ev: best?.ev ?? null,
    confidence: Math.round(confidence),
    band: band.label,
    bandNote: band.note,
    verdict,
    stakeUnits: stake,
    signals,
    marketSignals,
    reasoning,
    conflicts: dissent,
    dataQuality: round(dataQuality, 2),
    modelMargin: round(modelMargin, 1),
    alternatives,
    updated: Date.now(),
  };
}

export async function fetchLocalFallbackDomain(domainKey: string): Promise<PredictionItem[]> {
  const cfg = SUPPORTED_FALLBACK_SPORTS[domainKey.toLowerCase()];
  if (!cfg) return [];

  const cached = domainCache.get(cfg.key);
  if (cached && Date.now() < cached.expiresAt) {
    const now = Date.now();
    return cached.items.map((item) => applyFallbackCutoff(item, now));
  }

  // Fetch ESPN scoreboard + FanDuel board + ESPN injuries in parallel
  const [scoreboardRaw, fdBoard, injuriesRaw] = await Promise.all([
    fetchJsonSafe(`${ESPN_BASE}/${cfg.espnPath}/scoreboard`, {}),
    cfg.fdPage ? fetchFanDuelBoard(cfg.fdPage) : Promise.resolve([]),
    fetchJsonSafe(`${ESPN_BASE}/${cfg.espnPath}/injuries`, {}),
  ]);

  // Index injuries by team name
  const injuriesByTeam = new Map<string, InjuryContextItem[]>();
  const injPayload = injuriesRaw as {
    injuries?: Array<{
      displayName?: string;
      injuries?: Array<{
        status?: string;
        shortComment?: string;
        athlete?: { displayName?: string };
      }>;
    }>;
  } | null;

  for (const teamBlock of injPayload?.injuries || []) {
    const tName = teamKey(teamBlock.displayName || '');
    if (!tName) continue;
    const list: InjuryContextItem[] = (teamBlock.injuries || []).slice(0, 6).map((inj) => ({
      team: teamBlock.displayName,
      player: inj.athlete?.displayName || 'Player',
      status: inj.status || 'Listed',
      detail: inj.shortComment || '',
    }));
    injuriesByTeam.set(tName, list);
  }

  const eventsRaw = (scoreboardRaw as { events?: Array<Record<string, unknown>> } | null)?.events || [];
  const nowIso = new Date().toISOString();
  const items: PredictionItem[] = [];

  for (const rawEv of eventsRaw) {
    const comp = (rawEv.competitions as Array<Record<string, unknown>> | undefined)?.[0];
    if (!comp) continue;
    const competitors = (comp.competitors as Array<Record<string, unknown>> | undefined) || [];
    const homeC = competitors.find((c) => c.homeAway === 'home');
    const awayC = competitors.find((c) => c.homeAway === 'away');
    if (!homeC || !awayC) continue;

    const homeTeam = (homeC.team as Record<string, unknown>) || {};
    const awayTeam = (awayC.team as Record<string, unknown>) || {};
    const homeName = String(homeTeam.displayName || homeTeam.name || 'Home');
    const awayName = String(awayTeam.displayName || awayTeam.name || 'Away');

    const startIso = String(rawEv.date || comp.date || nowIso);
    const startTs = Date.parse(startIso) || Date.now();

    const statusObj = (comp.status as Record<string, unknown>) || {};
    const statusType = (statusObj.type as Record<string, unknown>) || {};
    const statusState = String(statusType.state || 'pre');
    if (statusState === 'post') continue; // Focus on upcoming & live games

    const homeRecs = (homeC.records as Array<{ summary?: string; type?: string }> | undefined) || [];
    const awayRecs = (awayC.records as Array<{ summary?: string; type?: string }> | undefined) || [];
    const homeRec = homeRecs.find((r) => r.type === 'total')?.summary || homeRecs[0]?.summary || null;
    const awayRec = awayRecs.find((r) => r.type === 'total')?.summary || awayRecs[0]?.summary || null;

    // Prefer FanDuel board match, fall back to ESPN embedded odds
    const fdMatch = matchFdEntry(homeName, awayName, startTs, fdBoard);
    const fdOdds = fdMatch ? buildFdOdds(homeName, awayName, fdMatch) : null;
    const espnOddsRaw = (comp.odds as Array<Record<string, unknown>> | undefined)?.[0];
    const odds = fdOdds || buildEspnEmbeddedOdds(espnOddsRaw);

    const teamInjuries = [
      ...(injuriesByTeam.get(teamKey(awayName)) || []).slice(0, 4),
      ...(injuriesByTeam.get(teamKey(homeName)) || []).slice(0, 4),
    ];

    const neutralSite = Boolean(comp.neutralSite);
    const prediction = runWorkerEnsemble(
      cfg,
      homeName,
      awayName,
      homeRec,
      awayRec,
      odds,
      statusState,
      teamInjuries,
      neutralSite
    );

    const venueRaw = comp.venue as { fullName?: string; address?: { city?: string; country?: string } } | undefined;
    const evId = `espn-${cfg.key}-${String(rawEv.id || startTs)}`;

    const sources: PredictionItem['sources'] = [
      {
        name: 'ESPN',
        url: `https://www.espn.com/${cfg.key}/game/_/gameId/${String(rawEv.id || '')}`,
        type: 'fixture',
      },
    ];
    if (odds?.source === 'fanduel') {
      sources.push({ name: 'FanDuel', url: odds.url || null, type: 'market' });
    } else if (odds?.source === 'espn') {
      sources.push({ name: odds.provider, url: null, type: 'market' });
    }

    const item: PredictionItem = {
      id: evId,
      domain: cfg.key,
      domainLabel: cfg.label,
      sport: cfg.sport,
      league: cfg.leagueSlug,
      leagueName: cfg.leagueName,
      region: 'US',
      name: neutralSite ? `${awayName} vs ${homeName}` : `${awayName} @ ${homeName}`,
      neutralSite,
      start: startIso,
      startTs,
      venue: venueRaw?.fullName
        ? {
            name: venueRaw.fullName,
            city: venueRaw.address?.city || null,
            country: venueRaw.address?.country || 'USA',
          }
        : null,
      status: {
        state: statusState,
        completed: Boolean(statusType.completed),
        detail: String(statusType.shortDetail || statusType.detail || 'Scheduled'),
        clock: typeof statusObj.displayClock === 'string' ? statusObj.displayClock : null,
        period: typeof statusObj.period === 'number' ? statusObj.period : null,
      },
      home: {
        id: String(homeTeam.id || ''),
        name: homeName,
        short: String(homeTeam.shortDisplayName || homeTeam.name || homeName),
        abbr: String(homeTeam.abbreviation || ''),
        logo: typeof homeTeam.logo === 'string' ? homeTeam.logo : null,
        record: homeRec,
        form: [],
        score: homeC.score != null ? Number(homeC.score) : null,
        winner: Boolean(homeC.winner),
      },
      away: {
        id: String(awayTeam.id || ''),
        name: awayName,
        short: String(awayTeam.shortDisplayName || awayTeam.name || awayName),
        abbr: String(awayTeam.abbreviation || ''),
        logo: typeof awayTeam.logo === 'string' ? awayTeam.logo : null,
        record: awayRec,
        form: [],
        score: awayC.score != null ? Number(awayC.score) : null,
        winner: Boolean(awayC.winner),
      },
      odds,
      headline: null,
      context: {
        news: [],
        injuries: teamInjuries,
        weather: null,
        marketMeta: null,
        intel: null,
      },
      prediction,
      sources,
      updated: nowIso,
    };

    const isolatedItem = applyFallbackCutoff(enforceMarketIsolationOnItem(item), Date.now());
    items.push(isolatedItem);
    localEventStore.set(isolatedItem.id, isolatedItem);
  }

  domainCache.set(cfg.key, {
    items,
    expiresAt: Date.now() + 120_000,
  });

  return items;
}
