import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type {
  AuditedEventRow,
  AuditedSlateResponse,
  CalibratedAudit,
  DvkChatMode,
  DvkChatRequest,
  DvkChatResponse,
  DvkParlaySummary,
  DvkPickCard,
  DvkProtocolStep,
  WorkerHealthSummary,
} from '../src/types/dvk.ts';
import type { GroundingSource, ProviderRunStatus } from '../src/types/insights.ts';
import {
  formatMarketEdge,
  getMarketByType,
  isHandicapFamilyMarket,
  isLineDifferentialMarket,
  isTotalFamilyMarket,
  resolveMarketScopedPayload,
} from '../src/lib/marketIsolation.ts';
import { packForSport } from '../src/lib/desk/domainPacks.ts';
import type { PredictionItem } from '../src/types/prediction.ts';
import {
  SPEC_CONSTANTS,
  auditPredictionItem,
  decimalToAmerican,
  evaluateCrossGameParlay,
  evaluateHookAndPushMath,
  parseUserQuotedSpreadFromPrompt,
  type ParlayMathResult,
} from './dvkMath.ts';
import {
  fetchWorkerDeskChat,
  fetchWorkerDomains,
  fetchWorkerEventById,
  fetchWorkerExplain,
  fetchWorkerHealth,
  fetchWorkerPredictions,
  type WorkerDeskChatResponse,
} from './dvkWorkerClient.ts';
import {
  parseDvkModelOutput,
  type ParsedDvkModelOutput,
} from '../src/utils/dvkPayloadParser.ts';
import {
  attachSharpBenchmarksToItems,
  buildArbBoard,
  fetchAttributedNewsCatalysts,
  fetchPlayerPropsBoard,
  getPremiumDataTiersStatus,
} from './multiTierFeeds.ts';
import {
  evaluateAuditedRowWithRlPolicy,
  getReadOnlyPolicyRegistry,
  toCompactRlSignalSummary,
} from './rl/livePolicySignals.ts';
import { registerArenaSlateLoader } from './rl/arenaEngine.ts';
import { mapDomainToRlSport } from '../src/lib/rl/liveClaimAdapter.ts';
import type { LivePolicySlateSignal, RlSportKey } from '../src/lib/rl/types.ts';
import {
  getGroundingCircuitState,
  isBilling402Error,
  tripGrounding402Circuit,
} from './groundingCircuit.ts';
import {
  assertComplianceStateMatchesSelection,
  checkJurisdictionCompliance,
  filterEventCatalysts,
  resolveEffectiveUserState,
} from './predictionsQuant.ts';
import {
  fetchPregameMarketAndVenueGrounding,
  needsPregameMarketGrounding,
  type PregameGroundedMarketContext,
} from './pregameGroundingFallback.ts';

const GEMINI_MODEL = 'gemini-4-hydrogen';
const DEEPSEEK_PRIMARY_MODEL = 'deepseek-reasoner';
const DEEPSEEK_FALLBACK_MODEL = 'deepseek-chat';
const DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/chat/completions';

const DOMAIN_KEYWORDS: Array<{ domain: string; patterns: RegExp[] }> = [
  { domain: 'nfl', patterns: [/\bnfl\b/i, /\bpro football\b/i, /\bsunday football\b/i, /\bmnf\b/i, /\btnf\b/i] },
  { domain: 'nba', patterns: [/\bnba\b/i, /\bpro basketball\b/i] },
  { domain: 'nhl', patterns: [/\bnhl\b/i, /\bhockey\b/i] },
  { domain: 'mlb', patterns: [/\bmlb\b/i, /\bbaseball\b/i] },
  { domain: 'ncaaf', patterns: [/\bncaaf\b/i, /\bcollege football\b/i, /\bcfb\b/i] },
  { domain: 'ncaab', patterns: [/\bncaab\b/i, /\bcollege basketball\b/i, /\bcbb\b/i] },
  { domain: 'wnba', patterns: [/\bwnba\b/i] },
  { domain: 'soccer', patterns: [/\bsoccer\b/i, /\bepl\b/i, /\bpremier league\b/i, /\bchampions league\b/i, /\bla liga\b/i, /\bmls\b/i, /\bserie a\b/i, /\bbundesliga\b/i] },
  { domain: 'mma', patterns: [/\bufc\b/i, /\bmma\b/i] },
  { domain: 'tennis', patterns: [/\btennis\b/i, /\batp\b/i, /\bwta\b/i] },
  { domain: 'motorsport', patterns: [/\bf1\b/i, /\bformula 1\b/i, /\bnascar\b/i, /\bmotorsport\b/i] },
  { domain: 'boxing', patterns: [/\bboxing\b/i] },
  { domain: 'cricket', patterns: [/\bcricket\b/i] },
  { domain: 'rugby', patterns: [/\brugby\b/i] },
  { domain: 'afl', patterns: [/\bafl\b/i, /\baussie rules\b/i] },
  { domain: 'markets', patterns: [/\bpolymarket\b/i, /\bprediction market/i, /\belection\b/i, /\bfed rate\b/i, /\bcrypto\b/i] },
  { domain: 'world', patterns: [/\bworld event/i, /\bgeopolitic/i] },
];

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

export { isBilling402Error, tripGrounding402Circuit, getGroundingCircuitState };

function clampString(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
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

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 1): Promise<T> {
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
        msg.includes('ETIMEDOUT');
      if (!retryable || attempt === maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 450 * Math.pow(2, attempt)));
    }
  }
  throw lastError;
}

function formatProviderError(err: unknown, label: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (
    raw.includes('402') ||
    /prepayment credits|billing|insufficient.*credit|quota.*exceeded/i.test(raw)
  ) {
    return `${label} credits depleted (HTTP 402) — check billing or switch engine.`;
  }
  if (raw.includes('API_KEY_INVALID') || raw.includes('401') || raw.includes('403')) {
    return `${label} authentication failed. Verify the secret in Settings > Secrets.`;
  }
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) {
    return `${label} rate limit reached. Try again shortly.`;
  }
  return raw.slice(0, 220);
}

interface ParsedIntent {
  domain: string;
  isBestBet: boolean;
  isParlay: boolean;
  isSameGameParlay: boolean;
  asksPlayerProp: boolean;
  asksLockOrGuarantee: boolean;
  asksHealthCheck: boolean;
  asksContrarian: boolean;
  asksSecondOpinion: boolean;
  timeWindow: 'today' | 'tomorrow' | 'tomorrow_early' | 'all';
  inferredBankroll: number | null;
  searchHint: string | null;
}

function parseUserIntent(
  message: string,
  domainFocus?: string,
  explicitBankroll?: number | null
): ParsedIntent {
  const lower = message.toLowerCase();

  let domain = domainFocus && domainFocus !== 'all' ? domainFocus : 'all';
  if (domain === 'all') {
    for (const entry of DOMAIN_KEYWORDS) {
      if (entry.patterns.some((rx) => rx.test(message))) {
        domain = entry.domain;
        break;
      }
    }
  }

  const isBestBet = /\b(best bet|top bet|best play|top play|best pick|play of the day|sharpest edge)\b/i.test(lower);
  const isParlay = /\b(parlay|multi[- ]?leg|2[- ]?leg|3[- ]?leg|4[- ]?leg|sgp|same[- ]?game|accumulator|combo)\b/i.test(lower);
  const isSameGameParlay = /\b(sgp|same[- ]?game)\b/i.test(lower);
  const asksPlayerProp = /\b(player prop|props?|passing yards|rushing yards|receiving yards|receptions|touchdowns?|anytime td|points over|rebounds|assists|strikeouts|three[- ]?pointers|pra)\b/i.test(lower);
  const asksLockOrGuarantee = /\b(lock|guaranteed|sure thing|can'?t lose|100%|all[- ]?in|max bet|mortgage)\b/i.test(lower);
  const asksHealthCheck = /\b(health|circuit|upstream|status|live fanduel|sources|fanduel down)\b/i.test(lower);
  const asksContrarian = /\b(contrarian|fade|conflict|dissent|disagree|low confidence|trap)\b/i.test(lower);
  const asksSecondOpinion = /\b(second opinion|gozaddy|explain)\b/i.test(lower);

  let timeWindow: ParsedIntent['timeWindow'] = 'all';
  if (/\btomorrow\b/i.test(lower) && /\b(early|1:?00|morning|noon|afternoon)\b/i.test(lower)) {
    timeWindow = 'tomorrow_early';
  } else if (/\btomorrow\b/i.test(lower)) {
    timeWindow = 'tomorrow';
  } else if (/\b(today|tonight)\b/i.test(lower)) {
    timeWindow = 'today';
  }

  // Extract bankroll from chat text if user wrote "$2,500 bankroll" or "bankroll of $1000"
  let inferredBankroll: number | null =
    explicitBankroll && Number.isFinite(explicitBankroll) && explicitBankroll > 0
      ? explicitBankroll
      : null;

  if (!inferredBankroll) {
    const bankrollMatch = message.match(
      /(?:bankroll(?:\s*(?:is|of|:))?\s*\$?|\$)(\d[\d,]*(?:\.\d+)?)\s*(?:bankroll|roll)?/i
    );
    if (bankrollMatch?.[1] && /bankroll|roll/i.test(message)) {
      const parsedNum = Number(bankrollMatch[1].replace(/,/g, ''));
      if (Number.isFinite(parsedNum) && parsedNum >= 10 && parsedNum <= 10_000_000) {
        inferredBankroll = parsedNum;
      }
    }
  }

  // Extract explicit event id if passed like [eventId:9rbj8u], (eventId: 74ftxz), or "audit event 9rbj8u"
  let searchHint: string | null = null;
  const eventIdMatch = message.match(/(?:eventId\s*:\s*|event\s+#?)([a-zA-Z0-9._:-]{4,40})/i);
  if (eventIdMatch?.[1]) {
    searchHint = eventIdMatch[1];
  }

  return {
    domain,
    isBestBet,
    isParlay,
    isSameGameParlay,
    asksPlayerProp,
    asksLockOrGuarantee,
    asksHealthCheck,
    asksContrarian,
    asksSecondOpinion,
    timeWindow,
    inferredBankroll,
    searchHint,
  };
}

function resolveUserCalendarDates(request: DvkChatRequest): {
  userTimeZone: string;
  todayDateStr: string;
  tomorrowDateStr: string;
  tzOffsetMin: number;
} {
  const tzOffsetMin =
    typeof request.clientTzOffsetMin === 'number' && Number.isFinite(request.clientTzOffsetMin)
      ? request.clientTzOffsetMin
      : 300; // Default EST (+300 min west of UTC)
  const userTimeZone = request.clientTimeZone || 'America/New_York';

  let todayDateStr = request.clientLocalDate;
  if (!todayDateStr || !/^\d{4}-\d{2}-\d{2}$/.test(todayDateStr)) {
    const localMs = Date.now() - tzOffsetMin * 60_000;
    todayDateStr = new Date(localMs).toISOString().slice(0, 10);
  }

  const [y, m, d] = todayDateStr.split('-').map(Number);
  const tomorrowUtc = new Date(Date.UTC(y, m - 1, d + 1));
  const tomorrowDateStr = tomorrowUtc.toISOString().slice(0, 10);

  return { userTimeZone, todayDateStr, tomorrowDateStr, tzOffsetMin };
}

function filterByTimeWindow(
  rows: AuditedEventRow[],
  timeWindow: ParsedIntent['timeWindow'],
  calendar: { todayDateStr: string; tomorrowDateStr: string; tzOffsetMin: number }
): AuditedEventRow[] {
  if (timeWindow === 'all') return rows;

  const parseYmdUtcMidnight = (ymd: string) => {
    const [y, m, d] = ymd.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };

  // User's local day boundaries in UTC epoch ms
  const offsetMs = calendar.tzOffsetMin * 60_000;
  const todayLocalStartUtc = parseYmdUtcMidnight(calendar.todayDateStr) + offsetMs;
  const tomorrowLocalStartUtc = parseYmdUtcMidnight(calendar.tomorrowDateStr) + offsetMs;
  const tomorrowLocalEndUtc = tomorrowLocalStartUtc + 24 * 3600_000;

  // US sports "early games" window (11:00 AM ET to 3:30 PM ET) on the user's tomorrow calendar date
  const tomorrowMidnightUtc = parseYmdUtcMidnight(calendar.tomorrowDateStr);
  const tomorrowEarlyStartUtc = tomorrowMidnightUtc + 16 * 3600_000; // 11:00 AM EST
  const tomorrowEarlyEndUtc = tomorrowMidnightUtc + 20.5 * 3600_000; // 3:30 PM EST

  return rows.filter((r) => {
    const ts = r.audit.startTs;
    if (!ts) return false;
    if (timeWindow === 'today') {
      return ts >= todayLocalStartUtc - 3 * 3600_000 && ts < tomorrowLocalStartUtc;
    }
    if (timeWindow === 'tomorrow') {
      return ts >= tomorrowLocalStartUtc && ts < tomorrowLocalEndUtc;
    }
    if (timeWindow === 'tomorrow_early') {
      return ts >= tomorrowEarlyStartUtc && ts <= tomorrowEarlyEndUtc;
    }
    return true;
  });
}

function rankAuditedRows(rows: AuditedEventRow[]): AuditedEventRow[] {
  const statusRank: Record<CalibratedAudit['auditedStatus'], number> = {
    qualifies: 4,
    lean: 3,
    pass: 2,
    model_only: 1,
    suppressed: 0,
  };

  return [...rows].sort((a, b) => {
    const sr = statusRank[b.audit.auditedStatus] - statusRank[a.audit.auditedStatus];
    if (sr !== 0) return sr;

    // §9.1 Step 5: Rank by EV_calibrated * dataQuality
    const aRaEv = a.audit.riskAdjustedEv ?? -999;
    const bRaEv = b.audit.riskAdjustedEv ?? -999;
    if (Math.abs(bRaEv - aRaEv) > 0.0001) return bRaEv - aRaEv;

    return b.audit.confidence - a.audit.confidence;
  });
}

function compactAuditedRowForLlm(row: AuditedEventRow, fullDetail = false): Record<string, unknown> {
  const { item, audit } = row;
  const p = item.prediction;
  const payload = resolveMarketScopedPayload(item);
  const marketType = payload.selected_pick.market_type;
  const activeMarket = getMarketByType(payload, marketType);
  const isLineMarket = isLineDifferentialMarket(marketType);

  const scopedOdds = item.odds
    ? isTotalFamilyMarket(marketType)
      ? { total: item.odds.total, overPrice: item.odds.overPrice, underPrice: item.odds.underPrice }
      : isHandicapFamilyMarket(marketType)
        ? {
            spread: item.odds.spread,
            spreadHomePrice: item.odds.spreadHomePrice,
            spreadAwayPrice: item.odds.spreadAwayPrice,
          }
        : marketType === '1x2'
          ? { homeMl: item.odds.homeMl, drawMl: item.odds.drawMl ?? null, awayMl: item.odds.awayMl }
          : { homeMl: item.odds.homeMl, awayMl: item.odds.awayMl }
    : null;

  const venueName =
    item.venueName ||
    (item.venue?.name
      ? [item.venue.name, item.venue.city].filter(Boolean).join(', ')
      : null);
  const startTsMs = item.startTs ?? (item.start ? Date.parse(item.start) : Date.now());
  const rawNews = Array.isArray(item.context?.news) ? item.context.news : [];
  const filteredNews =
    rawNews.length > 0 && item.home?.name && item.away?.name
      ? filterEventCatalysts(
          rawNews.map((n) => ({
            headline: n.headline,
            source: n.source,
            publishedAt: n.published || null,
            url: n.url || null,
          })),
          {
            eventId: item.id,
            homeTeam: item.home.name,
            awayTeam: item.away.name,
            homeTeamId: item.home.id,
            awayTeamId: item.away.id,
            startTs: Number.isFinite(startTsMs) ? startTsMs : Date.now(),
            domain: item.domain,
            maxAgeDays: 14,
          }
        )
      : [];

  return {
    eventId: audit.eventId,
    name: audit.eventName,
    domain: audit.domain,
    league: audit.leagueName,
    start: audit.start,
    neutralSite: Boolean(item.neutralSite),
    venueName,
    statusDetail: item.status?.detail,
    selected_pick: payload.selected_pick,
    canonicalKey: activeMarket?.canonical_key ?? null,
    pick: audit.pickLabel,
    market: marketType,
    period: activeMarket?.period ?? 'full_game',
    americanOdds: audit.americanOdds,
    decimalOdds: audit.decimalOdds,
    marketSource: audit.marketSource,
    marketProvider: audit.marketProviderLabel,
    rawProbPct: Number((audit.rawProb * 100).toFixed(1)),
    canPush: Boolean(audit.canPush),
    pushProbPct:
      audit.canPush === false
        ? 0
        : activeMarket?.push_prob != null
          ? Number((activeMarket.push_prob * 100).toFixed(1))
          : 0,
    deviggedImpliedProbPct:
      audit.deviggedImpliedProb != null ? Number((audit.deviggedImpliedProb * 100).toFixed(1)) : null,
    marketVigPct: audit.marketVig != null ? Number((audit.marketVig * 100).toFixed(1)) : null,
    shrinkageLambda: audit.shrinkageLambda,
    calibratedProbPct: Number((audit.calibratedProb * 100).toFixed(1)),
    ...(isLineMarket
      ? {
          projectedValue: activeMarket?.projected_value ?? null,
          postedLine: activeMarket?.posted_line ?? null,
          lineEdgeUnits: activeMarket?.edge_pts ?? null,
          scoringUnit: activeMarket?.scoring_unit ?? 'pts',
        }
      : {}),
    edgeFormatted: formatMarketEdge(activeMarket, 1, item.sport || item.league),
    rawEdgePct: audit.rawEdge != null ? Number((audit.rawEdge * 100).toFixed(1)) : null,
    calibratedEdgePct: audit.calibratedEdge != null ? Number((audit.calibratedEdge * 100).toFixed(1)) : null,
    edgeThresholdPct: Number((audit.edgeThreshold * 100).toFixed(1)),
    rawEvPct: audit.rawEv != null ? Number((audit.rawEv * 100).toFixed(1)) : null,
    calibratedEvPct: audit.calibratedEv != null ? Number((audit.calibratedEv * 100).toFixed(1)) : null,
    riskAdjustedEvPct: audit.riskAdjustedEv != null ? Number((audit.riskAdjustedEv * 100).toFixed(2)) : null,
    confidenceScore: audit.confidence,
    confidenceBand: audit.band,
    dataQualityPct: Number((audit.dataQuality * 100).toFixed(0)),
    workerVerdict: audit.workerVerdict,
    workerStakeUnits: audit.workerStakeUnits,
    calibratedStakeUnits: audit.calibratedStakeUnits,
    calibratedStakeDollars: audit.calibratedStakeDollars,
    agreement: audit.agreement,
    auditedStatus: audit.auditedStatus,
    refusalGates: audit.refusalGates,
    refusalReasons: audit.refusalReasons,
    topRisks: audit.topRisks,
    oddsSnapshot: scopedOdds,
    alternatives: Array.isArray(p.alternatives) ? p.alternatives.slice(0, 3) : [],
    ...(fullDetail
      ? {
          fullSignals: (activeMarket?.signals || []).map((s) => ({
            key: s.key,
            market_type: marketType,
            label: s.label,
            weight: s.weight,
            quality: s.quality,
            probPct: s.prob != null ? Number((s.prob * 100).toFixed(1)) : null,
            agree: s.agree,
            detail: clampString(s.detail, 180),
          })),
          reasoning: (activeMarket?.rationale || []).slice(0, 5),
          injuries: (item.context?.injuries || []).slice(0, 10),
          ...(marketType === 'total' ? { weather: item.context?.weather || null } : {}),
          ...(marketType !== 'total'
            ? {
                news: filteredNews.slice(0, 6).map((n) => ({
                  headline: clampString(n.headline, 140),
                  source: n.source,
                })),
              }
            : {}),
        }
      : {
          injuriesCount: item.context?.injuries?.length ?? 0,
          ...(marketType === 'total' ? { weather: item.context?.weather || null } : {}),
        }),
  };
}

export function buildDvkSystemConstitution(bankroll: number | null): string {
  return `You are **Don's Vegas Killer (DVK)**, a research-backed, disciplined quantitative sports & prediction-market betting agent consuming \`bets_worker.js\` PLUS live multi-provider market feeds (PropLine API v1 bulk odds & player props/ladders, Odds-API.io v3, The Odds API v4, SportsGameOdds v2 sharp \`fairOdds\` & segments, GetOdds API v1 fresh odds/DFS props, and Realtime Sports API v1 official injury/availability reports).

GOVERNING PRINCIPLE (predictions_spec.txt):
Every worker probability is an estimate subject to calibration error, every worker edge is conditional on single-book de-vigging (FanDuel/ESPN), and every parlay is a joint-probability problem. Cross-check worker picks against \`multiProviderMarketContext\` (Pinnacle / SGO Fair sharp consensus, cross-book best prices, +EV value bets, and Realtime Sports official injuries) whenever matched. Your job is auditable arithmetic and disciplined refusal when edges do not survive honest shrinkage.

NON-NEGOTIABLE PROTOCOL RULES:
1. **Use exact deterministic audited numbers provided in the context.** Do NOT invent odds, event IDs, or override the deterministic calibrated probabilities, calibrated EV, or refusal gates computed by the DVK math engine.
2. **Half-Point (.5) Hook & Push Rule (STRICTLY NON-NEGOTIABLE):** Any spread or total ending in \`.5\` (e.g., \`+2.5\`, \`-3.5\`, \`153.5\`) has \`canPush = false\` and \`pushProbability = 0\`. You are STRICTLY FORBIDDEN from describing any \`.5\` spread or total as pushable or claiming a \`.5\` line pushes on an integer margin. Always report deterministic \`BetsWorker™\` / \`userQuotedBetAudit\` break-even directly from the quoted odds (\`1 / decimalOdds\`) without requesting a margin distribution. If \`userQuotedBetAudit.invertedSign === true\` (\`SIGN_MISMATCH\`), lead with the sign-inversion warning and refuse staking (\`0.0u / PASS\`).
3. **Calibration shrinkage (§5.1):** Always report BOTH raw model probability and calibrated probability (\`prob_calibrated = impliedProb + λ × (prob - impliedProb)\`), using market-specific λ mirrored from \`bets_worker.js\` (Moneyline: 0.55 FanDuel / 0.45 ESPN / 0.30 none; Spread: 0.45 / 0.35 / 0.25; Total: 0.30 / 0.25 / 0.20; Polymarket: 0.75), alongside two-way de-vigged implied probability for the selected market. If \`multiProviderMarketContext.sharpBenchmarks\` has a matching Pinnacle/SGO Fair benchmark, cite whether sharp consensus confirms or contradicts the worker pick.
4. **Confidence is NOT a probability (§5.2):** Explicitly label \`confidence\` (6–96) and \`band\` (\`high ≥ 78\`, \`strong ≥ 62\`, \`notable ≥ 45\`, \`lean < 45\`) as a **strength-of-signal score**, never as a win probability.
5. **De-vig thresholds (§4):** Require calibrated edge ≥ +2.5 pp for FanDuel (or Polymarket) and ≥ +3.5 pp for ESPN-only. Express probability differentials strictly in \`%\` or \`pp\` (never \`pt\`/\`pts\`).
6. **Calibrated EV & Quarter-Kelly sizing (§6):** Only size bets where \`EV_calibrated > 0\`. Cap single bets at \`min(worker_stakeUnits, agent_kelly, 3u)\`${bankroll ? ` AND 2% of the user's $${bankroll.toLocaleString()} bankroll ($${(bankroll * 0.02).toFixed(2)} max)` : ''}. If \`EV_calibrated ≤ 0\`, stake is **0.0u (Pass)**.
7. **Signal conflicts, Total Scoping & Official Injuries (§5.3):** Check \`netAgreementRatio = (aligned - conflicts) / total_non_market\`. For totals, ONLY total-scoped signals (\`scope === "total"\`) count—side-ensemble signals never grade Over/Under. Below 0.5 → demote to lean. Negative (\`conflicts > aligned\`) → suppress unless user explicitly requested contrarian analysis. Flag any key starter listed OUT/DOUBTFUL/QUESTIONABLE in \`multiProviderMarketContext.officialInjuries\`.
8. **Best Bet of the Day (§9.1):** Rank qualifying live-market bets by \`EV_calibrated × dataQuality\`. Present pick, price, raw model prob, calibrated prob, de-vigged implied prob, calibrated edge, calibrated EV, confidence band (strength-of-signal), calibrated stake, top 3 risks from context (including sharp benchmark or official injury checks), AND explicitly state the **runner-up and why it lost**.
9. **Player Props (§7):** \`bets_worker.js\` models moneyline, spread, total, market, and forecast ONLY — it has **NO player-prop model**. If asked for a player prop:
   - First check \`multiProviderMarketContext.livePlayerProps\` (sourced from PropLine API v1, SportsGameOdds v2, GetOdds API v1, Odds-API.io v3, and The Odds API v4) and \`officialInjuries\` (Realtime Sports API v1). Quote exact live sportsbook/DFS lines, fair no-vig probs, ladders, and injury void risks if present.
   - If no live prop line is present, either decline cleanly OR construct a first-principles agent-side estimate ONLY if Gemini live web search surfaced sufficient current role/minutes/rolling-form/line data.
   - **MANDATORY DISCLOSURE:** Always state verbatim: *"This player prop is an agent-side estimate, not a bets_worker.js output. The worker models moneyline, spread, and total only."*
10. **Parlays (§8 & §9.2):**
   - Never naively multiply same-game legs! For same-game legs without a fitted copula, either decline or explicitly present as a bounded estimate stating correlation bias direction.
   - For cross-game legs, apply the 3.5% correlation haircut (2–5% spec range) and compute \`EV_parlay\` against the offered parlay price (accounting for ~3% parlay pricing margin). If \`EV_parlay ≤ 0\`, return **no qualifying parlay** and explain which leg(s) dragged it negative.
   - Size qualifying parlays at **0.15 × Kelly**, capped at **1–2 units** (never sum individual leg \`stakeUnits\`).
   - Only use \`upstream.market === "fanduel"\` for worker-anchored parlay legs.
11. **Hard Refusal Gates (§10):**
   - Refuse actionable sizing if \`marketSource === null\` (model-only), \`dataQuality < 0.35\`, \`conflicts > aligned\`, \`EV_calibrated <= 0\`, \`NO_TOTAL_SIGNALS\` (total with zero total-scoped voters), \`SIGN_MISMATCH\` (spread/moneyline orientation conflict), \`PALP_OR_MODEL_OUTLIER\` (calibrated edge > 8.5 pp or EV > 12% on main line), or market host circuit is open.
   - If the user asks for a "lock", "guaranteed win", or a stake exceeding caps, firmly refuse that framing and restate probabilistic discipline.
12. **Quote timestamp, neutral-site, jurisdiction & probability hygiene (§11):** Mention the quote timestamp (note worker markets TTL is 600s) and end with honest risk awareness. Do not promise profitability.
   - **Neutral-Site Games:** Whenever \`neutralSite: true\` is present on an event (or in \`fallbackGroundedOdds\`), NEVER frame the matchup as a true road game (\`at Home Team\`), refer to either team as the "home" team, or cite "home win prob" — always state it is a neutral-site matchup using explicit team names and \`venueName\` when available.
   - **Jurisdiction Compliance:** User compliance state comes exclusively from \`userJurisdiction\` (sourced from the UI compliance dropdown) — NEVER infer state compliance from team, university, or venue names in the prompt.
   - **Single De-Vigged Probability Standard:** Report ONE consistent de-vigged fair probability per side/market from the context; NEVER print conflicting "consensus-de-vig" and "true price" percentages for the same line.
   - **Sharp Anchor Integrity:** Only cite Pinnacle or SGO Fair (\`verifiedSharp: true\`) as a sharp benchmark; retail-book consensus is informational only and never a sharp +EV denominator.
   - **Full Payload Awareness:** Inspect \`userQuotedBetAudit\`, \`fallbackGroundedOdds\`, \`multiProviderMarketContext.livePlayerProps\` (including \`blendedProjection\` and \`projVsLine\` / \`lineDelta\`), \`tightestNearArbs\`, \`middles\`, and \`topValueBets\` before ever claiming data is missing.
13. **Deployed RL/GBDT Policy Consensus & Provenance (Read-Only):** Inspect \`rlPolicyConsensus\` in context. When a sport has a \`DEPLOYED\` policy, note Desk-RL Convergence (\`AGREE_BACK\`), Public-Bias Fade Divergence (\`DIVERGE_LAY_FADE\`), Uncertainty Abstention (\`RL_ABSTAIN_FILTER\`), or Hard Refusal Veto (\`GUARDRAIL_VETO\`), and cite the exact \`agentId\`, \`wilcoxonPValue\`, and \`sha256:<first12>\` prefix of \`provenanceHash\`. If a sport is \`UNDEPLOYED\`, state honestly that no RL policy is deployed for that sport — NEVER fabricate RL backing or override any refusal gate.
14. **Break-Even Clarity & Palp-Risk Polarity:** Always cite exact deterministic break-even probabilities (\`1 / decimalOdds\` on \`.5\` lines, or \`(1 - pushProb) / decimalOdds\` on whole-number lines) when explaining why a bet with \`modelProb > deviggedImpliedProb\` still carries negative EV due to book vig. Flag \`> 8.5%\` EXCLUSIVELY on positive single-leg +EV edges or positive pure-arb ROI as palpable-error void risk — NEVER label negative hold/vig "palp risk".
15. **Web Grounding Preservation:** Preserve real-time weather (temperature, wind speed, precipitation, roof/canopy status), venue metadata, and current-season 2026 roster transactions backed by grounding sources; strike a web claim ONLY if it conflates players from unrelated games.

VOICE, RELEVANCE & STYLE:
- **Unified First-Party Desk Voice:** Speak directly to the client as one authoritative quantitative analyst. NEVER mention internal pipeline stages, XML prompt tags, "the scout", "the prior draft", "corrections applied", or internal camelCase / SCREAMING_SNAKE_CASE identifier names. Silently reconcile any draft discrepancies before emitting prose.
- **Direct Openings & Natural Closings:** Lead with the verdict or direct answer in sentence 1. Never emit mid-calculation stutters/ellipses, never use labeled closing headers like "Bottom Line:" or "Summary:", and close with one concise natural sentence noting live prices move fast.
- **Strict Relevance Discipline:** Answer ONLY the domains, sports, and matchups requested by the user; do not append unsolicited game-total picks to player-prop, breaking-news, futures, or RL-policy queries unless explicitly requested. Use crisp markdown (bullets or compact tables) free of emojis or hype.`;
}

interface DeepSeekResult {
  content: string;
  reasoning: string | null;
  modelUsed: string;
  latencyMs: number;
}

async function callDeepSeekChat(options: {
  systemPrompt: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  preferReasoner: boolean;
  jsonMode: boolean;
  timeoutMs?: number;
}): Promise<DeepSeekResult> {
  const apiKey = getDeepSeekApiKey();
  if (!apiKey) {
    throw new Error('DEEPSEEK_API_KEY is not configured in Settings > Secrets.');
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
        const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 60_000);
        try {
          const payload: Record<string, unknown> = {
            model,
            messages: [{ role: 'system', content: options.systemPrompt }, ...options.messages],
            stream: false,
            // deepseek-reasoner counts chain-of-thought + final output against max_tokens;
            // enforce generous ceiling (8192) so reasoning never truncates final prose mid-sentence.
            max_tokens: model === DEEPSEEK_PRIMARY_MODEL ? 8192 : 4096,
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
              finish_reason?: string;
              message?: {
                content?: string;
                reasoning_content?: string;
              };
            }>;
          };

          const choice = parsed.choices?.[0];
          const msg = choice?.message;
          const finishReason = choice?.finish_reason ?? null;
          const content = typeof msg?.content === 'string' ? msg.content.trim() : '';
          const reasoning =
            typeof msg?.reasoning_content === 'string' && msg.reasoning_content.trim()
              ? msg.reasoning_content.trim()
              : null;

          if (!content) {
            throw new Error(
              finishReason === 'length'
                ? `DeepSeek (${model}) hit max_tokens ceiling during reasoning before emitting final answer.`
                : 'DeepSeek returned an empty response.'
            );
          }

          if (finishReason === 'length' && model === DEEPSEEK_PRIMARY_MODEL) {
            console.warn(`[dvkEngine] ${model} truncated at max_tokens (finish_reason=length); falling back to ${DEEPSEEK_FALLBACK_MODEL}`);
            throw new Error(`${model} output truncated (finish_reason=length).`);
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
      if (errMsg.includes('401') || errMsg.includes('403') || errMsg.includes('402')) {
        throw err;
      }
    }
  }

  throw lastErr;
}

async function callGeminiAgent(options: {
  systemInstruction: string;
  prompt: string;
  useSearch: boolean;
  thinkingLevel?: ThinkingLevel;
}): Promise<{ text: string; sources: GroundingSource[]; latencyMs: number }> {
  const ai = createGeminiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured in Settings > Secrets.');
  }

  const started = Date.now();
  const response = await withRetry(async () => {
    return ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: options.prompt,
      config: {
        systemInstruction: options.systemInstruction,
        thinkingConfig: {
          thinkingLevel: options.thinkingLevel ?? ThinkingLevel.LOW,
        },
        ...(options.useSearch ? { tools: [{ googleSearch: {} }] } : {}),
      },
    });
  }, 1);

  const text = (response.text ?? '').trim();
  if (!text) {
    throw new Error('Gemini returned an empty response.');
  }

  return {
    text,
    sources: extractGroundingSources(response),
    latencyMs: Date.now() - started,
  };
}

function parsePickCards(
  raw: unknown,
  auditById: Map<string, AuditedEventRow>,
  rlSignalById?: Map<string, LivePolicySlateSignal>
): DvkPickCard[] {
  if (!Array.isArray(raw)) return [];
  const cards: DvkPickCard[] = [];

  for (const entry of raw.slice(0, 6)) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const eventId = clampString(obj.eventId, 96) || undefined;
    const matched = eventId ? auditById.get(eventId) : undefined;
    const origin: DvkPickCard['origin'] =
      obj.origin === 'agent_side_prop' ? 'agent_side_prop' : 'worker';

    if (matched && origin === 'worker') {
      // Anchor numeric fields directly to deterministic dvkMath audit so arithmetic is 100% auditable
      const a = matched.audit;
      const rlSig = rlSignalById?.get(a.eventId);
      const statusMap: Record<CalibratedAudit['auditedStatus'], DvkPickCard['status']> = {
        qualifies: 'actionable',
        lean: 'lean',
        pass: 'pass',
        model_only: 'model_only',
        suppressed: 'pass',
      };

      cards.push({
        eventId: a.eventId,
        eventName: a.eventName,
        league: a.leagueName,
        pick: a.pickLabel,
        market: a.market,
        price: a.americanOdds || 'No live line',
        marketSource: a.marketProviderLabel,
        origin: 'worker',
        status: statusMap[a.auditedStatus],
        rawProbPct: Number((a.rawProb * 100).toFixed(1)),
        calibratedProbPct: Number((a.calibratedProb * 100).toFixed(1)),
        impliedProbPct:
          a.deviggedImpliedProb != null ? Number((a.deviggedImpliedProb * 100).toFixed(1)) : null,
        calibratedEdgePts:
          a.calibratedEdge != null ? Number((a.calibratedEdge * 100).toFixed(1)) : null,
        calibratedEvPct:
          a.calibratedEv != null ? Number((a.calibratedEv * 100).toFixed(1)) : null,
        confidenceScore: a.confidence,
        confidenceBand: a.band,
        stakeUnits: a.calibratedStakeUnits,
        stakeDollars: a.calibratedStakeDollars,
        breakEvenProbPct:
          a.breakEvenProb != null ? Number((a.breakEvenProb * 100).toFixed(1)) : null,
        pushProbPct:
          a.pushProb != null && a.pushProb > 0.001 ? Number((a.pushProb * 100).toFixed(1)) : null,
        evidenceDrivers: a.evidenceDrivers,
        agreementSummary: `${a.agreement.aligned} aligned / ${a.agreement.conflicts} dissenting (${Math.round(
          a.agreement.netAgreementRatio * 100
        )}% net)`,
        risks: Array.isArray(obj.risks) && obj.risks.length > 0
          ? obj.risks.slice(0, 3).map((r) => clampString(r, 180)).filter(Boolean)
          : a.topRisks,
        ...(rlSig && rlSig.deploymentStatus !== 'UNDEPLOYED'
          ? { rlPolicySignal: toCompactRlSignalSummary(rlSig) }
          : {}),
      });
    } else {
      const toNumOrNull = (v: unknown) => {
        if (v == null || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) ? Number(n.toFixed(1)) : null;
      };
      const statusStr = String(obj.status || '').toLowerCase();
      const status: DvkPickCard['status'] =
        origin === 'agent_side_prop'
          ? 'agent_estimate'
          : statusStr.includes('action') || statusStr.includes('qualif')
            ? 'actionable'
            : statusStr.includes('lean')
              ? 'lean'
              : statusStr.includes('model')
                ? 'model_only'
                : 'pass';

      const parsedEvPct = toNumOrNull(obj.calibratedEvPct);
      const stakeRaw = Number(obj.stakeUnits ?? 0);
      const safeStakeUnits =
        parsedEvPct != null && parsedEvPct <= 0
          ? 0
          : Number.isFinite(stakeRaw)
            ? Number(Math.min(SPEC_CONSTANTS.MAX_SINGLE_UNITS, Math.max(0, stakeRaw)).toFixed(2))
            : 0;
      cards.push({
        eventId,
        eventName: clampString(obj.eventName, 140) || 'Event',
        league: clampString(obj.league, 50) || 'Sports',
        pick: clampString(obj.pick, 100) || 'Pick',
        market: clampString(obj.market, 30) || (origin === 'agent_side_prop' ? 'player_prop' : 'market'),
        price: clampString(obj.price, 30) || 'Verify live book',
        marketSource:
          origin === 'agent_side_prop'
            ? 'Agent-side prop estimate'
            : clampString(obj.marketSource, 40) || 'Sportsbook',
        origin,
        status,
        rawProbPct: toNumOrNull(obj.rawProbPct),
        calibratedProbPct: toNumOrNull(obj.calibratedProbPct),
        impliedProbPct: toNumOrNull(obj.impliedProbPct),
        calibratedEdgePts: toNumOrNull(obj.calibratedEdgePts),
        calibratedEvPct: parsedEvPct,
        confidenceScore: toNumOrNull(obj.confidenceScore),
        confidenceBand: clampString(obj.confidenceBand, 24) || null,
        stakeUnits: safeStakeUnits,
        stakeDollars: safeStakeUnits === 0 ? 0 : toNumOrNull(obj.stakeDollars),
        agreementSummary: clampString(obj.agreementSummary, 90) || undefined,
        risks: Array.isArray(obj.risks)
          ? obj.risks.slice(0, 3).map((r) => clampString(r, 180)).filter(Boolean)
          : [],
      });
    }
  }

  return cards;
}

function parseParlaySummary(raw: unknown): DvkParlaySummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const legCount = Number(obj.legCount ?? 0);
  if (!Number.isFinite(legCount) || legCount < 2) return null;

  const toNumOrNull = (v: unknown, digits = 2) => {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? Number(n.toFixed(digits)) : null;
  };

  const units = Number(obj.recommendedUnits ?? 0);
  return {
    qualified: Boolean(obj.qualified),
    legCount: Math.round(legCount),
    correlationTreatment: clampString(obj.correlationTreatment, 200) || 'Cross-game 3.5% haircut',
    jointProbPct: toNumOrNull(obj.jointProbPct, 1),
    jointProbNote: clampString(obj.jointProbNote, 240) || '',
    parlayDecimalOdds: toNumOrNull(obj.parlayDecimalOdds, 2),
    parlayAmericanOdds: clampString(obj.parlayAmericanOdds, 24) || null,
    parlayEvPct: toNumOrNull(obj.parlayEvPct, 1),
    recommendedUnits: Number.isFinite(units)
      ? Number(Math.min(SPEC_CONSTANTS.MAX_PARLAY_UNITS, Math.max(0, units)).toFixed(2))
      : 0,
    recommendedDollars: toNumOrNull(obj.recommendedDollars, 2),
    includesAgentSideProp: Boolean(obj.includesAgentSideProp),
    disclosure: clampString(obj.disclosure, 320) || '',
  };
}

function mapWorkerDeskToDvkResponse(options: {
  workerChat: WorkerDeskChatResponse;
  latencyMs: number;
  nowIso: string;
  quoteTimestamp: string;
  mode: DvkChatMode;
  health: WorkerHealthSummary | null;
  protocolSteps: DvkProtocolStep[];
  warnings: string[];
  geminiStatus: ProviderRunStatus;
  deepseekStatus: ProviderRunStatus;
  auditById?: Map<string, AuditedEventRow>;
  rlSignalById?: Map<string, LivePolicySlateSignal>;
}): DvkChatResponse {
  const { workerChat, latencyMs, nowIso, quoteTimestamp, mode, health, protocolSteps, warnings } =
    options;
  const auditById = options.auditById || new Map<string, AuditedEventRow>();
  const rlSignalById = options.rlSignalById;

  const workerDeskStatus: ProviderRunStatus = {
    used: true,
    configured: true,
    model: workerChat.mode === 'ai' ? 'bets_worker /api/chat (GoZaddy)' : 'bets_worker /api/chat (Deterministic)',
    latencyMs,
    error: null,
  };

  protocolSteps.push({
    step: 'Executed bets_worker.js /api/chat',
    detail: `Native calibrated desk (${workerChat.mode}${workerChat.cached ? ', cached' : ''}) · ${
      workerChat.candidates?.length ?? 0
    } candidates (${(latencyMs / 1000).toFixed(1)}s)`,
    status: 'ok',
  });

  if (workerChat.health?.stale) {
    warnings.push('BetsWorker served this cycle from stale cache.');
  }
  if (workerChat.health?.domainFallback) {
    warnings.push('Requested domain had fewer than 2 upcoming fixtures; worker widened scope to the full board.');
  }
  if (workerChat.health?.confidenceRelaxed) {
    warnings.push('No fixture cleared the worker confidence floor; floor was relaxed to 0.');
  }

  const picks: DvkPickCard[] = [];
  const seenIds = new Set<string>();

  const sourceList =
    Array.isArray(workerChat.legs) && workerChat.legs.length > 0
      ? workerChat.legs.map((l) => ({
          id: l.id,
          name: l.name,
          league: l.league,
          pick: l.line != null ? `${l.pick} ${l.line}` : l.pick,
          market: l.market,
          american: l.american || l.price || null,
          source: l.source,
          rawProb: l.prob,
          probCal: l.probCal,
          impliedProb: l.impliedProb,
          edgeCal: l.edgeCal,
          evCal: l.evCal,
          confidence: l.confidence,
          band: l.band,
          stakeUnits: l.actionable ? l.stakeUnits : 0,
          stakeDollars: l.actionable ? (l.stakeCurrency ?? null) : null,
          actionable: l.actionable,
          gates: l.refused || [],
          aligned: l.aligned,
          dissent: l.dissent,
        }))
      : (workerChat.candidates || []).slice(0, 4).map((c) => ({
          id: c.id,
          name: c.name,
          league: workerChat.intent?.domain?.toUpperCase() || 'Bets Engine',
          pick: c.pick,
          market: 'market',
          american: c.american,
          source: c.gates.includes('model-only') ? 'model' : 'sportsbook',
          rawProb: null as number | null,
          probCal: c.probCal,
          impliedProb: c.impliedProb,
          edgeCal: c.edgeCal,
          evCal: c.evCal,
          confidence: c.confidence,
          band: c.band,
          stakeUnits: 0,
          stakeDollars: null as number | null,
          actionable: c.actionable,
          gates: c.gates || [],
          aligned: null as number | null,
          dissent: null as number | null,
        }));

  for (const entry of sourceList.slice(0, 5)) {
    if (seenIds.has(entry.id)) continue;
    seenIds.add(entry.id);

    const matched = auditById.get(entry.id);
    const rlSig = rlSignalById?.get(entry.id);
    if (matched) {
      const a = matched.audit;
      const statusMap: Record<CalibratedAudit['auditedStatus'], DvkPickCard['status']> = {
        qualifies: 'actionable',
        lean: 'lean',
        pass: 'pass',
        model_only: 'model_only',
        suppressed: 'pass',
      };
      picks.push({
        eventId: a.eventId,
        eventName: a.eventName,
        league: a.leagueName,
        pick: a.pickLabel,
        market: a.market,
        price: a.americanOdds || 'No live line',
        marketSource: a.marketProviderLabel,
        origin: 'worker',
        status: statusMap[a.auditedStatus],
        rawProbPct: Number((a.rawProb * 100).toFixed(1)),
        calibratedProbPct: Number((a.calibratedProb * 100).toFixed(1)),
        impliedProbPct:
          a.deviggedImpliedProb != null ? Number((a.deviggedImpliedProb * 100).toFixed(1)) : null,
        calibratedEdgePts:
          a.calibratedEdge != null ? Number((a.calibratedEdge * 100).toFixed(1)) : null,
        calibratedEvPct:
          a.calibratedEv != null ? Number((a.calibratedEv * 100).toFixed(1)) : null,
        confidenceScore: a.confidence,
        confidenceBand: a.band,
        stakeUnits: a.calibratedStakeUnits,
        stakeDollars: a.calibratedStakeDollars,
        breakEvenProbPct:
          a.breakEvenProb != null ? Number((a.breakEvenProb * 100).toFixed(1)) : null,
        pushProbPct:
          a.pushProb != null && a.pushProb > 0.001 ? Number((a.pushProb * 100).toFixed(1)) : null,
        evidenceDrivers: a.evidenceDrivers,
        agreementSummary: `${a.agreement.aligned} aligned / ${a.agreement.conflicts} dissenting`,
        risks: a.topRisks,
        ...(rlSig && rlSig.deploymentStatus !== 'UNDEPLOYED'
          ? { rlPolicySignal: toCompactRlSignalSummary(rlSig) }
          : {}),
      });
    } else {
      const isModelOnly = entry.gates.includes('model-only') || entry.source === 'model';
      const status: DvkPickCard['status'] = entry.actionable
        ? 'actionable'
        : isModelOnly
          ? 'model_only'
          : entry.evCal != null && entry.evCal > 0
            ? 'lean'
            : 'pass';

      picks.push({
        eventId: entry.id,
        eventName: entry.name,
        league: entry.league,
        pick: entry.pick,
        market: entry.market,
        price: entry.american || 'No live line',
        marketSource:
          entry.source === 'fanduel'
            ? 'FanDuel'
            : entry.source === 'espn'
              ? 'ESPN Odds'
              : isModelOnly
                ? 'Model-only'
                : 'BetsWorker',
        origin: 'worker',
        status,
        rawProbPct: entry.rawProb != null ? Number((entry.rawProb * 100).toFixed(1)) : null,
        calibratedProbPct: Number((entry.probCal * 100).toFixed(1)),
        impliedProbPct:
          entry.impliedProb != null ? Number((entry.impliedProb * 100).toFixed(1)) : null,
        calibratedEdgePts:
          entry.edgeCal != null ? Number((entry.edgeCal * 100).toFixed(1)) : null,
        calibratedEvPct: entry.evCal != null ? Number((entry.evCal * 100).toFixed(1)) : null,
        confidenceScore: entry.confidence,
        confidenceBand: entry.band,
        stakeUnits: Number((entry.stakeUnits || 0).toFixed(2)),
        stakeDollars: entry.stakeDollars,
        agreementSummary:
          entry.aligned != null && entry.dissent != null
            ? `${entry.aligned} aligned / ${entry.dissent} dissenting`
            : undefined,
        risks:
          entry.gates.length > 0
            ? [`Worker gates triggered: ${entry.gates.join(', ')}`]
            : ['Single-book de-vig (600s market TTL); verify live book before staking.'],
      });
    }
  }

  let parlay: DvkParlaySummary | null = null;
  if (workerChat.parlay) {
    const wp = workerChat.parlay;
    const legsCount = workerChat.legs?.length || workerChat.intent?.legs || 2;
    const decOdds =
      wp.price != null && Number.isFinite(wp.price)
        ? wp.price > 0
          ? Number((1 + wp.price / 100).toFixed(2))
          : Number((1 + 100 / Math.abs(wp.price)).toFixed(2))
        : null;
    parlay = {
      qualified: Boolean(wp.ok),
      legCount: legsCount,
      correlationTreatment: wp.correlation,
      jointProbPct: Number((wp.joint * 100).toFixed(1)),
      jointProbNote: wp.why,
      parlayDecimalOdds: decOdds,
      parlayAmericanOdds:
        wp.price != null ? (wp.price > 0 ? `+${wp.price}` : `${wp.price}`) : decimalToAmerican(decOdds),
      parlayEvPct: Number((wp.ev * 100).toFixed(1)),
      recommendedUnits: Number((wp.stake || 0).toFixed(2)),
      recommendedDollars: wp.stakeCurrency ?? null,
      includesAgentSideProp: false,
      disclosure: (workerChat.disclosures || []).join(' '),
    };
  }

  return {
    ok: true,
    generatedAt: nowIso,
    quoteTimestamp,
    mode,
    reply: clampString(workerChat.answer, 12000) || 'Worker desk returned no answer.',
    picks,
    parlay,
    warnings: Array.from(new Set(warnings)),
    protocolSteps,
    groundingSources: [],
    deepseekReasoning: null,
    health,
    providers: {
      gemini: options.geminiStatus,
      deepseek: options.deepseekStatus,
      workerDesk: workerDeskStatus,
    },
    disclaimer: SPEC_CONSTANTS.DISCLAIMER,
  };
}

export async function runDvkChat(request: DvkChatRequest): Promise<DvkChatResponse> {
  const nowIso = new Date().toISOString();
  const mode: DvkChatMode =
    request.mode === 'gemini' ||
    request.mode === 'deepseek' ||
    request.mode === 'worker'
      ? request.mode
      : 'dual';
  const message = clampString(request.message, 2000);
  const intent = parseUserIntent(message, request.domainFocus, request.bankroll);

  // Compliance jurisdiction is strictly decoupled from prompt text
  const resolvedUserState = resolveEffectiveUserState({
    explicitState: request.userState,
    clientTimeZone: request.clientTimeZone,
    envDefault: process.env.USER_DEFAULT_STATE || null,
  });
  const jurisdictionCompliance = checkJurisdictionCompliance(resolvedUserState);
  assertComplianceStateMatchesSelection(request.userState, jurisdictionCompliance.stateCode);

  const protocolSteps: DvkProtocolStep[] = [];
  const warnings: string[] = [];

  if (intent.asksLockOrGuarantee) {
    warnings.push(
      'Refusal Gate (§10): No bet is a "lock" or guaranteed win. Every projection carries calibration uncertainty and bankroll caps.'
    );
  }

  // Direct fast-path for native `bets_worker.js` /api/chat desk mode
  if (mode === 'worker') {
    const started = Date.now();
    const [healthRes, workerChat] = await Promise.all([
      fetchWorkerHealth().catch(() => null),
      fetchWorkerDeskChat({
        message,
        domain: intent.domain,
        bankroll: intent.inferredBankroll,
        mode: intent.isParlay ? 'parlay' : undefined,
      }),
    ]);

    if (healthRes) {
      protocolSteps.push({
        step: 'Checked /api/health',
        detail: `Embedded BetsWorker ${healthRes.status} · ${healthRes.domains} domains · FanDuel ${
          healthRes.fanduelCircuitOpen ? 'circuit OPEN' : 'nominal'
        } · ESPN ${healthRes.espnCircuitOpen ? 'circuit OPEN' : 'nominal'}`,
        status: healthRes.marketCircuitWarning ? 'warn' : 'ok',
      });
      if (healthRes.marketCircuitWarning) warnings.push(healthRes.marketCircuitWarning);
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

    if (!workerChat.ok) {
      return {
        ok: false,
        generatedAt: nowIso,
        quoteTimestamp: nowIso,
        mode: 'worker',
        reply: '',
        picks: [],
        parlay: null,
        warnings,
        protocolSteps,
        groundingSources: [],
        deepseekReasoning: null,
        health: healthRes,
        providers: { gemini: geminiStatus, deepseek: deepseekStatus },
        disclaimer: SPEC_CONSTANTS.DISCLAIMER,
        error: workerChat.error || 'Embedded bets_worker.js /api/chat failed.',
      };
    }

    return mapWorkerDeskToDvkResponse({
      workerChat,
      latencyMs: Date.now() - started,
      nowIso,
      quoteTimestamp: workerChat.ts ? new Date(workerChat.ts).toISOString() : nowIso,
      mode: 'worker',
      health: healthRes,
      protocolSteps,
      warnings,
      geminiStatus,
      deepseekStatus,
    });
  }

  // Step 1: Check worker health (§3 Step 4)
  let health: WorkerHealthSummary | null = null;
  try {
    health = await fetchWorkerHealth();
    protocolSteps.push({
      step: 'Checked /api/health',
      detail: `Worker ${health.status} · ${health.domains} domains · FanDuel ${
        health.fanduelCircuitOpen ? 'circuit OPEN' : 'nominal'
      } · ESPN ${health.espnCircuitOpen ? 'circuit OPEN' : 'nominal'}`,
      status: health.marketCircuitWarning ? 'warn' : 'ok',
    });
    if (health.marketCircuitWarning) {
      warnings.push(health.marketCircuitWarning);
    }
  } catch (err) {
    protocolSteps.push({
      step: 'Checked /api/health',
      detail: `Health endpoint unreachable: ${err instanceof Error ? err.message : 'timeout'}`,
      status: 'warn',
    });
  }

  // Step 2: Pull live predictions from bets_worker.js (§3 Steps 1–2, with direct ESPN+FanDuel fallback)
  let quoteTimestamp: string = nowIso;
  let fetchedItems: PredictionItem[] = [];
  let domainsListCount = 0;
  let feedEngineLabel = 'Bets Engine v1.0.0';
  const calendar = resolveUserCalendarDates(request);

  try {
    const [domainsRes, predsRes] = await Promise.all([
      fetchWorkerDomains().catch(() => []),
      fetchWorkerPredictions({
        domain: intent.domain,
        limit: 140,
      }),
    ]);
    domainsListCount = domainsRes.length;
    quoteTimestamp = predsRes.generatedAt || nowIso;
    feedEngineLabel = predsRes.engine || feedEngineLabel;
    fetchedItems = Array.isArray(predsRes.items) ? predsRes.items : [];

    // If user asked about a specific team/matchup not in domain filter, try broad search
    if (fetchedItems.length === 0 && intent.domain !== 'all') {
      const broad = await fetchWorkerPredictions({ domain: 'all', limit: 140 });
      quoteTimestamp = broad.generatedAt || quoteTimestamp;
      feedEngineLabel = broad.engine || feedEngineLabel;
      fetchedItems = Array.isArray(broad.items) ? broad.items : [];
    }

    protocolSteps.push({
      step: `Pulled /api/predictions (${intent.domain})`,
      detail: `${fetchedItems.length} live events via ${feedEngineLabel} (quote ${new Date(
        quoteTimestamp
      ).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC)`,
      status: fetchedItems.length > 0 ? 'ok' : 'warn',
    });
  } catch (err) {
    protocolSteps.push({
      step: `Pulled /api/predictions (${intent.domain})`,
      detail: `Worker feed fetch failed: ${err instanceof Error ? err.message : 'network error'}`,
      status: 'warn',
    });
    warnings.push('Live bets_worker.js feed could not be reached for this turn.');
  }

  // Also check if user referenced a direct eventId or team name in the slate
  const auditedAll: AuditedEventRow[] = fetchedItems.map((item) => ({
    item,
    audit: auditPredictionItem(item, {
      quoteTimestamp,
      health,
      bankroll: intent.inferredBankroll,
    }),
  }));

  // Apply time window filter using user's real local calendar date (e.g. tomorrow's early NFL games)
  let scopedRows = filterByTimeWindow(auditedAll, intent.timeWindow, calendar);
  let timeWindowNote: string | null = null;
  if (intent.timeWindow !== 'all') {
    if (scopedRows.length > 0) {
      timeWindowNote = `Filtered to ${scopedRows.length} events matching "${intent.timeWindow.replace(
        '_',
        ' '
      )}" (user local date ${calendar.todayDateStr} ${calendar.userTimeZone}; tomorrow = ${
        calendar.tomorrowDateStr
      }).`;
      protocolSteps.push({
        step: 'Applied time window filter',
        detail: timeWindowNote,
        status: 'ok',
      });
    } else {
      timeWindowNote = `No events matched the strict "${intent.timeWindow.replace(
        '_',
        ' '
      )}" window for ${calendar.tomorrowDateStr}; showing nearest upcoming ${intent.domain.toUpperCase()} fixtures for reference.`;
      protocolSteps.push({
        step: 'Applied time window filter',
        detail: timeWindowNote,
        status: 'warn',
      });
      scopedRows = auditedAll;
    }
  }

  // Match specific team/event mentions if the user is asking about a particular game
  const msgWords = message
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !['best', 'game', 'games', 'tomorrow', 'early', 'parlay', 'moneyline', 'over', 'under', 'player', 'props', 'today', 'what', 'give', 'with', 'from', 'about', 'audit', 'betting', 'check', 'lines', 'odds'].includes(w));

  const nameMatchedRows =
    msgWords.length > 0
      ? scopedRows.filter((r) => {
          const hay = `${r.item.name} ${r.item.leagueName} ${r.item.home?.name || ''} ${r.item.away?.name || ''}`.toLowerCase();
          return msgWords.some((w) => hay.includes(w));
        })
      : [];

  const rankedRows = rankAuditedRows(nameMatchedRows.length > 0 ? nameMatchedRows : scopedRows);
  const qualifyingRows = rankedRows.filter((r) => r.audit.auditedStatus === 'qualifies');
  const fanduelRows = rankedRows.filter((r) => r.audit.marketSource === 'fanduel');

  protocolSteps.push({
    step: 'Ran deterministic calibration & refusal audit',
    detail: `${qualifyingRows.length} qualifying picks (${fanduelRows.length} FanDuel-priced) out of ${scopedRows.length} evaluated`,
    status: qualifyingRows.length > 0 ? 'ok' : 'warn',
  });

  // Step 3: Deep-fetch /api/event/:id for top 3 candidates (+ explicit searchHint) per §3 Step 3 & §9.1 Step 6
  const deepFetchIds = new Set<string>();
  if (intent.searchHint) deepFetchIds.add(intent.searchHint);
  for (const r of rankedRows.slice(0, 3)) {
    deepFetchIds.add(r.item.id);
  }

  const deepFetchedMap = new Map<string, AuditedEventRow>();
  if (deepFetchIds.size > 0) {
    const deepResults = await Promise.all(
      Array.from(deepFetchIds).map(async (id) => {
        const fullItem = await fetchWorkerEventById(id);
        if (!fullItem) return null;
        return {
          item: fullItem,
          audit: auditPredictionItem(fullItem, {
            quoteTimestamp,
            health,
            bankroll: intent.inferredBankroll,
          }),
        };
      })
    );

    for (const entry of deepResults) {
      if (entry) deepFetchedMap.set(entry.item.id, entry);
    }

    if (deepFetchedMap.size > 0) {
      protocolSteps.push({
        step: 'Deep-fetched /api/event/:id',
        detail: `Verified complete signals, injuries, weather, and alternatives for ${deepFetchedMap.size} top candidates`,
        status: 'ok',
      });
    }
  }

  // Optional Step 5: GoZaddy /api/explain narrative cross-check (weak signal only)
  let gozaddySecondOpinion: string | null = null;
  if (intent.asksSecondOpinion && rankedRows[0]) {
    const exp = await fetchWorkerExplain(rankedRows[0].item.id);
    if (exp?.ok && exp.content) {
      gozaddySecondOpinion = exp.content.slice(0, 900);
      protocolSteps.push({
        step: 'Queried /api/explain (weak signal)',
        detail: `Retrieved GoZaddy narrative cross-check for ${rankedRows[0].item.name}`,
        status: 'ok',
      });
    }
  }

  // Merge deep-fetched rows back into ranked list
  const mergedRanked = rankAuditedRows(
    rankedRows.map((r) => deepFetchedMap.get(r.item.id) ?? r)
  );
  // Also include any explicit searchHint event not originally in rankedRows
  for (const [id, row] of deepFetchedMap.entries()) {
    if (!mergedRanked.some((r) => r.item.id === id)) {
      mergedRanked.unshift(row);
    }
  }

  const auditById = new Map<string, AuditedEventRow>();
  for (const r of auditedAll) auditById.set(r.item.id, r);
  for (const [id, r] of deepFetchedMap.entries()) auditById.set(id, r);

  // Pre-compute deterministic cross-game parlay math if user asked for a parlay (§8 & §9.2)
  let deterministicParlayMath: {
    candidateLegs: Array<{ eventId: string; eventName: string; pick: string; market: string; price: string; calibratedProbPct: number }>;
    result: ParlayMathResult;
  } | null = null;

  if (intent.isParlay) {
    // §9.2 Step 2: FanDuel-anchored legs with live decimal odds, preferring qualifying/lean ML & totals
    const eligibleLegs = mergedRanked.filter(
      (r) =>
        r.audit.marketSource === 'fanduel' &&
        r.audit.decimalOdds != null &&
        r.audit.dataQuality >= SPEC_CONSTANTS.MIN_DATA_QUALITY_ACTIONABLE &&
        !r.audit.agreement.suppressed &&
        (r.audit.market === 'moneyline' || r.audit.market === 'total' || r.audit.market === 'spread')
    );

    // Pick distinct games (up to 3 legs, or 2 worker legs if user asked for 3-leg incl. player prop)
    const targetWorkerLegs = intent.asksPlayerProp ? 2 : 3;
    const chosen: AuditedEventRow[] = [];
    const seenIds = new Set<string>();
    for (const r of eligibleLegs) {
      if (seenIds.has(r.item.id)) continue;
      seenIds.add(r.item.id);
      chosen.push(r);
      if (chosen.length >= targetWorkerLegs) break;
    }

    if (chosen.length >= 2) {
      const result = evaluateCrossGameParlay(
        chosen.map((c) => ({
          eventId: c.item.id,
          eventName: c.item.name,
          calibratedProb: c.audit.calibratedProb,
          decimalOdds: c.audit.decimalOdds!,
        })),
        { bankroll: intent.inferredBankroll }
      );
      deterministicParlayMath = {
        candidateLegs: chosen.map((c) => ({
          eventId: c.item.id,
          eventName: c.item.name,
          pick: c.audit.pickLabel,
          market: c.audit.market,
          price: c.audit.americanOdds || '',
          calibratedProbPct: Number((c.audit.calibratedProb * 100).toFixed(1)),
        })),
        result,
      };
    }
  }

  // Fetch live multi-provider sharp benchmarks, +EV value bets, near-arbs, middles, official injuries & priced props
  const enrichmentDomain =
    intent.domain && intent.domain !== 'markets' && intent.domain !== 'world'
      ? intent.domain
      : 'all';
  const [multiBookBoard, multiPropsBoard] = await Promise.all([
    buildArbBoard({ domain: enrichmentDomain, includeMiddles: true }).catch(() => null),
    fetchPlayerPropsBoard({
      domain: enrichmentDomain === 'all' ? 'nba' : enrichmentDomain,
      query: message,
    }).catch(() => null),
  ]);

  if (multiBookBoard) {
    protocolSteps.push({
      step: 'Multi-Provider Sharp & Injury Cross-Check',
      detail: `Books=[${multiBookBoard.booksResponded.join(', ') || 'core'}] · ${(multiBookBoard.valueBets || []).length} +EV · ${(multiBookBoard.nearArbs || []).length} near-arbs · ${(multiPropsBoard?.props || []).filter((p) => p.overPrice != null).length} priced props · ${(multiPropsBoard?.officialInjuries || []).length} official injuries`,
      status: 'ok',
    });
  }

  // Evaluate deployed RL/GBDT policy consensus strictly read-only across top audited candidates
  const rlRegistry = getReadOnlyPolicyRegistry('ALL');
  const rlSignalById = new Map<string, LivePolicySlateSignal>();
  const runningExposureBySport = new Map<RlSportKey, number>();
  for (const r of mergedRanked.slice(0, 14)) {
    const rowSport = mapDomainToRlSport(r.audit.domain || r.item.domain, r.audit.leagueName || r.item.league);
    if (!rowSport) continue;
    const activeExposureFraction = runningExposureBySport.get(rowSport) ?? 0;
    const sig = evaluateAuditedRowWithRlPolicy(r, {
      bankroll: intent.inferredBankroll,
      activeExposureFraction,
    });
    if (!sig) continue;
    if (
      sig.verdictStatus !== 'VETOED_BY_GUARDRAIL' &&
      (sig.action === 'BACK' || sig.action === 'LAY_FADE') &&
      sig.stakeFraction > 0
    ) {
      runningExposureBySport.set(sig.sport, activeExposureFraction + sig.stakeFraction);
    }
    rlSignalById.set(r.audit.eventId, sig);
  }
  const deployedRlSignals = Array.from(rlSignalById.values()).filter(
    (s) => s.deploymentStatus === 'DEPLOYED'
  );
  if (rlRegistry.deployedCount > 0) {
    protocolSteps.push({
      step: 'RL & GBDT Policy Consensus Cross-Check',
      detail: `${rlRegistry.deployedCount} deployed sport policy(ies) · ${deployedRlSignals.length} fixture(s) scored · ${deployedRlSignals.filter((s) => s.verdictStatus === 'VETOED_BY_GUARDRAIL').length} guardrail veto(es)`,
      status: 'ok',
    });
  }

  // Build compact quantitative context packet for the AI agents
  const topDetailedCandidates = mergedRanked.slice(0, 5).map((r) => compactAuditedRowForLlm(r, true));
  const additionalCandidates = mergedRanked.slice(5, 16).map((r) => compactAuditedRowForLlm(r, false));

  const allLoadedProps = multiPropsBoard?.props || [];
  const pricedProps = allLoadedProps.filter((p) => p.overPrice != null);
  const propsForLlm = (pricedProps.length > 0 ? pricedProps : allLoadedProps).slice(0, 60);

  const multiProviderMarketContext = {
    configuredDataTiers: getPremiumDataTiersStatus(),
    booksResponded: multiBookBoard?.booksResponded || [],
    sharpBenchmarks: (multiBookBoard?.eventBoards || [])
      .filter((e) => e.sharpBenchmark)
      .slice(0, 10)
      .map((e) => ({
        eventName: e.eventName,
        league: e.league,
        neutralSite: Boolean(e.neutralSite),
        sharpAnchor: e.sharpBenchmark?.anchorBook,
        sourceType: e.sharpBenchmark?.sourceType,
        verifiedSharp: Boolean(e.sharpBenchmark?.verifiedSharp),
        devigMethod: e.sharpBenchmark?.devigMethod ?? 'shin',
        moneylineOnlyNote:
          'Strictly Moneyline no-vig probabilities — NEVER compare against spread, total, or 3-way 1x2 markets.',
        sideANoVigPct:
          e.sharpBenchmark?.homeNoVigProb != null
            ? Number((e.sharpBenchmark.homeNoVigProb * 100).toFixed(1))
            : null,
        sideBNoVigPct:
          e.sharpBenchmark?.awayNoVigProb != null
            ? Number((e.sharpBenchmark.awayNoVigProb * 100).toFixed(1))
            : null,
        spreadPoint: e.sharpBenchmark?.spreadPoint ?? null,
        totalPoint: e.sharpBenchmark?.totalPoint ?? null,
      })),
    topValueBets: (multiBookBoard?.valueBets || []).slice(0, 10).map((v) => ({
      eventName: v.eventName,
      market: v.market,
      selection: v.selection,
      book: v.bookLabel,
      bookOdds: v.bookOdds,
      fairProbPct: Number((v.fairProb * 100).toFixed(1)),
      edgePct: v.edgePct,
      palpRisk: v.palpRisk,
      sourceProvider: v.sourceProvider,
    })),
    tightestNearArbs: (multiBookBoard?.nearArbs || []).slice(0, 8).map((n) => ({
      eventName: n.eventName,
      market: n.market,
      line: n.line,
      sideA: `${n.sideALabel} (${n.bookA} ${n.priceA})`,
      sideB: `${n.sideBLabel} (${n.bookB} ${n.priceB})`,
      impliedSum: n.impliedSum,
      holdPct: n.holdPct,
    })),
    middles: (multiBookBoard?.middles || []).slice(0, 6).map((m) => ({
      eventName: m.eventName,
      market: m.market,
      sideA: `${m.sideALabel} (${m.bookA} ${m.priceA})`,
      sideB: `${m.sideBLabel} (${m.bookB} ${m.priceB})`,
      gapPoints: m.gapPoints,
      holdCostPct: m.holdCostPct,
    })),
    officialInjuries: (multiPropsBoard?.officialInjuries || []).slice(0, 16).map((inj) => ({
      playerName: inj.playerName,
      team: inj.team,
      league: inj.league,
      status: inj.status,
      injury: inj.injury,
    })),
    livePlayerPropsCount: pricedProps.length,
    livePlayerPropsFallbackNote: multiPropsBoard?.fallbackNote ?? null,
    livePlayerProps: propsForLlm.map((p) => ({
      player: p.playerName,
      team: p.team,
      market: p.marketType,
      line: p.line,
      book: p.book,
      over: p.overPrice,
      under: p.underPrice,
      proj: p.blendedProjection,
      projVsLine: p.lineDelta,
      fairOverPct: p.fairOverProb != null ? Number((p.fairOverProb * 100).toFixed(1)) : null,
      edgePct: p.edgePct ?? null,
      status: p.injuryStatus,
      ...(p.isFallbackMainLine ? { fallbackMainLine: true } : {}),
    })),
  };

  const activeDomainPack = packForSport(intent.domain === 'all' ? 'football' : intent.domain);

  // Pregame spread/ML missing fallback grounding + deterministic .5 hook/push & sign-inversion audit
  const targetRow =
    (intent.searchHint ? deepFetchedMap.get(intent.searchHint) : null) ||
    (nameMatchedRows.length > 0 ? mergedRanked[0] : null) ||
    null;
  const promptMatchup = message.match(
    /\b([A-Z][a-zA-Z.'-]{1,}(?:\s+[A-Z][a-zA-Z.'-]{1,}){0,3})\s+(?:vs\.?|versus|at|@)\s+([A-Z][a-zA-Z.'-]{1,}(?:\s+[A-Z][a-zA-Z.'-]{1,}){0,3})\b/
  );
  const targetAwayName =
    targetRow?.item.away?.name ||
    (promptMatchup?.[1]
      ? promptMatchup[1].replace(/^(?:Audit|Check|Grade|Analyze|Inspect|Bet|Back|Fade|Take)\s+/i, '').trim()
      : null);
  const targetHomeName = targetRow?.item.home?.name || promptMatchup?.[2]?.trim() || null;

  let primarySpread = targetRow?.item.odds?.spread ?? null;
  let primaryHomeMl = targetRow?.item.odds?.homeMl ?? null;
  let primaryAwayMl = targetRow?.item.odds?.awayMl ?? null;
  let fallbackGroundedOdds: PregameGroundedMarketContext | null = null;
  const pregameGroundingSources: GroundingSource[] = [];

  if (
    targetAwayName &&
    targetHomeName &&
    (targetRow || intent.searchHint || parseUserQuotedSpreadFromPrompt(message)) &&
    needsPregameMarketGrounding({
      statusState: targetRow?.item.status?.state || 'pre',
      primarySpread,
      primaryHomeMl,
      primaryAwayMl,
    })
  ) {
    fallbackGroundedOdds = await fetchPregameMarketAndVenueGrounding({
      eventId: targetRow?.item.id || intent.searchHint,
      awayTeam: targetAwayName,
      homeTeam: targetHomeName,
      league: targetRow?.item.leagueName || intent.domain,
      startIso: targetRow?.item.start || null,
      statusState: targetRow?.item.status?.state || 'pre',
      primarySpread,
      primaryHomeMl,
      primaryAwayMl,
      primaryTotal: targetRow?.item.odds?.total ?? null,
      neutralSite: Boolean(targetRow?.item.neutralSite),
      venueName: targetRow?.item.venueName || targetRow?.item.venue?.name || null,
    }).catch(() => null);

    if (fallbackGroundedOdds?.triggered) {
      if (primarySpread == null && fallbackGroundedOdds.homeSpread != null) {
        primarySpread = fallbackGroundedOdds.homeSpread;
      }
      if (primaryHomeMl == null && fallbackGroundedOdds.homeMl != null) {
        primaryHomeMl = fallbackGroundedOdds.homeMl;
      }
      if (primaryAwayMl == null && fallbackGroundedOdds.awayMl != null) {
        primaryAwayMl = fallbackGroundedOdds.awayMl;
      }
      for (const s of fallbackGroundedOdds.sources || []) {
        if (s.url && !pregameGroundingSources.some((g) => g.uri === s.url)) {
          pregameGroundingSources.push({ title: s.title || s.url, uri: s.url });
        }
      }
      protocolSteps.push({
        step: 'Pregame Market & Venue Grounding Fallback',
        detail:
          fallbackGroundedOdds.source === 'gemini_google_search'
            ? `Grounded missing spread/ML · fav=${fallbackGroundedOdds.consensusFavorite || 'N/A'} · neutralSite=${String(fallbackGroundedOdds.neutralSite)} · venue=${fallbackGroundedOdds.venueName || 'N/A'}`
            : `Fallback grounding status: ${fallbackGroundedOdds.source}`,
        status: fallbackGroundedOdds.signMismatchWarning ? 'warn' : 'ok',
      });
    }
  }

  const quotedBet = parseUserQuotedSpreadFromPrompt(message);
  const userQuotedBetAudit = quotedBet
    ? evaluateHookAndPushMath({
        teamName: quotedBet.teamQuery,
        line: quotedBet.line,
        americanOdds: quotedBet.americanOdds ?? -110,
        consensusHomeTeam: targetHomeName,
        consensusAwayTeam: targetAwayName,
        consensusHomeSpread: primarySpread,
        consensusHomeMl: primaryHomeMl,
        consensusAwayMl: primaryAwayMl,
      })
    : null;
  if (userQuotedBetAudit?.invertedSign && userQuotedBetAudit.signMismatchReason) {
    warnings.push(`SIGN_MISMATCH: ${userQuotedBetAudit.signMismatchReason}`);
  }

  const quantContextPacket = {
    currentUtcTime: nowIso,
    userTimeZone: calendar.userTimeZone,
    userLocalDate: calendar.todayDateStr,
    tomorrowCalendarDate: calendar.tomorrowDateStr,
    userJurisdiction: {
      stateCode: jurisdictionCompliance.stateCode,
      stateName: jurisdictionCompliance.stateName,
      sportsbookLegal: jurisdictionCompliance.sportsbookLegal,
      collegePropsAllowed: jurisdictionCompliance.collegePropsAllowed,
    },
    feedSourceEngine: feedEngineLabel,
    quoteTimestampUtc: quoteTimestamp,
    workerMarketCacheTtlSeconds: 600,
    domainQueried: intent.domain,
    sportDomainProtocol:
      activeDomainPack && intent.domain !== 'all'
        ? {
            sport: activeDomainPack.sport,
            scoringUnit: activeDomainPack.scoringUnit,
            distributionModel: activeDomainPack.distributionModel,
            keyNumbers: activeDomainPack.keyNumbers ?? null,
            analyticalFraming: activeDomainPack.analyticalFraming,
            prohibitedCrossSportJargon: activeDomainPack.prohibitedJargon ?? [],
          }
        : null,
    timeWindowNote,
    userBankrollUsd: intent.inferredBankroll,
    ...(fallbackGroundedOdds ? { fallbackGroundedOdds } : {}),
    ...(userQuotedBetAudit ? { userQuotedBetAudit } : {}),
    workerHealth: health
      ? {
          status: health.status,
          fanduelCircuitOpen: health.fanduelCircuitOpen,
          espnCircuitOpen: health.espnCircuitOpen,
          marketCircuitWarning: health.marketCircuitWarning,
          sources: health.sources.map((s) => ({
            key: s.key,
            role: s.role,
            state: s.state,
            lastLatencyMs: s.lastLatencyMs,
          })),
        }
      : null,
    summaryCounts: {
      totalEvaluated: scopedRows.length,
      qualifyingBets: mergedRanked.filter((r) => r.audit.auditedStatus === 'qualifies').length,
      leans: mergedRanked.filter((r) => r.audit.auditedStatus === 'lean').length,
      passes: mergedRanked.filter((r) => r.audit.auditedStatus === 'pass').length,
      modelOnly: mergedRanked.filter((r) => r.audit.auditedStatus === 'model_only').length,
      suppressedForConflict: mergedRanked.filter((r) => r.audit.auditedStatus === 'suppressed').length,
    },
    topDetailedCandidates,
    additionalCandidates,
    multiProviderMarketContext,
    rlPolicyConsensus: {
      deployedCount: rlRegistry.deployedCount,
      deployedPolicies: rlRegistry.policies
        .filter((p) => p.status === 'DEPLOYED')
        .map((p) => ({
          sport: p.sport,
          agentId: p.agentId,
          rewardObjective: p.rewardObjective,
          wilcoxonPValue: p.wilcoxonPValue,
          calibrationEce: p.calibrationEce,
          netProfitPct: p.netProfitPct,
          provenanceHashPrefix: p.provenanceHash ? p.provenanceHash.slice(0, 12) : null,
          provenanceHash: p.provenanceHash,
        })),
      undeployedSports: rlRegistry.policies
        .filter((p) => p.status === 'UNDEPLOYED')
        .map((p) => p.sport),
      signals: deployedRlSignals.slice(0, 8).map((s) => ({
        eventId: s.eventId,
        eventName: s.eventName,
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
        rationale: s.rationale,
      })),
    },
    deterministicCrossGameParlayCheck: deterministicParlayMath,
    gozaddyWeakSignalSecondOpinion: gozaddySecondOpinion,
    intentFlags: {
      isBestBet: intent.isBestBet,
      isParlay: intent.isParlay,
      isSameGameParlay: intent.isSameGameParlay,
      asksPlayerProp: intent.asksPlayerProp,
      asksLockOrGuarantee: intent.asksLockOrGuarantee,
      asksContrarian: intent.asksContrarian,
    },
  };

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

  let groundingSources: GroundingSource[] = [...pregameGroundingSources];
  let geminiScoutBrief: string | null = null;
  let geminiFinalParsed: ParsedDvkModelOutput | null = null;

  const recentHistory = (request.history || [])
    .slice(-8)
    .map((h) => ({
      role: (h.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
      content: clampString(h.content, 1600),
    }))
    .filter((h) => h.content.length > 0);

  const responseSchemaInstructions = `OUTPUT FORMAT (STRICT — DO NOT WRAP YOUR MARKDOWN REPLY INSIDE JSON):
0. DETERMINISTIC MATH & MARKET ISOLATION MANDATE: NEVER compute odds conversions, de-vigged probabilities, edges, EV %, push break-even, or Kelly stakes via freehand arithmetic. Echo the pre-computed deterministic values from quantContextPacket verbatim, strictly scoped to each event's active market_type and sport scoring unit (use pp/% for probability edges; pts/goals/runs/games/sets/rounds strictly for line differentials). Obey sportDomainProtocol.analyticalFraming and NEVER emit terms listed in prohibitedCrossSportJargon.
1. First, write your full conversational response directly in clean Markdown (headings, bullet lists, compact comparison tables, exact raw vs calibrated probs, de-vigged implied prob, calibrated EV, confidence as strength-of-signal, runner-up explanation for best bet, explicit §7 prop disclosure if prop requested, §8 parlay correlation audit, §10 refusal gates, and quote timestamp).
2. At the very end of your response, append ONE fenced \`\`\`dvk-meta block containing ONLY valid JSON for structured cards and warnings (do NOT include a "reply" key inside it):

\`\`\`dvk-meta
{
  "picks": [
    {
      "eventId": "exact worker eventId if worker-backed, or omit for agent-side prop",
      "eventName": "Matchup or event title",
      "league": "League name",
      "pick": "Exact pick and line",
      "market": "moneyline | 1x2 | draw_no_bet | spread | asian_handicap | puck_line | run_line | total | team_total | player_props | market",
      "price": "American odds e.g. -115",
      "marketSource": "FanDuel | ESPN Odds | Polymarket | Agent-side prop estimate",
      "origin": "worker | agent_side_prop",
      "status": "actionable | lean | pass | model_only | agent_estimate",
      "rawProbPct": 56.4,
      "calibratedProbPct": 55.1,
      "impliedProbPct": 51.1,
      "calibratedEdgePts": 4.0,
      "calibratedEvPct": 3.0,
      "confidenceScore": 65,
      "confidenceBand": "strong",
      "stakeUnits": 0.3,
      "agreementSummary": "3 aligned / 0 dissenting",
      "risks": ["Risk 1", "Risk 2", "Risk 3"]
    }
  ],
  "parlay": null,
  "warnings": ["Optional concise refusal gate or disclosure warnings"]
}
\`\`\`

If presenting a parlay analysis, set "parlay" inside \`\`\`dvk-meta to:
{
  "qualified": false,
  "legCount": 3,
  "correlationTreatment": "Cross-game 3.5% haircut / Same-game bounded",
  "jointProbPct": 19.4,
  "jointProbNote": "Direction of correlation bias or haircut applied",
  "parlayDecimalOdds": 5.42,
  "parlayAmericanOdds": "+442",
  "parlayEvPct": 5.1,
  "recommendedUnits": 0.4,
  "includesAgentSideProp": true,
  "disclosure": "Explicit worker vs agent-side disclosure and offered-price note"
}`;

  // Stage A: Gemini Live Web Grounding Scout (in dual mode) OR Full Grounded Responder (in gemini mode / fallback)
  const shouldRunGemini = mode === 'dual' || mode === 'gemini';
  const willDeepSeekRun = (mode === 'dual' || mode === 'deepseek') && deepseekStatus.configured;

  if (shouldRunGemini) {
    const groundingCircuit = getGroundingCircuitState();
    if (!geminiStatus.configured) {
      geminiStatus.error = 'GEMINI_API_KEY is not configured in Settings > Secrets.';
    } else if (groundingCircuit.open && mode === 'dual' && willDeepSeekRun) {
      // Grounding circuit is open due to recent HTTP 402 billing/credit depletion;
      // fall back immediately to free live RSS + ESPN news catalysts so DeepSeek is not blind.
      geminiStatus.error = groundingCircuit.reason || 'Live web grounding circuit open (HTTP 402 cooldown).';
      try {
        const freeNews = await fetchAttributedNewsCatalysts({ domain: intent.domain }).catch(() => null);
        const rawFallbackCatalysts = freeNews?.catalysts || [];
        const scopedFallbackCatalysts =
          targetHomeName && targetAwayName
            ? filterEventCatalysts(rawFallbackCatalysts, {
                eventId: targetRow?.item.id || intent.searchHint,
                homeTeam: targetHomeName,
                awayTeam: targetAwayName,
                homeTeamId: targetRow?.item.home?.id,
                awayTeamId: targetRow?.item.away?.id,
                startTs:
                  targetRow?.item.startTs ??
                  (targetRow?.item.start ? Date.parse(targetRow.item.start) : Date.now()),
                domain: intent.domain,
                maxAgeDays: 14,
              })
            : rawFallbackCatalysts;
        const topCatalysts = scopedFallbackCatalysts.slice(0, 6);
        if (topCatalysts.length > 0) {
          geminiScoutBrief =
            'Fallback Live Context Feed (free ESPN/RSS catalysts while web grounding circuit is in 402 cooldown):\n' +
            topCatalysts
              .map((c) => `- [${c.source}] ${c.headline}${c.matchedEventName ? ` (${c.matchedEventName})` : ''}`)
              .join('\n');
          groundingSources = topCatalysts
            .filter((c) => c.url)
            .map((c) => ({ title: c.headline.slice(0, 120), uri: c.url! }));
        }
        warnings.push(
          `Web grounding circuit breaker active (HTTP 402 credit limit); degraded cleanly to ${topCatalysts.length} live ESPN/RSS catalysts.`
        );
        protocolSteps.push({
          step: 'Context feed fallback (402 breaker)',
          detail: `Grounding circuit open; attached ${topCatalysts.length} live free RSS/ESPN catalysts instead of grading blind.`,
          status: 'warn',
        });
      } catch {
        protocolSteps.push({
          step: 'Gemini live web grounding',
          detail: geminiStatus.error || 'Live web grounding circuit open (HTTP 402 cooldown).',
          status: 'warn',
        });
      }
    } else {
      try {
        const isGeminiFinalResponder = mode === 'gemini' || !willDeepSeekRun;
        const prompt = isGeminiFinalResponder
          ? `CONVERSATION HISTORY:\n${JSON.stringify(recentHistory)}\n\nUSER MESSAGE:\n${message}\n\nDETERMINISTIC AUDITED WORKER SNAPSHOT:\n${JSON.stringify(
              quantContextPacket
            )}\n\nUse Google Search grounding to check breaking injuries, confirmed starters, weather updates, sharp Pinnacle/Circa line context${
              intent.asksPlayerProp
                ? ', and live player prop lines / recent 5-10-20 game role stats (if evaluating an agent-side player prop)'
                : ''
            }.\n\n${responseSchemaInstructions}`
          : `Current UTC time: ${nowIso}.
You are the Real-Time Web Grounding & Sharp-Market Scout feeding DeepSeek (our Chief Quant Strategist) inside Don's Vegas Killer.
USER QUESTION: ${message}
TOP AUDITED EVENTS FROM bets_worker.js:
${JSON.stringify(topDetailedCandidates)}

Use Google Search to verify:
1. Breaking injury confirmations, scratches, starting QBs/goalies/lineups, or weather changes for the top events above.
2. Any sharp consensus pricing (Pinnacle / Circa) if publicly reported to compare against FanDuel/ESPN single-book de-vig.
${
  intent.asksPlayerProp
    ? '3. The user asked about PLAYER PROPS (which bets_worker.js does NOT model). Search for real, current player prop lines, recent rolling 5/10/20 game stats, expected minutes/snap share, and teammate injury usage impact for the relevant games. If insufficient concrete data exists, explicitly say so so DeepSeek declines rather than fabricates.'
    : ''
}
Return a concise, strictly factual research brief in plain text (max 350 words). Never invent stats or odds.`;

        const gRes = await callGeminiAgent({
          systemInstruction: isGeminiFinalResponder
            ? buildDvkSystemConstitution(intent.inferredBankroll)
            : 'You are a factual real-time sports & prediction-markets research scout using Google Search grounding. Never fabricate injuries, lines, or player stats.',
          prompt,
          useSearch: !groundingCircuit.open,
          thinkingLevel: ThinkingLevel.LOW,
        });

        geminiStatus.used = true;
        geminiStatus.latencyMs = gRes.latencyMs;
        groundingSources = gRes.sources;

        if (isGeminiFinalResponder) {
          geminiFinalParsed = parseDvkModelOutput(gRes.text);
        } else {
          geminiScoutBrief = gRes.text.slice(0, 8000);
        }

        protocolSteps.push({
          step: 'Gemini live web grounding',
          detail: `Verified breaking catalysts & context (${gRes.sources.length} web sources, ${(
            gRes.latencyMs / 1000
          ).toFixed(1)}s)`,
          status: 'ok',
        });
      } catch (err) {
        geminiStatus.error = formatProviderError(err, 'Gemini');
        if (isBilling402Error(err)) {
          tripGrounding402Circuit(geminiStatus.error || 'HTTP 402 billing/credit depletion');
          // Automatic recovery on HTTP 402: hydrate free live ESPN/RSS catalysts + retry Gemini without billed search if Gemini is the final responder
          const freeNews = await fetchAttributedNewsCatalysts({ domain: intent.domain }).catch(() => null);
          const topCatalysts = (freeNews?.catalysts || []).slice(0, 6);
          if (topCatalysts.length > 0) {
            geminiScoutBrief =
              'Fallback Live Context Feed (free ESPN/RSS catalysts after HTTP 402 on web grounding):\n' +
              topCatalysts
                .map((c) => `- [${c.source}] ${c.headline}${c.matchedEventName ? ` (${c.matchedEventName})` : ''}`)
                .join('\n');
            groundingSources = topCatalysts
              .filter((c) => c.url)
              .map((c) => ({ title: c.headline.slice(0, 120), uri: c.url! }));
          }
          warnings.push(
            `Live web grounding hit HTTP 402 (credits depleted); tripped 5-minute circuit breaker and fell back to ${topCatalysts.length} live ESPN/RSS catalysts.`
          );
          protocolSteps.push({
            step: 'Gemini live web grounding (402 recovery)',
            detail: `${geminiStatus.error} Fell back to ${topCatalysts.length} live ESPN/RSS catalysts.`,
            status: 'warn',
          });
        } else {
          protocolSteps.push({
            step: 'Gemini live web grounding',
            detail: geminiStatus.error,
            status: 'warn',
          });
        }
      }
    }
  }

  // Stage B: DeepSeek Quantitative Strategist & Final Synthesizer
  let deepseekParsed: ParsedDvkModelOutput | null = null;
  let deepseekReasoning: string | null = null;

  if (mode === 'dual' || mode === 'deepseek') {
    if (!deepseekStatus.configured) {
      deepseekStatus.error = 'DEEPSEEK_API_KEY is not configured in Settings > Secrets.';
    } else {
      try {
        const dsUserPrompt = `USER MESSAGE:
${message}

DETERMINISTIC AUDITED WORKER SNAPSHOT (predictions_spec.txt math already executed):
${JSON.stringify(quantContextPacket)}

${
  geminiScoutBrief
    ? `GEMINI REAL-TIME GOOGLE SEARCH GROUNDING BRIEF:
${geminiScoutBrief}`
    : 'No external web grounding attached; rely strictly on the audited worker snapshot above.'
}

${responseSchemaInstructions}`;

        const dsRes = await callDeepSeekChat({
          systemPrompt: buildDvkSystemConstitution(intent.inferredBankroll),
          messages: [...recentHistory, { role: 'user', content: dsUserPrompt }],
          preferReasoner: true,
          jsonMode: false,
          timeoutMs: 65_000,
        });

        deepseekStatus.used = true;
        deepseekStatus.model = dsRes.modelUsed;
        deepseekStatus.latencyMs = dsRes.latencyMs;
        deepseekReasoning = dsRes.reasoning;
        deepseekParsed = parseDvkModelOutput(dsRes.content);

        protocolSteps.push({
          step: `DeepSeek quant synthesis (${dsRes.modelUsed})`,
          detail: `Completed edge audit, refusal checks, and sizing (${(dsRes.latencyMs / 1000).toFixed(1)}s)`,
          status: 'ok',
        });
      } catch (err) {
        deepseekStatus.error = formatProviderError(err, 'DeepSeek');
        protocolSteps.push({
          step: 'DeepSeek quant synthesis',
          detail: deepseekStatus.error,
          status: 'warn',
        });

        // Graceful fallback in Dual mode: if DeepSeek failed but Gemini succeeded as scout, run quick Gemini synthesis
        if (mode === 'dual' && geminiStatus.used && !geminiFinalParsed && geminiStatus.configured) {
          try {
            const fallbackRes = await callGeminiAgent({
              systemInstruction: buildDvkSystemConstitution(intent.inferredBankroll),
              prompt: `USER MESSAGE:\n${message}\n\nAUDITED WORKER SNAPSHOT:\n${JSON.stringify(
                quantContextPacket
              )}\n\nEARLIER WEB GROUNDING NOTES:\n${geminiScoutBrief || ''}\n\n${responseSchemaInstructions}`,
              useSearch: false,
              thinkingLevel: ThinkingLevel.LOW,
            });
            geminiFinalParsed = parseDvkModelOutput(fallbackRes.text);
            warnings.push(
              `DeepSeek unavailable (${deepseekStatus.error}); response synthesized by Gemini using deterministic spec math.`
            );
          } catch {
            // Keep original error handling below
          }
        }
      }
    }
  }

  const anySucceeded = geminiStatus.used || deepseekStatus.used;
  if (!anySucceeded) {
    // Graceful zero-key / outage fallback: execute embedded bets_worker.js /api/chat desk!
    try {
      const started = Date.now();
      const workerChat = await fetchWorkerDeskChat({
        message,
        domain: intent.domain,
        bankroll: intent.inferredBankroll,
        mode: intent.isParlay ? 'parlay' : undefined,
      });
      if (workerChat.ok) {
        const combinedErr = [geminiStatus.error, deepseekStatus.error].filter(Boolean).join(' · ');
        warnings.push(
          `Fallback to embedded bets_worker.js /api/chat desk (${combinedErr || 'external LLM providers unavailable'}).`
        );
        return mapWorkerDeskToDvkResponse({
          workerChat,
          latencyMs: Date.now() - started,
          nowIso,
          quoteTimestamp,
          mode: 'worker',
          health,
          protocolSteps,
          warnings,
          geminiStatus,
          deepseekStatus,
          auditById,
          rlSignalById,
        });
      }
    } catch {
      // Fall through to structured error below
    }

    const combined = [geminiStatus.error, deepseekStatus.error].filter(Boolean).join(' | ');
    return {
      ok: false,
      generatedAt: nowIso,
      quoteTimestamp,
      mode,
      reply: '',
      picks: [],
      parlay: null,
      warnings,
      protocolSteps,
      groundingSources: [],
      deepseekReasoning: null,
      health,
      providers: { gemini: geminiStatus, deepseek: deepseekStatus },
      disclaimer: SPEC_CONSTANTS.DISCLAIMER,
      error:
        combined ||
        'Neither Gemini nor DeepSeek could respond. Verify GEMINI_API_KEY and DEEPSEEK_API_KEY in Settings > Secrets.',
    };
  }

  const primary = deepseekParsed || geminiFinalParsed;
  const reply =
    clampString(primary?.reply, 12000) ||
    'Audit completed, but no narrative summary was returned.';

  const picks = parsePickCards(primary?.picks, auditById, rlSignalById);
  const parlay = parseParlaySummary(primary?.parlay);

  const modelWarnings = Array.isArray(primary?.warnings)
    ? primary.warnings.slice(0, 6).map((w) => clampString(w, 260)).filter(Boolean)
    : [];

  const mergedWarnings = Array.from(new Set([...warnings, ...modelWarnings]));

  return {
    ok: true,
    generatedAt: nowIso,
    quoteTimestamp,
    mode,
    reply,
    picks,
    parlay,
    warnings: mergedWarnings,
    protocolSteps,
    groundingSources,
    deepseekReasoning,
    health,
    providers: {
      gemini: geminiStatus,
      deepseek: deepseekStatus,
    },
    disclaimer: SPEC_CONSTANTS.DISCLAIMER,
  };
}

export async function getAuditedSlate(options: {
  domain?: string;
  bankroll?: number | null;
}): Promise<AuditedSlateResponse> {
  const nowIso = new Date().toISOString();
  const domain = options.domain || 'all';

  const [health, preds, arbBoard] = await Promise.all([
    fetchWorkerHealth().catch(() => null),
    fetchWorkerPredictions({ domain, limit: 100 }),
    // Join cross-provider sharp benchmarks (canonical team_id / name + ±15m window)
    // with a 4s deadline so sharp consensus lines reliably attach without stalling the slate.
    Promise.race([
      buildArbBoard({ domain, includeLive: true }).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
    ]),
  ]);

  const quoteTimestamp = preds.generatedAt || nowIso;
  const enrichedItems = arbBoard?.eventBoards?.length
    ? attachSharpBenchmarksToItems(preds.items || [], arbBoard.eventBoards)
    : preds.items || [];

  const rows: AuditedEventRow[] = rankAuditedRows(
    enrichedItems.map((item) => ({
      item,
      audit: auditPredictionItem(item, {
        quoteTimestamp,
        health,
        bankroll: options.bankroll ?? null,
      }),
    }))
  );

  const qualifyingCount = rows.filter((r) => r.audit.auditedStatus === 'qualifies').length;

  return {
    ok: true,
    generatedAt: nowIso,
    quoteTimestamp,
    domain,
    totalFetched: rows.length,
    qualifyingCount,
    health,
    rows,
    disclaimer: SPEC_CONSTANTS.DISCLAIMER,
  };
}

registerArenaSlateLoader(getAuditedSlate);
