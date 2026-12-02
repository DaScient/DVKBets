/**
 * Anonymized (Team A vs Team B) Pipeline Hardening Verification Suite
 * Proves each non-negotiable invariant & guardrail across Phases 1–3.
 *
 * Run with: npx tsx scripts/pipelineHardeningCheck.ts
 */
import assert from 'node:assert/strict';
import type { PredictionItem } from '../src/types/prediction.ts';
import type { BookQuote, CrossBookEventAnalysis } from '../src/types/sports.ts';
import {
  checkMoneylineSpreadSignSanity,
  matchTwoWayOutcomes,
} from '../server/teamMatching.ts';
import {
  auditPredictionItem,
  applyPostGateAuditToItem,
  projectStreamMoverFromAudit,
  resolveSelectedMarketDevig,
} from '../server/dvkMath.ts';
import { attachSharpBenchmarksToItems, filterPropsResponse } from '../server/multiTierFeeds.ts';
import { sanitizeIngestedBookQuote } from '../server/providerAdapters.ts';
import {
  getGroundingCircuitState,
  isBilling402Error,
  resetGroundingCircuitForTests,
  tripGrounding402Circuit,
} from '../server/groundingCircuit.ts';
import { getEngineStatus } from '../server/intelligence.ts';
import { enforceMarketIsolationOnItem, isPregameCutoffExpired } from '../src/lib/marketIsolation.ts';
import { DEFAULT_CALIBRATION_TEMPERATURE } from '../src/lib/spec/devig.ts';
import { evaluateMiddleEconomics, kalshiTradeFeeUsd } from '../src/lib/spec/arb.ts';
import { buildIsolationPartitionKey } from '../src/lib/rl/replayBuffer.ts';
import { parseIntent, partitionNewsCatalysts } from '../server/chatbotAgent.ts';
import { analyzeCrossVenueFutures } from '../server/predictionsQuant.ts';
import { __internals as workerInternals } from '../bets_worker.js';

function makeAnonItem(overrides: Partial<PredictionItem> = {}): PredictionItem {
  const futureStartTs = Date.now() + 3 * 3600_000;
  return {
    id: 'anon-team-a-vs-team-b',
    domain: 'nfl',
    domainLabel: 'NFL',
    sport: 'football',
    league: 'nfl',
    leagueName: 'NFL',
    region: 'US',
    name: 'Team B vs Team A',
    neutralSite: true,
    start: new Date(futureStartTs).toISOString(),
    startTs: futureStartTs,
    venue: { name: 'Neutral Stadium', city: 'Neutral City', country: 'US' },
    status: { state: 'pre', completed: false, detail: 'Scheduled', clock: null, period: null },
    home: {
      id: 'team_a',
      name: 'Team A',
      short: 'TMA',
      abbr: 'TMA',
      logo: null,
      record: '10-2',
      form: ['W', 'W', 'W', 'L', 'W'],
      score: null,
      winner: false,
    },
    away: {
      id: 'team_b',
      name: 'Team B',
      short: 'TMB',
      abbr: 'TMB',
      logo: null,
      record: '6-6',
      form: ['L', 'W', 'L', 'W', 'L'],
      score: null,
      winner: false,
    },
    odds: {
      provider: 'FanDuel',
      url: null,
      homeMl: -220,
      awayMl: 185,
      implied: { home: 0.665, away: 0.335, vig: 0.042 },
      spread: -5.5,
      spreadHomePrice: -110,
      spreadAwayPrice: -110,
      total: 46.5,
      overPrice: -110,
      underPrice: -110,
      homeFav: true,
      source: 'fanduel',
    },
    headline: null,
    context: { news: [], injuries: [], weather: null, marketMeta: null, intel: null },
    prediction: {
      market: 'spread',
      pick: 'home',
      pickName: 'Team A',
      line: -5.5,
      price: -110,
      american: '-110',
      prob: 0.57,
      modelHomeProb: 0.68,
      impliedProb: 0.5,
      edge: 0.07,
      edgePts: 1.8,
      projectedValue: 7.3,
      ev: 0.088,
      confidence: 70,
      band: 'strong',
      bandNote: 'Strong',
      verdict: 'bet',
      stakeUnits: 0.9,
      signals: [
        { key: 'rating', label: 'Season strength', weight: 0.2, quality: 0.9, prob: 0.68, agree: 'home', detail: 'Team A stronger', samples: [] },
        { key: 'form', label: 'Recent form', weight: 0.1, quality: 0.8, prob: 0.64, agree: 'home', detail: 'Team A 4-1 L5', samples: [] },
        { key: 'market', label: 'Market consensus', weight: 0.6, quality: 0.9, prob: 0.665, agree: 'home', detail: 'De-vig', samples: [] },
      ],
      reasoning: ['Team A projected margin +7.3 pts (projected win by 7.3 pts) vs posted Team A -5.5 (+1.8 pts cushion).'],
      conflicts: 0,
      dataQuality: 0.88,
      modelMargin: 7.3,
      alternatives: [],
      updated: Date.now(),
    },
    sources: [{ name: 'FanDuel', url: null, type: 'market' }],
    updated: new Date().toISOString(),
    ...overrides,
  };
}

console.log('=== Pipeline Hardening Check (Anonymized Team A vs Team B) ===');

// ---------------------------------------------------------------------------
// ITEM 1: Spread-Sign & Neutral-Site Team Mapping
// ---------------------------------------------------------------------------
{
  // 1a. Neutral-site provider flips array order AND swaps side labels; binding MUST follow canonical team_id / outcome.name
  const providerOutcomes = [
    { team_id: 'team_a', name: 'Team A', side: 'AWAY', point: -5.5, price: -110 },
    { team_id: 'team_b', name: 'Team B', side: 'HOME', point: 5.5, price: -110 },
  ];
  const bound = matchTwoWayOutcomes(providerOutcomes, 'Team A', 'Team B', {
    getLabel: (o) => o.name,
    getCanonicalId: (o) => o.team_id,
    canonicalHomeId: 'team_a',
    canonicalAwayId: 'team_b',
  });
  assert.ok(bound, 'Canonical team_id/name match must succeed on neutral-site swap');
  assert.equal(bound.home.name, 'Team A');
  assert.equal(bound.home.point, -5.5, 'Team A spread must stay -5.5 regardless of provider array order or side tag');
  assert.equal(bound.away.name, 'Team B');
  assert.equal(bound.away.point, 5.5, 'Team B spread must stay +5.5');

  // 1b. Tightened ML-to-Spread sign sanity check catches even slight negative-ML favorite (-110 / +100) with underdog spread (+1.5)
  const mildContradiction = checkMoneylineSpreadSignSanity({
    homeMl: -110,
    awayMl: 100,
    homeSpread: 1.5,
    awaySpread: -1.5,
    homeTeam: 'Team A',
    awayTeam: 'Team B',
  });
  assert.equal(mildContradiction.ok, false, 'Negative ML favorite (-110 vs +100) with +1.5 spread must fail sanity check');
  assert.equal(mildContradiction.code, 'SIGN_MISMATCH');

  // 1c. Ingested BookQuote sanitizer drops contradictory spread before cross-book scoring
  const corruptedQuote: BookQuote = {
    book: 'fanduel',
    providerLabel: 'FanDuel',
    moneyline: { homePrice: -185, awayPrice: 155 },
    spread: { homePoint: 4.5, awayPoint: -4.5, homePrice: -110, awayPrice: -110 },
    updatedAt: Date.now(),
  };
  const sanitized = sanitizeIngestedBookQuote(corruptedQuote, 'Team A', 'Team B');
  assert.equal(sanitized.spread, null, 'sanitizeIngestedBookQuote must quarantine contradictory spread to null');

  // 1d. Audit quarantines SIGN_MISMATCH with 0.00u stake even when contradiction sits on prediction.line while odds.spread is null
  const invertedPredictionLineItem = makeAnonItem({
    odds: {
      provider: 'FanDuel',
      url: null,
      homeMl: -220,
      awayMl: 185,
      implied: { home: 0.665, away: 0.335, vig: 0.042 },
      spread: null,
      spreadHomePrice: -110,
      spreadAwayPrice: -110,
      total: 46.5,
      overPrice: -110,
      underPrice: -110,
      homeFav: true,
      source: 'fanduel',
    },
    prediction: {
      ...makeAnonItem().prediction,
      market: 'spread',
      pick: 'home',
      pickName: 'Team A',
      line: 5.5, // Contradicts Team A -220 ML favorite!
    },
  });
  const auditSign = auditPredictionItem(invertedPredictionLineItem, { quoteTimestamp: new Date().toISOString() });
  assert.ok(auditSign.refusalGates.includes('SIGN_MISMATCH'), 'Audit must trigger SIGN_MISMATCH on inverted prediction.line');
  assert.equal(auditSign.calibratedStakeUnits, 0, 'SIGN_MISMATCH must force 0.00u stake');
  assert.equal(auditSign.auditedStatus, 'suppressed', 'SIGN_MISMATCH must quarantine auditedStatus to suppressed');
  const projected = applyPostGateAuditToItem(invertedPredictionLineItem, auditSign);
  assert.equal(projected.prediction.verdict, 'pass');
  assert.equal(projected.prediction.stakeUnits, 0);

  console.log('✓ Item 1 PASSED: Canonical neutral-site binding & SIGN_MISMATCH quarantine (0.00u / Pass)');
}

// ---------------------------------------------------------------------------
// ITEM 2: Hard Start-Time / In-Play Cutoff Gate (now >= commence_time - 60s)
// ---------------------------------------------------------------------------
{
  const now = Date.now();
  // 2a. Exact 60-second boundary check on both worker and frontend helpers
  assert.equal(
    workerInternals.isExpiredForPregameWorker({ domain: 'nfl', status: { state: 'pre' }, startTs: now + 61_000 }, now),
    false,
    'Event 61s before start must still be actionable pre-game'
  );
  assert.equal(
    workerInternals.isExpiredForPregameWorker({ domain: 'nfl', status: { state: 'pre' }, startTs: now + 60_000 }, now),
    true,
    'Event at exact commence_time - 60_000 boundary must be expired'
  );
  assert.equal(
    isPregameCutoffExpired({ domain: 'nfl', statusState: 'pre', startTs: now + 61_000, nowMs: now }),
    false
  );
  assert.equal(
    isPregameCutoffExpired({ domain: 'nfl', statusState: 'pre', startTs: now + 59_500, nowMs: now }),
    true,
    'Frontend render cutoff must fire once nowMs >= commence_time - 60_000'
  );

  // 2b. Stale 600s cache item transitioning across 60s cutoff gets prediction AND markets scrubbed
  const staleCachedItem = makeAnonItem({
    startTs: now + 30_000, // 30s until kickoff (inside 60s cutoff!)
    start: new Date(now + 30_000).toISOString(),
    status: { state: 'pre', completed: false, detail: 'Scheduled', clock: null, period: null },
    markets: {
      spread: {
        market_type: 'spread',
        sport_key: 'nfl',
        period: 'full_game',
        scoring_unit: 'pts',
        selection: 'Team A -5.5',
        selection_side: 'home',
        pick: 'home',
        odds: -110,
        american: '-110',
        model_prob: 0.57,
        market_devigged_prob: 0.5,
        edge_pts: 1.8,
        edge_pct: 7.0,
        ev_pct: 8.8,
        stake_units: 0.9,
        confidence: 70,
        band: 'strong',
        band_note: 'Strong',
        verdict: 'bet',
        conflicts: 0,
        data_quality: 0.88,
        signals: [],
        rationale: ['Team A projected margin +7.3 pts (projected win by 7.3 pts) vs posted Team A -5.5 (+1.8 pts cushion).'],
      },
    },
  });

  const scrubbed = workerInternals.enforceStartTimeCutoffOnItems([staleCachedItem], now)[0];
  assert.equal(scrubbed.status.state, 'in', 'Worker cutoff must transition status.state from pre to in');
  assert.match(scrubbed.status.detail, /LIVE \/ EXPIRED/i);
  assert.equal(scrubbed.prediction.verdict, 'pass', 'Worker cutoff must downgrade prediction verdict to pass');
  assert.equal(scrubbed.prediction.stakeUnits, 0, 'Worker cutoff must zero prediction stakeUnits');
  assert.equal(scrubbed.markets?.spread?.verdict, 'pass', 'Worker cutoff must scrub cached markets.spread.verdict to pass');
  assert.equal(scrubbed.markets?.spread?.stake_units, 0, 'Worker cutoff must scrub cached markets.spread.stake_units to 0');

  // 2c. Post-gate audit layer refuses expired item with LIVE_OR_EXPIRED and 0.00u stake
  const auditExpired = auditPredictionItem(staleCachedItem, { quoteTimestamp: new Date(now).toISOString() });
  assert.ok(auditExpired.refusalGates.includes('LIVE_OR_EXPIRED'), 'Audit must refuse inside 60s cutoff with LIVE_OR_EXPIRED');
  assert.equal(auditExpired.isExpiredOrLive, true);
  assert.equal(auditExpired.calibratedStakeUnits, 0);
  const projectedExpired = applyPostGateAuditToItem(staleCachedItem, auditExpired);
  assert.equal(projectedExpired.prediction.verdict, 'pass');
  assert.equal(projectedExpired.prediction.stakeUnits, 0);

  console.log('✓ Item 2 PASSED: Hard 60s start-time cutoff at worker cache, audit, and frontend layers');
}

// ---------------------------------------------------------------------------
// ITEM 3: Live Signal Feed & SSE Post-Gate Payloads + UI Copy Normalization
// ---------------------------------------------------------------------------
{
  const qt = new Date().toISOString();

  // 3a. Extreme model outlier (PALP_OR_MODEL_OUTLIER) MUST block BET on both Feed & SSE Mover
  const outlierItem = makeAnonItem({
    prediction: {
      ...makeAnonItem().prediction,
      market: 'moneyline',
      pick: 'away',
      pickName: 'Team B',
      line: null,
      price: 185,
      american: '+185',
      prob: 0.78, // Extreme 44pp over de-vigged 33.5% market
      modelHomeProb: 0.22,
      impliedProb: 0.335,
      ev: 1.22,
      verdict: 'bet',
      stakeUnits: 2.0,
      signals: [
        { key: 'rating', label: 'Season strength', weight: 0.2, quality: 0.9, prob: 0.22, agree: 'away', detail: 'Outlier', samples: [] },
        { key: 'form', label: 'Recent form', weight: 0.1, quality: 0.9, prob: 0.24, agree: 'away', detail: 'Outlier', samples: [] },
      ],
    },
  });
  const outlierAudit = auditPredictionItem(outlierItem, { quoteTimestamp: qt });
  assert.ok(
    outlierAudit.refusalGates.includes('PALP_OR_MODEL_OUTLIER'),
    `Expected PALP_OR_MODEL_OUTLIER, got: ${outlierAudit.refusalGates.join(', ')}`
  );
  const outlierFeed = applyPostGateAuditToItem(outlierItem, outlierAudit);
  const outlierSse = projectStreamMoverFromAudit(outlierItem, outlierAudit);
  assert.notEqual(outlierFeed.prediction.verdict, 'bet', 'Feed must never emit BET on PALP_OR_MODEL_OUTLIER');
  assert.notEqual(outlierSse.verdict, 'bet', 'SSE mover must never emit BET on PALP_OR_MODEL_OUTLIER');
  assert.equal(outlierSse.ev, outlierAudit.calibratedEv, 'SSE EV must match audited quant table');
  assert.equal(outlierSse.prob, Number(outlierAudit.calibratedProb.toFixed(3)), 'SSE prob must match audited quant table');

  // 3b. SIGNAL_CONFLICT MUST block BET on both Feed & SSE Mover
  const conflictItem = makeAnonItem({
    prediction: {
      ...makeAnonItem().prediction,
      verdict: 'bet',
      stakeUnits: 1.0,
      conflicts: 3,
      signals: [
        { key: 'rating', label: 'Season strength', weight: 0.2, quality: 0.9, prob: 0.42, agree: 'away', detail: 'Dissent 1', samples: [] },
        { key: 'form', label: 'Recent form', weight: 0.1, quality: 0.9, prob: 0.41, agree: 'away', detail: 'Dissent 2', samples: [] },
        { key: 'profile', label: 'Profile', weight: 0.1, quality: 0.8, prob: 0.44, agree: 'away', detail: 'Dissent 3', samples: [] },
      ],
    },
  });
  const conflictAudit = auditPredictionItem(conflictItem, { quoteTimestamp: qt });
  assert.ok(conflictAudit.refusalGates.includes('SIGNAL_CONFLICT'), 'Expected SIGNAL_CONFLICT refusal gate');
  assert.equal(applyPostGateAuditToItem(conflictItem, conflictAudit).prediction.verdict, 'pass');
  assert.equal(projectStreamMoverFromAudit(conflictItem, conflictAudit).verdict, 'pass');

  // 3c. LOW_DATA_QUALITY MUST block BET across active and secondary markets + SSE
  const lowDqItem = makeAnonItem({
    prediction: {
      ...makeAnonItem().prediction,
      dataQuality: 0.45,
      verdict: 'bet',
      stakeUnits: 0.8,
    },
    markets: {
      moneyline: {
        market_type: 'moneyline',
        sport_key: 'nfl',
        period: 'full_game',
        scoring_unit: 'pts',
        selection: 'Team A',
        selection_side: 'home',
        pick: 'home',
        odds: -220,
        american: '-220',
        model_prob: 0.72,
        market_devigged_prob: 0.665,
        edge_pct: 5.5,
        ev_pct: 4.7,
        stake_units: 0.6,
        confidence: 70,
        band: 'strong',
        band_note: 'Strong',
        verdict: 'bet',
        conflicts: 0,
        data_quality: 0.45,
        signals: [],
        rationale: [],
      },
    },
  });
  const lowDqAudit = auditPredictionItem(lowDqItem, { quoteTimestamp: qt });
  assert.ok(lowDqAudit.refusalGates.includes('LOW_DATA_QUALITY'), 'Expected LOW_DATA_QUALITY refusal gate');
  const lowDqFeed = applyPostGateAuditToItem(lowDqItem, lowDqAudit);
  const lowDqSse = projectStreamMoverFromAudit(lowDqItem, lowDqAudit);
  assert.equal(lowDqFeed.prediction.verdict, 'pass');
  assert.equal(lowDqFeed.markets?.moneyline?.verdict, 'pass', 'Secondary market BET must also be scrubbed on LOW_DATA_QUALITY');
  assert.equal(lowDqSse.verdict, 'pass');

  // 3d. UI Copy Normalization: Underdog spread pick (Team B +8.5) with home modelMargin +4.2
  // MUST state selected team projected margin -4.2 pts (projected loss by 4.2 pts) vs +8.5 (+4.3 pts cushion)
  const underdogSpreadItem = enforceMarketIsolationOnItem(
    makeAnonItem({
      odds: {
        ...makeAnonItem().odds!,
        spread: -8.5,
      },
      prediction: {
        ...makeAnonItem().prediction,
        market: 'spread',
        pick: 'away',
        pickName: 'Team B',
        line: 8.5,
        modelMargin: 4.2, // Home Team A projected to win by 4.2 -> Away Team B projected margin is -4.2
        projectedValue: -4.2,
        edgePts: 4.3, // -4.2 + 8.5 = +4.3 pts cushion
        reasoning: [],
      },
    })
  );
  const spreadMarket = underdogSpreadItem.markets?.spread;
  assert.ok(spreadMarket, 'Isolated spread market must exist');
  assert.equal(spreadMarket.projected_value, -4.2, 'Selected Team B projected margin must be -4.2');
  assert.equal(spreadMarket.edge_pts, 4.3, 'Cushion must satisfy selectedMargin (-4.2) + line (+8.5) = +4.3');
  const leadCopy = spreadMarket.rationale?.[0] || '';
  assert.match(leadCopy, /-4\.2 pts \(projected loss by 4\.2 pts\)/, `Unexpected spread margin copy: ${leadCopy}`);
  assert.match(leadCopy, /\+8\.5 \(\+4\.3 pts cushion\)/, `Unexpected spread cushion copy: ${leadCopy}`);

  console.log('✓ Item 3 PASSED: Feed & SSE post-gate single source of truth + selected-team margin copy normalization');
}

// ---------------------------------------------------------------------------
// ITEM 4: Upstream Schema Normalization & Cross-Provider Entity Resolution
// ---------------------------------------------------------------------------
{
  const qt = new Date().toISOString();

  // 4a. Misclassified sports Over/Under total with market_type: "market" MUST normalize to "total",
  // de-vig via Over/Under (not Polymarket direct), isolate signals, and refuse with NO_TOTAL_SIGNALS.
  const misclassifiedTotal = makeAnonItem({
    prediction: {
      ...makeAnonItem().prediction,
      market: 'market', // Upstream provider misclassification!
      pick: 'over',
      pickName: 'Over 46.5',
      line: 46.5,
      price: -110,
      american: '-110',
      prob: 0.62,
      impliedProb: 0.5,
      verdict: 'bet',
      stakeUnits: 1.0,
      // Only side-scoped signals exist — ZERO total-scoped signals
      signals: [
        { key: 'rating', label: 'Side rating', weight: 0.3, quality: 0.9, prob: 0.68, agree: 'home', scope: 'moneyline', detail: 'Team A side edge', samples: [] },
        { key: 'form', label: 'Side form', weight: 0.2, quality: 0.85, prob: 0.64, agree: 'home', scope: 'spread', detail: 'Team A L5', samples: [] },
      ],
    },
  });

  const deviggedTotal = resolveSelectedMarketDevig(misclassifiedTotal);
  assert.notEqual(deviggedTotal.method, 'direct', 'Misclassified sports O/U total must NOT route to Polymarket direct pricing');
  assert.ok(deviggedTotal.impliedProb != null && Math.abs(deviggedTotal.impliedProb - 0.5) < 0.01, 'O/U -110/-110 must de-vig to ~50%');

  const totalAudit = auditPredictionItem(misclassifiedTotal, { quoteTimestamp: qt });
  assert.equal(totalAudit.market, 'total', 'Audit must normalize market_type: "market" O/U to "total"');
  assert.ok(totalAudit.refusalGates.includes('NO_TOTAL_SIGNALS'), 'Normalized total with only side signals must trigger NO_TOTAL_SIGNALS');
  assert.equal(totalAudit.calibratedStakeUnits, 0, 'NO_TOTAL_SIGNALS must force 0.00u stake');
  assert.equal(
    (totalAudit.evidenceDrivers || []).some((d) => /Side rating|Side form/i.test(d)),
    false,
    'Side-scoped signals must never leak into total evidenceDrivers'
  );

  // Worker calibrate() must also normalize market_type: "market" O/U to "total" and emit "no-total-signals"
  const workerCal = workerInternals.calibrate(misclassifiedTotal);
  assert.equal(workerCal.market, 'total', 'Worker calibrate() must normalize misclassified O/U to "total"');
  assert.ok(workerCal.refused.includes('no-total-signals'), 'Worker calibrate() must refuse with no-total-signals');
  assert.equal(workerCal.actionable, false);

  // 4b. Cross-provider canonical team_id + ±15m commence window joins swapped neutral-site sharp benchmark & lifts Data Quality
  const baseStart = Date.now() + 4 * 3600_000;
  const unbenchmarkedCandidate = makeAnonItem({
    startTs: baseStart,
    start: new Date(baseStart).toISOString(),
    odds: {
      ...makeAnonItem().odds!,
      prior: undefined,
    },
    prediction: {
      ...makeAnonItem().prediction,
      dataQuality: 0.72, // Below 0.80 floor prior to sharp anchor attachment
    },
  });

  const sharpBoardSwappedWithin15m: CrossBookEventAnalysis = {
    eventId: 'sharp-provider-evt-1',
    eventName: 'TMA vs TMB', // Abbreviated/different provider display names
    homeName: 'Club B', // Swapped neutral-site home/away & mismatched text name — relies on canonical team_id!
    awayName: 'Club A',
    homeTeamId: 'team_b',
    awayTeamId: 'team_a',
    domain: 'nfl',
    league: 'NFL',
    start: new Date(baseStart + 10 * 60_000).toISOString(), // +10 minutes (within ±15m window)
    neutralSite: true,
    books: [],
    sharpBenchmark: {
      anchorBook: 'pinnacle_mirror',
      sourceType: 'pinnacle_mirror',
      verifiedSharp: true,
      devigMethod: 'shin',
      neutralSite: true,
      homeNoVigProb: 0.34, // Club B (team_b) = 0.34 -> after swap, Team A (home) must become 0.66!
      awayNoVigProb: 0.66, // Club A (team_a) = 0.66
      vigPct: 2.4,
      spreadPoint: 5.5, // Club B +5.5 -> after swap, Team A must become -5.5!
      totalPoint: 46.5,
      lostTruePrice: null,
      updatedAt: Date.now(),
    },
    arbs: [],
    middles: [],
    nearArbs: [],
    sharpEdges: [],
    altLadderFlags: [],
  };

  const [joined] = attachSharpBenchmarksToItems([unbenchmarkedCandidate], [sharpBoardSwappedWithin15m]);
  assert.ok(joined.sharpBenchmark, 'Canonical team_id + ±15m window must attach sharp benchmark despite swapped names');
  assert.equal(joined.sharpBenchmark.homeNoVigProb, 0.66, 'Swapped neutral-site benchmark must flip homeNoVigProb to Team A (0.66)');
  assert.equal(joined.sharpBenchmark.spreadPoint, -5.5, 'Swapped neutral-site benchmark must flip spreadPoint to Team A (-5.5)');
  assert.ok(joined.odds?.prior, 'Verified Pinnacle benchmark must populate odds.prior');
  assert.equal(joined.prediction.dataQuality, 0.84, 'Attaching verified sharp benchmark must lift dataQuality by +0.12 (0.72 -> 0.84)');

  // 4c. Outside ±15m commence_time window (+25m) MUST NOT join
  const outsideWindowBoard: CrossBookEventAnalysis = {
    ...sharpBoardSwappedWithin15m,
    eventId: 'sharp-provider-evt-late',
    start: new Date(baseStart + 25 * 60_000).toISOString(),
  };
  const [notJoined] = attachSharpBenchmarksToItems([unbenchmarkedCandidate], [outsideWindowBoard]);
  assert.equal(notJoined.sharpBenchmark, undefined, 'Events >15 minutes apart must NOT join sharp benchmarks');
  assert.equal(notJoined.prediction.dataQuality, 0.72, 'Unjoined candidate must retain original dataQuality');

  console.log('✓ Item 4 PASSED: Market-type total normalization (NO_TOTAL_SIGNALS) & ±15m canonical team_id entity join + DQ uplift');
}

// ---------------------------------------------------------------------------
// ITEM 6: Context Feeds & Circuit Breakers (HTTP 402 + tsdb/intel/gozaddy)
// ---------------------------------------------------------------------------
{
  // 6a. HTTP 402 billing/credit depletion detection & explicit degraded-mode flag/alert
  resetGroundingCircuitForTests();
  assert.equal(isBilling402Error({ status: 402, message: 'Payment Required' }), true);
  assert.equal(isBilling402Error(new Error('Prepayment credits exhausted on grounding call')), true);
  assert.equal(isBilling402Error(new Error('HTTP 503 Service Unavailable')), false);

  assert.equal(getGroundingCircuitState().degradedMode, false);
  tripGrounding402Circuit('HTTP 402: insufficient prepayment credits for web grounding');
  const trippedState = getGroundingCircuitState();
  assert.equal(trippedState.open, true, 'HTTP 402 must trip shared grounding circuit breaker');
  assert.equal(trippedState.degradedMode, true, 'HTTP 402 must set explicit degradedMode flag');
  assert.match(trippedState.alert || '', /HTTP 402/i, 'Degraded mode must emit explicit HTTP 402 alert');

  const engineStatus = getEngineStatus();
  assert.equal(engineStatus.grounding?.degradedMode, true, 'getEngineStatus() must surface grounding degradedMode');
  assert.match(engineStatus.grounding?.alert || '', /degraded/i);
  resetGroundingCircuitForTests();

  // 6b. Context feeds (tsdb, intel, gozaddy) circuit open blocks blind grading when no injury/news context exists
  const blindItem = makeAnonItem({
    context: { news: [], injuries: [], weather: null, marketMeta: null, intel: null },
  });
  const degradedHealth = {
    ok: true,
    status: 'degraded',
    ts: new Date().toISOString(),
    domains: 17,
    leagues: 30,
    fanduelCircuitOpen: false,
    espnCircuitOpen: false,
    marketCircuitWarning: null,
    contextCircuitOpen: true,
    degradedContextFeeds: ['tsdb', 'intel', 'gozaddy'],
    contextCircuitWarning: 'Context feed circuit open/failing (tsdb, intel, gozaddy). Late injury/roster/news context may be degraded.',
    groundingDegraded: true,
    groundingAlert: 'Live web grounding degraded (HTTP 402 billing/credit depletion).',
    sources: [],
  };

  const contextAudit = auditPredictionItem(blindItem, {
    quoteTimestamp: new Date().toISOString(),
    health: degradedHealth,
  });
  assert.ok(
    contextAudit.refusalGates.includes('CONTEXT_FEED_DEGRADED'),
    `Expected CONTEXT_FEED_DEGRADED when tsdb/intel/gozaddy circuits are open, got: ${contextAudit.refusalGates.join(', ')}`
  );
  assert.equal(contextAudit.calibratedStakeUnits, 0, 'Degraded context circuits must prevent blind staking (0.00u)');
  assert.ok(
    contextAudit.topRisks.some((r) => /tsdb|intel|gozaddy|context/i.test(r)),
    'topRisks must explicitly surface degraded context circuit status'
  );

  console.log('✓ Item 6 PASSED: HTTP 402 explicit degraded-mode circuit & tsdb/intel/gozaddy context circuit breaker');
}

// ---------------------------------------------------------------------------
// ITEM 5: Base Model Calibration & Blowout Margin-Compression Guard
// ---------------------------------------------------------------------------
{
  // 5a. Verify unified calibrated weights & temperature across worker and spec
  assert.equal(workerInternals.CFG.W.market, 0.72, 'Worker CFG.W.market must be 0.72');
  assert.equal(workerInternals.CFG.W.rating, 0.10, 'Worker CFG.W.rating must be 0.10');
  assert.equal(workerInternals.CFG.W.form, 0.04, 'Worker CFG.W.form must be 0.04');
  assert.equal(DEFAULT_CALIBRATION_TEMPERATURE, 1.02, 'DEFAULT_CALIBRATION_TEMPERATURE must be 1.02');

  const futureStart = Date.now() + 4 * 3600_000;
  const ncaabPriors = { ha: 66, total: 143, marginScale: 28, spreadScale: 6.5, totalScale: 9.5, outdoor: false, records: true };

  // 5b. Anonymized early-season blowout (Team A -19.5 vs Team B, 5-0 vs 2-3):
  // Must NOT compress modelMargin toward zero or flag underdog Team B +19.5 as phantom +EV.
  const earlyBlowoutEvent = {
    id: 'item5-early-blowout',
    domain: 'ncaab',
    domainLabel: 'NCAAB',
    sport: 'basketball',
    league: 'ncaab',
    leagueName: 'NCAAB',
    name: 'Team B @ Team A',
    neutralSite: false,
    start: new Date(futureStart).toISOString(),
    startTs: futureStart,
    status: { state: 'pre', completed: false, detail: 'Scheduled', clock: null, period: null },
    priors: ncaabPriors,
    home: { id: 'team_a', name: 'Team A', short: 'TMA', abbr: 'TMA', record: '5-0', form: ['W', 'W', 'W', 'W', 'W'] },
    away: { id: 'team_b', name: 'Team B', short: 'TMB', abbr: 'TMB', record: '2-3', form: ['L', 'W', 'L', 'W', 'L'] },
    odds: {
      provider: 'FanDuel',
      source: 'fanduel',
      homeMl: -1400,
      awayMl: 820,
      implied: { home: 0.896, away: 0.104, vig: 0.042 },
      spread: -19.5,
      spreadHomePrice: -110,
      spreadAwayPrice: -110,
      total: 144.0,
      overPrice: -110,
      underPrice: -110,
      homeFav: true,
    },
    context: { news: [], injuries: [], weather: null, marketMeta: null, intel: null },
    sources: [{ name: 'FanDuel', url: null, type: 'market' }],
    upstream: { market: 'fanduel' },
  };

  const earlyRes = workerInternals.baseEventPrediction(earlyBlowoutEvent);
  assert.ok(
    Math.abs(earlyRes.prediction.modelMargin - 19.5) < 0.05,
    `Early-season blowout margin must stay anchored at ~19.5 (no zero-compression), got ${earlyRes.prediction.modelMargin}`
  );
  assert.ok(
    (earlyRes.markets.spread.ev_pct ?? 0) <= 0,
    `Early-season blowout spread must NOT flag phantom +EV, got ${earlyRes.markets.spread.ev_pct}%`
  );

  // 5c. Anonymized neutral-site full-season blowout (Team A -17.5 vs Team B, 19-3 vs 10-12):
  // Inward margin compression must be strictly damped (<= 0.5 pts) and underdog +17.5 must NOT flag +EV.
  const neutralBlowoutEvent = {
    ...earlyBlowoutEvent,
    id: 'item5-neutral-blowout',
    name: 'Team B vs Team A',
    neutralSite: true,
    home: { id: 'team_a', name: 'Team A', short: 'TMA', abbr: 'TMA', record: '19-3', form: ['W', 'W', 'W', 'L', 'W'] },
    away: { id: 'team_b', name: 'Team B', short: 'TMB', abbr: 'TMB', record: '10-12', form: ['L', 'W', 'L', 'L', 'L'] },
    odds: {
      ...earlyBlowoutEvent.odds,
      homeMl: -1100,
      awayMl: 700,
      implied: { home: 0.880, away: 0.120, vig: 0.042 },
      spread: -17.5,
    },
  };

  const neutralRes = workerInternals.baseEventPrediction(neutralBlowoutEvent);
  const neutralCompression = 17.5 - neutralRes.prediction.modelMargin;
  assert.ok(
    neutralCompression <= 0.5,
    `Neutral-site blowout inward compression must be damped <= 0.5 pts, got ${neutralCompression.toFixed(2)} pts`
  );
  assert.ok(
    (neutralRes.markets.spread.ev_pct ?? 0) <= 0,
    `Neutral-site blowout spread must NOT flag underdog phantom +EV, got ${neutralRes.markets.spread.ev_pct}%`
  );

  console.log('✓ Item 5 PASSED: Calibrated base weights/temperature & damped blowout margin compression');
}

// ---------------------------------------------------------------------------
// ITEM 7: Intent Routing, Stratified News, Scoped Injuries, Futures Quarantine,
//         Middle Economics, Kalshi Fee Schedule & RL Partition Keys
// ---------------------------------------------------------------------------
{
  // 7a. Pre-game audit with "live injury/news catalysts" must NOT trip live_inplay and MUST keep bypassDirectionalGates = false
  const auditIntent = parseIntent(
    'Audit Buffalo Bills @ Kansas City Chiefs — check weather, live injury/news catalysts, and sharp consensus. Should I bet Chiefs -2.5 or pass?'
  );
  assert.equal(
    auditIntent.domains.includes('live_inplay'),
    false,
    '"live injury/news catalysts" must not route into live_inplay'
  );
  assert.equal(
    auditIntent.bypassDirectionalGates,
    false,
    'Single-event "Audit ... Should I bet ... or pass?" must route through runDvkChat (bypassDirectionalGates = false)'
  );
  assert.equal(auditIntent.responseMode, 'deep_research');

  // 7b. RL policy query routes to rl_policy without defaulting to odds_arb
  const rlIntent = parseIntent('What RL/GBDT policies are deployed right now and what are top RL signals?');
  assert.ok(rlIntent.domains.includes('rl_policy'), 'RL query must include rl_policy domain');
  assert.equal(rlIntent.domains.includes('odds_arb'), false, 'RL query must not default to odds_arb');

  // 7c. Stratified news partitioning prevents official items from crowding out 100% of media rumors
  const nowMs = Date.now();
  const fakeCats = [
    ...Array.from({ length: 12 }, (_, i) => ({
      id: `off-${i}`,
      headline: `Official injury report ${i}`,
      source: 'ESPN',
      sourceType: 'official_league' as const,
      publishedAt: nowMs,
      domain: 'nfl',
      matchedEventId: null,
      matchedEventName: null,
      catalystCategory: 'injury' as const,
      summary: `Official injury update ${i}`,
      lineMoveTs: null,
      reactionSeconds: null,
      confirmed: true,
      url: null,
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `rumor-${i}`,
      headline: `Beat reporter rumor ${i}`,
      source: 'BeatFeed',
      sourceType: 'rss_media' as const,
      publishedAt: nowMs,
      domain: 'nfl',
      matchedEventId: null,
      matchedEventName: null,
      catalystCategory: 'market_news' as const,
      summary: `Beat reporter rumor summary ${i}`,
      lineMoveTs: null,
      reactionSeconds: null,
      confirmed: false,
      url: null,
    })),
  ];
  const stratified = partitionNewsCatalysts(fakeCats, 6);
  assert.equal(stratified.totalRetrieved, 16);
  assert.equal(stratified.confirmedOfficialCount, 12);
  assert.equal(stratified.unconfirmedMediaCount, 4);
  assert.equal(stratified.unconfirmedMedia.length, 4, 'Stratified partition must preserve all unconfirmed media rumors up to bucket limit');
  assert.ok(stratified.catalysts.some((c) => !c.confirmed), 'Sampled catalysts must include unconfirmed media rumors');

  // 7d. Scoped injury filter never falls back to unrelated Arizona Cardinals rows when 0 injuries match
  const mockPropsBoard = {
    ok: true,
    generatedAt: new Date().toISOString(),
    domain: 'nfl',
    sourceNote: 'test',
    props: [],
    officialInjuries: [
      {
        playerId: 'az-1',
        playerName: 'Unrelated Cardinal',
        team: 'Arizona Cardinals',
        league: 'NFL',
        domain: 'nfl',
        position: 'WR',
        status: 'OUT' as const,
        injury: 'Knee',
        detail: 'Knee injury',
        updatedAt: nowMs,
        sourceProvider: 'ESPN Injuries',
      },
    ],
    telemetry: [],
    disclaimer: 'test',
  };
  const scopedInjRes = filterPropsResponse(mockPropsBoard, [], null, 'Buffalo Bills @ Kansas City Chiefs', null, null);
  assert.equal(
    scopedInjRes.officialInjuries?.length ?? 0,
    0,
    'Scoped team injury filter must return [] rather than unrelated Arizona Cardinals rows'
  );

  // 7e. Cross-venue futures without matched sportsbook outright must emit null/false instead of synthetic fallback odds
  const unmatchedFutures = analyzeCrossVenueFutures([
    {
      id: 'poly-unmatched',
      eventTitle: 'Will Team A win Championship?',
      category: 'Futures',
      polymarketProb: 0.25,
      polymarketLiquidityUsd: 100_000,
      kalshiProb: 0.24,
      kalshiLiquidityUsd: 50_000,
      sportsbookProb: null,
      sportsbookOdds: null,
      sportsbookBook: null,
    },
  ]);
  assert.equal(unmatchedFutures.length, 1);
  assert.equal(unmatchedFutures[0].sportsbookProb, null);
  assert.equal(unmatchedFutures[0].divergencePts, null);
  assert.equal(unmatchedFutures[0].flaggedDivergence, false);
  assert.equal(unmatchedFutures[0].arbAvailable, false);

  // 7f. Middle economics, Kalshi quadratic fee schedule, and RL partition key alignment
  const doubleWin = evaluateMiddleEconomics({ decimalA: 1.87, decimalB: 1.909, gapPoints: 1.0 });
  const winPush = evaluateMiddleEconomics({ decimalA: 1.87, decimalB: 1.87, gapPoints: 0.5, pushLeg: 'B' });
  assert.equal(doubleWin?.windowType, 'double_win');
  assert.equal(doubleWin?.breakevenWindowProbPct, 5.86);
  assert.equal(winPush?.windowType, 'win_push');
  assert.equal(winPush?.breakevenWindowProbPct, 13);
  assert.equal(kalshiTradeFeeUsd(100, 0.5, 'taker', 1), 1.75);
  assert.equal(kalshiTradeFeeUsd(100, 0.5, 'maker', 1), 0.4375);
  assert.equal(buildIsolationPartitionKey('NFL', 'all'), 'NFL::all');

  console.log('✓ Item 7 PASSED: Intent routing, stratified news, scoped injuries, futures quarantine, middle/fee kernels & RL partition keys');
}

console.log('\nALL HARDENING CHECKS PASSED.');
