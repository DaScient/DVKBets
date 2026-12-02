import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type {
  AskInsightResponse,
  EngineStatusResponse,
  EventInsightResponse,
  EventLiveCatalyst,
  GroundingSource,
  InsightEngineMode,
  MoverInsight,
  ProviderRunStatus,
  SlateInsightsResponse,
  SlateRecommendation,
  SlateRiskWarning,
} from '../src/types/insights.ts';
import {
  formatMarketEdge,
  getMarketByType,
  isLineDifferentialMarket,
  normalizeMarketType,
  resolveMarketScopedPayload,
} from '../src/lib/marketIsolation.ts';
import { packForSport } from '../src/lib/desk/domainPacks.ts';
import type { MarketType, PredictionItem, StreamMover } from '../src/types/prediction.ts';
import {
  buildArbBoard,
  fetchPlayerPropsBoard,
  getPremiumDataTiersStatus,
} from './multiTierFeeds.ts';
import {
  getGroundingCircuitState,
  isBilling402Error,
  tripGrounding402Circuit,
} from './groundingCircuit.ts';
import { auditPredictionItem } from './dvkMath.ts';
import {
  evaluateAuditedRowWithRlPolicy,
  getReadOnlyPolicyRegistry,
} from './rl/livePolicySignals.ts';

const GEMINI_MODEL = 'gemini-4-hydrogen';
const DEEPSEEK_PRIMARY_MODEL = 'deepseek-reasoner';
const DEEPSEEK_FALLBACK_MODEL = 'deepseek-chat';
const DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/chat/completions';

function getGeminiApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  return key && key.length > 0 ? key : null;
}

function getDeepSeekApiKey(): string | null {
  const key = process.env.DEEPSEEK_API_KEY?.trim();
  return key && key.length > 0 ? key : null;
}

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function getEngineStatus(): EngineStatusResponse {
  return {
    ok: true,
    gemini: {
      configured: Boolean(getGeminiApiKey()),
      model: GEMINI_MODEL,
      role: 'Agentic Tool Calling, Live Web Grounding & Breaking Catalysts',
    },
    deepseek: {
      configured: Boolean(getDeepSeekApiKey()),
      model: DEEPSEEK_PRIMARY_MODEL,
      fallbackModel: DEEPSEEK_FALLBACK_MODEL,
      role: 'Quantitative Edge Audit, Multi-Book Verification & Predictive Strategy',
    },
    grounding: getGroundingCircuitState(),
    dataTiers: getPremiumDataTiersStatus(),
  };
}

function sanitizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function clampString(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const candidates: string[] = [trimmed];

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    candidates.unshift(fenced[1].trim());
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function extractGroundingSources(response: unknown): GroundingSource[] {
  const res = response as {
    candidates?: Array<{
      groundingMetadata?: {
        groundingChunks?: Array<{
          web?: { uri?: string; title?: string };
        }>;
      };
    }>;
  };
  const chunks = res?.candidates?.[0]?.groundingMetadata?.groundingChunks;
  if (!Array.isArray(chunks)) return [];

  const seen = new Set<string>();
  const sources: GroundingSource[] = [];
  for (const chunk of chunks) {
    const uri = sanitizeHttpUrl(chunk?.web?.uri);
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    const title = clampString(chunk?.web?.title, 140) || new URL(uri).hostname;
    sources.push({ title, uri });
    if (sources.length >= 8) break;
  }
  return sources;
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const retryable =
        msg.includes('429') ||
        msg.includes('500') ||
        msg.includes('502') ||
        msg.includes('503') ||
        msg.includes('504') ||
        msg.includes('fetch failed') ||
        msg.includes('ECONNRESET') ||
        msg.includes('ETIMEDOUT');
      if (!retryable || attempt === maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 450 * Math.pow(2, attempt)));
    }
  }
  throw lastError;
}

function formatErrorMessage(err: unknown, providerLabel: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (isBilling402Error(err)) {
    return `${providerLabel} live grounding billing/credit depleted (HTTP 402). Operating in explicit degraded mode without paid web search.`;
  }
  if (raw.includes('API_KEY_INVALID') || raw.includes('401') || raw.includes('403')) {
    return `${providerLabel} authentication failed. Verify the secret in Settings > Secrets.`;
  }
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) {
    return `${providerLabel} rate limit reached. Try again shortly.`;
  }
  return raw.slice(0, 240);
}

interface DeepSeekCallResult {
  content: string;
  reasoning: string | null;
  modelUsed: string;
  latencyMs: number;
}

async function callDeepSeek(options: {
  systemPrompt: string;
  userPrompt: string;
  preferReasoner?: boolean;
  jsonMode?: boolean;
  timeoutMs?: number;
}): Promise<DeepSeekCallResult> {
  const apiKey = getDeepSeekApiKey();
  if (!apiKey) {
    throw new Error('DEEPSEEK_API_KEY is not configured in environment secrets.');
  }

  const modelsToTry = options.preferReasoner
    ? [DEEPSEEK_PRIMARY_MODEL, DEEPSEEK_FALLBACK_MODEL]
    : [DEEPSEEK_FALLBACK_MODEL];

  let lastErr: unknown;

  for (const model of modelsToTry) {
    const started = Date.now();
    try {
      const result = await withRetry(async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 55_000);
        try {
          const payload: Record<string, unknown> = {
            model,
            messages: [
              { role: 'system', content: options.systemPrompt },
              { role: 'user', content: options.userPrompt },
            ],
            stream: false,
          };

          if (options.jsonMode && model === DEEPSEEK_FALLBACK_MODEL) {
            payload.response_format = { type: 'json_object' };
          }
          if (model === DEEPSEEK_FALLBACK_MODEL) {
            payload.temperature = 0.2;
          }

          const res = await fetch(DEEPSEEK_ENDPOINT, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
          });

          const text = await res.text();
          if (!res.ok) {
            throw new Error(`DeepSeek HTTP ${res.status}: ${text.slice(0, 220)}`);
          }

          const parsed = JSON.parse(text) as {
            choices?: Array<{
              message?: {
                content?: string;
                reasoning_content?: string;
              };
            }>;
          };

          const msg = parsed.choices?.[0]?.message;
          const content = typeof msg?.content === 'string' ? msg.content.trim() : '';
          const reasoning =
            typeof msg?.reasoning_content === 'string' && msg.reasoning_content.trim()
              ? msg.reasoning_content.trim()
              : null;

          if (!content) {
            throw new Error('DeepSeek returned an empty response.');
          }

          return {
            content,
            reasoning,
            modelUsed: model,
            latencyMs: Date.now() - started,
          };
        } finally {
          clearTimeout(timer);
        }
      }, 1);

      return result;
    } catch (err) {
      lastErr = err;
      const errMsg = err instanceof Error ? err.message : String(err);
      // Do not fall back on invalid credentials; fail immediately
      if (errMsg.includes('401') || errMsg.includes('403') || errMsg.includes('402')) {
        throw err;
      }
      // Otherwise try fallback model if available
    }
  }

  throw lastErr;
}

interface GeminiCallResult {
  text: string;
  sources: GroundingSource[];
  latencyMs: number;
  degradedMode?: boolean;
  groundingWarning?: string | null;
}

async function callGeminiGrounded(options: {
  systemInstruction: string;
  prompt: string;
  thinkingLevel?: ThinkingLevel;
  useSearch?: boolean;
}): Promise<GeminiCallResult> {
  const ai = createGeminiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }

  const started = Date.now();
  const wantsSearch = options.useSearch !== false;
  const circuitBefore = getGroundingCircuitState();
  const allowSearch = wantsSearch && !circuitBefore.open;

  const invoke = async (enableSearch: boolean) =>
    ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: options.prompt,
      config: {
        systemInstruction: options.systemInstruction,
        thinkingConfig: {
          thinkingLevel: options.thinkingLevel ?? ThinkingLevel.LOW,
        },
        ...(enableSearch ? { tools: [{ googleSearch: {} }] } : {}),
      },
    });

  let response: Awaited<ReturnType<typeof invoke>>;
  let degradedMode = wantsSearch && !allowSearch;
  let groundingWarning: string | null = degradedMode ? circuitBefore.alert : null;

  try {
    response = await withRetry(() => invoke(allowSearch), 1);
  } catch (err) {
    if (allowSearch && isBilling402Error(err)) {
      const reason = err instanceof Error ? err.message.slice(0, 180) : 'HTTP 402 billing/credit depletion';
      tripGrounding402Circuit(reason);
      const state = getGroundingCircuitState();
      degradedMode = true;
      groundingWarning = state.alert;
      // Retry explicitly in degraded mode (without paid Google Search grounding tool)
      response = await invoke(false);
    } else {
      throw err;
    }
  }

  const text = (response.text ?? '').trim();
  if (!text) {
    throw new Error('Gemini returned an empty response.');
  }

  return {
    text,
    sources: degradedMode ? [] : extractGroundingSources(response),
    latencyMs: Date.now() - started,
    degradedMode,
    groundingWarning,
  };
}

export function compactEventForPrompt(
  item: PredictionItem,
  mover?: StreamMover | null,
  requestedMarketType?: MarketType | string | null
): Record<string, unknown> {
  const payload = resolveMarketScopedPayload(item);
  const marketType: MarketType = requestedMarketType
    ? normalizeMarketType(requestedMarketType)
    : payload.selected_pick.market_type;
  const activeMarket = getMarketByType(payload, marketType);
  const isLineMarket = isLineDifferentialMarket(marketType);

  const base: Record<string, unknown> = {
    event_id: clampString(payload.event_id, 120),
    id: clampString(item.id, 120),
    domain: clampString(item.domainLabel || item.domain, 40),
    league: clampString(item.leagueName || item.league, 60),
    name: clampString(item.name, 160),
    away: item.away?.name ? `${clampString(item.away.name, 60)}${item.away.record ? ` (${item.away.record})` : ''}` : undefined,
    home: item.home?.name ? `${clampString(item.home.name, 60)}${item.home.record ? ` (${item.home.record})` : ''}` : undefined,
    start: clampString(item.start, 40),
    status: clampString(item.status?.detail, 60),
    selected_pick: {
      market_type: marketType,
      selection: activeMarket?.selection || payload.selected_pick.selection,
    },
    pick: activeMarket?.selection || payload.selected_pick.selection,
    market: marketType,
    americanOdds: activeMarket?.american ?? null,
    odds: activeMarket?.odds ?? null,
    verdict: activeMarket?.verdict ?? 'pass',
    confidence: activeMarket?.confidence ?? 0,
    band: activeMarket?.band ?? 'review',
    model_prob: activeMarket?.model_prob ?? null,
    market_devigged_prob: activeMarket?.market_devigged_prob ?? null,
    ...(isLineMarket
      ? {
          projected_value: activeMarket?.projected_value ?? null,
          posted_line: activeMarket?.posted_line ?? null,
          edge_pts: activeMarket?.edge_pts ?? null,
        }
      : {
          edge_pct: activeMarket?.edge_pct ?? null,
        }),
    edgeFormatted: formatMarketEdge(activeMarket),
    ev_pct: activeMarket?.ev_pct ?? null,
    kellyUnits: activeMarket?.stake_units ?? 0,
    conflicts: activeMarket?.conflicts ?? 0,
    dataQualityPct: activeMarket ? Number(((activeMarket.data_quality ?? 0) * 100).toFixed(0)) : 0,
    validation: activeMarket?.validation ?? null,
    rationale: Array.isArray(activeMarket?.rationale)
      ? activeMarket.rationale.slice(0, 4).map((r) => clampString(r, 180))
      : [],
    signals: Array.isArray(activeMarket?.signals)
      ? activeMarket.signals.slice(0, 6).map((s) => ({
          key: s.key,
          market_type: marketType,
          label: clampString(s.label, 48),
          probPct: s.prob != null ? Number((s.prob * 100).toFixed(1)) : null,
          detail: clampString(s.detail, 140),
        }))
      : [],
    injuries: Array.isArray(item.context?.injuries)
      ? item.context.injuries.slice(0, 6).map((i) => `${i.player || 'Player'} (${i.team || ''}): ${i.status || 'Listed'}`)
      : [],
  };

  // Strict market-specific context feature filtering:
  // - total: weather & scoring environment + total projections (exclude ML cross-book / Elo / team news tone)
  // - spread: margin / lineup context (exclude O/U total projections & weather-total noise)
  // - moneyline: Elo / win-rates / team news / ML consensus (exclude weather-total scoring adjustments)
  if (marketType === 'total') {
    if (item.context?.weather) {
      base.weather = {
        tempC: item.context.weather.tempC,
        windKph: item.context.weather.windKph,
        precipMm: item.context.weather.precipMm,
      };
    }
  } else if (marketType === 'moneyline' || marketType === 'spread') {
    base.newsHeadlines = Array.isArray(item.context?.news)
      ? item.context.news.slice(0, 3).map((n) => clampString(n.headline, 140))
      : [];
  } else if (marketType === 'market' || marketType === 'forecast') {
    if (item.context?.marketMeta) {
      base.marketDepth = {
        vol24h: item.context.marketMeta.volume24h,
        liquidity: item.context.marketMeta.liquidity,
        move24hPts:
          item.context.marketMeta.move24h != null
            ? Number((item.context.marketMeta.move24h * 100).toFixed(1))
            : null,
      };
    }
    base.newsHeadlines = Array.isArray(item.context?.news)
      ? item.context.news.slice(0, 3).map((n) => clampString(n.headline, 140))
      : [];
  }

  if (mover && marketType === payload.selected_pick.market_type) {
    base.liveMoverTick = {
      confidence: mover.confidence,
      confidenceDelta: mover.confidenceDelta ?? 0,
      probPct: Number((mover.prob * 100).toFixed(1)),
      probDeltaPts: mover.probDelta != null ? Number((mover.probDelta * 100).toFixed(1)) : 0,
      verdict: mover.verdict,
    };
  }

  return base;
}

function normalizeSlateAction(val: unknown): SlateRecommendation['action'] {
  const s = String(val ?? '').toLowerCase();
  if (s.includes('strong')) return 'Strong Play';
  if (s.includes('selective') || s.includes('lean') || s.includes('play')) return 'Selective Play';
  if (s.includes('fade') || s.includes('avoid') || s.includes('pass')) return 'Fade Risk';
  return 'Monitor';
}

function normalizeMoverClass(val: unknown): MoverInsight['classification'] {
  const s = String(val ?? '').toLowerCase();
  if (s.includes('sharp') || s.includes('steam')) return 'Sharp Steam';
  if (s.includes('news') || s.includes('injury') || s.includes('catalyst')) return 'News Driven';
  if (s.includes('revert') || s.includes('mean') || s.includes('overreact')) return 'Mean Reversion';
  return 'Noise / Caution';
}

function normalizeEventAction(val: unknown): EventInsightResponse['action'] {
  const s = String(val ?? '').toLowerCase();
  if (s.includes('strong')) return 'Strong Play';
  if (s.includes('selective') || s.includes('lean') || s.includes('bet')) return 'Selective Play';
  if (s.includes('wait') || s.includes('hold') || s.includes('better')) return 'Wait for Better Line';
  return 'Pass / Fade';
}

function normalizeSentimentShift(val: unknown): EventInsightResponse['sentimentShift'] {
  const s = String(val ?? '').toLowerCase();
  if (s.includes('support') || s.includes('bull') || s.includes('confirm')) return 'Supports Pick';
  if (s.includes('contradict') || s.includes('against') || s.includes('invalid')) return 'Contradicts Pick';
  if (s.includes('caution') || s.includes('warn') || s.includes('risk') || s.includes('mixed')) return 'Cautionary';
  return 'Neutral';
}

function parseRecommendations(raw: unknown, validIds: Map<string, PredictionItem>): SlateRecommendation[] {
  if (!Array.isArray(raw)) return [];
  const out: SlateRecommendation[] = [];
  for (const entry of raw.slice(0, 6)) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const eventId = clampString(obj.eventId, 120);
    const matched = validIds.get(eventId);
    out.push({
      eventId,
      eventName: clampString(obj.eventName, 160) || matched?.name || 'Active Event',
      league: clampString(obj.league, 60) || matched?.leagueName || '',
      pick: clampString(obj.pick, 90) || (matched ? matched.prediction.pickName : ''),
      action: normalizeSlateAction(obj.action),
      suggestedUnits: Number(clampNumber(obj.suggestedUnits, 0, 5, matched?.prediction.stakeUnits ?? 0.5).toFixed(2)),
      maxEntryPrice: clampString(obj.maxEntryPrice, 60) || (matched?.prediction.american ?? 'Check live book'),
      calibratedConfidence: Math.round(
        clampNumber(obj.calibratedConfidence, 0, 100, matched?.prediction.confidence ?? 60)
      ),
      quantRationale: clampString(obj.quantRationale, 420),
      liveContext: clampString(obj.liveContext, 320),
      invalidationTrigger: clampString(obj.invalidationTrigger, 220),
    });
  }
  return out;
}

function parseMoverInsights(raw: unknown): MoverInsight[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 5)
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((obj) => ({
      eventId: clampString(obj.eventId, 120),
      eventName: clampString(obj.eventName, 160) || 'Live Mover',
      classification: normalizeMoverClass(obj.classification),
      summary: clampString(obj.summary, 300),
    }))
    .filter((m) => Boolean(m.summary));
}

function parseRiskWarnings(raw: unknown): SlateRiskWarning[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 4)
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((obj) => ({
      eventId: clampString(obj.eventId, 120),
      eventName: clampString(obj.eventName, 160) || 'Slate Risk',
      warning: clampString(obj.warning, 300),
    }))
    .filter((w) => Boolean(w.warning));
}

export async function generateSlateInsights(input: {
  domain: string;
  items: PredictionItem[];
  movers: StreamMover[];
  mode: InsightEngineMode;
}): Promise<SlateInsightsResponse> {
  const mode: InsightEngineMode =
    input.mode === 'gemini' || input.mode === 'deepseek' ? input.mode : 'dual';
  const domain = clampString(input.domain || 'all', 40);

  const moverMap = new Map<string, StreamMover>();
  for (const m of input.movers.slice(0, 15)) {
    if (m?.id) moverMap.set(m.id, m);
  }

  // Prioritize active movers + highest confidence / positive EV events so the LLM inspects the richest edge set
  const sortedItems = [...input.items]
    .sort((a, b) => {
      const aMover = moverMap.has(a.id) ? 1 : 0;
      const bMover = moverMap.has(b.id) ? 1 : 0;
      if (aMover !== bMover) return bMover - aMover;
      const aScore = (a.prediction.confidence || 0) + ((a.prediction.ev ?? 0) > 0 ? 15 : 0);
      const bScore = (b.prediction.confidence || 0) + ((b.prediction.ev ?? 0) > 0 ? 15 : 0);
      return bScore - aScore;
    })
    .slice(0, 20);

  const itemMap = new Map<string, PredictionItem>();
  for (const item of sortedItems) itemMap.set(item.id, item);

  const compactSlate = sortedItems.map((item) => compactEventForPrompt(item, moverMap.get(item.id)));
  const compactMovers = input.movers.slice(0, 12).map((m) => ({
    id: clampString(m.id, 120),
    name: clampString(m.name, 140),
    league: clampString(m.league, 40),
    pick: clampString(m.pick, 60),
    verdict: m.verdict,
    confidence: m.confidence,
    confidenceDelta: m.confidenceDelta ?? 0,
    probPct: Number((m.prob * 100).toFixed(1)),
    probDeltaPts: m.probDelta != null ? Number((m.probDelta * 100).toFixed(1)) : 0,
  }));

  // Enrich with TTL-cached multi-provider sharp benchmarks, +EV value bets & official injury alerts
  const [multiBoard, multiProps] = await Promise.all([
    buildArbBoard({ domain, includeMiddles: false }).catch(() => null),
    fetchPlayerPropsBoard({ domain: domain === 'all' ? 'nfl' : domain }).catch(() => null),
  ]);
  if (multiBoard && compactSlate.length > 0) {
    const topValueMap = (multiBoard.valueBets || []).slice(0, 6);
    const officialInj = (multiProps?.officialInjuries || []).slice(0, 8);
    if (topValueMap.length > 0 || officialInj.length > 0) {
      compactMovers.push(
        ...topValueMap.slice(0, 3).map((v) => ({
          id: v.eventId,
          name: `[+EV ${v.bookLabel} ${v.edgePct > 0 ? '+' : ''}${v.edgePct}%] ${v.eventName}`,
          league: v.league,
          pick: `${v.selection} (${v.bookOdds})`,
          verdict: v.palpRisk ? 'palp_risk' : 'value_bet',
          confidence: Math.min(95, Math.round(55 + v.edgePct * 4)),
          confidenceDelta: 0,
          probPct: Number((v.fairProb * 100).toFixed(1)),
          probDeltaPts: v.edgePct,
        }))
      );
    }
  }

  // Attach read-only deployed RL/GBDT policy consensus for active slate items when deployed
  const slateRlRegistry = getReadOnlyPolicyRegistry('ALL');
  const slateRlSignals =
    slateRlRegistry.deployedCount > 0
      ? sortedItems
          .slice(0, 12)
          .map((item) => evaluateAuditedRowWithRlPolicy({ item, audit: auditPredictionItem(item) }))
          .filter((sig): sig is NonNullable<typeof sig> => Boolean(sig && sig.deploymentStatus === 'DEPLOYED'))
          .map((s) => ({
            eventId: s.eventId,
            sport: s.sport,
            agentId: s.agentId,
            action: s.action,
            stakeTier: s.stakeTier,
            recommendedUnits: s.recommendedUnits,
            deskAgreement: s.deskAgreement,
            verdictStatus: s.verdictStatus,
            guardrailVeto: s.guardrailVeto,
            wilcoxonPValue: s.wilcoxonPValue,
            provenanceHashPrefix: s.provenanceHash ? s.provenanceHash.slice(0, 12) : null,
          }))
      : [];
  const slateRlBlock =
    slateRlRegistry.deployedCount > 0
      ? `\nDEPLOYED RL/GBDT POLICY CONSENSUS (read-only; never override refusal gates or claim undeployed sports):\n${JSON.stringify({
          deployedPolicies: slateRlRegistry.policies
            .filter((p) => p.status === 'DEPLOYED')
            .map((p) => ({
              sport: p.sport,
              agentId: p.agentId,
              wilcoxonPValue: p.wilcoxonPValue,
              provenanceHashPrefix: p.provenanceHash?.slice(0, 12) ?? null,
            })),
          signals: slateRlSignals,
        })}`
      : '';

  const nowIso = new Date().toISOString();
  const geminiStatus: ProviderRunStatus = {
    used: false,
    configured: Boolean(getGeminiApiKey()),
    model: GEMINI_MODEL,
    error: null,
  };
  const deepseekStatus: ProviderRunStatus = {
    used: false,
    configured: Boolean(getDeepSeekApiKey()),
    model: DEEPSEEK_PRIMARY_MODEL,
    error: null,
  };

  let groundingSources: GroundingSource[] = [];
  let marketPulse: string | null = null;
  let geminiLiveNotesJson: string | null = null;
  let geminiParsed: Record<string, unknown> | null = null;

  // Stage 1: Gemini Live Web Grounding & Catalyst Scout
  if (mode === 'dual' || mode === 'gemini') {
    if (!geminiStatus.configured) {
      geminiStatus.error = 'GEMINI_API_KEY is not configured in Settings > Secrets.';
    } else {
      try {
        const isSoloGemini = mode === 'gemini';
        const geminiPrompt = isSoloGemini
          ? `Current UTC time: ${nowIso}. Active domain filter: ${domain}.
LIVE PREDICTION FEED (top ${compactSlate.length} items):
${JSON.stringify(compactSlate)}

LIVE SSE MOVERS STREAM (${compactMovers.length} items):
${JSON.stringify(compactMovers)}${slateRlBlock}

Use Google Search to check breaking news, late injuries, lineup changes, or market-moving catalysts for the highest-conviction events and active movers above.
Return ONLY valid JSON matching this exact shape (no markdown commentary outside JSON):
{
  "executiveSummary": "2-3 sentence crisp briefing synthesizing the slate and live web context.",
  "marketPulse": "1-2 sentences on real-time breaking catalysts affecting today's lines.",
  "recommendations": [
    {
      "eventId": "exact id from feed",
      "eventName": "event name",
      "league": "league",
      "pick": "pick line",
      "action": "Strong Play | Selective Play | Monitor | Fade Risk",
      "suggestedUnits": 1.0,
      "maxEntryPrice": "limit price or odds guardrail",
      "calibratedConfidence": 76,
      "quantRationale": "why the probability/edge holds up",
      "liveContext": "fresh real-world news/injury/weather catalyst from web search",
      "invalidationTrigger": "specific condition that cancels this recommendation"
    }
  ],
  "moverInsights": [
    {
      "eventId": "exact id from movers",
      "eventName": "event name",
      "classification": "Sharp Steam | News Driven | Mean Reversion | Noise / Caution",
      "summary": "concise explanation of what is driving the live move"
    }
  ],
  "riskWarnings": [
    {
      "eventId": "exact id from feed",
      "eventName": "event name",
      "warning": "hidden trap, injury overhang, or conflict risk"
    }
  ]
}`
          : `Current UTC time: ${nowIso}. Active domain filter: ${domain}.
You are the Real-Time Web Grounding & Catalyst Scout on a two-model predictive desk (paired with DeepSeek quantitative strategist).
Inspect the top events and live SSE movers below, and use Google Search to surface breaking developments (late injury scratches, confirmed lineups, weather shifts, sharp line moves, macro/news headlines) from today that the feed snapshot may not yet reflect.

TOP EVENTS (${compactSlate.length}):
${JSON.stringify(compactSlate.slice(0, 12))}

LIVE SSE MOVERS (${compactMovers.length}):
${JSON.stringify(compactMovers)}

Return ONLY valid JSON matching this exact shape:
{
  "marketPulse": "2 crisp sentences summarizing the live breaking news & catalyst climate across this slate.",
  "eventCatalysts": [
    {
      "eventId": "exact id from feed",
      "eventName": "name",
      "sentiment": "Supports Pick | Neutral | Cautionary | Contradicts Pick",
      "liveUpdate": "specific, verified real-time development or confirm no adverse late news"
    }
  ],
  "moverCatalysts": [
    {
      "eventId": "exact id from movers",
      "eventName": "name",
      "driver": "brief explanation of the real-world catalyst behind the move"
    }
  ]
}`;

        const geminiRes = await callGeminiGrounded({
          systemInstruction:
            'You are a disciplined live-markets research analyst for Signal Wire. Ground claims strictly in the provided live feed metrics and live Google Search results. Never invent odds, injuries, or scores. Be concise, sharp, and factual.',
          prompt: geminiPrompt,
          thinkingLevel: ThinkingLevel.LOW,
          useSearch: true,
        });

        geminiStatus.used = true;
        geminiStatus.latencyMs = geminiRes.latencyMs;
        groundingSources = geminiRes.sources;
        geminiParsed = extractJsonObject(geminiRes.text);
        marketPulse =
          clampString(geminiParsed?.marketPulse, 500) ||
          (!geminiParsed ? geminiRes.text.slice(0, 450) : null);
        geminiLiveNotesJson = geminiParsed ? JSON.stringify(geminiParsed) : geminiRes.text.slice(0, 2400);
      } catch (err) {
        geminiStatus.error = formatErrorMessage(err, 'Gemini');
      }
    }
  }

  // Stage 2: DeepSeek Quantitative Edge Audit & Predictive Recommendations
  let deepseekParsed: Record<string, unknown> | null = null;
  let deepseekReasoning: string | null = null;
  let deepseekRawText: string | null = null;

  if (mode === 'dual' || mode === 'deepseek') {
    if (!deepseekStatus.configured) {
      deepseekStatus.error = 'DEEPSEEK_API_KEY is not configured in Settings > Secrets.';
    } else {
      try {
        const dsPrompt = `Current UTC time: ${nowIso}. Active domain filter: ${domain}.

LIVE PREDICTION FEED (${compactSlate.length} events):
${JSON.stringify(compactSlate)}

LIVE SSE MOVERS STREAM (${compactMovers.length} movers):
${JSON.stringify(compactMovers)}${slateRlBlock}

${
  geminiLiveNotesJson
    ? `GEMINI REAL-TIME WEB GROUNDING BRIEF (live search catalysts to integrate into your edge audit):
${geminiLiveNotesJson}`
    : 'No live web grounding brief attached; rely strictly on the quantitative feed signals, news context, injuries, weather, and mover deltas above.'
}

Perform a rigorous quantitative audit of the slate:
1. Rank the 3 to 5 most actionable predictive recommendations (only referencing real eventIds from the feed). Penalize signal conflicts, low dataQualityPct (<70%), thin liquidity, or adverse live catalysts. Calibrate realistic Kelly-fractional suggestedUnits (0.0 to 2.5u) and specify a concrete maxEntryPrice guardrail and invalidationTrigger.
2. Classify the most notable live SSE movers (Sharp Steam vs News Driven vs Mean Reversion vs Noise / Caution).
3. Surface 2 to 3 contrarian trap/risk warnings where headline confidence masks real fragility.

Return ONLY valid JSON matching this exact schema:
{
  "executiveSummary": "2-3 sentences synthesizing the highest-value predictive edges and live mover signal right now.",
  "recommendations": [
    {
      "eventId": "exact id from feed",
      "eventName": "event name",
      "league": "league",
      "pick": "exact pick line",
      "action": "Strong Play | Selective Play | Monitor | Fade Risk",
      "suggestedUnits": 1.25,
      "maxEntryPrice": "e.g. -118 or better / max 63% implied",
      "calibratedConfidence": 78,
      "quantRationale": "sharp math/EV/signal-agreement rationale referencing exact numbers",
      "liveContext": "synthesis of Gemini live catalyst or feed context",
      "invalidationTrigger": "exact pre-game or line condition that cancels this play"
    }
  ],
  "moverInsights": [
    {
      "eventId": "exact id from movers",
      "eventName": "event name",
      "classification": "Sharp Steam | News Driven | Mean Reversion | Noise / Caution",
      "summary": "concise quantitative read on the confidence/probability delta"
    }
  ],
  "riskWarnings": [
    {
      "eventId": "exact id from feed",
      "eventName": "event name",
      "warning": "specific mathematical or situational trap"
    }
  ]
}`;

        const dsRes = await callDeepSeek({
          systemPrompt:
            'You are the Chief Quantitative Strategist for Signal Wire. You audit model probabilities against market implied odds, expected value, Kelly sizing, signal conflicts, and live news catalysts. Never fabricate numbers or event IDs. Always output strictly valid JSON.',
          userPrompt: dsPrompt,
          preferReasoner: true,
          jsonMode: true,
          timeoutMs: 60_000,
        });

        deepseekStatus.used = true;
        deepseekStatus.model = dsRes.modelUsed;
        deepseekStatus.latencyMs = dsRes.latencyMs;
        deepseekReasoning = dsRes.reasoning;
        deepseekRawText = dsRes.content;
        deepseekParsed = extractJsonObject(dsRes.content);
      } catch (err) {
        deepseekStatus.error = formatErrorMessage(err, 'DeepSeek');
      }
    }
  }

  // If dual mode failed on DeepSeek but Gemini succeeded, run a quick structured Gemini pass if Gemini only returned scout notes
  if (mode === 'dual' && !deepseekStatus.used && geminiStatus.used && !geminiParsed?.recommendations) {
    try {
      const fallbackRes = await callGeminiGrounded({
        systemInstruction:
          'You are a disciplined quantitative analyst for Signal Wire. Output ONLY valid JSON matching the requested schema.',
        prompt: `Synthesize the live slate and your earlier web catalyst notes into final predictive recommendations.
SLATE: ${JSON.stringify(compactSlate.slice(0, 12))}
MOVERS: ${JSON.stringify(compactMovers)}
LIVE CATALYST NOTES: ${geminiLiveNotesJson || ''}
Return ONLY JSON:
{
  "executiveSummary": "2-3 sentences",
  "recommendations": [{"eventId":"","eventName":"","league":"","pick":"","action":"Strong Play | Selective Play | Monitor | Fade Risk","suggestedUnits":1.0,"maxEntryPrice":"","calibratedConfidence":75,"quantRationale":"","liveContext":"","invalidationTrigger":""}],
  "moverInsights": [{"eventId":"","eventName":"","classification":"Sharp Steam | News Driven | Mean Reversion | Noise / Caution","summary":""}],
  "riskWarnings": [{"eventId":"","eventName":"","warning":""}]
}`,
        thinkingLevel: ThinkingLevel.LOW,
        useSearch: false,
      });
      const parsed = extractJsonObject(fallbackRes.text);
      if (parsed) {
        geminiParsed = { ...(geminiParsed || {}), ...parsed };
      }
    } catch {
      // Keep original Gemini scout brief if secondary synthesis fails
    }
  }

  const primary = deepseekParsed || geminiParsed;
  const anySucceeded = geminiStatus.used || deepseekStatus.used;

  if (!anySucceeded) {
    const combinedError = [geminiStatus.error, deepseekStatus.error].filter(Boolean).join(' | ');
    return {
      ok: false,
      generatedAt: nowIso,
      mode,
      domain,
      eventsAnalyzed: compactSlate.length,
      moversAnalyzed: compactMovers.length,
      executiveSummary: '',
      marketPulse: null,
      recommendations: [],
      moverInsights: [],
      riskWarnings: [],
      groundingSources: [],
      deepseekReasoning: null,
      providers: { gemini: geminiStatus, deepseek: deepseekStatus },
      error: combinedError || 'Neither Gemini nor DeepSeek could complete the briefing.',
    };
  }

  const executiveSummary =
    clampString(primary?.executiveSummary, 800) ||
    marketPulse ||
    (deepseekRawText ? deepseekRawText.slice(0, 600) : 'Live intelligence briefing ready.');

  return {
    ok: true,
    generatedAt: nowIso,
    mode,
    domain,
    eventsAnalyzed: compactSlate.length,
    moversAnalyzed: compactMovers.length,
    executiveSummary,
    marketPulse,
    recommendations: parseRecommendations(primary?.recommendations, itemMap),
    moverInsights: parseMoverInsights(primary?.moverInsights),
    riskWarnings: parseRiskWarnings(primary?.riskWarnings),
    groundingSources,
    deepseekReasoning,
    providers: {
      gemini: geminiStatus,
      deepseek: deepseekStatus,
    },
  };
}

export async function generateEventInsight(input: {
  item: PredictionItem;
  mover?: StreamMover | null;
  mode: InsightEngineMode;
  marketType?: MarketType | null;
}): Promise<EventInsightResponse> {
  const mode: InsightEngineMode =
    input.mode === 'gemini' || input.mode === 'deepseek' ? input.mode : 'dual';
  const nowIso = new Date().toISOString();
  const compact = compactEventForPrompt(input.item, input.mover, input.marketType);
  const activeMarketType = normalizeMarketType(String(compact.market || input.marketType || 'moneyline'));
  const resolvedPayload = resolveMarketScopedPayload(input.item);
  const activeScopedMarket = getMarketByType(resolvedPayload, activeMarketType);
  const evDomain = input.item.domain || 'all';
  const sportPack = packForSport(input.item.sport || input.item.domain || input.item.league);
  const sportUnit = sportPack?.scoringUnit || 'pts';
  const sportFramingGuard = sportPack
    ? `SPORT ANALYTICAL PROTOCOL (${sportPack.sport.toUpperCase()} / ${sportPack.distributionModel}): ${sportPack.analyticalFraming.join(' ')}${
        sportPack.prohibitedJargon?.length
          ? ` NEVER use cross-sport jargon (${sportPack.prohibitedJargon.join(', ')}).`
          : ''
      }`
    : '';
  const [evBoard, evProps] = await Promise.all([
    buildArbBoard({ domain: evDomain, includeMiddles: false }).catch(() => null),
    fetchPlayerPropsBoard({ domain: evDomain === 'all' ? 'nfl' : evDomain }).catch(() => null),
  ]);
  const matchedCrossBook = evBoard?.eventBoards.find(
    (b) =>
      b.eventId === input.item.id ||
      b.eventName.toLowerCase().includes((input.item.home?.name || '').toLowerCase())
  );
  const teamInjuries = (evProps?.officialInjuries || []).filter((inj) => {
    const tLow = inj.team.toLowerCase();
    return (
      (input.item.home?.name && input.item.home.name.toLowerCase().includes(tLow)) ||
      (input.item.away?.name && input.item.away.name.toLowerCase().includes(tLow))
    );
  });
  if (matchedCrossBook || teamInjuries.length > 0) {
    // Strictly partition sharpBenchmark fields so moneyline probabilities NEVER leak into spread/total prompts
    const scopedBenchmark = matchedCrossBook?.sharpBenchmark
      ? {
          anchorBook: matchedCrossBook.sharpBenchmark.anchorBook,
          sourceType: matchedCrossBook.sharpBenchmark.sourceType,
          ...(activeMarketType === 'moneyline' || activeMarketType === '1x2' || activeMarketType === 'draw_no_bet'
            ? {
                homeNoVigProb: matchedCrossBook.sharpBenchmark.homeNoVigProb,
                awayNoVigProb: matchedCrossBook.sharpBenchmark.awayNoVigProb,
                vigPct: matchedCrossBook.sharpBenchmark.vigPct,
              }
            : {}),
          ...(activeMarketType === 'spread' || activeMarketType === 'asian_handicap' || activeMarketType === 'puck_line' || activeMarketType === 'run_line'
            ? { spreadPoint: matchedCrossBook.sharpBenchmark.spreadPoint }
            : {}),
          ...(activeMarketType === 'total' || activeMarketType === 'team_total'
            ? { totalPoint: matchedCrossBook.sharpBenchmark.totalPoint }
            : {}),
        }
      : null;

    (compact as Record<string, unknown>).multiProviderBenchmarks = {
      sharpBenchmark: scopedBenchmark,
      booksCount: matchedCrossBook?.books.length ?? 0,
      officialInjuries: teamInjuries.slice(0, 6).map((i) => `${i.playerName} (${i.status}: ${i.injury})`),
    };
  }

  const eventRlSig = evaluateAuditedRowWithRlPolicy({
    item: input.item,
    audit: auditPredictionItem(input.item),
  });
  if (eventRlSig && eventRlSig.deploymentStatus === 'DEPLOYED') {
    (compact as Record<string, unknown>).rlPolicySignal = {
      agentId: eventRlSig.agentId,
      rewardObjective: eventRlSig.rewardObjective,
      action: eventRlSig.action,
      stakeTier: eventRlSig.stakeTier,
      recommendedUnits: eventRlSig.recommendedUnits,
      deskAgreement: eventRlSig.deskAgreement,
      verdictStatus: eventRlSig.verdictStatus,
      guardrailVeto: eventRlSig.guardrailVeto,
      wilcoxonPValue: eventRlSig.wilcoxonPValue,
      provenanceHashPrefix: eventRlSig.provenanceHash?.slice(0, 12) ?? null,
      rationale: eventRlSig.rationale,
    };
  }

  const geminiStatus: ProviderRunStatus = {
    used: false,
    configured: Boolean(getGeminiApiKey()),
    model: GEMINI_MODEL,
    error: null,
  };
  const deepseekStatus: ProviderRunStatus = {
    used: false,
    configured: Boolean(getDeepSeekApiKey()),
    model: DEEPSEEK_PRIMARY_MODEL,
    error: null,
  };

  let groundingSources: GroundingSource[] = [];
  let geminiParsed: Record<string, unknown> | null = null;
  let geminiRawText: string | null = null;

  // Stage 1: Gemini Real-Time Web Grounding for this exact event
  if (mode === 'dual' || mode === 'gemini') {
    if (!geminiStatus.configured) {
      geminiStatus.error = 'GEMINI_API_KEY is not configured in Settings > Secrets.';
    } else {
      try {
        const gRes = await callGeminiGrounded({
          systemInstruction:
            `You are a real-time sports & prediction-markets analyst using Google Search grounding. Analyze ONLY the active "${activeMarketType}" market. Never cite moneyline win probabilities when analyzing a total or spread, and never cite over/under total projections when analyzing a moneyline. NEVER compute freehand odds conversions, EV, or Kelly stakes; echo ONLY deterministic engine values from EVENT DATA. ${sportFramingGuard} Output strictly valid JSON.`,
          prompt: `Current UTC time: ${nowIso}.
ACTIVE MARKET: ${activeMarketType} (scoring unit: ${sportUnit})
EVENT DATA (strictly scoped to ${activeMarketType}):
${JSON.stringify(compact)}

Use Google Search to check for the latest real-world updates relevant to "${compact.name}" (${compact.league}) specifically for the ${activeMarketType} pick (${compact.pick}, ${compact.americanOdds ?? 'no line'}).
Return ONLY valid JSON:
{
  "sentimentShift": "Supports Pick | Neutral | Cautionary | Contradicts Pick",
  "liveBrief": "2-3 concise sentences summarizing the latest verified web context and whether anything changed since the model snapshot.",
  "catalysts": [
    {
      "headline": "short factual catalyst",
      "impact": "Positive | Neutral | Negative",
      "detail": "1 sentence on why it matters for the pick"
    }
  ]${
    mode === 'gemini'
      ? `,
  "action": "Strong Play | Selective Play | Wait for Better Line | Pass / Fade",
  "headlineVerdict": "1-sentence actionable predictive call",
  "calibratedProb": ${activeScopedMarket?.model_prob ?? 0.5},
  "entryGuardrail": "limit price or threshold",
  "recommendedStake": "${activeScopedMarket?.stake_units ? `${activeScopedMarket.stake_units.toFixed(1)}u` : '0.0u (Pass)'}",
  "edgeAudit": "brief assessment of model vs market pricing",
  "bullCase": "strongest case for the pick",
  "bearCase": "main risk against the pick",
  "invalidationTrigger": "exact condition that invalidates the pick"`
      : ''
  }
}`,
          thinkingLevel: ThinkingLevel.LOW,
          useSearch: true,
        });

        geminiStatus.used = true;
        geminiStatus.latencyMs = gRes.latencyMs;
        groundingSources = gRes.sources;
        geminiRawText = gRes.text;
        geminiParsed = extractJsonObject(gRes.text);
      } catch (err) {
        geminiStatus.error = formatErrorMessage(err, 'Gemini');
      }
    }
  }

  // Stage 2: DeepSeek Quantitative Edge Audit & Contrarian Stress-Test
  let deepseekParsed: Record<string, unknown> | null = null;
  let deepseekReasoning: string | null = null;
  let deepseekRawText: string | null = null;

  if (mode === 'dual' || mode === 'deepseek') {
    if (!deepseekStatus.configured) {
      deepseekStatus.error = 'DEEPSEEK_API_KEY is not configured in Settings > Secrets.';
    } else {
      try {
        const dsRes = await callDeepSeek({
          systemPrompt:
            `You are a senior quantitative risk & edge strategist auditing ONLY the "${activeMarketType}" market. Strictly isolate market units (${sportUnit} for spread/total line differentials, %/pp for probability differentials and EV) and never mix moneyline probabilities into a total or spread audit. NEVER perform freehand odds/EV/Kelly arithmetic — echo the deterministic model_prob, break-even, EV, and stake_units from EVENT QUANTITATIVE SNAPSHOT verbatim. ${sportFramingGuard} Output strictly valid JSON.`,
          userPrompt: `Current UTC time: ${nowIso}.
ACTIVE MARKET: ${activeMarketType} (scoring unit: ${sportUnit})
EVENT QUANTITATIVE SNAPSHOT (strictly scoped to ${activeMarketType}):
${JSON.stringify(compact)}

${
  geminiParsed || geminiRawText
    ? `GEMINI LIVE WEB GROUNDING FINDINGS:
${geminiParsed ? JSON.stringify(geminiParsed) : geminiRawText}`
    : 'No live web grounding available; evaluate purely on the event snapshot above.'
}

Return ONLY valid JSON:
{
  "action": "Strong Play | Selective Play | Wait for Better Line | Pass / Fade",
  "headlineVerdict": "1 crisp sentence stating your final recommendation and why",
  "calibratedProb": ${activeScopedMarket?.model_prob ?? 0.5},
  "entryGuardrail": "specific max price/odds or implied % limit (e.g. -115 or better)",
  "recommendedStake": "${activeScopedMarket?.stake_units ? `${activeScopedMarket.stake_units.toFixed(1)}u` : '0.0u (Pass)'}",
  "edgeAudit": "2-3 sentences auditing whether the stated edge survives vig, signal conflicts, data quality, and live catalysts",
  "bullCase": "1-2 sentences on the sharpest edge driver supporting the pick",
  "bearCase": "1-2 sentences on the sharpest contrarian failure mode",
  "invalidationTrigger": "1 concrete pre-start condition that immediately cancels the play"
}`,
          preferReasoner: true,
          jsonMode: true,
          timeoutMs: 55_000,
        });

        deepseekStatus.used = true;
        deepseekStatus.model = dsRes.modelUsed;
        deepseekStatus.latencyMs = dsRes.latencyMs;
        deepseekReasoning = dsRes.reasoning;
        deepseekRawText = dsRes.content;
        deepseekParsed = extractJsonObject(dsRes.content);
      } catch (err) {
        deepseekStatus.error = formatErrorMessage(err, 'DeepSeek');
      }
    }
  }

  const anySucceeded = geminiStatus.used || deepseekStatus.used;
  if (!anySucceeded) {
    const combinedError = [geminiStatus.error, deepseekStatus.error].filter(Boolean).join(' | ');
    return {
      ok: false,
      generatedAt: nowIso,
      mode,
      eventId: input.item.id,
      action: 'Pass / Fade',
      headlineVerdict: '',
      calibratedProb: null,
      entryGuardrail: '',
      recommendedStake: '',
      sentimentShift: 'Neutral',
      liveBrief: null,
      catalysts: [],
      edgeAudit: null,
      bullCase: null,
      bearCase: null,
      invalidationTrigger: null,
      groundingSources: [],
      deepseekReasoning: null,
      providers: { gemini: geminiStatus, deepseek: deepseekStatus },
      error: combinedError || 'Unable to generate event intelligence.',
    };
  }

  const quantSource = deepseekParsed || geminiParsed;
  const rawCatalysts = Array.isArray(geminiParsed?.catalysts) ? geminiParsed.catalysts : [];
  const catalysts: EventLiveCatalyst[] = rawCatalysts
    .slice(0, 4)
    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
    .map((c) => {
      const imp = String(c.impact ?? '').toLowerCase();
      const impact: EventLiveCatalyst['impact'] = imp.includes('pos')
        ? 'Positive'
        : imp.includes('neg')
          ? 'Negative'
          : 'Neutral';
      return {
        headline: clampString(c.headline, 120),
        impact,
        detail: clampString(c.detail, 240),
      };
    })
    .filter((c) => Boolean(c.headline));

  // Deterministic math delegation: always anchor calibratedProb & recommendedStake to activeScopedMarket
  // (never fall back to flat input.item.prediction.* of another market or unverified LLM arithmetic)
  const deterministicProb =
    activeScopedMarket?.model_prob != null && Number.isFinite(activeScopedMarket.model_prob)
      ? Number(activeScopedMarket.model_prob.toFixed(4))
      : null;
  const deterministicStakeUnits =
    activeScopedMarket?.validation?.passed === false
      ? 0
      : activeScopedMarket?.stake_units ?? 0;
  const deterministicStakeLabel =
    deterministicStakeUnits > 0 ? `${deterministicStakeUnits.toFixed(1)}u` : '0.0u (Pass)';
  const deterministicGuardrail = activeScopedMarket?.american ?? 'Verify live line';

  return {
    ok: true,
    generatedAt: nowIso,
    mode,
    eventId: input.item.id,
    action:
      activeScopedMarket?.validation?.passed === false
        ? 'Pass / Fade'
        : normalizeEventAction(
            quantSource?.action ?? (activeScopedMarket?.verdict === 'bet' ? 'Selective Play' : 'Pass / Fade')
          ),
    headlineVerdict:
      clampString(quantSource?.headlineVerdict, 260) ||
      clampString(geminiParsed?.liveBrief, 260) ||
      (deepseekRawText ? deepseekRawText.slice(0, 240) : 'Live analysis completed.'),
    calibratedProb: deterministicProb,
    entryGuardrail: clampString(quantSource?.entryGuardrail, 90) || deterministicGuardrail,
    recommendedStake: deterministicStakeLabel,
    sentimentShift: normalizeSentimentShift(geminiParsed?.sentimentShift),
    liveBrief:
      clampString(geminiParsed?.liveBrief, 650) ||
      (geminiRawText && !geminiParsed ? geminiRawText.slice(0, 550) : null),
    catalysts,
    edgeAudit:
      clampString(quantSource?.edgeAudit, 650) ||
      (deepseekRawText && !deepseekParsed ? deepseekRawText.slice(0, 550) : null),
    bullCase: clampString(quantSource?.bullCase, 360) || null,
    bearCase: clampString(quantSource?.bearCase, 360) || null,
    invalidationTrigger: clampString(quantSource?.invalidationTrigger, 260) || null,
    groundingSources,
    deepseekReasoning,
    providers: {
      gemini: geminiStatus,
      deepseek: deepseekStatus,
    },
  };
}

export async function answerLiveDeskQuestion(input: {
  question: string;
  mode: InsightEngineMode;
  scope: 'slate' | 'event';
  event?: PredictionItem | null;
  marketType?: MarketType | null;
  items?: PredictionItem[];
  movers?: StreamMover[];
}): Promise<AskInsightResponse> {
  const mode: InsightEngineMode =
    input.mode === 'gemini' || input.mode === 'deepseek' ? input.mode : 'dual';
  const question = clampString(input.question, 500);
  const nowIso = new Date().toISOString();

  const geminiStatus: ProviderRunStatus = {
    used: false,
    configured: Boolean(getGeminiApiKey()),
    model: GEMINI_MODEL,
    error: null,
  };
  const deepseekStatus: ProviderRunStatus = {
    used: false,
    configured: Boolean(getDeepSeekApiKey()),
    model: DEEPSEEK_PRIMARY_MODEL,
    error: null,
  };

  const moverMap = new Map<string, StreamMover>();
  for (const m of (input.movers || []).slice(0, 15)) {
    if (m?.id) moverMap.set(m.id, m);
  }

  const [askBoard, askProps] = await Promise.all([
    buildArbBoard({
      domain: input.event?.domain || 'all',
      includeMiddles: false,
    }).catch(() => null),
    fetchPlayerPropsBoard({
      domain: input.event?.domain && input.event.domain !== 'all' ? input.event.domain : 'nfl',
    }).catch(() => null),
  ]);

  const activeMarketType =
    input.scope === 'event' && input.event
      ? normalizeMarketType(input.marketType || input.event.selected_pick?.market_type || input.event.prediction.market)
      : null;
  const activeEventPack = input.event
    ? packForSport(input.event.sport || input.event.domain || input.event.league)
    : null;
  const eventHomeLow = (input.event?.home?.name || '').toLowerCase();
  const eventAwayLow = (input.event?.away?.name || '').toLowerCase();

  // Strictly scope single-event follow-ups to the target event & active market (never dump full-slate data)
  const scopedEventInjuries =
    input.scope === 'event' && input.event
      ? (askProps?.officialInjuries || []).filter((inj) => {
          const t = inj.team.toLowerCase();
          return (eventHomeLow && eventHomeLow.includes(t)) || (eventAwayLow && eventAwayLow.includes(t));
        })
      : [];
  const scopedEventValueBets =
    input.scope === 'event' && input.event
      ? (askBoard?.valueBets || []).filter((vb) => {
          const evLow = vb.eventName.toLowerCase();
          const sameEvent =
            (eventHomeLow && evLow.includes(eventHomeLow)) || (eventAwayLow && evLow.includes(eventAwayLow));
          const sameMarket = !activeMarketType || normalizeMarketType(vb.market) === activeMarketType;
          return sameEvent && sameMarket;
        })
      : [];

  const askRlRegistry = getReadOnlyPolicyRegistry('ALL');
  const askEventRlSignal =
    input.scope === 'event' && input.event
      ? evaluateAuditedRowWithRlPolicy({
          item: input.event,
          audit: auditPredictionItem(input.event),
        })
      : null;

  const contextPayload =
    input.scope === 'event' && input.event
      ? {
          scope: 'single_event',
          activeMarketType,
          scoringUnit: activeEventPack?.scoringUnit || 'pts',
          event: compactEventForPrompt(input.event, moverMap.get(input.event.id), activeMarketType),
          multiProviderValueBets: scopedEventValueBets.slice(0, 4),
          officialInjuries: scopedEventInjuries.slice(0, 6),
          ...(askEventRlSignal && askEventRlSignal.deploymentStatus === 'DEPLOYED'
            ? {
                rlPolicySignal: {
                  agentId: askEventRlSignal.agentId,
                  action: askEventRlSignal.action,
                  stakeTier: askEventRlSignal.stakeTier,
                  deskAgreement: askEventRlSignal.deskAgreement,
                  verdictStatus: askEventRlSignal.verdictStatus,
                  guardrailVeto: askEventRlSignal.guardrailVeto,
                  wilcoxonPValue: askEventRlSignal.wilcoxonPValue,
                  provenanceHashPrefix: askEventRlSignal.provenanceHash?.slice(0, 12) ?? null,
                  rationale: askEventRlSignal.rationale,
                },
              }
            : {}),
        }
      : {
          scope: 'live_slate',
          events: (input.items || []).slice(0, 18).map((it) => compactEventForPrompt(it, moverMap.get(it.id))),
          movers: (input.movers || []).slice(0, 12),
          multiProviderValueBets: (askBoard?.valueBets || []).slice(0, 6),
          officialInjuries: (askProps?.officialInjuries || []).slice(0, 8),
          ...(askRlRegistry.deployedCount > 0
            ? {
                deployedRlPolicies: askRlRegistry.policies
                  .filter((p) => p.status === 'DEPLOYED')
                  .map((p) => ({
                    sport: p.sport,
                    agentId: p.agentId,
                    wilcoxonPValue: p.wilcoxonPValue,
                    provenanceHashPrefix: p.provenanceHash?.slice(0, 12) ?? null,
                  })),
              }
            : {}),
        };

  const askIsolationGuard =
    activeMarketType
      ? `LOCKED MARKET SCOPE: Answer strictly for the "${activeMarketType}" market of "${input.event?.name}". Never mix moneyline win probabilities into totals/spreads or cite unrelated games.` +
        (activeEventPack
          ? ` SPORT PROTOCOL (${activeEventPack.sport.toUpperCase()}): ${activeEventPack.analyticalFraming.join(' ')}`
          : '')
      : 'Never mix metrics across markets (moneyline vs spread vs total) or compute freehand EV/Kelly arithmetic.';

  let groundingSources: GroundingSource[] = [];
  let geminiText: string | null = null;
  let geminiParsed: Record<string, unknown> | null = null;

  if (mode === 'dual' || mode === 'gemini') {
    if (!geminiStatus.configured) {
      geminiStatus.error = 'GEMINI_API_KEY is not configured in Settings > Secrets.';
    } else {
      try {
        const gPrompt =
          mode === 'gemini'
            ? `Current UTC time: ${nowIso}.
LIVE DATA CONTEXT:
${JSON.stringify(contextPayload)}

USER QUESTION: ${question}

Use Google Search grounding where recent news, injuries, lineups, or world developments improve accuracy.
Return ONLY valid JSON:
{
  "answer": "clear, sharp, quantitative and context-grounded answer (2-4 concise paragraphs or bullets in plain prose)",
  "keyTakeaways": ["concise bullet 1", "concise bullet 2", "concise bullet 3"],
  "referencedEventIds": ["exact event ids referenced from context"]
}`
            : `Current UTC time: ${nowIso}.
LIVE DATA CONTEXT:
${JSON.stringify(contextPayload)}

USER QUESTION: ${question}

Search the live web for any fresh breaking facts, injury confirmations, weather shifts, or market news directly relevant to answering this question. Provide concise, factual real-time notes.`;

        const gRes = await callGeminiGrounded({
          systemInstruction:
            `You are a live sports & prediction-markets analyst. Be factual, concise, and cite real-time web context when relevant. ${askIsolationGuard}`,
          prompt: gPrompt,
          thinkingLevel: ThinkingLevel.LOW,
          useSearch: true,
        });

        geminiStatus.used = true;
        geminiStatus.latencyMs = gRes.latencyMs;
        groundingSources = gRes.sources;
        geminiText = gRes.text;
        geminiParsed = mode === 'gemini' ? extractJsonObject(gRes.text) : null;
      } catch (err) {
        geminiStatus.error = formatErrorMessage(err, 'Gemini');
      }
    }
  }

  let deepseekParsed: Record<string, unknown> | null = null;
  let deepseekReasoning: string | null = null;
  let deepseekRawText: string | null = null;

  if (mode === 'dual' || mode === 'deepseek') {
    if (!deepseekStatus.configured) {
      deepseekStatus.error = 'DEEPSEEK_API_KEY is not configured in Settings > Secrets.';
    } else {
      try {
        const dsRes = await callDeepSeek({
          systemPrompt:
            `You are the Signal Wire Quantitative Desk Analyst. Answer the user directly by echoing exact deterministic probabilities, edges, EV, Kelly sizing, signal conflicts, and live stream movers from LIVE DATA CONTEXT. Never fabricate metrics or compute freehand odds/EV arithmetic. ${askIsolationGuard} Output strictly valid JSON.`,
          userPrompt: `Current UTC time: ${nowIso}.
LIVE DATA CONTEXT:
${JSON.stringify(contextPayload)}

${geminiText ? `GEMINI REAL-TIME WEB RESEARCH:\n${geminiText.slice(0, 2200)}` : ''}

USER QUESTION: ${question}

Return ONLY valid JSON:
{
  "answer": "direct, disciplined analytical response combining quantitative edge analysis with live context",
  "keyTakeaways": ["actionable takeaway 1", "actionable takeaway 2", "actionable takeaway 3"],
  "referencedEventIds": ["exact event ids referenced from context"]
}`,
          preferReasoner: true,
          jsonMode: true,
          timeoutMs: 55_000,
        });

        deepseekStatus.used = true;
        deepseekStatus.model = dsRes.modelUsed;
        deepseekStatus.latencyMs = dsRes.latencyMs;
        deepseekReasoning = dsRes.reasoning;
        deepseekRawText = dsRes.content;
        deepseekParsed = extractJsonObject(dsRes.content);
      } catch (err) {
        deepseekStatus.error = formatErrorMessage(err, 'DeepSeek');
      }
    }
  }

  const anySucceeded = geminiStatus.used || deepseekStatus.used;
  if (!anySucceeded) {
    return {
      ok: false,
      generatedAt: nowIso,
      mode,
      answer: '',
      keyTakeaways: [],
      referencedEventIds: [],
      groundingSources: [],
      deepseekReasoning: null,
      providers: { gemini: geminiStatus, deepseek: deepseekStatus },
      error: [geminiStatus.error, deepseekStatus.error].filter(Boolean).join(' | '),
    };
  }

  const primary = deepseekParsed || geminiParsed;
  const answer =
    clampString(primary?.answer, 2400) ||
    (deepseekRawText && !deepseekParsed ? deepseekRawText.slice(0, 2200) : '') ||
    (geminiText ? geminiText.slice(0, 2200) : '');

  const keyTakeaways = Array.isArray(primary?.keyTakeaways)
    ? primary.keyTakeaways
        .slice(0, 5)
        .map((t) => clampString(t, 220))
        .filter(Boolean)
    : [];

  const referencedEventIds = Array.isArray(primary?.referencedEventIds)
    ? primary.referencedEventIds
        .slice(0, 8)
        .map((id) => clampString(id, 120))
        .filter(Boolean)
    : [];

  return {
    ok: true,
    generatedAt: nowIso,
    mode,
    answer,
    keyTakeaways,
    referencedEventIds,
    groundingSources,
    deepseekReasoning,
    providers: {
      gemini: geminiStatus,
      deepseek: deepseekStatus,
    },
  };
}
