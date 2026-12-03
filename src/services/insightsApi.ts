import { buildAuthHeaders } from '../lib/supabaseClient';
import type {
  AskInsightResponse,
  EngineStatusResponse,
  EventInsightResponse,
  InsightEngineMode,
  SlateInsightsResponse,
} from '../types/insights';
import type { MarketType, PredictionItem, StreamMover } from '../types/prediction';

export async function fetchEngineStatus(signal?: AbortSignal): Promise<EngineStatusResponse> {
  const res = await fetch('/api/insights/status', {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Engine status unavailable (${res.status})`);
  }
  return (await res.json()) as EngineStatusResponse;
}

export async function fetchSlateInsights(
  payload: {
    domain: string;
    items: PredictionItem[];
    movers: StreamMover[];
    mode: InsightEngineMode;
  },
  signal?: AbortSignal
): Promise<SlateInsightsResponse> {
  const headers = await buildAuthHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
  const res = await fetch('/api/insights/slate', {
    method: 'POST',
    signal,
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as SlateInsightsResponse;
  if (!res.ok && !data.error) {
    throw new Error(`Briefing request failed (${res.status})`);
  }
  return data;
}

export async function fetchEventInsight(
  payload: {
    item: PredictionItem;
    mover?: StreamMover | null;
    mode: InsightEngineMode;
    marketType?: MarketType;
  },
  signal?: AbortSignal
): Promise<EventInsightResponse> {
  const headers = await buildAuthHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
  const res = await fetch('/api/insights/event', {
    method: 'POST',
    signal,
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as EventInsightResponse;
  if (!res.ok && !data.error) {
    throw new Error(`Event analysis failed (${res.status})`);
  }
  return data;
}

export async function askLiveDesk(
  payload: {
    question: string;
    mode: InsightEngineMode;
    scope: 'slate' | 'event';
    event?: PredictionItem | null;
    marketType?: MarketType;
    items?: PredictionItem[];
    movers?: StreamMover[];
  },
  signal?: AbortSignal
): Promise<AskInsightResponse> {
  const headers = await buildAuthHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
  const res = await fetch('/api/insights/ask', {
    method: 'POST',
    signal,
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as AskInsightResponse;
  if (!res.ok && !data.error) {
    throw new Error(`Desk query failed (${res.status})`);
  }
  return data;
}
