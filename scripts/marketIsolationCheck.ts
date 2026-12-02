import assert from 'node:assert/strict';
import {
  americanBreakEvenProb,
  buildCanonicalMarketKey,
  devigThreeWay,
  enforceMarketIsolationOnItem,
  filterSignalsForMarket,
  formatMarketEdge,
  getMarketByType,
  resolveMarketScopedPayload,
  validateOddsEvConsistency,
  validatePickCard,
} from '../src/lib/marketIsolation.ts';
import { compactEventForPrompt } from '../server/intelligence.ts';
import { auditPredictionItem } from '../server/dvkMath.ts';
import type { MarketScopedMetrics, PredictionItem } from '../src/types/prediction.ts';

function pass(label: string) {
  console.log(`PASS ${label}`);
}

// Fixture matching the user's exact NFL Bengals vs Commanders example
function makeSampleCrossedWireLegacyItem(): PredictionItem {
  return {
    id: 'nfl_2026_cin_was',
    domain: 'nfl',
    domainLabel: 'NFL',
    sport: 'football',
    league: 'nfl',
    leagueName: 'NFL',
    region: 'US',
    name: 'Washington Commanders at Cincinnati Bengals',
    start: '2026-11-24T01:15:00Z',
    startTs: Date.parse('2026-11-24T01:15:00Z'),
    status: { state: 'pre', completed: false, detail: 'Scheduled' },
    home: { name: 'Cincinnati Bengals', abbr: 'CIN', record: '8-3' },
    away: { name: 'Washington Commanders', abbr: 'WAS', record: '5-6' },
    odds: {
      provider: 'FanDuel',
      homeMl: -290,
      awayMl: 235,
      implied: { home: 0.714, away: 0.286, vig: 0.042 },
      spread: -6.5,
      spreadHomePrice: -110,
      spreadAwayPrice: -110,
      total: 54.5,
      overPrice: -110,
      underPrice: -110,
      source: 'fanduel',
    },
    context: {
      news: [{ headline: 'Bengals offensive line loses starting left tackle', source: 'ESPN' }],
      injuries: [{ team: 'Cincinnati Bengals', player: 'LT Orlando Brown', status: 'OUT' }],
      weather: { tempC: 4, windKph: 28, precipMm: 1.4, code: 61 },
      marketMeta: null,
      intel: null,
    },
    prediction: {
      market: 'total',
      pick: 'under',
      pickName: 'Under',
      line: 54.5,
      price: -110,
      american: '-110',
      prob: 0.54,
      modelHomeProb: 0.66,
      impliedProb: 0.5,
      edge: 0.04,
      edgePts: 2.1,
      projectedValue: 52.4,
      ev: 0.031,
      confidence: 68,
      band: 'strong',
      bandNote: 'Strong — corroborated edge.',
      verdict: 'bet',
      stakeUnits: 0.8,
      // Deliberately mixed legacy signals & reasoning to verify sanitization/isolation
      signals: [
        { key: 'rating', label: 'Season strength (Elo-class)', weight: 0.25, quality: 0.9, prob: 0.66, agree: 'home', scope: 'side', detail: 'Home 1610 vs 1495' },
        { key: 'market', label: 'Market consensus (FanDuel)', weight: 0.4, quality: 0.8, prob: 0.714, agree: 'home', scope: 'side', detail: 'De-vigged 71.4% / 28.6% · ML -290 / +235' },
        { key: 'totalAnchor', label: 'Total market anchor', weight: 0.5, quality: 0.9, prob: 0.5, agree: 'under', scope: 'total', detail: 'De-vigged over 50.0% / under 50.0% at 54.5' },
        { key: 'weatherTotal', label: 'Weather (scoring impact)', weight: 0.1, quality: 0.9, prob: 0.46, agree: 'under', scope: 'total', detail: '28 kph wind, 1.4mm precip — -4.0% scoring adj.' },
        { key: 'injuryTotal', label: 'Combined offensive/roster availability', weight: 0.1, quality: 0.8, prob: 0.48, agree: 'under', scope: 'total', detail: 'Key offensive line absences trim scoring.' },
      ],
      reasoning: [
        'Cincinnati Bengals rated 66% to win by the side ensemble (3 independent signals aligned, 0 dissenting) — side read only, the pick is a total.',
        'Market says 71% — model is more cautious by 5.4 pts.',
        'Projected total 52.4 vs posted 54.5 (+2.1 pts toward Under).',
        'Key offensive line absences and 28 kph wind suppress scoring.',
      ],
      conflicts: 0,
      dataQuality: 0.85,
      modelMargin: 5.2,
      updated: Date.now(),
    },
    sources: [{ name: 'FanDuel', type: 'market' }],
    updated: new Date().toISOString(),
  };
}

// 1. Test Market-Scoped Payload Schema & Legacy Crossed-Wire Sanitization
const legacyItem = makeSampleCrossedWireLegacyItem();
const isolated = enforceMarketIsolationOnItem(legacyItem);
assert.equal(isolated.event_id, 'nfl_2026_cin_was');
assert.equal(isolated.selected_pick?.market_type, 'total');
assert.equal(isolated.selected_pick?.selection, 'Under 54.5');
assert.ok(isolated.markets?.total, 'markets.total must exist');
assert.ok(isolated.markets?.moneyline, 'markets.moneyline must exist');
assert.equal(isolated.markets.total.model_prob, 0.54);
assert.equal(isolated.markets.total.market_devigged_prob, 0.5);
assert.equal(isolated.markets.total.projected_value, 52.4);
assert.equal(isolated.markets.total.posted_line, 54.5);
assert.equal(isolated.markets.total.edge_pts, 2.1);
assert.equal(isolated.markets.moneyline.model_prob, 0.66);
assert.equal(isolated.markets.moneyline.selection, 'Cincinnati Bengals');
pass('enforces market-scoped payload dictionary keyed by market_type');

// 2. Test strict signal & rationale isolation (zero cross-market bleed)
const totalSignalKeys = (isolated.markets.total.signals ?? []).map((s) => s.key);
assert.ok(totalSignalKeys.includes('totalAnchor'));
assert.ok(totalSignalKeys.includes('weatherTotal'));
assert.ok(totalSignalKeys.includes('injuryTotal'));
assert.ok(!totalSignalKeys.includes('rating'), 'total must exclude Elo rating signal');
assert.ok(!totalSignalKeys.includes('market'), 'total must exclude ML consensus signal');

const mlSignalKeys = (isolated.markets.moneyline.signals ?? []).map((s) => s.key);
assert.ok(mlSignalKeys.includes('rating'));
assert.ok(mlSignalKeys.includes('market'));
assert.ok(!mlSignalKeys.includes('totalAnchor'), 'moneyline must exclude totalAnchor');
assert.ok(!mlSignalKeys.includes('weatherTotal'), 'moneyline must exclude weatherTotal');

const totalRationaleText = (isolated.markets.total.rationale ?? []).join(' ');
assert.ok(totalRationaleText.includes('52.4'), 'total rationale includes total projection');
assert.ok(!totalRationaleText.includes('rated 66% to win'), 'total rationale strips ML win% line');
assert.ok(!totalRationaleText.includes('Market says 71%'), 'total rationale strips ML implied% line');
pass('isolates signals and rationale per market_type with zero cross-market bleed');

// 3. Test no fallback to moneyline when total market is missing
const missingTotalPayload = resolveMarketScopedPayload({
  ...isolated,
  selected_pick: { market_type: 'total', selection: 'Under 54.5' },
  markets: { moneyline: isolated.markets.moneyline },
});
assert.equal(getMarketByType(missingTotalPayload, 'total'), null, 'must never fall back to moneyline when total is absent');
pass('never falls back to moneyline probabilities when market_type === "total"');

// 4. Test conditional & sport-specific unit labeling
assert.equal(formatMarketEdge({ market_type: 'total', edge_pts: 2.1, edge_pct: 4.0 }), '+2.1 pts');
assert.equal(formatMarketEdge({ market_type: 'spread', edge_pts: -1.5, edge_pct: -2.0 }), '-1.5 pts');
assert.equal(formatMarketEdge({ market_type: 'puck_line', edge_pts: 0.6 }, 1, 'nhl'), '+0.6 goals');
assert.equal(formatMarketEdge({ market_type: 'run_line', edge_pts: 0.8 }, 1, 'mlb'), '+0.8 runs');
assert.equal(formatMarketEdge({ market_type: 'moneyline', edge_pct: -5.4 }), '-5.4%');
assert.equal(formatMarketEdge({ market_type: '1x2', edge_pct: 3.8 }), '+3.8%');
pass('applies conditional & sport-specific unit formatting (pts/goals/runs for line markets, % for prob markets)');

// 5. Test Pre-Render Assertion Guard: market_type alignment
const mismatchGuard = validatePickCard({
  cardMarketType: 'total',
  barMarketType: 'moneyline',
  rationaleMarketType: 'total',
  market: isolated.markets.total,
});
assert.equal(mismatchGuard.passed, false);
assert.equal(mismatchGuard.flagged_for_review, true);
assert.equal(mismatchGuard.block_strong_conviction, true);
pass('pre-render assertion guard fails on card/bar/rationale market_type mismatch');

// 6. Test Pre-Render Assertion Guard: push-aware EV sign vs break-even implied prob of -110
const be110 = americanBreakEvenProb(-110)!;
assert.ok(Math.abs(be110 - 0.5238095) < 1e-5, '-110 break-even is 52.38%');

const be110WithPush = americanBreakEvenProb(-110, 0.095)!;
assert.ok(Math.abs(be110WithPush - 0.474048) < 1e-4, '-110 break-even with 9.5% push is 47.40%');

const badSignMarket: MarketScopedMetrics = {
  ...isolated.markets.total,
  odds: -110,
  american: '-110',
  model_prob: 0.51, // BELOW 52.38% break-even!
  push_prob: 0,
  ev_pct: 3.2,      // Claims positive EV!
  band: 'strong',
};
const badSignGuard = validatePickCard({
  cardMarketType: 'total',
  barMarketType: 'total',
  rationaleMarketType: 'total',
  market: badSignMarket,
});
assert.equal(badSignGuard.passed, false);
assert.equal(badSignGuard.flagged_for_review, true);
assert.equal(badSignGuard.block_strong_conviction, true);
assert.ok(badSignGuard.reasons.some((r) => r.includes('52.38%')));

const pushValidMarket: MarketScopedMetrics = {
  ...isolated.markets.total,
  market_type: 'spread',
  odds: -110,
  american: '-110',
  model_prob: 0.49,
  push_prob: 0.095, // 49% > 47.40% push-adjusted break-even
  ev_pct: 3.0,
  signals: (isolated.markets.moneyline.signals ?? []).filter((s) => s.key === 'rating').map((s) => ({ ...s, market_type: 'spread' as const })),
};
const pushValidGuard = validatePickCard({
  cardMarketType: 'spread',
  barMarketType: 'spread',
  rationaleMarketType: 'spread',
  market: pushValidMarket,
});
assert.equal(pushValidGuard.passed, true, '49% win prob + 9.5% push at -110 with +3.0% EV is mathematically valid');

const dvkBadCheck = validateOddsEvConsistency({ odds: '-110', modelProb: 51.0, evPct: 3.2, marketType: 'total' });
assert.equal(dvkBadCheck.passed, false);
assert.equal(dvkBadCheck.flagged_for_review, true);

const validGuard = validatePickCard({
  cardMarketType: 'total',
  barMarketType: 'total',
  rationaleMarketType: 'total',
  market: isolated.markets.total, // 54.0% > 52.38% at -110 with +3.1% EV
});
assert.equal(validGuard.passed, true);
assert.equal(validGuard.flagged_for_review, false);
pass('pre-render assertion guard enforces push-aware EV > 0 => model_prob > break-even implied probability');

// 7. Test signal leakage assertion guard
const leakedMarket: MarketScopedMetrics = {
  ...isolated.markets.total,
  signals: [
    ...(isolated.markets.total.signals ?? []),
    { key: 'rating', label: 'Season strength (Elo-class)', weight: 0.25, quality: 0.9, prob: 0.66, agree: 'home', scope: 'moneyline', market_type: 'moneyline', detail: 'Leaked Elo' },
  ],
};
const leakGuard = validatePickCard({
  cardMarketType: 'total',
  barMarketType: 'total',
  rationaleMarketType: 'total',
  market: leakedMarket,
});
assert.equal(leakGuard.passed, false);
assert.equal(leakGuard.flagged_for_review, true);
pass('pre-render assertion guard catches cross-market signal contamination');

// 8. Test LLM prompt feature filtering by active market_type
const totalPrompt = compactEventForPrompt(isolated, null, 'total');
assert.equal(totalPrompt.market, 'total');
assert.equal(totalPrompt.projected_value, 52.4);
assert.equal(totalPrompt.posted_line, 54.5);
assert.equal(totalPrompt.edge_pts, 2.1);
assert.equal(totalPrompt.edgeFormatted, '+2.1 pts');
assert.ok(totalPrompt.weather != null, 'total prompt includes weather');
assert.equal(totalPrompt.newsHeadlines, undefined, 'total prompt excludes side news headlines');
const totalPromptSigs = (totalPrompt.signals as Array<{ key: string }>).map((s) => s.key);
assert.ok(!totalPromptSigs.includes('rating') && !totalPromptSigs.includes('market'));

const mlPrompt = compactEventForPrompt(isolated, null, 'moneyline');
assert.equal(mlPrompt.market, 'moneyline');
assert.equal(mlPrompt.projected_value, undefined);
assert.equal(mlPrompt.edge_pts, undefined);
assert.equal(mlPrompt.weather, undefined, 'moneyline prompt excludes weather-total scoring context');
assert.ok(Array.isArray(mlPrompt.newsHeadlines), 'moneyline prompt includes team news');
const mlPromptSigs = (mlPrompt.signals as Array<{ key: string }>).map((s) => s.key);
assert.ok(mlPromptSigs.includes('rating') && mlPromptSigs.includes('market'));
assert.ok(!mlPromptSigs.includes('totalAnchor') && !mlPromptSigs.includes('weatherTotal'));
pass('filters LLM prompt features strictly by active market_type');

// 9. Verify filterSignalsForMarket handles spread cleanly
const spreadFiltered = filterSignalsForMarket(legacyItem.prediction.signals, 'spread').map((s) => s.key);
assert.ok(spreadFiltered.includes('rating'));
assert.ok(!spreadFiltered.includes('market'), 'spread excludes ML-only consensus');
assert.ok(!spreadFiltered.includes('totalAnchor'), 'spread excludes total-only anchor');
assert.ok(!spreadFiltered.includes('weatherTotal'), 'spread excludes weatherTotal');
pass('spread signal filter excludes both moneyline-only and total-only signals');

// 10. Test 3-way 1x2 Shin de-vigging and canonical market key partitioning
const threeWay = devigThreeWay(-125, 260, 380);
assert.ok(threeWay != null, 'devigThreeWay succeeds on valid 3-way soccer prices');
assert.equal(threeWay.method, 'shin', '3-way soccer uses Shin de-vigging');
assert.ok(Math.abs(threeWay.probHome + threeWay.probDraw + threeWay.probAway - 1) < 1e-4, '3-way probs sum to 1.0');
assert.equal(
  buildCanonicalMarketKey({
    eventId: 'epl_101',
    sportKey: 'soccer',
    marketType: '1x2',
    period: 'regulation_90m',
    lineValue: null,
    selectionSide: 'draw',
  }),
  'epl_101::soccer::1x2::regulation_90m::none::draw'
);
pass('enforces 3-way 1x2 Shin de-vigging and canonical tuple market keying');

// 11. Test provenance & live-state Kelly sizing halts
const fallbackSizedMarket: MarketScopedMetrics = {
  ...isolated.markets.total,
  provenance_tier: 'parity_derived',
  stake_units: 1.2,
};
const provenanceGuard = validatePickCard({
  cardMarketType: 'total',
  barMarketType: 'total',
  rationaleMarketType: 'total',
  market: fallbackSizedMarket,
});
assert.equal(provenanceGuard.passed, false);
assert.equal(provenanceGuard.flagged_for_review, true);

const liveStateGuard = validatePickCard({
  cardMarketType: 'total',
  barMarketType: 'total',
  rationaleMarketType: 'total',
  market: { ...isolated.markets.total, stake_units: 0.8 },
  eventState: 'in',
});
assert.equal(liveStateGuard.passed, false);
assert.equal(liveStateGuard.flagged_for_review, true);
pass('halts positive Kelly sizing on fallback provenance and live in-play pre-game cards');

// 12. Test 3-way soccer 1x2 audit: Shin de-vig < BE, model space isolation, EV/edge consistency, and 80% DQ floor
function makeSoccerThreeWayItem(overrides?: {
  drawMl?: number | null;
  dataQuality?: number;
  threeWayProbs?: { home: number; draw: number; away: number } | null;
  rawHomeProb?: number;
  market?: '1x2' | 'moneyline';
}): PredictionItem {
  const drawMl = overrides?.drawMl === undefined ? 330 : overrides.drawMl;
  const dq = overrides?.dataQuality ?? 0.88;
  const rawHome = overrides?.rawHomeProb ?? 0.68;
  const threeWayProbs = overrides?.threeWayProbs === undefined
    ? { home: rawHome, draw: 0.2, away: Number((1 - rawHome - 0.2).toFixed(4)) }
    : overrides.threeWayProbs;
  const market = overrides?.market ?? '1x2';
  const item: PredictionItem = {
    id: 'ucl_2026_benfica_feyenoord',
    domain: 'ucl',
    domainLabel: 'UEFA Champions League',
    sport: 'soccer',
    league: 'ucl',
    leagueName: 'UEFA Champions League',
    region: 'EU',
    name: 'Feyenoord at Benfica',
    start: '2026-11-25T20:00:00Z',
    startTs: Date.parse('2026-11-25T20:00:00Z'),
    status: { state: 'pre', completed: false, detail: 'Scheduled' },
    home: { name: 'Benfica', abbr: 'SLB', record: '9-1-1' },
    away: { name: 'Feyenoord', abbr: 'FEY', record: '6-2-3' },
    odds: {
      provider: 'DraftKings',
      homeMl: -205,
      drawMl,
      awayMl: 550,
      implied: { home: 0.642, draw: 0.218, away: 0.14, vig: 0.058, method: 'shin' },
      total: 2.5,
      overPrice: -115,
      underPrice: -105,
      spread: -1.0,
      spreadHomePrice: -110,
      spreadAwayPrice: -110,
      source: 'espn',
    },
    context: {
      news: [],
      injuries: [],
      weather: null,
      marketMeta: null,
      intel: null,
    },
    prediction: {
      market,
      pick: 'home',
      pickName: 'Benfica',
      line: null,
      price: -205,
      american: '-205',
      prob: rawHome,
      modelHomeProb: rawHome,
      impliedProb: 0.642,
      edge: rawHome - 0.642,
      ev: 0.012,
      confidence: 66,
      band: 'moderate',
      bandNote: '3-way Dixon-Coles regulation model.',
      verdict: 'bet',
      stakeUnits: 0.5,
      signals: [
        { key: 'rating', label: 'Dixon-Coles attacking/defensive strength', weight: 0.35, quality: 0.9, prob: rawHome, agree: 'home', scope: 'side', detail: '3-way grid' },
        { key: 'form', label: 'Recent form', weight: 0.25, quality: 0.85, prob: rawHome, agree: 'home', scope: 'side', detail: 'W4 D1' },
      ],
      reasoning: ['Benfica leads 3-way Dixon-Coles regulation projection.'],
      conflicts: 0,
      dataQuality: dq,
      modelMargin: 1.15,
      updated: Date.now(),
    },
    markets: {
      '1x2': {
        market_type: '1x2',
        period: 'regulation_90m',
        selection: 'Benfica',
        selection_side: 'home',
        pick: 'home',
        odds: -205,
        american: '-205',
        posted_line: null,
        projected_value: null,
        model_prob: rawHome,
        market_devigged_prob: 0.642,
        devig_method: 'shin',
        push_prob: 0,
        three_way_probs: threeWayProbs ?? undefined,
        edge_pct: (rawHome - 0.642) * 100,
        edge_pts: null,
        ev_pct: 1.2,
        stake_units: 0.5,
        confidence: 66,
        verdict: 'bet',
        band: 'notable',
        band_note: 'Dixon-Coles 3-way regulation model.',
        conflicts: 0,
        data_quality: dq,
        signals: [],
        rationale: ['Dixon-Coles 1x2'],
      },
    },
    sources: [{ name: 'ESPN', type: 'market' }, { name: 'Pinnacle', type: 'market' }],
    updated: new Date().toISOString(),
  };
  return item;
}

const testAuditOpts = { quoteTimestamp: new Date().toISOString() };

// 12a. Complete 3-way soccer 1x2 audit
const validSoccerAudit = auditPredictionItem(makeSoccerThreeWayItem({ rawHomeProb: 0.72, dataQuality: 0.88 }), testAuditOpts);
const beBenfica = 1 / (1 + 100 / 205); // 0.67213
assert.equal(validSoccerAudit.devigMethod, 'shin', '3-way soccer must use Shin de-vig');
assert.equal(validSoccerAudit.modelOutputSpace, '3way_1x2', '3-way soccer must confirm 3way_1x2 output space');
assert.ok(validSoccerAudit.deviggedImpliedProb != null && validSoccerAudit.deviggedImpliedProb < beBenfica, 'de-vigged prob must be strictly < break-even');
assert.ok(!validSoccerAudit.refusalGates.includes('DEVIG_INVARIANT_VIOLATION'), 'valid 3-way book must not trip DEVIG_INVARIANT_VIOLATION');
assert.ok(!validSoccerAudit.refusalGates.includes('MODEL_SPACE_MISMATCH'), 'valid 3-way model must not trip MODEL_SPACE_MISMATCH');
// Verify EV matches (p_cal * d) - 1 exactly and never contradicts calibrated edge sign
const dBenfica = 1 + 100 / 205;
const expectedEv = (validSoccerAudit.calibratedProb * dBenfica) - 1;
assert.ok(Math.abs((validSoccerAudit.calibratedEv ?? 0) - expectedEv) < 0.002, 'calibrated EV must equal (p_cal * d) - 1');
if ((validSoccerAudit.calibratedEv ?? 0) > 0) {
  assert.ok((validSoccerAudit.calibratedEdge ?? 0) > 0, 'positive calibrated EV must have positive calibrated edge against same-book devig');
}
pass('3-way soccer 1x2 audit enforces Shin de-vig < BE, 3-way model space, and coherent EV vs edge');

// 12b. Missing Draw leg in 3-way soccer must fail closed with DEVIG_INVARIANT_VIOLATION
const incompleteSoccerAudit = auditPredictionItem(makeSoccerThreeWayItem({ drawMl: null, dataQuality: 0.88 }), testAuditOpts);
assert.ok(incompleteSoccerAudit.refusalGates.includes('DEVIG_INVARIANT_VIOLATION'), 'missing Draw leg must trigger DEVIG_INVARIANT_VIOLATION');
assert.equal(incompleteSoccerAudit.calibratedStakeUnits, 0, 'rejected 3-way feed must force 0.00u Kelly stake');
assert.equal(incompleteSoccerAudit.auditedStatus, 'suppressed', 'rejected 3-way feed must be suppressed');
pass('incomplete 3-way soccer book missing Draw fails closed with DEVIG_INVARIANT_VIOLATION and 0.00u stake');

// 12c. 2-way model pushed onto 3-way 1x2 market must fail closed with MODEL_SPACE_MISMATCH
const twoWaySpaceAudit = auditPredictionItem(makeSoccerThreeWayItem({ threeWayProbs: null, dataQuality: 0.88 }), testAuditOpts);
assert.ok(twoWaySpaceAudit.refusalGates.includes('MODEL_SPACE_MISMATCH'), '2-way model on 3-way 1x2 must trigger MODEL_SPACE_MISMATCH');
assert.equal(twoWaySpaceAudit.calibratedStakeUnits, 0, 'model-space mismatch must force 0.00u Kelly stake');
pass('2-way model on 3-way 1x2 market fails closed with MODEL_SPACE_MISMATCH');

// 12d. 66% DQ fixture must be gated below the 80% actionable threshold
const lowDqAudit = auditPredictionItem(makeSoccerThreeWayItem({ rawHomeProb: 0.72, dataQuality: 0.66 }), testAuditOpts);
assert.ok(lowDqAudit.refusalGates.includes('LOW_DATA_QUALITY'), '66% DQ must trigger LOW_DATA_QUALITY (< 80%)');
assert.equal(lowDqAudit.calibratedStakeUnits, 0, 'below-80% DQ must force 0.00u Kelly stake');
assert.ok(
  lowDqAudit.dataQualityDiagnostics != null &&
    lowDqAudit.dataQualityDiagnostics.score < 0.8 &&
    lowDqAudit.dataQualityDiagnostics.passesActionableGate === false &&
    Array.isArray(lowDqAudit.dataQualityDiagnostics.missingFeatures) &&
    lowDqAudit.dataQualityDiagnostics.missingFeatures.length > 0,
  'low-DQ fixture must populate dataQualityDiagnostics with score < 0.80 and missingFeatures'
);
pass('gates actionable soccer bets below 80% data quality floor with diagnostics');

console.log('MARKET ISOLATION CHECK OK');
