/**
 * The DVK MCP tool set.
 *
 * Two rules from the upstream agent-surface contract shape everything here:
 *
 * 1. **A tool takes what the command takes.** No configuration file, no state
 *    the caller has to write down first — a call describes itself, so nothing is
 *    left behind to fall out of date.
 * 2. **A tool that can spend cannot spend by surprise.** `dvk_prepare` refuses
 *    unless the caller echoes back the figure `dvk_estimate_preparation` quoted.
 *
 * The tools are thin: every figure comes from `src/lib/spec`, so a tool and the
 * desk cannot drift, and the conformance vectors cover the same functions.
 */

import { z } from 'zod';
import { breakEvenProb, decimalToAmerican, decimalToFractional, evPerUnit, implied, parseAmerican, toDecimal } from '../lib/spec/oddsMath.ts';
import { devigAuto, devigByMethod } from '../lib/spec/devig.ts';
import { sizeStake, type StakingMode } from '../lib/spec/kelly.ts';
import { CACHE_TTL_MS, cacheKey, peekAny, peekFresh, put } from '../lib/spec/prepareCache.ts';
import { estimatePreparation, requireConfirm, type PreparationEstimate, type PreparationItem } from '../lib/spec/spend.ts';
import { evaluateSportMarketDistribution } from '../lib/spec/sportModels.ts';
import type { DevigMethod, OddsFormat } from '../lib/spec/types.ts';

export interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  /** True when the call can bill a metered source. */
  spends: boolean;
  schema: z.ZodRawShape;
  run: (args: Record<string, unknown>) => Promise<ToolResult> | ToolResult;
}

const FORMATS = ['american', 'decimal', 'fractional'] as const;
const METHODS = ['auto', 'multiplicative', 'additive', 'power', 'shin'] as const;

function ok(payload: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

function fail(message: string, payload?: unknown): ToolResult {
  const body = payload === undefined ? { ok: false, error: message } : { ok: false, error: message, ...(payload as object) };
  return { content: [{ type: 'text', text: JSON.stringify(body, null, 2) }], isError: true };
}

export const TOOLS: ToolDefinition[] = [
  {
    name: 'dvk_parse_american',
    title: 'Parse an American price',
    description:
      'Parse a US price (+150, -110, or a bare 150) into decimal, fractional and implied forms. Use this first whenever an input may be American, so no +100-style price reaches the maths as if it were decimal.',
    spends: false,
    schema: {
      value: z.union([z.number(), z.string()]).describe('The American price, e.g. -110 or "+150".'),
    },
    run: (args) => {
      const parsed = parseAmerican(args.value as number | string);
      if (parsed == null) return fail(`"${String(args.value)}" is not a valid American price.`);
      const decimal = parsed > 0 ? 1 + parsed / 100 : 1 + 100 / Math.abs(parsed);
      return ok({
        ok: true,
        american: parsed > 0 ? `+${parsed}` : String(parsed),
        decimal: Number(decimal.toFixed(4)),
        fractional: decimalToFractional(decimal),
        impliedProb: Number(implied(decimal).toFixed(6)),
        breakEvenProb: Number(breakEvenProb(decimal).toFixed(6)),
      });
    },
  },
  {
    name: 'dvk_quote',
    title: 'Convert and read a price',
    description:
      'Convert a price between American, decimal and fractional, and report its implied probability and push-aware break-even. Pass fairProb (and optional pushProb) to get per-unit EV. Every conversion the desk does goes through this one path.',
    spends: false,
    schema: {
      price: z.number().describe('The price to read.'),
      format: z.enum(FORMATS).default('decimal').describe('How to read `price`.'),
      fairProb: z.number().min(0).max(1).optional().describe('Your unconditional win probability, 0-1. Enables EV.'),
      pushProb: z.number().min(0).max(0.95).default(0).describe('Optional integer-line push probability, 0-0.95.'),
    },
    run: (args) => {
      const format = (args.format as OddsFormat | undefined) ?? 'decimal';
      const decimal = toDecimal(args.price as number, format);
      const pushProb = (args.pushProb as number | undefined) ?? 0;
      if (decimal == null) return fail(`"${String(args.price)}" is not a valid ${format} price.`);
      const payload: Record<string, unknown> = {
        ok: true,
        decimal: Number(decimal.toFixed(4)),
        american: decimalToAmerican(decimal),
        fractional: decimalToFractional(decimal),
        impliedProb: Number(implied(decimal).toFixed(6)),
        pushProb,
        breakEvenProb: Number(breakEvenProb(decimal, pushProb).toFixed(6)),
      };
      if (args.fairProb != null) {
        const ev = evPerUnit(args.fairProb as number, decimal, pushProb);
        payload.evPerUnit = Number(ev.toFixed(6));
        payload.expectedProfitPer100 = Number((ev * 100).toFixed(2));
      }
      return ok(payload);
    },
  },
  {
    name: 'dvk_devig',
    title: 'De-vig a market',
    description:
      'Remove the book margin from two or more prices on one market and return fair probabilities plus the vig share. Supports multiplicative, power, shin (true Shin 1993 solver), additive, and auto (auto-selects Shin on 3-way/high-vig/skewed markets). A single price is not a market and says so.',
    spends: false,
    schema: {
      prices: z.array(z.number()).min(1).describe('Decimal prices, all outcomes of the same market.'),
      method: z.enum(METHODS).default('multiplicative').describe('De-vig method (auto picks Shin on 3-way or high-vig/longshot markets).'),
    },
    run: (args) => {
      const prices = args.prices as number[];
      const methodArg = (args.method as DevigMethod | 'auto' | undefined) ?? 'multiplicative';
      if (prices.length === 1) return ok(singlePrice(prices[0], methodArg === 'auto' ? 'multiplicative' : methodArg));
      const result = methodArg === 'auto' ? devigAuto(prices) : devigByMethod(prices, methodArg);
      if (result == null) return fail('Could not de-vig these prices — check they are decimal and above 1.0.');
      const payload: Record<string, unknown> = {
        ok: true,
        method: result.method,
        probs: result.probs.map((prob) => Number(prob.toFixed(6))),
        vig: Number(result.vig.toFixed(6)),
        overround: Number((1 + result.vig).toFixed(6)),
        fairPrices: result.probs.map((prob) => Number((1 / prob).toFixed(4))),
      };
      return ok(payload);
    },
  },
  {
    name: 'dvk_kelly',
    title: 'Size a stake',
    description:
      'Size a wager from your belief, optional push probability, provenance tier, and the price. Kelly applies push-aware quarter-Kelly house policy, capped at 3u and 2% of bankroll, and halts to 0 when provenance is synthetic/stale. Returns integer cents so the caller never re-derives rounding.',
    spends: false,
    schema: {
      prob: z.number().min(0).max(1).describe('Calibrated unconditional win probability, 0-1.'),
      price: z.number().describe('The decimal price you can take.'),
      bankroll: z.number().positive().describe('Bankroll in cents.'),
      pushProb: z.number().min(0).max(0.95).default(0).describe('Optional push probability for whole-number lines.'),
      provenanceTier: z
        .enum(['live_book', 'recent_snapshot', 'stale_snapshot', 'parity_derived', 'model_only'])
        .optional()
        .describe('Quote provenance tier; stale/synthetic halts Kelly to 0.'),
      mode: z.enum(['flat', 'kelly', 'fibonacci', 'labouchere']).default('kelly').describe('Staking mode.'),
      baseUnits: z.number().positive().optional().describe('Units for flat mode.'),
      fibonacciStep: z.number().int().positive().optional().describe('Ladder step for fibonacci.'),
      labouchereLeg: z.number().int().min(0).max(4).optional().describe('Leg index for labouchere (0-4).'),
    },
    run: (args) => {
      const receipt = sizeStake({
        prob: args.prob as number,
        price: args.price as number,
        bankroll: args.bankroll as number,
        pushProb: (args.pushProb as number | undefined) ?? 0,
        provenanceTier: args.provenanceTier as 'live_book' | 'recent_snapshot' | 'stale_snapshot' | 'parity_derived' | 'model_only' | undefined,
        mode: (args.mode as StakingMode | undefined) ?? 'kelly',
        baseUnits: args.baseUnits as number | undefined,
        fibonacciStep: args.fibonacciStep as number | undefined,
        labouchereLeg: args.labouchereLeg as number | undefined,
      });
      return ok({ ok: true, ...receipt, dollars: Number((receipt.cents / 100).toFixed(2)) });
    },
  },
  {
    name: 'dvk_sport_distribution',
    title: 'Evaluate sport-specific market distribution',
    description:
      'Compute exact win, loss, push, half-win, and half-loss probabilities using sport-specific mathematical distributions (NFL key numbers, Soccer Dixon-Coles bivariate Poisson & Asian quarter-lines, NHL Poisson/Skellam empty-net puck line, MLB Negative Binomial & F5, NBA dynamic variance + OT, Combat rounds, Tennis sets).',
    spends: false,
    schema: {
      sportKey: z.string().describe('Sport key e.g. nfl, ncaaf, nba, nhl, mlb, soccer, mma, boxing, tennis.'),
      marketType: z
        .enum(['moneyline', '1x2', 'draw_no_bet', 'spread', 'asian_handicap', 'puck_line', 'run_line', 'total', 'team_total'])
        .describe('Canonical market type.'),
      side: z.enum(['home', 'away', 'draw', 'over', 'under']).describe('Selection side.'),
      line: z.number().optional().describe('Posted line value (e.g. -3, -1.5, 2.5, -0.25, 44).'),
      period: z.enum(['full_game', '1H', '1Q', '1P', 'F5', 'regulation_90m', 'to_advance']).default('full_game'),
      projectedHomeMargin: z.number().optional().describe('Projected home scoring margin in sport units.'),
      projectedTotal: z.number().optional().describe('Projected combined total in sport units.'),
      lambdaHome: z.number().positive().optional().describe('Expected home goals/runs (Soccer/NHL/MLB).'),
      lambdaAway: z.number().positive().optional().describe('Expected away goals/runs (Soccer/NHL/MLB).'),
    },
    run: (args) => {
      const lamH = args.lambdaHome as number | undefined;
      const lamA = args.lambdaAway as number | undefined;
      const projectedHomeMargin =
        (args.projectedHomeMargin as number | undefined) ??
        (lamH != null && lamA != null ? lamH - lamA : 0);
      const projectedTotal =
        (args.projectedTotal as number | undefined) ??
        (lamH != null && lamA != null ? lamH + lamA : 0);
      const outcome = evaluateSportMarketDistribution({
        sportKey: args.sportKey as string,
        marketType: args.marketType as
          | 'moneyline'
          | '1x2'
          | 'draw_no_bet'
          | 'spread'
          | 'asian_handicap'
          | 'puck_line'
          | 'run_line'
          | 'total'
          | 'team_total',
        side: args.side as 'home' | 'away' | 'draw' | 'over' | 'under',
        line: args.line as number | undefined,
        period: args.period as 'full_game' | '1H' | '1Q' | '1P' | 'F5' | 'regulation_90m' | 'to_advance' | undefined,
        projectedHomeMargin,
        projectedTotal,
      });
      return ok({ ok: true, ...outcome });
    },
  },
  {
    name: 'dvk_estimate_preparation',
    title: 'Price a preparation (free)',
    description:
      'Report exactly what a preparation would fetch and exactly what it would cost, in credits and dollars. Downloads nothing, spends nothing — call it before dvk_prepare every time. Items already cached are free; expired cache entries are priced as fetches again.',
    spends: false,
    schema: {
      eventIds: z.array(z.string()).describe('Worker event ids to prepare.'),
      held: z.number().int().min(0).default(0).describe('How many of these are already held on disk. A hint for sources the cache cannot see — cached items are counted for you.'),
      creditPrice: z.number().int().min(0).default(1).describe('Credits charged per metered item.'),
      free: z.boolean().default(false).describe('True when this source is free for the call.'),
    },
    run: (args) => estimate(args),
  },
  {
    name: 'dvk_prepare',
    title: 'Prepare events (spends)',
    description:
      'Fetch the named worker events. This call can bill a metered odds source, so it refuses unless confirm_cost covers the figure dvk_estimate_preparation quoted; a cost of zero needs no confirmation. Jointly the quote is a cap — a run that comes in cheaper than confirmed proceeds and reports the smaller spend, a run that needs more refuses and names the shortfall.',
    spends: true,
    schema: {
      eventIds: z.array(z.string()).describe('Worker event ids to prepare.'),
      domains: z.array(z.string()).optional().describe('Optional domain hint per event, same order.'),
      confirm_cost: z.number().int().min(0).optional().describe('A cap, not an equality: the figure the estimate quoted. Must cover the real cost.'),
      held: z.number().int().min(0).default(0).describe('How many of these are already held on disk. A hint for sources the cache cannot see — cached items are counted for you.'),
      creditPrice: z.number().int().min(0).default(1).describe('Credits charged per metered item.'),
      balance: z.number().int().min(0).optional().describe('Credits on hand, when known.'),
      free: z.boolean().default(false).describe('True when this source is free for the call.'),
    },
    run: (args) => spendAndPrepare(args),
  },
  {
    name: 'dvk_spec_conformance',
    title: 'Spec kernel conformance',
    description:
      'Run the golden and fixture-derived conformance vectors over the spec kernel and return the summary plus any rule with no source locator. Use it to prove the maths a tool just applied is the maths under test.',
    spends: false,
    schema: {},
    run: async () => {
      const { runAllVectors } = await import('../../server/spec/runConformance.ts');
      const report = runAllVectors();
      return ok({
        ok: report.ok,
        runAt: report.runAt,
        core: { vectors: report.core.vectors, passed: report.core.passed, failed: report.core.failed },
        fixture: { vectors: report.fixture.vectors, passed: report.fixture.passed, failed: report.fixture.failed },
        parity: report.parity.filter((entry) => entry.status !== 'pass'),
        missingProvenance: report.provenance.missing,
      });
    },
  },
  {
    name: 'dvk_rl_deployed_policies',
    title: 'Deployed RL & GBDT policy registry (read-only)',
    description:
      'Read-only inspection of promoted RL and GBDT policies per isolated sport (NBA, NFL, MLB, SOCCER, NHL). Returns deployment status (DEPLOYED vs UNDEPLOYED), winning agentId, rewardObjective, Wilcoxon p-value, ECE, top GBDT split features, and 64-char SHA-256 provenanceHash. Never exposes raw weight vectors or mutates policy state.',
    spends: false,
    schema: {
      sport: z
        .enum(['ALL', 'NBA', 'NFL', 'MLB', 'SOCCER', 'NHL'])
        .optional()
        .describe('Optional sport partition filter (defaults to ALL).'),
    },
    run: async (args) => {
      const { getReadOnlyPolicyRegistry } = await import('../../server/rl/livePolicySignals.ts');
      const sport = (args.sport as 'ALL' | 'NBA' | 'NFL' | 'MLB' | 'SOCCER' | 'NHL' | undefined) ?? 'ALL';
      return ok(getReadOnlyPolicyRegistry(sport));
    },
  },
  {
    name: 'dvk_rl_live_signals',
    title: 'Live RL & GBDT post-gate slate signals (read-only)',
    description:
      'Evaluate live audited slate fixtures strictly read-only against promoted RL/GBDT policies for supported sports. Enforces hard refusal-gate supremacy (any gated or live-expired fixture clamps to ABSTAIN / 0.00u / VETOED_BY_GUARDRAIL) and reports UNDEPLOYED honestly when no policy is promoted.',
    spends: false,
    schema: {
      sport: z
        .enum(['ALL', 'NBA', 'NFL', 'MLB', 'SOCCER', 'NHL'])
        .default('NBA')
        .describe('Target sport partition (NBA, NFL, MLB, SOCCER, NHL, or ALL).'),
      eventId: z.string().optional().describe('Optional eventId to isolate a single fixture.'),
      bankroll: z.number().positive().optional().describe('Optional bankroll in USD for fractional Kelly dollar cap.'),
      includeShadowWhenUndeployed: z
        .boolean()
        .default(false)
        .describe('When true and no policy is promoted, evaluate a read-only SHADOW_UNVERIFIED baseline with provenanceHash=null.'),
    },
    run: async (args) => {
      const { getLivePolicySlateSignals } = await import('../../server/rl/livePolicySignals.ts');
      const sport = (args.sport as 'ALL' | 'NBA' | 'NFL' | 'MLB' | 'SOCCER' | 'NHL' | undefined) ?? 'NBA';
      const result = await getLivePolicySlateSignals({
        sport,
        eventId: args.eventId as string | undefined,
        bankroll: args.bankroll as number | undefined,
        includeShadowWhenUndeployed: Boolean(args.includeShadowWhenUndeployed),
      });
      return ok(result);
    },
  },
];

/**
 * One price is not a market: normalization has nothing to compare it to, so the
 * true probability is unknowable and the honest answer says so.
 */
function singlePrice(price: number, method: DevigMethod): unknown {
  const raw = implied(price);
  return {
    ok: true,
    method,
    probs: [Number(raw.toFixed(6))],
    vig: Number((raw - 1).toFixed(6)),
    overround: Number(raw.toFixed(6)),
    fairPrices: [Number((1 / raw).toFixed(4))],
    warning: `One price is not a market: the "vig" is the book margin folded into the quote, and the fair probability is unknown until the other outcomes arrive.`,
  };
}

/**
 * Items carry whatever the cache knows, so the estimate and the gate price the
 * same reality. Both entry points go through here; they must not diverge.
 */
function itemsFrom(args: Record<string, unknown>): PreparationItem[] {
  const free = args.free === true;
  const domains = (args.domains as string[] | undefined) ?? [];
  return ((args.eventIds as string[] | undefined) ?? []).map((id, index) => ({
    kind: 'event' as const,
    id,
    free,
    fetchedAt: peekAny(cacheKey(domains[index], id))?.fetchedAt ?? null,
  }));
}

function price(args: Record<string, unknown>): PreparationEstimate {
  return estimatePreparation(itemsFrom(args), Number(args.held ?? 0), Number(args.creditPrice ?? 1), { ttlMs: CACHE_TTL_MS });
}

function estimate(args: Record<string, unknown>): ToolResult {
  const priced = price(args);
  return ok({
    ok: true,
    ...priced,
    dollars: Number((priced.cost / 100).toFixed(2)),
    cacheHits: priced.cached,
    ttlMs: CACHE_TTL_MS,
    next: priced.cost === 0 ? 'Free — call dvk_prepare directly.' : `Call dvk_prepare with confirm_cost=${priced.cost}.`,
  });
}

async function spendAndPrepare(args: Record<string, unknown>): Promise<ToolResult> {
  const priced = price(args);
  const verdict = requireConfirm(priced, (args.confirm_cost as number | undefined) ?? null, {
    balance: (args.balance as number | undefined) ?? null,
  });

  if (!verdict.allowed) {
    return fail(verdict.message, { refusal: verdict.code, cost: verdict.cost, quoted: verdict.quoted, shortfall: verdict.shortfall });
  }

  const { fetchWorkerEventById } = await import('../../server/dvkWorkerClient.ts');
  const ids = args.eventIds as string[];
  const domains = (args.domains as string[] | undefined) ?? [];
  const now = Date.now();

  const fetched: Array<{ id: string; found: boolean; cached: boolean }> = [];
  for (const [index, id] of ids.entries()) {
    const domain = domains[index]?.slice(0, 32);
    const key = cacheKey(domain, id);
    // Re-read the cache here, not at pricing time: another caller may have warmed
    // these between the estimate and this call, and a hit is not worth paying for.
    if (peekFresh(key, now, CACHE_TTL_MS)) {
      fetched.push({ id, found: true, cached: true });
      continue;
    }
    let found = false;
    try {
      const payload = await fetchWorkerEventById(id, domain);
      found = payload != null;
      // Only a real payload is worth holding; a failure must stay chargeable.
      if (found) put(key, payload, now);
    } catch {
      found = false;
    }
    fetched.push({ id, found, cached: false });
  }

  return ok({
    ok: true,
    confirmedCost: verdict.cost,
    spent: priced.cost,
    verdict: verdict.code,
    overConfirmed: verdict.overConfirmed,
    cacheHits: fetched.filter((entry) => entry.cached).length,
    ttlMs: CACHE_TTL_MS,
    fetched,
    missing: fetched.filter((entry) => !entry.found).map((entry) => entry.id),
  });
}

export function listToolSchema(): Array<Omit<ToolDefinition, 'run' | 'schema'> & { inputSchema: z.ZodRawShape }> {
  return TOOLS.map(({ run: _run, schema, ...meta }) => ({ ...meta, inputSchema: schema }));
}

export async function callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const tool = TOOLS.find((candidate) => candidate.name === name);
  if (!tool) return fail(`Unknown tool: ${name}`);
  const parsed = z.object(tool.schema).safeParse(args);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return fail(`Invalid arguments for ${name}: ${first.path.join('.') || '(root)'} — ${first.message}`, {
      issues: parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    });
  }
  try {
    return await tool.run(parsed.data as Record<string, unknown>);
  } catch (err) {
    return fail(err instanceof Error ? err.message : 'Tool call failed.');
  }
}
