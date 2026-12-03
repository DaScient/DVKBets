import assert from 'node:assert/strict';
import {
  applyPostGateAuditToItem,
  auditPredictionItem,
} from '../server/dvkMath.ts';
import { attachSharpBenchmarksToItems } from '../server/multiTierFeeds.ts';
import { analyzeCrossBookEfficiency } from '../server/predictionsQuant.ts';
import {
  checkMoneylineSpreadSignSanity,
  isPregameEvent,
  matchCanonicalEvent,
} from '../server/teamMatching.ts';
import {
  isPregameCutoffExpired,
  normalizeIngestedMarketType,
  resolveMarketScopedPayload,
} from '../src/lib/marketIsolation.ts';
import {
  applyEntitlementToRow,
  canUserAccessRelease,
  getRequiredTier,
} from '../server/entitlements.ts';
import {
  evaluateCouponCatalog,
  FIRST_TIME_COUPON_CODE,
  FIRST_TIME_COUPON_EXPIRES_AT_MS,
  isUserEligibleForFirstTimeCoupon,
} from '../server/coupons.ts';
import type { RequestAuthContext } from '../server/membersAuth.ts';
import type { WorkerHealthSummary } from '../src/types/dvk.ts';
import type { PredictionItem } from '../src/types/prediction.ts';
import type { BookQuote } from '../src/types/sports.ts';

function makeBaseItem(overrides: Partial<PredictionItem> = {}): PredictionItem {
  const futureMs = Date.now() + 3 * 3600 * 1000;
  return {
    id: 'nfl_test_kc_buf',
    domain: 'nfl',
    domainLabel: 'NFL',
    league: 'nfl',
    leagueName: 'NFL',
    sport: 'football',
    region: 'US',
    name: 'Buffalo Bills @ Kansas City Chiefs',
    headline: 'Chiefs vs Bills',
    start: new Date(futureMs).toISOString(),
    startTs: futureMs,
    status: { state: 'pre', completed: false, detail: 'Pre-game' },
    venue: { name: 'Arrowhead Stadium', city: 'Kansas City' },
    home: { id: 'kc', name: 'Kansas City Chiefs', abbr: 'KC', record: '10-2' },
    away: { id: 'buf', name: 'Buffalo Bills', abbr: 'BUF', record: '9-3' },
    odds: {
      provider: 'FanDuel',
      source: 'fanduel',
      spread: -3.5,
      total: 48.5,
      homeMl: -175,
      awayMl: 150,
      implied: { home: 0.618, away: 0.382, vig: 0.042 },
    },
    prediction: {
      market: 'moneyline',
      pick: 'home',
      pickName: 'Kansas City Chiefs',
      line: null,
      prob: 0.655,
      modelHomeProb: 0.655,
      impliedProb: 0.618,
      edge: 0.037,
      ev: 0.031,
      price: -175,
      american: '-175',
      stakeUnits: 0.8,
      confidence: 74,
      band: 'strong',
      bandNote: 'Strength-of-signal score',
      verdict: 'bet',
      conflicts: 0,
      dataQuality: 0.9,
      modelMargin: 6.5,
      signals: [
        { key: 'market', label: 'Market Consensus', prob: 0.618, weight: 0.62, quality: 0.95, agree: 'home', detail: 'FanDuel' },
        { key: 'rating', label: 'Power Rating', prob: 0.68, weight: 0.14, quality: 0.85, agree: 'home', detail: 'KC +4.2 Elo' },
        { key: 'form', label: 'Recent Form', prob: 0.66, weight: 0.06, quality: 0.8, agree: 'home', detail: 'KC 4-1 L5' },
        { key: 'injury', label: 'Availability', prob: 0.64, weight: 0.02, quality: 0.8, agree: 'home', detail: 'Clean injury report' },
      ],
      reasoning: ['Kansas City holds home edge'],
      updated: Date.now(),
    },
    context: {
      weather: null,
      injuries: [{ team: 'Kansas City Chiefs', player: 'None', status: 'Healthy' }],
      news: [{ headline: 'Chiefs healthy heading into Sunday' }],
    },
    sources: [{ name: 'FanDuel', type: 'odds' }],
    updated: new Date().toISOString(),
    ...overrides,
  };
}

async function run() {
  const nowMs = Date.now();
  const quoteTimestamp = new Date(nowMs).toISOString();

  // =========================================================================
  // 1. Spread-Sign Sanity Check & Neutral-Site Quarantine
  // =========================================================================
  const badSign = checkMoneylineSpreadSignSanity({
    homeMl: -240,
    awayMl: 195,
    homeSpread: 5.5,
    awaySpread: -5.5,
    homeTeam: 'Kansas City Chiefs',
    awayTeam: 'Buffalo Bills',
  });
  assert.equal(badSign.ok, false, 'Favorite ML with +spread must fail sign sanity check');
  assert.equal(badSign.code, 'SIGN_MISMATCH');

  const goodSign = checkMoneylineSpreadSignSanity({
    homeMl: -240,
    awayMl: 195,
    homeSpread: -5.5,
    awaySpread: 5.5,
    homeTeam: 'Kansas City Chiefs',
    awayTeam: 'Buffalo Bills',
  });
  assert.equal(goodSign.ok, true, 'Consistent favorite ML and -spread must pass sign sanity check');

  const signMismatchItem = makeBaseItem({
    odds: {
      provider: 'FanDuel',
      spread: 4.5, // contradicts homeMl -220!
      total: 47.5,
      homeMl: -220,
      awayMl: 185,
      implied: { home: 0.67, away: 0.33, vig: 0.042 },
    },
    prediction: {
      ...makeBaseItem().prediction,
      market: 'spread',
      pick: 'home',
      pickName: 'Kansas City Chiefs +4.5',
      american: '-110',
      prob: 0.72,
      verdict: 'bet',
      stakeUnits: 2.0,
    },
  });
  const signAudit = auditPredictionItem(signMismatchItem, { quoteTimestamp, nowMs });
  assert.ok(
    signAudit.refusalGates.includes('SIGN_MISMATCH'),
    'auditPredictionItem must quarantine ML/spread sign mismatch'
  );
  assert.equal(signAudit.auditedStatus, 'suppressed');
  assert.equal(signAudit.calibratedStakeUnits, 0);

  const badQuotes: BookQuote[] = [
    {
      book: 'fanduel',
      providerLabel: 'FanDuel',
      sourceProvider: 'test',
      moneyline: { homePrice: -240, awayPrice: 195 },
      spread: { homePoint: 5.5, awayPoint: -5.5, homePrice: -110, awayPrice: -110 },
      updatedAt: nowMs,
    },
    {
      book: 'draftkings',
      providerLabel: 'DraftKings',
      sourceProvider: 'test',
      moneyline: { homePrice: -235, awayPrice: 190 },
      spread: { homePoint: -5.5, awayPoint: 5.5, homePrice: -110, awayPrice: -110 },
      updatedAt: nowMs,
    },
  ];
  const crossAnalysis = analyzeCrossBookEfficiency({
    eventId: 'evt_neutral',
    eventName: 'Buffalo Bills @ Kansas City Chiefs',
    domain: 'nfl',
    league: 'NFL',
    homeName: 'Kansas City Chiefs',
    awayName: 'Buffalo Bills',
    start: new Date(nowMs + 3600_000).toISOString(),
    quotes: badQuotes,
  });
  assert.ok(
    (crossAnalysis.quarantinedQuotes?.length ?? 0) >= 1 &&
      crossAnalysis.quarantinedQuotes!.some(
        (q) => q.book === 'fanduel' && q.market === 'spread' && q.reason.includes('SIGN_MISMATCH')
      ),
    'Cross-book analyzer must quarantine FanDuel sign-mismatched spread before scoring'
  );
  assert.equal(
    crossAnalysis.arbs.filter((a) => a.market === 'spread').length,
    0,
    'Quarantined spread must not create a phantom spread arb'
  );

  // =========================================================================
  // 2. Hard Start-Time / In-Play 60s Cutoff Gate
  // =========================================================================
  const startIn30s = nowMs + 30_000;
  const startIn120s = nowMs + 120_000;
  const started5mAgo = nowMs - 300_000;

  assert.equal(isPregameEvent({ status: 'pre', startTs: startIn30s, nowMs }), false);
  assert.equal(isPregameEvent({ status: 'pre', startTs: started5mAgo, nowMs }), false);
  assert.equal(isPregameEvent({ status: 'pre', startTs: startIn120s, nowMs }), true);

  assert.equal(isPregameCutoffExpired({ startTs: startIn30s, statusState: 'pre', domain: 'nfl', nowMs }), true);
  assert.equal(isPregameCutoffExpired({ startTs: startIn120s, statusState: 'pre', domain: 'nfl', nowMs }), false);

  const expiringItem = makeBaseItem({
    start: new Date(startIn30s).toISOString(),
    startTs: startIn30s,
  });
  const expiringAudit = auditPredictionItem(expiringItem, { quoteTimestamp, nowMs });
  assert.ok(
    expiringAudit.refusalGates.includes('LIVE_OR_EXPIRED'),
    'Event within 60s of kickoff must trigger LIVE_OR_EXPIRED'
  );
  assert.equal(expiringAudit.isExpiredOrLive, true);
  assert.equal(expiringAudit.calibratedStakeUnits, 0);
  assert.notEqual(expiringAudit.auditedStatus, 'qualifies');

  // =========================================================================
  // 3. Upstream Schema Normalization (O/U -> total) & Cross-Provider Matching (±15m)
  // =========================================================================
  assert.equal(
    normalizeIngestedMarketType('market', {
      pick: 'over',
      selection: 'Over 46.5',
      domain: 'nfl',
    }),
    'total',
    'Misclassified O/U total with market_type="market" must normalize to "total"'
  );
  assert.equal(
    normalizeIngestedMarketType('market', {
      pick: 'yes',
      selection: 'Fed cuts 25bps',
      domain: 'markets',
    }),
    'market',
    'Genuine prediction-market event must remain "market"'
  );

  const misclassifiedTotalItem = makeBaseItem({
    prediction: {
      ...makeBaseItem().prediction,
      market: 'market',
      pick: 'over',
      pickName: 'Over 48.5',
      american: '-110',
      prob: 0.56,
      verdict: 'bet',
      // Only side signals, zero total-scoped signals
      signals: [
        { key: 'market', label: 'Market Consensus', prob: 0.52, weight: 0.62, quality: 0.9, agree: 'home', detail: 'FanDuel' },
        { key: 'rating', label: 'Power Rating', prob: 0.65, weight: 0.14, quality: 0.85, agree: 'home', detail: 'KC +4 Elo' },
      ],
    },
  });
  const totalAudit = auditPredictionItem(misclassifiedTotalItem, { quoteTimestamp, nowMs });
  assert.equal(totalAudit.market, 'total', 'Audit must normalize misclassified O/U to total');
  assert.ok(
    totalAudit.refusalGates.includes('NO_TOTAL_SIGNALS'),
    'Normalized O/U with 0 total signals must cleanly refuse with NO_TOTAL_SIGNALS'
  );

  const matchDirect = matchCanonicalEvent(
    { homeTeam: 'Kansas City Chiefs', awayTeam: 'Buffalo Bills', startTs: startIn120s },
    { homeTeam: 'KC Chiefs', awayTeam: 'Bills', startTs: startIn120s + 8 * 60_000 }
  );
  assert.equal(matchDirect.matched, true);
  assert.equal(matchDirect.swapped, false);

  const matchNeutralSwap = matchCanonicalEvent(
    { homeTeam: 'Kansas City Chiefs', awayTeam: 'Buffalo Bills', startTs: startIn120s },
    { homeTeam: 'Buffalo Bills', awayTeam: 'Kansas City Chiefs', startTs: startIn120s - 10 * 60_000 }
  );
  assert.equal(matchNeutralSwap.matched, true, 'Swapped neutral-site teams within ±15m must match');
  assert.equal(matchNeutralSwap.swapped, true);

  const matchOutsideWindow = matchCanonicalEvent(
    { homeTeam: 'Kansas City Chiefs', awayTeam: 'Buffalo Bills', startTs: startIn120s },
    { homeTeam: 'Kansas City Chiefs', awayTeam: 'Buffalo Bills', startTs: startIn120s + 25 * 60_000 }
  );
  assert.equal(matchOutsideWindow.matched, false, 'Events >15m apart must not join');

  const unbenchmarkedItem = makeBaseItem({
    odds: {
      provider: 'ESPN',
      spread: -3.5,
      total: 48.5,
      homeMl: -170,
      awayMl: 145,
      implied: { home: 0.61, away: 0.39, vig: 0.045 },
    },
  });
  const swappedSharpBoard = analyzeCrossBookEfficiency({
    eventId: 'sharp_neutral',
    eventName: 'Kansas City Chiefs @ Buffalo Bills',
    domain: 'nfl',
    league: 'NFL',
    homeName: 'Buffalo Bills', // Swapped!
    awayName: 'Kansas City Chiefs',
    start: unbenchmarkedItem.start,
    quotes: [
      {
        book: 'pinnacle_mirror',
        providerLabel: 'Pinnacle',
        sourceProvider: 'sharp',
        moneyline: { homePrice: 155, awayPrice: -180 }, // Bills +155, Chiefs -180
        spread: { homePoint: 3.5, awayPoint: -3.5, homePrice: -108, awayPrice: -112 },
        updatedAt: nowMs,
      },
    ],
    nowMs,
  });
  const [attachedItem] = attachSharpBenchmarksToItems([unbenchmarkedItem], [swappedSharpBoard]);
  assert.ok(attachedItem.odds?.prior, 'Sharp benchmark must attach across neutral-site swap');
  assert.ok(
    (attachedItem.odds?.prior?.homeMl ?? 0) < -150,
    `Chiefs (home in worker item) must receive favorite ML after swap orientation, got ${attachedItem.odds?.prior?.homeMl}`
  );
  assert.ok(
    (attachedItem.odds?.prior?.implied?.home ?? 0) > 0.6,
    `Chiefs sharp prob must flip from away (>0.60) to home, got ${attachedItem.odds?.prior?.implied?.home}`
  );
  assert.equal(
    attachedItem.sharpBenchmark?.spreadPoint,
    -3.5,
    'Chiefs sharp spread must flip from +3.5 (Bills home) to -3.5 (Chiefs home)'
  );

  // =========================================================================
  // 4. Base Model Calibration Audit (Worker Replay + Heavy Underdog Margin Anchor)
  // =========================================================================
  const workerMod = await import('../bets_worker.js');
  const workerDefault = workerMod.default || workerMod;
  const replayRes = await workerDefault.fetch(
    new Request('http://local/api/replay?fixture=demo-mixed'),
    {},
    { waitUntil: () => {} }
  );
  assert.equal(replayRes.status, 200, 'Worker /api/replay must return 200');
  const replayJson = (await replayRes.json()) as {
    ok: boolean;
    metrics?: { n: number; brier?: number };
    rows?: Array<{ prob: number; event: string }>;
  };
  assert.equal(replayJson.ok, true, 'Offline replay must succeed');
  assert.ok((replayJson.metrics?.n ?? 0) >= 3, 'Offline replay should evaluate fixture events');
  if (replayJson.metrics?.brier != null) {
    assert.ok(
      replayJson.metrics.brier < 0.35,
      `Offline replay Brier score should be calibrated (<0.35), got ${replayJson.metrics.brier}`
    );
  }
  for (const row of replayJson.rows || []) {
    assert.ok(
      row.prob >= 0.05 && row.prob <= 0.95,
      `Base model probability must stay bounded (got ${row.prob} for ${row.event})`
    );
  }

  // =========================================================================
  // 5. Context Feed Circuit Breaker Gate (tsdb / intel / gozaddy)
  // =========================================================================
  const degradedHealth: WorkerHealthSummary = {
    ok: true,
    status: 'degraded',
    engine: 'DVK',
    ts: new Date(nowMs).toISOString(),
    domains: 17,
    leagues: 35,
    fanduelCircuitOpen: false,
    espnCircuitOpen: false,
    sources: [],
    marketCircuitWarning: null,
    contextCircuitOpen: true,
    degradedContextFeeds: ['tsdb', 'intel'],
    contextCircuitWarning: 'Context feeds degraded: tsdb, intel',
  };
  const blindItem = makeBaseItem({
    context: { weather: null, injuries: [], news: [] },
  });
  const blindAudit = auditPredictionItem(blindItem, {
    quoteTimestamp,
    health: degradedHealth,
    nowMs,
  });
  assert.ok(
    blindAudit.refusalGates.includes('CONTEXT_FEED_DEGRADED'),
    'Degraded context feeds + missing event context must trigger CONTEXT_FEED_DEGRADED'
  );
  assert.notEqual(blindAudit.auditedStatus, 'qualifies');
  assert.equal(blindAudit.calibratedStakeUnits, 0);

  // =========================================================================
  // 6. Post-Gate Projection on Live Feed / SSE & UI Margin Copy Normalization
  // =========================================================================
  const outlierItem = makeBaseItem({
    prediction: {
      ...makeBaseItem().prediction,
      prob: 0.91, // extreme 29 pp outlier vs 61.8% market
      edge: 0.292,
      ev: 0.43,
      verdict: 'bet',
      stakeUnits: 3.0,
      dataQuality: 0.9,
    },
  });
  const outlierAudit = auditPredictionItem(outlierItem, { quoteTimestamp, nowMs });
  assert.ok(
    outlierAudit.refusalGates.includes('PALP_OR_MODEL_OUTLIER'),
    'Extreme uncalibrated outlier must fire PALP_OR_MODEL_OUTLIER'
  );
  const gatedOutlier = applyPostGateAuditToItem(outlierItem, outlierAudit);
  assert.notEqual(
    gatedOutlier.prediction.verdict,
    'bet',
    'Post-gate feed payload must NEVER emit BET when PALP_OR_MODEL_OUTLIER fires'
  );
  assert.equal(gatedOutlier.prediction.stakeUnits, 0);
  assert.ok(gatedOutlier.audit?.refusalGates?.includes('PALP_OR_MODEL_OUTLIER'));

  // UI Copy Normalization: selected-team projected margin sign convention
  const awayDogItem = makeBaseItem({
    odds: {
      provider: 'FanDuel',
      spread: -9.5, // Home -9.5 => Away +9.5
      total: 46.5,
      homeMl: -380,
      awayMl: 300,
      implied: { home: 0.77, away: 0.23, vig: 0.042 },
    },
    prediction: {
      ...makeBaseItem().prediction,
      market: 'spread',
      pick: 'away',
      pickName: 'Buffalo Bills +9.5',
      american: '-110',
      prob: 0.56,
      modelMargin: 6.5, // Home projected +6.5 => Selected Away projected -6.5 (loss by 6.5)
      reasoning: [],
    },
  });
  const scopedAway = resolveMarketScopedPayload(awayDogItem);
  const awaySpreadMkt = scopedAway.markets.spread;
  assert.ok(awaySpreadMkt, 'Away spread market must resolve');
  assert.equal(
    awaySpreadMkt.projected_value,
    -6.5,
    'Away underdog projected margin must be expressed from selected team perspective (-6.5 = projected loss by 6.5)'
  );
  assert.equal(awaySpreadMkt.posted_line, 9.5);
  assert.equal(
    awaySpreadMkt.edge_pts,
    3.0,
    'Selected projected margin (-6.5) + posted line (+9.5) must equal +3.0 pts cushion'
  );
  assert.ok(
    awaySpreadMkt.rationale?.[0]?.includes('-6.5'),
    `Rationale must state selected-team signed margin (-6.5), got: ${awaySpreadMkt.rationale?.[0]}`
  );

  const homeFavItem = makeBaseItem({
    odds: {
      provider: 'FanDuel',
      spread: -3.5,
      total: 46.5,
      homeMl: -175,
      awayMl: 150,
      implied: { home: 0.618, away: 0.382, vig: 0.042 },
    },
    prediction: {
      ...makeBaseItem().prediction,
      market: 'spread',
      pick: 'home',
      pickName: 'Kansas City Chiefs -3.5',
      american: '-110',
      prob: 0.57,
      modelMargin: 6.5, // Home projected +6.5 (win by 6.5)
      reasoning: [],
    },
  });
  const scopedHome = resolveMarketScopedPayload(homeFavItem);
  const homeSpreadMkt = scopedHome.markets.spread;
  assert.ok(homeSpreadMkt, 'Home spread market must resolve');
  assert.equal(homeSpreadMkt.projected_value, 6.5);
  assert.equal(homeSpreadMkt.posted_line, -3.5);
  assert.equal(homeSpreadMkt.edge_pts, 3.0);

  // =========================================================================
  // 7. Conviction Tier Entitlements & Server-Side Paywall Redaction
  // =========================================================================
  assert.equal(getRequiredTier(0), 'clubhouse');
  assert.equal(getRequiredTier(79), 'clubhouse');
  assert.equal(getRequiredTier(80), 'sharp');
  assert.equal(getRequiredTier(89), 'sharp');
  assert.equal(getRequiredTier(90), 'apex');
  assert.equal(getRequiredTier(100), 'apex');

  const unauthCtx: RequestAuthContext = {
    authenticated: false,
    operatorBypass: false,
    user: null,
    unlockedReleaseIds: new Set<string>(),
    unlockedReleaseTiers: new Map(),
    recentTransactions: [],
  };

  const apexItem = makeBaseItem({
    id: 'nfl_apex_lock_test',
    prediction: {
      ...makeBaseItem().prediction,
      confidence: 95,
      reasoning: ['Model detects sharp limit move on Chiefs ML'],
    },
  });
  const apexAudit = auditPredictionItem(apexItem, { quoteTimestamp, nowMs });
  const lockedRow = applyEntitlementToRow({ item: apexItem, audit: apexAudit }, unauthCtx);
  assert.equal(lockedRow.item.locked, true);
  assert.equal(lockedRow.item.requiredTier, 'apex');
  assert.equal(lockedRow.audit.pickLabel, 'LOCKED — Unlock Report');
  assert.equal(lockedRow.audit.americanOdds, null);
  assert.equal(lockedRow.audit.calibratedEv, null);
  assert.equal(lockedRow.audit.calibratedStakeUnits, 0);
  assert.equal(lockedRow.item.whyReport, null);
  assert.equal((lockedRow.item.prediction.reasoning ?? []).length, 0);

  const clubhouseCtx: RequestAuthContext = {
    authenticated: true,
    operatorBypass: false,
    user: {
      id: 'user_clubhouse',
      email: 'clubhouse@dvkbets.local',
      subscriptionStatus: 'active',
      sharpCredits: 1,
      apexCredits: 0,
      hasClaimedWelcomePick: true,
    },
    unlockedReleaseIds: new Set<string>(),
    unlockedReleaseTiers: new Map(),
    recentTransactions: [],
  };
  assert.equal(canUserAccessRelease(clubhouseCtx, 'evt_club', 75), true);
  assert.equal(canUserAccessRelease(clubhouseCtx, 'evt_sharp', 85), false);
  assert.equal(canUserAccessRelease(clubhouseCtx, 'evt_apex', 95), false);

  const operatorCtx: RequestAuthContext = {
    authenticated: true,
    operatorBypass: true,
    user: {
      id: 'operator',
      email: 'operator@dvkbets.local',
      subscriptionStatus: 'active',
      sharpCredits: 999,
      apexCredits: 999,
      hasClaimedWelcomePick: false,
    },
    unlockedReleaseIds: new Set<string>(),
    unlockedReleaseTiers: new Map(),
    recentTransactions: [],
  };
  const operatorRow = applyEntitlementToRow({ item: apexItem, audit: apexAudit }, operatorCtx);
  assert.equal(operatorRow.item.locked, false);
  assert.ok(operatorRow.item.whyReport && operatorRow.item.whyReport.matchupSynthesis.length > 0);
  assert.notEqual(operatorRow.audit.pickLabel, 'LOCKED — Unlock Report');

  // =========================================================================
  // 8. HOMIESAZ First-Time Sign-Up Coupon & Lifetime All-Access Entitlements
  // =========================================================================
  const beforeExpiryMs = Date.parse('2026-12-31T23:59:59-08:00');
  const afterExpiryMs = Date.parse('2027-01-01T00:00:00-08:00');
  assert.ok(beforeExpiryMs <= FIRST_TIME_COUPON_EXPIRES_AT_MS);
  assert.ok(afterExpiryMs > FIRST_TIME_COUPON_EXPIRES_AT_MS);

  const validCouponEval = evaluateCouponCatalog('  homiesaz  ', beforeExpiryMs);
  assert.equal(validCouponEval.valid, true);
  assert.equal(validCouponEval.code, FIRST_TIME_COUPON_CODE);
  assert.equal(validCouponEval.expired, false);

  const expiredCouponEval = evaluateCouponCatalog('HOMIESAZ', afterExpiryMs);
  assert.equal(expiredCouponEval.valid, false);
  assert.equal(expiredCouponEval.expired, true);
  assert.equal(expiredCouponEval.reason, 'coupon_expired');

  const bogusCouponEval = evaluateCouponCatalog('FREEFOREVER', beforeExpiryMs);
  assert.equal(bogusCouponEval.valid, false);
  assert.equal(bogusCouponEval.reason, 'invalid_coupon_code');

  const freshCreatedIso = new Date(beforeExpiryMs - 3600_000).toISOString();
  const eligibleNewUser = isUserEligibleForFirstTimeCoupon({
    createdAtIso: freshCreatedIso,
    stripeCustomerId: null,
    subscriptionStatus: 'none',
    hasClaimedWelcomePick: false,
    lifetimeAllAccess: false,
    transactionCount: 0,
    unlockedCount: 0,
    nowMs: beforeExpiryMs,
  });
  assert.equal(eligibleNewUser.eligible, true);

  assert.equal(
    isUserEligibleForFirstTimeCoupon({
      createdAtIso: freshCreatedIso,
      stripeCustomerId: 'cus_prior',
      subscriptionStatus: 'none',
      hasClaimedWelcomePick: false,
      lifetimeAllAccess: false,
      transactionCount: 0,
      unlockedCount: 0,
      nowMs: beforeExpiryMs,
    }).eligible,
    false,
  );
  assert.equal(
    isUserEligibleForFirstTimeCoupon({
      createdAtIso: freshCreatedIso,
      stripeCustomerId: null,
      subscriptionStatus: 'active',
      hasClaimedWelcomePick: false,
      lifetimeAllAccess: false,
      transactionCount: 0,
      unlockedCount: 0,
      nowMs: beforeExpiryMs,
    }).eligible,
    false,
  );
  assert.equal(
    isUserEligibleForFirstTimeCoupon({
      createdAtIso: new Date(beforeExpiryMs - 72 * 3600_000).toISOString(),
      stripeCustomerId: null,
      subscriptionStatus: 'none',
      hasClaimedWelcomePick: false,
      lifetimeAllAccess: false,
      transactionCount: 0,
      unlockedCount: 0,
      nowMs: beforeExpiryMs,
    }).eligible,
    false,
  );

  const lifetimeCtx: RequestAuthContext = {
    authenticated: true,
    operatorBypass: false,
    user: {
      id: 'user_homiesaz_lifetime',
      email: 'homies@dvkbets.local',
      subscriptionStatus: 'active',
      sharpCredits: 0,
      apexCredits: 0,
      hasClaimedWelcomePick: false,
      lifetimeAllAccess: true,
      allAccessCoupon: 'HOMIESAZ',
      allAccessGrantedAt: '2026-12-03T12:00:00.000Z',
    },
    unlockedReleaseIds: new Set<string>(),
    unlockedReleaseTiers: new Map(),
    recentTransactions: [],
  };
  assert.equal(canUserAccessRelease(lifetimeCtx, 'evt_club_life', 65), true);
  assert.equal(canUserAccessRelease(lifetimeCtx, 'evt_sharp_life', 85), true);
  assert.equal(canUserAccessRelease(lifetimeCtx, 'evt_apex_life', 96), true);

  const lifetimeApexRow = applyEntitlementToRow({ item: apexItem, audit: apexAudit }, lifetimeCtx);
  assert.equal(lifetimeApexRow.item.locked, false);
  assert.ok(lifetimeApexRow.item.whyReport && lifetimeApexRow.item.whyReport.matchupSynthesis.length > 0);
  assert.notEqual(lifetimeApexRow.audit.pickLabel, 'LOCKED — Unlock Report');

  console.log('ALL 8 PIPELINE GUARDRAIL CHECKS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
