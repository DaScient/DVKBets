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
const totalSignalKeys = isolated.markets.total.signals.map((s) => s.key);
assert.ok(totalSignalKeys.includes('totalAnchor'));
assert.ok(totalSignalKeys.includes('weatherTotal'));
assert.ok(totalSignalKeys.includes('injuryTotal'));
assert.ok(!totalSignalKeys.includes('rating'), 'total must exclude Elo rating signal');
assert.ok(!totalSignalKeys.includes('market'), 'total must exclude ML consensus signal');

const mlSignalKeys = isolated.markets.moneyline.signals.map((s) => s.key);
assert.ok(mlSignalKeys.includes('rating'));
assert.ok(mlSignalKeys.includes('market'));
assert.ok(!mlSignalKeys.includes('totalAnchor'), 'moneyline must exclude totalAnchor');
assert.ok(!mlSignalKeys.includes('weatherTotal'), 'moneyline must exclude weatherTotal');

const totalRationaleText = isolated.markets.total.rationale.join(' ');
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
  signals: isolated.markets.moneyline.signals.filter((s) => s.key === 'rating').map((s) => ({ ...s, market_type: 'spread' as const })),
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
    ...isolated.markets.total.signals,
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

console.log('MARKET ISOLATION CHECK OK');
