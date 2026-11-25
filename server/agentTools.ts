import { Type, type FunctionDeclaration } from '@google/genai';
import type { AgentToolInvocationSummary, DeskStructuredCards } from '../src/types/chatbot.ts';
import type { BookKey, SgpLegInput } from '../src/types/sports.ts';
import {
  buildArbBoard,
  buildTelemetryComplianceReport,
  fetchAttributedNewsCatalysts,
  fetchCrossVenueFutures,
  fetchGameSegmentsBoard,
  fetchLiveEventAnalysis,
  fetchLiveGamesBoard,
  fetchPlayerPropsBoard,
} from './multiTierFeeds.ts';
import { fetchWorkerReplay, fetchWorkerSgp } from './dvkWorkerClient.ts';
import {
  americanToDecimal,
  assertComplianceStateMatchesSelection,
  evaluatePropsAndSgp,
} from './predictionsQuant.ts';
import { getLivePolicySlateSignals, getReadOnlyPolicyRegistry } from './rl/livePolicySignals.ts';
import { RL_SPORT_KEYS, type RlSportKey } from '../src/lib/rl/types.ts';

const ALLOWED_DOMAINS = new Set(['all', 'nfl', 'nba', 'nhl', 'mlb', 'ncaaf', 'ncaab', 'soccer', 'ufc']);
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

function cleanDomain(raw: unknown, fallback = 'all'): string {
  const d = String(raw || fallback).trim().toLowerCase();
  return ALLOWED_DOMAINS.has(d) ? d : fallback;
}

function cleanShortString(raw: unknown, maxLen = 80): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, maxLen);
  return trimmed.length > 0 ? trimmed : null;
}

function cleanRlSport(raw: unknown, fallback: RlSportKey | 'ALL' = 'ALL'): RlSportKey | 'ALL' {
  const s = String(raw || '').trim().toUpperCase();
  if (s === 'ALL') return 'ALL';
  if ((RL_SPORT_KEYS as readonly string[]).includes(s)) return s as RlSportKey;
  return fallback;
}

export const DESK_AGENT_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'scan_cross_book_markets',
    description:
      'Scan live multi-book sportsbook odds (FanDuel, DraftKings, Fanatics, BetMGM, Caesars, Pinnacle/SGO Fair) via PropLine API v1, Odds-API.io v3, The Odds API v4, SportsGameOdds v2, and GetOdds v1. Returns verified pure arbs (impliedSum < 0.996 with $100 integer stake splits and palp-risk flags), cross-book middles, tightest near-arbs, sharp-vs-retail edges, and +EV value bets.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        domain: {
          type: Type.STRING,
          description: 'Sport domain: all, nfl, nba, nhl, mlb, ncaaf, or ncaab.',
        },
        slateDate: {
          type: Type.STRING,
          description: 'Optional YYYY-MM-DD slate date filter.',
        },
        books: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Optional list of books to inspect (e.g. ["fanduel", "draftkings", "fanatics", "betmgm"]).',
        },
        teamQuery: {
          type: Type.STRING,
          description: 'Optional team name to filter line-shopping matrix results.',
        },
        includeLive: {
          type: Type.BOOLEAN,
          description:
            'Defaults to false (pre-game only: scheduled/not_started with commenceTime > now). Set true ONLY when the user explicitly asks for live/in-play markets.',
        },
      },
    },
  },
  {
    name: 'inspect_live_game_state',
    description:
      'Fetch real-time in-play scores, period, clock, red-zone status, play-by-play timestamps (ESPN + Realtime Sports API), and live sportsbook odds (SportsGameOdds) to compute exact oddsLatencyMs staleness warnings (>20s or post-play lag) and live total pace divergence.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        domain: {
          type: Type.STRING,
          description: 'Sport domain: all, nfl, nba, nhl, mlb, ncaaf, or ncaab.',
        },
        eventId: {
          type: Type.STRING,
          description: 'Optional specific eventId for deep single-event play-by-play inspection.',
        },
        teamQuery: {
          type: Type.STRING,
          description: 'Optional team name filter to focus on a specific live game.',
        },
      },
    },
  },
  {
    name: 'audit_player_props_and_injuries',
    description:
      'Retrieve live sportsbook & DFS player props (native BetsWorker FanDuel ATTD/TD/Alt-Yards with ESPN boxscore settlement, PropLine API v1, SportsGameOdds v2, GetOdds FanDuel/DK/PrizePicks/Underdog, Odds-API.io v3, The Odds API v4), milestone ladders, fair no-vig probabilities, and official Realtime Sports API injury/availability designations (OUT, DOUBTFUL, QUESTIONABLE, ACTIVE).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        domain: {
          type: Type.STRING,
          description: 'Sport domain: nfl, nba, nhl, mlb, ncaaf, or ncaab.',
        },
        player: {
          type: Type.STRING,
          description: 'Optional player name to filter props and official injury status.',
        },
        team: {
          type: Type.STRING,
          description: 'Optional team name to filter props and official injury alerts.',
        },
      },
    },
  },
  {
    name: 'inspect_game_segments',
    description:
      'Fetch live 1Q, 1H, F5 (First 5 Innings), First Score, and Overtime derivative lines across sportsbooks from SportsGameOdds v2, including fair prices and edge percentages.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        domain: {
          type: Type.STRING,
          description: 'Sport domain: all, nfl, nba, nhl, mlb, ncaaf, or ncaab.',
        },
        teamQuery: {
          type: Type.STRING,
          description: 'Optional team name filter for segment lines.',
        },
      },
    },
  },
  {
    name: 'evaluate_sgp_correlation',
    description:
      'Run deterministic Same-Game Parlay (SGP) correlation analysis computing uncorrelated vs estimated true joint odds, SGP correlation tax %, positive/negative leg interactions, and injury/weather (>24 kph wind) void risk flags.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        legs: {
          type: Type.ARRAY,
          description: 'Array of 2 to 8 SGP legs.',
          items: {
            type: Type.OBJECT,
            properties: {
              label: { type: Type.STRING, description: 'Leg description e.g. "Mahomes Over 265.5 Pass Yds"' },
              odds: { type: Type.NUMBER, description: 'American odds e.g. -110 or +145' },
              marketType: { type: Type.STRING, description: 'e.g. passing_yards, receiving_yards, rushing_yards, total, spread, anytime_td' },
              side: { type: Type.STRING, description: 'over, under, home, away, yes, or no' },
              team: { type: Type.STRING, description: 'Team name if applicable' },
              injuryStatus: { type: Type.STRING, description: 'ACTIVE, QUESTIONABLE, DOUBTFUL, or OUT' },
            },
            required: ['label', 'odds'],
          },
        },
        quotedSgpAmerican: {
          type: Type.NUMBER,
          description: 'Optional sportsbook quoted SGP American odds to compute exact correlation tax.',
        },
        windKph: {
          type: Type.NUMBER,
          description: 'Optional wind speed in kph to flag outdoor weather risk (>24 kph).',
        },
        eventId: {
          type: Type.STRING,
          description: 'Optional BetsWorker eventId to also query native FanDuel SGP pricing (/api/sgp).',
        },
        domain: {
          type: Type.STRING,
          description: 'Optional sport domain when querying native BetsWorker /api/sgp.',
        },
        workerLegs: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Optional native BetsWorker leg specs e.g. ["attd:Josh Allen", "passYdsAlt:Josh Allen"].',
        },
      },
      required: ['legs'],
    },
  },
  {
    name: 'compare_cross_venue_futures',
    description:
      'Compare live Polymarket Gamma & Kalshi order-book implied probabilities and USD liquidity against live sportsbook championship futures (The Odds API v4), flagging >=4.0 percentage point divergences when liquidity >= $10,000 alongside fee and settlement differences.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Optional search filter e.g. "Super Bowl", "NBA", "Chiefs", "Stanley Cup", or "Fed".',
        },
      },
    },
  },
  {
    name: 'check_feed_telemetry_and_compliance',
    description:
      'Inspect live upstream API telemetry (Odds-API.io, The Odds API v4, SportsGameOdds, GetOdds, Realtime Sports API, ESPN, BetsWorker circuits, subrequest budget & latencies), official breaking news/injury catalysts, and US state-level regulatory compliance rules (legal sportsbooks, college player prop bans).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        stateCode: {
          type: Type.STRING,
          description: 'Two-letter US state code e.g. CA, NY, NJ, TX, OH, MA, IL.',
        },
        newsDomain: {
          type: Type.STRING,
          description: 'Optional sport domain for attributed official injury & news catalysts.',
        },
      },
    },
  },
  {
    name: 'run_worker_replay_backtest',
    description:
      'Run BetsWorker deterministic offline replay & calibration harness (/api/replay) to inspect Brier score, hit rate, band calibration, and home bias on bundled fixtures (e.g. demo-mixed), optionally grading ungraded fixtures against live ESPN scoreboards.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        fixture: {
          type: Type.STRING,
          description: 'Fixture name (default "demo-mixed").',
        },
        grade: {
          type: Type.BOOLEAN,
          description: 'When true, grade ungraded fixture events against live ESPN scoreboards.',
        },
      },
    },
  },
  {
    name: 'get_rl_deployed_policies',
    description:
      'Read-only inspection of promoted RL & GBDT policies per isolated sport (NBA, NFL, MLB, SOCCER, NHL). Returns DEPLOYED vs UNDEPLOYED status, agentId, rewardObjective, Wilcoxon p-value, ECE, top GBDT split features, and SHA-256 provenanceHash.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        sport: {
          type: Type.STRING,
          description: 'Optional sport filter: ALL, NBA, NFL, MLB, SOCCER, or NHL.',
        },
      },
    },
  },
  {
    name: 'get_rl_live_signals',
    description:
      'Read-only evaluation of live audited fixtures against promoted RL/GBDT policies. Enforces hard refusal-gate supremacy (clamps gated/expired fixtures to ABSTAIN / 0.00u / VETOED_BY_GUARDRAIL) and reports UNDEPLOYED honestly when no policy is promoted.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        sport: {
          type: Type.STRING,
          description: 'Target sport: ALL, NBA, NFL, MLB, SOCCER, or NHL.',
        },
        eventId: {
          type: Type.STRING,
          description: 'Optional eventId to inspect a single fixture.',
        },
        includeShadowWhenUndeployed: {
          type: Type.BOOLEAN,
          description: 'Defaults to false. When true, returns unverified shadow signals with provenanceHash=null if no policy is deployed.',
        },
      },
    },
  },
];

export interface ToolExecutionContext {
  defaultDomain: string;
  userState: string;
  userTimeZone?: string;
  bankroll?: number | null;
  deskCards: DeskStructuredCards;
  invocations: AgentToolInvocationSummary[];
}

export async function executeDeskAgentTool(
  toolName: string,
  rawArgs: Record<string, unknown> | undefined,
  ctx: ToolExecutionContext
): Promise<Record<string, unknown>> {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const started = Date.now();

  try {
    if (toolName === 'scan_cross_book_markets') {
      const domain = cleanDomain(args.domain, ctx.defaultDomain);
      const slateDate = cleanShortString(args.slateDate, 16);
      const teamQuery = cleanShortString(args.teamQuery, 60)?.toLowerCase() || null;
      const booksInput = Array.isArray(args.books)
        ? args.books
            .map((b) => String(b).toLowerCase().trim() as BookKey)
            .filter((b) => ALLOWED_BOOKS.has(b))
        : undefined;

      const includeLive = args.includeLive === true;
      const board = await buildArbBoard({
        domain,
        slateDate,
        books: booksInput && booksInput.length > 0 ? booksInput : undefined,
        includeMiddles: true,
        includeLive,
        timeZone: ctx.userTimeZone || 'America/New_York',
      });

      const matchingBoards = teamQuery
        ? board.eventBoards.filter((e) => e.eventName.toLowerCase().includes(teamQuery))
        : board.eventBoards;

      ctx.deskCards.arbs = board.arbs.slice(0, 8);
      ctx.deskCards.middles = board.middles.slice(0, 8);
      ctx.deskCards.nearArbs = board.nearArbs.slice(0, 8);
      ctx.deskCards.valueBets = (board.valueBets || []).slice(0, 10);
      ctx.deskCards.booksResponded = board.booksResponded;
      ctx.deskCards.booksUnavailable = board.booksUnavailable;
      if (board.segments && board.segments.length > 0 && !ctx.deskCards.segments?.length) {
        ctx.deskCards.segments = board.segments.slice(0, 12);
      }

      const latencyMs = Date.now() - started;
      ctx.invocations.push({
        tool: toolName,
        args: { domain, slateDate, teamQuery, includeLive },
        latencyMs,
        summary: `Scanned ${board.totalEventsEvaluated} ${includeLive ? 'pre-game + live' : 'pre-game'} events across ${board.booksResponded.length} books: ${board.arbs.length} arbs, ${board.middles.length} middles, ${(board.valueBets || []).length} +EV value bets`,
      });

      return {
        domain: board.domain,
        slateDate: board.slateDate,
        includeLive: board.includeLive ?? false,
        timeZone: board.timeZone || ctx.userTimeZone || 'America/New_York',
        booksResponded: board.booksResponded,
        booksUnavailable: board.booksUnavailable,
        totalEventsEvaluated: board.totalEventsEvaluated,
        arbs: board.arbs.slice(0, 8),
        middles: board.middles.slice(0, 8),
        nearArbs: board.nearArbs.slice(0, 6),
        sharpEdges: board.sharpEdges.slice(0, 8),
        valueBets: (board.valueBets || []).slice(0, 10),
        sampleEventMatrix: matchingBoards.slice(0, 8).map((ev) => ({
          eventId: ev.eventId,
          eventName: ev.eventName,
          league: ev.league,
          start: ev.start,
          startLocal: ev.startLocal ?? null,
          status: ev.status ?? 'scheduled',
          isLive: Boolean(ev.isLive),
          neutralSite: Boolean(ev.neutralSite),
          venueName: ev.venueName ?? null,
          sharpBenchmark: ev.sharpBenchmark,
          books: ev.books.map((b) => ({
            book: b.book,
            sourceProvider: b.sourceProvider,
            moneyline: b.moneyline,
            spread: b.spread,
            total: b.total,
            hasSegments: Boolean(b.segments && Object.keys(b.segments).length > 0),
          })),
        })),
      };
    }

    if (toolName === 'inspect_live_game_state') {
      const domain = cleanDomain(args.domain, ctx.defaultDomain);
      const eventId = cleanShortString(args.eventId, 64);
      const teamQuery = cleanShortString(args.teamQuery, 60)?.toLowerCase() || null;

      if (eventId) {
        const deep = await fetchLiveEventAnalysis(eventId, domain === 'all' ? undefined : domain);
        if (deep) {
          ctx.deskCards.liveSnapshots = [deep.liveState];
          const latencyMs = Date.now() - started;
          ctx.invocations.push({
            tool: toolName,
            args: { domain, eventId },
            latencyMs,
            summary: `Inspected ${deep.eventName}: state=${deep.liveState.state}, latency=${deep.liveState.oddsLatencyMs ?? 'N/A'}ms, stale=${Boolean(deep.liveState.staleLiveLine)}`,
          });
          return {
            eventId: deep.eventId,
            eventName: deep.eventName,
            league: deep.league,
            liveState: deep.liveState,
            books: deep.books,
            sharpBenchmark: deep.sharpBenchmark,
          };
        }
      }

      const board = await fetchLiveGamesBoard(domain);
      const filtered = teamQuery
        ? board.games.filter(
            (g) =>
              (g.eventName || '').toLowerCase().includes(teamQuery) ||
              (g.homeTeam || '').toLowerCase().includes(teamQuery) ||
              (g.awayTeam || '').toLowerCase().includes(teamQuery)
          )
        : board.games;
      const inProgress = filtered.filter((g) => g.state === 'in');
      ctx.deskCards.liveSnapshots = (inProgress.length > 0 ? inProgress : filtered).slice(0, 8);

      const latencyMs = Date.now() - started;
      ctx.invocations.push({
        tool: toolName,
        args: { domain, teamQuery },
        latencyMs,
        summary: `Checked ${filtered.length} games (${inProgress.length} live, ${inProgress.filter((g) => g.staleLiveLine).length} stale-odds flagged)`,
      });

      return {
        domain,
        totalGames: filtered.length,
        inProgressCount: inProgress.length,
        liveGames: (inProgress.length > 0 ? inProgress : filtered).slice(0, 12),
      };
    }

    if (toolName === 'audit_player_props_and_injuries') {
      const domain = cleanDomain(args.domain, ctx.defaultDomain === 'all' ? 'nfl' : ctx.defaultDomain);
      const player = cleanShortString(args.player, 60);
      const team = cleanShortString(args.team, 60);
      const market = cleanShortString(args.market, 60);
      const query = cleanShortString(args.query, 80);

      const propsRes = await fetchPlayerPropsBoard({ domain, player, team, market, query });
      ctx.deskCards.props = propsRes.props.slice(0, 12);
      if (propsRes.officialInjuries && propsRes.officialInjuries.length > 0) {
        const injFiltered = player
          ? propsRes.officialInjuries.filter((i) =>
              i.playerName.toLowerCase().includes(player.toLowerCase())
            )
          : team
            ? propsRes.officialInjuries.filter((i) =>
                i.team.toLowerCase().includes(team.toLowerCase())
              )
            : propsRes.officialInjuries;
        ctx.deskCards.officialInjuries = (injFiltered.length > 0 ? injFiltered : propsRes.officialInjuries).slice(0, 12);
      }

      const pricedCount = propsRes.props.filter((p) => p.overPrice != null).length;
      const latencyMs = Date.now() - started;
      ctx.invocations.push({
        tool: toolName,
        args: { domain, player, team, market },
        latencyMs,
        summary: `Audited ${propsRes.props.length} props (${pricedCount} live priced${propsRes.fallbackUsed ? ', main-line fallback' : ''}) & ${(propsRes.officialInjuries || []).length} official injury alerts`,
      });

      return {
        domain: propsRes.domain,
        sourceNote: propsRes.sourceNote,
        fallbackUsed: Boolean(propsRes.fallbackUsed),
        fallbackNote: propsRes.fallbackNote ?? null,
        booksQueried: propsRes.booksQueried || [],
        livePricedCount: pricedCount,
        props: propsRes.props.slice(0, 25),
        officialInjuries: (ctx.deskCards.officialInjuries || []).slice(0, 12),
      };
    }

    if (toolName === 'inspect_game_segments') {
      const domain = cleanDomain(args.domain, ctx.defaultDomain);
      const teamQuery = cleanShortString(args.teamQuery, 60)?.toLowerCase() || null;
      const segBoard = await fetchGameSegmentsBoard(domain);
      const filtered = teamQuery
        ? segBoard.segments.filter((s) => s.eventName.toLowerCase().includes(teamQuery))
        : segBoard.segments;

      ctx.deskCards.segments = filtered.slice(0, 15);
      const latencyMs = Date.now() - started;
      ctx.invocations.push({
        tool: toolName,
        args: { domain, teamQuery },
        latencyMs,
        summary: `Fetched ${filtered.length} 1Q/1H/F5/First-Score/OT segment quotes via SportsGameOdds v2`,
      });

      return {
        domain: segBoard.domain,
        totalSegments: filtered.length,
        segments: filtered.slice(0, 20),
      };
    }

    if (toolName === 'evaluate_sgp_correlation') {
      const rawLegs = Array.isArray(args.legs) ? args.legs : [];
      const legs: SgpLegInput[] = rawLegs.slice(0, 8).map((l: any, idx: number) => ({
        label: String(l?.label || `Leg ${idx + 1}`).slice(0, 120),
        // Never coerce unpriced legs to -110; pass null so evaluatePropsAndSgp suppresses SGP tax honestly
        odds:
          l?.odds != null && Number.isFinite(Number(l.odds)) && Math.abs(Number(l.odds)) >= 100
            ? Math.round(Number(l.odds))
            : null,
        marketType: typeof l?.marketType === 'string' ? l.marketType : 'other',
        side:
          l?.side === 'over' ||
          l?.side === 'under' ||
          l?.side === 'home' ||
          l?.side === 'away' ||
          l?.side === 'yes' ||
          l?.side === 'no'
            ? l.side
            : undefined,
        team: typeof l?.team === 'string' ? l.team.slice(0, 50) : undefined,
        injuryStatus:
          l?.injuryStatus === 'OUT' ||
          l?.injuryStatus === 'DOUBTFUL' ||
          l?.injuryStatus === 'QUESTIONABLE' ||
          l?.injuryStatus === 'PROBABLE' ||
          l?.injuryStatus === 'ACTIVE'
            ? l.injuryStatus
            : 'ACTIVE',
      }));

      if (legs.length < 2) {
        return { error: 'At least 2 legs are required to evaluate SGP correlation.' };
      }

      const quotedSgp =
        typeof args.quotedSgpAmerican === 'number' && Number.isFinite(args.quotedSgpAmerican)
          ? args.quotedSgpAmerican
          : null;
      const windKph =
        typeof args.windKph === 'number' && Number.isFinite(args.windKph) ? args.windKph : null;

      const quotedSgpDecimal = quotedSgp != null ? americanToDecimal(quotedSgp) : null;
      const { sgp: sgpRes } = evaluatePropsAndSgp({
        sgpLegs: legs,
        quotedSgpDecimal,
        weather: windKph != null ? { windKph, precipMm: 0 } : null,
      });
      if (!sgpRes) {
        return { error: 'Unable to compute SGP correlation from the provided legs.' };
      }
      ctx.deskCards.sgpEvaluation = sgpRes;

      const eventId = cleanShortString(args.eventId, 64);
      const workerLegs = Array.isArray(args.workerLegs)
        ? args.workerLegs.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 8)
        : [];
      let nativeWorkerSgp = null;
      if (eventId && workerLegs.length >= 2) {
        const sgpDomain = cleanDomain(args.domain, ctx.defaultDomain);
        nativeWorkerSgp = await fetchWorkerSgp({
          eventId,
          legs: workerLegs,
          domain: sgpDomain === 'all' ? undefined : sgpDomain,
        }).catch(() => null);
      }

      const latencyMs = Date.now() - started;
      ctx.invocations.push({
        tool: toolName,
        args: { legCount: legs.length, quotedSgp, windKph, eventId },
        latencyMs,
        summary: `Evaluated ${legs.length}-leg SGP: net=${sgpRes.netCorrelation}, tax=${sgpRes.correlationTaxPct}%${
          nativeWorkerSgp?.ok && nativeWorkerSgp.correlated
            ? ` (Worker SGP ${nativeWorkerSgp.correlated.american > 0 ? '+' : ''}${nativeWorkerSgp.correlated.american})`
            : ''
        }`,
      });

      return {
        ...(sgpRes as unknown as Record<string, unknown>),
        ...(nativeWorkerSgp ? { nativeWorkerSgp } : {}),
      };
    }

    if (toolName === 'compare_cross_venue_futures') {
      const query = cleanShortString(args.query, 80);
      const futures = await fetchCrossVenueFutures(query);
      ctx.deskCards.crossVenue = futures.markets.slice(0, 10);

      const latencyMs = Date.now() - started;
      ctx.invocations.push({
        tool: toolName,
        args: { query },
        latencyMs,
        summary: `Compared ${futures.markets.length} cross-venue markets (${futures.flaggedCount} flagged >=4.0 pts, ${futures.sportsbookFuturesMatched ?? 0} live sportsbook futures matched)`,
      });

      return {
        flaggedCount: futures.flaggedCount,
        sportsbookFuturesMatched: futures.sportsbookFuturesMatched ?? 0,
        markets: futures.markets.slice(0, 12),
      };
    }

    if (toolName === 'check_feed_telemetry_and_compliance') {
      // Decouple state compliance from prompt text / LLM-inferred team names:
      // when the user has a selected dropdown state (ctx.userState), ALWAYS lock to it
      // and never allow args.stateCode (e.g. TX inferred from "Texas Tech") to override it.
      const normalizedCtxState =
        typeof ctx.userState === 'string' ? ctx.userState.trim().toUpperCase() : '';
      const hasLockedDropdownState =
        /^[A-Z]{2}$/.test(normalizedCtxState) && normalizedCtxState !== 'US';
      const stateCode = hasLockedDropdownState
        ? normalizedCtxState
        : cleanShortString(args.stateCode, 4)?.toUpperCase() || normalizedCtxState || 'US';
      const newsDomain = cleanDomain(args.newsDomain, ctx.defaultDomain);
      const [report, newsRes] = await Promise.all([
        buildTelemetryComplianceReport(stateCode),
        fetchAttributedNewsCatalysts({ domain: newsDomain }).catch(() => ({
          catalysts: [],
          telemetry: [],
        })),
      ]);

      // Hard guardrail assertion: auditor compliance state must match the selected dropdown state
      if (hasLockedDropdownState) {
        assertComplianceStateMatchesSelection(normalizedCtxState, report.compliance.stateCode);
      }

      ctx.deskCards.compliance = report.compliance;
      ctx.deskCards.telemetry = report.telemetry;
      ctx.deskCards.catalysts = (newsRes.catalysts.length > 0 ? newsRes.catalysts : report.catalysts).slice(0, 10);

      const latencyMs = Date.now() - started;
      ctx.invocations.push({
        tool: toolName,
        args: { stateCode, newsDomain },
        latencyMs,
        summary: `Audited ${report.telemetry.length} feeds & ${stateCode} compliance (${report.compliance.sportsbookLegal ? 'legal' : 'unregulated'})`,
      });

      return {
        compliance: report.compliance,
        telemetry: report.telemetry.map((t) => ({
          source: t.source,
          status: t.status,
          configured: t.configured,
          latencyMs: t.latencyMs,
          calls: t.calls,
          fails: t.fails,
          note: t.note,
        })),
        catalysts: ctx.deskCards.catalysts.slice(0, 8),
      };
    }

    if (toolName === 'run_worker_replay_backtest') {
      const fixture = cleanShortString(args.fixture, 40) || 'demo-mixed';
      const grade = Boolean(args.grade);
      const replay = await fetchWorkerReplay({ fixture, grade });
      const latencyMs = Date.now() - started;
      const m = replay.metrics;
      ctx.invocations.push({
        tool: toolName,
        args: { fixture, grade },
        latencyMs,
        summary: replay.ok && m
          ? `Replay ${fixture}: n=${m.n}, graded=${m.graded}, hitRate=${m.hitRate != null ? `${(m.hitRate * 100).toFixed(1)}%` : 'N/A'}, brier=${m.brier != null ? m.brier.toFixed(4) : 'N/A'}`
          : `Replay error: ${replay.error || 'unknown'}`,
      });
      return replay as unknown as Record<string, unknown>;
    }

    if (toolName === 'get_rl_deployed_policies') {
      const defaultSport = cleanRlSport(ctx.defaultDomain, 'ALL');
      const sport = cleanRlSport(args.sport, defaultSport);
      const registry = getReadOnlyPolicyRegistry(sport);
      ctx.deskCards.rlPolicies = registry.policies;
      const latencyMs = Date.now() - started;
      ctx.invocations.push({
        tool: toolName,
        args: { sport },
        latencyMs,
        summary: `Inspected RL policy registry (${sport}): ${registry.deployedCount}/${registry.policies.length} deployed`,
      });
      return registry as unknown as Record<string, unknown>;
    }

    if (toolName === 'get_rl_live_signals') {
      const defaultSport = cleanRlSport(ctx.defaultDomain, 'ALL');
      const sport = cleanRlSport(args.sport, defaultSport);
      const eventId = cleanShortString(args.eventId, 96);
      const includeShadowWhenUndeployed = args.includeShadowWhenUndeployed === true;
      const signalsRes = await getLivePolicySlateSignals({
        sport,
        eventId,
        bankroll: ctx.bankroll,
        includeShadowWhenUndeployed,
        limit: 10,
      });
      ctx.deskCards.rlSignals = signalsRes.signals.slice(0, 8);
      const latencyMs = Date.now() - started;
      ctx.invocations.push({
        tool: toolName,
        args: { sport, eventId, includeShadowWhenUndeployed },
        latencyMs,
        summary: `Evaluated ${signalsRes.totalEvaluated} live RL policy signals (${signalsRes.deployedCount} deployed sports, ${signalsRes.vetoedCount} guardrail vetoes)`,
      });
      return signalsRes as unknown as Record<string, unknown>;
    }

    return { error: `Unknown tool: ${toolName}` };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const msg = err instanceof Error ? err.message : 'Tool execution error';
    ctx.invocations.push({
      tool: toolName,
      args,
      latencyMs,
      summary: `Error: ${msg.slice(0, 100)}`,
    });
    return { error: msg.slice(0, 180) };
  }
}
