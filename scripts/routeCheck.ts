/**
 * Route check for the sources and scouting surface.
 *
 * Drives the request shapers the routes are built from, then boots the server
 * once to prove the routes are actually mounted. The load-bearing case is the
 * scrape trust math: a run that loses half its pages must not report 100%, so it
 * is asserted directly rather than inferred from a docstring.
 *
 * No network: the quote ladder is driven from a synthetic event, never a fetch.
 */

import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

import { predictorBand, quoteLadder, scrapeBoard, scoutingRecommendation, sourceRegistry, trustFromSummary } from '../server/scoutingApi.ts';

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

const fixture = JSON.parse(readFileSync('tests/fixtures/oddsharvester/football-1x2.json', 'utf8')) as Record<string, unknown>[];

function main() {
  const all = sourceRegistry({});
  check('registry lists every source', all.status === 200 && body(all).count === 5, body(all).count);

  const football = sourceRegistry({ sport: 'football' });
  check('registry filters by sport', football.status === 200 && body(football).count === 1, body(football).sources);

  const listing = sourceRegistry({ command: 'search' });
  check('only the listing source can search', listing.status === 200 && body(listing).sources.every((s: { emits: string }) => s.emits === 'listing'), body(listing).sources);

  check('unknown command is refused', sourceRegistry({ command: 'nope' }).status === 400);

  // The whole point of the port: 5 of 10 requested is 50%, not 100%.
  const half = body(trustFromSummary({ requested: 10, successful: 5, failed: [] }));
  check('success rate divides by requested, not by successes', half.stats?.successRate === 50, half.stats);
  check('a pristine-looking partial run is still not trusted', half.trusted === false && half.stats?.degraded === false, half);

  const clean = body(trustFromSummary({ requested: 10, successful: 10, failed: [] }));
  check('a full run is trusted', clean.trusted === true && clean.stats?.successRate === 100, clean);

  const lossy = body(trustFromSummary({ requested: 10, successful: 9, failed: [{ url: 'u', message: 'boom' }] }));
  check('one failed row marks the run degraded', lossy.stats?.degraded === true && lossy.trusted === false, lossy);

  const board = scrapeBoard({ rows: fixture });
  check('scrape rows parse into a priced board', board.status === 200 && body(board).count > 0, board.status);
  check('the board reports a truthful book count', body(board).matches.every((m: { bookCount: number; books: string[] }) => m.bookCount === m.books.length), body(board).matches?.[0]);

  const provisional = JSON.parse(readFileSync('tests/fixtures/oddsharvester/provisional-no-final-score.json', 'utf8')) as Record<string, unknown>[];
  const provisionalBoard = body(scrapeBoard({ rows: provisional }));
  check('a match with no final score is marked provisional', provisionalBoard.matches?.some((m: { provisional: boolean }) => m.provisional) === true, provisionalBoard.count);

  check('an empty scrape is refused', scrapeBoard({ rows: [] }).status === 400);

  const calls = [
    { expertId: 'a', home: 1.8, away: 2.1 },
    { expertId: 'b', home: 1.82, away: 2.05 },
    { expertId: 'c', home: 1.79, away: 2.12 },
  ];
  const band = body(predictorBand({ expertCalls: calls }));
  check('three agreeing experts form a band', band.ok === true && band.decision?.band?.side != null, band);
  check('too thin a field is refused', predictorBand({ expertCalls: calls.slice(0, 2) }).status === 422);

  const lean = body(scoutingRecommendation({ expertCalls: calls, availablePrice: 2.4, sport: 'football' }));
  check('a price clearing the field produces a side', lean.decision === 'bet' || lean.decision === 'lean', lean);

  const short = body(scoutingRecommendation({ expertCalls: calls, availablePrice: 1.4 }));
  check('a price short of fair is withheld', short.decision === 'no_bet' && short.blockers?.length > 0, short);
  check('a withheld call answers 422', scoutingRecommendation({ expertCalls: calls, availablePrice: 1.4 }).status === 422);

  // Ladder: a live price wins outright, a stale book falls back and is labelled.
  const live = { books: [{ book: 'bwin.fr', moneyline: { homePrice: 2.05, awayPrice: 1.85 } }] };
  const liveResult = body(quoteLadder(live, { side: 'home' }));
  check('a live quote is rung one', liveResult.rung === 'live_book' && liveResult.price === 2.05 && liveResult.needsDevig === false, liveResult);

  const stale = { books: [{ book: 'bwin.fr', stale: true, ageSeconds: 900, moneyline: { homePrice: null, awayPrice: null } }] };
  const staleResult = body(quoteLadder(stale, { side: 'home' }));
  check('an event with nothing to derive from refuses a price', staleResult.rung === 'none' && staleResult.ok === false, staleResult);

  const derived = body(quoteLadder({ books: [{ book: 'bwin.fr', moneyline: { homePrice: null, awayPrice: 1.85 } }] }, { side: 'home' }));
  check('parity is the last rung and is flagged', derived.rung === 'parity_derived' && derived.derived === true && derived.needsDevig === true, derived);

  const snapshotted = body(quoteLadder({ books: [{ book: 'bwin.fr', stale: true, ageSeconds: 120, moneyline: { homePrice: 2.02, awayPrice: 1.86 } }] }, { side: 'home' }));
  check('a snapshot rung carries a decay weight below one', ['recent_snapshot', 'stale_snapshot'].includes(snapshotted.rung) && (snapshotted.weight ?? 1) < 1, snapshotted);

  check('an event with no books cannot be priced', quoteLadder({ books: [] }, { side: 'home' }).status === 422);
  check('a book that is not quoting is a 404', quoteLadder(live, { side: 'home', book: 'nope' }).status === 404);
}

async function mounted(): Promise<void> {
  const port = 5198;
  const child = spawn('node_modules/.bin/tsx', ['server.ts'], {
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ready = new Promise<boolean>((resolve) => {
    const deadline = setTimeout(() => resolve(false), 25_000);
    child.stdout.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('listening') || chunk.toString().includes(String(port))) {
        clearTimeout(deadline);
        resolve(true);
      }
    });
    child.on('exit', () => resolve(false));
  });

  if (!(await ready)) {
    check('server boots for the mount check', false);
    child.kill();
    return;
  }

  const get = async (path: string) => {
    const res = await fetch(`http://localhost:${port}${path}`);
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const post = async (path: string, payload: unknown) => {
    const res = await fetch(`http://localhost:${port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  const sources = await get('/api/dvk/sources?sport=football');
  check('GET /api/dvk/sources is mounted', sources.status === 200 && sources.body.count === 1, sources.body);
  const quote = await get('/api/dvk/quote/nope?side=home');
  check('GET /api/dvk/quote is mounted', quote.status === 404 || quote.status === 502, quote.status);
  const trust = await post('/api/dvk/sources/trust', { requested: 4, successful: 2, failed: [] });
  check('POST /api/dvk/sources/trust is mounted', trust.status === 200 && trust.body.stats?.successRate === 50, trust.body);
  const recommend = await post('/api/dvk/scouting/recommend', { expertCalls: [] });
  check('POST /api/dvk/scouting/recommend is mounted', recommend.status === 400, recommend.body);

  const wallet = await get('/api/billing/wallet');
  check(
    'GET /api/billing/wallet is mounted and returns unauthenticated state',
    wallet.status === 200 && wallet.body.ok === true && wallet.body.authenticated === false,
    wallet.body,
  );

  const checkout = await post('/api/billing/create-checkout-session', { planKey: 'clubhouse_weekly' });
  check('POST /api/billing/create-checkout-session requires auth (401)', checkout.status === 401, checkout.status);

  const unlock = await post('/api/releases/test_evt/unlock', { convictionIndex: 85 });
  check('POST /api/releases/:id/unlock requires auth (401)', unlock.status === 401, unlock.status);

  const validCoupon = await post('/api/billing/validate-coupon', { code: 'homiesaz' });
  check(
    'POST /api/billing/validate-coupon accepts HOMIESAZ before Dec 31 2026',
    validCoupon.status === 200 && validCoupon.body.valid === true && validCoupon.body.code === 'HOMIESAZ',
    validCoupon.body,
  );

  const invalidCoupon = await post('/api/billing/validate-coupon', { code: 'INVALID99' });
  check(
    'POST /api/billing/validate-coupon rejects invalid code (400)',
    invalidCoupon.status === 400 && invalidCoupon.body.valid === false,
    invalidCoupon.body,
  );

  const redeemUnauth = await post('/api/billing/redeem-coupon', { code: 'HOMIESAZ' });
  check(
    'POST /api/billing/redeem-coupon requires auth (401)',
    redeemUnauth.status === 401,
    redeemUnauth.status,
  );

  const webhook = await fetch(`http://localhost:${port}/api/billing/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'evt_test', type: 'checkout.session.completed' }),
  });
  check(
    'POST /api/billing/webhook is mounted with raw body verifier (400 or 503, never 404)',
    webhook.status === 400 || webhook.status === 503,
    webhook.status,
  );

  child.kill();
}

main();
mounted()
  .catch((err) => {
    check('mount check ran', false);
    console.error(err);
  })
  .finally(() => {
    console.log(failures === 0 ? 'ROUTE CHECK OK' : `ROUTE CHECK ${failures} FAILED`);
    process.exitCode = failures === 0 ? 0 : 1;
  });
