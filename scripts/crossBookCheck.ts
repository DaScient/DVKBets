import assert from 'node:assert/strict';
import { probToAmericanOdds as specProbToAmerican } from '../src/lib/spec/oddsMath.ts';
import { probToAmericanOdds as serverProbToAmerican } from '../server/dvkMath.ts';
import {
  formatEventDateInTimeZone,
  isLiveInProgressEvent,
  isMainFullGameMoneylineMarket,
  isPregameEvent,
  matchTwoWayOutcomes,
  matchesSlateDateInTimeZone,
  resolveDisplayLeague,
  teamsMatchStrict,
} from '../server/teamMatching.ts';
import {
  analyzeCrossBookEfficiency,
  isCorruptTwoWayMoneyline,
} from '../server/predictionsQuant.ts';
import type { BookQuote } from '../src/types/sports.ts';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// ---------------------------------------------------------------------------
// 1. Team-Prefix Outcome Collisions ("Georgia" vs "Georgia Tech", "Arizona" vs "Arizona State")
// ---------------------------------------------------------------------------
test('teamsMatchStrict rejects base-vs-suffixed college rivals', () => {
  assert.equal(teamsMatchStrict('Georgia', 'Georgia Tech'), false);
  assert.equal(teamsMatchStrict('Georgia Bulldogs', 'Georgia Tech Yellow Jackets'), false);
  assert.equal(teamsMatchStrict('Arizona', 'Arizona State'), false);
  assert.equal(teamsMatchStrict('Arizona Wildcats', 'Arizona State Sun Devils'), false);
  assert.equal(teamsMatchStrict('Michigan', 'Michigan State'), false);
  assert.equal(teamsMatchStrict('Oklahoma', 'Oklahoma State'), false);
  assert.equal(teamsMatchStrict('Texas', 'Texas Tech'), false);
  assert.equal(teamsMatchStrict('Texas', 'Texas A&M'), false);

  // Positive equivalents still match
  assert.equal(teamsMatchStrict('Georgia', 'Georgia Bulldogs'), true);
  assert.equal(teamsMatchStrict('Georgia Tech', 'Georgia Tech Yellow Jackets'), true);
  assert.equal(teamsMatchStrict('Arizona', 'Arizona Wildcats'), true);
  assert.equal(teamsMatchStrict('Arizona State', 'Arizona State Sun Devils'), true);
});

test('matchTwoWayOutcomes binds Georgia Tech (+2200) and Georgia (-4500) distinctly', () => {
  // Put "Georgia Tech" FIRST in outcomes array — old loose `.includes()` bound Georgia -> Georgia Tech (+2200)!
  const outcomes = [
    { label: 'Georgia Tech', price: 2200 },
    { label: 'Georgia', price: -4500 },
  ];
  const matched = matchTwoWayOutcomes(outcomes, 'Georgia', 'Georgia Tech', {
    getLabel: (o) => o.label,
  });
  assert.ok(matched, 'Expected valid two-way binding');
  assert.notEqual(matched.homeIndex, matched.awayIndex, 'Leg A and Leg B must map to distinct outcomes');
  assert.equal(matched.home.label, 'Georgia');
  assert.equal(matched.home.price, -4500);
  assert.equal(matched.away.label, 'Georgia Tech');
  assert.equal(matched.away.price, 2200);
});

test('matchTwoWayOutcomes binds Arizona State (+270) and Arizona (-340) with full/short labels', () => {
  const outcomes = [
    { label: 'Arizona State Sun Devils', price: 270 },
    { label: 'Arizona Wildcats', price: -340 },
  ];
  const matched = matchTwoWayOutcomes(outcomes, 'Arizona', 'Arizona State', {
    getLabel: (o) => o.label,
  });
  assert.ok(matched, 'Expected valid two-way binding');
  assert.notEqual(matched.homeIndex, matched.awayIndex);
  assert.equal(matched.home.label, 'Arizona Wildcats');
  assert.equal(matched.home.price, -340);
  assert.equal(matched.away.label, 'Arizona State Sun Devils');
  assert.equal(matched.away.price, 270);
});

test('matchTwoWayOutcomes fails closed when only one distinct outcome exists', () => {
  const brokenOutcomes = [
    { label: 'Georgia Tech', price: 2200 },
    { label: 'Georgia Tech', price: 2200 },
  ];
  const matched = matchTwoWayOutcomes(brokenOutcomes, 'Georgia', 'Georgia Tech', {
    getLabel: (o) => o.label,
  });
  assert.equal(matched, null);
});

test('isMainFullGameMoneylineMarket rejects alternate, period, 3-way, and prop moneylines', () => {
  assert.equal(isMainFullGameMoneylineMarket('Moneyline'), true);
  assert.equal(isMainFullGameMoneylineMarket('h2h'), true);
  assert.equal(isMainFullGameMoneylineMarket('ML'), true);
  assert.equal(isMainFullGameMoneylineMarket('Alternate Moneyline'), false);
  assert.equal(isMainFullGameMoneylineMarket('1st Quarter Moneyline'), false);
  assert.equal(isMainFullGameMoneylineMarket('1H Moneyline'), false);
  assert.equal(isMainFullGameMoneylineMarket('3-Way Moneyline'), false);
  assert.equal(isMainFullGameMoneylineMarket('Live Moneyline'), false);
  assert.equal(isMainFullGameMoneylineMarket('Player Props Moneyline'), false);
});

// ---------------------------------------------------------------------------
// 2. Corrupt Two-Way Moneyline Quarantine (+X / +X and impliedSum < 0.88)
// ---------------------------------------------------------------------------
test('Corrupt quote quarantine excludes +2200/+2200 and impliedSum < 0.88 from arbs and sharp consensus', () => {
  const identicalDogs = isCorruptTwoWayMoneyline(2200, 2200);
  assert.equal(identicalDogs.corrupt, true);

  const extremePalp = isCorruptTwoWayMoneyline(570, -105); // 1/6.7 + 1/1.9524 = 0.6615 < 0.88
  assert.equal(extremePalp.corrupt, true);

  const validLine = isCorruptTwoWayMoneyline(-115, -105);
  assert.equal(validLine.corrupt, false);

  const quotes: BookQuote[] = [
    {
      book: 'draftkings',
      providerLabel: 'DraftKings',
      moneyline: { homePrice: 2200, awayPrice: 2200 }, // Corrupted Georgia/Georgia Tech collision
      updatedAt: 1_700_000_000_000,
    },
    {
      book: 'fanduel',
      providerLabel: 'FanDuel',
      moneyline: { homePrice: -300, awayPrice: 245 },
      updatedAt: 1_700_000_000_000,
    },
    {
      book: 'betmgm',
      providerLabel: 'BetMGM',
      moneyline: { homePrice: -290, awayPrice: 240 },
      updatedAt: 1_700_000_000_000,
    },
  ];

  const analysis = analyzeCrossBookEfficiency({
    eventId: 'evt-uga-gt',
    eventName: 'Georgia Tech @ Georgia',
    domain: 'ncaaf',
    league: 'NCAA Football',
    start: '2026-11-29T00:30:00Z',
    homeName: 'Georgia',
    awayName: 'Georgia Tech',
    quotes,
    nowMs: 1_700_000_000_000,
  });

  assert.equal(analysis.arbs.length, 0, 'Corrupt +2200/+2200 quote must not produce top-board arb');
  assert.equal(analysis.quarantinedQuotes?.length, 1, 'Corrupt DK quote must be recorded in quarantine');
  assert.equal(analysis.quarantinedQuotes?.[0].book, 'draftkings');
  // Sharp benchmark must reflect clean FanDuel/BetMGM (~72% home), NOT corrupted 50%
  assert.ok((analysis.sharpBenchmark?.homeNoVigProb ?? 0) > 0.7);
});

// ---------------------------------------------------------------------------
// 3. probToAmericanOdds Serialization & Runtime Parity
// ---------------------------------------------------------------------------
test('probToAmericanOdds converts fair probabilities symmetrically across spec and server', () => {
  assert.equal(specProbToAmerican(0.5), 100);
  assert.equal(serverProbToAmerican(0.5), 100);
  assert.equal(specProbToAmerican(0.74), -285);
  assert.equal(serverProbToAmerican(0.74), -285);
  assert.equal(specProbToAmerican(0.25), 300);
  assert.equal(serverProbToAmerican(0.25), 300);
  assert.equal(specProbToAmerican(0.7297), -270);
  assert.equal(specProbToAmerican(null), null);
  assert.equal(specProbToAmerican(undefined), null);
  assert.equal(specProbToAmerican(0), null);
  assert.equal(specProbToAmerican(1), null);
  assert.equal(specProbToAmerican(Number.NaN), null);
});

// ---------------------------------------------------------------------------
// 4. Sharp Consensus: Pinnacle Priority & Self-Exclusion
// ---------------------------------------------------------------------------
test('Sharp consensus never grades a book against itself and prioritizes Pinnacle', () => {
  // Single-book event: DraftKings alone MUST produce zero sharpEdges (never DraftKings vs DraftKings)
  const singleBookAnalysis = analyzeCrossBookEfficiency({
    eventId: 'evt-single',
    eventName: 'Team A @ Team B',
    domain: 'ncaaf',
    league: 'NCAA Football',
    start: '2026-11-29T00:00:00Z',
    homeName: 'Team B',
    awayName: 'Team A',
    quotes: [
      {
        book: 'draftkings',
        providerLabel: 'DraftKings',
        moneyline: { homePrice: -150, awayPrice: 130 },
        updatedAt: 1_700_000_000_000,
      },
    ],
  });
  assert.equal(singleBookAnalysis.sharpEdges.length, 0, 'Single retail book must never self-reference');

  // Multi-book without Pinnacle/SGO Fair: retail books MUST NOT grade each other as sharp anchor
  const multiNoPinny = analyzeCrossBookEfficiency({
    eventId: 'evt-multi',
    eventName: 'Arizona State @ Arizona',
    domain: 'ncaaf',
    league: 'NCAA Football',
    start: '2026-11-29T02:00:00Z',
    homeName: 'Arizona',
    awayName: 'Arizona State',
    quotes: [
      {
        book: 'draftkings',
        providerLabel: 'DraftKings',
        moneyline: { homePrice: -200, awayPrice: 170 },
        updatedAt: 1_700_000_000_000,
      },
      {
        book: 'fanduel',
        providerLabel: 'FanDuel',
        moneyline: { homePrice: -240, awayPrice: 198 },
        updatedAt: 1_700_000_000_000,
      },
      {
        book: 'betmgm',
        providerLabel: 'BetMGM',
        moneyline: { homePrice: -235, awayPrice: 192 },
        updatedAt: 1_700_000_000_000,
      },
    ],
  });

  assert.equal(
    multiNoPinny.sharpBenchmark?.verifiedSharp,
    false,
    'Retail-only consensus must be flagged verifiedSharp=false'
  );
  assert.equal(
    multiNoPinny.sharpEdges.length,
    0,
    'Soft retail books must never serve as the sharp anchor against each other'
  );

  // Multi-book WITH Pinnacle: Pinnacle takes strict priority and Pinnacle itself is not graded as retail
  const withPinny = analyzeCrossBookEfficiency({
    eventId: 'evt-pinny',
    eventName: 'Chiefs @ Bills',
    domain: 'nfl',
    league: 'NFL',
    start: '2026-11-29T21:25:00Z',
    homeName: 'Bills',
    awayName: 'Chiefs',
    quotes: [
      {
        book: 'pinnacle_mirror',
        providerLabel: 'Pinnacle',
        moneyline: { homePrice: -145, awayPrice: 132 },
        updatedAt: 1_700_000_000_000,
      },
      {
        book: 'draftkings',
        providerLabel: 'DraftKings',
        moneyline: { homePrice: -125, awayPrice: 105 },
        updatedAt: 1_700_000_000_000,
      },
    ],
  });

  assert.equal(withPinny.sharpBenchmark?.verifiedSharp, true);
  assert.ok(withPinny.sharpEdges.length > 0);
  for (const e of withPinny.sharpEdges) {
    assert.equal(e.sharpAnchorBook, 'pinnacle_mirror');
    assert.equal(e.sharpSourceLabel, 'Pinnacle');
    assert.notEqual(e.retailBook, 'pinnacle_mirror');
  }

  // Multi-book WITH SGO Fair: SGO Fair is a verified sharp anchor for +EV, never an executable arb/middle leg
  const withSgoFair = analyzeCrossBookEfficiency({
    eventId: 'evt-sgo-fair',
    eventName: 'Team A @ Team B',
    domain: 'nba',
    league: 'NBA',
    start: '2026-11-29T23:00:00Z',
    homeName: 'Team B',
    awayName: 'Team A',
    quotes: [
      {
        book: 'sgo_fair',
        providerLabel: 'SGO Fair',
        moneyline: { homePrice: -160, awayPrice: 150 },
        updatedAt: 1_700_000_000_000,
      },
      {
        book: 'draftkings',
        providerLabel: 'DraftKings',
        moneyline: { homePrice: -120, awayPrice: 100 },
        updatedAt: 1_700_000_000_000,
      },
    ],
  });

  assert.equal(withSgoFair.sharpBenchmark?.verifiedSharp, true);
  assert.equal(withSgoFair.sharpBenchmark?.anchorBook, 'sgo_fair');
  assert.ok(withSgoFair.sharpEdges.length > 0, 'SGO Fair must produce verified +EV edges against retail');
  assert.equal(
    withSgoFair.arbs.filter((a) => a.bookA === 'sgo_fair' || a.bookB === 'sgo_fair').length,
    0,
    'SGO Fair must never appear as an executable arb leg'
  );

  // League normalization never leaks "ALL"
  assert.equal(resolveDisplayLeague('ncaaf', 'ALL'), 'NCAA Football');
  assert.equal(resolveDisplayLeague('nba', 'ALL'), 'NBA');
});

// ---------------------------------------------------------------------------
// 5. Pre-Game Slate Gating & Timezone-Consistent Date Formatting
// ---------------------------------------------------------------------------
test('isPregameEvent gates out live, finished, and already-started games', () => {
  const nowMs = Date.parse('2026-11-28T20:00:00Z');

  // Future scheduled game -> allowed
  assert.equal(
    isPregameEvent({ status: 'scheduled', start: '2026-11-29T02:00:00Z', nowMs }),
    true
  );
  assert.equal(
    isPregameEvent({ status: 'not_started', start: '2026-11-29T02:00:00Z', nowMs }),
    true
  );

  // In-progress game (e.g. Thunder @ Pacers 4th quarter) -> excluded from pre-game
  assert.equal(
    isPregameEvent({ status: 'in_progress', start: '2026-11-28T18:00:00Z', nowMs }),
    false
  );
  assert.equal(
    isPregameEvent({ status: 'in', start: '2026-11-28T21:00:00Z', nowMs }),
    false
  );
  assert.equal(
    isLiveInProgressEvent({ status: 'in_progress', start: '2026-11-28T18:00:00Z', nowMs }),
    true
  );

  // Past commence time even with status='scheduled' -> excluded
  assert.equal(
    isPregameEvent({ status: 'scheduled', start: '2026-11-28T19:30:00Z', nowMs }),
    false
  );

  // Finished game -> excluded
  assert.equal(
    isPregameEvent({ status: 'post', start: '2026-11-28T15:00:00Z', nowMs }),
    false
  );
});

test('formatEventDateInTimeZone derives weekday and MM/DD from the same IANA timezone (no UTC drift)', () => {
  // Saturday night 9:00 PM EST kickoff -> 2026-11-29T02:00:00Z
  const et = formatEventDateInTimeZone('2026-11-29T02:00:00Z', 'America/New_York');
  assert.ok(et);
  assert.equal(et.weekday, 'Sat');
  assert.equal(et.mmdd, '11/28');
  assert.equal(et.label, 'Sat 11/28');
  assert.equal(et.ymd, '2026-11-28');

  // Same timestamp in UTC is Sun 11/29 (consistent within UTC)
  const utc = formatEventDateInTimeZone('2026-11-29T02:00:00Z', 'UTC');
  assert.ok(utc);
  assert.equal(utc.weekday, 'Sun');
  assert.equal(utc.mmdd, '11/29');
  assert.equal(utc.label, 'Sun 11/29');

  // Slate date matching in America/New_York matches 11/28 and rejects 11/29
  assert.equal(matchesSlateDateInTimeZone('2026-11-29T02:00:00Z', '2026-11-28', 'America/New_York'), true);
  assert.equal(matchesSlateDateInTimeZone('2026-11-29T02:00:00Z', '2026-11-29', 'America/New_York'), false);
});

console.log(`\nAll ${passed} cross-book ingestion, quarantine, sharp consensus, fair-odds & pre-game tests passed.`);
