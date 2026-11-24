/**
 * Request shaping for the sources and scouting routes.
 *
 * Kept out of `server.ts` so the translation from HTTP body to kernel input is
 * testable on its own, and so the routes stay thin. Every handler here returns a
 * status and a body rather than touching `res`, which is what lets
 * `scripts/routeCheck.ts` drive them without a socket.
 *
 * The rules the shapes enforce are the ones the kernel already owns: a scrape
 * divides by requested URLs so a run cannot look clean, a recommendation needs
 * three named predictors before it will speak, and a fallback price always says
 * which rung produced it.
 */

import { bookCount, devig1x2, parseScrapeRows } from '../src/lib/scouting/football.ts';
import { parityPrice, resolveQuote, type SnapshotQuote } from '../src/lib/scouting/oddsFallback.ts';
import { recommendFromScouting, type ScoutingInput } from '../src/lib/scouting/recommend.ts';
import {
  MIN_TRUSTED_SUCCESS_RATE,
  SOURCE_REGISTRY,
  ScrapeBuffer,
  coveredMarkets,
  sourcesForCommand,
  sourcesForSport,
  type ScrapeCommand,
} from '../src/lib/scouting/registry.ts';
import {
  buildBand,
  decideTopPredictor,
  leaveOneOutAccuracy,
  weightedConsensus,
  type ExpertCall,
  type MarketSide,
} from '../src/lib/scouting/topPredictor.ts';
/**
 * Structurally the fields of a book quote the ladder needs. `BookKey` is a closed
 * union of US books, but the worker feed also carries European books through it,
 * so the ladder takes the fields rather than the branded type.
 */
export interface LadderBookQuote {
  book: string;
  stale?: boolean;
  ageSeconds?: number | null;
  moneyline?: { homePrice: number | null; awayPrice: number | null; drawPrice?: number | null } | null;
}

export interface RouteResult {
  status: number;
  body: unknown;
}

const SIDES: MarketSide[] = ['home', 'draw', 'away'];
const COMMANDS: ScrapeCommand[] = ['upcoming', 'historic', 'live', 'community', 'team', 'search'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bad(status: number, error: string, extra: Record<string, unknown> = {}): RouteResult {
  return { status, body: { ok: false, error, ...extra } };
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * The registry, filtered. `sports` is what the registry can serve, never a
 * promise of prices — a delegating source emits listings only.
 */
export function sourceRegistry(query: { sport?: string; command?: string }): RouteResult {
  const sport = query.sport?.trim().toLowerCase() || null;
  const command = query.command?.trim().toLowerCase() as ScrapeCommand | undefined;

  if (command && !COMMANDS.includes(command)) {
    return bad(400, `Unknown command "${command}".`, { commands: COMMANDS });
  }

  let sources = SOURCE_REGISTRY;
  if (sport) sources = sourcesForSport(sport);
  if (command) sources = sources.filter((source) => source.commands.includes(command));
  if (sport && command) sources = sourcesForSport(sport).filter((source) => source.commands.includes(command));

  return {
    status: 200,
    body: {
      ok: true,
      minTrustedSuccessRate: MIN_TRUSTED_SUCCESS_RATE,
      count: sources.length,
      sources,
      sports: [...new Set(SOURCE_REGISTRY.map((source) => source.sport))].sort(),
      commands: COMMANDS,
    },
  };
}

/**
 * Finalize a scrape summary through the real buffer, so the divide-by-requested
 * rule and the `degraded` flag are the same ones the harvest path applies.
 */
export function trustFromSummary(rawBody: unknown): RouteResult {
  const body = isRecord(rawBody) ? rawBody : {};
  const requested = finite(body.requested);
  const successful = finite(body.successful) ?? 0;
  if (requested == null || requested < 0) return bad(400, '`requested` must be a non-negative number.');
  if (successful < 0) return bad(400, '`successful` must not be negative.');

  const buffer = new ScrapeBuffer<{ market?: string }>();
  buffer.request(requested);
  // `successful` is the count; the rows are only carried when the caller has
  // them, and then they are what `coveredMarkets` can read.
  const rows = Array.isArray(body.success) ? body.success : [];
  for (let index = 0; index < Math.max(rows.length, successful); index += 1) {
    const row = rows[index];
    buffer.ok(isRecord(row) ? row : {});
  }
  const failures = Array.isArray(body.failed) ? body.failed : [];
  for (const [index, entry] of failures.entries()) {
    const failure = isRecord(entry) ? entry : {};
    buffer.fail(String(failure.url ?? `row-${index}`), 'unknown', String(failure.message ?? 'failed'));
  }

  const result = buffer.finalize();
  return {
    status: 200,
    body: {
      ok: true,
      stats: result.stats,
      partialResults: result.partialResults,
      trusted: !result.stats.degraded && result.stats.successRate >= MIN_TRUSTED_SUCCESS_RATE,
      coveredMarkets: coveredMarkets(result),
    },
  };
}

/**
 * Turn raw oddsharvester rows into a football board. Matches with no complete
 * book are dropped rather than priced off one leg, and the book count is the
 * truthful one — a book needs a home price to count.
 */
export function scrapeBoard(rawBody: unknown): RouteResult {
  const body = isRecord(rawBody) ? rawBody : {};
  const rows = Array.isArray(body.rows) ? body.rows.filter(isRecord) : [];
  if (rows.length === 0) return bad(400, '`rows` must be a non-empty array of scrape rows.');

  const matches = parseScrapeRows(rows);
  if (matches.length === 0) return bad(422, 'No match carried a complete book — nothing to price.');

  const stripped = matches.map((match) => ({
    matchLink: match.matchLink,
    homeTeam: match.homeTeam,
    awayTeam: match.awayTeam,
    league: match.league,
    matchDate: match.matchDate,
    provisional: match.provisional,
    blockedRows: match.blockedRows,
    bookCount: bookCount(match),
    books: Object.keys(match.books),
    devig: Object.fromEntries(
      Object.keys(match.books)
        .map((book) => [book, devig1x2(match, book)] as const)
        .filter(([, devigged]) => devigged != null),
    ),
  }));

  return {
    status: 200,
    body: {
      ok: true,
      count: stripped.length,
      /** Thinnest first: the matches with the fewest books are the fragile ones. */
      matches: stripped.sort((a, b) => a.bookCount - b.bookCount),
      thinMatches: stripped.filter((match) => match.bookCount < 3).length,
    },
  };
}

function parseCalls(raw: unknown): ExpertCall[] | string {
  if (!Array.isArray(raw) || raw.length === 0) return '`expertCalls` must be a non-empty array.';
  const calls: ExpertCall[] = [];
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) return `expertCalls[${index}] must be an object.`;
    const home = finite(entry.home);
    const away = finite(entry.away);
    if (home == null || home <= 1) return `expertCalls[${index}].home must be a decimal price above 1.`;
    if (away == null || away <= 1) return `expertCalls[${index}].away must be a decimal price above 1.`;
    const draw = finite(entry.draw);
    if (draw != null && draw <= 1) return `expertCalls[${index}].draw must be a decimal price above 1.`;
    calls.push({
      expertId: String(entry.expertId ?? `expert-${index}`),
      home,
      away,
      draw,
      priorAccuracy: finite(entry.priorAccuracy) ?? undefined,
    });
  }
  return calls;
}

/** The composite: band, fade, feed trust and price all pass through one gate. */
export function scoutingRecommendation(rawBody: unknown): RouteResult {
  const body = isRecord(rawBody) ? rawBody : {};
  const calls = parseCalls(body.expertCalls);
  if (typeof calls === 'string') return bad(400, calls);

  const availablePrice = finite(body.availablePrice);
  if (availablePrice != null && availablePrice <= 1) return bad(400, '`availablePrice` must be a decimal price above 1.');
  const priceSources: NonNullable<ScoutingInput['priceSource']>[] = ['live_book', 'recent_snapshot', 'stale_snapshot', 'parity_derived'];
  const priceSource = typeof body.priceSource === 'string' ? (body.priceSource as NonNullable<ScoutingInput['priceSource']>) : null;
  if (priceSource && !priceSources.includes(priceSource)) {
    return bad(400, `\`priceSource\` must be one of ${priceSources.join(', ')}.`);
  }

  const recommendation = recommendFromScouting({
    sport: String(body.sport ?? 'football').slice(0, 32),
    matchRef: String(body.matchRef ?? 'unknown').slice(0, 64),
    expertCalls: calls,
    crowd: isRecord(body.crowd)
      ? { picks: Math.max(0, finite(body.crowd.picks) ?? 0), wins: Math.max(0, finite(body.crowd.wins) ?? 0) }
      : null,
    availablePrice,
    priceSource: priceSource ?? undefined,
    scrapeSuccessRate: finite(body.scrapeSuccessRate) ?? undefined,
    settlementHint: typeof body.settlementHint === 'string' ? body.settlementHint.slice(0, 160) : null,
    bankrollCents: finite(body.bankrollCents) ?? undefined,
  });

  // A withheld call is a real answer, so it is 422: the field spoke and said no.
  return { status: recommendation.decision === 'no_bet' ? 422 : 200, body: { ok: true, ...recommendation } };
}

/** Field shape without a price: the band, its agreement and per-expert accuracy. */
export function predictorBand(rawBody: unknown): RouteResult {
  const body = isRecord(rawBody) ? rawBody : {};
  const calls = parseCalls(body.expertCalls);
  if (typeof calls === 'string') return bad(400, calls);

  const decision = decideTopPredictor(calls, { marketPrice: finite(body.marketPrice) });
  if (!decision) return bad(422, 'Need at least three named predictors to form a band.');

  const sides = (Array.isArray(body.sides) ? body.sides : ['home', 'away']).filter(
    (side): side is MarketSide => typeof side === 'string' && SIDES.includes(side as MarketSide),
  );

  return {
    status: 200,
    body: {
      ok: true,
      decision,
      bands: sides.map((side) => buildBand(calls, side)).filter((band) => band != null),
      consensus: weightedConsensus(calls),
      accuracy: Object.fromEntries(calls.map((call) => [call.expertId, leaveOneOutAccuracy(calls, call.expertId)])),
    },
  };
}

/**
 * The fallback ladder for one side of one event. A live book price wins, then
 * same-book snapshots decay, then parity — flagged, because a derived price
 * inherits the opposite leg's vig.
 */
export function quoteLadder(item: { books?: LadderBookQuote[] | null }, query: { side?: string; book?: string }): RouteResult {
  const side = (query.side ?? 'home').toLowerCase() as MarketSide;
  if (!SIDES.includes(side)) return bad(400, '`side` must be home, draw or away.');
  const opposite: MarketSide = side === 'home' ? 'away' : 'home';

  const books = (item.books ?? []).filter((quote) => quote != null);
  if (books.length === 0) return bad(422, 'Event carries no book quotes to fall back through.');

  const toDecimalOrNull = (raw: number | null | undefined): number | null => {
    if (raw == null || !Number.isFinite(raw) || raw === 0) return null;
    if (Math.abs(raw) >= 100) {
      return raw > 0 ? Number((1 + raw / 100).toFixed(4)) : Number((1 + 100 / Math.abs(raw)).toFixed(4));
    }
    return raw > 1.0001 ? raw : null;
  };

  const priceFor = (quote: LadderBookQuote | undefined, on: MarketSide): number | null => {
    if (on === 'home') return toDecimalOrNull(quote?.moneyline?.homePrice);
    if (on === 'draw') return toDecimalOrNull(quote?.moneyline?.drawPrice);
    return toDecimalOrNull(quote?.moneyline?.awayPrice);
  };

  const targetBook = query.book ? books.find((quote) => quote.book === query.book) : books[0];
  if (!targetBook) return bad(404, `Book "${query.book}" is not quoting this event.`);

  const livePrice = targetBook.stale ? null : priceFor(targetBook, side);
  // Parity derivation only applies to 2-way complementary sides (never to 3-way draw).
  const oppositeLivePrice = side === 'draw' || targetBook.stale ? null : priceFor(targetBook, opposite);

  // Same book only: a rival's live price is rung 1 *for that rival*, so here it
  // is not a stale quote of this one.
  const snapshots: SnapshotQuote[] = books
    .filter((quote) => quote.book === targetBook.book)
    .map((quote) => ({
      price: priceFor(quote, side) ?? 0,
      ageMinutes: (quote.ageSeconds ?? (quote.stale ? 3_600 : 0)) / 60,
      book: quote.book,
    }))
    .filter((snapshot) => snapshot.price > 1.0001);

  const ladder = resolveQuote({ livePrice, snapshots, oppositeLivePrice });
  return {
    status: ladder.usable ? 200 : 422,
    body: {
      ok: ladder.usable,
      side,
      book: targetBook.book,
      ...ladder,
      /** True when the number must go through the de-vig again before it is fair. */
      needsDevig: ladder.derived,
      counterpart: oppositeLivePrice != null ? parityPrice(oppositeLivePrice) : null,
      quotingBooks: books.map((quote) => quote.book),
    },
  };
}
