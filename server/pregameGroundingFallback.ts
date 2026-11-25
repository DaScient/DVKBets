import { GoogleGenAI } from '@google/genai';
import {
  getGroundingCircuitState,
  isBilling402Error,
  tripGrounding402Circuit,
} from './groundingCircuit.ts';
import { checkMoneylineSpreadSignSanity, teamsMatchStrict } from './teamMatching.ts';

export interface PregameGroundingRequest {
  eventId?: string | null;
  awayTeam: string;
  homeTeam: string;
  league?: string | null;
  startIso?: string | null;
  statusState?: string | null;
  primarySpread?: number | null;
  primaryHomeMl?: number | null;
  primaryAwayMl?: number | null;
  primaryTotal?: number | null;
  neutralSite?: boolean;
  venueName?: string | null;
  /** Optional injectable runner for deterministic offline regression tests */
  searchRunner?: (prompt: string) => Promise<{
    text: string;
    sources?: Array<{ title: string; url: string }>;
  }>;
}

export interface PregameGroundedMarketContext {
  triggered: boolean;
  source: 'gemini_google_search' | 'circuit_open' | 'not_needed' | 'unavailable';
  consensusFavorite: string | null;
  homeSpread: number | null;
  awaySpread: number | null;
  homeMl: number | null;
  awayMl: number | null;
  total: number | null;
  neutralSite: boolean | null;
  venueName: string | null;
  signMismatchWarning: string | null;
  summary: string | null;
  sources: Array<{ title: string; url: string }>;
}

const GEMINI_GROUNDING_MODEL = 'gemini-4-hydrogen';

export function needsPregameMarketGrounding(req: {
  statusState?: string | null;
  primarySpread?: number | null;
  primaryHomeMl?: number | null;
  primaryAwayMl?: number | null;
}): boolean {
  const st = (req.statusState || 'pre').toLowerCase();
  const isActivePregame = st === 'pre' || st === 'scheduled' || st === '';
  if (!isActivePregame) return false;
  const missingSpread = req.primarySpread == null || !Number.isFinite(req.primarySpread);
  const missingMl =
    (req.primaryHomeMl == null || !Number.isFinite(req.primaryHomeMl)) &&
    (req.primaryAwayMl == null || !Number.isFinite(req.primaryAwayMl));
  return missingSpread || missingMl;
}

function parseNumberOrNull(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const cleaned = v.trim().replace(/^\+/, '');
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  if (!raw) return null;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw.trim();
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace < 0 || lastBrace <= firstBrace) return null;
  try {
    const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function parsePregameGroundingPayload(
  rawText: string,
  homeTeam: string,
  awayTeam: string,
  sources: Array<{ title: string; url: string }> = []
): PregameGroundedMarketContext {
  const obj = extractJsonObject(rawText);
  if (!obj) {
    return {
      triggered: true,
      source: 'gemini_google_search',
      consensusFavorite: null,
      homeSpread: null,
      awaySpread: null,
      homeMl: null,
      awayMl: null,
      total: null,
      neutralSite: null,
      venueName: null,
      signMismatchWarning: null,
      summary: rawText.trim().slice(0, 500) || null,
      sources,
    };
  }

  let homeSpread = parseNumberOrNull(obj.homeSpread);
  let awaySpread = parseNumberOrNull(obj.awaySpread);
  const homeMl = parseNumberOrNull(obj.homeMoneyline ?? obj.homeMl);
  const awayMl = parseNumberOrNull(obj.awayMoneyline ?? obj.awayMl);
  const total = parseNumberOrNull(obj.total ?? obj.overUnder);
  const favRaw = typeof obj.consensusFavorite === 'string' ? obj.consensusFavorite.trim() : null;
  const favSpreadRaw = parseNumberOrNull(obj.favoriteSpread);

  // Bind favoriteSpread strictly by team name (NEVER positional)
  if (homeSpread == null && awaySpread == null && favRaw && favSpreadRaw != null) {
    const negFavSpread = favSpreadRaw > 0 ? -favSpreadRaw : favSpreadRaw;
    const isHomeFav = teamsMatchStrict(favRaw, homeTeam);
    const isAwayFav = teamsMatchStrict(favRaw, awayTeam);
    if (isHomeFav && !isAwayFav) {
      homeSpread = negFavSpread;
      awaySpread = -negFavSpread;
    } else if (isAwayFav && !isHomeFav) {
      awaySpread = negFavSpread;
      homeSpread = -negFavSpread;
    }
  }

  if (homeSpread == null && awaySpread != null) homeSpread = -awaySpread;
  if (awaySpread == null && homeSpread != null) awaySpread = -homeSpread;

  const signCheck = checkMoneylineSpreadSignSanity({
    homeMl,
    awayMl,
    homeSpread,
    awaySpread,
    homeTeam,
    awayTeam,
  });

  const verifiedHomeSpread = signCheck.ok ? homeSpread : null;
  const verifiedAwaySpread = signCheck.ok ? awaySpread : null;

  let consensusFavorite = favRaw || null;
  if (!consensusFavorite) {
    if (verifiedHomeSpread != null && verifiedHomeSpread !== 0) {
      consensusFavorite = verifiedHomeSpread < 0 ? homeTeam : awayTeam;
    } else if (homeMl != null && awayMl != null && homeMl !== awayMl) {
      consensusFavorite = homeMl < awayMl ? homeTeam : awayTeam;
    }
  }

  const neutralSite = typeof obj.neutralSite === 'boolean' ? obj.neutralSite : null;
  const venueName =
    typeof obj.venueName === 'string' && obj.venueName.trim() ? obj.venueName.trim() : null;
  const summary =
    typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim() : null;

  return {
    triggered: true,
    source: 'gemini_google_search',
    consensusFavorite,
    homeSpread: verifiedHomeSpread,
    awaySpread: verifiedAwaySpread,
    homeMl,
    awayMl,
    total,
    neutralSite,
    venueName,
    signMismatchWarning: signCheck.ok ? null : signCheck.reason || 'Grounded spread/moneyline sign conflict',
    summary,
    sources,
  };
}

/**
 * Automatically retrieves live web-grounded consensus spreads, favorite/underdog orientation,
 * and neutral-site venue context via Gemini Google Search whenever an active pregame event's
 * primary feed is missing spread or moneyline fields.
 */
export async function fetchPregameMarketAndVenueGrounding(
  req: PregameGroundingRequest
): Promise<PregameGroundedMarketContext> {
  if (!needsPregameMarketGrounding(req)) {
    return {
      triggered: false,
      source: 'not_needed',
      consensusFavorite: null,
      homeSpread: req.primarySpread ?? null,
      awaySpread: req.primarySpread != null ? -req.primarySpread : null,
      homeMl: req.primaryHomeMl ?? null,
      awayMl: req.primaryAwayMl ?? null,
      total: req.primaryTotal ?? null,
      neutralSite: req.neutralSite ?? null,
      venueName: req.venueName ?? null,
      signMismatchWarning: null,
      summary: null,
      sources: [],
    };
  }

  const dateHint = req.startIso ? req.startIso.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const prompt = [
    `Search live sportsbook consensus odds and venue details for the upcoming ${req.league || 'sports'} matchup:`,
    `Team 1 (listed away): ${req.awayTeam}`,
    `Team 2 (listed home): ${req.homeTeam}`,
    `Scheduled date: ${dateHint}`,
    req.eventId ? `Event ID reference: ${req.eventId}` : '',
    '',
    'Return ONLY a valid JSON object (no markdown commentary outside JSON) with these exact keys:',
    '{',
    `  "consensusFavorite": "<exact team name of the consensus favorite, or null if unknown>",`,
    `  "favoriteSpread": <negative number e.g. -3.5 for the favorite, or null>,`,
    `  "homeSpread": <signed point spread for "${req.homeTeam}", or null>,`,
    `  "awaySpread": <signed point spread for "${req.awayTeam}", or null>,`,
    `  "homeMoneyline": <integer American odds for "${req.homeTeam}", or null>,`,
    `  "awayMoneyline": <integer American odds for "${req.awayTeam}", or null>,`,
    `  "total": <consensus over/under total number, or null>,`,
    `  "neutralSite": <true if played at a neutral tournament/showcase venue, false if true home court/field, or null>,`,
    `  "venueName": "<arena/stadium name and city/state, e.g. T-Mobile Arena, Las Vegas, NV, or null>",`,
    `  "summary": "<1-2 concise factual sentences citing current consensus spread, favorite, and venue>"`,
    '}',
    'STRICT RULE: Never fabricate odds. Return null for any field not verified in live search results.',
  ]
    .filter(Boolean)
    .join('\n');

  if (req.searchRunner) {
    const out = await req.searchRunner(prompt);
    return parsePregameGroundingPayload(out.text, req.homeTeam, req.awayTeam, out.sources || []);
  }

  const circuit = getGroundingCircuitState();
  if (circuit.open) {
    return {
      triggered: true,
      source: 'circuit_open',
      consensusFavorite: null,
      homeSpread: null,
      awaySpread: null,
      homeMl: null,
      awayMl: null,
      total: req.primaryTotal ?? null,
      neutralSite: req.neutralSite ?? null,
      venueName: req.venueName ?? null,
      signMismatchWarning: null,
      summary: circuit.alert || 'Live web grounding circuit is open.',
      sources: [],
    };
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return {
      triggered: true,
      source: 'unavailable',
      consensusFavorite: null,
      homeSpread: null,
      awaySpread: null,
      homeMl: null,
      awayMl: null,
      total: req.primaryTotal ?? null,
      neutralSite: req.neutralSite ?? null,
      venueName: req.venueName ?? null,
      signMismatchWarning: null,
      summary: 'GEMINI_API_KEY not configured for live consensus fallback grounding.',
      sources: [],
    };
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const response = await ai.models.generateContent({
      model: GEMINI_GROUNDING_MODEL,
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
    });
    const text = response.text || '';
    const candidate = response.candidates?.[0];
    const chunks = candidate?.groundingMetadata?.groundingChunks || [];
    const sources: Array<{ title: string; url: string }> = [];
    for (const c of chunks) {
      const uri = c?.web?.uri;
      if (uri && (uri.startsWith('http://') || uri.startsWith('https://'))) {
        sources.push({
          title: c.web?.title || uri,
          url: uri,
        });
      }
    }
    return parsePregameGroundingPayload(text, req.homeTeam, req.awayTeam, sources.slice(0, 6));
  } catch (err) {
    if (isBilling402Error(err)) {
      tripGrounding402Circuit(err instanceof Error ? err.message : 'HTTP 402 grounding credit depletion');
    }
    return {
      triggered: true,
      source: 'unavailable',
      consensusFavorite: null,
      homeSpread: null,
      awaySpread: null,
      homeMl: null,
      awayMl: null,
      total: req.primaryTotal ?? null,
      neutralSite: req.neutralSite ?? null,
      venueName: req.venueName ?? null,
      signMismatchWarning: null,
      summary: err instanceof Error ? `Fallback grounding error: ${err.message}` : 'Fallback grounding unavailable.',
      sources: [],
    };
  }
}
