import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
import betsWorker from '../bets_worker.js';
import { enforceMarketIsolationOnItem } from '../src/lib/marketIsolation.ts';
import type { PredictionItem } from '../src/types/prediction.ts';

/**
 * In-process bridge executing the uploaded `bets_worker.js` Cloudflare Worker module
 * directly inside the Node.js Express server.
 *
 * Benefits:
 * - Zero Cloudflare Worker subrequest caps (all 17 domains run natively at full depth)
 * - Same-origin JSON, RSS, OPML, SSE (/api/stream), and /api/chat endpoints
 * - Clean SSE reader cancellation on client disconnect so no worker intervals leak
 */

interface WorkerExecutionContext {
  waitUntil: (promise: Promise<unknown>) => void;
}

interface IndexedEventEntry {
  domain: string;
  league: string;
  item: PredictionItem;
  storedAt: number;
}

const EVENT_INDEX_MAX = 800;
const EVENT_INDEX_TTL_MS = 30 * 60_000;
const eventIndex = new Map<string, IndexedEventEntry>();

const DEFAULT_INTERNAL_ORIGIN = 'http://localhost:3000';
const VALID_HOST_RE = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/;

const FORWARDED_RESPONSE_HEADERS = [
  'content-type',
  'cache-control',
  'etag',
  'content-disposition',
  'x-cache',
  'x-accel-buffering',
];

function createExecutionContext(): WorkerExecutionContext {
  return {
    waitUntil(promise: Promise<unknown>) {
      void Promise.resolve(promise).catch(() => {
        // Swallow background task rejections safely
      });
    },
  };
}

export function deriveSafeOrigin(req?: ExpressRequest): string {
  if (!req) return DEFAULT_INTERNAL_ORIGIN;
  const rawHost =
    (typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0]?.trim()
      : undefined) ||
    (typeof req.headers.host === 'string' ? req.headers.host.trim() : '');

  if (!rawHost || !VALID_HOST_RE.test(rawHost)) {
    return DEFAULT_INTERNAL_ORIGIN;
  }

  const forwardedProto =
    typeof req.headers['x-forwarded-proto'] === 'string'
      ? req.headers['x-forwarded-proto'].split(',')[0]?.trim().toLowerCase()
      : '';

  const isLocal =
    rawHost.startsWith('localhost') ||
    rawHost.startsWith('127.0.0.1') ||
    rawHost.startsWith('0.0.0.0');

  const proto = forwardedProto === 'https' || (!isLocal && forwardedProto !== 'http') ? 'https' : 'http';
  return `${proto}://${rawHost}`;
}

export function indexPredictionItems(items: PredictionItem[] | undefined | null): void {
  if (!Array.isArray(items) || items.length === 0) return;
  const now = Date.now();
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || !item.id) continue;
    if (eventIndex.size >= EVENT_INDEX_MAX) {
      const oldestKey = eventIndex.keys().next().value;
      if (oldestKey) eventIndex.delete(oldestKey);
    }
    eventIndex.delete(item.id);
    eventIndex.set(item.id, {
      domain: item.domain,
      league: item.league,
      item,
      storedAt: now,
    });
  }
}

export function getIndexedEventEntry(id: string): IndexedEventEntry | null {
  const entry = eventIndex.get(id);
  if (!entry) return null;
  if (Date.now() - entry.storedAt > EVENT_INDEX_TTL_MS) {
    eventIndex.delete(id);
    return null;
  }
  return entry;
}

const WORKER_ENV_KEYS = [
  'ODDS_API_KEY',
  'GETODDS_API_KEY',
  'PROPLINE_KEY',
  'REALTIME_SPORTS_KEY',
  'SPORTSGAMEODDS_KEY',
  'GEMINI_API_KEY',
  'DEEPSEEK_API_KEY',
] as const;

function buildWorkerEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of WORKER_ENV_KEYS) {
    const val = process.env[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      env[key] = val.trim();
    }
  }
  // Optional plain deployment vars supported by bets_worker.js / sports_worker.js (inert when unset)
  const originOverride = (process.env.WORKER_ORIGIN || process.env.ORIGIN || '').trim();
  if (originOverride) env.ORIGIN = originOverride;
  const siteOverride = (process.env.WORKER_SITE || process.env.SITE || '').trim();
  if (siteOverride) env.SITE = siteOverride;
  return env;
}

export async function invokeBetsWorker(
  pathAndQuery: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    origin?: string;
  }
): Promise<Response> {
  const safeOrigin = init?.origin || DEFAULT_INTERNAL_ORIGIN;
  const normalizedPath = pathAndQuery.startsWith('/') ? pathAndQuery : `/${pathAndQuery}`;
  const url = new URL(normalizedPath, safeOrigin);

  const method = (init?.method || 'GET').toUpperCase();
  const headers = new Headers(init?.headers || {});
  const requestInit: RequestInit = {
    method,
    headers,
  };

  if (init?.body != null && method !== 'GET' && method !== 'HEAD') {
    requestInit.body = init.body;
  }

  const request = new Request(url.toString(), requestInit);
  const ctx = createExecutionContext();

  return betsWorker.fetch(request, buildWorkerEnv(), ctx);
}

export async function invokeBetsWorkerJson<T>(
  pathAndQuery: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    origin?: string;
  }
): Promise<{ status: number; ok: boolean; data: T }> {
  const res = await invokeBetsWorker(pathAndQuery, {
    ...init,
    headers: {
      accept: 'application/json',
      ...(init?.headers || {}),
    },
  });

  const text = await res.text();
  let data: T;
  try {
    data = JSON.parse(text) as T;
  } catch {
    throw new Error(`BetsWorker returned non-JSON (${res.status}) for ${pathAndQuery}`);
  }

  // Enforce strict market-scoped schema & index prediction items
  if (res.ok && data && typeof data === 'object') {
    const obj = data as { items?: unknown; item?: unknown };
    if (Array.isArray(obj.items)) {
      const normalized = (obj.items as PredictionItem[]).map((it) =>
        it && typeof it === 'object' && it.prediction ? enforceMarketIsolationOnItem(it) : it
      );
      obj.items = normalized;
      indexPredictionItems(normalized);
    }
    if (obj.item && typeof obj.item === 'object' && 'id' in obj.item) {
      const single = (obj.item as PredictionItem).prediction
        ? enforceMarketIsolationOnItem(obj.item as PredictionItem)
        : (obj.item as PredictionItem);
      obj.item = single;
      indexPredictionItems([single]);
    }
  }

  return { status: res.status, ok: res.ok, data };
}

/**
 * Express route handler that bridges HTTP requests directly into `bets_worker.js`,
 * including ETag/304 caching, RSS/OPML XML, JSON feeds, and Server-Sent Events (/api/stream).
 */
export function createExpressWorkerHandler(options?: {
  overridePath?: string;
  resolveEventByIndex?: boolean;
  indexQueryParam?: 'id' | 'event';
}) {
  return async (req: ExpressRequest, res: ExpressResponse): Promise<void> => {
    try {
      const origin = deriveSafeOrigin(req);
      let targetUrl = options?.overridePath
        ? `${options.overridePath}${req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : ''}`
        : req.originalUrl;

      // Attach indexed domain/league hint for /api/event/:id, /api/explain?id=, and /api/sgp?event=
      const lookupId =
        req.params.id ||
        (options?.indexQueryParam && typeof req.query[options.indexQueryParam] === 'string'
          ? String(req.query[options.indexQueryParam])
          : '');
      if (options?.resolveEventByIndex && lookupId && !req.query.domain) {
        const indexed = getIndexedEventEntry(lookupId);
        if (indexed?.domain) {
          const sep = targetUrl.includes('?') ? '&' : '?';
          targetUrl = `${targetUrl}${sep}domain=${encodeURIComponent(indexed.domain)}`;
          if (indexed.league && !req.query.league) {
            targetUrl += `&league=${encodeURIComponent(indexed.league)}`;
          }
        }
      }

      const forwardHeaders: Record<string, string> = {};
      if (typeof req.headers['if-none-match'] === 'string') {
        forwardHeaders['if-none-match'] = req.headers['if-none-match'];
      }
      if (typeof req.headers.accept === 'string') {
        forwardHeaders.accept = req.headers.accept;
      }
      if (typeof req.headers['content-type'] === 'string') {
        forwardHeaders['content-type'] = req.headers['content-type'];
      }

      let bodyStr: string | undefined;
      if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
        if (typeof req.body === 'string') {
          bodyStr = req.body;
        } else if (req.body && typeof req.body === 'object') {
          bodyStr = JSON.stringify(req.body);
          if (!forwardHeaders['content-type']) {
            forwardHeaders['content-type'] = 'application/json';
          }
        }
      }

      const workerRes = await invokeBetsWorker(targetUrl, {
        method: req.method,
        headers: forwardHeaders,
        body: bodyStr,
        origin,
      });

      // Fallback to indexed cached item if /api/event/:id returned 404 from a rotated feed window
      if (options?.resolveEventByIndex && workerRes.status === 404 && req.params.id) {
        const indexed = getIndexedEventEntry(req.params.id);
        if (indexed?.item) {
          res.status(200).json({ ok: true, item: indexed.item, cached: true });
          return;
        }
      }

      res.status(workerRes.status);
      for (const name of FORWARDED_RESPONSE_HEADERS) {
        const val = workerRes.headers.get(name);
        if (val != null) {
          res.setHeader(name, val);
        }
      }
      res.setHeader('x-bets-worker-runtime', 'embedded');

      if (workerRes.status === 204 || workerRes.status === 304 || req.method === 'HEAD') {
        res.end();
        return;
      }

      const contentType = (workerRes.headers.get('content-type') || '').toLowerCase();

      // Streaming SSE bridge with guaranteed interval cleanup on client disconnect
      if (contentType.includes('text/event-stream') && workerRes.body) {
        res.setHeader('cache-control', 'no-cache, no-transform');
        res.setHeader('connection', 'keep-alive');
        res.setHeader('x-accel-buffering', 'no');
        res.flushHeaders();

        const reader = workerRes.body.getReader();
        let closed = false;

        const cleanup = () => {
          if (closed) return;
          closed = true;
          void reader.cancel().catch(() => {});
        };

        req.on('close', cleanup);
        req.on('aborted', cleanup);

        try {
          while (!closed) {
            const { done, value } = await reader.read();
            if (done || closed) break;
            if (value) {
              res.write(Buffer.from(value));
            }
          }
        } catch {
          // Client disconnected or stream aborted
        } finally {
          cleanup();
          if (!res.writableEnded) {
            res.end();
          }
        }
        return;
      }

      // Buffer standard responses, enforce market-scoped isolation, & index prediction JSON
      const buf = Buffer.from(await workerRes.arrayBuffer());
      if (workerRes.ok && contentType.includes('application/json')) {
        try {
          const parsed = JSON.parse(buf.toString('utf8')) as {
            items?: PredictionItem[];
            item?: PredictionItem;
          };
          let mutated = false;
          if (Array.isArray(parsed.items)) {
            parsed.items = parsed.items.map((it) =>
              it && typeof it === 'object' && it.prediction ? enforceMarketIsolationOnItem(it) : it
            );
            indexPredictionItems(parsed.items);
            mutated = true;
          }
          if (parsed.item && typeof parsed.item.id === 'string') {
            if (parsed.item.prediction) {
              parsed.item = enforceMarketIsolationOnItem(parsed.item);
            }
            indexPredictionItems([parsed.item]);
            mutated = true;
          }
          if (mutated) {
            res.json(parsed);
            return;
          }
        } catch {
          // Non-prediction JSON payload
        }
      }
      res.send(buf);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : 'Embedded BetsWorker execution error.',
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  };
}

let warmupStarted = false;

/**
 * Non-blocking warm-up of primary domains after server boot so upstream telemetry
 * (/api/health) and initial requests reflect live ESPN/FanDuel status promptly.
 */
export function warmBetsWorkerCache(): void {
  if (warmupStarted) return;
  warmupStarted = true;

  setTimeout(() => {
    void (async () => {
      for (const domain of ['nfl', 'nba', 'nhl']) {
        try {
          await invokeBetsWorkerJson(`/api/predictions?domain=${domain}&limit=40`);
        } catch {
          // Warm-up failures are non-fatal
        }
      }
    })();
  }, 800);
}
