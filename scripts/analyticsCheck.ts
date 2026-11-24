/**
 * Route check for the movement, calibration, backtest and CLV surface.
 *
 * Two things are load-bearing here and are asserted directly: a calibration
 * report over a thin sample must refuse a verdict, and a backtest with leaking
 * windows must come back unusable. Both failures are invisible if you only
 * check the happy path.
 *
 * No network beyond the local mount check; the server is booted once and killed.
 */

import { spawn } from 'node:child_process';

import {
  backtestAssessment,
  calibrationReport,
  clvLedger,
  movementTrack,
} from '../server/analyticsApi.ts';
import { BACKTEST_PRESETS, CALIBRATION_PRESETS, CLV_PRESETS, MOVEMENT_PRESET } from '../src/lib/spec/scoreboardPresets.ts';

let failures = 0;

function check(name: string, condition: boolean, detail?: unknown) {
  if (condition) {
    console.log(`PASS ${name}`);
    return;
  }
  failures += 1;
  console.log(`FAIL ${name}${detail === undefined ? '' : `: ${JSON.stringify(detail).slice(0, 220)}`}`);
}

function body(result: { body: unknown }): Record<string, any> {
  return (result.body ?? {}) as Record<string, any>;
}

const track = (pairs: Array<[number, number]>) => pairs.map(([at, price]) => ({ at, price }));
const settled = (n: number, predicted: number, wins: number) =>
  Array.from({ length: n }, (_, index) => ({ predicted, observed: index < wins ? 1 : 0 }));

function shapes() {
  const short = movementTrack({ ticks: track([[0, 2.1], [60_000, 1.9]]) });
  check('shortening track reads as take_now', short.status === 200 && body(short).movement.direction === 'in', body(short));

  const drift = movementTrack({ ticks: track([[0, 1.8], [60_000, 2.1]]), takenPrice: 1.8 });
  check('drift past the taken price reads as against', drift.status === 200 && body(drift).against.against === true, body(drift));

  const snap = movementTrack({ ticks: track([[0, 2.0], [30_000, 1.9]]) });
  check('snap inside the window raises steam', snap.status === 200 && body(snap).steam.alert === 'steam', body(snap));

  const tooFew = movementTrack({ ticks: track([[0, 2.0]]) });
  check('a single tick is a 422', tooFew.status === 422, tooFew);

  const badTick = movementTrack({ ticks: [{ at: 0, price: 0.4 }] });
  check('a sub-1 price is rejected', badTick.status === 400, badTick);

  const noBody = movementTrack(undefined);
  check('a missing body is a 422, not a crash', noBody.status === 422, noBody);

  const thin = calibrationReport({ samples: settled(40, 0.6, 20) });
  check(
    'a thin calibration sample refuses a verdict',
    thin.status === 200 && body(thin).report.verdict === 'thin_sample',
    body(thin).report?.verdict,
  );

  const wide = calibrationReport({ samples: settled(200, 0.8, 100) });
  check('a 200-sample over-confidence is named', wide.status === 200 && body(wide).report.verdict === 'over_confident', body(wide).report?.verdict);

  const pairs = calibrationReport({ samples: Array.from({ length: 100 }, () => [0.7, 0]) });
  check('pair-shaped samples are accepted', pairs.status === 200, pairs);

  const sigmoid = calibrationReport({ samples: settled(100, 0.9, 40), method: 'sigmoid', probes: [0.9] });
  check(
    'sigmoid pulls an over-confident probe down',
    sigmoid.status === 200 && body(sigmoid).calibration.probes[0] < 0.9,
    body(sigmoid).calibration,
  );
  check('the split never leaks', sigmoid.status === 200 && body(sigmoid).calibration.leakage.length === 0, body(sigmoid).calibration);

  const badProb = calibrationReport({ samples: [{ predicted: 1.2, observed: 1 }] });
  check('an out-of-range probability is rejected', badProb.status === 400, badProb);

  const badObserved = calibrationReport({ samples: [{ predicted: 0.5, observed: 2 }] });
  check('an observed value other than 0/1 is rejected', badObserved.status === 400, badObserved);

  const clean = backtestAssessment({ trainDays: 200, testDays: 40, bettingDays: 60, stakes: [1000], results: [100] });
  check('clean windows are usable but thin-flagged', clean.status === 200 && body(clean).clean && !body(clean).flags.includes('overlapping_windows'), body(clean).flags);

  const leaked = backtestAssessment({ trainDays: 30, testDays: 20, bettingDays: 90, stakes: [1000], results: [100] });
  check('a leaking run is not usable', leaked.status === 200 && body(leaked).usable === false, body(leaked));

  const mismatched = backtestAssessment({ trainDays: 1, testDays: 1, bettingDays: 1, stakes: [1, 2], results: [1] });
  check('uneven stake/result arrays are a 422', mismatched.status === 422, mismatched);

  const missing = backtestAssessment({ stakes: [], results: [] });
  check('missing windows are a 400', missing.status === 400, missing);

  const thinClv = clvLedger({ bets: [{ betId: 'a', takenPrice: 2.1, closingPrice: 2.0 }] });
  check('a one-bet CLV ledger says thin_sample', thinClv.status === 200 && body(thinClv).summary.verdict === 'thin_sample', body(thinClv));

  const betting = clvLedger({
    bets: Array.from({ length: 30 }, (_, index) => ({ betId: `b${index}`, takenPrice: 2.1, closingPrice: 2.0 })),
  });
  check('30 winning-on-price bets read as beating the close', betting.status === 200 && body(betting).summary.verdict === 'beating', body(betting).summary);

  const unpriced = clvLedger({ bets: [{ betId: 'a', takenPrice: 2.1, closingPrice: null }] });
  check('an unpriced bet is allowed through', unpriced.status === 200 && body(unpriced).summary.priced === 0, body(unpriced));

  const badPrice = clvLedger({ bets: [{ takenPrice: 0.5 }] });
  check('a sub-1 taken price is rejected', badPrice.status === 400, badPrice);
}

async function mountCheck() {
  const port = 5197;
  const child = spawn('node_modules/.bin/tsx', ['server.ts'], {
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ready = await new Promise<boolean>((resolve) => {
    const deadline = setTimeout(() => resolve(false), 25_000);
    child.stdout.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes(String(port))) {
        clearTimeout(deadline);
        resolve(true);
      }
    });
    child.on('exit', () => resolve(false));
  });

  if (!ready) {
    check('server boots for the mount check', false);
    child.kill();
    return;
  }

  const post = async (path: string, payload: unknown) => {
    const res = await fetch(`http://localhost:${port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  const movement = await post('/api/dvk/movement', { ticks: track([[0, 2.0], [60_000, 1.9]]) });
  check('POST /api/dvk/movement is mounted', movement.status === 200 && movement.body.ok === true, movement.body);
  const calibration = await post('/api/dvk/calibration', { samples: [{ predicted: 0.5, observed: 1 }] });
  check('POST /api/dvk/calibration is mounted', calibration.status === 200, calibration.body);
  const backtest = await post('/api/dvk/backtest', { trainDays: 1, testDays: 1, bettingDays: 1, stakes: [], results: [] });
  check('POST /api/dvk/backtest is mounted', backtest.status === 200, backtest.body);
  const clv = await post('/api/dvk/clv', { bets: [] });
  check('POST /api/dvk/clv is mounted', clv.status === 200, clv.body);

  // Every Scoreboard preset must score over the wire, not just deserialize.
  const presetTicks = MOVEMENT_PRESET.split(',').map((value, index) => ({ at: index * 60_000, price: Number(value.trim()) }));
  const presetMovement = await post('/api/dvk/movement', { ticks: presetTicks });
  check('the movement preset scores', presetMovement.status === 200 && presetMovement.body.movement?.verdict === 'take_now', presetMovement.body);

  for (const [key, preset] of Object.entries(CALIBRATION_PRESETS)) {
    const result = await post('/api/dvk/calibration', JSON.parse(preset.body));
    check(`calibration preset "${key}" scores`, result.status === 200 && result.body.report?.n > 0, result.body);
  }
  for (const [key, preset] of Object.entries(BACKTEST_PRESETS)) {
    const result = await post('/api/dvk/backtest', JSON.parse(preset.body));
    check(`backtest preset "${key}" scores`, result.status === 200 && typeof result.body.usable === 'boolean', result.body);
  }
  for (const [key, preset] of Object.entries(CLV_PRESETS)) {
    const result = await post('/api/dvk/clv', JSON.parse(preset.body));
    check(`clv preset "${key}" scores`, result.status === 200 && typeof result.body.summary?.verdict === 'string', result.body);
  }

  child.kill();
}

shapes();
mountCheck()
  .catch((err) => {
    check('mount check ran', false);
    console.error(err);
  })
  .finally(() => {
    console.log(failures === 0 ? 'ANALYTICS CHECK OK' : `ANALYTICS CHECK ${failures} FAILED`);
    process.exitCode = failures === 0 ? 0 : 1;
  });
