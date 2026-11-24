import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  createExpressWorkerHandler,
  warmBetsWorkerCache,
} from './server/betsWorkerBridge.ts';
import { getAuditedSlate } from './server/dvkEngine.ts';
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
import { evaluatePropsAndSgp } from './server/predictionsQuant.ts';
import { runAllVectors } from './server/spec/runConformance.ts';
import { listProvenance } from './src/lib/spec/provenance.ts';
import { callTool as CALL_TOOL, listToolSchema } from './src/mcp/tools.ts';
import { predictorBand, quoteLadder, scrapeBoard, scoutingRecommendation, sourceRegistry, trustFromSummary } from './server/scoutingApi.ts';
import { backtestAssessment, calibrationReport, clvLedger, movementTrack } from './server/analyticsApi.ts';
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
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '512kb' }));

  // ==========================================================================
  // EMBEDDED `bets_worker.js` ROUTES (Full native integration)
  // ==========================================================================
  const workerHandler = createExpressWorkerHandler();
  const workerEventHandler = createExpressWorkerHandler({ resolveEventByIndex: true });
  const workerExplainHandler = createExpressWorkerHandler({
    resolveEventByIndex: true,
    indexQueryParam: 'id',
  });
  const workerSgpHandler = createExpressWorkerHandler({
    resolveEventByIndex: true,
    indexQueryParam: 'event',
  });

  // Core JSON APIs from bets_worker.js
  app.get(['/json', '/api/predictions', '/api/feed'], workerHandler);
  app.get('/api/events', workerHandler);
  app.get('/api/event/:id', workerEventHandler);
  app.all('/api/explain', workerExplainHandler);
  app.all('/api/chat', workerHandler);
  app.get('/api/search', workerHandler);
  app.all('/api/replay', workerHandler);
  app.get('/api/sgp', workerSgpHandler);
  app.get('/api/sources', workerHandler);
  app.get('/api/domains', workerHandler);
  app.get(['/api/health', '/health'], workerHandler);
  app.get('/api/status', workerHandler);
  app.get(['/api/stream', '/stream'], workerHandler);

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

  // Don's Vegas Killer — Spec-Calibrated Audited Slate
  app.get('/api/dvk/audited-slate', async (req, res) => {
    try {
      const domain = typeof req.query.domain === 'string' ? req.query.domain.slice(0, 32) : 'all';
      const bankroll = parseBankroll(req.query.bankroll);
      const result = await getAuditedSlate({ domain, bankroll });
      res.json(result);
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
    const args = typeof req.body?.args === 'object' && req.body.args ? (req.body.args as Record<string, unknown>) : {};
    const result = await CALL_TOOL(name, args);
    const text = result.content[0]?.text ?? '';
    let payload: unknown = null;
    try {
      payload = JSON.parse(text);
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
      const result = quoteLadder(item, {
        side: typeof req.query.side === 'string' ? req.query.side : undefined,
        book: typeof req.query.book === 'string' ? req.query.book : undefined,
      });
      res.status(result.status).json(result.body);
    } catch (err) {
      res.status(502).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to resolve a quote.' });
    }
  });

  // Don's Vegas Killer — Full Single-Event Fetch (/api/event/:id)
  app.get('/api/dvk/event/:id', async (req, res) => {
    try {
      const domainHint = typeof req.query.domain === 'string' ? req.query.domain.slice(0, 32) : undefined;
      const item = await fetchWorkerEventById(req.params.id, domainHint);
      if (!item) {
        res.status(404).json({ ok: false, error: 'Event not found in live worker feed.' });
        return;
      }
      // `?side=` puts the fallback rung beside the quote itself, so a caller that
      // asked for a price never has to guess whether the number was live.
      const ladder = typeof req.query.side === 'string' ? quoteLadder(item, { side: req.query.side, book: typeof req.query.book === 'string' ? req.query.book : undefined }) : null;
      res.json({ ok: true, item, ...(ladder ? { ladder: ladder.body } : {}) });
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

    const userState =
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
        userState,
        clientTimeZone,
        clientLocalDate,
        clientTzOffsetMin,
      },
    };
  }

  // Don's Vegas Killer — Conversational Dual-Agent & Native Worker Desk Chat Endpoint (Synchronous)
  app.post('/api/dvk/chat', async (req, res) => {
    try {
      const parsed = parseTradingDeskBody(req.body);
      if (!parsed.ok) {
        res.status(parsed.status).json({ ok: false, error: parsed.error });
        return;
      }
      const result = await runTradingDeskChat(parsed.payload);
      res.status(result.ok ? 200 : 502).json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unexpected server error in DVK chat.',
      });
    }
  });

  // Don's Vegas Killer — Resumable Background Chat Job Endpoints (survive tab switch / mobile sleep / reload)
  app.post('/api/dvk/chat/jobs', (req, res) => {
    try {
      const parsed = parseTradingDeskBody(req.body);
      if (!parsed.ok) {
        res.status(parsed.status).json({ ok: false, error: parsed.error });
        return;
      }
      const job = createChatJob(parsed.payload, parsed.clientRequestId);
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

  // 1c. Provider +EV Value Bets (Odds-API.io + Sharp-vs-Retail consensus)
  app.get('/api/value-bets', async (req, res) => {
    try {
      const domain = typeof req.query.domain === 'string' ? req.query.domain.trim().slice(0, 24) : 'all';
      const includeLive = req.query.includeLive === '1' || req.query.includeLive === 'true';
      const timeZone =
        typeof req.query.timeZone === 'string' && req.query.timeZone.trim().length > 0
          ? req.query.timeZone.trim().slice(0, 48)
          : undefined;
      const data = await fetchProviderValueBets(domain, { includeLive, timeZone });
      res.json(data);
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
      const data = await fetchPlayerPropsBoard({ domain, player, team });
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
      const validInj = new Set<PlayerInjuryStatus>(['ACTIVE', 'QUESTIONABLE', 'DOUBTFUL', 'OUT']);
      const legs: SgpLegInput[] = rawLegs
        .filter((l): l is Record<string, unknown> => isRecord(l))
        .map((l) => {
          const oddsNum = Number(l.odds);
          const injRaw = typeof l.injuryStatus === 'string' ? l.injuryStatus.toUpperCase() as PlayerInjuryStatus : 'ACTIVE';
          return {
            label: typeof l.label === 'string' ? l.label.trim().slice(0, 120) : 'Leg',
            odds: Number.isFinite(oddsNum) && Math.abs(oddsNum) >= 100 && Math.abs(oddsNum) <= 50000 ? Math.round(oddsNum) : -110,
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
      const report = await buildTelemetryComplianceReport(state);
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
      const userState =
        typeof body.userState === 'string' && /^[a-zA-Z]{2}$/.test(body.userState.trim())
          ? body.userState.trim().toUpperCase()
          : undefined;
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

      const result = await generateEventInsight({ item, mover, mode, marketType });
      res.status(result.ok ? 200 : 502).json(result);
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
  });
}

startServer().catch((err) => {
  console.error('Failed to start Signal Wire server:', err);
  process.exit(1);
});
