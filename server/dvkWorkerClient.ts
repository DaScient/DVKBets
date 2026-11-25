import type {
  WorkerHealthSummary,
  WorkerSourceHealth,
  WorkerSourceRegistryItem,
  WorkerSubrequestBudget,
} from '../src/types/dvk.ts';
import type {
  ExplainResponse,
  PredictionItem,
  PredictionsResponse,
  WorkerReplayResponse,
  WorkerSgpResponse,
} from '../src/types/prediction.ts';
import {
  getIndexedEventEntry,
  invokeBetsWorkerJson,
} from './betsWorkerBridge.ts';
import {
  SUPPORTED_FALLBACK_SPORTS,
  fetchLocalFallbackDomain,
  getLocalFallbackEventById,
} from './dvkLocalFallback.ts';
import { getGroundingCircuitState } from './groundingCircuit.ts';

/**
 * Server-side client for the uploaded `bets_worker.js`, executing directly in-process
 * via `server/betsWorkerBridge.ts` (zero Cloudflare subrequest limits, full 17-domain
 * coverage, live ESPN/FanDuel/TheSportsDB/Polymarket/Intel/GoZaddy/Weather pipelines).
 */

const ALLOWED_DOMAINS = new Set([
  'all',
  'nfl',
  'nba',
  'soccer',
  'nhl',
  'mlb',
  'ncaaf',
  'ncaab',
  'wnba',
  'mma',
  'tennis',
  'motorsport',
  'boxing',
  'cricket',
  'rugby',
  'afl',
  'markets',
  'world',
]);

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const healthCache: { entry: CacheEntry<WorkerHealthSummary> | null } = { entry: null };
const domainsCache: { entry: CacheEntry<WorkerDomainCatalog[]> | null } = { entry: null };
const sourcesCache: {
  entry: CacheEntry<{
    sources: WorkerSourceRegistryItem[];
    fallbacks: Record<string, string[]>;
  }> | null;
} = { entry: null };

export interface WorkerDomainCatalog {
  key: string;
  label: string;
  sport: string;
  region: string;
  feed?: string;
  leagues: Array<{ slug: string; name: string; country?: string | null; feed?: string }>;
}

export interface WorkerDeskChatCandidate {
  id: string;
  name: string;
  pick: string;
  american: string | null;
  probCal: number;
  impliedProb: number | null;
  edgeCal: number | null;
  evCal: number | null;
  confidence: number;
  band: string;
  dataQuality: number;
  actionable: boolean;
  gates: string[];
  event: string;
}

export interface WorkerDeskChatLeg {
  id: string;
  name: string;
  league: string;
  startTs: number;
  pick: string;
  market: string;
  line: number | null;
  american: string | null;
  price?: string | null;
  decimal: number | null;
  prob: number;
  probCal: number;
  impliedProb: number | null;
  edgeCal: number | null;
  ev: number | null;
  evCal: number | null;
  confidence: number;
  band: string;
  verdict: string;
  stakeUnits: number;
  stakeCurrency?: number | null;
  dataQuality: number;
  aligned: number;
  dissent: number;
  netAgreement: number | null;
  source: string;
  riskAdjusted: number;
  refused: string[];
  actionable: boolean;
}

export interface WorkerDeskChatResponse {
  ok: boolean;
  mode: 'ai' | 'local';
  answer: string;
  intent?: {
    domain: string | null;
    league: string | null;
    mode: string;
    legs: number | null;
    window?: { from: string; to: string };
  };
  bankroll?: number | null;
  unit?: number | null;
  legs?: WorkerDeskChatLeg[];
  parlay?: {
    ok: boolean;
    joint: number;
    price: number;
    ev: number;
    stake: number;
    stakeCurrency?: number | null;
    correlation: string;
    sameGame: boolean;
    why: string;
  } | null;
  candidates?: WorkerDeskChatCandidate[];
  health?: {
    stale: boolean;
    failedDomains: string[];
    domainFallback: boolean;
    confidenceRelaxed: boolean;
    marketCircuit: string;
  };
  disclosures?: string[];
  cached?: boolean;
  ts?: number;
  error?: string;
}

function sanitizeDomain(domain?: string): string {
  if (!domain) return 'all';
  const clean = domain.trim().toLowerCase();
  return ALLOWED_DOMAINS.has(clean) ? clean : 'all';
}

function sanitizeEventId(id: string): string | null {
  const clean = id.trim();
  if (!clean || clean.length > 96) return null;
  if (!/^[a-zA-Z0-9._:-]+$/.test(clean)) return null;
  return clean;
}

export async function fetchWorkerSources(forceFresh = false): Promise<{
  sources: WorkerSourceRegistryItem[];
  fallbacks: Record<string, string[]>;
}> {
  if (!forceFresh && sourcesCache.entry && Date.now() < sourcesCache.entry.expiresAt) {
    return sourcesCache.entry.value;
  }

  const { data } = await invokeBetsWorkerJson<{
    ok?: boolean;
    sources?: WorkerSourceRegistryItem[];
    fallbacks?: Record<string, string[]>;
  }>('/api/sources');

  const value = {
    sources: Array.isArray(data.sources) ? data.sources : [],
    fallbacks: data.fallbacks || {},
  };

  sourcesCache.entry = {
    value,
    expiresAt: Date.now() + 60_000,
  };
  return value;
}

export async function fetchWorkerHealth(forceFresh = false): Promise<WorkerHealthSummary> {
  if (!forceFresh && healthCache.entry && Date.now() < healthCache.entry.expiresAt) {
    return healthCache.entry.value;
  }

  const [{ data: raw }, sourcesMeta] = await Promise.all([
    invokeBetsWorkerJson<{
      ok?: boolean;
      status?: string;
      version?: string;
      engine?: string;
      ts?: string;
      domains?: number;
      leagues?: number;
      warmCacheKeys?: number;
      keys?: Record<string, boolean>;
      subrequests?: WorkerSubrequestBudget;
      sources?: Record<
        string,
        {
          name?: string;
          role?: string;
          tier?: number;
          host?: string;
          state?: string;
          calls?: number;
          fails?: number;
          lastStatus?: string | number | null;
          lastLatencyMs?: number | null;
        }
      >;
    }>('/api/health'),
    fetchWorkerSources(forceFresh).catch(() => ({ sources: [], fallbacks: {} })),
  ]);

  const sources: WorkerSourceHealth[] = Object.entries(raw.sources || {}).map(([key, s]) => ({
    key,
    name: s.name || key,
    role: s.role || 'upstream',
    tier: s.tier ?? 1,
    host: s.host,
    state: s.state || 'unknown',
    calls: s.calls ?? 0,
    fails: s.fails ?? 0,
    lastStatus: s.lastStatus ?? null,
    lastLatencyMs: s.lastLatencyMs ?? null,
  }));

  const isTripped = (state?: string) => {
    const s = (state || '').toLowerCase();
    return s === 'open' || s === 'tripped' || s === 'down';
  };
  const isContextDegraded = (state?: string) => {
    const s = (state || '').toLowerCase();
    return s === 'open' || s === 'tripped' || s === 'down' || s === 'failing';
  };

  const fdState = sources.find((s) => s.key === 'fanduel')?.state;
  const espnState = sources.find((s) => s.key === 'espn')?.state;
  const fanduelCircuitOpen = isTripped(fdState);
  const espnCircuitOpen = isTripped(espnState);

  const CONTEXT_FEED_KEYS = ['tsdb', 'intel', 'gozaddy'];
  const degradedContextFeeds = CONTEXT_FEED_KEYS.filter((k) =>
    isContextDegraded(sources.find((s) => s.key === k)?.state)
  );
  const contextCircuitOpen = degradedContextFeeds.length > 0;
  const contextCircuitWarning = contextCircuitOpen
    ? `Context feed circuit open/failing (${degradedContextFeeds.join(', ')}). Late injury/roster/news context may be degraded — engine will not grade blind.`
    : null;

  let marketCircuitWarning: string | null = null;
  if (fanduelCircuitOpen && espnCircuitOpen) {
    marketCircuitWarning =
      'Both FanDuel and ESPN circuits are tripped. Current cycle predictions are model-only or cached; do not treat edges as live.';
  } else if (fanduelCircuitOpen) {
    marketCircuitWarning =
      'FanDuel market circuit is open/tripped. Edges against FanDuel are unavailable or stale; apply stricter ESPN-only thresholds.';
  } else if (espnCircuitOpen) {
    marketCircuitWarning =
      'ESPN fixture/odds circuit is open/tripped. Fixture freshness or embedded odds may be degraded.';
  }

  const groundingState = getGroundingCircuitState();

  const summary: WorkerHealthSummary = {
    ok: Boolean(raw.ok),
    status: raw.status || 'nominal',
    version: raw.version,
    engine: raw.engine || 'Bets Engine',
    runtime: 'embedded',
    warmCacheKeys: raw.warmCacheKeys ?? 0,
    keys: raw.keys,
    subrequests: raw.subrequests,
    ts: raw.ts || new Date().toISOString(),
    domains: raw.domains ?? 0,
    leagues: raw.leagues ?? 0,
    fanduelCircuitOpen,
    espnCircuitOpen,
    marketCircuitWarning,
    contextCircuitOpen,
    degradedContextFeeds,
    contextCircuitWarning,
    groundingDegraded: groundingState.degradedMode,
    groundingAlert: groundingState.alert,
    sources,
    fallbacks: sourcesMeta.fallbacks,
  };

  healthCache.entry = {
    value: summary,
    expiresAt: Date.now() + 15_000,
  };

  return summary;
}

export async function fetchWorkerDomains(): Promise<WorkerDomainCatalog[]> {
  if (domainsCache.entry && Date.now() < domainsCache.entry.expiresAt) {
    return domainsCache.entry.value;
  }

  const { data: raw } = await invokeBetsWorkerJson<{
    ok?: boolean;
    domains?: WorkerDomainCatalog[];
  }>('/api/domains');

  const list = Array.isArray(raw.domains) ? raw.domains : [];
  domainsCache.entry = {
    value: list,
    expiresAt: Date.now() + 300_000,
  };
  return list;
}

export async function fetchWorkerPredictions(params: {
  domain?: string;
  league?: string;
  minConfidence?: number;
  verdict?: string;
  market?: string;
  q?: string;
  sort?: string;
  limit?: number;
}): Promise<PredictionsResponse> {
  const qs = new URLSearchParams();
  const domain = sanitizeDomain(params.domain);
  if (domain && domain !== 'all') {
    qs.set('domain', domain);
  }
  if (params.league && /^[a-z0-9._-]+$/i.test(params.league)) {
    qs.set('league', params.league);
  }
  if (params.minConfidence != null && params.minConfidence > 0) {
    qs.set('minConfidence', String(Math.min(95, Math.max(0, Math.round(params.minConfidence)))));
  }
  if (params.verdict && ['bet', 'lean', 'pass'].includes(params.verdict)) {
    qs.set('verdict', params.verdict);
  }
  if (
    params.market &&
    [
      'moneyline',
      '1x2',
      'draw_no_bet',
      'spread',
      'asian_handicap',
      'puck_line',
      'run_line',
      'total',
      'team_total',
      'player_props',
      'market',
      'forecast',
    ].includes(params.market)
  ) {
    qs.set('market', params.market);
  }
  if (params.sort && ['time', 'confidence', 'edge', 'ev'].includes(params.sort)) {
    qs.set('sort', params.sort);
  }
  if (params.q && params.q.trim()) {
    qs.set('q', params.q.trim().slice(0, 80));
  }
  qs.set('limit', String(Math.min(240, Math.max(10, params.limit ?? 120))));

  let primary: PredictionsResponse;
  try {
    const { data } = await invokeBetsWorkerJson<PredictionsResponse>(
      `/api/predictions?${qs.toString()}`
    );
    primary = data;
  } catch {
    primary = {
      ok: true,
      engine: 'Bets Engine v1.0.0 (Embedded)',
      generatedAt: new Date().toISOString(),
      count: 0,
      domain,
      items: [],
    };
  }

  // Emergency fallback only if a supported US sport returned empty due to transient upstream timeout
  if (
    domain !== 'all' &&
    (!Array.isArray(primary.items) || primary.items.length === 0) &&
    SUPPORTED_FALLBACK_SPORTS[domain]
  ) {
    const fallbackItems = await fetchLocalFallbackDomain(domain);
    if (fallbackItems.length > 0) {
      return {
        ok: true,
        engine: 'Bets Engine v1.0.0 (Direct ESPN + FanDuel Fallback)',
        generatedAt: new Date().toISOString(),
        count: fallbackItems.length,
        domain,
        league: null,
        cached: false,
        stale: false,
        failedDomains: [],
        items: fallbackItems,
      };
    }
  }

  return primary;
}

export async function fetchWorkerEventById(
  id: string,
  domainHint?: string
): Promise<PredictionItem | null> {
  const safeId = sanitizeEventId(id);
  if (!safeId) return null;

  const indexed = getIndexedEventEntry(safeId);
  const resolvedDomain = domainHint || indexed?.domain;

  // Query embedded bets_worker.js with domain/league hint first for fastest warm-cache match
  try {
    const qs = new URLSearchParams();
    if (resolvedDomain && resolvedDomain !== 'all') {
      qs.set('domain', resolvedDomain);
    }
    if (indexed?.league) {
      qs.set('league', indexed.league);
    }
    const queryStr = qs.toString();
    const { ok, data } = await invokeBetsWorkerJson<{ ok?: boolean; item?: PredictionItem }>(
      `/api/event/${encodeURIComponent(safeId)}${queryStr ? `?${queryStr}` : ''}`
    );
    if (ok && data.item) return data.item;
  } catch {
    // Fall through to master/indexed lookup
  }

  if (indexed?.item) return indexed.item;

  const localItem = getLocalFallbackEventById(safeId);
  if (localItem) return localItem;

  return null;
}

export async function fetchWorkerExplain(id: string): Promise<ExplainResponse | null> {
  const safeId = sanitizeEventId(id);
  if (!safeId) return null;

  const indexed = getIndexedEventEntry(safeId);
  const qs = new URLSearchParams({ id: safeId });
  if (indexed?.domain && indexed.domain !== 'all') {
    qs.set('domain', indexed.domain);
  }

  try {
    const { data } = await invokeBetsWorkerJson<ExplainResponse>(
      `/api/explain?${qs.toString()}`
    );
    return data;
  } catch {
    return null;
  }
}

export async function fetchWorkerDeskChat(payload: {
  message: string;
  domain?: string;
  bankroll?: number | null;
  mode?: string;
  legs?: number;
}): Promise<WorkerDeskChatResponse> {
  const body: Record<string, unknown> = {
    message: payload.message.slice(0, 1200),
  };
  if (payload.domain && payload.domain !== 'all' && ALLOWED_DOMAINS.has(payload.domain)) {
    body.domain = payload.domain;
  }
  if (payload.bankroll && Number.isFinite(payload.bankroll) && payload.bankroll >= 10) {
    body.bankroll = Math.round(payload.bankroll);
  }
  if (payload.mode) body.mode = payload.mode;
  if (payload.legs) body.legs = payload.legs;

  const { data } = await invokeBetsWorkerJson<WorkerDeskChatResponse>('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return data;
}

export async function fetchWorkerSgp(params: {
  eventId: string;
  legs: string[];
  domain?: string;
}): Promise<WorkerSgpResponse> {
  const safeId = sanitizeEventId(params.eventId);
  if (!safeId) {
    return { ok: false, error: 'invalid-event-id' };
  }
  const cleanLegs = params.legs
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 8);
  if (cleanLegs.length < 2) {
    return { ok: false, error: 'need-two-legs' };
  }

  const indexed = getIndexedEventEntry(safeId);
  const domain = sanitizeDomain(params.domain || indexed?.domain || 'nfl');
  const qs = new URLSearchParams({
    event: safeId,
    legs: cleanLegs.join(','),
  });
  if (domain && domain !== 'all') {
    qs.set('domain', domain);
  }

  const { data } = await invokeBetsWorkerJson<WorkerSgpResponse>(`/api/sgp?${qs.toString()}`);
  return data;
}

export async function fetchWorkerReplay(options?: {
  fixture?: string;
  grade?: boolean;
  body?: { league?: string; name?: string; events: Array<Record<string, unknown>> };
}): Promise<WorkerReplayResponse> {
  const qs = new URLSearchParams();
  if (options?.grade) {
    qs.set('grade', '1');
  }
  if (options?.body) {
    const query = qs.toString();
    const { data } = await invokeBetsWorkerJson<WorkerReplayResponse>(
      `/api/replay${query ? `?${query}` : ''}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(options.body),
      }
    );
    return data;
  }

  qs.set('fixture', options?.fixture || 'demo-mixed');
  const { data } = await invokeBetsWorkerJson<WorkerReplayResponse>(
    `/api/replay?${qs.toString()}`
  );
  return data;
}
