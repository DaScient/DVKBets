import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  createExpressWorkerHandler,
  warmBetsWorkerCache,
} from './server/betsWorkerBridge.ts';
import { getAuditedSlate } from './server/dvkEngine.ts';
import {
  applyPostGateAuditToItem,
  auditPredictionItem,
  projectStreamMoverFromAudit,
} from './server/dvkMath.ts';
import { enforceMarketIsolationOnItem } from './src/lib/marketIsolation.ts';
import { runTradingDeskChat } from './server/chatbotAgent.ts';
import {
  ChatJobCapacityError,
  cancelChatJob,
  createChatJob,
  getChatJob,
  isValidJobId,
  normalizeClientRequestId,
  subscribeToChatJob,
} from './server/chatJobStore.ts';
import { fetchWorkerEventById, fetchWorkerHealth } from './server/dvkWorkerClient.ts';
import {
  answerLiveDeskQuestion,
  generateEventInsight,
  generateSlateInsights,
  getEngineStatus,
} from './server/intelligence.ts';
import {
  buildArbBoard,
  buildTelemetryComplianceReport,
  fetchAttributedNewsCatalysts,
  fetchCrossVenueFutures,
  fetchGameSegmentsBoard,
  fetchLiveEventAnalysis,
  fetchLiveGamesBoard,
  fetchPlayerPropsBoard,
  fetchProviderValueBets,
} from './server/multiTierFeeds.ts';
import { evaluatePropsAndSgp, resolveEffectiveUserState } from './server/predictionsQuant.ts';
import { runAllVectors } from './server/spec/runConformance.ts';
import { listProvenance } from './src/lib/spec/provenance.ts';
import { callTool as CALL_TOOL, listToolSchema } from './src/mcp/tools.ts';
import { predictorBand, quoteLadder, scrapeBoard, scoutingRecommendation, sourceRegistry, trustFromSummary } from './server/scoutingApi.ts';
import { backtestAssessment, calibrationReport, clvLedger, movementTrack } from './server/analyticsApi.ts';
import {
  handleMembersLogin,
  handleMembersLogout,
  handleMembersSession,
  onTokenRevoked,
  requireMembersAuth,
  resolveRequestAuthContext,
  validateMembersStartupEnv,
  verifyMembersToken,
  type AuthenticatedMembersRequest,
} from './server/membersAuth.ts';
import { handleStripeWebhook, registerBillingRoutes } from './server/billingRoutes.ts';
import {
  canUserAccessRelease,
  normalizeConvictionIndex,
  redactAuditedSlateResponse,
  redactEventInsightResponse,
  redactQuoteLadderResponse,
  redactSingleEventResponse,
  redactValueBetsResponse,
  resolveServerReleaseConviction,
} from './server/entitlements.ts';
import { rlArenaEngine } from './server/rl/arenaEngine.ts';
import { refreshLiveSettledClaims } from './server/rl/claimsSource.ts';
import { loadTunedHpoConfig, getRecentGovernanceLogs } from './server/rl/rlDb.ts';
import { startEvaluatorDaemon, getSportDriftStatus } from './server/rl/evaluatorDaemon.ts';
import {
  getFleetAutopilotStatus,
  runGovernanceArbitration,
  setEmergencyKillSwitch,
  setFleetAutopilotMode,
} from './server/rl/governanceAgent.ts';
import {
  RL_SPORT_KEYS,
  type AdaptiveAgentId,
  type RewardObjectiveId,
  type RlSportKey,
  type ScenarioRegime,
  type TelemetryFrame,
} from './src/lib/rl/types.ts';
import { z } from 'zod';

/** Tool metadata with real JSON Schemas, so a client can validate before it calls. */
const LIST_TOOLS = () =>
  listToolSchema().map(({ inputSchema, ...meta }) => ({
    ...meta,
    inputSchema: z.toJSONSchema(z.object(inputSchema), { io: 'input' }),
  }));
import type { DvkChatMode } from './src/types/dvk.ts';
import type { InsightEngineMode } from './src/types/insights.ts';
import type { PredictionItem, StreamMover } from './src/types/prediction.ts';
import type { BookKey, PlayerInjuryStatus, SgpLegInput } from './src/types/sports.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

function parseInsightMode(raw: unknown): InsightEngineMode {
  if (raw === 'gemini' || raw === 'deepseek' || raw === 'dual') return raw;
  return 'dual';
}

function parseDvkMode(raw: unknown): DvkChatMode {
  if (raw === 'gemini' || raw === 'deepseek' || raw === 'dual' || raw === 'worker') return raw;
  return 'dual';
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function parseBankroll(raw: unknown): number | null {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > 10_000_000) return null;
  return n;
}

async function startServer() {
  validateMembersStartupEnv();
  const app = express();
  app.disable('x-powered-by');
  const TRUST_PROXY_ENABLED = process.env.DVK_TRUST_PROXY === '1' || Boolean(process.env.GAE_APPLICATION);
  app.set('trust proxy', TRUST_PROXY_ENABLED ? 1 : false);
  // Mount Stripe raw-body webhook strictly BEFORE express.json()
  app.post('/api/billing/webhook', express.raw({ type: 'application/json' }), (req, res, next) => {
    void handleStripeWebhook(req, res).catch(next);
  });
  app.use(express.json({ limit: '512kb' }));
  registerBillingRoutes(app);

  // ==========================================================================
  // EMBEDDED `bets_worker.js` ROUTES (Full native integration + post-gate audit)
  // ==========================================================================
  const safeHealthGetter = () => fetchWorkerHealth().catch(() => null);
  const workerHandler = createExpressWorkerHandler();
  const postGateFeedHandler = createExpressWorkerHandler({
    applyPostGateAudit: true,
    getHealth: safeHealthGetter,
  });
  const workerEventHandler = createExpressWorkerHandler({
    resolveEventByIndex: true,
    applyPostGateAudit: true,
    serializeEventResponse: true,
    getHealth: safeHealthGetter,
  });
  const workerExplainHandler = createExpressWorkerHandler({
    resolveEventByIndex: true,
    indexQueryParam: 'id',
  });
  const workerSgpHandler = createExpressWorkerHandler({
    resolveEventByIndex: true,
    indexQueryParam: 'event',
  });

  // Core JSON APIs wired strictly through post-calibration, post-refusal-gate audit
  app.get(['/json', '/api/predictions', '/api/feed'], postGateFeedHandler);
  app.get('/api/events', postGateFeedHandler);
  app.get('/api/event/:id', workerEventHandler);
  app.all('/api/explain', workerExplainHandler);
  app.all('/api/chat', workerHandler);
  app.get('/api/search', postGateFeedHandler);
  app.all('/api/replay', workerHandler);
  app.get('/api/sgp', workerSgpHandler);
  app.get('/api/sources', workerHandler);
  app.get('/api/domains', workerHandler);
  app.get(['/api/health', '/health'], workerHandler);
  app.get('/api/status', workerHandler);

  // Post-calibration, post-refusal-gate SSE Live Movers stream (/api/stream, /stream):
  // Never emits a BET verdict for plays failing outlier, conflict, data-quality, sign-mismatch, or 60s expiry gates.
  app.get(['/api/stream', '/stream'], async (req, res) => {
    res.setHeader('content-type', 'text/event-stream; charset=utf-8');
    res.setHeader('cache-control', 'no-cache, no-transform');
    res.setHeader('connection', 'keep-alive');
    res.setHeader('x-accel-buffering', 'no');
    res.setHeader('x-bets-worker-runtime', 'post-gate-audited');
    res.flushHeaders();

    let closed = false;
    let beat = 0;
    let timer: ReturnType<typeof setInterval> | null = null;
    let authCtx = await resolveRequestAuthContext(req);

    const sendEvent = (event: string, data: unknown) => {
      if (closed || res.writableEnded) return;
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        closed = true;
      }
    };

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };

    req.on('close', cleanup);
    req.on('aborted', cleanup);

    sendEvent('hello', { engine: "Don's Vegas Killer Post-Gate Stream", version: '2.0', ts: Date.now() });

    const tick = async () => {
      if (closed) return;
      try {
        const slate = await getAuditedSlate({ domain: 'all' });
        const nowMs = Date.now();
        // Filter out expired / live-past-cutoff pre-game picks and project strictly audited metrics
        const movers: StreamMover[] = slate.rows
          .filter((row) => !row.audit.isExpiredOrLive)
          .slice(0, 10)
          .map((row) => {
            const m = projectStreamMoverFromAudit(row.item, row.audit);
            const convictionIndex = normalizeConvictionIndex(
              row.item.prediction?.confidence,
              row.audit,
            );
            if (!canUserAccessRelease(authCtx, m.id, convictionIndex)) {
              m.pick = 'LOCKED — Unlock Report';
              m.american = null;
              m.edge = null;
              m.ev = null;
              m.prob = 0.5;
              m.reasoning = [];
            }
            return m;
          });

        sendEvent('movers', {
          ts: nowMs,
          stale: false,
          items: movers,
        });
        beat += 1;
        if (beat % 3 === 0) {
          sendEvent('ping', { ts: Date.now() });
        }
      } catch (err) {
        sendEvent('error', {
          message: err instanceof Error ? err.message : 'Post-gate stream tick failed.',
        });
      }
    };

    void tick();
    timer = setInterval(() => {
      resolveRequestAuthContext(req).then(ctx => { authCtx = ctx; void tick(); }).catch(() => tick());
    }, 20_000);
  });

  // RSS, OPML, Provenance, Standalone Chat & Utility endpoints from bets_worker.js
  app.get(['/rss', '/feed', '/feed.xml', '/bets.xml', '/feeds.xml'], workerHandler);
  app.get('/feeds/:domain', workerHandler);
  app.get('/sport/:slug', workerHandler);
  app.get(['/opml', '/feeds.opml'], workerHandler);
  app.get('/sources', workerHandler);
  app.get('/chat', workerHandler);
  app.get('/ascii', workerHandler);
  app.get('/favicon.svg', workerHandler);
  app.get('/robots.txt', workerHandler);

  // ==========================================================================
  // DON'S VEGAS KILLER (DVK) & DUAL-AGENT INTELLIGENCE ROUTES
  // ==========================================================================

  // Engine availability status (booleans + model roles only, never secrets)
  app.get('/api/insights/status', (_req, res) => {
    res.json(getEngineStatus());
  });

  // Don's Vegas Killer — Worker Circuit Health + Engine Status
  app.get('/api/dvk/health', async (req, res) => {
    try {
      const force = req.query.fresh === '1';
      const [health, engines] = await Promise.all([
        fetchWorkerHealth(force).catch((err) => ({
          ok: false,
          status: 'unreachable',
          runtime: 'embedded' as const,
          ts: new Date().toISOString(),
          domains: 0,
          leagues: 0,
          fanduelCircuitOpen: true,
          espnCircuitOpen: true,
          marketCircuitWarning: err instanceof Error ? err.message : 'Worker health check failed.',
          sources: [],
        })),
        Promise.resolve(getEngineStatus()),
      ]);
      res.json({ ok: true, health, engines });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to fetch worker health.',
      });
    }
  });

  // Don's Vegas Killer — Spec-Calibrated Audited Slate (with server-side paywall redaction)
  app.get('/api/dvk/audited-slate', async (req, res) => {
    try {
      const domain = typeof req.query.domain === 'string' ? req.query.domain.slice(0, 32) : 'all';
      const bankroll = parseBankroll(req.query.bankroll);
      const [result, authCtx] = await Promise.all([
        getAuditedSlate({ domain, bankroll }),
        resolveRequestAuthContext(req),
      ]);
      res.json(redactAuditedSlateResponse(result, authCtx));
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to build audited slate.',
      });
    }
  });

  // Spec conformance & provenance — the runnable build contract for src/lib/spec.
  let specCache: { at: number; payload: unknown } | null = null;
  app.get('/api/dvk/spec/conformance', (req, res) => {
    try {
      const fresh = req.query.fresh === '1';
      if (!fresh && specCache && Date.now() - specCache.at < 30_000) {
        res.json(specCache.payload);
        return;
      }
      const report = runAllVectors();
      const byParity = listProvenance().reduce<Record<string, number>>((acc, entry) => {
        acc[entry.parity] = (acc[entry.parity] ?? 0) + 1;
        return acc;
      }, {});
      const payload = {
        ok: report.ok,
        runAt: report.runAt,
        core: { vectors: report.core.vectors, passed: report.core.passed, failed: report.core.failed, divergences: report.core.divergences },
        fixture: { vectors: report.fixture.vectors, passed: report.fixture.passed, failed: report.fixture.failed },
        parity: report.parity.map((entry) => ({ rule: entry.rule, status: entry.status })),
        provenance: { count: listProvenance().length, byParity, missing: report.provenance.missing },
        failures: report.failures.map((entry) => ({ id: entry.id, rule: entry.rule, note: entry.note })),
      };
      specCache = { at: Date.now(), payload };
      res.json(payload);
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Conformance run failed.' });
    }
  });

  // Agent surface (MCP) — introspection and invocation for the web desk.
  app.get('/api/mcp/tools', (_req, res) => {
    res.json({ ok: true, tools: LIST_TOOLS() });
  });

  app.post('/api/mcp/call', async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name : '';
    if (!name) {
      res.status(400).json({ ok: false, error: 'Body needs a tool `name`.' });
      return;
    }
    const authCtx = await resolveRequestAuthContext(req);
    const liveTools = ['dvk_quote', 'dvk_rl_deployed_policies', 'dvk_rl_live_signals'];
    if (liveTools.includes(name) && !authCtx.operatorBypass && !authCtx.authenticated) {
      res.status(401).json({ ok: false, error: 'Authentication required for live trading tools.' });
      return;
    }
    const args = typeof req.body?.args === 'object' && req.body.args ? (req.body.args as Record<string, unknown>) : {};
    const result = await CALL_TOOL(name, args);
    let text = result.content[0]?.text ?? '';
    let payload: unknown = null;
    try {
      payload = JSON.parse(text);
      if (liveTools.includes(name) && Array.isArray(payload)) {
         payload = payload.map(item => {
           if (item && item.prediction && item.prediction.confidence) {
             const audit = auditPredictionItem(item, { quoteTimestamp: new Date().toISOString() });
             const idx = normalizeConvictionIndex(item.prediction.confidence, audit);
             const releaseId = typeof item.id === 'string' ? item.id : '';
             if (!canUserAccessRelease(authCtx, releaseId, idx)) {
                item.pick = 'LOCKED — Unlock Report';
                item.line = 'REDACTED';
             }
           }
           return item;
         });
      } else if (liveTools.includes(name) && payload && typeof payload === 'object' && 'prediction' in (payload as any)) {
           const item = payload as any;
           if (item.prediction && item.prediction.confidence) {
             const audit = auditPredictionItem(item, { quoteTimestamp: new Date().toISOString() });
             const idx = normalizeConvictionIndex(item.prediction.confidence, audit);
             const releaseId = typeof item.id === 'string' ? item.id : '';
             if (!canUserAccessRelease(authCtx, releaseId, idx)) {
                item.pick = 'LOCKED — Unlock Report';
                item.line = 'REDACTED';
             }
           }
      }
    } catch {
      payload = { text };
    }
    res.status(result.isError ? 422 : 200).json({ ok: result.isError !== true, result: payload });
  });


  // Sources & scouting — registry, trust math, scrape parsing and the composite.
  app.get('/api/dvk/sources', (req, res) => {
    const result = sourceRegistry({
      sport: typeof req.query.sport === 'string' ? req.query.sport : undefined,
      command: typeof req.query.command === 'string' ? req.query.command : undefined,
    });
    res.status(result.status).json(result.body);
  });

  app.post('/api/dvk/sources/trust', (req, res) => {
    const result = trustFromSummary(req.body);
    res.status(result.status).json(result.body);
  });

  app.post('/api/dvk/scouting/scrape', (req, res) => {
    const result = scrapeBoard(req.body);
    res.status(result.status).json(result.body);
  });

  app.post('/api/dvk/scouting/recommend', (req, res) => {
    const result = scoutingRecommendation(req.body);
    res.status(result.status).json(result.body);
  });

  app.post('/api/dvk/scouting/predictor', (req, res) => {
    const result = predictorBand(req.body);
    res.status(result.status).json(result.body);
  });

  // Settlement, calibration and backtest — the desk's own scoreboard.
  app.post('/api/dvk/movement', (req, res) => {
    const result = movementTrack(req.body);
    res.status(result.status).json(result.body);
  });

  app.post('/api/dvk/calibration', (req, res) => {
    const result = calibrationReport(req.body);
    res.status(result.status).json(result.body);
  });

  app.post('/api/dvk/backtest', (req, res) => {
    const result = backtestAssessment(req.body);
    res.status(result.status).json(result.body);
  });

  app.post('/api/dvk/clv', (req, res) => {
    const result = clvLedger(req.body);
    res.status(result.status).json(result.body);
  });

  // Stale-odds fallback beside the quote path: which rung produced the number.
  app.get('/api/dvk/quote/:id', async (req, res) => {
    try {
      const item = await fetchWorkerEventById(req.params.id, typeof req.query.domain === 'string' ? req.query.domain.slice(0, 32) : undefined);
      if (!item) {
        res.status(404).json({ ok: false, error: 'Event not found in live worker feed.' });
        return;
      }
      const [result, authCtx] = await Promise.all([
        Promise.resolve(
          quoteLadder(item, {
            side: typeof req.query.side === 'string' ? req.query.side : undefined,
            book: typeof req.query.book === 'string' ? req.query.book : undefined,
          }),
        ),
        resolveRequestAuthContext(req),
      ]);
      res.status(result.status).json(
        redactQuoteLadderResponse(result.body as Record<string, unknown>, item, authCtx),
      );
    } catch (err) {
      res.status(502).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to resolve a quote.' });
    }
  });

  // Don's Vegas Killer — Full Single-Event Fetch (/api/dvk/event/:id), strictly post-gate audited & redacted
  app.get('/api/dvk/event/:id', async (req, res) => {
    try {
      const domainHint = typeof req.query.domain === 'string' ? req.query.domain.slice(0, 32) : undefined;
      const rawItem = await fetchWorkerEventById(req.params.id, domainHint);
      if (!rawItem) {
        res.status(404).json({ ok: false, error: 'Event not found in live worker feed.' });
        return;
      }
      const isolated = enforceMarketIsolationOnItem(rawItem);
      const [health, authCtx] = await Promise.all([
        safeHealthGetter(),
        resolveRequestAuthContext(req),
      ]);
      const audit = auditPredictionItem(isolated, {
        quoteTimestamp: new Date().toISOString(),
        health,
      });
      const item = applyPostGateAuditToItem(isolated, audit);
      // `?side=` puts the fallback rung beside the quote itself, so a caller that
      // asked for a price never has to guess whether the number was live.
      const ladder = typeof req.query.side === 'string' ? quoteLadder(item, { side: req.query.side, book: typeof req.query.book === 'string' ? req.query.book : undefined }) : null;
      res.json(
        redactSingleEventResponse(
          {
            ok: true,
            item,
            audit,
            ...(ladder ? { ladder: ladder.body as Record<string, unknown> } : {}),
          },
          authCtx,
        ),
      );
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to fetch event detail.',
      });
    }
  });

  function parseTradingDeskBody(rawBody: unknown): {
    ok: true;
    payload: Parameters<typeof runTradingDeskChat>[0];
    clientRequestId?: string;
  } | {
    ok: false;
    status: number;
    error: string;
  } {
    const body = isRecord(rawBody) ? rawBody : {};
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const mode = parseDvkMode(body.mode);
    const domainFocus =
      typeof body.domainFocus === 'string' ? body.domainFocus.trim().slice(0, 32) : 'all';
    const bankroll = parseBankroll(body.bankroll);

    if (!message || message.length < 2) {
      return { ok: false, status: 400, error: 'Please enter a message for Don’s Vegas Killer.' };
    }
    if (message.length > 2000) {
      return { ok: false, status: 400, error: 'Message exceeds the 2,000-character limit.' };
    }

    const rawHistory = Array.isArray(body.history) ? body.history.slice(-12) : [];
    const history = rawHistory
      .filter((h): h is Record<string, unknown> => isRecord(h))
      .map((h) => ({
        role: (h.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
        content: typeof h.content === 'string' ? h.content.slice(0, 1800) : '',
      }))
      .filter((h) => h.content.trim().length > 0);

    const clientTimeZone =
      typeof body.clientTimeZone === 'string'
        ? body.clientTimeZone.trim().slice(0, 64)
        : undefined;
    const clientLocalDate =
      typeof body.clientLocalDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.clientLocalDate.trim())
        ? body.clientLocalDate.trim()
        : undefined;
    const clientTzOffsetMin =
      typeof body.clientTzOffsetMin === 'number' &&
      Number.isFinite(body.clientTzOffsetMin) &&
      Math.abs(body.clientTzOffsetMin) <= 840
        ? Math.round(body.clientTzOffsetMin)
        : undefined;

    const explicitUserState =
      typeof body.userState === 'string' && /^[a-zA-Z]{2}$/.test(body.userState.trim())
        ? body.userState.trim().toUpperCase()
        : undefined;

    const clientRequestId = normalizeClientRequestId(body.clientRequestId);

    return {
      ok: true,
      clientRequestId,
      payload: {
        message,
        history,
        mode,
        domainFocus,
        bankroll,
        userState: explicitUserState,
        clientTimeZone,
        clientLocalDate,
        clientTzOffsetMin,
      },
    };
  }

  function extractGeoRegionHeader(req: express.Request): string | null {
    const candidates = [
      req.headers['cf-region-code'],
      req.headers['cf-ipregion'],
      req.headers['x-vercel-ip-country-region'],
      req.headers['x-appengine-region'],
      req.headers['x-geo-region'],
    ];
    for (const c of candidates) {
      const val = Array.isArray(c) ? c[0] : c;
      if (typeof val === 'string' && val.trim().length > 0) {
        return val.trim();
      }
    }
    return null;
  }

  // Don's Vegas Killer — Conversational Dual-Agent & Native Worker Desk Chat Endpoint (Synchronous)
  app.post('/api/dvk/chat', async (req, res) => {
    try {
      const authCtx = await resolveRequestAuthContext(req);
      if (
        !authCtx.operatorBypass &&
        !authCtx.user?.lifetimeAllAccess &&
        (!authCtx.user || authCtx.user.subscriptionStatus !== 'active')
      ) {
          if (!authCtx.user || (authCtx.user.sharpCredits === 0 && authCtx.user.apexCredits === 0)) {
            res.status(401).json({ ok: false, error: 'Authentication or active membership required for chat.' });
            return;
          }
      }
      const parsed = parseTradingDeskBody(req.body);
      if (!parsed.ok) {
        res.status(parsed.status).json({ ok: false, error: parsed.error });
        return;
      }
      const resolvedState = resolveEffectiveUserState({
        explicitState: parsed.payload.userState,
        geoRegion: extractGeoRegionHeader(req),
        clientTimeZone: parsed.payload.clientTimeZone,
        envDefault: process.env.USER_DEFAULT_STATE || null,
      });
      const result = await runTradingDeskChat({
        ...parsed.payload,
        userState: resolvedState,
      });
      res.status(result.ok ? 200 : 502).json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unexpected server error in DVK chat.',
      });
    }
  });

  // Don's Vegas Killer — Resumable Background Chat Job Endpoints (survive tab switch / mobile sleep / reload)
  app.post('/api/dvk/chat/jobs', async (req, res) => {
    try {
      const authCtx = await resolveRequestAuthContext(req);
      if (
        !authCtx.operatorBypass &&
        !authCtx.user?.lifetimeAllAccess &&
        (!authCtx.user || authCtx.user.subscriptionStatus !== 'active')
      ) {
          if (!authCtx.user || (authCtx.user.sharpCredits === 0 && authCtx.user.apexCredits === 0)) {
            res.status(401).json({ ok: false, error: 'Authentication or active membership required for chat.' });
            return;
          }
      }
      const parsed = parseTradingDeskBody(req.body);
      if (!parsed.ok) {
        res.status(parsed.status).json({ ok: false, error: parsed.error });
        return;
      }
      const resolvedState = resolveEffectiveUserState({
        explicitState: parsed.payload.userState,
        geoRegion: extractGeoRegionHeader(req),
        clientTimeZone: parsed.payload.clientTimeZone,
        envDefault: process.env.USER_DEFAULT_STATE || null,
      });
      const job = createChatJob(
        { ...parsed.payload, userState: resolvedState },
        parsed.clientRequestId
      );
      res.setHeader('Cache-Control', 'no-store');
      res.status(202).json({ ok: true, job });
    } catch (err) {
      if (err instanceof ChatJobCapacityError) {
        res.status(429).json({ ok: false, error: err.message });
        return;
      }
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to start trading desk job.',
      });
    }
  });

  app.get('/api/dvk/chat/jobs/:jobId', (req, res) => {
    const jobId = req.params.jobId;
    res.setHeader('Cache-Control', 'no-store');
    if (!isValidJobId(jobId)) {
      res.status(400).json({ ok: false, error: 'Invalid chat job identifier.' });
      return;
    }
    const job = getChatJob(jobId);
    if (!job) {
      res.status(404).json({ ok: false, error: 'Chat job not found or expired.' });
      return;
    }
    res.json({ ok: true, job });
  });

  app.get('/api/dvk/chat/jobs/:jobId/stream', (req, res) => {
    const jobId = req.params.jobId;
    if (!isValidJobId(jobId)) {
      res.status(400).json({ ok: false, error: 'Invalid chat job identifier.' });
      return;
    }

    let closed = false;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let unsubscribeFn: (() => void) | null = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      if (unsubscribeFn) {
        unsubscribeFn();
        unsubscribeFn = null;
      }
    };

    const writeSnapshot = (snap: ReturnType<typeof getChatJob>) => {
      if (closed || !snap) return;
      try {
        res.write(`event: job\ndata: ${JSON.stringify(snap)}\n\n`);
        if (snap.status !== 'running') {
          cleanup();
          res.end();
        }
      } catch {
        cleanup();
      }
    };

    const sub = subscribeToChatJob(jobId, (snap) => {
      writeSnapshot(snap);
    });

    if (!sub) {
      res.status(404).json({ ok: false, error: 'Chat job not found or expired.' });
      return;
    }

    unsubscribeFn = sub.unsubscribe;

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    req.on('close', cleanup);

    // Emit initial snapshot immediately (closes right away if already completed/failed/cancelled)
    writeSnapshot(sub.snapshot);

    if (!closed) {
      heartbeat = setInterval(() => {
        if (closed) return;
        try {
          res.write(': keepalive\n\n');
        } catch {
          cleanup();
        }
      }, 15_000);
    }
  });

  app.post('/api/dvk/chat/jobs/:jobId/cancel', (req, res) => {
    const jobId = req.params.jobId;
    res.setHeader('Cache-Control', 'no-store');
    if (!isValidJobId(jobId)) {
      res.status(400).json({ ok: false, error: 'Invalid chat job identifier.' });
      return;
    }
    const job = cancelChatJob(jobId);
    if (!job) {
      res.status(404).json({ ok: false, error: 'Chat job not found or expired.' });
      return;
    }
    res.json({ ok: true, job });
  });

  // ==========================================================================
  // 8-DOMAIN QUANTITATIVE SPORTS-TRADING & PREDICTION-MARKET ROUTES
  // ==========================================================================

  const ALLOWED_BOOKS = new Set<BookKey>([
    'fanduel',
    'draftkings',
    'fanatics',
    'betmgm',
    'caesars',
    'pinnacle_mirror',
    'prizepicks',
    'underdog',
    'espn',
  ]);

  // 1. Cross-Book Arbitrage, Middles & Sharp Efficiency Board
  app.get('/api/arb', async (req, res) => {
    try {
      const domain = typeof req.query.domain === 'string' ? req.query.domain.trim().slice(0, 24) : 'all';
      const slateDate =
        typeof req.query.date === 'string' && /^[0-9/-]{3,12}$/.test(req.query.date.trim())
          ? req.query.date.trim()
          : null;
      const booksRaw = typeof req.query.books === 'string' ? req.query.books : '';
      const books = booksRaw
        .split(',')
        .map((b) => b.trim().toLowerCase() as BookKey)
        .filter((b) => ALLOWED_BOOKS.has(b));
      const minRoiRaw = Number(req.query.minRoi ?? 0);
      const minRoi = Number.isFinite(minRoiRaw) && minRoiRaw >= 0 && minRoiRaw <= 50 ? minRoiRaw : 0;
      const includeMiddles = req.query.includeMiddles !== '0';
      const includeLive = req.query.includeLive === '1' || req.query.includeLive === 'true';
      const includeQuarantined =
        req.query.includeQuarantined === '1' || req.query.includeQuarantined === 'true';
      const timeZone =
        typeof req.query.timeZone === 'string' && req.query.timeZone.trim().length > 0
          ? req.query.timeZone.trim().slice(0, 48)
          : undefined;

      const board = await buildArbBoard({
        domain,
        slateDate,
        books,
        minRoi,
        includeMiddles,
        includeLive,
        includeQuarantined,
        timeZone,
      });
      res.json(board);
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to build cross-book arbitrage board.',
      });
    }
  });

  // 1b. Game Segments (1Q / 1H / F5 / First Score / OT) via SportsGameOdds v2
  app.get('/api/segments', async (req, res) => {
    try {
      const domain = typeof req.query.domain === 'string' ? req.query.domain.trim().slice(0, 24) : 'all';
      const data = await fetchGameSegmentsBoard(domain);
      res.json(data);
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to load game segments board.',
      });
    }
  });

  // 1c. Provider +EV Value Bets (Odds-API.io + Sharp-vs-Retail consensus, redacted by tier)
  app.get('/api/value-bets', async (req, res) => {
    try {
      const domain = typeof req.query.domain === 'string' ? req.query.domain.trim().slice(0, 24) : 'all';
      const includeLive = req.query.includeLive === '1' || req.query.includeLive === 'true';
      const timeZone =
        typeof req.query.timeZone === 'string' && req.query.timeZone.trim().length > 0
          ? req.query.timeZone.trim().slice(0, 48)
          : undefined;
      const [data, authCtx] = await Promise.all([
        fetchProviderValueBets(domain, { includeLive, timeZone }),
        resolveRequestAuthContext(req),
      ]);
      res.json(redactValueBetsResponse(data, authCtx));
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to load value bets board.',
      });
    }
  });

  // 2. Live In-Play Board & Single-Event Latency / Pace Analysis
  app.get('/api/live', async (req, res) => {
    try {
      const domain = typeof req.query.domain === 'string' ? req.query.domain.trim().slice(0, 24) : 'all';
      const data = await fetchLiveGamesBoard(domain);
      res.json({ ok: true, generatedAt: new Date().toISOString(), ...data });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to load live in-play board.',
      });
    }
  });

  app.get('/api/live/:eventId', async (req, res) => {
    try {
      const domainHint = typeof req.query.domain === 'string' ? req.query.domain.trim().slice(0, 24) : undefined;
      const analysis = await fetchLiveEventAnalysis(req.params.eventId, domainHint);
      if (!analysis) {
        res.status(404).json({ ok: false, error: 'Live event not found in ESPN scoreboard/summary feeds.' });
        return;
      }
      res.json(analysis);
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to analyze live event.',
      });
    }
  });

  // 3. Player Props, Official Injury Status & SGP Correlation Evaluator
  app.get('/api/props', async (req, res) => {
    try {
      const domain = typeof req.query.domain === 'string' ? req.query.domain.trim().slice(0, 24) : 'nfl';
      const player = typeof req.query.player === 'string' ? req.query.player.trim().slice(0, 80) : null;
      const team = typeof req.query.team === 'string' ? req.query.team.trim().slice(0, 80) : null;
      const market = typeof req.query.market === 'string' ? req.query.market.trim().slice(0, 60) : null;
      const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : null;
      const data = await fetchPlayerPropsBoard({ domain, player, team, market, query });
      res.json(data);
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to load player props board.',
      });
    }
  });

  app.post('/api/sgp/evaluate', (req, res) => {
    try {
      const body = isRecord(req.body) ? req.body : {};
      const rawLegs = Array.isArray(body.legs) ? body.legs.slice(0, 10) : [];
      const validInj = new Set<PlayerInjuryStatus>(['ACTIVE', 'PROBABLE', 'QUESTIONABLE', 'DOUBTFUL', 'OUT']);
      const legs: SgpLegInput[] = rawLegs
        .filter((l): l is Record<string, unknown> => isRecord(l))
        .map((l) => {
          const oddsNum = l.odds != null && l.odds !== '' ? Number(l.odds) : NaN;
          const injRaw = typeof l.injuryStatus === 'string' ? l.injuryStatus.toUpperCase() as PlayerInjuryStatus : 'ACTIVE';
          return {
            label: typeof l.label === 'string' ? l.label.trim().slice(0, 120) : 'Leg',
            // Never coerce unpriced legs to -110; keep null so tax is honestly suppressed
            odds:
              Number.isFinite(oddsNum) && Math.abs(oddsNum) >= 100 && Math.abs(oddsNum) <= 50000
                ? Math.round(oddsNum)
                : null,
            marketType: typeof l.marketType === 'string' ? l.marketType.trim().slice(0, 40) : undefined,
            side: l.side === 'under' ? 'under' : 'over',
            team: typeof l.team === 'string' ? l.team.trim().slice(0, 50) : undefined,
            injuryStatus: validInj.has(injRaw) ? injRaw : 'ACTIVE',
          };
        });

      if (legs.length < 2) {
        res.status(400).json({ ok: false, error: 'At least 2 SGP legs are required for correlation evaluation.' });
        return;
      }

      const quotedSgpDecimal =
        typeof body.quotedSgpDecimal === 'number' &&
        Number.isFinite(body.quotedSgpDecimal) &&
        body.quotedSgpDecimal > 1.01 &&
        body.quotedSgpDecimal < 10000
          ? body.quotedSgpDecimal
          : null;

      const weatherRaw = isRecord(body.weather) ? body.weather : null;
      const weather = weatherRaw
        ? {
            windKph: typeof weatherRaw.windKph === 'number' && Number.isFinite(weatherRaw.windKph) ? weatherRaw.windKph : null,
            precipMm: typeof weatherRaw.precipMm === 'number' && Number.isFinite(weatherRaw.precipMm) ? weatherRaw.precipMm : null,
          }
        : null;

      const { sgp } = evaluatePropsAndSgp({ sgpLegs: legs, quotedSgpDecimal, weather });
      res.json({ ok: true, evaluation: sgp });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to evaluate SGP correlation.',
      });
    }
  });

  // 4. Cross-Venue Futures & Prediction Market Divergence (Polymarket & Kalshi vs Sportsbooks)
  app.get('/api/futures/divergence', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : null;
      const data = await fetchCrossVenueFutures(q);
      res.json(data);
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to load cross-venue futures divergence.',
      });
    }
  });

  // 5. News & RSS Catalyst Attribution
  app.get('/api/intel/news', async (req, res) => {
    try {
      const domain = typeof req.query.domain === 'string' ? req.query.domain.trim().slice(0, 24) : 'all';
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : null;
      const data = await fetchAttributedNewsCatalysts({ domain, q });
      res.json({ ok: true, generatedAt: new Date().toISOString(), ...data });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to load news catalyst attribution.',
      });
    }
  });

  // 6. Multi-Tier Stream Telemetry & US State Compliance Lookup
  app.get('/api/telemetry', async (req, res) => {
    try {
      const state =
        typeof req.query.state === 'string' && /^[a-zA-Z]{2}$/.test(req.query.state.trim())
          ? req.query.state.trim().toUpperCase()
          : undefined;
      const tz =
        typeof req.query.tz === 'string' && req.query.tz.trim().length > 0
          ? req.query.tz.trim().slice(0, 64)
          : undefined;
      const report = await buildTelemetryComplianceReport(state, {
        geoRegion: extractGeoRegionHeader(req),
        clientTimeZone: tz,
      });
      res.json(report);
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to build telemetry & compliance report.',
      });
    }
  });

  // 7. Direct alias for 8-Domain Trading Desk Chat
  app.post('/api/desk/chat', async (req, res) => {
    try {
      const body = isRecord(req.body) ? req.body : {};
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message || message.length < 2 || message.length > 2000) {
        res.status(400).json({ ok: false, error: 'Message must be between 2 and 2,000 characters.' });
        return;
      }
      const mode = parseDvkMode(body.mode);
      const domainFocus = typeof body.domainFocus === 'string' ? body.domainFocus.trim().slice(0, 32) : 'all';
      const bankroll = parseBankroll(body.bankroll);
      const clientTimeZone =
        typeof body.clientTimeZone === 'string' ? body.clientTimeZone.trim().slice(0, 64) : undefined;
      const explicitState =
        typeof body.userState === 'string' && /^[a-zA-Z]{2}$/.test(body.userState.trim())
          ? body.userState.trim().toUpperCase()
          : undefined;
      const userState = resolveEffectiveUserState({
        explicitState,
        geoRegion: extractGeoRegionHeader(req),
        clientTimeZone,
        envDefault: process.env.USER_DEFAULT_STATE || null,
      });
      const rawHistory = Array.isArray(body.history) ? body.history.slice(-12) : [];
      const history = rawHistory
        .filter((h): h is Record<string, unknown> => isRecord(h))
        .map((h) => ({
          role: (h.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
          content: typeof h.content === 'string' ? h.content.slice(0, 1800) : '',
        }))
        .filter((h) => h.content.trim().length > 0);

      const result = await runTradingDeskChat({
        message,
        history,
        mode,
        domainFocus,
        bankroll,
        userState,
        clientTimeZone,
      });
      res.status(result.ok ? 200 : 502).json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unexpected server error in trading desk chat.',
      });
    }
  });

  // Live Slate Predictive Recommendations & Stream Briefing
  app.post('/api/insights/slate', async (req, res) => {
    try {
      const authCtx = await resolveRequestAuthContext(req);
      if (
        !authCtx.operatorBypass &&
        !authCtx.user?.lifetimeAllAccess &&
        (!authCtx.user || authCtx.user.subscriptionStatus !== 'active')
      ) {
          if (!authCtx.user || (authCtx.user.sharpCredits === 0 && authCtx.user.apexCredits === 0)) {
            res.status(401).json({ ok: false, error: 'Authentication or active membership required for insights.' });
            return;
          }
      }
      const body = isRecord(req.body) ? req.body : {};
      const domain = typeof body.domain === 'string' ? body.domain.slice(0, 40) : 'all';
      const mode = parseInsightMode(body.mode);
      const items = Array.isArray(body.items) ? (body.items.slice(0, 30) as PredictionItem[]) : [];
      const movers = Array.isArray(body.movers) ? (body.movers.slice(0, 20) as StreamMover[]) : [];

      if (items.length === 0 && movers.length === 0) {
        res.status(400).json({
          ok: false,
          error: 'No live feed items or movers were provided to analyze.',
        });
        return;
      }

      const result = await generateSlateInsights({ domain, items, movers, mode });
      res.status(result.ok ? 200 : 502).json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unexpected server error generating slate briefing.',
      });
    }
  });

  // Single-Event Deep Dive (Gemini live web grounding + DeepSeek quantitative audit)
  app.post('/api/insights/event', async (req, res) => {
    try {
      const body = isRecord(req.body) ? req.body : {};
      const item = isRecord(body.item) ? (body.item as unknown as PredictionItem) : null;
      const mover = isRecord(body.mover) ? (body.mover as unknown as StreamMover) : null;
      const mode = parseInsightMode(body.mode);
      const marketType =
        typeof body.marketType === 'string' &&
        ['moneyline', 'spread', 'total', 'market', 'forecast'].includes(body.marketType)
          ? (body.marketType as 'moneyline' | 'spread' | 'total' | 'market' | 'forecast')
          : null;

      if (!item || typeof item.id !== 'string' || !item.prediction) {
        res.status(400).json({
          ok: false,
          error: 'Valid event prediction payload is required.',
        });
        return;
      }

      const authCtx = await resolveRequestAuthContext(req);
      const resolved = await resolveServerReleaseConviction(item.id);
      
      const authoritativeItem = {
        ...item,
        prediction: {
          ...item.prediction,
          confidence: resolved.convictionIndex ?? item.prediction.confidence,
        }
      };

      if (!resolved.found || resolved.convictionIndex === null) {
        // Redact unverified items using fallback payload conviction, but DO NOT run the LLM.
        res.status(resolved.transientError ? 503 : 200).json(
          redactEventInsightResponse(
            { ok: false, error: 'Cannot verify release server-side.' } as any,
            authoritativeItem,
            authCtx
          )
        );
        return;
      }

      // 1. Redact locked releases BEFORE calling generateEventInsight
      const preliminaryRedaction = redactEventInsightResponse(
        { ok: true } as any,
        authoritativeItem,
        authCtx
      );
      if (preliminaryRedaction.locked) {
        res.status(200).json(preliminaryRedaction);
        return;
      }

      // 2. Actually generate the insight and return it
      const result = await generateEventInsight({ item: authoritativeItem, mover, mode, marketType });
      res.status(result.ok ? 200 : 502).json(redactEventInsightResponse(result, authoritativeItem, authCtx));
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unexpected server error generating event analysis.',
      });
    }
  });

  // Interactive Live Analyst Question (slate or event scoped)
  app.post('/api/insights/ask', async (req, res) => {
    try {
      const authCtx = await resolveRequestAuthContext(req);
      if (
        !authCtx.operatorBypass &&
        !authCtx.user?.lifetimeAllAccess &&
        (!authCtx.user || authCtx.user.subscriptionStatus !== 'active')
      ) {
          if (!authCtx.user || (authCtx.user.sharpCredits === 0 && authCtx.user.apexCredits === 0)) {
            res.status(401).json({ ok: false, error: 'Authentication or active membership required for analyst chat.' });
            return;
          }
      }
      const body = isRecord(req.body) ? req.body : {};
      const question = typeof body.question === 'string' ? body.question.trim() : '';
      const mode = parseInsightMode(body.mode);
      const scope = body.scope === 'event' ? 'event' : 'slate';
      const event = isRecord(body.event) ? (body.event as unknown as PredictionItem) : null;
      const marketType =
        typeof body.marketType === 'string' &&
        ['moneyline', 'spread', 'total', 'market', 'forecast'].includes(body.marketType)
          ? (body.marketType as 'moneyline' | 'spread' | 'total' | 'market' | 'forecast')
          : null;
      const items = Array.isArray(body.items) ? (body.items.slice(0, 25) as PredictionItem[]) : [];
      const movers = Array.isArray(body.movers) ? (body.movers.slice(0, 15) as StreamMover[]) : [];

      if (!question || question.length < 2) {
        res.status(400).json({
          ok: false,
          error: 'Please enter a question for the live desk.',
        });
        return;
      }
      if (question.length > 500) {
        res.status(400).json({
          ok: false,
          error: 'Question exceeds maximum length of 500 characters.',
        });
        return;
      }

      const result = await answerLiveDeskQuestion({
        question,
        mode,
        scope,
        event,
        marketType,
        items,
        movers,
      });
      res.status(result.ok ? 200 : 502).json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unexpected server error answering question.',
      });
    }
  });

  // ==========================================================================
  // PASSWORD-PROTECTED MEMBERS-ONLY RL & GBDT COMMAND CENTER ROUTES
  // ==========================================================================
  const VALID_SPORTS = new Set<RlSportKey>(RL_SPORT_KEYS);
  const VALID_SCENARIOS = new Set<ScenarioRegime>(['BALANCED_ECOLOGY', 'ADVERSARIAL_STEAM_BIAS']);
  const VALID_REWARDS = new Set<RewardObjectiveId>([
    'LOG_WEALTH_KELLY',
    'CLV_CALIBRATED_ACCURACY',
    'INVENTORY_RISK_SHARPE',
    'SELECTIVE_PRECISION_EDGE',
    'TOP_QUINTILE_DISTILLATION_LOSS',
  ]);
  const VALID_ADAPTIVE_AGENTS = new Set<AdaptiveAgentId>([
    'APEX-KELLY',
    'SENTINEL-CLV',
    'BAYES-LIVE',
    'CITADEL-MM',
    'XGB-DISTILL',
  ]);

  const parseRlSport = (raw: unknown): RlSportKey => {
    const up = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
    return VALID_SPORTS.has(up as RlSportKey) ? (up as RlSportKey) : 'NBA';
  };
  const parseScenario = (raw: unknown): ScenarioRegime => {
    return typeof raw === 'string' && VALID_SCENARIOS.has(raw as ScenarioRegime)
      ? (raw as ScenarioRegime)
      : 'BALANCED_ECOLOGY';
  };
  const parseReward = (raw: unknown): RewardObjectiveId => {
    return typeof raw === 'string' && VALID_REWARDS.has(raw as RewardObjectiveId)
      ? (raw as RewardObjectiveId)
      : 'LOG_WEALTH_KELLY';
  };
  const parseAdaptiveAgent = (raw: unknown): AdaptiveAgentId => {
    return typeof raw === 'string' && VALID_ADAPTIVE_AGENTS.has(raw as AdaptiveAgentId)
      ? (raw as AdaptiveAgentId)
      : 'XGB-DISTILL';
  };

  app.post('/api/members/auth/login', (req, res, next) => {
    void handleMembersLogin(req, res).catch(next);
  });
  app.post('/api/members/auth/logout', handleMembersLogout);
  app.get('/api/members/auth/session', (req, res, next) => {
    void handleMembersSession(req, res).catch(next);
  });

  app.get('/api/members/rl/state', requireMembersAuth, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const sport = parseRlSport(req.query.sport);
      const scenario = parseScenario(req.query.scenario);
      const rewardObjective = parseReward(req.query.reward);
      const selectedAgentId = parseAdaptiveAgent(req.query.agent);
      const summary = await rlArenaEngine.getOrRunSummary({
        sport,
        scenario,
        rewardObjective,
        selectedAgentId,
      });
      res.json({
        ok: true,
        summary,
        provenance: summary.provenance,
        driftStatus: getSportDriftStatus(sport),
        sportsStatus: rlArenaEngine.getAllSportsStatus(),
        recentLogs: rlArenaEngine.getRecentFrames(80),
        autopilot: await getFleetAutopilotStatus(),
        recentAuditLogs: getRecentGovernanceLogs(40, sport),
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to load RL state.',
      });
    }
  });

  app.get('/api/members/rl/autopilot', requireMembersAuth, async (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const status = await getFleetAutopilotStatus();
      const recentAuditLogs = getRecentGovernanceLogs(50);
      res.json({ ok: true, status, recentAuditLogs });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to load fleet autopilot state.',
      });
    }
  });

  app.post('/api/members/rl/autopilot/toggle', requireMembersAuth, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const body = isRecord(req.body) ? req.body : {};
      const enabled = Boolean(body.enabled);
      setFleetAutopilotMode(enabled);
      const status = await getFleetAutopilotStatus();
      res.json({ ok: true, status });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to update autopilot mode.',
      });
    }
  });

  app.post('/api/members/rl/kill-switch', requireMembersAuth, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const body = isRecord(req.body) ? req.body : {};
      const sportRaw = typeof body.sport === 'string' ? body.sport.trim().toUpperCase() : 'ALL';
      const sport = sportRaw === 'ALL' ? 'ALL' : parseRlSport(sportRaw);
      const active = Boolean(body.active);
      const reason = typeof body.reason === 'string' ? body.reason.trim() : undefined;
      setEmergencyKillSwitch({ sport, active, reason });
      const status = await getFleetAutopilotStatus();
      res.json({ ok: true, status });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to update emergency kill-switch.',
      });
    }
  });

  app.post('/api/members/rl/governance/evaluate', requireMembersAuth, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const body = isRecord(req.body) ? req.body : {};
      const sport = parseRlSport(body.sport);
      const agentId = body.agentId ? parseAdaptiveAgent(body.agentId) : undefined;
      const rewardObjective = body.rewardObjective ? parseReward(body.rewardObjective) : undefined;
      const forceOverride = Boolean(body.forceOverride);
      const result = await runGovernanceArbitration({
        sport,
        candidateAgentId: agentId,
        rewardObjective,
        forceOverride,
      });
      const status = await getFleetAutopilotStatus();
      res.json({ ok: true, result, status });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Governance arbitration failed.',
      });
    }
  });

  app.post('/api/members/rl/simulate', requireMembersAuth, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const body = isRecord(req.body) ? req.body : {};
      const sport = parseRlSport(body.sport);
      const scenario = parseScenario(body.scenario);
      const rewardObjective = parseReward(body.rewardObjective);
      const selectedAgentId = parseAdaptiveAgent(body.agentId);
      const summary = await rlArenaEngine.runArenaSimulation({
        sport,
        scenario,
        rewardObjective,
        selectedAgentId,
        runSweep: Boolean(body.runSweep),
        emitTelemetry: true,
      });
      res.json({
        ok: true,
        summary,
        provenance: summary.provenance,
        sportsStatus: rlArenaEngine.getAllSportsStatus(),
        recentLogs: rlArenaEngine.getRecentFrames(80),
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'RL simulation failed.',
      });
    }
  });

  app.post('/api/members/rl/tune', requireMembersAuth, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const body = isRecord(req.body) ? req.body : {};
      const sport = parseRlSport(body.sport);
      const scenario = parseScenario(body.scenario);
      const rewardObjective = parseReward(body.rewardObjective);
      const selectedAgentId = parseAdaptiveAgent(body.agentId);
      const summary = await rlArenaEngine.runArenaSimulation({
        sport,
        scenario,
        rewardObjective,
        selectedAgentId,
        runSweep: true,
        emitTelemetry: true,
      });
      res.json({
        ok: true,
        summary,
        tunedConfig: loadTunedHpoConfig(sport),
        provenance: summary.provenance,
        recentLogs: rlArenaEngine.getRecentFrames(80),
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Hyperparameter tuning sweep failed.',
      });
    }
  });

  app.post('/api/members/rl/evaluate-live', requireMembersAuth, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const body = isRecord(req.body) ? req.body : {};
      const sport = parseRlSport(body.sport);
      const agentId = parseAdaptiveAgent(body.agentId);
      const rewardObjective = parseReward(body.rewardObjective);
      await refreshLiveSettledClaims().catch(() => 0);
      const result = await rlArenaEngine.evaluateLiveMarket({
        sport,
        agentId,
        rewardObjective,
      });
      res.json({
        ok: true,
        ...result,
        recentLogs: rlArenaEngine.getRecentFrames(80),
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Live market evaluation failed.',
      });
    }
  });

  app.post('/api/members/rl/deploy', requireMembersAuth, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const body = isRecord(req.body) ? req.body : {};
      const sport = parseRlSport(body.sport);
      const scenario = parseScenario(body.scenario);
      const rewardObjective = parseReward(body.rewardObjective);
      const agentId = parseAdaptiveAgent(body.agentId);
      const result = await rlArenaEngine.deployPolicy({
        sport,
        scenario,
        rewardObjective,
        agentId,
        forceOverride: Boolean(body.forceOverride),
      });
      if (!result.ok) {
        res.status(422).json({ ok: false, error: result.error });
        return;
      }
      res.json({
        ok: true,
        deployedPolicy: result.record,
        sportsStatus: rlArenaEngine.getAllSportsStatus(),
        recentLogs: rlArenaEngine.getRecentFrames(80),
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to deploy RL policy.',
      });
    }
  });

  app.get('/api/members/rl/stream', requireMembersAuth, (req: AuthenticatedMembersRequest, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const streamToken = req.membersToken ?? null;
    const streamJti = req.membersSession?.jti ?? '';
    let closed = false;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let unsubscribe: (() => void) | null = null;
    let unsubRevoke: (() => void) | null = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      if (unsubRevoke) {
        unsubRevoke();
        unsubRevoke = null;
      }
      if (!res.writableEnded) res.end();
    };

    const closeUnauthorized = (reason: string) => {
      if (closed || res.writableEnded) {
        cleanup();
        return;
      }
      try {
        res.write(`event: unauthorized\ndata: ${JSON.stringify({ reason })}\n\n`);
      } catch {
        // Ignore socket write errors during teardown
      }
      cleanup();
    };

    const isTokenStillValid = () => Boolean(streamToken && verifyMembersToken(streamToken));

    const sendFrame = (event: string, data: unknown) => {
      if (closed || res.writableEnded) return;
      if (!isTokenStillValid()) {
        closeUnauthorized('session_expired_or_revoked');
        return;
      }
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        cleanup();
      }
    };

    sendFrame('history', { frames: rlArenaEngine.getRecentFrames(60) });
    if (closed) return;

    unsubscribe = rlArenaEngine.subscribe((frame: TelemetryFrame) => {
      sendFrame('telemetry', frame);
    });

    if (streamJti) {
      unsubRevoke = onTokenRevoked(streamJti, () => {
        closeUnauthorized('session_revoked');
      });
    }

    heartbeat = setInterval(() => {
      if (closed || res.writableEnded) return;
      if (!isTokenStillValid()) {
        closeUnauthorized('session_expired_or_revoked');
        return;
      }
      try {
        res.write(': keepalive\n\n');
      } catch {
        cleanup();
      }
    }, 15_000);

    req.on('close', cleanup);
    req.on('aborted', cleanup);
  });

  if (IS_PROD) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Signal Wire server (with embedded bets_worker.js) listening on http://0.0.0.0:${PORT}`);
    warmBetsWorkerCache();
    startEvaluatorDaemon();
  });
}

startServer().catch((err) => {
  console.error('Failed to start Signal Wire server:', err);
  process.exit(1);
});
