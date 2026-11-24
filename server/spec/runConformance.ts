/**
 * Server-side conformance run: core vectors + derived fixture vectors.
 *
 * Fixture vectors are derived from the oddsharvester dumps in `tests/fixtures`
 * by a small reference reader, then asserted against the real adapter. That way
 * the adapter is checked against the source data rather than against its own
 * output, and the blocked-outcome/provisional rules have a failing vector if a
 * refactor drops them.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  auditProvenance,
  normaliseCarrier,
  runParity,
  runVectors,
  runPassed,
  type ConformanceRun,
  type ProvenanceAudit,
  type ParityResult,
  type Vector,
  type VectorResult,
} from '../../src/lib/spec/conformance.ts';
import { extractCarrier } from '../../src/lib/spec/embedding.ts';

const FIXTURE_DIR = join(process.cwd(), 'tests', 'fixtures', 'oddsharvester');
const VECTOR_DIR = join(process.cwd(), 'tests', 'vectors', 'conformance');
const GOLDEN_DIR = join(process.cwd(), 'tests', 'vectors', 'golden');

type RawRow = Record<string, unknown>;

function readJsonArray(path: string): RawRow[] {
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  if (Array.isArray(parsed)) return parsed as RawRow[];
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { success?: unknown[] }).success)) {
    return (parsed as { success: RawRow[] }).success;
  }
  return [];
}

function readVectorFile(dir: string): Vector[] {
  try {
    return readdirSync(dir)
      .filter((file) => file.endsWith('.json'))
      .flatMap((file) => readJsonArray(join(dir, file)) as unknown as Vector[]);
  } catch {
    return [];
  }
}

/**
 * Reference reader — deliberately naive and independent of the adapter. It only
 * answers the three questions the fixture vectors ask: how many complete books,
 * how many suspended rows, and what the score settles.
 */
function reference(rows: RawRow[]) {
  const books = new Set<string>();
  let blocked = 0;
  let provisional = true;
  const scores: Array<[number, number]> = [];

  for (const row of rows) {
    if (row.home_score != null && row.away_score != null) {
      provisional = false;
      scores.push([Number(row.home_score), Number(row.away_score)]);
    }
    for (const [key, value] of Object.entries(row)) {
      if (!key.endsWith('_market') || !Array.isArray(value)) continue;
      const market = key.slice(0, -'_market'.length);
      for (const entry of value as RawRow[]) {
        const blockedOutcomes = new Set((entry.blocked_outcomes as string[]) ?? []);
        if (blockedOutcomes.size > 0) {
          blocked += 1;
          continue;
        }
        const book = String(entry.bookmaker_name ?? '');
        if (market === '1x2' || market === 'home_away') {
          const home = extractCarrier(entry, 'home');
          const away = extractCarrier(entry, 'away');
          const gated = normaliseCarrier(home);
          if (gated.price != null && away != null) books.add(book);
        }
      }
    }
  }

  return { books: books.size, blocked, provisional, scores };
}

function settleReference(scores: Array<[number, number]>, bet: { market: string; side: string; line?: number }): string {
  const [home, away] = scores[0] ?? [0, 0];
  if (bet.market === '1x2') {
    const winner = home > away ? '1' : home < away ? '2' : 'X';
    return winner === bet.side ? 'won' : 'lost';
  }
  if (bet.market === 'totals') {
    const total = home + away;
    const line = bet.line ?? 0;
    if (total === line) return 'push';
    return (bet.side === 'over') === total > line ? 'won' : 'lost';
  }
  const adjusted = home + (bet.line ?? 0) - away;
  if (adjusted === 0) return 'push';
  return (bet.side === 'home') === adjusted > 0 ? 'won' : 'lost';
}

export function deriveFixtureVectors(): Vector[] {
  let files: string[];
  try {
    files = readdirSync(FIXTURE_DIR).filter((file) => file.endsWith('.json'));
  } catch {
    return [];
  }

  const vectors: Vector[] = [];
  for (const file of files) {
    const rows = readJsonArray(join(FIXTURE_DIR, file));
    if (rows.length === 0) continue;
    const expected = reference(rows);
    const slug = file.replace(/\.json$/, '');

    vectors.push({
      id: `fixture.parse.${slug}`,
      group: 'source.parse',
      rule: 'scrape.ledger',
      kind: 'port',
      description: `Blocked-outcome and book census matches the reference read of ${file}`,
      input: { rows },
      expected: { matches: 1, books: expected.books, blockedRows: expected.blocked },
    });

    if (expected.provisional) {
      vectors.push({
        id: `fixture.settle.${slug}.provisional`,
        group: 'sport.settle',
        rule: 'inplay.snapshot',
        kind: 'port',
        description: `${file} carries no final score, so it must void`,
        input: {
          match: { provisional: true, homeScore: null, awayScore: null },
          bet: { market: '1x2', side: '1' },
        },
        expected: 'void',
      });
      continue;
    }

    const [home, away] = expected.scores[0];
    const match = { provisional: false, homeScore: home, awayScore: away };
    const bets: Array<{ market: string; side: string; line?: number }> = [
      { market: '1x2', side: '1' },
      { market: '1x2', side: 'X' },
      { market: '1x2', side: '2' },
      { market: 'totals', side: 'over', line: home + away - 0.5 },
      { market: 'totals', side: 'under', line: home + away + 0.5 },
      { market: 'handicap', side: 'home', line: -(home - away) + 0.5 },
    ];
    for (const bet of bets) {
      vectors.push({
        id: `fixture.settle.${slug}.${bet.market}.${bet.side}.${bet.line ?? 'na'}`,
        group: 'sport.settle',
        rule: 'bet.rule',
        kind: 'port',
        description: `Settle ${bet.market}/${bet.side} on ${home}-${away} from ${file}`,
        input: { match, bet },
        expected: settleReference(expected.scores, bet),
      });
    }
  }
  return vectors;
}

export interface ConformanceReport {
  runAt: string;
  ok: boolean;
  core: ConformanceRun;
  fixture: ConformanceRun;
  parity: ParityResult[];
  provenance: ProvenanceAudit;
  failures: VectorResult[];
}

export function runAllVectors(): ConformanceReport {
  const core = runVectors([...readVectorFile(VECTOR_DIR), ...readVectorFile(GOLDEN_DIR)]);
  const fixture = runVectors(deriveFixtureVectors());
  const parity = runParity();
  const provenance = auditProvenance([...readVectorFile(VECTOR_DIR), ...readVectorFile(GOLDEN_DIR), ...deriveFixtureVectors()]);

  const parityFailed = parity.filter((result) => result.status === 'fail').length;
  const provenanceFailed = provenance.missing.length > 0;
  const ok = runPassed(core) && runPassed(fixture) && parityFailed === 0 && !provenanceFailed;

  return {
    runAt: new Date().toISOString(),
    ok,
    core,
    fixture,
    parity,
    provenance,
    failures: [...core.results, ...fixture.results].filter((result) => result.status === 'fail'),
  };
}
