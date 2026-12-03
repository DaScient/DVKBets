import { buildAuthHeaders } from '../lib/supabaseClient';
import type { SourceMeta } from '../lib/scouting/registry';
import type {
  AuditedSlateResponse,
  DvkChatJobSnapshot,
  DvkChatRequest,
  DvkChatResponse,
  WorkerHealthSummary,
} from '../types/dvk';
import type { EngineStatusResponse } from '../types/insights';
import type { PredictionItem } from '../types/prediction';

export interface DvkHealthPayload {
  ok: boolean;
  health: WorkerHealthSummary;
  engines: EngineStatusResponse;
  error?: string;
}

export interface DvkChatJobApiResponse {
  ok: boolean;
  job?: DvkChatJobSnapshot;
  error?: string;
}

export async function fetchDvkHealth(fresh = false, signal?: AbortSignal): Promise<DvkHealthPayload> {
  const res = await fetch(`/api/dvk/health${fresh ? '?fresh=1' : ''}`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const data = (await res.json()) as DvkHealthPayload;
  if (!res.ok && !data.error) {
    throw new Error(`Health check failed (${res.status})`);
  }
  return data;
}

export async function sendDvkMessage(
  payload: DvkChatRequest,
  signal?: AbortSignal
): Promise<DvkChatResponse> {
  const headers = await buildAuthHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
  const res = await fetch('/api/dvk/chat', {
    method: 'POST',
    signal,
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as DvkChatResponse;
  if (!res.ok && !data.error) {
    throw new Error(`Chat request failed (${res.status})`);
  }
  return data;
}

export async function createDvkChatJob(
  payload: DvkChatRequest
): Promise<DvkChatJobSnapshot> {
  const bodyStr = JSON.stringify(payload);
  // keepalive allows tiny job creation payloads (<50KB) to finish even if the user switches tabs immediately
  const useKeepalive = bodyStr.length < 50_000;
  const headers = await buildAuthHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
  const res = await fetch('/api/dvk/chat/jobs', {
    method: 'POST',
    keepalive: useKeepalive,
    cache: 'no-store',
    credentials: 'same-origin',
    headers,
    body: bodyStr,
  });
  const data = (await res.json()) as DvkChatJobApiResponse;
  if (!res.ok || !data.ok || !data.job) {
    throw new Error(data.error || `Unable to start chat request (${res.status})`);
  }
  return data.job;
}

export async function fetchDvkChatJob(
  jobId: string,
  signal?: AbortSignal
): Promise<{ status: number; data: DvkChatJobApiResponse }> {
  const res = await fetch(`/api/dvk/chat/jobs/${encodeURIComponent(jobId)}`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  let data: DvkChatJobApiResponse;
  try {
    data = (await res.json()) as DvkChatJobApiResponse;
  } catch {
    data = { ok: false, error: `Chat status check failed (${res.status})` };
  }
  return { status: res.status, data };
}

export async function cancelDvkChatJob(jobId: string): Promise<void> {
  try {
    await fetch(`/api/dvk/chat/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
      keepalive: true,
      headers: { Accept: 'application/json' },
    });
  } catch {
    // Best-effort server cancellation
  }
}

export function getDvkChatJobStreamUrl(jobId: string): string {
  return `/api/dvk/chat/jobs/${encodeURIComponent(jobId)}/stream`;
}

export async function fetchAuditedSlate(
  options: { domain?: string; bankroll?: number | null },
  signal?: AbortSignal
): Promise<AuditedSlateResponse> {
  const qs = new URLSearchParams();
  if (options.domain && options.domain !== 'all') {
    qs.set('domain', options.domain);
  }
  if (options.bankroll && options.bankroll > 0) {
    qs.set('bankroll', String(options.bankroll));
  }
  const query = qs.toString();
  const headers = await buildAuthHeaders({ Accept: 'application/json' });
  const res = await fetch(`/api/dvk/audited-slate${query ? `?${query}` : ''}`, {
    signal,
    cache: 'no-store',
    credentials: 'same-origin',
    headers,
  });
  const data = (await res.json()) as AuditedSlateResponse;
  if (!res.ok && !data.error) {
    throw new Error(`Audited slate request failed (${res.status})`);
  }
  return data;
}

export async function fetchDvkEventDetail(
  id: string,
  signal?: AbortSignal
): Promise<PredictionItem | null> {
  const headers = await buildAuthHeaders({ Accept: 'application/json' });
  const res = await fetch(`/api/dvk/event/${encodeURIComponent(id)}`, {
    signal,
    credentials: 'same-origin',
    headers,
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { ok: boolean; item?: PredictionItem };
  return data.ok && data.item ? data.item : null;
}

export interface SourceRegistryPayload {
  ok: boolean;
  minTrustedSuccessRate: number;
  count: number;
  sources: SourceMeta[];
  sports: string[];
  commands: string[];
}

export async function fetchSourceRegistry(
  options: { sport?: string; command?: string },
  signal?: AbortSignal
): Promise<SourceRegistryPayload> {
  const qs = new URLSearchParams();
  if (options.sport) qs.set('sport', options.sport);
  if (options.command) qs.set('command', options.command);
  const query = qs.toString();
  const res = await fetch(`/api/dvk/sources${query ? `?${query}` : ''}`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const data = (await res.json()) as SourceRegistryPayload & { error?: string };
  if (!res.ok && !data.error) throw new Error(`Source registry failed (${res.status})`);
  return data;
}

export interface ScoutingRecommendationPayload {
  ok: boolean;
  decision: 'bet' | 'lean' | 'no_bet';
  side: 'home' | 'draw' | 'away' | null;
  fairPrice: number | null;
  units: number;
  edgePts: number | null;
  cautions: string[];
  blockers: string[];
  reason: string;
  fadeNote: string | null;
  error?: string;
}

export async function postScoutingRecommendation(
  input: Record<string, unknown>,
  signal?: AbortSignal
): Promise<ScoutingRecommendationPayload> {
  const res = await fetch('/api/dvk/scouting/recommend', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input),
  });
  return (await res.json()) as ScoutingRecommendationPayload;
}

export interface QuoteLadderPayload {
  ok: boolean;
  side: 'home' | 'draw' | 'away';
  book: string;
  rung: 'live_book' | 'recent_snapshot' | 'stale_snapshot' | 'parity_derived' | 'none';
  price: number | null;
  weight: number | null;
  derived: boolean;
  usable: boolean;
  needsDevig: boolean;
  reason: string;
}

/** Never a bare price: the rung says how much the number can be trusted. */
export async function fetchQuoteLadder(
  eventId: string,
  side: 'home' | 'draw' | 'away',
  book?: string,
  signal?: AbortSignal
): Promise<QuoteLadderPayload | null> {
  const qs = new URLSearchParams({ side });
  if (book) qs.set('book', book);
  const headers = await buildAuthHeaders({ Accept: 'application/json' });
  const res = await fetch(`/api/dvk/quote/${encodeURIComponent(eventId)}?${qs.toString()}`, {
    signal,
    credentials: 'same-origin',
    headers,
  });
  if (!res.ok) return null;
  return (await res.json()) as QuoteLadderPayload;
}

export interface MovementPayload {
  ok: boolean;
  movement: {
    driftPts: number;
    direction: 'in' | 'out' | 'none';
    verdict: 'take_now' | 'wait' | 'neutral';
    steam: boolean;
    reversals: number;
    note: string;
  };
  steam: { alert: 'steam' | 'watch' | 'quiet'; magnitude: number };
  against: { signedPts: number; against: boolean } | null;
  error?: string;
}

/** Price track for one side. Two ticks minimum — a native read needs a before and after. */
export async function postMovement(
  input: { ticks: Array<{ at: number; price: number }>; takenPrice?: number },
  signal?: AbortSignal
): Promise<MovementPayload> {
  const res = await fetch('/api/dvk/movement', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input),
  });
  return (await res.json()) as MovementPayload;
}

export interface CalibrationPayload {
  ok: boolean;
  minSample: number;
  report: {
    n: number;
    brier: number;
    logLoss: number;
    ece: number;
    verdict: 'over_confident' | 'under_confident' | 'calibrated' | 'thin_sample';
    note: string;
    bins: Array<{ from: number; to: number; n: number; meanPredicted: number; observedRate: number; gap: number }>;
  };
  calibration: {
    method: 'sigmoid' | 'isotonic' | 'none';
    fitRows: number;
    validateRows: number;
    leakage: number[];
    probes: number[];
  };
  error?: string;
}

/**
 * Probability calibration over settled forecasts. `method` needs 100+ rows
 * before the verdict is worth reading; the report says `thin_sample` until then.
 */
export async function postCalibration(
  input: { samples: Array<{ predicted: number; observed: 0 | 1 }>; bins?: number; method?: 'sigmoid' | 'isotonic' | 'none'; probes?: number[] },
  signal?: AbortSignal
): Promise<CalibrationPayload> {
  const res = await fetch('/api/dvk/calibration', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input),
  });
  return (await res.json()) as CalibrationPayload;
}

export interface BacktestPayload {
  ok: boolean;
  flags: string[];
  clean: boolean;
  usable: boolean;
  note: string;
  tally: {
    betCount: number;
    staked: number;
    profit: number;
    yieldPct: number;
    roiPct: number;
    finalCash: number;
  } | null;
  error?: string;
}

/** Walk-forward backtest. `usable` is false when the windows leak the future. */
export async function postBacktest(
  input: { trainDays: number; testDays: number; bettingDays: number; stakes: number[]; results: number[]; startingCash?: number },
  signal?: AbortSignal
): Promise<BacktestPayload> {
  const res = await fetch('/api/dvk/backtest', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input),
  });
  return (await res.json()) as BacktestPayload;
}

export interface ClvPayload {
  ok: boolean;
  minSample: number;
  summary: { n: number; priced: number; beatRate: number; meanClvPct: number; verdict: 'beating' | 'flat' | 'losing' | 'thin_sample' };
  error?: string;
}

/** CLV ledger. Under 30 priced bets the summary stays `thin_sample`. */
export async function postClvLedger(
  input: { bets: Array<{ betId?: string; takenPrice: number; closingPrice: number | null }> },
  signal?: AbortSignal
): Promise<ClvPayload> {
  const res = await fetch('/api/dvk/clv', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input),
  });
  return (await res.json()) as ClvPayload;
}
