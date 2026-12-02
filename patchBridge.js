import fs from 'fs';

const file = fs.readFileSync('server/betsWorkerBridge.ts', 'utf8');

const regex = /export function createExpressWorkerHandler[\s\S]*?let warmupStarted = false;/;

let match = file.match(regex);
if (!match) {
  console.log("Not found!");
  process.exit(1);
}

const newImports = `import { resolveRequestAuthContext } from './membersAuth.ts';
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

function getClientIp(req: any): string {
  if (process.env.DVK_TRUST_PROXY === '1') {
    const xff = req.headers['x-forwarded-for'];
    const raw = Array.isArray(xff) ? xff[0] : typeof xff === 'string' ? xff.split(',')[0] : '';
    if (raw && raw.trim()) return raw.trim().slice(0, 64);
  }
  return (req.ip || req.socket.remoteAddress || 'unknown').trim().slice(0, 64);
}
`;

const handlerCode = `export function createExpressWorkerHandler(options?: {
  overridePath?: string;
  resolveEventByIndex?: boolean;
  indexQueryParam?: 'id' | 'event';
  applyPostGateAudit?: boolean;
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
          if (!originUrl.hostname.includes('localhost') && !originUrl.hostname.includes('127.0.0.1') && !originUrl.hostname.endsWith('dvkbets.local') && !originUrl.hostname.includes('dvkbets.com')) {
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
        ? \`\${options.overridePath}\${req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : ''}\`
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
          targetUrl = \`\${parsedUrl.pathname}\${parsedUrl.search}\`;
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
          targetUrl = \`\${targetUrl}\${sep}domain=\${encodeURIComponent(indexed.domain)}\`;
          if (indexed.league && !req.query.league) {
            targetUrl += \`&league=\${encodeURIComponent(indexed.league)}\`;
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

let warmupStarted = false;`;

let modified = file.replace(match[0], handlerCode);

// Inject imports at the top
const finalContent = newImports + '\n' + modified;

fs.writeFileSync('server/betsWorkerBridge.ts', finalContent);
console.log('patched');
