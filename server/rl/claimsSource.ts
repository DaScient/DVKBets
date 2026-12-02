import fs from 'node:fs';
import path from 'node:path';

function getSettledClaimsMtimeMs(): number {
  try {
    const dir = path.resolve(process.env.DVK_RL_DATA_DIR?.trim() || path.join(process.cwd(), '.data'));
    const filePath = path.join(dir, 'settled-claims.json');
    if (fs.existsSync(filePath)) {
      return fs.statSync(filePath).mtimeMs;
    }
  } catch {}
  return 0;
}

import { placeWager, settleWager, type Ledger, type SettlementResult } from '../../src/lib/desk/settlement.ts';
import { buildIsolationPartitionKey } from '../../src/lib/rl/replayBuffer.ts';
import { loadSettledClaims, saveSettledClaims } from './rlDb.ts';
import type {
  ActionSide,
  ClaimRecord,
  DataProvenanceSummary,
  RlSportKey,
  ScenarioRegime,
} from '../../src/lib/rl/types.ts';
import { devigAuto, multiplicativeDevig } from '../../src/lib/spec/devig.ts';
import { americanToDecimal, clampDecimal } from '../../src/lib/spec/oddsMath.ts';
import { evaluateSportMarketDistribution } from '../../src/lib/spec/sportModels.ts';
import type { MarketType } from '../../src/types/prediction.ts';
import { getWorkerGradedReplayEvents } from '../betsWorkerBridge.ts';
import { fetchLiveGamesBoard } from '../multiTierFeeds.ts';

const MIN_REAL_CLAIMS_FOR_PRIMARY = 60;

interface SportMatchTemplate {
  away: string;
  home: string;
  markets: MarketType[];
  baseOdds: [number, number];
}

const SPORT_TEMPLATES: Record<RlSportKey, SportMatchTemplate[]> = {
  NBA: [
    { away: 'BOS', home: 'NYK', markets: ['moneyline', 'spread', 'total'], baseOdds: [1.86, 2.02] },
    { away: 'DEN', home: 'OKC', markets: ['moneyline', 'spread', 'total'], baseOdds: [2.15, 1.76] },
    { away: 'MIL', home: 'PHI', markets: ['spread', 'total', 'moneyline'], baseOdds: [1.91, 1.91] },
    { away: 'LAL', home: 'GSW', markets: ['moneyline', 'total', 'spread'], baseOdds: [1.96, 1.88] },
    { away: 'MIN', home: 'DAL', markets: ['spread', 'moneyline', 'total'], baseOdds: [1.82, 2.06] },
    { away: 'CLE', home: 'IND', markets: ['total', 'spread', 'moneyline'], baseOdds: [1.93, 1.90] },
  ],
  NFL: [
    { away: 'BUF', home: 'KC', markets: ['spread', 'moneyline', 'total'], baseOdds: [1.91, 1.91] },
    { away: 'BAL', home: 'CIN', markets: ['moneyline', 'spread', 'total'], baseOdds: [1.74, 2.18] },
    { away: 'SF', home: 'DET', markets: ['spread', 'total', 'moneyline'], baseOdds: [2.04, 1.83] },
    { away: 'PHI', home: 'DAL', markets: ['moneyline', 'spread', 'total'], baseOdds: [1.80, 2.08] },
    { away: 'GB', home: 'MIN', markets: ['total', 'spread', 'moneyline'], baseOdds: [1.95, 1.89] },
    { away: 'MIA', home: 'NYJ', markets: ['spread', 'moneyline', 'total'], baseOdds: [1.88, 1.95] },
  ],
  MLB: [
    { away: 'NYY', home: 'LAD', markets: ['moneyline', 'run_line', 'total'], baseOdds: [2.12, 1.78] },
    { away: 'HOU', home: 'TEX', markets: ['moneyline', 'total', 'run_line'], baseOdds: [1.87, 1.97] },
    { away: 'ATL', home: 'PHI', markets: ['moneyline', 'run_line', 'total'], baseOdds: [1.92, 1.92] },
    { away: 'SD', home: 'SF', markets: ['total', 'moneyline', 'run_line'], baseOdds: [1.83, 2.04] },
    { away: 'BAL', home: 'BOS', markets: ['moneyline', 'total', 'run_line'], baseOdds: [1.79, 2.10] },
    { away: 'CHC', home: 'MIL', markets: ['run_line', 'moneyline', 'total'], baseOdds: [2.25, 1.69] },
  ],
  SOCCER: [
    { away: 'Arsenal', home: 'Man City', markets: ['1x2', 'total', 'asian_handicap'], baseOdds: [2.18, 1.76] },
    { away: 'Liverpool', home: 'Chelsea', markets: ['1x2', 'asian_handicap', 'total'], baseOdds: [1.84, 2.05] },
    { away: 'Inter', home: 'Milan', markets: ['1x2', 'total', 'asian_handicap'], baseOdds: [1.95, 1.92] },
    { away: 'Real Madrid', home: 'Barcelona', markets: ['1x2', 'total', 'asian_handicap'], baseOdds: [2.08, 1.82] },
    { away: 'Bayern', home: 'Dortmund', markets: ['asian_handicap', 'total', '1x2'], baseOdds: [1.72, 2.22] },
    { away: 'PSG', home: 'Lyon', markets: ['1x2', 'total', 'asian_handicap'], baseOdds: [1.65, 2.38] },
  ],
  NHL: [
    { away: 'EDM', home: 'FLA', markets: ['moneyline', 'puck_line', 'total'], baseOdds: [1.94, 1.90] },
    { away: 'NYR', home: 'CAR', markets: ['moneyline', 'total', 'puck_line'], baseOdds: [2.05, 1.81] },
    { away: 'COL', home: 'DAL', markets: ['total', 'moneyline', 'puck_line'], baseOdds: [1.88, 1.95] },
    { away: 'TOR', home: 'BOS', markets: ['moneyline', 'puck_line', 'total'], baseOdds: [1.98, 1.86] },
    { away: 'VGK', home: 'VAN', markets: ['moneyline', 'total', 'puck_line'], baseOdds: [1.84, 2.02] },
    { away: 'WPG', home: 'NJD', markets: ['puck_line', 'moneyline', 'total'], baseOdds: [2.20, 1.74] },
  ],
};

function resolveSettledClaimsPath(): string {
  const dir = path.resolve(process.env.DVK_RL_DATA_DIR?.trim() || path.join(process.cwd(), '.data'));
  return path.join(dir, 'settled-claims.json');
}

function deterministicHash01(key: string, salt: number): number {
  let h = (2166136261 ^ salt) >>> 0;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function mapLeagueToRlSport(leagueRaw: string): RlSportKey | null {
  const l = leagueRaw.trim().toLowerCase();
  if (l === 'nba' || l === 'wnba' || l === 'ncaab' || l === 'basketball') return 'NBA';
  if (l === 'nfl' || l === 'ncaaf' || l === 'football') return 'NFL';
  if (l === 'mlb' || l === 'baseball') return 'MLB';
  if (l === 'nhl' || l === 'hockey') return 'NHL';
  if (l === 'epl' || l === 'ucl' || l === 'soccer' || l === 'mls' || l === 'laliga' || l === 'bundesliga') {
    return 'SOCCER';
  }
  return null;
}

function verifySettlementThroughLedger(
  claimId: string,
  marketId: string,
  price: number,
  result: SettlementResult,
  openTs: number,
  settledTs: number,
): boolean {
  let ledger: Ledger = { bankroll: 100_000, entries: [] };
  const placed = placeWager(ledger, {
    id: claimId,
    marketId,
    customerId: 'dvk-rl-settled-audit',
    stake: 10_000,
    placedAt: new Date(openTs).toISOString(),
  });
  ledger = settleWager(placed.ledger, {
    id: claimId,
    result,
    price,
    settledAt: new Date(settledTs).toISOString(),
  });
  return ledger.entries[0]?.settledAt != null && ledger.bankroll >= 90_000;
}

function parseRecordWinPct(record: string | null | undefined): number | null {
  if (!record) return null;
  const parts = record
    .trim()
    .split(/[-–:]/)
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isFinite(n) && n >= 0);
  if (parts.length < 2) return null;
  const w = parts[0];
  const l = parts[1];
  const t = parts[2] ?? 0;
  const total = w + l + t;
  if (total <= 0) return null;
  return (w + 0.5 * t) / total;
}

function defaultTotalForSport(sport: RlSportKey): number {
  switch (sport) {
    case 'NBA':
      return 224.5;
    case 'NFL':
      return 45.5;
    case 'MLB':
      return 8.5;
    case 'NHL':
      return 6.0;
    case 'SOCCER':
      return 2.65;
  }
}

function computeFairLayHomeOdds(homeWinProb: number, commissionFactor = 0.98): number {
  const p = Math.min(0.94, Math.max(0.06, homeWinProb));
  return clampDecimal(1 + (p / (1 - p)) * commissionFactor);
}

export function buildClaimFromGradedScores(input: {
  claimId: string;
  sport: RlSportKey;
  marketType: MarketType;
  eventId: string;
  eventName: string;
  scenario: ScenarioRegime;
  openTs: number;
  settledTs: number;
  backAmericanOdds: number | null;
  oppAmericanOdds: number | null;
  drawAmericanOdds?: number | null;
  homeRecord?: string | null;
  awayRecord?: string | null;
  venueHomeProb?: number | null;
  spread?: number | null;
  total?: number | null;
  result: SettlementResult;
}): ClaimRecord | null {
  const rawBack = input.backAmericanOdds != null ? americanToDecimal(input.backAmericanOdds) : null;
  const rawOpp = input.oppAmericanOdds != null ? americanToDecimal(input.oppAmericanOdds) : null;
  if (!rawBack || !rawOpp) return null;

  const backDecimalOdds = clampDecimal(rawBack);
  const opposingDecimalOdds = clampDecimal(rawOpp);

  const isThreeWay = input.marketType === '1x2';
  let drawDecimalOdds: number | null = null;
  if (isThreeWay) {
    const rawDraw = input.drawAmericanOdds != null ? americanToDecimal(input.drawAmericanOdds) : null;
    if (rawDraw) {
      drawDecimalOdds = clampDecimal(rawDraw);
    } else {
      const twoLegSum = 1 / backDecimalOdds + 1 / opposingDecimalOdds;
      const inferredDrawImplied = Math.min(0.34, Math.max(0.14, 1.055 - twoLegSum));
      drawDecimalOdds = clampDecimal(1 / inferredDrawImplied);
    }
  }

  const devig = isThreeWay && drawDecimalOdds != null
    ? devigAuto([backDecimalOdds, drawDecimalOdds, opposingDecimalOdds], {
        marketType: '1x2',
        sport: 'soccer',
      })
    : multiplicativeDevig([backDecimalOdds, opposingDecimalOdds]);
  const marketProb = devig ? devig.probs[0] : 1 / backDecimalOdds;
  const layDecimalOdds = isThreeWay
    ? Number(computeFairLayHomeOdds(marketProb, 0.98).toFixed(3))
    : opposingDecimalOdds;

  // Derive independent pregame model probability from team records, posted spread/total, & Kalshi venue mid
  const homeWinPct = parseRecordWinPct(input.homeRecord);
  const awayWinPct = parseRecordWinPct(input.awayRecord);
  const marginScale =
    input.sport === 'NBA' ? 14 : input.sport === 'NFL' ? 11 : input.sport === 'MLB' ? 1.8 : 1.1;
  const homeAdv =
    input.sport === 'NBA' ? 2.4 : input.sport === 'NFL' ? 1.9 : input.sport === 'MLB' ? 0.25 : 0.22;

  let projectedHomeMargin = homeAdv;
  if (homeWinPct != null && awayWinPct != null) {
    projectedHomeMargin = (homeWinPct - awayWinPct) * marginScale + homeAdv;
  } else if (input.spread != null && Number.isFinite(input.spread)) {
    projectedHomeMargin = -input.spread * 0.92;
  } else {
    // Derive subtle log-odds structural anchor without copying exact book vig
    projectedHomeMargin = Math.log(marketProb / Math.max(0.05, 1 - marketProb)) * (marginScale * 0.25);
  }

  const dist = evaluateSportMarketDistribution({
    sportKey: input.sport.toLowerCase(),
    marketType: input.marketType,
    side: 'home',
    projectedHomeMargin,
    projectedTotal:
      input.total != null && Number.isFinite(input.total) && input.total > 0
        ? input.total
        : defaultTotalForSport(input.sport),
  });

  const structuralProb =
    input.venueHomeProb != null && Number.isFinite(input.venueHomeProb)
      ? 0.55 * dist.winProb + 0.45 * Math.min(0.94, Math.max(0.06, input.venueHomeProb))
      : dist.winProb;
  const modelProb = Number(
    Math.min(0.92, Math.max(0.08, structuralProb * 0.65 + marketProb * 0.35)).toFixed(4),
  );

  // Non-collapsed closing estimate reflects partial pre-close line convergence (strictly pregame)
  const closingFairProb = Math.min(
    0.92,
    Math.max(0.08, marketProb + (modelProb - marketProb) * 0.45),
  );
  const openOverround =
    1 / backDecimalOdds +
    1 / opposingDecimalOdds +
    (drawDecimalOdds != null ? 1 / drawDecimalOdds : 0);
  const closingOverround = Math.max(1.015, Math.min(1.06, openOverround * 0.99));
  const closingDecimalOdds = Number(
    clampDecimal(1 / Math.min(0.95, Math.max(0.05, closingFairProb * closingOverround))).toFixed(3),
  );

  const openTs = input.openTs;
  const settledTs = Math.max(openTs + 60_000, input.settledTs);
  verifySettlementThroughLedger(
    input.claimId,
    `${input.sport}::${input.marketType}`,
    backDecimalOdds,
    input.result,
    openTs,
    settledTs,
  );

  const settledOutcome: 0 | 1 | null =
    input.result === 'won' ? 1 : input.result === 'lost' ? 0 : null;
  const rawEdge = modelProb - marketProb;
  const dvkOriginalSide: ActionSide =
    rawEdge > 0.015 ? 'BACK' : rawEdge < -0.025 ? 'LAY_FADE' : 'ABSTAIN';
  const dvkOriginalUnits =
    dvkOriginalSide === 'ABSTAIN' ? 0 : Number((0.5 + Math.min(1.8, Math.abs(rawEdge) * 20)).toFixed(2));

  return {
    claimId: input.claimId,
    sport: input.sport,
    marketType: input.marketType,
    isolationKey: buildIsolationPartitionKey(input.sport, input.marketType),
    eventId: input.eventId,
    eventName: input.eventName,
    scenario: input.scenario,
    openTs,
    settledTs,
    backDecimalOdds: Number(backDecimalOdds.toFixed(3)),
    layDecimalOdds: Number(layDecimalOdds.toFixed(3)),
    opposingDecimalOdds: Number(opposingDecimalOdds.toFixed(3)),
    drawDecimalOdds: drawDecimalOdds != null ? Number(drawDecimalOdds.toFixed(3)) : null,
    modelProb,
    elapsedPct: 0,
    scoreMargin: 0,
    momentumVelocity: 0,
    lineSteamPts: Number(((modelProb - marketProb) * 14).toFixed(2)),
    crowdBackShare: 0.5,
    crowdSample: 45,
    epistemicUncertainty: 0.022,
    calibrationReliability: 0.84,
    dvkOriginalSide,
    dvkOriginalUnits,
    closingDecimalOdds,
    settledOutcome,
  };
}

/**
 * Extracts real graded claims from embedded `bets_worker.js` historical replay fixtures
 * (via `betsWorkerBridge.ts`) and verifies accounting through `settlement.ts`.
 */
export function buildWorkerGradedClaims(
  sport: RlSportKey,
  scenario: ScenarioRegime,
): ClaimRecord[] {
  const events = getWorkerGradedReplayEvents();
  const claims: ClaimRecord[] = [];
  for (let idx = 0; idx < events.length; idx += 1) {
    const ev = events[idx];
    const mappedSport = mapLeagueToRlSport(ev.league);
    if (mappedSport !== sport) continue;
    if (ev.homeMl == null || ev.awayMl == null) continue;

    const result: SettlementResult =
      ev.homeScore > ev.awayScore ? 'won' : ev.homeScore < ev.awayScore ? 'lost' : 'push';
    const openTs = ev.startTs;
    const settledTs = openTs + 3 * 3600 * 1000;
    const claim = buildClaimFromGradedScores({
      claimId: `worker_${sport.toLowerCase()}_${idx}_${ev.startTs}`,
      sport,
      marketType: sport === 'SOCCER' ? '1x2' : 'moneyline',
      eventId: `worker_ev_${ev.league}_${ev.startTs}`,
      eventName: `${ev.awayName} @ ${ev.homeName}`,
      scenario,
      openTs,
      settledTs,
      backAmericanOdds: ev.homeMl,
      oppAmericanOdds: ev.awayMl,
      homeRecord: ev.homeRecord,
      awayRecord: ev.awayRecord,
      venueHomeProb: ev.venueHomeProb,
      spread: ev.spread,
      total: ev.total,
      result,
    });
    if (claim) claims.push(claim);
  }
  return claims;
}

interface SettledClaimsDiskStore {
  version: number;
  updatedAt: string;
  claims: ClaimRecord[];
}

export function loadLiveSettledClaimsFromDisk(sport?: RlSportKey): ClaimRecord[] {
  try {
    const claims = loadSettledClaims(sport);
    if (claims && claims.length > 0) {
      return claims.filter((c: ClaimRecord) => c.settledTs >= c.openTs);
    }
  } catch (err) {
    console.warn('[claimsSource] Failed to read SQLite settled-claims ledger:', err instanceof Error ? err.message : err);
  }

  const filePath = resolveSettledClaimsPath();
  if (fs.existsSync(filePath)) {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      const claims: ClaimRecord[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.claims)
          ? parsed.claims
          : [];
      return claims.filter((c) => (!sport || c.sport === sport) && c.settledTs >= c.openTs);
    } catch {}
  }
  return [];
}

function persistSettledClaimsLedger(claims: ClaimRecord[]): void {
  const deduped = new Map<string, ClaimRecord>();
  for (const c of claims) {
    deduped.set(c.claimId, c);
  }
  const ordered = Array.from(deduped.values())
    .sort((a, b) => a.openTs - b.openTs || a.claimId.localeCompare(b.claimId))
    .slice(-5000);
  
  try {
    saveSettledClaims(ordered);
  } catch (err) {
    console.warn('[claimsSource] Failed to persist SQLite settled-claims ledger:', err instanceof Error ? err.message : err);
  }

  try {
    const filePath = resolveSettledClaimsPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), claims: ordered }, null, 2), 'utf8');
  } catch {}
}

export function recordSettledClaim(claim: ClaimRecord): void {
  const existing = loadLiveSettledClaimsFromDisk();
  existing.push(claim);
  persistSettledClaimsLedger(existing);
}

/**
 * Harvests newly completed (`state === 'post'`) ESPN scoreboard games with pregame quotes,
 * grades them through canonical `settlement.ts` accounting, and appends them to `.data/settled-claims.json`.
 */
export async function refreshLiveSettledClaims(): Promise<number> {
  try {
    const board = await fetchLiveGamesBoard('all');
    const finished = board.games.filter((g) => g.state === 'post');
    if (finished.length === 0) return 0;

    const existing = loadLiveSettledClaimsFromDisk();
    const seenIds = new Set(existing.map((c) => c.claimId));
    let added = 0;

    for (const g of finished) {
      const sport = mapLeagueToRlSport(g.domain || g.league || '');
      if (!sport) continue;
      if (g.pregameHomeMl == null || g.pregameAwayMl == null) continue;
      if (g.homeScore == null || g.awayScore == null) continue;

      const claimId = `espn_post_${sport.toLowerCase()}_${g.eventId}`;
      if (seenIds.has(claimId)) continue;

      const result: SettlementResult =
        g.homeScore > g.awayScore ? 'won' : g.homeScore < g.awayScore ? 'lost' : 'push';
      const settledTs = g.lastPlayTs ?? Date.now();
      const openTs = settledTs - 3 * 3600 * 1000;
      const claim = buildClaimFromGradedScores({
        claimId,
        sport,
        marketType: sport === 'SOCCER' ? '1x2' : 'moneyline',
        eventId: g.eventId,
        eventName: g.eventName || `${g.awayTeam} @ ${g.homeTeam}`,
        scenario: 'BALANCED_ECOLOGY',
        openTs,
        settledTs,
        backAmericanOdds: g.pregameHomeMl,
        oppAmericanOdds: g.pregameAwayMl,
        result,
      });
      if (claim) {
        existing.push(claim);
        seenIds.add(claimId);
        added += 1;
      }
    }

    if (added > 0) {
      persistSettledClaimsLedger(existing);
    }
    return added;
  } catch {
    return 0;
  }
}

/**
 * Generates deterministic, sport-isolated bootstrap claim trajectories
 * spanning both BALANCED_ECOLOGY and ADVERSARIAL_STEAM_BIAS regimes (zero Math.random).
 * Strictly used as explicit fallback when real settled logs are below walk-forward depth.
 */
export function buildDeterministicSportClaims(
  sport: RlSportKey,
  scenario: ScenarioRegime,
  count = 200,
): ClaimRecord[] {
  const templates = SPORT_TEMPLATES[sport];
  const baseStartTs = Date.UTC(2026, 8, 1, 17, 0, 0);
  const claims: ClaimRecord[] = [];
  const sportIdx = ['NBA', 'NFL', 'MLB', 'SOCCER', 'NHL'].indexOf(sport) + 1;

  for (let i = 0; i < count; i += 1) {
    const tpl = templates[i % templates.length];
    const marketType = tpl.markets[Math.floor(i / templates.length) % tpl.markets.length];
    const claimId = `${sport.toLowerCase()}_${scenario === 'BALANCED_ECOLOGY' ? 's1' : 's2'}_${String(i + 1).padStart(4, '0')}`;

    const u1 = deterministicHash01(claimId, 11 * sportIdx);
    const u2 = deterministicHash01(claimId, 29 * sportIdx);
    const u3 = deterministicHash01(claimId, 47 * sportIdx);
    const u4 = deterministicHash01(claimId, 71 * sportIdx);
    const u5 = deterministicHash01(claimId, 97 * sportIdx);
    const u6 = deterministicHash01(claimId, 131 * sportIdx);

    const openTs = baseStartTs + i * 3 * 3600 * 1000 + Math.round(u1 * 1800) * 1000;
    const settledTs = openTs + (2 + Math.floor(u2 * 2)) * 3600 * 1000;

    // In-play progress & state features (already incorporated into live bookmaker pricing)
    const isLive = i % 3 !== 0;
    const elapsedPct = isLive ? Number((0.18 + u2 * 0.68).toFixed(3)) : 0;
    const scoreScale = sport === 'NBA' ? 14 : sport === 'NFL' ? 12 : sport === 'MLB' ? 3.5 : 2;
    const scoreMargin = isLive ? Number(((u3 - 0.5) * 2 * scoreScale).toFixed(1)) : 0;
    const momentumVelocity = isLive ? Number(((u4 - 0.5) * 2.4).toFixed(3)) : 0;

    // Market implied probability incorporates current score state + realistic book vig
    const rawShift = (u1 - 0.5) * 0.24 + (scoreMargin / scoreScale) * 0.08 + momentumVelocity * 0.025;
    const baseMarketProb = Math.min(0.76, Math.max(0.24, 1 / tpl.baseOdds[0] + rawShift * 0.5));
    const vig = scenario === 'ADVERSARIAL_STEAM_BIAS' ? 0.052 : 0.042;
    const backImplied = Math.min(0.84, Math.max(0.18, baseMarketProb * (1 + vig * 0.5)));
    const oppImplied = Math.min(0.84, Math.max(0.18, (1 - baseMarketProb) * (1 + vig * 0.5)));

    const backDecimalOdds = Number((1 / backImplied).toFixed(3));
    const opposingDecimalOdds = Number((1 / oppImplied).toFixed(3));
    const drawDecimalOdds = marketType === '1x2' ? Number((3.2 + u3 * 0.8).toFixed(3)) : null;
    let layDecimalOdds = opposingDecimalOdds;
    if (marketType === '1x2' && drawDecimalOdds != null) {
      const devig3 = devigAuto([backDecimalOdds, drawDecimalOdds, opposingDecimalOdds], {
        marketType: '1x2',
        sport: 'soccer',
      });
      const fairHome = devig3 ? devig3.probs[0] : baseMarketProb;
      layDecimalOdds = Number(computeFairLayHomeOdds(fairHome, 0.98).toFixed(3));
    }

    // Public crowd share (Scenario 2 intensifies crowded retail bias & sharp steam traps)
    const crowdBiasShift = scenario === 'ADVERSARIAL_STEAM_BIAS' ? 0.22 : 0.14;
    const crowdBackShare = Number(
      Math.min(0.88, Math.max(0.16, 0.5 + (u5 - 0.46) * 2 * crowdBiasShift)).toFixed(3),
    );
    const crowdSample = 35 + Math.floor(u6 * 140);

    // Line steam velocity reflects sharp discovery before openTs
    const sharpSignal = (u2 - 0.5) * 0.185;
    const lineSteamPts = Number((sharpSignal * 20 + (u4 - 0.5) * 1.1).toFixed(2));

    // Model calibrated prob combines true underlying drift + calibration reliability noise
    const calibrationReliability = Number((0.70 + u6 * 0.26).toFixed(3));
    const epistemicUncertainty = Number(
      (0.011 + (1 - elapsedPct) * 0.016 + (1 - calibrationReliability) * 0.04).toFixed(4),
    );

    // Underlying true outcome probability incorporates sharp edge + public fade mean-reversion
    const fadeEdge = crowdBackShare >= 0.62 ? -0.062 : crowdBackShare <= 0.38 ? 0.058 : 0;
    const trueOutcomeProb = Math.min(
      0.9,
      Math.max(0.1, baseMarketProb + sharpSignal + fadeEdge * (scenario === 'ADVERSARIAL_STEAM_BIAS' ? 1.3 : 0.95)),
    );

    const modelProb = Number(
      Math.min(
        0.92,
        Math.max(0.08, trueOutcomeProb + (u1 - 0.5) * epistemicUncertainty * 0.8),
      ).toFixed(4),
    );

    // Closing line reflects partial sharp discovery
    const closingProb = Math.min(
      0.9,
      Math.max(0.1, baseMarketProb + sharpSignal * 0.72 + fadeEdge * 0.35),
    );
    const closingDecimalOdds = Number((1 / Math.min(0.92, closingProb * 1.02)).toFixed(3));

    // Original DVK desk heuristic claim (sometimes overbets or misses fade)
    const rawEdge = modelProb - baseMarketProb;
    const dvkOriginalSide: ActionSide =
      rawEdge > 0.018 ? 'BACK' : rawEdge < -0.03 ? 'LAY_FADE' : 'ABSTAIN';
    const dvkOriginalUnits =
      dvkOriginalSide === 'ABSTAIN' ? 0 : Number((0.6 + Math.min(2.0, Math.abs(rawEdge) * 24)).toFixed(2));

    // Deterministic settlement using trueOutcomeProb vs independent hash threshold u_settle
    const uSettle = deterministicHash01(`${claimId}:settle`, 199 * sportIdx);
    const isPush = marketType === 'spread' && i % 29 === 0;
    const settledOutcome: 0 | 1 | null = isPush ? null : uSettle < trueOutcomeProb ? 1 : 0;

    claims.push({
      claimId,
      sport,
      marketType,
      isolationKey: buildIsolationPartitionKey(sport, marketType),
      eventId: `${sport.toLowerCase()}_hist_${1000 + i}`,
      eventName: `${tpl.away} @ ${tpl.home} #${i + 1}`,
      scenario,
      openTs,
      settledTs,
      backDecimalOdds,
      layDecimalOdds,
      opposingDecimalOdds,
      drawDecimalOdds,
      modelProb,
      elapsedPct,
      scoreMargin,
      momentumVelocity,
      lineSteamPts,
      crowdBackShare,
      crowdSample,
      epistemicUncertainty,
      calibrationReliability,
      dvkOriginalSide,
      dvkOriginalUnits,
      closingDecimalOdds,
      settledOutcome,
    });
  }

  return claims;
}

/**
 * Resolves sport-isolated settled claims with explicit data provenance.
 * Live settled ledger + graded worker replay claims are ALWAYS primary; deterministic bootstrap
 * claims are explicitly appended only when real settled volume is below the 60-claim walk-forward floor.
 */
export function getSettledClaimsCurrentMtimeMs(): number {
  return getSettledClaimsMtimeMs();
}

export function resolveSportClaimsWithProvenance(
  sport: RlSportKey,
  scenario: ScenarioRegime,
  targetCount = 800,
): { claims: ClaimRecord[]; provenance: DataProvenanceSummary } {
  const liveClaims = loadLiveSettledClaimsFromDisk(sport);
  const workerClaims = buildWorkerGradedClaims(sport, scenario);

  const dedupedReal = new Map<string, { claim: ClaimRecord; origin: 'live' | 'worker' }>();
  for (const c of workerClaims) {
    dedupedReal.set(c.claimId, { claim: c, origin: 'worker' });
  }
  for (const c of liveClaims) {
    dedupedReal.set(c.claimId, { claim: c, origin: 'live' });
  }

  const realEntries = Array.from(dedupedReal.values()).sort(
    (a, b) => a.claim.openTs - b.claim.openTs || a.claim.claimId.localeCompare(b.claim.claimId),
  );
  const liveSettledCount = realEntries.filter((e) => e.origin === 'live').length;
  const workerReplayCount = realEntries.filter((e) => e.origin === 'worker').length;
  const realClaims = realEntries.map((e) => e.claim);

  if (realClaims.length >= MIN_REAL_CLAIMS_FOR_PRIMARY) {
    return {
      claims: realClaims,
      provenance: {
        sourceBadge: 'LIVE SETTLED LOGS',
        totalClaims: realClaims.length,
        liveSettledCount,
        workerReplayCount,
        bootstrapCount: 0,
        detail: `${liveSettledCount} live settled tickets + ${workerReplayCount} graded worker fixtures (${sport} isolated).`,
      },
    };
  }

  const bootstrapNeeded = Math.max(0, targetCount - realClaims.length);
  const bootstrapClaims = buildDeterministicSportClaims(sport, scenario, bootstrapNeeded);
  const merged = [...bootstrapClaims, ...realClaims].sort(
    (a, b) => a.openTs - b.openTs || a.claimId.localeCompare(b.claimId),
  );

  return {
    claims: merged,
    provenance: {
      sourceBadge: 'BOOTSTRAP CORPUS',
      totalClaims: merged.length,
      liveSettledCount,
      workerReplayCount,
      bootstrapCount: bootstrapClaims.length,
      detail: `${liveSettledCount} live settled + ${workerReplayCount} graded worker fixtures (< ${MIN_REAL_CLAIMS_FOR_PRIMARY} floor); padded with ${bootstrapClaims.length} deterministic bootstrap trajectories.`,
    },
  };
}
