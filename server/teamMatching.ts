/**
 * Canonical Team / Outcome Matching, Main-Line Market Filtering,
 * Pre-Game Slate Gating & Timezone-Consistent Date Formatting.
 *
 * Eliminates prefix/substring collisions (e.g., "Georgia" vs "Georgia Tech",
 * "Arizona" vs "Arizona State", "Michigan" vs "Michigan State"), rejects
 * alternate/period/prop moneyline contamination, gates pre-game slates against
 * live/finished fixtures, and formats weekday + MM/DD in one target IANA timezone.
 */

const GENERIC_TEAM_STOP_WORDS = new Set([
  'the',
  'fc',
  'sc',
  'cf',
  'ac',
  'at',
  'vs',
  'v',
  'of',
  'university',
  'college',
]);

/**
 * Distinguishing school/regional qualifiers that NEVER collapse into a shorter
 * base school name (e.g. "Georgia" != "Georgia Tech", "Arizona" != "Arizona State").
 */
const SCHOOL_QUALIFIER_TOKENS = new Set([
  'state',
  'tech',
  'am',
  'st',
  'north',
  'south',
  'east',
  'west',
  'northern',
  'southern',
  'eastern',
  'western',
  'central',
  'coastal',
  'atlantic',
  'pacific',
  'international',
  'poly',
  'christian',
  'methodist',
  'baptist',
  'oh',
  'fl',
  'pa',
  'ny',
  'ca',
  'tx',
  'mi',
  'il',
]);

/**
 * Normalize a team or outcome label for deterministic comparison.
 * Preserves distinguishing qualifiers like "State", "Tech", "A&M" (-> "am"),
 * and parenthetical campus tags like "(OH)".
 */
export function normalizeTeamName(raw: string | null | undefined): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/\ba\s*&\s*m\b/g, ' am ')
    .replace(/&/g, ' and ')
    .replace(/['’.]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenizeTeamName(raw: string | null | undefined): string[] {
  return normalizeTeamName(raw)
    .split(' ')
    .filter((tok) => tok.length >= 2 && !GENERIC_TEAM_STOP_WORDS.has(tok));
}

function extractQualifiers(tokens: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const t of tokens) {
    if (SCHOOL_QUALIFIER_TOKENS.has(t)) out.add(t);
  }
  return out;
}

function qualifiersClash(tokensA: readonly string[], tokensB: readonly string[]): boolean {
  const qA = extractQualifiers(tokensA);
  const qB = extractQualifiers(tokensB);
  for (const q of qA) {
    if (!qB.has(q)) return true;
  }
  for (const q of qB) {
    if (!qA.has(q)) return true;
  }
  return false;
}

/**
 * True if `shorter` tokens appear as an exact contiguous word-boundary prefix
 * of `longer` tokens (e.g. ["georgia", "tech"] prefix of ["georgia", "tech", "yellow", "jackets"]).
 */
function isTokenPrefix(shorter: readonly string[], longer: readonly string[]): boolean {
  if (shorter.length === 0 || shorter.length > longer.length) return false;
  for (let i = 0; i < shorter.length; i++) {
    if (shorter[i] !== longer[i]) return false;
  }
  return true;
}

/**
 * Score how well an outcome label matches a candidate team name.
 * Returns 0 for no match / qualifier collision, or a positive integer priority:
 *  - 100: exact normalized full-name match
 *  -  80: exact school/prefix match with no qualifier clash (e.g. "Georgia" <-> "Georgia Bulldogs",
 *         "Georgia Tech" <-> "Georgia Tech Yellow Jackets")
 *  -  65: high token overlap with identical qualifiers (e.g. "LA Lakers" <-> "Los Angeles Lakers")
 *  -  50: unambiguous trailing mascot token match (>= 4 chars, not a school qualifier, no qualifier clash)
 */
export function scoreTeamLabelMatch(label: string, teamName: string): number {
  const normLabel = normalizeTeamName(label);
  const normTeam = normalizeTeamName(teamName);
  if (!normLabel || !normTeam) return 0;
  if (normLabel === normTeam) return 100;

  const tokLabel = tokenizeTeamName(label);
  const tokTeam = tokenizeTeamName(teamName);
  if (tokLabel.length === 0 || tokTeam.length === 0) return 0;

  // Hard guard: never match across mismatched school/regional qualifiers
  // ("Georgia" vs "Georgia Tech", "Arizona" vs "Arizona State", "Michigan" vs "Michigan State")
  if (qualifiersClash(tokLabel, tokTeam)) return 0;

  // Exact token-sequence prefix match (e.g., "Georgia" vs "Georgia Bulldogs")
  if (isTokenPrefix(tokLabel, tokTeam) || isTokenPrefix(tokTeam, tokLabel)) {
    return 80;
  }

  // Exact token-sequence suffix match (e.g., "Bulldogs" vs "Georgia Bulldogs",
  // "Yellow Jackets" vs "Georgia Tech Yellow Jackets")
  const shorter = tokLabel.length <= tokTeam.length ? tokLabel : tokTeam;
  const longer = tokLabel.length <= tokTeam.length ? tokTeam : tokLabel;
  const suffixOffset = longer.length - shorter.length;
  let suffixMatches = shorter.length > 0;
  for (let i = 0; i < shorter.length; i++) {
    if (longer[suffixOffset + i] !== shorter[i]) {
      suffixMatches = false;
      break;
    }
  }
  if (suffixMatches && shorter.every((t) => !SCHOOL_QUALIFIER_TOKENS.has(t))) {
    const last = shorter[shorter.length - 1];
    if (shorter.length >= 2 || (last && last.length >= 4)) {
      return 65;
    }
  }

  // Token overlap (requires majority overlap AND matching trailing mascot or >=2 tokens)
  const setB = new Set(tokTeam);
  const shared = tokLabel.filter((t) => setB.has(t));
  if (shared.length >= 2 && shared.length / Math.min(tokLabel.length, tokTeam.length) >= 0.6) {
    return 60;
  }

  const mascotLabel = tokLabel[tokLabel.length - 1];
  const mascotTeam = tokTeam[tokTeam.length - 1];
  if (
    mascotLabel &&
    mascotTeam &&
    mascotLabel === mascotTeam &&
    mascotLabel.length >= 5 &&
    !SCHOOL_QUALIFIER_TOKENS.has(mascotLabel) &&
    // Do not match two single-word different cities/schools via a shared non-mascot word
    (tokLabel.length >= 2 || tokTeam.length >= 2)
  ) {
    return 50;
  }

  return 0;
}

/**
 * Strict team name equality/equivalence check for event merging and outcome matching.
 * Never collides base school names with suffixed rivals ("Georgia" vs "Georgia Tech",
 * "Arizona" vs "Arizona State", "Michigan" vs "Michigan State").
 */
export function teamsMatchStrict(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return scoreTeamLabelMatch(a, b) > 0;
}

export interface TwoWayOutcomeMatchOptions<T> {
  getLabel: (item: T) => string;
  getCanonicalId?: (item: T) => string | null | undefined;
  getSideHint?: (item: T) => 'home' | 'away' | null | undefined;
  canonicalHomeId?: string | null;
  canonicalAwayId?: string | null;
}

/**
 * Bind two-way market outcomes to (homeTeam, awayTeam) without prefix collisions.
 *
 * Resolution order:
 *  1. Canonical team IDs (if provided on both teams & outcomes)
 *  2. Exact normalized full-name matching
 *  3. Descending normalized character-length candidate binding (longer names like
 *     "Georgia Tech" or "Arizona State" bind and consume their outcome BEFORE
 *     shorter prefix names like "Georgia" or "Arizona")
 *  4. Explicit provider side hints ('home' / 'away') only if still unresolved
 *
 * Always asserts that Leg A (home) and Leg B (away) map to distinct source outcomes;
 * otherwise returns null (fail closed).
 */
export function matchTwoWayOutcomes<T>(
  outcomes: readonly T[],
  homeTeam: string,
  awayTeam: string,
  options: TwoWayOutcomeMatchOptions<T>
): { home: T; away: T; homeIndex: number; awayIndex: number } | null {
  if (!Array.isArray(outcomes) || outcomes.length < 2) return null;

  let homeIndex = -1;
  let awayIndex = -1;
  const consumed = new Set<number>();

  // 1. Canonical team ID pass
  if (options.getCanonicalId && options.canonicalHomeId && options.canonicalAwayId) {
    const targetHomeId = String(options.canonicalHomeId).trim().toLowerCase();
    const targetAwayId = String(options.canonicalAwayId).trim().toLowerCase();
    if (targetHomeId && targetAwayId && targetHomeId !== targetAwayId) {
      for (let i = 0; i < outcomes.length; i++) {
        const oid = String(options.getCanonicalId(outcomes[i]) || '').trim().toLowerCase();
        if (!oid) continue;
        if (oid === targetHomeId && homeIndex === -1) {
          homeIndex = i;
          consumed.add(i);
        } else if (oid === targetAwayId && awayIndex === -1) {
          awayIndex = i;
          consumed.add(i);
        }
      }
      if (homeIndex !== -1 && awayIndex !== -1 && homeIndex !== awayIndex) {
        return { home: outcomes[homeIndex], away: outcomes[awayIndex], homeIndex, awayIndex };
      }
      // Reset partial ID matches so name matching resolves cleanly
      homeIndex = -1;
      awayIndex = -1;
      consumed.clear();
    }
  }

  // 2 & 3. Sort candidates by descending normalized character length so
  // longer names ("Georgia Tech", "Arizona State", "Michigan State") bind and
  // consume their outcome BEFORE shorter prefix names ("Georgia", "Arizona", "Michigan").
  const candidates: Array<{ side: 'home' | 'away'; name: string; normLen: number }> = [
    { side: 'home' as const, name: homeTeam, normLen: normalizeTeamName(homeTeam).length },
    { side: 'away' as const, name: awayTeam, normLen: normalizeTeamName(awayTeam).length },
  ].sort((a, b) => b.normLen - a.normLen);

  // Pass A: exact normalized full-name match first (still longest-first)
  for (const cand of candidates) {
    const normTarget = normalizeTeamName(cand.name);
    if (!normTarget) continue;
    for (let i = 0; i < outcomes.length; i++) {
      if (consumed.has(i)) continue;
      if (normalizeTeamName(options.getLabel(outcomes[i])) === normTarget) {
        if (cand.side === 'home' && homeIndex === -1) {
          homeIndex = i;
          consumed.add(i);
          break;
        }
        if (cand.side === 'away' && awayIndex === -1) {
          awayIndex = i;
          consumed.add(i);
          break;
        }
      }
    }
  }

  // Pass B: scored strict token/prefix/mascot matching (longest candidate first)
  for (const cand of candidates) {
    if ((cand.side === 'home' && homeIndex !== -1) || (cand.side === 'away' && awayIndex !== -1)) {
      continue;
    }
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < outcomes.length; i++) {
      if (consumed.has(i)) continue;
      const score = scoreTeamLabelMatch(options.getLabel(outcomes[i]), cand.name);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) {
      if (cand.side === 'home') homeIndex = bestIdx;
      else awayIndex = bestIdx;
      consumed.add(bestIdx);
    }
  }

  // Pass C: explicit side hint fallback ('home' / 'away') only if still unresolved
  if ((homeIndex === -1 || awayIndex === -1) && options.getSideHint) {
    for (let i = 0; i < outcomes.length; i++) {
      if (consumed.has(i)) continue;
      const hint = options.getSideHint(outcomes[i]);
      if (hint === 'home' && homeIndex === -1) {
        homeIndex = i;
        consumed.add(i);
      } else if (hint === 'away' && awayIndex === -1) {
        awayIndex = i;
        consumed.add(i);
      }
    }
  }

  // Hard distinct-outcome assertion
  if (homeIndex === -1 || awayIndex === -1 || homeIndex === awayIndex) {
    return null;
  }

  return {
    home: outcomes[homeIndex],
    away: outcomes[awayIndex],
    homeIndex,
    awayIndex,
  };
}

// ============================================================================
// PRE-CALIBRATION MONEYLINE-TO-SPREAD SIGN SANITY CHECK
// ============================================================================

export interface SpreadMoneylineSignCheckInput {
  homeMl?: number | null;
  awayMl?: number | null;
  homeSpread?: number | null;
  awaySpread?: number | null;
  homeTeam?: string | null;
  awayTeam?: string | null;
}

export interface SpreadMoneylineSignCheckResult {
  ok: boolean;
  code: 'SIGN_MISMATCH' | null;
  reason: string | null;
}

/**
 * Pre-calibration Moneyline-to-Spread Sign Sanity Check.
 * Quarantines any line where consensus moneyline favorite/underdog polarity contradicts
 * the ingested spread sign (commonly caused by neutral-site home/away swaps across feeds).
 */
export function checkMoneylineSpreadSignSanity(
  input: SpreadMoneylineSignCheckInput
): SpreadMoneylineSignCheckResult {
  const { homeMl, awayMl, homeSpread, awaySpread, homeTeam, awayTeam } = input;
  const hLabel = homeTeam || 'Home';
  const aLabel = awayTeam || 'Away';

  const hasHomeSpread = typeof homeSpread === 'number' && Number.isFinite(homeSpread);
  const hasAwaySpread = typeof awaySpread === 'number' && Number.isFinite(awaySpread);

  // Opposite-side spreads must be exact negatives of each other
  if (hasHomeSpread && hasAwaySpread && Math.abs(homeSpread + awaySpread) > 0.01) {
    return {
      ok: false,
      code: 'SIGN_MISMATCH',
      reason: `SIGN_MISMATCH: opposing spreads do not sum to zero (${hLabel} ${homeSpread > 0 ? '+' : ''}${homeSpread}, ${aLabel} ${awaySpread > 0 ? '+' : ''}${awaySpread}).`,
    };
  }

  const effectiveHomeSpread = hasHomeSpread
    ? homeSpread
    : hasAwaySpread
      ? -awaySpread
      : null;

  if (effectiveHomeSpread == null) {
    return { ok: true, code: null, reason: null };
  }

  const hasHomeMl = typeof homeMl === 'number' && Number.isFinite(homeMl) && homeMl !== 0;
  const hasAwayMl = typeof awayMl === 'number' && Number.isFinite(awayMl) && awayMl !== 0;

  if (hasHomeMl && hasAwayMl) {
    // Any negative ML favorite paired with a positive ML underdog (or strictly stronger ML favorite <= -125)
    // must never carry a positive underdog spread (>= +0.5), and vice versa.
    const homeClearlyFav = (homeMl <= -105 && awayMl >= 100) || (homeMl <= -125 && homeMl < awayMl);
    const awayClearlyFav = (awayMl <= -105 && homeMl >= 100) || (awayMl <= -125 && awayMl < homeMl);

    if (homeClearlyFav && effectiveHomeSpread >= 0.5) {
      return {
        ok: false,
        code: 'SIGN_MISMATCH',
        reason: `SIGN_MISMATCH: ${hLabel} is moneyline favorite (${homeMl}) vs ${aLabel} (${awayMl > 0 ? `+${awayMl}` : awayMl}), but ingested spread prices ${hLabel} as underdog (+${effectiveHomeSpread}).`,
      };
    }

    if (awayClearlyFav && effectiveHomeSpread <= -0.5) {
      return {
        ok: false,
        code: 'SIGN_MISMATCH',
        reason: `SIGN_MISMATCH: ${aLabel} is moneyline favorite (${awayMl}) vs ${hLabel} (${homeMl > 0 ? `+${homeMl}` : homeMl}), but ingested spread prices ${hLabel} as favorite (${effectiveHomeSpread}).`,
      };
    }
  } else if (hasHomeMl) {
    if (homeMl <= -120 && effectiveHomeSpread >= 0.5) {
      return {
        ok: false,
        code: 'SIGN_MISMATCH',
        reason: `SIGN_MISMATCH: ${hLabel} ML ${homeMl} (favorite) contradicts underdog spread +${effectiveHomeSpread}.`,
      };
    }
    if (homeMl >= 120 && effectiveHomeSpread <= -0.5) {
      return {
        ok: false,
        code: 'SIGN_MISMATCH',
        reason: `SIGN_MISMATCH: ${hLabel} ML +${homeMl} (underdog) contradicts favorite spread ${effectiveHomeSpread}.`,
      };
    }
  } else if (hasAwayMl) {
    if (awayMl <= -120 && effectiveHomeSpread <= -0.5) {
      return {
        ok: false,
        code: 'SIGN_MISMATCH',
        reason: `SIGN_MISMATCH: ${aLabel} ML ${awayMl} (favorite) contradicts ${hLabel} favorite spread ${effectiveHomeSpread}.`,
      };
    }
    if (awayMl >= 120 && effectiveHomeSpread >= 0.5) {
      return {
        ok: false,
        code: 'SIGN_MISMATCH',
        reason: `SIGN_MISMATCH: ${aLabel} ML +${awayMl} (underdog) contradicts ${hLabel} underdog spread +${effectiveHomeSpread}.`,
      };
    }
  }

  return { ok: true, code: null, reason: null };
}

// ============================================================================
// CANONICAL CROSS-PROVIDER EVENT MATCHING (±15m WINDOW + NEUTRAL-SITE SWAPS)
// ============================================================================

export const CANONICAL_TIME_WINDOW_MS = 15 * 60_000;

export interface CanonicalEventDescriptor {
  homeTeam: string;
  awayTeam: string;
  homeTeamId?: string | null;
  awayTeamId?: string | null;
  start?: string | null;
  startTs?: number | null;
}

export interface CanonicalEventMatchResult {
  matched: boolean;
  swapped: boolean;
  timeDiffMs: number | null;
  matchMethod: 'team_id' | 'team_name' | 'none';
}

function parseEventStartMs(desc: CanonicalEventDescriptor): number | null {
  if (typeof desc.startTs === 'number' && Number.isFinite(desc.startTs) && desc.startTs > 0) {
    return desc.startTs;
  }
  if (desc.start) {
    const parsed = Date.parse(desc.start);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function normalizeTeamId(id: string | null | undefined): string {
  return String(id || '').trim().toLowerCase();
}

/**
 * Standardizes cross-provider event joins by matching on canonical team_id (preferred)
 * or strict normalized team names — handling neutral-site home/away swaps — within
 * a ±15-minute commence_time window when timestamps are available.
 */
export function matchCanonicalEvent(
  a: CanonicalEventDescriptor,
  b: CanonicalEventDescriptor,
  opts?: { maxTimeDiffMs?: number }
): CanonicalEventMatchResult {
  const maxTimeDiffMs = opts?.maxTimeDiffMs ?? CANONICAL_TIME_WINDOW_MS;
  const aMs = parseEventStartMs(a);
  const bMs = parseEventStartMs(b);
  const timeDiffMs = aMs != null && bMs != null ? Math.abs(aMs - bMs) : null;

  if (timeDiffMs != null && timeDiffMs > maxTimeDiffMs) {
    return { matched: false, swapped: false, timeDiffMs, matchMethod: 'none' };
  }

  // 1. Canonical team_id match (direct or neutral-site swapped)
  const aHomeId = normalizeTeamId(a.homeTeamId);
  const aAwayId = normalizeTeamId(a.awayTeamId);
  const bHomeId = normalizeTeamId(b.homeTeamId);
  const bAwayId = normalizeTeamId(b.awayTeamId);

  if (aHomeId && aAwayId && bHomeId && bAwayId && aHomeId !== aAwayId && bHomeId !== bAwayId) {
    if (aHomeId === bHomeId && aAwayId === bAwayId) {
      return { matched: true, swapped: false, timeDiffMs, matchMethod: 'team_id' };
    }
    if (aHomeId === bAwayId && aAwayId === bHomeId) {
      return { matched: true, swapped: true, timeDiffMs, matchMethod: 'team_id' };
    }
  }

  // 2. Strict team name match (direct or neutral-site swapped)
  const directMatch = teamsMatchStrict(a.homeTeam, b.homeTeam) && teamsMatchStrict(a.awayTeam, b.awayTeam);
  if (directMatch) {
    return { matched: true, swapped: false, timeDiffMs, matchMethod: 'team_name' };
  }

  const swappedMatch = teamsMatchStrict(a.homeTeam, b.awayTeam) && teamsMatchStrict(a.awayTeam, b.homeTeam);
  if (swappedMatch) {
    return { matched: true, swapped: true, timeDiffMs, matchMethod: 'team_name' };
  }

  return { matched: false, swapped: false, timeDiffMs, matchMethod: 'none' };
}

// ============================================================================
// MAIN-LINE MARKET FILTERS (REJECT ALT / PERIOD / PROP CONTAMINATION)
// ============================================================================

const NON_MAIN_MARKET_RE =
  /\b(alt|alternate|1st|2nd|3rd|4th|1q|2q|3q|4q|q1|q2|q3|q4|1h|2h|h1|h2|1p|2p|3p|p1|p2|p3|f5|first\s*5|quarter|half|halves|period|inning|innings|set\s*\d|round\s*\d|3[\s-]*way|three[\s-]*way|regulation|draw\s*no\s*bet|dnb|double\s*chance|player|prop|props|team\s*total|race\s*to|winning\s*margin|margin|overtime|live|in[\s-]*play|micro|next|correct\s*score|both\s*teams|parlay|sgp|teaser|pleaser)\b/i;

export function isMainFullGameMoneylineMarket(marketNameOrKey: string | null | undefined): boolean {
  const m = String(marketNameOrKey || '').trim().toLowerCase();
  if (!m) return false;
  if (NON_MAIN_MARKET_RE.test(m)) return false;
  return (
    m === 'h2h' ||
    m === 'ml' ||
    m === 'moneyline' ||
    m === 'money line' ||
    m === 'game moneyline' ||
    m === 'full game moneyline' ||
    m === 'match winner' ||
    m === 'fight winner' ||
    m === 'winner' ||
    m === 'to win' ||
    m === 'money_line'
  );
}

export function isMainFullGameSpreadMarket(marketNameOrKey: string | null | undefined): boolean {
  const m = String(marketNameOrKey || '').trim().toLowerCase();
  if (!m) return false;
  if (NON_MAIN_MARKET_RE.test(m)) return false;
  return (
    m === 'spread' ||
    m === 'spreads' ||
    m === 'point spread' ||
    m === 'game spread' ||
    m === 'puck line' ||
    m === 'run line' ||
    m === 'handicap' ||
    m === 'match_handicap_(2-way)' ||
    m === 'asian handicap'
  );
}

export function isMainFullGameTotalMarket(marketNameOrKey: string | null | undefined): boolean {
  const m = String(marketNameOrKey || '').trim().toLowerCase();
  if (!m) return false;
  if (NON_MAIN_MARKET_RE.test(m)) return false;
  return (
    m === 'total' ||
    m === 'totals' ||
    m === 'total points' ||
    m === 'game total' ||
    m === 'total goals' ||
    m === 'total runs' ||
    m === 'over/under' ||
    m === 'ou' ||
    m === 'total_points_(over/under)'
  );
}

// ============================================================================
// PRE-GAME GATE & TIMEZONE-CONSISTENT DATE FORMATTING
// ============================================================================

const LIVE_STATUS_SET = new Set(['in', 'in_progress', 'live', 'inplay', 'halftime', 'in-play']);
const FINAL_STATUS_SET = new Set([
  'post',
  'final',
  'finished',
  'completed',
  'closed',
  'cancelled',
  'canceled',
  'postponed',
  'suspended',
]);
const PREGAME_STATUS_SET = new Set(['pre', 'scheduled', 'not_started', 'upcoming', 'not-started']);

/** Hard pre-game cutoff buffer: pre-game picks expire 60 seconds before commence_time */
export const PREGAME_CUTOFF_BUFFER_MS = 60_000;

export function normalizeEventLifecycleStatus(
  status?: string | null,
  start?: string | null,
  startTs?: number | null,
  nowMs = Date.now()
): 'scheduled' | 'in_progress' | 'final' {
  const s = String(status || '').trim().toLowerCase();
  if (FINAL_STATUS_SET.has(s)) return 'final';
  if (LIVE_STATUS_SET.has(s)) return 'in_progress';

  const commenceMs =
    typeof startTs === 'number' && Number.isFinite(startTs)
      ? startTs
      : start
        ? Date.parse(start)
        : NaN;

  if (Number.isFinite(commenceMs)) {
    if (commenceMs - nowMs > PREGAME_CUTOFF_BUFFER_MS) return 'scheduled';
    // Started more than 5 hours ago with no explicit live marker -> treat as final
    if (nowMs - commenceMs > 5 * 3_600_000) return 'final';
    return 'in_progress';
  }

  if (PREGAME_STATUS_SET.has(s)) return 'scheduled';
  return 'scheduled';
}

/**
 * Strict pre-game gate: requires pre-game status (scheduled / not_started / pre)
 * AND commence_time strictly beyond the 60-second pre-start cutoff (now < commence_time - 60s).
 */
export function isPregameEvent(input: {
  status?: string | null;
  start?: string | null;
  startTs?: number | null;
  nowMs?: number;
  cutoffBufferMs?: number;
}): boolean {
  const nowMs = input.nowMs ?? Date.now();
  const bufferMs = input.cutoffBufferMs ?? PREGAME_CUTOFF_BUFFER_MS;
  const s = String(input.status || '').trim().toLowerCase();
  if (s && !PREGAME_STATUS_SET.has(s)) return false;

  const commenceMs =
    typeof input.startTs === 'number' && Number.isFinite(input.startTs)
      ? input.startTs
      : input.start
        ? Date.parse(input.start)
        : NaN;

  if (!Number.isFinite(commenceMs)) return false;
  return commenceMs - nowMs > bufferMs;
}

export function isLiveInProgressEvent(input: {
  status?: string | null;
  start?: string | null;
  startTs?: number | null;
  nowMs?: number;
}): boolean {
  return normalizeEventLifecycleStatus(input.status, input.start, input.startTs, input.nowMs) === 'in_progress';
}

export interface FormattedEventDate {
  timeZone: string;
  weekday: string;
  mmdd: string;
  ymd: string;
  time: string;
  label: string;
  fullLabel: string;
}

function resolveSafeTimeZone(timeZone?: string | null): string {
  const candidate = (timeZone || '').trim() || 'America/New_York';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date(0));
    return candidate;
  } catch {
    return 'America/New_York';
  }
}

/**
 * Format weekday ("Sat"), calendar date ("11/28"), YYYY-MM-DD, and clock time
 * from a single Intl.DateTimeFormat call pinned to one IANA timezone.
 * Prevents local-weekday / UTC-date drift (e.g. 2026-11-29T02:00Z -> "Sat 11/28" ET, never "Sat 11/29").
 */
export function formatEventDateInTimeZone(
  isoOrTs: string | number | null | undefined,
  timeZone = 'America/New_York'
): FormattedEventDate | null {
  if (isoOrTs == null) return null;
  const ts = typeof isoOrTs === 'number' ? isoOrTs : Date.parse(isoOrTs);
  if (!Number.isFinite(ts)) return null;

  const safeTz = resolveSafeTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(new Date(ts));

  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value || '';

  const weekday = get('weekday');
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hour = get('hour');
  const minute = get('minute');
  const dayPeriod = get('dayPeriod');

  if (!weekday || !month || !day) return null;
  const mmdd = `${month}/${day}`;
  const ymd = `${year}-${month}-${day}`;
  const time = hour && minute ? `${hour}:${minute} ${dayPeriod}`.trim() : '';
  const label = `${weekday} ${mmdd}`;
  const fullLabel = time ? `${label} ${time}` : label;

  return { timeZone: safeTz, weekday, mmdd, ymd, time, label, fullLabel };
}

/**
 * Compare an event's commence timestamp against a requested slate date
 * ("11-28", "11/28", "2026-11-28") strictly inside the target IANA timezone.
 */
export function matchesSlateDateInTimeZone(
  isoStart: string | null | undefined,
  slateDate: string | null | undefined,
  timeZone = 'America/New_York'
): boolean {
  if (!slateDate) return true;
  if (!isoStart) return false;
  const cleaned = slateDate.trim();
  const mdMatch = cleaned.match(/(\d{1,2})[-/](\d{1,2})$/);
  if (!mdMatch) return true;
  const targetM = String(Number(mdMatch[1])).padStart(2, '0');
  const targetD = String(Number(mdMatch[2])).padStart(2, '0');
  const targetMmdd = `${targetM}/${targetD}`;

  const formatted = formatEventDateInTimeZone(isoStart, timeZone);
  if (!formatted) return isoStart.includes(`${targetM}-${targetD}`);
  return formatted.mmdd === targetMmdd;
}

const DISPLAY_LEAGUE_BY_DOMAIN: Record<string, string> = {
  nfl: 'NFL',
  nba: 'NBA',
  nhl: 'NHL',
  mlb: 'MLB',
  wnba: 'WNBA',
  ncaaf: 'NCAA Football',
  ncaab: "NCAA Men's Basketball",
  soccer: 'Soccer',
  epl: 'Premier League',
  ucl: 'UEFA Champions League',
  uel: 'UEFA Europa League',
  mls: 'MLS',
  mma: 'UFC / MMA',
  ufc: 'UFC / MMA',
  boxing: 'Boxing',
  tennis: 'Tennis',
};

/**
 * Resolve raw/generic league labels (such as "ALL" or "americanfootball_ncaaf")
 * into clean human-readable league names matching Cross-Book Efficiency Audit cards.
 */
export function resolveDisplayLeague(domain?: string | null, rawLeague?: string | null): string {
  const cleanedRaw = String(rawLeague || '').trim();
  const rawLow = cleanedRaw.toLowerCase();
  if (cleanedRaw && rawLow !== 'all' && rawLow !== 'sports' && rawLow !== 'unknown') {
    if (rawLow === 'ncaaf' || rawLow === 'americanfootball_ncaaf') return 'NCAA Football';
    if (rawLow === 'ncaab' || rawLow === 'basketball_ncaab') return "NCAA Men's Basketball";
    if (rawLow === 'americanfootball_nfl') return 'NFL';
    if (rawLow === 'basketball_nba') return 'NBA';
    if (rawLow === 'icehockey_nhl') return 'NHL';
    if (rawLow === 'baseball_mlb') return 'MLB';
    if (rawLow === 'ucl' || rawLow === 'uefa.champions' || rawLow === 'soccer_uefa_champs_league') return 'UEFA Champions League';
    if (rawLow === 'uel' || rawLow === 'uefa.europa' || rawLow === 'soccer_uefa_europa_league') return 'UEFA Europa League';
    return cleanedRaw;
  }
  const domLow = String(domain || '').trim().toLowerCase();
  if (DISPLAY_LEAGUE_BY_DOMAIN[domLow]) return DISPLAY_LEAGUE_BY_DOMAIN[domLow];
  return cleanedRaw && rawLow !== 'all' ? cleanedRaw : domLow && domLow !== 'all' ? domLow.toUpperCase() : 'Sports';
}
