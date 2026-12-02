import { resolveRequestAuthContext } from './membersAuth.ts';
import { serializeEventForClient, type ViewerTier } from './eventSerializer.ts';

const apiRateLimitMap = new Map<string, number[]>();
const MAX_API_ATTEMPTS = 120;
const API_WINDOW_MS = 60 * 1000;

function checkApiRateLimit(ip: string, nowMs = Date.now()): { allowed: boolean } {
  const cutoff = nowMs - API_WINDOW_MS;
  const existing = (apiRateLimitMap.get(ip) ?? []).filter((ts) => ts > cutoff);
  if (existing.length >= MAX_API_ATTEMPTS) {
    apiRateLimitMap.set(ip, existing);
    return { allowed: false };
  }
  existing.push(nowMs);
  apiRateLimitMap.set(ip, existing);
  if (apiRateLimitMap.size > 2000) {
    for (const [key, list] of apiRateLimitMap.entries()) {
      const fresh = list.filter((ts) => ts > cutoff);
      if (fresh.length === 0) apiRateLimitMap.delete(key);
      else apiRateLimitMap.set(key, fresh);
    }
  }
  return { allowed: true };
}

function isTrustedProxyEnv(): boolean {
  return process.env.DVK_TRUST_PROXY === '1' || Boolean(process.env.GAE_APPLICATION);
}

function getClientIp(req: any): string {
  if (process.env.GAE_APPLICATION) {
    const gaeIp = req.headers['x-appengine-user-ip'];
    if (typeof gaeIp === 'string' && gaeIp.trim()) return gaeIp.trim();
  }
  
  if (isTrustedProxyEnv()) {
    const xff = req.headers['x-forwarded-for'];
    const raw = Array.isArray(xff) ? xff[0] : xff;
    if (typeof raw === 'string' && raw.trim()) {
      const hops = raw.split(',').map((part) => part.trim()).filter(Boolean);
      if (hops.length > 0) {
        const hopOffset = process.env.GAE_APPLICATION ? 2 : 1;
        return hops[Math.max(0, hops.length - hopOffset)];
      }
    }
    if (typeof req.ip === 'string' && req.ip.trim()) {
      return req.ip.trim();
    }
  }
  return req.socket?.remoteAddress || 'unknown';
}

import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
import betsWorker, { __internals as workerInternals } from '../bets_worker.js';
import { enforceMarketIsolationOnItem } from '../src/lib/marketIsolation.ts';
import type { PredictionItem } from '../src/types/prediction.ts';
import type { WorkerHealthSummary } from '../src/types/dvk.ts';
import { applyPostGateAuditToItem, auditPredictionItem } from './dvkMath.ts';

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
  if (!env.GETODDS_API_KEY && process.env.GETODDS_KEY?.trim()) {
    env.GETODDS_API_KEY = process.env.GETODDS_KEY.trim();
  }
  if (!env.ODDS_API_KEY && process.env.ODDS_API_IO_KEY?.trim()) {
    env.ODDS_API_KEY = process.env.ODDS_API_IO_KEY.trim();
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
  applyPostGateAudit?: boolean;
  serializeEventResponse?: boolean;
  getHealth?: () => Promise<WorkerHealthSummary | null>;
}) {
  return async (req: ExpressRequest, res: ExpressResponse): Promise<void> => {
    try {
      const ip = getClientIp(req);
      if (!checkApiRateLimit(ip).allowed) {
        res.status(429).json({ ok: false, error: 'Too many requests.' });
        return;
      }

      const originHeader = req.headers.origin;
      if (originHeader) {
        try {
          const originUrl = new URL(originHeader);
          const originHost = originUrl.hostname.toLowerCase();
          const reqHost = (req.get('host') || '').split(':')[0].toLowerCase();
          let allowed = false;
          if (originHost === reqHost) allowed = true;
          else if (
            originHost === 'localhost' ||
            originHost === '127.0.0.1' ||
            originHost === 'dvkbets.com' ||
            originHost.endsWith('.dvkbets.com') ||
            originHost.endsWith('dvkbets.local')
          ) {
            allowed = true;
          }
          if (!allowed) {
            res.status(403).json({ ok: false, error: 'Forbidden Origin' });
            return;
          }
        } catch {
          res.status(403).json({ ok: false, error: 'Invalid Origin' });
          return;
        }
      }

      const authCtx = await resolveRequestAuthContext(req as any);
      let viewerTier: ViewerTier = 'anonymous';
      if (authCtx.operatorBypass) {
        viewerTier = 'admin';
      } else if (authCtx.authenticated && authCtx.user) {
        if (authCtx.user.subscriptionStatus === 'active' || authCtx.user.sharpCredits > 0 || authCtx.user.apexCredits > 0) {
          viewerTier = 'pro';
        } else {
          viewerTier = 'free';
        }
      }

      const origin = deriveSafeOrigin(req);
      let targetUrl = options?.overridePath
        ? `${options.overridePath}${req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : ''}`
        : req.originalUrl;

      // When post-gate auditing is enabled and ?verdict= is passed, strip verdict from the raw worker
      // query so we filter strictly AFTER calibration & refusal gates run (never leaking raw BETs).
      const requestedVerdict =
        options?.applyPostGateAudit && typeof req.query.verdict === 'string'
          ? req.query.verdict.trim().toLowerCase()
          : '';
      if (requestedVerdict && targetUrl.includes('verdict=')) {
        try {
          const parsedUrl = new URL(targetUrl, origin);
          parsedUrl.searchParams.delete('verdict');
          targetUrl = `${parsedUrl.pathname}${parsedUrl.search}`;
        } catch {
          // Keep original targetUrl on malformed URL
        }
      }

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
          const isolated = enforceMarketIsolationOnItem(indexed.item);
          const health = options?.applyPostGateAudit && options.getHealth
            ? await options.getHealth().catch(() => null)
            : null;
          let finalItem = isolated;
          if (options?.applyPostGateAudit) {
            finalItem = applyPostGateAuditToItem(
              isolated,
              auditPredictionItem(isolated, {
                quoteTimestamp: new Date().toISOString(),
                health,
              })
            );
          }
          finalItem = serializeEventForClient(finalItem, viewerTier);
          
          if (viewerTier === 'anonymous' || viewerTier === 'free') {
            res.setHeader('cache-control', 'public, s-maxage=30, stale-while-revalidate=60');
          } else {
            res.setHeader('cache-control', 'private, max-age=15');
            res.setHeader('vary', 'Cookie, Authorization');
          }
          res.setHeader('x-robots-tag', 'noindex, nofollow');
          res.setHeader('x-bets-worker-runtime', 'embedded');
          res.status(200).json({ ok: true, item: finalItem, cached: true });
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

      // OVERRIDE CACHE HEADERS FOR API ROUTES (to avoid leaking via public cache and block indexing)
      if (viewerTier === 'anonymous' || viewerTier === 'free') {
        res.setHeader('cache-control', 'public, s-maxage=30, stale-while-revalidate=60');
      } else {
        res.setHeader('cache-control', 'private, max-age=15');
        res.setHeader('vary', 'Cookie, Authorization');
      }
      res.setHeader('x-robots-tag', 'noindex, nofollow');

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

      // Buffer standard responses, enforce market-scoped isolation, apply post-gate calibration/refusal audit, & index JSON
      const buf = Buffer.from(await workerRes.arrayBuffer());
      if (workerRes.ok && contentType.includes('application/json')) {
        try {
          const parsed = JSON.parse(buf.toString('utf8')) as {
            generatedAt?: string;
            count?: number;
            items?: PredictionItem[];
            item?: PredictionItem;
          };
          const quoteTimestamp = parsed.generatedAt || new Date().toISOString();
          const health = options?.applyPostGateAudit && options.getHealth
            ? await options.getHealth().catch(() => null)
            : null;

          const processItem = (it: PredictionItem): PredictionItem => {
            if (!it || typeof it !== 'object' || !it.prediction) return it;
            const isolated = enforceMarketIsolationOnItem(it);
            let processed = isolated;
            if (options?.applyPostGateAudit) {
              const audit = auditPredictionItem(isolated, { quoteTimestamp, health });
              processed = applyPostGateAuditToItem(isolated, audit);
            }
            return serializeEventForClient(processed, viewerTier);
          };

          let mutated = false;
          if (Array.isArray(parsed.items)) {
            let nextItems = parsed.items.map(processItem);
            if (requestedVerdict) {
              nextItems = nextItems.filter((it) => it.prediction?.verdict === requestedVerdict);
            }
            parsed.items = nextItems;
            if (typeof parsed.count === 'number') {
              parsed.count = nextItems.length;
            }
            indexPredictionItems(parsed.items);
            mutated = true;
          }
          if (parsed.item && typeof parsed.item.id === 'string') {
            parsed.item = processItem(parsed.item);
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
export interface WorkerGradedReplayEvent {
  league: string;
  homeName: string;
  awayName: string;
  homeRecord: string | null;
  awayRecord: string | null;
  venueHomeProb: number | null;
  startTs: number;
  homeMl: number | null;
  awayMl: number | null;
  spread: number | null;
  total: number | null;
  homeScore: number;
  awayScore: number;
}

/**
 * Extracts deterministically graded historical replay fixtures embedded inside `bets_worker.js`.
 */
export function getWorkerGradedReplayEvents(): WorkerGradedReplayEvent[] {
  const fixtures = workerInternals?.REPLAY_FIXTURES as
    | Record<
        string,
        {
          events?: Array<{
            league?: string;
            home?: { name?: string; record?: string };
            away?: { name?: string; record?: string };
            venue?: { venue?: string; home?: number; away?: number } | null;
            startTs?: number;
            homeMl?: number | null;
            awayMl?: number | null;
            spread?: number | null;
            total?: number | null;
            actual?: { homeScore?: number; awayScore?: number } | null;
          }>;
        }
      >
    | undefined;
  if (!fixtures || typeof fixtures !== 'object') return [];
  const out: WorkerGradedReplayEvent[] = [];
  for (const fx of Object.values(fixtures)) {
    const events = Array.isArray(fx?.events) ? fx.events : [];
    for (const ev of events) {
      if (
        !ev ||
        !ev.actual ||
        typeof ev.actual.homeScore !== 'number' ||
        typeof ev.actual.awayScore !== 'number'
      ) {
        continue;
      }
      out.push({
        league: String(ev.league || '').toLowerCase(),
        homeName: String(ev.home?.name || 'Home'),
        awayName: String(ev.away?.name || 'Away'),
        homeRecord: typeof ev.home?.record === 'string' ? ev.home.record : null,
        awayRecord: typeof ev.away?.record === 'string' ? ev.away.record : null,
        venueHomeProb:
          ev.venue && typeof ev.venue.home === 'number' && Number.isFinite(ev.venue.home)
            ? ev.venue.home
            : null,
        startTs: typeof ev.startTs === 'number' && Number.isFinite(ev.startTs) ? ev.startTs : Date.now() - 86_400_000,
        homeMl: typeof ev.homeMl === 'number' && Number.isFinite(ev.homeMl) ? ev.homeMl : null,
        awayMl: typeof ev.awayMl === 'number' && Number.isFinite(ev.awayMl) ? ev.awayMl : null,
        spread: typeof ev.spread === 'number' && Number.isFinite(ev.spread) ? ev.spread : null,
        total: typeof ev.total === 'number' && Number.isFinite(ev.total) ? ev.total : null,
        homeScore: ev.actual.homeScore,
        awayScore: ev.actual.awayScore,
      });
    }
  }
  return out;
}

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
