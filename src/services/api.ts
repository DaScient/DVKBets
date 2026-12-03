import { buildAuthHeaders } from '../lib/supabaseClient';
import type { SpecConformanceResponse } from '../types/dvk';
import type {
  ExplainResponse,
  FeedFilters,
  PredictionItem,
  PredictionsResponse,
  SignalSampleObj,
  WorkerReplayResponse,
  WorkerSgpResponse,
} from '../types/prediction';

export const WORKER_ORIGIN = '';
export const PREDICTIONS_ENDPOINT = '/api/predictions';
export const STREAM_ENDPOINT = '/api/stream';

export function getAbsoluteWorkerUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${normalized}`;
  }
  return normalized;
}

export function getEventJsonUrl(id: string): string {
  return getAbsoluteWorkerUrl(`/api/event/${encodeURIComponent(id)}`);
}

export const WX_LABELS: Record<number, string> = {
  0: 'Clear',
  1: 'Mostly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Freezing fog',
  51: 'Light drizzle',
  53: 'Drizzle',
  55: 'Heavy drizzle',
  61: 'Light rain',
  63: 'Rain',
  65: 'Heavy rain',
  71: 'Light snow',
  73: 'Snow',
  75: 'Heavy snow',
  80: 'Rain showers',
  81: 'Rain showers',
  82: 'Heavy showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm & hail',
  99: 'Severe thunderstorm',
};

export async function fetchPredictions(
  filters: FeedFilters,
  signal?: AbortSignal
): Promise<PredictionsResponse> {
  const params = new URLSearchParams({ limit: '120' });
  if (filters.domain && filters.domain !== 'all') {
    params.set('domain', filters.domain);
  }
  if (filters.q.trim()) {
    params.set('q', filters.q.trim());
  }
  if (filters.minConfidence > 0) {
    params.set('minConfidence', String(filters.minConfidence));
  }
  if (filters.verdict) {
    params.set('verdict', filters.verdict);
  }
  if (filters.market) {
    params.set('market', filters.market);
  }
  if (filters.sort && filters.sort !== 'time') {
    params.set('sort', filters.sort);
  }

  const headers = await buildAuthHeaders({ Accept: 'application/json' });
  const res = await fetch(`${PREDICTIONS_ENDPOINT}?${params.toString()}`, {
    signal,
    cache: 'no-store',
    credentials: 'same-origin',
    headers,
  });

  if (!res.ok) {
    throw new Error(`Feed request failed (${res.status})`);
  }

  const data = (await res.json()) as PredictionsResponse;
  return data;
}

export async function fetchEventById(
  id: string,
  signal?: AbortSignal
): Promise<PredictionItem | null> {
  const headers = await buildAuthHeaders({ Accept: 'application/json' });
  const res = await fetch(`/api/event/${encodeURIComponent(id)}`, {
    signal,
    credentials: 'same-origin',
    headers,
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    ok: boolean;
    item?: PredictionItem;
    meta?: PredictionItem['meta'];
  };
  if (!data.ok || !data.item) return null;
  if (data.meta && !data.item.meta) {
    return { ...data.item, meta: data.meta };
  }
  return data.item;
}

export async function fetchSecondOpinion(
  id: string,
  signal?: AbortSignal
): Promise<ExplainResponse> {
  const headers = await buildAuthHeaders({ Accept: 'application/json' });
  const res = await fetch(`/api/explain?id=${encodeURIComponent(id)}`, {
    signal,
    credentials: 'same-origin',
    headers,
  });
  const data = (await res.json()) as ExplainResponse;
  if (!res.ok && !data.error) {
    throw new Error(`Desk request failed (${res.status})`);
  }
  return data;
}

export async function fetchWorkerSgp(
  options: { eventId: string; legs: string[]; domain?: string | null },
  signal?: AbortSignal
): Promise<WorkerSgpResponse> {
  const params = new URLSearchParams({
    event: options.eventId,
    legs: options.legs.join(','),
  });
  if (options.domain && options.domain !== 'all') {
    params.set('domain', options.domain);
  }
  const headers = await buildAuthHeaders({ Accept: 'application/json' });
  const res = await fetch(`/api/sgp?${params.toString()}`, {
    signal,
    cache: 'no-store',
    credentials: 'same-origin',
    headers,
  });
  return (await res.json()) as WorkerSgpResponse;
}

export interface McpToolMeta {
  name: string;
  title: string;
  description: string;
  spends: boolean;
  inputSchema: Record<string, unknown>;
}

export async function fetchMcpTools(signal?: AbortSignal): Promise<McpToolMeta[]> {
  const res = await fetch('/api/mcp/tools', { signal, cache: 'no-store', headers: { Accept: 'application/json' } });
  const body = (await res.json()) as { tools?: McpToolMeta[] };
  return body.tools ?? [];
}

export async function callMcpTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ ok: boolean; result: unknown }> {
  const headers = await buildAuthHeaders({
    'content-type': 'application/json',
    Accept: 'application/json',
  });
  const res = await fetch('/api/mcp/call', {
    method: 'POST',
    signal,
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({ name, args }),
  });
  return (await res.json()) as { ok: boolean; result: unknown };
}

export async function fetchSpecConformance(
  options: { fresh?: boolean } = {},
  signal?: AbortSignal
): Promise<SpecConformanceResponse> {
  const suffix = options.fresh ? '?fresh=1' : '';
  const res = await fetch(`/api/dvk/spec/conformance${suffix}`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  return (await res.json()) as SpecConformanceResponse;
}

export async function fetchWorkerReplay(
  options: { fixture?: string; grade?: boolean } = {},
  signal?: AbortSignal
): Promise<WorkerReplayResponse> {
  const params = new URLSearchParams({
    fixture: options.fixture || 'demo-mixed',
  });
  if (options.grade) {
    params.set('grade', '1');
  }
  const res = await fetch(`/api/replay?${params.toString()}`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  return (await res.json()) as WorkerReplayResponse;
}

export function formatRelativeStart(iso: string, startTs?: number | null): string {
  const ts = startTs ?? Date.parse(iso);
  if (!Number.isFinite(ts)) return 'TBD';
  const diffMs = ts - Date.now();
  const diffMin = Math.round(diffMs / 60_000);
  if (diffMin < -15) return 'In progress / Final';
  if (diffMin <= 0) return 'Starting now';
  if (diffMin < 60) return `in ${diffMin}m`;
  const diffHrs = Math.round(diffMs / 3_600_000);
  if (diffHrs < 24) return `in ${diffHrs}h`;
  const diffDays = Math.round(diffMs / 86_400_000);
  return `in ${diffDays}d`;
}

export function formatAbsoluteTime(iso: string, startTs?: number | null): string {
  const ts = startTs ?? Date.parse(iso);
  if (!Number.isFinite(ts)) return 'TBD';
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(ts));
  } catch {
    return iso;
  }
}

export function formatPercent(v: number | null | undefined, decimals = 0): string {
  if (v == null || Number.isNaN(v)) return '—';
  return `${(v * 100).toFixed(decimals)}%`;
}

export function formatSignedPoints(v: number | null | undefined, decimals = 1): string {
  if (v == null || Number.isNaN(v)) return '—';
  const pts = v * 100;
  return `${pts > 0 ? '+' : ''}${pts.toFixed(decimals)} pts`;
}

export function formatSignedPercent(v: number | null | undefined, decimals = 1): string {
  if (v == null || Number.isNaN(v)) return '—';
  const pct = v * 100;
  return `${pct > 0 ? '+' : ''}${pct.toFixed(decimals)}%`;
}

export function formatPickLine(item: PredictionItem): string {
  const p = item.prediction;
  if (p.line == null) return p.pickName;
  if (p.market === 'total') {
    const prefix = p.pick === 'over' ? 'Over' : p.pick === 'under' ? 'Under' : p.pickName;
    return `${prefix} ${p.line}`;
  }
  const signedLine = p.line > 0 ? `+${p.line}` : `${p.line}`;
  return `${p.pickName} ${signedLine}`;
}

export function isMatchupItem(item: PredictionItem): boolean {
  return item.domain !== 'markets' && item.domain !== 'world';
}

export function formatHeadline(item: PredictionItem): string {
  if (!isMatchupItem(item)) {
    return item.name;
  }
  return `${item.away.name} at ${item.home.name}`;
}

export function formatSample(sample: string | SignalSampleObj): string {
  if (typeof sample === 'string') return sample;
  const parts = [sample.headline, sample.source].filter(Boolean);
  return parts.join(' — ');
}

export function getRssFeedUrl(domain: string): string {
  if (!domain || domain === 'all') return getAbsoluteWorkerUrl('/rss');
  return getAbsoluteWorkerUrl(`/feeds/${encodeURIComponent(domain)}.xml`);
}
