import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  analyzeCrossBookEfficiency,
  analyzeLiveState,
  attributeNewsCatalysts,
  evaluatePropsAndSgp,
  isWithinPairOddsBounds,
  marketsMatchExactly,
  resolveEffectiveUserState,
} from '../server/predictionsQuant.ts';
import {
  mapInjuryStatusToProp,
  normalizePropMarketType,
  resolveAuthoritativeInjuryStatus,
} from '../server/providerAdapters.ts';
import { filterPropsResponse } from '../server/multiTierFeeds.ts';
import { parseIntent } from '../server/chatbotAgent.ts';
import {
  getGroundingCircuitState,
  isBilling402Error,
  tripGrounding402Circuit,
} from '../server/dvkEngine.ts';
import type {
  BookQuote,
  EvaluatedPlayerProp,
  LiveGameState,
  OfficialPlayerAvailability,
  PropsBoardResponse,
} from '../src/types/sports.ts';
import {
  DEFAULT_USER_STATE,
  STORAGE_KEY_SPLASH_VIEW,
  STORAGE_KEY_USER_STATE,
  US_STATE_OPTIONS,
  loadInitialSurfaceView,
  loadInitialUserState,
  persistSurfaceView,
  persistUserState,
} from '../src/utils/userState.ts';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// ---------------------------------------------------------------------------
// 1a. Exact Market-Key Matching & [-500, +500] Alt-Line / Palp Odds Bounds
// ---------------------------------------------------------------------------
test('1a: Cross-book scanner never pairs team/partial totals with full-game totals and filters -10000 alt-lines', () => {
  assert.equal(
    marketsMatchExactly(
      { marketType: 'team_total', period: 'full_game', participant: 'home' },
      { marketType: 'full_game', period: 'full_game', participant: 'all' }
    ),
    false
  );
  assert.equal(
    marketsMatchExactly(
      { marketType: '1h', period: '1h', participant: 'all' },
      { marketType: 'full_game', period: 'full_game', participant: 'all' }
    ),
    false
  );
  assert.equal(isWithinPairOddsBounds(-10000), false);
  assert.equal(isWithinPairOddsBounds(1200), false);
  assert.equal(isWithinPairOddsBounds(-500), true);
  assert.equal(isWithinPairOddsBounds(500), true);

  const quotes: BookQuote[] = [
    {
      book: 'draftkings',
      providerLabel: 'DraftKings',
      total: {
        point: 114.5,
        overPrice: -110,
        underPrice: -110,
        marketType: 'team_total',
        period: 'full_game',
        participant: 'home',
      },
      updatedAt: 1_700_000_000_000,
      timestampVerified: true,
    },
    {
      book: 'fanduel',
      providerLabel: 'FanDuel',
      total: {
        point: 221,
        overPrice: -110,
        underPrice: -110,
        marketType: 'full_game',
        period: 'full_game',
        participant: 'all',
      },
      updatedAt: 1_700_000_000_000,
      timestampVerified: true,
    },
    {
      book: 'betmgm',
      providerLabel: 'BetMGM',
      total: {
        point: 215,
        overPrice: -10000,
        underPrice: 2500,
        marketType: 'full_game',
        period: 'full_game',
        participant: 'all',
      },
      updatedAt: 1_700_000_000_000,
      timestampVerified: true,
    },
  ];

  const res = analyzeCrossBookEfficiency({
    eventId: 'evt-norm-1',
    eventName: 'Team A @ Team B',
    domain: 'nba',
    league: 'NBA',
    start: '2026-11-29T02:00:00Z',
    homeName: 'Team B',
    awayName: 'Team A',
    quotes,
    nowMs: 1_700_000_000_000,
  });

  assert.equal(res.middles.length, 0, 'Mismatched team_total vs full_game and -10000 alt-line must emit 0 middles');
  assert.equal(res.arbs.length, 0, 'Mismatched team_total vs full_game and -10000 alt-line must emit 0 arbs');
});

// ---------------------------------------------------------------------------
// 1b. Pinnacle / SGO Fair Strict Sharp Anchor (No Retail-vs-Retail +EV)
// ---------------------------------------------------------------------------
test('1b: Soft retail books (DraftKings vs ESPN BET) never grade each other as Sharp Consensus', () => {
  const retailOnly = analyzeCrossBookEfficiency({
    eventId: 'evt-retail-only',
    eventName: 'Team A @ Team B',
    domain: 'nba',
    league: 'NBA',
    start: '2026-11-29T03:00:00Z',
    homeName: 'Team B',
    awayName: 'Team A',
    quotes: [
      {
        book: 'draftkings',
        providerLabel: 'DraftKings',
        moneyline: { homePrice: -135, awayPrice: 115 },
        updatedAt: 1_700_000_000_000,
      },
      {
        book: 'espn',
        providerLabel: 'ESPN BET',
        moneyline: { homePrice: -180, awayPrice: 150 },
        updatedAt: 1_700_000_000_000,
      },
    ],
    nowMs: 1_700_000_000_000,
  });

  assert.equal(retailOnly.sharpBenchmark?.verifiedSharp, false);
  assert.equal(retailOnly.sharpEdges.length, 0, 'Soft retail books must never emit +EV sharpEdges against each other');
});

// ---------------------------------------------------------------------------
// 1c. Fail-Closed Live Latency (Missing oddsUpdatedAt / Odds lag: N/A -> Stale)
// ---------------------------------------------------------------------------
test('1c: analyzeLiveState fails closed on live events when oddsUpdatedAt is null or Odds lag is N/A', () => {
  const liveEvent: LiveGameState = {
    eventId: 'evt-live-1',
    eventName: 'Team A @ Team B',
    domain: 'nba',
    league: 'NBA',
    state: 'in',
    period: 3,
    clock: '06:42',
    homeTeam: 'Team B',
    awayTeam: 'Team A',
    homeScore: 78,
    awayScore: 74,
    possessionTeamId: null,
    possessionTeamName: 'Team B',
    down: null,
    distance: null,
    yardLine: null,
    isRedZone: false,
    lastPlayText: 'Jump shot made',
    lastPlayTs: 1_700_000_000_000,
    oddsUpdatedAt: null,
    oddsLatencyMs: null,
    staleLiveLine: false,
    pregameTotal: 224.5,
    liveTotal: 226.5,
  };

  // Unverified ESPN quote (timestampVerified: false, updatedAt: 0)
  const unverifiedResult = analyzeLiveState(
    liveEvent,
    {
      book: 'espn',
      providerLabel: 'ESPN',
      moneyline: { homePrice: -140, awayPrice: 120 },
      updatedAt: 0,
      timestampVerified: false,
    },
    { nowMs: 1_700_000_005_000 }
  );

  assert.equal(unverifiedResult.oddsUpdatedAt, null);
  assert.equal(unverifiedResult.oddsLatencyMs, null);
  assert.equal(unverifiedResult.staleLiveLine, true, 'Missing timestamp on live game MUST set staleLiveLine=true');
  assert.equal(unverifiedResult.verified, false, 'Missing timestamp on live game MUST set verified=false');

  // Fresh verified quote within lag threshold -> verified=true, staleLiveLine=false
  const freshResult = analyzeLiveState(
    liveEvent,
    {
      book: 'draftkings',
      providerLabel: 'DraftKings',
      moneyline: { homePrice: -140, awayPrice: 120 },
      updatedAt: 1_700_000_002_000,
      timestampVerified: true,
    },
    { nowMs: 1_700_000_005_000 }
  );
  assert.equal(freshResult.staleLiveLine, false);
  assert.equal(freshResult.verified, true);
});

// ---------------------------------------------------------------------------
// 2a. Alt-Line / Combo Prop Lookup Fallback (30+ PRA, 5+ Assists)
// ---------------------------------------------------------------------------
test('2a: Milestone/combo prop queries normalize cleanly and fall back to standard main-line O/U markets', () => {
  assert.equal(normalizePropMarketType('30+ PRA'), 'pra');
  assert.equal(normalizePropMarketType('points + rebounds + assists'), 'pra');
  assert.equal(normalizePropMarketType('5+ Assists'), 'assists');

  const mainLineProps: EvaluatedPlayerProp[] = [
    {
      playerId: 'p-alpha',
      playerName: 'Player Alpha',
      team: 'Team A',
      position: 'G',
      eventName: 'Team A @ Team B',
      domain: 'nba',
      marketType: 'points',
      line: 24.5,
      overPrice: -112,
      underPrice: -108,
      book: 'draftkings',
      injuryStatus: 'ACTIVE',
      seasonAvg: 25.8,
      last5Avg: 27.0,
      blendedProjection: 26.2,
      lineDelta: 1.7,
      overNoVigProb: 0.509,
      underNoVigProb: 0.491,
      voidUsageRisk: false,
      weatherRisk: false,
      riskFlags: [],
      ladderAnomalies: [],
      edgeDirection: 'over',
      ladders: [],
      updatedAt: 1_700_000_000_000,
    },
    {
      playerId: 'p-alpha',
      playerName: 'Player Alpha',
      team: 'Team A',
      position: 'G',
      eventName: 'Team A @ Team B',
      domain: 'nba',
      marketType: 'assists',
      line: 6.5,
      overPrice: -115,
      underPrice: -105,
      book: 'fanduel',
      injuryStatus: 'ACTIVE',
      seasonAvg: 6.9,
      last5Avg: 7.4,
      blendedProjection: 7.1,
      lineDelta: 0.6,
      overNoVigProb: 0.511,
      underNoVigProb: 0.489,
      voidUsageRisk: false,
      weatherRisk: false,
      riskFlags: [],
      ladderAnomalies: [],
      edgeDirection: 'over',
      ladders: [],
      updatedAt: 1_700_000_000_000,
    },
  ];

  const baseBoard: PropsBoardResponse = {
    ok: true,
    generatedAt: new Date().toISOString(),
    domain: 'nba',
    props: mainLineProps,
    sourceNote: 'test',
    telemetry: [],
    disclaimer: 'test',
  };

  // Querying "30+ PRA" when only main-line points & assists exist must NOT return 0 props
  const fallbackRes = filterPropsResponse(baseBoard, mainLineProps, 'Player Alpha', null, '30+ PRA', null);
  assert.equal(fallbackRes.fallbackUsed, true);
  assert.ok(fallbackRes.props.length >= 2, 'Expected main-line O/U fallback props instead of empty 0');
  assert.ok(fallbackRes.props.every((p) => p.isFallbackMainLine === true));
  assert.ok(fallbackRes.fallbackNote && fallbackRes.fallbackNote.includes('main-line'));
});

// ---------------------------------------------------------------------------
// 2b. Official Injury Precedence & Stale Tag Expiration
// ---------------------------------------------------------------------------
test('2b: Official league injury report overrides stale Questionable/DTD tags and preserves PROBABLE', () => {
  assert.equal(mapInjuryStatusToProp('PROBABLE'), 'PROBABLE');
  assert.equal(mapInjuryStatusToProp('Probable'), 'PROBABLE');

  const nowMs = 1_700_000_000_000;
  const officialInjuries: OfficialPlayerAvailability[] = [
    {
      playerId: 'p-1',
      playerName: 'Starter One',
      team: 'Team A',
      league: 'NBA',
      domain: 'nba',
      position: 'G',
      status: 'PROBABLE',
      injury: 'Ankle',
      detail: 'NBA Official Report: Probable (ankle)',
      updatedAt: nowMs - 60_000,
      sourceProvider: 'espn_official',
    },
    {
      playerId: 'p-2',
      playerName: 'Starter Two',
      team: 'Team A',
      league: 'NBA',
      domain: 'nba',
      position: 'F',
      status: 'AVAILABLE',
      injury: 'None',
      detail: 'Cleared to play',
      updatedAt: nowMs - 60_000,
      sourceProvider: 'espn_official',
    },
  ];

  // Official PROBABLE overrides lagging prop-feed QUESTIONABLE
  const r1 = resolveAuthoritativeInjuryStatus({
    playerName: 'Starter One',
    officialInjuries,
    fallbackStatus: 'Questionable',
    fallbackUpdatedAt: nowMs - 3600_000,
    nowMs,
  });
  assert.equal(r1.status, 'PROBABLE');
  assert.equal(r1.authoritative, true);

  // Official AVAILABLE overrides lagging Day-To-Day tag -> ACTIVE
  const r2 = resolveAuthoritativeInjuryStatus({
    playerName: 'Starter Two',
    officialInjuries,
    fallbackStatus: 'Day-To-Day',
    fallbackUpdatedAt: nowMs - 3600_000,
    nowMs,
  });
  assert.equal(r2.status, 'ACTIVE');
  assert.equal(r2.authoritative, true);

  // Stale fallback tag older than 12h expires to ACTIVE when absent from official report
  const r3 = resolveAuthoritativeInjuryStatus({
    playerName: 'Starter Three',
    officialInjuries,
    fallbackStatus: 'Questionable',
    fallbackUpdatedAt: nowMs - 15 * 3600_000,
    nowMs,
  });
  assert.equal(r3.status, 'ACTIVE');
});

// ---------------------------------------------------------------------------
// 2c. Strict RSS Entity-Linking (No Cross-Sport NBA -> NFL / Soccer Leaks)
// ---------------------------------------------------------------------------
test('2c: RSS entity-linking blocks cross-sport mismatches while linking valid same-league catalysts', () => {
  const catalysts = attributeNewsCatalysts(
    [
      {
        headline: 'NBA Injury Report: Phoenix Suns guard listed probable ahead of Boston Celtics clash',
        source: 'ESPN NBA',
        domain: 'nba',
        publishedAt: 1_700_000_000_000,
      },
      {
        headline: 'Premier League: Manchester City striker ruled out with hamstring injury',
        source: 'Sky Sports',
        domain: 'soccer',
        publishedAt: 1_700_000_000_000,
      },
    ],
    [
      {
        eventId: 'evt-nfl-1',
        eventName: 'New England Patriots @ Arizona Cardinals',
        domain: 'nfl',
        teams: ['Arizona Cardinals', 'New England Patriots'],
        moveTs: 1_700_000_001_000,
        moveSummary: 'Spread moved -2.5 to -3.0',
      },
      {
        eventId: 'evt-nba-1',
        eventName: 'Boston Celtics @ Phoenix Suns',
        domain: 'nba',
        teams: ['Phoenix Suns', 'Boston Celtics'],
        moveTs: 1_700_000_001_000,
        moveSummary: 'Total moved 226.5 to 227.5',
      },
    ]
  );

  assert.equal(catalysts[0].matchedEventId, 'evt-nba-1', 'NBA headline must link to NBA game, not NFL');
  assert.equal(catalysts[1].matchedEventId, null, 'Soccer headline must NEVER link to NFL or NBA events');
});

// ---------------------------------------------------------------------------
// 3b. HTTP 402 Billing Circuit Breaker
// ---------------------------------------------------------------------------
test('3b: HTTP 402 billing error detector and circuit breaker track degraded grounding cleanly', () => {
  assert.equal(isBilling402Error(new Error('OpenRouter HTTP 402: Insufficient credits')), true);
  assert.equal(isBilling402Error({ status: 402 }), true);
  assert.equal(isBilling402Error(new Error('HTTP 500 Internal Server Error')), false);

  tripGrounding402Circuit('OpenRouter HTTP 402 test');
  const state = getGroundingCircuitState();
  assert.equal(state.open, true);
  assert.ok(state.reason?.includes('402'));
});

// ---------------------------------------------------------------------------
// 4a. Honest SGP Tax (Suppress When Unpriced, Label Live Book Vig vs Heuristic)
// ---------------------------------------------------------------------------
test('4a: SGP evaluator suppresses tax on unpriced legs and distinguishes live book vig vs heuristic', () => {
  // Unpriced leg -> tax MUST be suppressed (null), never hardcoded ~8.5%
  const unpricedRes = evaluatePropsAndSgp({
    sgpLegs: [
      { label: 'Player A 25+ Points', odds: -110 },
      { label: 'Player A 30+ PRA', odds: null },
    ],
  });
  assert.ok(unpricedRes.sgp);
  assert.equal(unpricedRes.sgp.taxMethod, 'suppressed_unpriced');
  assert.equal(unpricedRes.sgp.unpriced, true);
  assert.equal(unpricedRes.sgp.correlationTaxPct, null);
  assert.equal(unpricedRes.sgp.uncorrelatedCombinedDecimal, null);
  assert.equal(unpricedRes.sgp.unpricedLegs?.length, 1);

  // Fully priced legs + quoted SGP book decimal -> live_book_vig
  const liveVigRes = evaluatePropsAndSgp({
    sgpLegs: [
      { label: 'QB Over 250.5 Passing Yards', odds: -110 },
      { label: 'WR Over 75.5 Receiving Yards', odds: -110 },
    ],
    quotedSgpDecimal: 3.1,
  });
  assert.ok(liveVigRes.sgp);
  assert.equal(liveVigRes.sgp.taxMethod, 'live_book_vig');
  assert.equal(liveVigRes.sgp.unpriced, false);
  assert.ok(typeof liveVigRes.sgp.correlationTaxPct === 'number' && liveVigRes.sgp.correlationTaxPct > 0);

  // Fully priced legs without book SGP quote -> explicitly tagged heuristic_estimate
  const heuristicRes = evaluatePropsAndSgp({
    sgpLegs: [
      { label: 'QB Over 250.5 Passing Yards', odds: -110 },
      { label: 'WR Over 75.5 Receiving Yards', odds: -110 },
    ],
  });
  assert.ok(heuristicRes.sgp);
  assert.equal(heuristicRes.sgp.taxMethod, 'heuristic_estimate');
  assert.equal(heuristicRes.sgp.unpriced, false);
  assert.ok(typeof heuristicRes.sgp.correlationTaxPct === 'number');
});

// ---------------------------------------------------------------------------
// 4b. Neutral-Site Metadata & Unified De-Vigged Fair Probability
// ---------------------------------------------------------------------------
test('4b: Neutral-site flag propagates and sharpBenchmark homeNoVigProb equals lostTruePrice.trueProbHome', () => {
  const neutralRes = analyzeCrossBookEfficiency({
    eventId: 'evt-neutral',
    eventName: 'Team A vs Team B',
    domain: 'ncaab',
    league: 'NCAA Basketball',
    start: '2026-11-29T20:00:00Z',
    homeName: 'Team B',
    awayName: 'Team A',
    neutralSite: true,
    quotes: [
      {
        book: 'pinnacle_mirror',
        providerLabel: 'Pinnacle',
        moneyline: { homePrice: -145, awayPrice: 130 },
        updatedAt: 1_700_000_000_000,
      },
      {
        book: 'draftkings',
        providerLabel: 'DraftKings',
        moneyline: { homePrice: -130, awayPrice: 110 },
        updatedAt: 1_700_000_000_000,
      },
    ],
    nowMs: 1_700_000_000_000,
  });

  assert.equal(neutralRes.neutralSite, true);
  assert.equal(neutralRes.sharpBenchmark?.neutralSite, true);
  assert.ok(neutralRes.sharpBenchmark?.lostTruePrice);
  assert.equal(
    neutralRes.sharpBenchmark.homeNoVigProb,
    neutralRes.sharpBenchmark.lostTruePrice.trueProbHome,
    'De-vigged fair prob and lostTruePrice trueProbHome must match identically (no conflicting percentages)'
  );
  assert.equal(
    neutralRes.sharpBenchmark.awayNoVigProb,
    neutralRes.sharpBenchmark.lostTruePrice.trueProbAway
  );
});

// ---------------------------------------------------------------------------
// 4c. Dynamic Jurisdiction / State Routing (No Hardcoded CA Default)
// ---------------------------------------------------------------------------
test('4c: Phoenix, AZ session resolves to AZ dynamically instead of hardcoded CA', () => {
  assert.equal(resolveEffectiveUserState({ clientTimeZone: 'America/Phoenix' }), 'AZ');
  assert.equal(resolveEffectiveUserState({ geoRegion: 'Arizona' }), 'AZ');
  assert.equal(resolveEffectiveUserState({ geoRegion: 'AZ' }), 'AZ');
  assert.equal(
    resolveEffectiveUserState({ explicitState: 'NY', clientTimeZone: 'America/Phoenix' }),
    'NY'
  );
  assert.equal(resolveEffectiveUserState({}), 'US');

  const intent = parseIntent('Check 30+ PRA and 5+ Assists for Phoenix tonight', {
    clientTimeZone: 'America/Phoenix',
  });
  assert.equal(intent.userState, 'AZ');
  assert.ok(intent.domains.includes('props_sgp'));
  assert.ok(intent.propMarketHint);
});

test('4d: Website jurisdiction defaults to AZ on startup unless explicitly changed by the user', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };

  assert.equal(DEFAULT_USER_STATE, 'AZ');
  assert.equal(US_STATE_OPTIONS[0]?.code, 'AZ');

  // Fresh visit starts at AZ
  assert.equal(loadInitialUserState(mockStorage), 'AZ');

  // Legacy v1 auto-persisted values (e.g. CA or US) do not override the AZ startup default
  store.set('dvk.userState.v1', 'CA');
  assert.equal(loadInitialUserState(mockStorage), 'AZ');

  // Invalid values in v2 storage fall back safely to AZ
  store.set(STORAGE_KEY_USER_STATE, 'US');
  assert.equal(loadInitialUserState(mockStorage), 'AZ');
  store.set(STORAGE_KEY_USER_STATE, 'ZZ');
  assert.equal(loadInitialUserState(mockStorage), 'AZ');

  // Explicit user change persists and is restored on next startup
  const saved = persistUserState('ny', mockStorage);
  assert.equal(saved, 'NY');
  assert.equal(store.get(STORAGE_KEY_USER_STATE), 'NY');
  assert.equal(loadInitialUserState(mockStorage), 'NY');
});

// ---------------------------------------------------------------------------
// 5a. Obsidian Splash Surface Persistence & Stripe Compliance Terminology
// ---------------------------------------------------------------------------
test('5a: Surface view defaults to Obsidian splash landing and persists explicit desk switch', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };

  assert.equal(loadInitialSurfaceView(mockStorage), 'splash');
  persistSurfaceView('desk', mockStorage);
  assert.equal(store.get(STORAGE_KEY_SPLASH_VIEW), 'desk');
  assert.equal(loadInitialSurfaceView(mockStorage), 'desk');
});

test('5b: Pricing, payment, legal, and health components enforce Stripe compliance copy and disclaimer', () => {
  const complianceFiles = [
    'src/components/SplashPricingView.tsx',
    'src/components/PaymentModal.tsx',
    'src/components/LegalComplianceModal.tsx',
    'src/components/dvk/SpecHealthView.tsx',
  ];
  const banned = [/\bhit rate\b/i, /\bneed a hit\b/i, /\bguaranteed\b/i];

  for (const relPath of complianceFiles) {
    const content = readFileSync(relPath, 'utf8');
    for (const pattern of banned) {
      assert.equal(
        pattern.test(content),
        false,
        `Compliance violation (${pattern.source}) found in ${relPath}`,
      );
    }
  }

  const splashContent = readFileSync('src/components/SplashPricingView.tsx', 'utf8');
  const modalContent = readFileSync('src/components/PaymentModal.tsx', 'utf8');
  const requiredDisclosure = 'Informational analytics only (not a sportsbook or financial advice)';
  assert.ok(splashContent.includes(requiredDisclosure), 'SplashPricingView missing required informational disclaimer');
  assert.ok(modalContent.includes(requiredDisclosure), 'PaymentModal missing required informational disclaimer');
});

console.log(`\nAll ${passed} DVKBets audit invariant tests passed.`);
