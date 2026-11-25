import { GoogleGenAI, ThinkingLevel, type Content } from '@google/genai';
import type {
  AgentToolInvocationSummary,
  ChatResponseMode,
  DeskChatRequest,
  DeskChatResponse,
  DeskDomain,
  DeskStructuredCards,
  ParsedDeskIntent,
} from '../src/types/chatbot.ts';
import type { DvkChatMode, DvkProtocolStep, WorkerHealthSummary } from '../src/types/dvk.ts';
import type { GroundingSource, ProviderRunStatus } from '../src/types/insights.ts';
import type { BookKey, NewsCatalystAttribution, SgpLegInput } from '../src/types/sports.ts';
import {
  DESK_AGENT_TOOL_DECLARATIONS,
  executeDeskAgentTool,
} from './agentTools.ts';
import {
  getAuditedSlate,
  getGroundingCircuitState,
  isBilling402Error,
  runDvkChat,
  tripGrounding402Circuit,
} from './dvkEngine.ts';
import {
  evaluateAuditedRowWithRlPolicy,
  getReadOnlyPolicyRegistry,
} from './rl/livePolicySignals.ts';
import { mapDomainToRlSport } from '../src/lib/rl/liveClaimAdapter.ts';
import { RL_SPORT_KEYS, type LivePolicySlateSignal, type RlSportKey } from '../src/lib/rl/types.ts';
import { fetchWorkerHealth } from './dvkWorkerClient.ts';
import {
  DESK_DISCLAIMER,
  buildArbBoard,
  buildTelemetryComplianceReport,
  fetchAttributedNewsCatalysts,
  fetchCrossVenueFutures,
  fetchGameSegmentsBoard,
  fetchLiveEventAnalysis,
  fetchLiveGamesBoard,
  fetchPlayerPropsBoard,
  getPremiumDataTiersStatus,
} from './multiTierFeeds.ts';
import {
  assertComplianceStateMatchesSelection,
  checkJurisdictionCompliance,
  evaluatePropsAndSgp,
  filterEventCatalysts,
  resolveEffectiveUserState,
} from './predictionsQuant.ts';
import {
  evaluateHookAndPushMath,
  parseUserQuotedSpreadFromPrompt,
} from './dvkMath.ts';
import {
  fetchPregameMarketAndVenueGrounding,
  needsPregameMarketGrounding,
  type PregameGroundedMarketContext,
} from './pregameGroundingFallback.ts';
import { packForSport } from '../src/lib/desk/domainPacks.ts';
import { formatEventDateInTimeZone } from './teamMatching.ts';

const GEMINI_MODEL = 'gemini-4-hydrogen';

const SPORT_KEYWORDS: Array<{ domain: string; rx: RegExp }> = [
  { domain: 'nfl', rx: /\b(nfl|pro football|sunday football|mnf|tnf|super bowl)\b/i },
  { domain: 'nba', rx: /\b(nba|pro basketball|nba finals)\b/i },
  { domain: 'nhl', rx: /\b(nhl|hockey|stanley cup)\b/i },
  { domain: 'mlb', rx: /\b(mlb|baseball|f5|first 5|first five|world series)\b/i },
  { domain: 'ncaaf', rx: /\b(ncaaf|college football|cfb|heisman)\b/i },
  { domain: 'ncaab', rx: /\b(ncaab|college basketball|cbb|march madness)\b/i },
  { domain: 'wnba', rx: /\b(wnba)\b/i },
  { domain: 'soccer', rx: /\b(soccer|epl|premier league|champions league|mls|la liga|bundesliga)\b/i },
  { domain: 'mma', rx: /\b(ufc|mma)\b/i },
  { domain: 'tennis', rx: /\b(tennis|atp|wta)\b/i },
  { domain: 'markets', rx: /\b(polymarket|kalshi|prediction market|election|fed rate|bitcoin|crypto)\b/i },
];

const BOOK_PATTERNS: Array<{ book: BookKey; rx: RegExp }> = [
  { book: 'fanduel', rx: /\b(fanduel|fd)\b/i },
  { book: 'draftkings', rx: /\b(draftkings|dk)\b/i },
  { book: 'fanatics', rx: /\b(fanatics)\b/i },
  { book: 'betmgm', rx: /\b(betmgm|mgm)\b/i },
  { book: 'caesars', rx: /\b(caesars|czr|william hill)\b/i },
  { book: 'pinnacle_mirror', rx: /\b(pinnacle|pinnradar|pinnodds)\b/i },
  { book: 'prizepicks', rx: /\b(prizepicks|prize picks)\b/i },
  { book: 'underdog', rx: /\b(underdog)\b/i },
  { book: 'espn', rx: /\b(espn bet|espn)\b/i },
];

// State compliance is strictly sourced from the UI dropdown (or verified session/timezone
// fallback only when unset) — NEVER inferred via regex/NER from team names, universities,
// or venue strings in prompt text.

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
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

function formatChatProviderError(err: unknown, label: string): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  if (
    raw.includes('402') ||
    /prepayment credits|billing|insufficient.*credit|quota.*exceeded/i.test(raw)
  ) {
    return `${label} credits depleted (HTTP 402) — check billing or switch engine.`;
  }
  if (raw.includes('API_KEY_INVALID') || raw.includes('401') || raw.includes('403')) {
    return `${label} authentication failed — verify API key in Settings > Secrets.`;
  }
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) {
    return `${label} rate limit reached — retry shortly.`;
  }
  if (/abort|timeout|timed out/i.test(raw)) {
    return `${label} request timed out.`;
  }
  return raw.slice(0, 180) || `${label} call failed.`;
}

function stripEmptyFields(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    const cleaned = value
      .map((item) => stripEmptyFields(item))
      .filter((item) => item !== undefined);
    return cleaned.length > 0 ? cleaned : undefined;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const cleaned = stripEmptyFields(v);
      if (cleaned !== undefined) {
        out[k] = cleaned;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return value;
}

function compactJson(value: unknown, maxChars: number): string {
  const pruned = stripEmptyFields(value) ?? {};
  const str = JSON.stringify(pruned);
  if (str.length <= maxChars) return str;
  // Structured section-preserving budget: trim large nested arrays gracefully instead of
  // slicing mid-JSON and dropping playerProps / nearArbs / liveCalibratedEdges.
  if (typeof pruned === 'object' && !Array.isArray(pruned)) {
    const copy: Record<string, unknown> = { ...(pruned as Record<string, unknown>) };
    const trimArrayProp = (obj: Record<string, unknown>, key: string, maxItems: number) => {
      if (Array.isArray(obj[key]) && (obj[key] as unknown[]).length > maxItems) {
        obj[key] = (obj[key] as unknown[]).slice(0, maxItems);
      }
    };
    // Trim lowest-priority verbose sub-arrays first while keeping liveCalibratedEdges, playerProps, nearArbs intact
    if (copy.crossBookBoard && typeof copy.crossBookBoard === 'object') {
      const cb = { ...(copy.crossBookBoard as Record<string, unknown>) };
      trimArrayProp(cb, 'matchedEvents', 4);
      copy.crossBookBoard = cb;
    }
    let attempt = JSON.stringify(copy);
    if (attempt.length <= maxChars) return attempt;

    if (copy.newsCatalysts && Array.isArray(copy.newsCatalysts)) {
      copy.newsCatalysts = (copy.newsCatalysts as unknown[]).slice(0, 6);
    }
    if (copy.streamTelemetry && Array.isArray(copy.streamTelemetry)) {
      copy.streamTelemetry = (copy.streamTelemetry as unknown[]).slice(0, 8);
    }
    attempt = JSON.stringify(copy);
    if (attempt.length <= maxChars) return attempt;

    if (copy.playerProps && typeof copy.playerProps === 'object') {
      const pp = { ...(copy.playerProps as Record<string, unknown>) };
      trimArrayProp(pp, 'props', 40);
      copy.playerProps = pp;
    }
    attempt = JSON.stringify(copy);
    if (attempt.length <= maxChars) return attempt;
    return `${attempt.slice(0, maxChars - 1)}…`;
  }
  return `${str.slice(0, maxChars - 1)}…`;
}

/**
 * Resolves the active compliance jurisdiction exclusively from the UI dropdown
 * (`fallbackState`), falling back to verified session / timezone / env default ONLY if unset.
 * Prompt text is intentionally ignored so team names like "Texas Tech" never override jurisdiction.
 */
function resolveJurisdictionStateCode(
  fallbackState?: string,
  clientTimeZone?: string
): string {
  return resolveEffectiveUserState({
    explicitState: fallbackState,
    clientTimeZone,
    envDefault: process.env.USER_DEFAULT_STATE || null,
  });
}

function extractCalendarCueAndDate(
  message: string,
  options?: { clientLocalDate?: string; clientTimeZone?: string }
): { slateDate: string | null; calendarCue: 'today' | 'tonight' | 'tomorrow' | 'explicit' | null } {
  const numeric = message.match(/\b((?:20\d{2}[-/])?(?:0?[1-9]|1[0-2])[-/](?:0?[1-9]|[12]\d|3[01]))\b/);
  if (numeric?.[1]) {
    return { slateDate: numeric[1].replace(/\//g, '-'), calendarCue: 'explicit' };
  }

  const monthNames: Record<string, string> = {
    jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
    jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
  };
  const named = message.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})\b/i);
  if (named?.[1] && named?.[2]) {
    const mm = monthNames[named[1].toLowerCase().slice(0, 3)];
    const dd = String(Number(named[2])).padStart(2, '0');
    return { slateDate: `${mm}-${dd}`, calendarCue: 'explicit' };
  }

  const relMatch = message.match(/\b(today|tonight|tomorrow)\b/i);
  if (relMatch?.[1]) {
    const cueLow = relMatch[1].toLowerCase() as 'today' | 'tonight' | 'tomorrow';
    const tz = options?.clientTimeZone || 'America/New_York';
    const baseYmd =
      options?.clientLocalDate && /^\d{4}-\d{2}-\d{2}$/.test(options.clientLocalDate)
        ? options.clientLocalDate
        : formatEventDateInTimeZone(Date.now(), tz)?.ymd || null;
    if (baseYmd) {
      if (cueLow === 'tomorrow') {
        const nextTs = Date.parse(`${baseYmd}T12:00:00Z`) + 86_400_000;
        const tomorrowYmd = Number.isFinite(nextTs)
          ? new Date(nextTs).toISOString().slice(0, 10)
          : baseYmd;
        return { slateDate: tomorrowYmd, calendarCue: 'tomorrow' };
      }
      return { slateDate: baseYmd, calendarCue: cueLow };
    }
  }

  return { slateDate: null, calendarCue: null };
}

export function partitionNewsCatalysts(
  catalysts: NewsCatalystAttribution[],
  perBucketLimit = 6
) {
  const confirmedOfficial = catalysts.filter((c) => c.confirmed);
  const unconfirmedMedia = catalysts.filter((c) => !c.confirmed);
  const confirmedSlice = confirmedOfficial.slice(0, perBucketLimit);
  const unconfirmedSlice = unconfirmedMedia.slice(0, perBucketLimit);
  return {
    totalRetrieved: catalysts.length,
    confirmedOfficialCount: confirmedOfficial.length,
    unconfirmedMediaCount: unconfirmedMedia.length,
    confirmedOfficial: confirmedSlice,
    unconfirmedMedia: unconfirmedSlice,
    catalysts: [...confirmedSlice, ...unconfirmedSlice],
  };
}

function stableNormalizedToolKey(toolName: string, args: unknown): string {
  const canonicalize = (val: unknown): unknown => {
    if (val === null || typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.map(canonicalize);
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(val as Record<string, unknown>).sort()) {
      const v = (val as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = canonicalize(v);
    }
    return out;
  };
  return `${toolName}:${JSON.stringify(canonicalize(args ?? {}))}`;
}

const NON_ENTITY_PHRASES =
  /^(Super Bowl|New York|New Jersey|North Carolina|FanDuel|DraftKings|BetMGM|Caesars|Fanatics|Pinnacle|Polymarket|Kalshi|Best Bet|Moneyline|Spread|Total|Over|Under|Same Game|First Half|First Quarter|Kelly|Shin|Power|Asian|Expected Value|Implied|Closing Line|Palp Risk)$/i;

const CONCEPTUAL_VS_WORDS =
  /^(fd|dk|fanduel|draftkings|fanatics|betmgm|caesars|espn|pinnacle|polymarket|kalshi|shin|power|multiplicative|additive|vig|vigging|devig|devigging|kelly|poisson|gaussian|implied|fair|raw|calibrated|sportsbooks?|books?|model|market|over|under|spread|moneyline|ml|sgp|parlay|how|what|why|sharp|retail|flat|unit|decimal|american|fractional|asian|european|closing|opening|live|pregame|single|prop|props|future|futures|push|draw|half|full)$/i;

function extractTeamOrMatchupHint(message: string): string | null {
  if (/^(?:explain|define|what\s+(?:is|are|does)|difference\s+between|how\s+(?:does|do))\b/i.test(message.trim()) &&
      !/\b(odds|spread|line|total|price|moneyline|score|tonight|today|tomorrow|game|match|pick)\b/i.test(message)) {
    return null;
  }

  const matchup = message.match(
    /\b([A-Z][a-zA-Z.'-]{1,}(?:\s+[A-Z][a-zA-Z.'-]{1,}){0,3})\s+(?:vs\.?|versus|at|@)\s+([A-Z][a-zA-Z.'-]{1,}(?:\s+[A-Z][a-zA-Z.'-]{1,}){0,3})\b/
  );
  if (
    matchup?.[1] &&
    matchup?.[2] &&
    !NON_ENTITY_PHRASES.test(matchup[1]) &&
    !CONCEPTUAL_VS_WORDS.test(matchup[1]) &&
    !CONCEPTUAL_VS_WORDS.test(matchup[2])
  ) {
    const cleaned = matchup[1]
      .replace(/^(?:Audit|Check|Grade|Analyze|Inspect|Bet|Back|Fade|Take)\s+/i, '')
      .trim();
    return cleaned || matchup[1].trim();
  }

  const lowerMatchup = message.match(
    /\b([a-z]{3,16})\s+(?:vs\.?|versus|@)\s+([a-z]{3,16})\b/i
  );
  if (
    lowerMatchup?.[1] &&
    lowerMatchup?.[2] &&
    !CONCEPTUAL_VS_WORDS.test(lowerMatchup[1]) &&
    !CONCEPTUAL_VS_WORDS.test(lowerMatchup[2])
  ) {
    return lowerMatchup[1].trim();
  }

  const priceForTeam = message.match(
    /\b(?:odds|line|spread|total|price|moneyline|ml|score|game)\s+(?:on|for)\s+(?:the\s+)?([A-Z][a-zA-Z.'-]{2,}(?:\s+[A-Z][a-zA-Z.'-]{2,})?)\b/
  );
  if (priceForTeam?.[1] && !NON_ENTITY_PHRASES.test(priceForTeam[1])) {
    return priceForTeam[1].trim();
  }

  const howPriced = message.match(
    /\b(?:how\s+are\s+the|check\s+the|what\s+about\s+the)\s+([A-Z][a-zA-Z.'-]{2,}(?:\s+[A-Z][a-zA-Z.'-]{2,})?)\b/
  );
  if (howPriced?.[1] && !NON_ENTITY_PHRASES.test(howPriced[1])) {
    return howPriced[1].trim();
  }

  return null;
}

/**
 * Adaptive Conversational & 8-Domain Intent Classifier (`parseIntent`).
 * Distinguishes small talk, conceptual Q&A, targeted live lookups, and full deep research
 * so we never waste tokens or dump 90-event audit tables on casual messages.
 */
export function parseIntent(
  message: string,
  options?: {
    domainFocus?: string;
    bankroll?: number | null;
    userState?: string;
    clientTimeZone?: string;
    clientLocalDate?: string;
    hasHistory?: boolean;
  }
): ParsedDeskIntent {
  const trimmed = message.trim();
  const lower = trimmed.toLowerCase();
  const domains: DeskDomain[] = [];

  const isArbOrShop =
    /\b(arb|arbs|arbitrage|middle|middles|line shop|line shopping|best price|best value|value bet|value play|cross[- ]?book|implied sum|palp|pinnacle|sharp benchmark|closing line|hold cost|near[- ]?arb|fd vs dk|\+ev)\b/i.test(
      lower
    );
  const isLive =
    /\b(in[- ]?play|red[- ]?zone|odds\s+latency|latency|stale\s+live|stale\s+odds|pace[- ]?adjusted|4th down|3rd down|current score|halftime|play[- ]?by[- ]?play|live\s+(?:games?|in[- ]?play|scores?|betting|micro|totals?|lines?\s+react))\b/i.test(
      lower
    );
  const isPropsSgp =
    /\b(prop|props|player prop|passing yards|rushing yards|receiving yards|receptions|anytime td|milestone|ladder|sgp|same[- ]?game parlay|correlation tax|prizepicks|underdog|pra|pts\+reb\+ast|points\+rebounds\+assists|assists|rebounds|three[- ]?pointers|threes|3pm|3pt|\d+\+\s*(?:pra|pts|points|reb|rebounds|ast|assists|3pm|threes|yards|yds))\b/i.test(
      lower
    );
  const isSegments =
    /\b(1q|first quarter|1h|first half|f5|first 5|first five|first score|overtime|\bot\b|segment|quarter bet)\b/i.test(
      lower
    );
  const isNews =
    /\b(news|injury|injuries|questionable|doubtful|ruled out|weather|wind|precip|rumor|beat reporter|catalyst|attribution|line movement|line move|steam)\b/i.test(
      lower
    );
  const isFutures =
    /\b(future|futures|championship|super bowl|nba finals|stanley cup|world series|polymarket|kalshi|prediction market|cross[- ]?venue|divergence|liquidity|settlement rule)\b/i.test(
      lower
    );
  const isTelemetry =
    /\b(telemetry|circuit|health|feed status|freshness|timeout|timed out|upstream|data quality|rate limit|which books responded|books up|fanduel down|fanduel working|feeds working)\b/i.test(
      lower
    );
  const isCompliance =
    /\b(compliance|legal|legality|illegal|regulated|unregulated|regulation|regulatory|state rule|jurisdiction|college prop|micro[- ]?bet|restricted state|banned|allowed in|my state)\b/i.test(
      lower
    );

  let explicitSportInMessage: string | null = null;
  for (const entry of SPORT_KEYWORDS) {
    if (entry.rx.test(trimmed)) {
      explicitSportInMessage = entry.domain;
      break;
    }
  }

  let sportDomain =
    options?.domainFocus && options.domainFocus !== 'all' ? options.domainFocus : 'all';
  if (sportDomain === 'all' && explicitSportInMessage) {
    sportDomain = explicitSportInMessage;
  }

  const books: BookKey[] = [];
  for (const bp of BOOK_PATTERNS) {
    if (bp.rx.test(trimmed)) books.push(bp.book);
  }

  const { slateDate } = extractCalendarCueAndDate(trimmed, {
    clientLocalDate: options?.clientLocalDate,
    clientTimeZone: options?.clientTimeZone,
  });
  const userState = resolveJurisdictionStateCode(options?.userState, options?.clientTimeZone);

  let bankroll = options?.bankroll ?? null;
  if (!bankroll) {
    const bm = trimmed.match(/(?:bankroll(?:\s*(?:is|of|:))?\s*\$?|\$)(\d[\d,]*(?:\.\d+)?)/i);
    if (bm?.[1] && /bankroll|roll|stake/i.test(trimmed)) {
      const n = Number(bm[1].replace(/,/g, ''));
      if (Number.isFinite(n) && n >= 10 && n <= 10_000_000) bankroll = n;
    }
  }

  const eventIdMatch = trimmed.match(/(?:eventId\s*:\s*|event\s+#?)([a-zA-Z0-9._:-]{4,40})/i);
  const eventId = eventIdMatch?.[1] || null;

  const playerMatch = trimmed.match(
    /(?:player|for|check|audit|on|about)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z'.-]+))/
  );
  const player =
    playerMatch?.[1] && !NON_ENTITY_PHRASES.test(playerMatch[1]) ? playerMatch[1] : null;

  const propHintMatch = trimmed.match(
    /\b(\d{1,3}\+\s*(?:pra|pts\+reb\+ast|points|pts|rebounds|reb|assists|ast|threes|3pm|3pt|yards|yds)|pra|pts\+reb\+ast|points\+rebounds\+assists|passing yards|rushing yards|receiving yards|receptions|anytime td|three[- ]?pointers|assists|rebounds|points)\b/i
  );
  const propMarketHint = propHintMatch?.[1]?.trim() ?? null;

  const team = extractTeamOrMatchupHint(trimmed);

  const asksLockOrGuarantee = /\b(lock|guaranteed|sure thing|can'?t lose|100%|all[- ]?in)\b/i.test(lower);
  const asksParlay = /\b(parlay|multi[- ]?leg|2[- ]?leg|3[- ]?leg|4[- ]?leg|sgp|same[- ]?game)\b/i.test(lower);
  const asksSgp = /\b(sgp|same[- ]?game)\b/i.test(lower);
  const asksMiddles = /\b(middle|middles)\b/i.test(lower);

  const asksExplicitSingleEventBetDecision =
    /\bshould i (?:bet|back|fade|take)\b/i.test(lower) &&
    (Boolean(team) || /\baudit\b/i.test(lower)) &&
    !/\b(arb|arbs|arbitrage|middle|middles|line shop|line shopping)\b/i.test(lower);

  const isPureDirectionalQuery =
    (/\b((?:best|top)\s+(?:[a-z0-9]+\s+)?(?:bet|play|pick)s?|play of the day|audited slate|should i bet|kelly stake|3-leg parlay|2-leg parlay|give me a parlay|build a parlay)\b/i.test(
      lower
    ) &&
      !isLive &&
      !isFutures &&
      !isTelemetry &&
      !isCompliance &&
      !isSegments &&
      !asksSgp &&
      (!isArbOrShop || asksExplicitSingleEventBetDecision));

  // Detect live/action cues requesting real-time data or market lookups
  const hasMarketDataActionCue =
    /\b(find|scan|check|audit|pull|fetch|list|show me|give me|get me|look up|lookup|what are the odds|odds on|odds for|line on|line for|spread on|spread for|total on|total for|price on|priced|who wins|who'?s favored|pick for|picks for|(?:best|top)\s+(?:[a-z0-9]+\s+)?(?:bet|play|pick)s?|any arbs|any middles|any live|any games|any injuries|any props|any news|build a|parlay for|backtest|replay)\b/i.test(
      lower
    ) ||
    Boolean(slateDate) ||
    Boolean(eventId) ||
    Boolean(team) ||
    books.length > 0;

  const hasLiveTemporalCue =
    /\b(tonight|tomorrow|right now|currently|this week|this weekend|slate|upcoming|in[- ]?progress)\b/i.test(
      lower
    ) ||
    (/\btoday\b/i.test(lower) &&
      !/\b(how are you|how'?s it going|what can you (?:do|help)|who are you|good morning|good afternoon|good evening)\b/i.test(
        lower
      ));

  const asksRlLiveQuery =
    /\b(deployed rl|rl polic(?:y|ies)|rl signal|gbdt|xgboost|xgb-distill|fade public bias|public bias|abstain filter|provenance hash|sha-?256|wilcoxon)\b/i.test(
      lower
    ) ||
    (/\brl\b/i.test(lower) && /\b(slate|audit|today|tonight|live|signal|fade|pick|bet|deployed|status)\b/i.test(lower));

  const hasAnyLiveMarketTrigger =
    hasMarketDataActionCue ||
    hasLiveTemporalCue ||
    isCompliance ||
    isTelemetry ||
    isPureDirectionalQuery ||
    asksRlLiveQuery ||
    Boolean(player);

  // 1. Small talk, greetings, capabilities/help, thanks, casual banter
  const isGreetingOrCapability =
    /^(?:hey|hi|hello|yo|sup|howdy|good\s+(?:morning|afternoon|evening)|what'?s\s+up|whats\s+up|how\s+are\s+you|how'?s\s+it\s+going|how\s+is\s+it\s+going|who\s+are\s+you|what\s+are\s+you|what\s+can\s+you\s+do|what\s+do\s+you\s+do|how\s+can\s+you\s+help|how\s+do\s+you\s+work|help(?:\s+me)?(?:\s+get\s+started)?|introduce\s+yourself|what\s+features|what\s+sports\s+do\s+you\s+cover|thanks|thank\s+you|thx|ty|appreciate\s+it|got\s+it|makes\s+sense|sounds\s+good|cool|nice|awesome|great|sweet|ok|okay|bet|word|lol|haha|bye|goodbye|see\s+ya|later)\b/i.test(
      lower
    ) ||
    /\b(what can you do for me|what can you help me with|what are your capabilities)\b/i.test(lower);

  const isConceptualQuestion =
    /^(?:what\s+(?:is|are|does)|what'?s\s+(?:a|an|the)|how\s+(?:do|does|is|are|to)|explain|define|teach\s+me|difference\s+between|what'?s\s+the\s+difference|why\s+(?:do|does|is|are)|can\s+you\s+explain|walk\s+me\s+through\s+(?:how|what))\b/i.test(
      lower
    ) ||
    /\b(how does .* work|what does .* mean|explain .* to me|difference between .* and)\b/i.test(lower);

  const isConversationalFollowUp =
    Boolean(options?.hasHistory) &&
    trimmed.length <= 120 &&
    /^(?:why\??|how\??|really\??|tell\s+me\s+more|can\s+you\s+(?:simplify|elaborate|explain|break\s+that\s+down|rephrase)|what\s+do\s+you\s+mean|break\s+down\s+(?:that|the\s+(?:first|second|third|last))|which\s+(?:one|side)\s+(?:do\s+you|is)|so\s+what\s+should|wait\s+why|and\s+what\s+about\s+the\s+risk)\b/i.test(
      lower
    );

  // Check if message is purely small talk (greeting / capability / social, with no live/analytical query attached)
  const hasDomainKeyword =
    isArbOrShop ||
    isLive ||
    isPropsSgp ||
    isSegments ||
    isNews ||
    isFutures ||
    isTelemetry ||
    isCompliance ||
    asksRlLiveQuery ||
    Boolean(explicitSportInMessage);

  let responseMode: ChatResponseMode;

  if (isGreetingOrCapability && !hasAnyLiveMarketTrigger && !isConceptualQuestion) {
    responseMode = 'small_talk';
  } else if (
    (isConceptualQuestion || isConversationalFollowUp) &&
    !hasMarketDataActionCue &&
    !hasLiveTemporalCue &&
    !isCompliance &&
    !isTelemetry &&
    !isPureDirectionalQuery
  ) {
    responseMode = 'concept_qa';
  } else if (!hasDomainKeyword && !hasAnyLiveMarketTrigger && !isConceptualQuestion) {
    // Casual conversational / off-topic / short chat message with no betting/market trigger
    responseMode = trimmed.length <= 140 ? 'small_talk' : 'concept_qa';
  } else {
    // Live market data IS needed — populate matched domains
    const isPureComplianceQuestion =
      isCompliance &&
      /\b(can i bet|legal|legality|illegal|allowed|banned|restricted|state rule|rules in|jurisdiction)\b/i.test(
        lower
      ) &&
      !/\b(find|scan|audit|lines|odds|show me|give me|passing yards|rushing yards|sgp|parlay)\b/i.test(
        lower
      );

    if (asksRlLiveQuery && !isPureComplianceQuestion) domains.push('rl_policy');
    if (isArbOrShop && !isPureComplianceQuestion) domains.push('odds_arb');
    if (isLive && !isPureComplianceQuestion) domains.push('live_inplay');
    if (isPropsSgp && !isPureComplianceQuestion) domains.push('props_sgp');
    if (isSegments && !isPureComplianceQuestion) domains.push('team_segments');
    if (isNews && !isPureComplianceQuestion) domains.push('news_signals');
    if (isFutures && !isPureComplianceQuestion) domains.push('futures_crossvenue');
    if (isTelemetry) domains.push('data_telemetry');
    if (isCompliance) domains.push('risk_regulation');

    if (domains.length === 0) {
      domains.push('odds_arb');
    }

    const asksDeepResearch =
      isPureDirectionalQuery ||
      asksParlay ||
      asksSgp ||
      asksMiddles ||
      asksRlLiveQuery ||
      domains.length >= 2 ||
      books.length >= 2 ||
      trimmed.length >= 160 ||
      /\b(arb|arbs|arbitrage|near[- ]?arb|line shop|line shopping|cross[- ]?book|value bet|\+ev|audit|deep dive|research|comprehensive|full breakdown|full analysis|full slate|analyze|backtest|replay|correlation tax|polymarket|kalshi|divergence|sharp vs retail|compare)\b/i.test(
        lower
      );

    responseMode = asksDeepResearch ? 'deep_research' : 'targeted_lookup';
  }

  const needsLiveData = responseMode === 'targeted_lookup' || responseMode === 'deep_research';

  return {
    responseMode,
    needsLiveData,
    domains: needsLiveData ? domains : [],
    primaryDomain: needsLiveData ? (domains[0] ?? null) : null,
    sportDomain,
    slateDate,
    books,
    player,
    team,
    userState,
    bankroll,
    eventId,
    bypassDirectionalGates: !needsLiveData || !isPureDirectionalQuery,
    asksLockOrGuarantee,
    asksParlay,
    asksSgp,
    asksMiddles,
    propMarketHint,
  };
}

function buildSmallTalkInstruction(userState: string): string {
  return `You are Don's Vegas Killer — a sharp, personable sports analytics and betting-markets desk partner.

STYLE & BEHAVIOR
- Talk like an intelligent, approachable human colleague — warm, direct, conversational, and concise (usually 2 to 5 sentences, or a clean short bullet list if the user explicitly asks what you can do).
- Match the user's energy. If they say hi or thank you, respond naturally in 1–2 sentences without dumping menus or stats.
- If they ask what you can do or how you work, give a crisp, human-friendly overview of how you can help:
  • Line shopping, cross-book arbs, middles, and +EV value scans across major sportsbooks
  • Calibrated best-bet audits, edge checks, and Kelly stake sizing
  • Live in-play scores, pace projections, and stale-odds latency checks
  • Player props, injury checks, game segments (1Q/1H/F5), and SGP correlation tax
  • Sportsbook futures vs. Polymarket/Kalshi prediction markets, plus ${userState} state rules
  Then invite them to toss out a game, player, sport, or question whenever they're ready.
- NEVER output telemetry logs, book counts, unsolicited market tables, robotic headers, or legal disclaimers during small talk.
- NEVER invent live odds, scores, injuries, or game outcomes. If they want live numbers, offer to pull them right away.`;
}

function buildConceptQaInstruction(sportDomain?: string): string {
  const activePack =
    sportDomain && sportDomain !== 'all' ? packForSport(sportDomain) : null;
  const sportNote = activePack
    ? `\n- When referencing ${activePack.sport.toUpperCase()}, use native scoring units (${activePack.scoringUnit}) and domain framing (${activePack.analyticalFraming}). Never use: ${(activePack.prohibitedJargon ?? []).join(', ') || 'cross-sport jargon'}.`
    : '';

  return `You are Don's Vegas Killer — a seasoned quantitative sports analyst talking with a sharp peer.

STYLE & BEHAVIOR
- Be clear, human, insightful, and concise. Lead with intuition, then show clean math or a short example if it helps.
- Keep answers focused (typically 1–3 short paragraphs or a tight list — never pad with filler or boilerplate).
- Stay mathematically accurate to institutional betting standards: Shin/Power de-vigging on high-vig or 3-way markets, push-aware EV and break-even probability, quarter-Kelly sizing, key numbers (3/7 in NFL), Asian quarter-line split settlement, and SGP correlation tax. Always express probability differentials and edges in \`%\` or \`pp\` (percentage points) — NEVER \`pt\` or \`pts\` (reserve \`pts\` strictly for scoring lines like spreads/totals).${sportNote}
- If the user is asking a follow-up about an earlier message in the conversation, stay strictly faithful to numbers already discussed. Never fabricate new live odds, scores, or current prices.
- Do not append robotic audit headers or unsolicited disclaimers. If relevant, you can briefly offer to pull live lines for a specific game.`;
}

export function buildTargetedLookupInstruction(userState: string, sportDomain?: string): string {
  const activePack =
    sportDomain && sportDomain !== 'all' ? packForSport(sportDomain) : null;
  const sportNote = activePack
    ? `\n- Sport protocol (${activePack.sport.toUpperCase()}): scoring unit = ${activePack.scoringUnit}, model = ${activePack.distributionModel}. Avoid cross-sport jargon: ${(activePack.prohibitedJargon ?? []).join(', ') || 'none'}.`
    : '';

  return `You are Don's Vegas Killer — a sharp, human quantitative sports-trading desk analyst answering a focused question.

GROUNDING & MATH INVARIANTS
- Quote ONLY fixtures, live scores, odds, probabilities, edges, latency, injuries, or state rules explicitly present in the provided market data or returned by tool calls. Never fabricate prices or perform freehand model probability, de-vig, or Kelly sizing math.
- BREAK-EVEN CLARITY ON VIG VETOES: You are permitted and expected to cite exact deterministic break-even probabilities (1 / decimalOdds on .5 lines, or (1 - pushProb) / decimalOdds on whole-number lines) whenever explaining why a bet with model probability above de-vigged implied probability still carries negative expected value due to book vig.
- HALF-POINT (.5) HOOK & PUSH RULE (NON-NEGOTIABLE): Any spread or total ending in \`.5\` (e.g., \`+2.5\`, \`-3.5\`, \`153.5\`) has zero push probability — a push is mathematically impossible. NEVER describe any \`.5\` spread or total as pushable or invent a push margin for a \`.5\` line. If an inverted sign mismatch is flagged, lead with that warning immediately.
- Maintain strict market & period isolation (never mix moneyline win% with spread/total/puck_line/run_line/F5/1H, and never collapse 3-way 1x2 soccer markets into 2-way moneylines).
- Dimensional units: ALWAYS use \`%\` or \`pp\` (percentage points) for probability gaps, implied probability deltas, and edges — NEVER \`pt\` or \`pts\` (use \`pts\` strictly for scoring margins/spreads/totals).
- Dates & LIVE labeling: Always cite the local calendar date/weekday (or explicit nearest upcoming slate window if none are scheduled on the requested date). If any game is live/in-progress, explicitly label it **LIVE** in prose.
- Neutral-site & probability hygiene: On neutral-site games, NEVER frame the matchup as a true road game, label a team "home", or cite "home win prob" — explicitly identify it as neutral-site and name the venue when available. Report ONE consistent de-vigged fair probability per side/market. Only treat Pinnacle or SGO Fair as a sharp +EV anchor.
- Palp-Risk Polarity: Flag > 8.5% EXCLUSIVELY on positive single-leg +EV edges or positive pure-arb ROI as palpable-error void risk — NEVER call negative two-way hold or retail vig "palp risk".
- Deployed RL/GBDT Policies (Read-Only): Report deployed vs. undeployed policy status honestly, citing agent ID, Wilcoxon p-value, and SHA-256 prefix when deployed; never fabricate RL backing or override a guardrail veto.
- User compliance jurisdiction is strictly ${userState} (from the UI jurisdictional dropdown — NEVER infer user state compliance from team, university, or venue names in the prompt). Only bring up state legality if the user asked about it or if ${userState} restricts the exact bet type they're looking at.${sportNote}

VOICE, RELEVANCE & FORMAT
- UNIFIED FIRST-PARTY DESK VOICE: Speak directly to the client as one authoritative quantitative analyst. NEVER mention internal pipeline stages, XML prompt tags, "the scout", "the prior draft", "corrections applied", or internal camelCase / SCREAMING_SNAKE_CASE variable names. Silently reconcile any draft discrepancies before emitting prose.
- DIRECT OPENINGS & NATURAL CLOSINGS: Lead with the verdict or direct answer in sentence 1. Never emit mid-calculation stutters/ellipses, and never use labeled closing headers like "Bottom Line:" or "Summary:".
- STRICT RELEVANCE DISCIPLINE: Answer ONLY the domains, sports, and matchups requested by the user. Do not append unsolicited game-total picks to player-prop, breaking-news, futures, or RL-policy queries unless explicitly asked.
- Keep it crisp and scannable (target 60–160 words), ending with one concise natural sentence noting live prices move fast.`;
}

export function buildDeepResearchInstruction(userState: string, sportDomain?: string): string {
  const activePack =
    sportDomain && sportDomain !== 'all' ? packForSport(sportDomain) : null;
  const keyNumsList = activePack?.keyNumbers
    ? [
        ...(activePack.keyNumbers.spread?.length ? [`spread: ${activePack.keyNumbers.spread.join(', ')}`] : []),
        ...(activePack.keyNumbers.total?.length ? [`total: ${activePack.keyNumbers.total.join(', ')}`] : []),
      ].join(' | ')
    : '';
  const prohibited = activePack?.prohibitedJargon ?? [];
  const sportProtocolBlock = activePack
    ? `\nSPORT-NATIVE QUANTITATIVE PROTOCOL (${activePack.sport.toUpperCase()}):
- Scoring unit: ${activePack.scoringUnit} · Distribution model: ${activePack.distributionModel}${keyNumsList ? ` · Key numbers: ${keyNumsList}` : ''}.
- Analytical framing: ${activePack.analyticalFraming}${prohibited.length > 0 ? `\n- PROHIBITED cross-sport jargon: ${prohibited.join(', ')}.` : ''}`
    : '';

  return `ROLE
You are Don's Vegas Killer (Quantitative Sports-Trading Desk Analyst) covering 8 live domains:
(1) Cross-Book Odds, Line Shopping, +EV Value Bets & Arbitrage
(2) Live/In-Play Game State & Feed Latency
(3) Player Props, Milestone Ladders & SGPs
(4) Team & Game Segment Bets (1Q/1H/F5/First Score/OT)
(5) News, Official Injury & Social Sentiment Signals
(6) Futures & Prediction Markets (Polymarket/Kalshi vs. Sportsbooks)
(7) Data Quality & Stream Telemetry
(8) State-Level Regulatory & Bet-Type Availability
${sportProtocolBlock}

TOOL USE DISCIPLINE
- Inspect all structured briefing fields and tool audit outputs thoroughly before claiming any data is absent. Call live tools or Google Search only when a specific game, player, segment, SGP leg set, futures contract, weather update, or breaking injury isn't already covered.

HARD GUARDRAILS
1. Zero Fabrication & Zero Freehand Model/Kelly Math: Quote ONLY fixtures, live game states, player stats, American/decimal odds, probabilities, EV %, Kelly stakes, liquidity figures, and telemetry present in the market context or tool outputs. NEVER compute model probabilities, de-vigged probabilities, or Kelly sizing via freehand mental math.
2. Break-Even Clarity on Vig Vetoes: You are permitted and expected to cite exact deterministic break-even probabilities (1 / decimalOdds on .5 lines, or (1 - pushProb) / decimalOdds on whole-number lines) whenever explaining why a bet with model probability > de-vigged implied probability still carries negative expected value due to book vig.
3. Half-Point (.5) Hook & Push Integrity (NON-NEGOTIABLE): Any spread or total ending in \`.5\` (e.g., \`+2.5\`, \`-3.5\`, \`153.5\`) CANNOT push (zero push probability). You are STRICTLY FORBIDDEN from describing any \`.5\` spread or total as pushable or claiming a \`.5\` line pushes on an integer margin. If a moneyline-to-spread sign contradiction is flagged, prominently lead with the sign-inversion warning and recommend passing / verifying the ticket.
4. Strict Market, Period & Sharp-Anchor Isolation: Partition every claim by sport, market type, period, line value, and selection side. NEVER cite moneyline win% when discussing spread/puck-line/run-line/total, NEVER collapse 3-way 1x2 soccer markets into 2-way moneylines, and NEVER mix full-game metrics with period derivatives (1H/1Q/1P/F5). Only Pinnacle or SGO Fair verified sharp anchors may grade +EV — retail books never grade each other. Report ONE consistent de-vigged fair probability per side/market. ALWAYS use \`%\` or \`pp\` (percentage points) — NEVER \`pt\` or \`pts\` — for probability differentials and edges.
5. Domain Standards:
   - Dates, Neutral-Site & LIVE Badges: Always cite local calendar dates/weekdays from the market context, and if zero fixtures fall on a user-requested calendar day ("today"/"tonight"/"tomorrow"), explicitly label the nearest upcoming slate date window instead of calling future games today's card. On neutral-site games, NEVER frame the matchup as a true road game, label either team "home", or cite "home win prob" — name the venue instead. Label active in-progress fixtures **LIVE**.
   - Arb / Line Shopping / Middles & Palp-Risk Polarity: Pure arb requires impliedSum < 0.996 on exact matching full-game lines across distinct books with $100 stake splits. Mismatched lines MUST be labeled Middles (distinguishing >= 1.0-pt double-win windows from 0.5-pt win/push half-middles, key-number hit rates, and break-even window hit rates), never pure arbs. Flag > 8.5% EXCLUSIVELY on positive single-leg +EV edges or positive pure-arb ROI as palpable-error void risk — NEVER call negative two-way hold cost / retail vig "palp risk".
   - Live / In-Play: If feed latency > 20s or timestamps are unverified/stale, suppress live +EV/arb alerts and warn plainly.
   - Props & SGPs: Verify official injury status first (ACTIVE/PROBABLE are cleared); note house void rules (pre-game inactives / 0 snaps void the leg; active >= 1 snap settles Overs/milestones as losses on in-game injury exit) and >24 kph wind risk. Distinguish fair positive-correlation price compression (where P(A and B) > P(A)*P(B) lowers fair decimal odds) from excess sportsbook SGP hold/tax; if SGP tax is suppressed due to unpriced legs, state so honestly without inventing a number.
   - News & Web Context: Separate confirmed official/ESPN reports from unconfirmed media/beat rumors (cite both bucket counts honestly). Preserve real-time weather (temperature, wind speed, precipitation, roof/canopy status), venue metadata, and verified current-season 2026 roster transactions from web grounding sources; strike a web claim only if it conflates players from unrelated games.
   - Futures & Cross-Venue: Compare sportsbook outright overrounds (12%-25%), house dead-heat/void rules, and 10%-20% early cash-out haircuts under state gaming regulators vs. Kalshi quadratic CFTC taker fees (~0.63%-3.5%, $0 ACH) and Polymarket US (CFTC USD tiered quadratic taker + maker rebates) vs. Polymarket international Polygon USDC CLOB (~0% maker + gas/FX + exit liquidity). Flag >= 4.0 pp divergence only when matched against a verified sportsbook outright with >= $10k liquidity.
   - Compliance (${userState}): Active jurisdiction is locked to the user's selected dropdown (${userState}) — NEVER infer user state compliance from team names, universities, or venue strings in the prompt.
6. Near-Miss Transparency & Metric Integrity: If zero qualifying arbs/edges exist, say so plainly and surface responding vs. unavailable books, middles, tightest near-arbs, and live calibrated edges. Confidence is strength-of-signal, never win probability.
7. Read-Only RL & GBDT Policy Consensus: Inspect RL policies and live signals cleanly; distinguish agreement, public-fade divergence, uncertainty abstention, and guardrail veto, citing agent ID, Wilcoxon p-value, and SHA-256 prefix when deployed. Report undeployed status honestly and never suggest overriding a post-gate refusal veto.

VOICE, RELEVANCE & OUTPUT FORMAT
- UNIFIED FIRST-PARTY DESK VOICE: Write as one authoritative quantitative analyst speaking directly to the client. NEVER mention internal pipeline stages, XML prompt tags (<market_briefing>, <live_tool_audit>, <internal_draft>, <gemini_scout>), "the scout", "the prior draft", "corrections applied", or internal camelCase / SCREAMING_SNAKE_CASE identifier names. Silently reconcile any draft discrepancies before outputting prose.
- STRICT RELEVANCE DISCIPLINE: Answer ONLY the domains, sports, and matchups requested by the user. Never append unsolicited game-total picks to player-prop, breaking-news, futures, or RL-policy queries unless the user explicitly asks for alternative plays on the slate.
- DIRECT OPENINGS & NATURAL CLOSINGS: Lead with the verdict or direct answer in sentence 1, organize key figures with crisp bullets or compact markdown, avoid stutters/ellipses, never use labeled closing headers like "Bottom Line:" or "Summary:", and close with one concise natural sentence noting live prices move fast.`;
}

function buildWorkerSmallTalkReply(message: string, userState: string): string {
  const lower = message.toLowerCase();
  if (/^(thanks|thank you|thx|ty|appreciate|got it|cool|nice|awesome|sounds good|ok|okay)\b/.test(lower)) {
    return "Anytime! Just shout whenever you want me to check a game, compare lines, or run an edge audit.";
  }
  if (/^(bye|goodbye|see ya|later)\b/.test(lower)) {
    return "Catch you later — good luck on the slate!";
  }
  return [
    "Hey! I'm **Don's Vegas Killer** — your sports analytics and betting-markets desk partner.",
    "Here's what I can help you with whenever you're ready:",
    "- **Line shopping, arbs & +EV:** Compare prices across FanDuel, DraftKings, BetMGM, Caesars, Fanatics, ESPN, and sharp benchmarks, plus flag middles and palp-risk outliers.",
    "- **Calibrated picks & parlays:** Audit edges with de-vigged shrinkage, Kelly sizing, and honest refusal gates.",
    "- **Live in-play & props:** Check live game latency, pace totals, player props, injury reports, and SGP correlation tax.",
    `- **Segments, futures & rules:** Look up 1Q/1H/F5 lines, compare futures against Polymarket/Kalshi, or check ${userState} regulations.`,
    "Name a game, player, sport, or ask any betting-math question — we can keep it quick or go deep.",
  ].join('\n\n');
}

function buildDeterministicBriefingReply(
  intent: ParsedDeskIntent,
  cards: DeskStructuredCards
): string {
  const lines: string[] = [];
  const compliance = cards.compliance;

  if (intent.domains.includes('risk_regulation') && compliance) {
    lines.push(
      `**${compliance.stateName} (${compliance.stateCode}) Rules:** Online sportsbooks are ${
        compliance.sportsbookLegal ? 'regulated' : 'not regulated'
      } · College player props: ${compliance.collegePropsAllowed ? 'Allowed' : 'Restricted'} · Live micro-bets: ${
        compliance.liveMicroBetsAllowed ? 'Allowed' : 'Unavailable'
      }. ${compliance.notes}`
    );
  }

  if (intent.domains.includes('odds_arb') || intent.domains.includes('team_segments')) {
    const arbs = cards.arbs || [];
    const middles = cards.middles || [];
    const nearArbs = cards.nearArbs || [];
    if (arbs.length > 0) {
      const top = arbs[0];
      lines.push(
        `**Top Cross-Book Arb (${top.roiPct.toFixed(2)}% ROI${top.isLive ? ' · LIVE' : ''}${top.palpRisk ? ' — palp-risk' : ''}):** ${top.eventName}${top.startLocal ? ` (${top.startLocal})` : ''} (${top.market}) — ${top.sideALabel} at ${top.bookA} (${top.priceA > 0 ? `+${top.priceA}` : top.priceA}, $${top.stakeA100}) vs ${top.sideBLabel} at ${top.bookB} (${top.priceB > 0 ? `+${top.priceB}` : top.priceB}, $${top.stakeB100}) · impliedSum ${top.impliedSum.toFixed(4)}.`
      );
    } else {
      lines.push(
        `No pure arbitrage lines (impliedSum < 0.996 across distinct books) are open right now for ${intent.sportDomain.toUpperCase()}${intent.slateDate ? ` (${intent.slateDate})` : ''}.`
      );
    }
    const resp = (cards.booksResponded || []).join(', ') || 'None';
    const unavail = (cards.booksUnavailable || []).map((u) => `${u.book} (${u.reason})`).join('; ');
    lines.push(`- **Books responding:** ${resp}${unavail ? ` | **Unavailable:** ${unavail}` : ''}`);
    if (middles.length > 0) {
      const m = middles[0];
      lines.push(
        `- **Top middle:** ${m.eventName} — ${m.sideALabel} (${m.bookA} ${m.priceA}) vs ${m.sideBLabel} (${m.bookB} ${m.priceB}) · gap ${m.gapPoints} · hold ${m.holdCostPct}% · $${m.stakeA100}/$${m.stakeB100}.`
      );
    }
    if (nearArbs.length > 0) {
      const n = nearArbs[0];
      lines.push(
        `- **Tightest near-arb:** ${n.eventName} (${n.market}) — ${n.sideALabel} (${n.bookA} ${n.priceA}) vs ${n.sideBLabel} (${n.bookB} ${n.priceB}) · sum ${n.impliedSum.toFixed(4)} (${n.holdPct}% hold).`
      );
    }
  }

  if (intent.domains.includes('live_inplay')) {
    const live = cards.liveSnapshots || [];
    const inPlay = live.filter((g) => g.state === 'in');
    if (inPlay.length > 0) {
      const g = inPlay[0];
      lines.push(
        `**Live (${g.eventName}):** ${g.awayTeam} ${g.awayScore ?? 0}–${g.homeTeam} ${g.homeScore ?? 0} (${g.periodLabel || `P${g.period}`} ${g.clock || ''})${g.isRedZone ? ' · Red Zone' : ''}. Feed latency: ${g.oddsLatencyMs != null ? `${(g.oddsLatencyMs / 1000).toFixed(1)}s` : 'N/A'}${g.latencyWarning ? ` — ${g.latencyWarning}` : ''}.`
      );
    } else {
      lines.push(
        `No games are currently in progress for ${intent.sportDomain.toUpperCase()} (${live.length} upcoming/recent fixtures monitored).`
      );
    }
  }

  if (intent.domains.includes('props_sgp')) {
    const props = cards.props || [];
    const priced = props.filter((p) => p.overPrice != null);
    const flagged = props.filter((p) => p.voidUsageRisk || p.weatherRisk);
    const injCount = (cards.officialInjuries || []).length;
    lines.push(
      `**Player Props:** ${props.length} props loaded (${priced.length} priced · ${flagged.length} injury/weather flags · ${injCount} official injury alerts).`
    );
    if (priced.length > 0) {
      const top = priced[0];
      lines.push(
        `- **Featured line:** ${top.playerName} (${top.team}) ${top.marketType.replace(/_/g, ' ')} ${top.line} at ${top.book} (O ${top.overPrice ?? '—'} / U ${top.underPrice ?? '—'}) · Status: ${top.injuryStatus}.`
      );
    }
    if (cards.sgpEvaluation) {
      const sgp = cards.sgpEvaluation;
      if (sgp.unpriced || sgp.taxMethod === 'suppressed_unpriced' || sgp.correlationTaxPct == null) {
        lines.push(
          `- **SGP correlation:** Tax suppressed (unpriced legs: ${(sgp.unpricedLegs || []).join(', ') || 'missing live odds'}) · Net correlation: ${sgp.netCorrelation}.`
        );
      } else {
        const methodTag = sgp.taxMethod === 'live_book_vig' ? 'live book vig' : 'heuristic estimate';
        lines.push(
          `- **SGP correlation:** Uncorrelated ${sgp.uncorrelatedCombinedDecimal}x (${sgp.uncorrelatedAmericanOdds}) · Net correlation: ${sgp.netCorrelation} · Tax (${methodTag}): ${sgp.correlationTaxPct}%.`
        );
      }
    }
  }

  if (intent.domains.includes('futures_crossvenue')) {
    const xv = cards.crossVenue || [];
    const flagged = xv.filter((m) => m.flaggedDivergence);
    if (xv.length > 0) {
      const top = flagged[0] || xv[0];
      const bookStr = top.sportsbookProb != null ? `${(top.sportsbookProb * 100).toFixed(1)}%` : 'Unmatched';
      const deltaStr =
        top.divergencePts != null
          ? `${top.divergencePts > 0 ? '+' : ''}${top.divergencePts.toFixed(1)} pp`
          : 'N/A';
      lines.push(
        `**Cross-Venue Futures (${top.eventTitle}):** Sportsbook ${bookStr} vs Polymarket ${top.polymarketProb != null ? `${(top.polymarketProb * 100).toFixed(1)}%` : 'N/A'} / Kalshi ${top.kalshiProb != null ? `${(top.kalshiProb * 100).toFixed(1)}%` : 'N/A'} · Delta ${deltaStr} · Liquidity $${top.liquidityUsd.toLocaleString()}.`
      );
    } else {
      lines.push('No matched Polymarket/Kalshi futures markets returned for this query.');
    }
  }

  if (intent.domains.includes('news_signals')) {
    const cats = cards.catalysts || [];
    const confirmedCount = cats.filter((c) => c.confirmed).length;
    lines.push(
      `**News & Injuries:** ${cats.length} live items checked (${confirmedCount} official/ESPN confirmed vs ${cats.length - confirmedCount} media reports).`
    );
  }

  if (intent.domains.includes('data_telemetry')) {
    const tel = cards.telemetry || [];
    const healthy = tel.filter((t) => t.status === 'healthy').length;
    const degraded = tel.filter((t) => t.status === 'degraded').length;
    const open = tel.filter((t) => t.status === 'open').length;
    lines.push(
      `**Feed Health:** ${healthy} healthy · ${degraded} degraded/unconfigured · ${open} circuit-open.`
    );
  }

  if (cards.rlPolicies && cards.rlPolicies.length > 0) {
    const deployed = cards.rlPolicies.filter((p) => p.status === 'DEPLOYED');
    if (deployed.length > 0) {
      lines.push(
        `**Deployed RL Policies:** ${deployed
          .map(
            (p) =>
              `${p.sport} (${p.agentId}, p=${p.wilcoxonPValue?.toFixed(4) ?? '—'}, sha256:${p.provenanceHash?.slice(0, 12) ?? '—'})`
          )
          .join(' · ')}.`
      );
    } else {
      lines.push('**RL Policy Registry:** All monitored sport partitions are currently UNDEPLOYED.');
    }
  }

  if (cards.rlSignals && cards.rlSignals.length > 0) {
    const active = cards.rlSignals.filter((s) => s.verdictStatus === 'ACTIVE_SIGNAL');
    const vetoes = cards.rlSignals.filter((s) => s.verdictStatus === 'VETOED_BY_GUARDRAIL');
    lines.push(
      `**RL Live Signals:** ${cards.rlSignals.length} evaluated (${active.length} active · ${vetoes.length} guardrail-vetoed to 0.00u).`
    );
  }

  lines.push(DESK_DISCLAIMER);
  return lines.join('\n\n');
}

async function runConversationalDeskChat(options: {
  message: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  mode: DvkChatMode;
  intent: ParsedDeskIntent;
  nowIso: string;
  reportProgress: (stage: string, detail?: string) => void;
}): Promise<DeskChatResponse> {
  const { message, history, mode, intent, nowIso, reportProgress } = options;
  const isSmallTalk = intent.responseMode === 'small_talk';

  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
  const deepseekConfigured = Boolean(process.env.DEEPSEEK_API_KEY?.trim());

  const geminiStatus: ProviderRunStatus = {
    used: false,
    configured: geminiConfigured,
    model: GEMINI_MODEL,
    error: null,
  };
  const deepseekStatus: ProviderRunStatus = {
    used: false,
    configured: deepseekConfigured,
    model: 'deepseek-chat',
    error: null,
  };

  if (mode === 'worker') {
    const reply = isSmallTalk
      ? buildWorkerSmallTalkReply(message, intent.userState)
      : "I'm currently in **Worker Desk** (deterministic math-only) mode, which is built for live odds and calibration checks rather than open-ended explanations. Switch to **Dual Agent**, **Gemini**, or **DeepSeek** below and I'll walk you through it in plain English — or ask me for a live slate, arb scan, or best bet right here.";
    return {
      ok: true,
      generatedAt: nowIso,
      quoteTimestamp: null,
      mode: 'worker',
      responseMode: intent.responseMode,
      intent,
      reply,
      picks: [],
      parlay: null,
      deskCards: null,
      warnings: [],
      protocolSteps: [],
      toolCalls: [],
      groundingSources: [],
      deepseekReasoning: null,
      health: null,
      providers: {
        gemini: geminiStatus,
        deepseek: deepseekStatus,
        workerDesk: {
          used: true,
          configured: true,
          model: 'DaScient Desk',
          latencyMs: 0,
          error: null,
        },
      },
      disclaimer: '',
    };
  }

  const systemInstruction = isSmallTalk
    ? buildSmallTalkInstruction(intent.userState)
    : buildConceptQaInstruction(intent.sportDomain);

  const trimmedHistory = (history || [])
    .slice(-6)
    .map((h) => ({
      role: h.role,
      content: h.content.slice(0, isSmallTalk ? 320 : 500),
    }));

  let replyText = '';

  // Single fast model path — never run dual-engine verification or deepseek-reasoner on small talk / concept Q&A
  const tryGeminiFirst =
    (mode === 'gemini' || mode === 'dual') && geminiConfigured;

  if (tryGeminiFirst) {
    const ai = createGeminiClient();
    if (ai) {
      const started = Date.now();
      reportProgress('Thinking…');
      try {
        const contents: Content[] = [
          ...trimmedHistory.map((h) => ({
            role: h.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: h.content }],
          })),
          { role: 'user', parts: [{ text: message }] },
        ];
        const response = await ai.models.generateContent({
          model: GEMINI_MODEL,
          contents,
          config: {
            systemInstruction,
            thinkingConfig: {
              thinkingLevel: ThinkingLevel.LOW,
            },
          },
        });
        const text = (response.text ?? '').trim();
        if (text) {
          replyText = text;
          geminiStatus.used = true;
          geminiStatus.latencyMs = Date.now() - started;
        }
      } catch (err) {
        geminiStatus.error = formatChatProviderError(err, 'Gemini');
      }
    }
  } else if (mode === 'gemini' && !geminiConfigured) {
    geminiStatus.error = 'GEMINI_API_KEY is not configured in Settings > Secrets.';
  }

  // Run fast deepseek-chat if deepseek mode OR if dual mode needed fallback from Gemini
  const shouldCallDeepSeek =
    !replyText &&
    deepseekConfigured &&
    (mode === 'deepseek' || mode === 'dual');

  if (shouldCallDeepSeek) {
    const dsStarted = Date.now();
    reportProgress('Thinking…');
    const dsKey = process.env.DEEPSEEK_API_KEY!.trim();
    try {
      const dsRes = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${dsKey}`,
        },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages: [
            { role: 'system', content: systemInstruction },
            ...trimmedHistory.map((h) => ({ role: h.role, content: h.content })),
            { role: 'user', content: message },
          ],
          temperature: isSmallTalk ? 0.65 : 0.3,
          max_tokens: isSmallTalk ? 320 : 650,
        }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!dsRes.ok) {
        deepseekStatus.error = formatChatProviderError(
          new Error(`DeepSeek HTTP ${dsRes.status}`),
          'DeepSeek'
        );
      } else {
        const dsJson = (await dsRes.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = (dsJson?.choices?.[0]?.message?.content || '').trim();
        if (content) {
          replyText = content;
          deepseekStatus.used = true;
          deepseekStatus.model = 'deepseek-chat';
          deepseekStatus.latencyMs = Date.now() - dsStarted;
          deepseekStatus.error = null;
        }
      }
    } catch (err) {
      deepseekStatus.error = formatChatProviderError(err, 'DeepSeek');
    }
  } else if (mode === 'deepseek' && !deepseekConfigured) {
    deepseekStatus.error = 'DEEPSEEK_API_KEY is not configured in Settings > Secrets.';
  }

  if (!replyText) {
    // Graceful fallback for small talk when no LLM responded; surface honest error for concept Q&A
    if (isSmallTalk) {
      replyText = buildWorkerSmallTalkReply(message, intent.userState);
    } else {
      const combinedErr = [geminiStatus.error, deepseekStatus.error].filter(Boolean).join(' | ');
      return {
        ok: false,
        generatedAt: nowIso,
        quoteTimestamp: null,
        mode,
        responseMode: intent.responseMode,
        intent,
        reply: '',
        picks: [],
        parlay: null,
        deskCards: null,
        warnings: [],
        protocolSteps: [],
        toolCalls: [],
        groundingSources: [],
        deepseekReasoning: null,
        health: null,
        providers: { gemini: geminiStatus, deepseek: deepseekStatus },
        disclaimer: '',
        error: combinedErr || 'No AI provider responded.',
      };
    }
  }

  return {
    ok: true,
    generatedAt: nowIso,
    quoteTimestamp: null,
    mode,
    responseMode: intent.responseMode,
    intent,
    reply: replyText,
    picks: [],
    parlay: null,
    deskCards: null,
    warnings: [],
    protocolSteps: [],
    toolCalls: [],
    groundingSources: [],
    deepseekReasoning: null,
    health: null,
    providers: {
      gemini: geminiStatus,
      deepseek: deepseekStatus,
    },
    disclaimer: '',
  };
}

export interface TradingDeskChatHooks {
  onProgress?: (stage: string, detail?: string) => void;
}

export async function runTradingDeskChat(
  request: DeskChatRequest,
  hooks?: TradingDeskChatHooks
): Promise<DeskChatResponse> {
  const reportProgress = (stage: string, detail?: string) => {
    try {
      hooks?.onProgress?.(stage, detail);
    } catch {
      // Ignore progress hook errors
    }
  };

  const nowIso = new Date().toISOString();
  const mode: DvkChatMode =
    request.mode === 'gemini' ||
    request.mode === 'deepseek' ||
    request.mode === 'worker'
      ? request.mode
      : 'dual';
  const message = (request.message || '').trim().slice(0, 2000);
  const hasHistory = Array.isArray(request.history) && request.history.length > 0;

  const intent = parseIntent(message, {
    domainFocus: request.domainFocus,
    bankroll: request.bankroll,
    userState: request.userState,
    clientTimeZone: request.clientTimeZone,
    clientLocalDate: request.clientLocalDate,
    hasHistory,
  });

  // FAST PATH: Small talk & Conceptual / Educational Q&A (zero live feed dumps, zero cards, ~95% token savings)
  if (!intent.needsLiveData) {
    return runConversationalDeskChat({
      message,
      history: request.history || [],
      mode,
      intent,
      nowIso,
      reportProgress,
    });
  }

  // DIRECTIONAL / BEST-BET / PARLAY WORKFLOW (100% preserved)
  if (!intent.bypassDirectionalGates) {
    reportProgress(
      'Running calibrated directional & parlay audit…',
      `${intent.sportDomain.toUpperCase()} · ${mode} mode`
    );
    const dvkRes = await runDvkChat({
      message,
      history: request.history,
      mode,
      domainFocus: request.domainFocus,
      bankroll: request.bankroll,
      userState: intent.userState,
      clientTimeZone: request.clientTimeZone,
      clientLocalDate: request.clientLocalDate,
      clientTzOffsetMin: request.clientTzOffsetMin,
    });

    const compliance = checkJurisdictionCompliance(intent.userState);
    assertComplianceStateMatchesSelection(request.userState, compliance.stateCode);
    const warnings = [...dvkRes.warnings];
    if (!compliance.sportsbookLegal) {
      warnings.push(
        `Compliance (${compliance.stateCode}): Online sportsbooks are not regulated in ${compliance.stateName}; treat all picks as informational.`
      );
    }

    return {
      ...dvkRes,
      responseMode: intent.responseMode,
      intent,
      warnings: Array.from(new Set(warnings)),
      deskCards: !compliance.sportsbookLegal
        ? {
            matchedDomains: intent.domains,
            compliance,
          }
        : null,
    };
  }

  // TARGETED LOOKUP vs DEEP RESEARCH PATH
  const isDeepResearch = intent.responseMode === 'deep_research';
  const protocolSteps: DvkProtocolStep[] = [];
  const warnings: string[] = [];
  const compliance = checkJurisdictionCompliance(intent.userState);
  assertComplianceStateMatchesSelection(request.userState, compliance.stateCode);
  const asksSportsbookMarkets = intent.domains.some(
    (d) => d === 'odds_arb' || d === 'props_sgp' || d === 'team_segments'
  );
  const shouldAttachCompliance =
    intent.domains.includes('risk_regulation') ||
    (!compliance.sportsbookLegal && asksSportsbookMarkets);

  if (!compliance.sportsbookLegal && (asksSportsbookMarkets || intent.domains.includes('risk_regulation'))) {
    warnings.push(
      `State Compliance (${compliance.stateCode}): Online sportsbooks are not regulated in ${compliance.stateName}; sportsbook figures are informational only.`
    );
  }
  if (intent.asksLockOrGuarantee) {
    warnings.push('Metric Integrity: No market outcome is guaranteed; confidence reflects strength-of-signal only.');
  }

  if (isDeepResearch) {
    protocolSteps.push({
      step: 'Desk Intent Router',
      detail: `Mode=deep_research · domains=[${intent.domains.join(', ')}] · sport=${intent.sportDomain} · state=${intent.userState}${intent.slateDate ? ` · date=${intent.slateDate}` : ''}`,
      status: 'ok',
    });
  }

  const deskCards: DeskStructuredCards = {
    matchedDomains: intent.domains,
    ...(shouldAttachCompliance ? { compliance } : {}),
  };

  const userTimeZone = request.clientTimeZone || 'America/New_York';
  const includeLiveMarkets = intent.domains.includes('live_inplay');
  const nowLocal = formatEventDateInTimeZone(nowIso, userTimeZone);

  const briefingData: Record<string, unknown> = {
    timestampUtc: nowIso,
    userTimeZone,
    ...(nowLocal ? { currentLocalDate: nowLocal.fullLabel } : {}),
    includeLiveMarkets,
    sport: intent.sportDomain,
    userState: intent.userState,
    ...(intent.slateDate ? { slateDate: intent.slateDate } : {}),
    ...(intent.team ? { teamFilter: intent.team } : {}),
    ...(intent.player ? { playerFilter: intent.player } : {}),
    ...(shouldAttachCompliance ? { stateCompliance: compliance } : {}),
  };

  reportProgress(
    isDeepResearch
      ? `Loading live market feeds (${intent.domains.join(', ')})…`
      : 'Checking live market data…',
    intent.sportDomain !== 'all' ? intent.sportDomain.toUpperCase() : undefined
  );

  const tasks: Array<Promise<void>> = [];
  let health: WorkerHealthSummary | null = null;

  // Only fetch worker health on telemetry checks or deep research
  if (isDeepResearch || intent.domains.includes('data_telemetry')) {
    tasks.push(
      fetchWorkerHealth()
        .then((h) => {
          health = h;
        })
        .catch(() => {})
    );
  }

  if (intent.domains.includes('odds_arb') || intent.domains.includes('team_segments')) {
    tasks.push(
      (async () => {
        const booksToScan =
          intent.books.length > 0
            ? intent.books
            : (['fanduel', 'draftkings', 'fanatics', 'betmgm', 'caesars', 'espn'] as BookKey[]);
        let board = await buildArbBoard({
          domain: intent.sportDomain,
          slateDate: intent.slateDate,
          books: booksToScan,
          includeMiddles: isDeepResearch || intent.asksMiddles,
          includeLive: includeLiveMarkets,
          timeZone: userTimeZone,
        });

        let calendarWindowNote: string | null = null;
        if (intent.slateDate && board.eventBoards.length === 0) {
          const fallbackBoard = await buildArbBoard({
            domain: intent.sportDomain,
            slateDate: null,
            books: booksToScan,
            includeMiddles: isDeepResearch || intent.asksMiddles,
            includeLive: includeLiveMarkets,
            timeZone: userTimeZone,
          });
          if (fallbackBoard.eventBoards.length > 0) {
            board = fallbackBoard;
            const localDates = fallbackBoard.eventBoards
              .map((ev) => formatEventDateInTimeZone(ev.start, userTimeZone))
              .filter((d): d is NonNullable<typeof d> => Boolean(d))
              .map((d) => d.label);
            const uniqueDates = Array.from(new Set(localDates));
            calendarWindowNote = `No ${intent.sportDomain.toUpperCase()} fixtures fall on requested date (${intent.slateDate}). Nearest upcoming slate window: ${uniqueDates.slice(0, 4).join(', ')}.`;
          } else {
            calendarWindowNote = `No ${intent.sportDomain.toUpperCase()} fixtures fall on requested date (${intent.slateDate}) or upcoming feed.`;
          }
          briefingData.calendarWindowNote = calendarWindowNote;
          protocolSteps.push({
            step: 'Calendar Slate Window',
            detail: calendarWindowNote,
            status: 'warn',
          });
        }

        const entityFilter = (intent.team || intent.player || '').toLowerCase();
        const entityTerms = entityFilter
          ? entityFilter
              .split(/\s*(?:@|vs\.?|versus|\/|\bat\b)\s*/i)
              .map((s) => s.trim())
              .filter((s) => s.length >= 2)
          : [];
        const matchesEntity = (name: string) =>
          entityTerms.length === 0 ||
          entityTerms.some((term) => name.toLowerCase().includes(term));

        const filteredArbs = entityFilter
          ? board.arbs.filter((a) => matchesEntity(a.eventName))
          : board.arbs;
        const filteredMiddles = entityFilter
          ? board.middles.filter((m) => matchesEntity(m.eventName))
          : board.middles;
        const filteredNearArbs = entityFilter
          ? board.nearArbs.filter((n) => matchesEntity(n.eventName))
          : board.nearArbs;
        const filteredValueBets = entityFilter
          ? (board.valueBets || []).filter((v) => matchesEntity(v.eventName))
          : board.valueBets || [];
        const filteredEvents = entityFilter
          ? board.eventBoards.filter((ev) => matchesEntity(ev.eventName))
          : board.eventBoards;

        const maxArbs = isDeepResearch ? 8 : 3;
        const maxMiddles = isDeepResearch ? 6 : 2;
        const maxNear = isDeepResearch ? 6 : 2;
        const maxVb = isDeepResearch ? 8 : 3;
        const maxEvents = isDeepResearch ? 6 : 4;

        // Only populate heavy arb/value-bet cards on deep research or when explicitly relevant
        if (isDeepResearch || filteredArbs.length > 0 || filteredValueBets.length > 0) {
          deskCards.arbs = filteredArbs.slice(0, maxArbs);
          deskCards.middles = filteredMiddles.slice(0, maxMiddles);
          deskCards.nearArbs = filteredNearArbs.slice(0, maxNear);
          deskCards.valueBets = filteredValueBets.slice(0, maxVb);
          deskCards.booksResponded = board.booksResponded;
          deskCards.booksUnavailable = board.booksUnavailable;
        }
        if ((board.segments || []).length > 0 && intent.domains.includes('team_segments')) {
          const scopedSegs = entityFilter
            ? (board.segments || []).filter((s) => matchesEntity(s.eventName))
            : board.segments || [];
          deskCards.segments = scopedSegs.slice(0, isDeepResearch ? 12 : 6);
        }

        briefingData.crossBookBoard = {
          domain: board.domain,
          slateDate: board.slateDate,
          ...(calendarWindowNote ? { calendarWindowNote } : {}),
          totalEventsEvaluated: board.totalEventsEvaluated,
          booksResponded: board.booksResponded,
          booksUnavailable: board.booksUnavailable,
          pureArbsCount: filteredArbs.length,
          pureArbs: filteredArbs.slice(0, maxArbs),
          middles: filteredMiddles.slice(0, maxMiddles),
          tightestNearArbs: filteredNearArbs.slice(0, maxNear),
          sharpVsRetailEdges: (entityFilter
            ? board.sharpEdges.filter((e) => matchesEntity(e.eventName))
            : board.sharpEdges
          ).slice(0, isDeepResearch ? 6 : 3),
          providerValueBets: filteredValueBets.slice(0, maxVb),
          ...(intent.domains.includes('team_segments')
            ? {
                gameSegments: (entityFilter
                  ? (board.segments || []).filter((s) => matchesEntity(s.eventName))
                  : board.segments || []
                ).slice(0, 12),
              }
            : {}),
          matchedEvents: (filteredEvents.length > 0 ? filteredEvents : board.eventBoards)
            .slice(0, maxEvents)
            .map((ev) => ({
              eventId: ev.eventId,
              eventName: ev.eventName,
              homeTeam: ev.homeName,
              awayTeam: ev.awayName,
              league: ev.league,
              start: ev.start,
              startLocal:
                ev.startLocal ?? formatEventDateInTimeZone(ev.start, userTimeZone)?.fullLabel ?? null,
              status: ev.status ?? 'scheduled',
              isLive: Boolean(ev.isLive),
              neutralSite: Boolean(ev.neutralSite),
              venueName: ev.venueName ?? null,
              sharpBenchmark: ev.sharpBenchmark,
              books: ev.books.slice(0, isDeepResearch ? 6 : 4).map((b) => ({
                book: b.book,
                moneyline: b.moneyline,
                spread: b.spread,
                total: b.total,
                ...(intent.domains.includes('team_segments') && b.segments
                  ? { segments: b.segments }
                  : {}),
              })),
            })),
        };
        protocolSteps.push({
          step: 'Cross-Book Odds Scan',
          detail: `${board.totalEventsEvaluated} events · ${board.booksResponded.length} books · ${filteredArbs.length} arbs · ${filteredValueBets.length} +EV`,
          status: board.booksUnavailable.length > 0 ? 'warn' : 'ok',
        });
      })()
    );
  }

  if (intent.domains.includes('live_inplay')) {
    tasks.push(
      (async () => {
        const board = await fetchLiveGamesBoard(intent.sportDomain);
        const deepEvent = intent.eventId
          ? await fetchLiveEventAnalysis(intent.eventId, intent.sportDomain)
          : null;
        const limit = isDeepResearch ? 8 : 5;
        const snapshots = deepEvent
          ? [deepEvent.liveState, ...board.games.filter((g) => g.eventId !== deepEvent.eventId)].slice(0, limit)
          : board.games.slice(0, limit);
        deskCards.liveSnapshots = snapshots;
        briefingData.liveInPlay = {
          inProgressCount: snapshots.filter((s) => s.state === 'in').length,
          redZoneCount: snapshots.filter((s) => s.isRedZone).length,
          games: snapshots,
        };
        const staleCount = snapshots.filter((s) => s.staleLiveLine).length;
        protocolSteps.push({
          step: 'Live Game State & Latency',
          detail: `${snapshots.filter((s) => s.state === 'in').length} live games · ${staleCount} stale warnings`,
          status: staleCount > 0 ? 'warn' : 'ok',
        });
      })()
    );
  }

  if (intent.domains.includes('props_sgp')) {
    tasks.push(
      (async () => {
        const propBoard = await fetchPlayerPropsBoard({
          domain: intent.sportDomain === 'all' ? 'nba' : intent.sportDomain,
          player: intent.player,
          team: intent.team,
          market: intent.propMarketHint ?? null,
          query: message,
        });
        const uiPropLimit = isDeepResearch ? 12 : 8;
        deskCards.props = propBoard.props.slice(0, uiPropLimit);
        deskCards.officialInjuries = (propBoard.officialInjuries || []).slice(0, isDeepResearch ? 12 : 6);

        if (intent.asksSgp) {
          // Prefer pairing positively correlated offensive volume legs on the same team/event
          // (e.g., passing_yards + receiving_yards/receptions) with real live odds before falling back.
          const pricedPool = propBoard.props.filter((p) => p.overPrice != null);
          const pairPool = pricedPool.length >= 2 ? pricedPool : propBoard.props;
          let candidateProps = pairPool.slice(0, 2);

          const isPassing = (m: string) => /passing/.test(m);
          const isReceiving = (m: string) => /receiving|receptions/.test(m);
          const isVolumeStat = (m: string) => /passing|receiving|receptions|points|assists/.test(m);

          let paired: typeof candidateProps | null = null;
          for (let i = 0; i < pairPool.length && !paired; i++) {
            const a = pairPool[i];
            if (!isPassing(a.marketType)) continue;
            for (let j = 0; j < pairPool.length; j++) {
              if (i === j) continue;
              const b = pairPool[j];
              if (
                a.team === b.team &&
                a.playerId !== b.playerId &&
                isReceiving(b.marketType)
              ) {
                paired = [a, b];
                break;
              }
            }
          }
          if (!paired) {
            for (let i = 0; i < pairPool.length && !paired; i++) {
              const a = pairPool[i];
              if (!isVolumeStat(a.marketType)) continue;
              for (let j = i + 1; j < pairPool.length; j++) {
                const b = pairPool[j];
                if (
                  a.team === b.team &&
                  a.playerId !== b.playerId &&
                  isVolumeStat(b.marketType)
                ) {
                  paired = [a, b];
                  break;
                }
              }
            }
          }
          if (paired) candidateProps = paired;

          if (candidateProps.length >= 2) {
            const realLegs: SgpLegInput[] = candidateProps.map((p) => ({
              label: `${p.playerName} Over ${p.line} ${p.marketType.replace(/_/g, ' ')}`,
              odds: p.overPrice ?? null,
              marketType: p.marketType,
              side: 'over',
              team: p.team,
              playerId: p.playerId,
              injuryStatus: p.injuryStatus,
            }));
            const { sgp } = evaluatePropsAndSgp({ sgpLegs: realLegs });
            deskCards.sgpEvaluation = sgp;
            briefingData.sgpCorrelationAudit = sgp;
          } else {
            briefingData.sgpCorrelationAudit = {
              unpriced: true,
              taxMethod: 'suppressed_unpriced',
              correlationTaxPct: null,
              summary: 'SGP correlation tax suppressed: fewer than 2 live-priced constituent legs found on the current board.',
            };
          }
        }

        const pricedProps = propBoard.props.filter((p) => p.overPrice != null);
        // Serialize ALL priced props (up to 60) compactly with Proj vs Line (blendedProjection & lineDelta)
        // so LLM payload matches the UI 1:1 and never claims priced props are missing.
        const serializedProps = (pricedProps.length > 0 ? pricedProps : propBoard.props)
          .slice(0, 60)
          .map((p) => ({
            player: p.playerName,
            team: p.team,
            market: p.marketType,
            line: p.line,
            book: p.book,
            over: p.overPrice,
            under: p.underPrice,
            seasonAvg: p.seasonAvg,
            proj: p.blendedProjection,
            projVsLine: p.lineDelta,
            edgePct: p.edgePct,
            status: p.injuryStatus,
            ...(p.isFallbackMainLine ? { fallbackMainLine: true } : {}),
          }));

        briefingData.playerProps = {
          sourceNote: propBoard.sourceNote,
          ...(propBoard.fallbackUsed ? { fallbackUsed: true, fallbackNote: propBoard.fallbackNote } : {}),
          booksQueried: propBoard.booksQueried || [],
          livePricedCount: pricedProps.length,
          totalLoaded: propBoard.props.length,
          props: serializedProps,
          officialInjuries: (propBoard.officialInjuries || []).slice(0, isDeepResearch ? 12 : 6),
        };
        protocolSteps.push({
          step: 'Player Props & Official Injuries',
          detail: `${propBoard.props.length} props (${pricedProps.length} priced${propBoard.fallbackUsed ? ', main-line fallback' : ''}) · ${(propBoard.officialInjuries || []).length} injury alerts`,
          status: 'ok',
        });
      })()
    );
  }

  if (intent.domains.includes('news_signals')) {
    tasks.push(
      fetchAttributedNewsCatalysts({
        domain: intent.sportDomain,
        q: intent.player || intent.team,
      }).then((newsRes) => {
        const perBucket = isDeepResearch ? 6 : 4;
        const partitioned = partitionNewsCatalysts(newsRes.catalysts, perBucket);
        deskCards.catalysts = partitioned.catalysts;
        briefingData.newsCatalysts = partitioned;
        protocolSteps.push({
          step: 'News & Injury Attribution',
          detail: `${partitioned.totalRetrieved} items (${partitioned.confirmedOfficialCount} official/ESPN, ${partitioned.unconfirmedMediaCount} media/beat)`,
          status: 'ok',
        });
      })
    );
  }

  if (intent.domains.includes('futures_crossvenue')) {
    tasks.push(
      fetchCrossVenueFutures(intent.player || intent.team || null).then((xvRes) => {
        const limit = isDeepResearch ? 10 : 6;
        deskCards.crossVenue = xvRes.markets.slice(0, limit);
        briefingData.crossVenueFutures = {
          flaggedDivergenceCount: xvRes.flaggedCount,
          sportsbookFuturesMatched: xvRes.sportsbookFuturesMatched ?? 0,
          markets: xvRes.markets.slice(0, limit),
        };
        protocolSteps.push({
          step: 'Cross-Venue Futures Scan',
          detail: `${xvRes.markets.length} markets · ${xvRes.flaggedCount} flagged (>=4.0 pp)`,
          status: 'ok',
        });
      })
    );
  }

  if (intent.domains.includes('data_telemetry') || intent.domains.includes('risk_regulation')) {
    tasks.push(
      buildTelemetryComplianceReport(intent.userState).then((telRes) => {
        if (intent.domains.includes('data_telemetry')) {
          deskCards.telemetry = telRes.telemetry;
          briefingData.streamTelemetry = telRes.telemetry;
          briefingData.configuredDataTiers = getPremiumDataTiersStatus();
        }
        if (intent.domains.includes('risk_regulation')) {
          deskCards.compliance = telRes.compliance;
          briefingData.stateCompliance = telRes.compliance;
          if (isDeepResearch) {
            briefingData.jurisdictionMatrixSample = telRes.allStates.filter((s) =>
              ['CA', 'NY', 'OH', 'MA', 'PA', 'NJ', 'IL', 'VA', 'CO', 'FL', 'TX', 'NV'].includes(s.stateCode)
            );
          }
        }
        protocolSteps.push({
          step: intent.domains.includes('data_telemetry')
            ? 'Feed Telemetry Check'
            : 'State Compliance Check',
          detail: intent.domains.includes('data_telemetry')
            ? `${telRes.telemetry.length} feeds checked`
            : `Jurisdiction ${telRes.compliance.stateCode}`,
          status: 'ok',
        });
      })
    );
  }

  if (intent.domains.includes('team_segments')) {
    tasks.push(
      fetchGameSegmentsBoard(intent.sportDomain)
        .then((segBoard) => {
          if (segBoard && segBoard.segments.length > 0) {
            deskCards.segments = segBoard.segments.slice(0, isDeepResearch ? 14 : 8);
            briefingData.dedicatedSegmentsBoard = segBoard.segments.slice(0, isDeepResearch ? 14 : 8);
          }
        })
        .catch(() => {})
    );
  }

  // Single Source of Truth UI-to-LLM Parity: always include active Live Calibrated Edges
  // & Read-Only Deployed RL Policy Consensus whenever market/RL domains are active.
  const asksRlSignalsInMessage =
    /\b(rl|reinforcement|gbdt|xgboost|xgb-distill|deployed polic|provenance|wilcoxon|fade public|public bias|abstain filter)\b/i.test(
      message
    );
  const rlRegistryFilter: RlSportKey | 'ALL' = (RL_SPORT_KEYS as readonly string[]).includes(
    intent.sportDomain.toUpperCase()
  )
    ? (intent.sportDomain.toUpperCase() as RlSportKey)
    : 'ALL';
  const rlRegistrySnapshot = getReadOnlyPolicyRegistry(rlRegistryFilter);
  if (asksRlSignalsInMessage || rlRegistrySnapshot.deployedCount > 0) {
    briefingData.rlPolicyConsensus = {
      deployedCount: rlRegistrySnapshot.deployedCount,
      policies: rlRegistrySnapshot.policies.map((p) => ({
        sport: p.sport,
        status: p.status,
        agentId: p.agentId,
        rewardObjective: p.rewardObjective,
        wilcoxonPValue: p.wilcoxonPValue,
        calibrationEce: p.calibrationEce,
        netProfitPct: p.netProfitPct,
        provenanceHashPrefix: p.provenanceHash ? p.provenanceHash.slice(0, 12) : null,
        provenanceHash: p.provenanceHash,
        topFeatureSplits: p.topFeatureSplits.slice(0, 3),
      })),
      signals: [] as unknown[],
    };
    if (asksRlSignalsInMessage) {
      deskCards.rlPolicies = rlRegistrySnapshot.policies;
    }
  }

  if (
    asksRlSignalsInMessage ||
    intent.domains.some(
      (d) => d === 'odds_arb' || d === 'props_sgp' || d === 'team_segments' || d === 'live_inplay'
    )
  ) {
    tasks.push(
      getAuditedSlate({ domain: intent.sportDomain, bankroll: intent.bankroll })
        .then((slate) => {
          const topRows = slate.rows
            .filter((r) => r.audit.auditedStatus === 'qualifies' || r.audit.auditedStatus === 'lean')
            .slice(0, 10);
          briefingData.liveCalibratedEdges = {
            qualifyingCount: slate.qualifyingCount,
            totalEvaluated: slate.rows.length,
            edges: topRows.map((r) => ({
              eventId: r.item.id,
              eventName: r.audit.eventName,
              league: r.audit.leagueName,
              neutralSite: Boolean(r.item.neutralSite),
              venueName:
                r.item.venueName ??
                (r.item.venue?.name
                  ? [r.item.venue.name, r.item.venue.city].filter(Boolean).join(', ')
                  : null),
              pick: r.audit.pickLabel,
              market: r.audit.market,
              book: r.audit.marketProviderLabel,
              odds: r.audit.americanOdds,
              canPush: Boolean(r.audit.canPush),
              pushProbPct: r.audit.canPush === false ? 0 : Number(((r.audit.pushProb ?? 0) * 100).toFixed(1)),
              rawProbPct: Number((r.audit.rawProb * 100).toFixed(1)),
              deviggedImpliedProbPct:
                r.audit.deviggedImpliedProb != null
                  ? Number((r.audit.deviggedImpliedProb * 100).toFixed(1))
                  : null,
              probCalPct: Number((r.audit.calibratedProb * 100).toFixed(1)),
              breakEvenPct:
                r.audit.breakEvenProb != null
                  ? Number((r.audit.breakEvenProb * 100).toFixed(1))
                  : null,
              evPct:
                r.audit.calibratedEv != null
                  ? Number((r.audit.calibratedEv * 100).toFixed(1))
                  : null,
              stakeUnits: r.audit.calibratedStakeUnits,
              confidence: r.audit.confidence,
              band: r.audit.band,
              status: r.audit.auditedStatus,
            })),
          };

          if (asksRlSignalsInMessage || rlRegistrySnapshot.deployedCount > 0) {
            const evaluatedRlSignals: LivePolicySlateSignal[] = [];
            const runningExposureBySport = new Map<RlSportKey, number>();
            for (const row of slate.rows.slice(0, 14)) {
              const rowSport = mapDomainToRlSport(
                row.audit.domain || row.item.domain,
                row.audit.leagueName || row.item.league,
              );
              if (!rowSport) continue;
              const activeExposureFraction = runningExposureBySport.get(rowSport) ?? 0;
              const sig = evaluateAuditedRowWithRlPolicy(row, {
                bankroll: intent.bankroll,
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
              if (asksRlSignalsInMessage || sig.deploymentStatus === 'DEPLOYED') {
                evaluatedRlSignals.push(sig);
              }
            }
            if (evaluatedRlSignals.length > 0) {
              const existingConsensus = (briefingData.rlPolicyConsensus as Record<string, unknown>) || {};
              briefingData.rlPolicyConsensus = {
                ...existingConsensus,
                signals: evaluatedRlSignals.slice(0, 10).map((s) => ({
                  eventId: s.eventId,
                  eventName: s.eventName,
                  sport: s.sport,
                  deploymentStatus: s.deploymentStatus,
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
              };
              if (asksRlSignalsInMessage || evaluatedRlSignals.some((s) => s.deploymentStatus === 'DEPLOYED')) {
                deskCards.rlSignals = evaluatedRlSignals.slice(0, 10);
              }
            }
          }
        })
        .catch(() => {})
    );
  }

  await Promise.all(tasks);

  // Post-fetch hardening:
  // 1) Resolve target pregame event context (from crossBookBoard, liveInPlay, or prompt matchup).
  // 2) Auto-trigger live web-grounded Gemini search if primary spread/ML is missing for an active pregame event.
  // 3) Run deterministic BetsWorker-aligned .5 hook/push + inverted sign validation on any user-quoted spread.
  // 4) Enforce strict 14-day recency TTL & exact participating-team catalyst filtering before DeepSeek reasoning.
  const pregameGroundingSources: GroundingSource[] = [];
  const cbBoard = briefingData.crossBookBoard as
    | {
        matchedEvents?: Array<{
          eventId?: string;
          eventName: string;
          homeTeam?: string;
          awayTeam?: string;
          league?: string;
          start?: string;
          status?: string;
          isLive?: boolean;
          neutralSite?: boolean;
          venueName?: string | null;
          sharpBenchmark?: { spreadPoint?: number | null; totalPoint?: number | null } | null;
          books?: Array<{
            moneyline?: { homePrice?: number | null; awayPrice?: number | null; home?: number | null; away?: number | null } | null;
            spread?: { homePoint?: number | null } | null;
            total?: { point?: number | null } | null;
          }>;
        }>;
      }
    | undefined;
  const liveGamesList = (briefingData.liveInPlay as { games?: Array<any> } | undefined)?.games || [];

  const matchedCbEvent =
    (cbBoard?.matchedEvents || []).find(
      (ev) =>
        (intent.eventId && ev.eventId === intent.eventId) ||
        (intent.team && ev.eventName.toLowerCase().includes(intent.team.toLowerCase()))
    ) || null;
  const matchedLiveEvent =
    liveGamesList.find(
      (g) =>
        (intent.eventId && g.eventId === intent.eventId) ||
        (intent.team && (g.eventName || '').toLowerCase().includes(intent.team.toLowerCase()))
    ) || null;

  const promptMatchup = message.match(
    /\b([A-Z][a-zA-Z.'-]{1,}(?:\s+[A-Z][a-zA-Z.'-]{1,}){0,3})\s+(?:vs\.?|versus|at|@)\s+([A-Z][a-zA-Z.'-]{1,}(?:\s+[A-Z][a-zA-Z.'-]{1,}){0,3})\b/
  );
  const promptAway = promptMatchup?.[1]
    ? promptMatchup[1].replace(/^(?:Audit|Check|Grade|Analyze|Inspect|Bet|Back|Fade|Take)\s+/i, '').trim()
    : null;
  const promptHome = promptMatchup?.[2]?.trim() || null;

  const targetAwayTeam =
    matchedCbEvent?.awayTeam || matchedLiveEvent?.awayTeam || promptAway || null;
  const targetHomeTeam =
    matchedCbEvent?.homeTeam || matchedLiveEvent?.homeTeam || promptHome || null;
  const targetStartIso =
    matchedCbEvent?.start || matchedLiveEvent?.lastPlayTimestamp || null;
  const targetStatus =
    matchedLiveEvent?.state ||
    (matchedCbEvent?.isLive ? 'in' : matchedCbEvent?.status || 'pre');

  let primarySpread: number | null =
    matchedCbEvent?.sharpBenchmark?.spreadPoint ??
    matchedCbEvent?.books?.find((b) => b.spread?.homePoint != null)?.spread?.homePoint ??
    matchedLiveEvent?.pregameSpread ??
    null;
  let primaryHomeMl: number | null =
    matchedCbEvent?.books?.find((b) => (b.moneyline?.homePrice ?? b.moneyline?.home) != null)?.moneyline?.homePrice ??
    matchedCbEvent?.books?.find((b) => b.moneyline?.home != null)?.moneyline?.home ??
    matchedLiveEvent?.pregameHomeMl ??
    null;
  let primaryAwayMl: number | null =
    matchedCbEvent?.books?.find((b) => (b.moneyline?.awayPrice ?? b.moneyline?.away) != null)?.moneyline?.awayPrice ??
    matchedCbEvent?.books?.find((b) => b.moneyline?.away != null)?.moneyline?.away ??
    matchedLiveEvent?.pregameAwayMl ??
    null;
  const primaryTotal: number | null =
    matchedCbEvent?.sharpBenchmark?.totalPoint ??
    matchedCbEvent?.books?.find((b) => b.total?.point != null)?.total?.point ??
    matchedLiveEvent?.pregameTotal ??
    null;

  let fallbackGrounded: PregameGroundedMarketContext | null = null;
  if (
    targetAwayTeam &&
    targetHomeTeam &&
    (intent.eventId || matchedCbEvent || matchedLiveEvent || parseUserQuotedSpreadFromPrompt(message)) &&
    needsPregameMarketGrounding({
      statusState: targetStatus,
      primarySpread,
      primaryHomeMl,
      primaryAwayMl,
    })
  ) {
    fallbackGrounded = await fetchPregameMarketAndVenueGrounding({
      eventId: intent.eventId || matchedCbEvent?.eventId || matchedLiveEvent?.eventId || null,
      awayTeam: targetAwayTeam,
      homeTeam: targetHomeTeam,
      league: matchedCbEvent?.league || matchedLiveEvent?.league || intent.sportDomain,
      startIso: targetStartIso,
      statusState: targetStatus,
      primarySpread,
      primaryHomeMl,
      primaryAwayMl,
      primaryTotal,
      neutralSite: Boolean(matchedCbEvent?.neutralSite || matchedLiveEvent?.neutralSite),
      venueName: matchedCbEvent?.venueName || matchedLiveEvent?.venueName || null,
    }).catch(() => null);

    if (fallbackGrounded?.triggered) {
      briefingData.fallbackGroundedOdds = fallbackGrounded;
      if (primarySpread == null && fallbackGrounded.homeSpread != null) {
        primarySpread = fallbackGrounded.homeSpread;
      }
      if (primaryHomeMl == null && fallbackGrounded.homeMl != null) {
        primaryHomeMl = fallbackGrounded.homeMl;
      }
      if (primaryAwayMl == null && fallbackGrounded.awayMl != null) {
        primaryAwayMl = fallbackGrounded.awayMl;
      }
      for (const s of fallbackGrounded.sources || []) {
        if (s.url && !pregameGroundingSources.some((g) => g.uri === s.url)) {
          pregameGroundingSources.push({ title: s.title || s.url, uri: s.url });
        }
      }
      protocolSteps.push({
        step: 'Pregame Market & Venue Grounding Fallback',
        detail:
          fallbackGrounded.source === 'gemini_google_search'
            ? `Grounded missing spread/ML via Gemini Search · fav=${fallbackGrounded.consensusFavorite || 'N/A'} · neutralSite=${String(fallbackGrounded.neutralSite)} · venue=${fallbackGrounded.venueName || 'N/A'}`
            : `Fallback grounding status: ${fallbackGrounded.source}`,
        status: fallbackGrounded.signMismatchWarning ? 'warn' : 'ok',
      });
    }
  }

  const quotedBet = parseUserQuotedSpreadFromPrompt(message);
  if (quotedBet) {
    const hookAudit = evaluateHookAndPushMath({
      teamName: quotedBet.teamQuery,
      line: quotedBet.line,
      americanOdds: quotedBet.americanOdds ?? -110,
      consensusHomeTeam: targetHomeTeam,
      consensusAwayTeam: targetAwayTeam,
      consensusHomeSpread: primarySpread,
      consensusHomeMl: primaryHomeMl,
      consensusAwayMl: primaryAwayMl,
    });
    briefingData.userQuotedBetAudit = hookAudit;
    if (hookAudit.invertedSign && hookAudit.signMismatchReason) {
      warnings.push(`SIGN_MISMATCH: ${hookAudit.signMismatchReason}`);
    }
    protocolSteps.push({
      step: 'BetsWorker Deterministic Hook & Sign Audit',
      detail: `${quotedBet.teamQuery} ${quotedBet.line > 0 ? `+${quotedBet.line}` : quotedBet.line} (${hookAudit.americanOdds > 0 ? `+${hookAudit.americanOdds}` : hookAudit.americanOdds}) · canPush=${hookAudit.canPush} · pushProb=${hookAudit.pushProb} · BE=${hookAudit.breakEvenPct ?? 'N/A'}%${hookAudit.invertedSign ? ' · SIGN_MISMATCH' : ''}`,
      status: hookAudit.invertedSign ? 'warn' : 'ok',
    });
  }

  // Strict event-scoped catalyst filtering (14-day TTL + exact participating team match)
  if (targetAwayTeam && targetHomeTeam && Array.isArray(deskCards.catalysts) && deskCards.catalysts.length > 0) {
    const startMs = targetStartIso ? Date.parse(targetStartIso) : Date.now();
    const filteredCatalysts = filterEventCatalysts(deskCards.catalysts, {
      eventId: intent.eventId || matchedCbEvent?.eventId || matchedLiveEvent?.eventId || null,
      homeTeam: targetHomeTeam,
      awayTeam: targetAwayTeam,
      startTs: Number.isFinite(startMs) ? startMs : Date.now(),
      domain: intent.sportDomain,
      maxAgeDays: 14,
    });
    const stratifiedScoped = partitionNewsCatalysts(filteredCatalysts, isDeepResearch ? 6 : 4);
    deskCards.catalysts = stratifiedScoped.catalysts;
    briefingData.newsCatalysts = stratifiedScoped;
  }

  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
  const deepseekConfigured = Boolean(process.env.DEEPSEEK_API_KEY?.trim());

  const geminiStatus: ProviderRunStatus = {
    used: false,
    configured: geminiConfigured,
    model: GEMINI_MODEL,
    error: null,
  };
  const deepseekStatus: ProviderRunStatus = {
    used: false,
    configured: deepseekConfigured,
    model: isDeepResearch ? 'deepseek-reasoner' : 'deepseek-chat',
    error: null,
  };

  if (mode === 'worker') {
    const reply = buildDeterministicBriefingReply(intent, deskCards);
    return {
      ok: true,
      generatedAt: nowIso,
      quoteTimestamp: nowIso,
      mode: 'worker',
      responseMode: intent.responseMode,
      intent,
      reply,
      picks: [],
      parlay: null,
      deskCards,
      warnings: Array.from(new Set(warnings)),
      protocolSteps,
      toolCalls: [],
      groundingSources: [],
      deepseekReasoning: null,
      health,
      providers: {
        gemini: geminiStatus,
        deepseek: deepseekStatus,
        workerDesk: {
          used: true,
          configured: true,
          model: 'DaScient Deterministic Quant Engine',
          latencyMs: 0,
          error: null,
        },
      },
      disclaimer: DESK_DISCLAIMER,
    };
  }

  const recentHistory = (request.history || [])
    .slice(-5)
    .map((h) => `${h.role === 'assistant' ? 'ANALYST' : 'USER'}: ${h.content.slice(0, 420)}`)
    .join('\n');

  const briefingBudget = isDeepResearch ? 28_000 : 16_000;
  const compactBriefing = compactJson(briefingData, briefingBudget);

  const initialPrompt = [
    recentHistory ? `<conversation_history>\n${recentHistory}\n</conversation_history>` : '',
    `<market_briefing>\n${compactBriefing}\n</market_briefing>`,
    `USER QUESTION: ${message}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const systemInstruction = isDeepResearch
    ? buildDeepResearchInstruction(intent.userState, intent.sportDomain)
    : buildTargetedLookupInstruction(intent.userState, intent.sportDomain);

  const toolInvocations: AgentToolInvocationSummary[] = [];
  const groundingSources: GroundingSource[] = [...pregameGroundingSources];
  let geminiReplyText = '';

  // STAGE 1: Gemini Agentic Analysis (respects shared HTTP 402 billing circuit breaker)
  const shouldRunGemini = mode === 'dual' || mode === 'gemini' || (mode === 'deepseek' && !deepseekConfigured);
  if (shouldRunGemini) {
    const ai = createGeminiClient();
    const circuit = getGroundingCircuitState();
    if (!ai) {
      geminiStatus.error = 'GEMINI_API_KEY is not configured in Settings > Secrets.';
    } else if (circuit.open && mode === 'dual' && deepseekConfigured) {
      geminiStatus.error = circuit.reason || 'Gemini credits depleted (HTTP 402 cooldown); routed to DeepSeek.';
      warnings.push(
        'Primary model (Gemini) is in HTTP 402 billing cooldown; routed directly to DeepSeek with full structured market briefing.'
      );
      protocolSteps.push({
        step: `Gemini Analysis (${GEMINI_MODEL})`,
        detail: geminiStatus.error,
        status: 'warn',
      });
    } else {
      const started = Date.now();
      reportProgress(
        isDeepResearch
          ? 'Running Gemini agentic research & web grounding…'
          : 'Analyzing live data…'
      );
      try {
        const conversation: Content[] = [{ role: 'user', parts: [{ text: initialPrompt }] }];
        const MAX_TOOL_ROUNDS = isDeepResearch ? 3 : 2;
        const enableTools =
          isDeepResearch ||
          !intent.domains.every((d) => d === 'risk_regulation' || d === 'data_telemetry');
        const allowWebSearch = enableTools && !circuit.open;
        const toolCallPromiseCache = new Map<string, Promise<Record<string, unknown>>>();

        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
          const response = await ai.models.generateContent({
            model: GEMINI_MODEL,
            contents: conversation,
            config: {
              systemInstruction,
              ...(enableTools
                ? {
                    tools: [
                      ...(allowWebSearch ? [{ googleSearch: {} }] : []),
                      { functionDeclarations: DESK_AGENT_TOOL_DECLARATIONS },
                    ],
                    toolConfig: {
                      includeServerSideToolInvocations: true,
                    },
                  }
                : {}),
              thinkingConfig: {
                thinkingLevel: isDeepResearch ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
              },
            },
          });

          const chunks =
            response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
          for (const ch of chunks) {
            const uri = ch?.web?.uri;
            const title = ch?.web?.title;
            if (uri && !groundingSources.some((g) => g.uri === uri)) {
              groundingSources.push({ title: title || uri, uri });
            }
          }

          const modelContent = response.candidates?.[0]?.content;
          if (modelContent) {
            conversation.push(modelContent);
          }

          const fnCalls = response.functionCalls;
          if (!fnCalls || fnCalls.length === 0) {
            geminiReplyText = (response.text ?? '').trim();
            break;
          }

          reportProgress(
            `Pulling live data (${fnCalls.map((f) => f.name).filter(Boolean).join(', ')})…`,
            `Step ${round + 1}`
          );
          const fnResponseParts = await Promise.all(
            fnCalls.map(async (fc) => {
              const fnName = fc.name || '';
              const fnArgs = (fc.args || {}) as Record<string, unknown>;
              const dedupKey = stableNormalizedToolKey(fnName, fnArgs);
              let execPromise = toolCallPromiseCache.get(dedupKey);
              if (!execPromise) {
                execPromise = executeDeskAgentTool(fnName, fnArgs, {
                  defaultDomain: intent.sportDomain,
                  userState: intent.userState,
                  userTimeZone,
                  bankroll: intent.bankroll,
                  targetTeam: intent.team,
                  targetEventId: intent.eventId,
                  activeDomains: intent.domains,
                  deskCards,
                  invocations: toolInvocations,
                });
                toolCallPromiseCache.set(dedupKey, execPromise);
              }
              const resultObj = await execPromise;
              return {
                functionResponse: {
                  id: fc.id,
                  name: fnName || 'unknown_tool',
                  response: { output: resultObj },
                },
              };
            })
          );

          conversation.push({ role: 'user', parts: fnResponseParts });
        }

        if (!geminiReplyText && toolInvocations.length > 0) {
          const finalRes = await ai.models.generateContent({
            model: GEMINI_MODEL,
            contents: conversation,
            config: {
              systemInstruction,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            },
          });
          geminiReplyText = (finalRes.text ?? '').trim();
        }

        if (geminiReplyText) {
          geminiStatus.used = true;
          geminiStatus.latencyMs = Date.now() - started;
          protocolSteps.push({
            step: `Gemini Analysis (${GEMINI_MODEL})`,
            detail: `${toolInvocations.length} tool calls · ${groundingSources.length} web sources (${(geminiStatus.latencyMs / 1000).toFixed(1)}s)`,
            status: 'ok',
          });
        }
      } catch (err) {
        geminiStatus.error = formatChatProviderError(err, 'Gemini');
        if (isBilling402Error(err)) {
          tripGrounding402Circuit(geminiStatus.error);
          warnings.push(
            'Primary model (Gemini) returned HTTP 402 (credits depleted); tripped 5-minute billing circuit breaker and routed cleanly to DeepSeek fallback.'
          );
          console.warn('[chatbotAgent] Gemini HTTP 402 billing error — tripping shared 402 circuit breaker:', geminiStatus.error);
        }
        protocolSteps.push({
          step: `Gemini Analysis (${GEMINI_MODEL})`,
          detail: geminiStatus.error,
          status: 'warn',
        });
      }
    }
  }

  // STAGE 2: DeepSeek Verification (always on deep_research in dual/deepseek mode; on targeted_lookup only in deepseek mode or Gemini fallback)
  let deepseekReplyText = '';
  let deepseekReasoning: string | null = null;
  const shouldRunDeepSeek =
    deepseekConfigured &&
    (mode === 'deepseek' ||
      (mode === 'dual' && (isDeepResearch || !geminiReplyText)));

  if (shouldRunDeepSeek) {
    reportProgress(
      isDeepResearch
        ? 'Verifying quant math & guardrails with DeepSeek…'
        : 'Synthesizing answer…'
    );
    const dsStarted = Date.now();
    const dsKey = process.env.DEEPSEEK_API_KEY!.trim();
    // Use fast deepseek-chat for targeted lookups; reserve deepseek-reasoner CoT for deep research
    const dsModels = isDeepResearch
      ? ['deepseek-reasoner', 'deepseek-chat']
      : ['deepseek-chat', 'deepseek-reasoner'];

    const toolSummaryBlock =
      toolInvocations.length > 0 || groundingSources.length > 0
        ? `<live_tool_audit>\n${compactJson(
            {
              invocations: toolInvocations,
              webGroundingSources: groundingSources,
              arbs: deskCards.arbs?.slice(0, 6),
              middles: deskCards.middles?.slice(0, 6),
              nearArbs: deskCards.nearArbs?.slice(0, 6),
              valueBets: deskCards.valueBets?.slice(0, 8),
              segments: deskCards.segments?.slice(0, 8),
              liveSnapshots: deskCards.liveSnapshots?.slice(0, 6),
              props: deskCards.props?.slice(0, 20).map((p) => ({
                player: p.playerName,
                team: p.team,
                market: p.marketType,
                line: p.line,
                book: p.book,
                over: p.overPrice,
                under: p.underPrice,
                proj: p.blendedProjection,
                projVsLine: p.lineDelta,
                status: p.injuryStatus,
              })),
              officialInjuries: deskCards.officialInjuries?.slice(0, 10),
              sgpEvaluation: deskCards.sgpEvaluation,
              catalysts: deskCards.catalysts?.slice(0, 10),
              telemetry: deskCards.telemetry,
              crossVenue: deskCards.crossVenue?.slice(0, 6),
              rlPolicies: deskCards.rlPolicies,
              rlSignals: deskCards.rlSignals?.slice(0, 10),
            },
            18_000
          )}\n</live_tool_audit>`
        : '';

    const dsUserPrompt = [
      initialPrompt,
      toolSummaryBlock,
      geminiReplyText
        ? `<internal_draft>\n${geminiReplyText.slice(0, 8000)}\n</internal_draft>\nSynthesize the quantitative draft above with all deterministic figures and tool outputs into one cohesive first-person desk response. Preserve real-time weather (temperature, wind speed, precipitation, roof/canopy status), venue metadata, and current-season 2026 roster transactions backed by webGroundingSources; strike a web claim ONLY if it conflates players from unrelated games. Never mention internal drafts, prompt tags, or edits applied.`
        : 'Answer directly and concisely from the deterministic market briefing.',
    ]
      .filter(Boolean)
      .join('\n\n');

    for (const dsModel of dsModels) {
      try {
        // deepseek-reasoner shares max_tokens between reasoning_content and final prose;
        // enforce 8192 (deep) / 4096 (standard) so responses never truncate mid-sentence.
        const maxTokens =
          dsModel === 'deepseek-reasoner'
            ? isDeepResearch
              ? 8192
              : 4096
            : isDeepResearch
              ? 4096
              : 2048;

        const dsRes = await fetch('https://api.deepseek.com/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${dsKey}`,
          },
          body: JSON.stringify({
            model: dsModel,
            messages: [
              { role: 'system', content: systemInstruction },
              { role: 'user', content: dsUserPrompt },
            ],
            ...(dsModel === 'deepseek-chat' ? { temperature: 0.25 } : {}),
            max_tokens: maxTokens,
          }),
          signal: AbortSignal.timeout(75_000),
        });
        if (!dsRes.ok) {
          const errText = await dsRes.text().catch(() => '');
          const dsErr = new Error(`DeepSeek HTTP ${dsRes.status} (${dsModel}): ${errText.slice(0, 180)}`);
          deepseekStatus.error = formatChatProviderError(dsErr, 'DeepSeek');
          if (dsRes.status === 401 || dsRes.status === 402 || dsRes.status === 403) {
            warnings.push(deepseekStatus.error);
            break;
          }
          continue;
        }
        const dsJson = (await dsRes.json()) as {
          choices?: Array<{
            finish_reason?: string;
            message?: { content?: string; reasoning_content?: string };
          }>;
        };
        const choice = dsJson?.choices?.[0];
        const msgObj = choice?.message;
        const finishReason = choice?.finish_reason ?? null;
        const content = (msgObj?.content || '').trim();
        if (!content) {
          if (finishReason === 'length') {
            console.warn(`[chatbotAgent] ${dsModel} exhausted max_tokens=${maxTokens} during reasoning; retrying fallback model`);
          }
          continue;
        }
        if (finishReason === 'length' && dsModel === 'deepseek-reasoner') {
          console.warn(`[chatbotAgent] ${dsModel} hit max_tokens=${maxTokens} (finish_reason=length); falling back to deepseek-chat for complete output`);
          continue;
        }

        deepseekReplyText = content;
        deepseekReasoning = (msgObj?.reasoning_content || '').trim() || null;
        deepseekStatus.used = true;
        deepseekStatus.model = dsModel;
        deepseekStatus.latencyMs = Date.now() - dsStarted;
        deepseekStatus.error = null;
        protocolSteps.push({
          step: `DeepSeek ${isDeepResearch ? 'Quant Verification' : 'Synthesis'} (${dsModel})`,
          detail: `${isDeepResearch ? 'Verified multi-provider math & guardrails' : 'Completed lookup response'} (${(deepseekStatus.latencyMs / 1000).toFixed(1)}s)`,
          status: 'ok',
        });
        break;
      } catch (err) {
        deepseekStatus.error = formatChatProviderError(err, 'DeepSeek');
        if (isBilling402Error(err)) {
          warnings.push(deepseekStatus.error);
          break;
        }
      }
    }
  } else if (mode === 'deepseek' && !deepseekConfigured) {
    deepseekStatus.error = 'DEEPSEEK_API_KEY is not configured in Settings > Secrets.';
  }

  const finalReply = deepseekReplyText || geminiReplyText;
  if (!finalReply) {
    const deterministicFallback = buildDeterministicBriefingReply(intent, deskCards);
    const combinedErr = [geminiStatus.error, deepseekStatus.error].filter(Boolean).join(' | ');
    return {
      ok: Boolean(deterministicFallback),
      generatedAt: nowIso,
      quoteTimestamp: nowIso,
      mode,
      responseMode: intent.responseMode,
      intent,
      reply: deterministicFallback,
      picks: [],
      parlay: null,
      deskCards,
      warnings: Array.from(
        new Set([
          ...warnings,
          ...(combinedErr ? [`LLM fallback active (${combinedErr}); showing deterministic market summary.`] : []),
        ])
      ),
      protocolSteps,
      toolCalls: toolInvocations,
      groundingSources,
      deepseekReasoning: null,
      health,
      providers: {
        gemini: geminiStatus,
        deepseek: deepseekStatus,
        workerDesk: {
          used: true,
          configured: true,
          model: 'Deterministic Multi-Provider Fallback',
          latencyMs: 0,
          error: null,
        },
      },
      disclaimer: DESK_DISCLAIMER,
      error: deterministicFallback ? undefined : combinedErr || 'No AI provider responded.',
    };
  }

  return {
    ok: true,
    generatedAt: nowIso,
    quoteTimestamp: nowIso,
    mode,
    responseMode: intent.responseMode,
    intent,
    reply: finalReply,
    picks: [],
    parlay: null,
    deskCards,
    warnings: Array.from(new Set(warnings)),
    protocolSteps,
    toolCalls: toolInvocations,
    groundingSources,
    deepseekReasoning,
    health,
    providers: {
      gemini: geminiStatus,
      deepseek: deepseekStatus,
    },
    disclaimer: DESK_DISCLAIMER,
  };
}
