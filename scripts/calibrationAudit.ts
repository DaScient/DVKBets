/**
 * Phase 2, Item 5 — Base Model Calibration & Overconfidence Verification Suite
 *
 * Evaluates raw worker base-model outputs (`baseEventPrediction`) and post-hoc shrinkage
 * (`calibrate` / `auditPredictionItem`) against anonymized (`Team A` vs `Team B`) closing-line
 * benchmarks spanning toss-ups, moderate favorites, and heavy-favorite blowouts.
 *
 * Verifies post-fix calibration metrics and elimination of blowout margin compression toward zero.
 *
 * Run with: npx tsx scripts/calibrationAudit.ts
 */
import assert from 'node:assert/strict';
import { __internals as workerInternals } from '../bets_worker.js';
import { auditPredictionItem } from '../server/dvkMath.ts';
import type { PredictionItem } from '../src/types/prediction.ts';

interface ClosingLineCase {
  id: string;
  tier: 'tossup' | 'moderate' | 'heavy' | 'blowout';
  domain: 'nfl' | 'nba' | 'ncaab';
  homeRecord: string;
  awayRecord: string;
  homeForm: string[];
  awayForm: string[];
  homeMl: number;
  awayMl: number;
  homeSpread: number;
  total: number;
  neutralSite?: boolean;
}

const PRIORS_BY_DOMAIN = {
  nfl: { ha: 58, total: 45.5, marginScale: 24, spreadScale: 7.5, totalScale: 7.5, outdoor: true, records: true },
  nba: { ha: 62, total: 224, marginScale: 26, spreadScale: 7.0, totalScale: 11.0, outdoor: false, records: true },
  ncaab: { ha: 66, total: 143, marginScale: 28, spreadScale: 6.5, totalScale: 9.5, outdoor: false, records: true },
};

function americanToImplied(a: number): number {
  return a < 0 ? -a / (-a + 100) : 100 / (a + 100);
}

function devigPair(homeMl: number, awayMl: number): { home: number; away: number; vig: number } {
  const ih = americanToImplied(homeMl);
  const ia = americanToImplied(awayMl);
  const s = ih + ia;
  return { home: ih / s, away: ia / s, vig: s - 1 };
}

function expectedLogLoss(trueP: number, predP: number): number {
  const p = Math.min(0.999, Math.max(0.001, predP));
  return -(trueP * Math.log(p) + (1 - trueP) * Math.log(1 - p));
}

function expectedBrier(trueP: number, predP: number): number {
  return trueP * (1 - predP) ** 2 + (1 - trueP) * predP ** 2;
}

// Anonymized closing-line benchmark slate (Team A vs Team B across tiers & sample depths)
const BENCHMARK_SLATE: ClosingLineCase[] = [
  // Toss-ups
  { id: 'nfl-tossup-1', tier: 'tossup', domain: 'nfl', homeRecord: '6-5', awayRecord: '6-5', homeForm: ['W', 'L', 'W', 'L', 'W'], awayForm: ['W', 'W', 'L', 'L', 'W'], homeMl: -118, awayMl: -102, homeSpread: -1.5, total: 45.5 },
  { id: 'nba-tossup-2', tier: 'tossup', domain: 'nba', homeRecord: '22-20', awayRecord: '23-19', homeForm: ['L', 'W', 'W', 'L', 'W'], awayForm: ['W', 'L', 'W', 'W', 'L'], homeMl: -112, awayMl: -108, homeSpread: -1.0, total: 225.5 },
  // Moderate favorites
  { id: 'nfl-mod-1', tier: 'moderate', domain: 'nfl', homeRecord: '8-4', awayRecord: '5-7', homeForm: ['W', 'W', 'L', 'W', 'W'], awayForm: ['L', 'W', 'L', 'L', 'W'], homeMl: -210, awayMl: 175, homeSpread: -4.5, total: 46.5 },
  { id: 'nba-mod-2', tier: 'moderate', domain: 'nba', homeRecord: '30-15', awayRecord: '21-24', homeForm: ['W', 'W', 'W', 'L', 'W'], awayForm: ['L', 'L', 'W', 'L', 'W'], homeMl: -230, awayMl: 190, homeSpread: -5.5, total: 222.5 },
  { id: 'ncaab-mod-3', tier: 'moderate', domain: 'ncaab', homeRecord: '15-5', awayRecord: '11-9', homeForm: ['W', 'W', 'L', 'W', 'W'], awayForm: ['L', 'W', 'L', 'W', 'L'], homeMl: -260, awayMl: 210, homeSpread: -6.5, total: 142.5 },
  // Heavy favorites
  { id: 'nfl-heavy-1', tier: 'heavy', domain: 'nfl', homeRecord: '10-2', awayRecord: '4-8', homeForm: ['W', 'W', 'W', 'L', 'W'], awayForm: ['L', 'L', 'W', 'L', 'L'], homeMl: -420, awayMl: 330, homeSpread: -9.5, total: 44.5 },
  { id: 'nba-heavy-2', tier: 'heavy', domain: 'nba', homeRecord: '36-10', awayRecord: '16-30', homeForm: ['W', 'W', 'W', 'W', 'L'], awayForm: ['L', 'L', 'L', 'W', 'L'], homeMl: -480, awayMl: 370, homeSpread: -10.5, total: 227.5 },
  // Blowouts (including early-season low-game-count trust compression & mid-season mismatches)
  { id: 'nfl-blowout-early', tier: 'blowout', domain: 'nfl', homeRecord: '4-1', awayRecord: '1-4', homeForm: ['W', 'W', 'L', 'W', 'W'], awayForm: ['L', 'L', 'W', 'L', 'L'], homeMl: -650, awayMl: 470, homeSpread: -13.5, total: 45.0 },
  { id: 'nba-blowout-mid', tier: 'blowout', domain: 'nba', homeRecord: '38-8', awayRecord: '12-34', homeForm: ['W', 'W', 'W', 'W', 'W'], awayForm: ['L', 'L', 'L', 'L', 'W'], homeMl: -850, awayMl: 575, homeSpread: -14.5, total: 228.5 },
  { id: 'ncaab-blowout-neutral', tier: 'blowout', domain: 'ncaab', homeRecord: '19-3', awayRecord: '10-12', homeForm: ['W', 'W', 'W', 'L', 'W'], awayForm: ['L', 'W', 'L', 'L', 'L'], homeMl: -1100, awayMl: 700, homeSpread: -17.5, total: 145.5, neutralSite: true },
  { id: 'ncaab-blowout-early', tier: 'blowout', domain: 'ncaab', homeRecord: '5-0', awayRecord: '2-3', homeForm: ['W', 'W', 'W', 'W', 'W'], awayForm: ['L', 'W', 'L', 'W', 'L'], homeMl: -1400, awayMl: 820, homeSpread: -19.5, total: 144.0 },
];

function buildWorkerEvent(c: ClosingLineCase) {
  const startTs = Date.now() + 4 * 3600_000;
  const implied = devigPair(c.homeMl, c.awayMl);
  return {
    id: `cal-audit-${c.id}`,
    domain: c.domain,
    domainLabel: c.domain.toUpperCase(),
    sport: c.domain === 'nfl' ? 'football' : 'basketball',
    league: c.domain,
    leagueName: c.domain.toUpperCase(),
    name: c.neutralSite ? 'Team B vs Team A' : 'Team B @ Team A',
    neutralSite: Boolean(c.neutralSite),
    start: new Date(startTs).toISOString(),
    startTs,
    status: { state: 'pre', completed: false, detail: 'Scheduled', clock: null, period: null },
    priors: PRIORS_BY_DOMAIN[c.domain],
    home: { id: 'team_a', name: 'Team A', short: 'TMA', abbr: 'TMA', record: c.homeRecord, form: c.homeForm },
    away: { id: 'team_b', name: 'Team B', short: 'TMB', abbr: 'TMB', record: c.awayRecord, form: c.awayForm },
    odds: {
      provider: 'FanDuel',
      source: 'fanduel',
      homeMl: c.homeMl,
      awayMl: c.awayMl,
      implied,
      spread: c.homeSpread,
      spreadHomePrice: -110,
      spreadAwayPrice: -110,
      total: c.total,
      overPrice: -110,
      underPrice: -110,
      homeFav: c.homeMl < 0,
    },
    context: { news: [], injuries: [], weather: null, marketMeta: null, intel: null },
    sources: [{ name: 'FanDuel', url: null, type: 'market' }],
    upstream: { market: 'fanduel' },
  };
}

let sumMarketLL = 0;
let sumRawMlLL = 0;
let sumCalMlLL = 0;
let sumMarketBrier = 0;
let sumRawMlBrier = 0;

let heavyBlowoutCount = 0;
let marginCompressedTowardZeroCount = 0;
let underdogSpreadFlaggedCount = 0;
let sumMarginCompressionPts = 0;
let maxRawMlGapPp = 0;
let maxRawSpreadUnderdogEvPct = 0;

const rows: Array<Record<string, string | number>> = [];

for (const c of BENCHMARK_SLATE) {
  const ev = buildWorkerEvent(c);
  const res = workerInternals.baseEventPrediction(ev);
  const fullItem = { ...ev, ...res } as unknown as PredictionItem;
  const audit = auditPredictionItem(fullItem, { quoteTimestamp: new Date().toISOString() });

  const closingHomeProb = ev.odds.implied.home;
  const rawHomeProb = res.prediction.modelHomeProb;
  const mlMarket = res.markets.moneyline;
  const spreadMarket = res.markets.spread;

  // Compute post-hoc calibrated home win prob using worker calibrate on moneyline view
  const mlView = {
    ...ev,
    prediction: {
      ...res.prediction,
      market: 'moneyline',
      pick: mlMarket.pick,
      pickName: mlMarket.selection,
      line: null,
      price: mlMarket.odds,
      american: mlMarket.american,
      prob: mlMarket.model_prob,
      impliedProb: mlMarket.market_devigged_prob,
    },
    markets: res.markets,
  };
  const calMl = workerInternals.calibrate(mlView);
  const calHomeProb = mlMarket.pick === 'home' ? calMl.probCal : 1 - calMl.probCal;

  sumMarketLL += expectedLogLoss(closingHomeProb, closingHomeProb);
  sumRawMlLL += expectedLogLoss(closingHomeProb, rawHomeProb);
  sumCalMlLL += expectedLogLoss(closingHomeProb, calHomeProb);
  sumMarketBrier += expectedBrier(closingHomeProb, closingHomeProb);
  sumRawMlBrier += expectedBrier(closingHomeProb, rawHomeProb);

  const mlGapPp = Number(((rawHomeProb - closingHomeProb) * 100).toFixed(2));
  maxRawMlGapPp = Math.max(maxRawMlGapPp, Math.abs(mlGapPp));

  // Margin compression diagnostic: market implied home margin is -homeSpread (> 0 when Team A is favorite)
  const marketHomeMargin = -c.homeSpread;
  const modelHomeMargin = res.prediction.modelMargin;
  const marginCompressionPts = Number((marketHomeMargin - modelHomeMargin).toFixed(2)); // > 0 => compressed toward zero!

  const spreadPickSide = spreadMarket.pick; // 'away' means underdog Team B was picked!
  const spreadRawEvPct = spreadMarket.ev_pct ?? 0;

  if (c.tier === 'heavy' || c.tier === 'blowout') {
    heavyBlowoutCount++;
    if (marginCompressionPts > 0.25) marginCompressedTowardZeroCount++;
    sumMarginCompressionPts += marginCompressionPts;
    if (spreadPickSide === 'away' && spreadRawEvPct > 0) {
      underdogSpreadFlaggedCount++;
      maxRawSpreadUnderdogEvPct = Math.max(maxRawSpreadUnderdogEvPct, spreadRawEvPct);
    }
  }

  rows.push({
    case: c.id,
    tier: c.tier,
    closeHomePct: Number((closingHomeProb * 100).toFixed(1)),
    rawHomePct: Number((rawHomeProb * 100).toFixed(1)),
    mlGapPp,
    mktMargin: marketHomeMargin,
    modMargin: modelHomeMargin,
    compressPts: marginCompressionPts,
    spreadPick: spreadPickSide === 'away' ? `Team B +${-c.homeSpread}` : `Team A ${c.homeSpread}`,
    rawSprEvPct: spreadRawEvPct,
    auditStatus: audit.auditedStatus,
  });
}

const n = BENCHMARK_SLATE.length;
const avgMarketLL = sumMarketLL / n;
const avgRawMlLL = sumRawMlLL / n;
const avgCalMlLL = sumCalMlLL / n;
const deltaLL = avgRawMlLL - avgMarketLL;
const avgCompressionHeavy = heavyBlowoutCount > 0 ? sumMarginCompressionPts / heavyBlowoutCount : 0;

console.log('=== ITEM 5: BASE MODEL CALIBRATION & MARGIN COMPRESSION VERIFICATION ===\n');
console.table(rows);

console.log('\n--- Aggregate Calibration Metrics (vs Closing Line Benchmark) ---');
console.log(`Benchmark Closing Log-Loss (irreducible floor): ${avgMarketLL.toFixed(4)}`);
console.log(`Raw Base Model ML Log-Loss:                     ${avgRawMlLL.toFixed(4)} (excess KL = +${deltaLL.toFixed(4)})`);
console.log(`Post-Shrinkage Calibrated ML Log-Loss:          ${avgCalMlLL.toFixed(4)} (excess KL = +${(avgCalMlLL - avgMarketLL).toFixed(4)})`);
console.log(`Raw Model Brier vs Closing Brier:               ${(sumRawMlBrier / n).toFixed(4)} vs ${(sumMarketBrier / n).toFixed(4)}`);
console.log(`Max Raw-vs-Market ML Probability Gap:           ${maxRawMlGapPp.toFixed(2)} pp`);

console.log('\n--- Margin Compression Toward Zero Check (Heavy Favorites & Blowouts) ---');
console.log(`Heavy/Blowout Games Evaluated:                  ${heavyBlowoutCount}`);
console.log(`Games with Margin Compressed Toward Zero (>0.25): ${marginCompressedTowardZeroCount}/${heavyBlowoutCount}`);
console.log(`Mean Margin Compression on Heavy/Blowouts:      ${avgCompressionHeavy >= 0 ? '+' : ''}${avgCompressionHeavy.toFixed(2)} pts toward zero`);
console.log(`Heavy Underdogs Flagged +EV on Spread:          ${underdogSpreadFlaggedCount}/${heavyBlowoutCount} (max raw EV +${maxRawSpreadUnderdogEvPct.toFixed(1)}%)`);

// Post-fix calibration & margin-compression assertions
assert.ok(heavyBlowoutCount >= 4, 'Audit must test at least 4 heavy/blowout cases');
assert.ok(deltaLL <= 0.0005, `Raw base model excess KL must be <= 0.0005, got ${deltaLL.toFixed(4)}`);
assert.ok(maxRawMlGapPp <= 1.6, `Max raw-vs-market ML gap must be <= 1.6 pp, got ${maxRawMlGapPp.toFixed(2)} pp`);
assert.equal(underdogSpreadFlaggedCount, 0, `No heavy blowout underdog should be flagged phantom +EV on spread, got ${underdogSpreadFlaggedCount}`);
assert.ok(maxRawSpreadUnderdogEvPct <= 0, `Max heavy-underdog spread raw EV must be <= 0%, got ${maxRawSpreadUnderdogEvPct.toFixed(2)}%`);
assert.ok(avgCompressionHeavy <= 0.1, `Mean blowout margin compression toward zero must be <= 0.1 pts, got ${avgCompressionHeavy.toFixed(2)}`);

const earlyBlowoutIds = new Set(['nfl-blowout-early', 'ncaab-blowout-early']);
for (const row of rows) {
  if (earlyBlowoutIds.has(String(row.case))) {
    assert.ok(
      Math.abs(Number(row.compressPts)) <= 0.05,
      `Early-season blowout ${row.case} must have zero margin compression, got ${row.compressPts} pts`
    );
  }
}

console.log('\n✓ Item 5 CALIBRATION & MARGIN COMPRESSION VERIFICATION PASSED.');
