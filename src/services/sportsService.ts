import { buildAuthHeaders } from '../lib/supabaseClient';
import type { DeskChatRequest, DeskChatResponse } from '../types/chatbot';
import type {
  ArbBoardResponse,
  BookKey,
  FeedTelemetry,
  FuturesDivergenceResponse,
  LiveEventAnalysisResponse,
  LiveGameState,
  NewsCatalystAttribution,
  PropsBoardResponse,
  SegmentsBoardResponse,
  SgpEvaluation,
  SgpLegInput,
  TelemetryComplianceResponse,
  ValueBetsResponse,
} from '../types/sports';

export async function fetchArbBoard(
  params?: {
    domain?: string;
    date?: string | null;
    books?: BookKey[];
    minRoi?: number;
    includeMiddles?: boolean;
  },
  signal?: AbortSignal
): Promise<ArbBoardResponse> {
  const qs = new URLSearchParams();
  if (params?.domain && params.domain !== 'all') qs.set('domain', params.domain);
  if (params?.date) qs.set('date', params.date);
  if (params?.books && params.books.length > 0) qs.set('books', params.books.join(','));
  if (params?.minRoi != null && params.minRoi > 0) qs.set('minRoi', String(params.minRoi));
  if (params?.includeMiddles === false) qs.set('includeMiddles', '0');

  const query = qs.toString();
  const res = await fetch(`/api/arb${query ? `?${query}` : ''}`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const data = (await res.json()) as ArbBoardResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Arbitrage board request failed (${res.status})`);
  }
  return data;
}

export async function fetchSegmentsBoard(
  domain = 'all',
  signal?: AbortSignal
): Promise<SegmentsBoardResponse> {
  const qs = domain && domain !== 'all' ? `?domain=${encodeURIComponent(domain)}` : '';
  const res = await fetch(`/api/segments${qs}`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const data = (await res.json()) as SegmentsBoardResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Segments board request failed (${res.status})`);
  }
  return data;
}

export async function fetchValueBets(
  domain = 'all',
  signal?: AbortSignal
): Promise<ValueBetsResponse> {
  const qs = domain && domain !== 'all' ? `?domain=${encodeURIComponent(domain)}` : '';
  const headers = await buildAuthHeaders({ Accept: 'application/json' });
  const res = await fetch(`/api/value-bets${qs}`, {
    signal,
    cache: 'no-store',
    credentials: 'same-origin',
    headers,
  });
  const data = (await res.json()) as ValueBetsResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Value bets request failed (${res.status})`);
  }
  return data;
}

export async function fetchLiveBoard(
  domain = 'all',
  signal?: AbortSignal
): Promise<{
  ok: boolean;
  generatedAt: string;
  games: LiveGameState[];
  telemetry: FeedTelemetry[];
}> {
  const qs = domain && domain !== 'all' ? `?domain=${encodeURIComponent(domain)}` : '';
  const res = await fetch(`/api/live${qs}`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const data = (await res.json()) as {
    ok: boolean;
    generatedAt: string;
    games: LiveGameState[];
    telemetry: FeedTelemetry[];
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `Live board request failed (${res.status})`);
  }
  return data;
}

export async function fetchLiveEventDetail(
  eventId: string,
  domain?: string,
  signal?: AbortSignal
): Promise<LiveEventAnalysisResponse> {
  const qs = domain ? `?domain=${encodeURIComponent(domain)}` : '';
  const res = await fetch(`/api/live/${encodeURIComponent(eventId)}${qs}`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const data = (await res.json()) as LiveEventAnalysisResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Live event analysis failed (${res.status})`);
  }
  return data;
}

export async function fetchPropsBoard(
  params?: { domain?: string; player?: string; team?: string; market?: string; q?: string },
  signal?: AbortSignal
): Promise<PropsBoardResponse> {
  const qs = new URLSearchParams();
  if (params?.domain) qs.set('domain', params.domain);
  if (params?.player) qs.set('player', params.player);
  if (params?.team) qs.set('team', params.team);
  if (params?.market) qs.set('market', params.market);
  if (params?.q) qs.set('q', params.q);
  const query = qs.toString();
  const res = await fetch(`/api/props${query ? `?${query}` : ''}`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const data = (await res.json()) as PropsBoardResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Player props request failed (${res.status})`);
  }
  return data;
}

export async function evaluateSgpLegs(
  payload: {
    legs: SgpLegInput[];
    quotedSgpDecimal?: number | null;
    weather?: { windKph?: number | null; precipMm?: number | null } | null;
  },
  signal?: AbortSignal
): Promise<{ ok: boolean; evaluation: SgpEvaluation }> {
  const res = await fetch('/api/sgp/evaluate', {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as {
    ok: boolean;
    evaluation: SgpEvaluation;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `SGP evaluation failed (${res.status})`);
  }
  return data;
}

export async function fetchFuturesDivergence(
  q?: string,
  signal?: AbortSignal
): Promise<FuturesDivergenceResponse> {
  const qs = q && q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
  const res = await fetch(`/api/futures/divergence${qs}`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const data = (await res.json()) as FuturesDivergenceResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Futures divergence request failed (${res.status})`);
  }
  return data;
}

export async function fetchNewsCatalysts(
  params?: { domain?: string; q?: string },
  signal?: AbortSignal
): Promise<{
  ok: boolean;
  generatedAt: string;
  catalysts: NewsCatalystAttribution[];
  telemetry: FeedTelemetry[];
}> {
  const qs = new URLSearchParams();
  if (params?.domain && params.domain !== 'all') qs.set('domain', params.domain);
  if (params?.q) qs.set('q', params.q);
  const query = qs.toString();
  const res = await fetch(`/api/intel/news${query ? `?${query}` : ''}`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const data = (await res.json()) as {
    ok: boolean;
    generatedAt: string;
    catalysts: NewsCatalystAttribution[];
    telemetry: FeedTelemetry[];
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `News catalysts request failed (${res.status})`);
  }
  return data;
}

export async function fetchTelemetryCompliance(
  state?: string,
  signal?: AbortSignal
): Promise<TelemetryComplianceResponse> {
  const qs = new URLSearchParams();
  if (state) qs.set('state', state);
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) qs.set('tz', tz);
  } catch {
    // Ignore Intl errors
  }
  const query = qs.toString();
  const res = await fetch(`/api/telemetry${query ? `?${query}` : ''}`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const data = (await res.json()) as TelemetryComplianceResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Telemetry compliance request failed (${res.status})`);
  }
  return data;
}

export async function sendDeskChatMessage(
  payload: DeskChatRequest,
  signal?: AbortSignal
): Promise<DeskChatResponse> {
  const res = await fetch('/api/desk/chat', {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as DeskChatResponse;
  if (!res.ok && !data.error) {
    throw new Error(`Trading desk request failed (${res.status})`);
  }
  return data;
}
