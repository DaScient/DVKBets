import {
  AlertTriangle,
  ArrowUpRight,
  ExternalLink,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  evaluateSgpLegs,
  fetchArbBoard,
  fetchFuturesDivergence,
  fetchLiveBoard,
  fetchLiveEventDetail,
  fetchPropsBoard,
} from '../services/sportsService';
import type { AuditedEventRow } from '../types/dvk';
import {
  BOOK_LABELS,
  type ArbBoardResponse,
  type CrossBookEventAnalysis,
  type FuturesDivergenceResponse,
  type LiveEventAnalysisResponse,
  type LiveGameState,
  type PlayerInjuryStatus,
  type PropsBoardResponse,
  type SgpEvaluation,
  type SgpLegInput,
} from '../types/sports';
import { AuditedSlateView } from './dvk/AuditedSlateView';

type MarketBoardTab = 'edges' | 'arbs' | 'live' | 'props' | 'futures';

const BOARD_TABS: Array<{ key: MarketBoardTab; label: string }> = [
  { key: 'edges', label: 'All Edges' },
  { key: 'arbs', label: 'Arbs & Middles' },
  { key: 'live', label: 'Live In-Play' },
  { key: 'props', label: 'Player Props & SGPs' },
  { key: 'futures', label: 'Futures Divergence' },
];

const SPORT_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'nfl', label: 'NFL' },
  { key: 'nba', label: 'NBA' },
  { key: 'wnba', label: 'WNBA' },
  { key: 'nhl', label: 'NHL' },
  { key: 'mlb', label: 'MLB' },
  { key: 'ncaaf', label: 'NCAAF' },
  { key: 'ncaab', label: 'NCAAB' },
  { key: 'soccer', label: 'Soccer' },
  { key: 'tennis', label: 'Tennis' },
  { key: 'mma', label: 'UFC' },
];

function fmtOdds(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return v > 0 ? `+${v}` : `${v}`;
}

function fmtPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${(v * 100).toFixed(1)}%`;
}

interface LivePredictionsProps {
  bankroll: number | null;
  onAskAboutEvent: (row: AuditedEventRow) => void;
  onAskPrompt: (prompt: string, domain?: string) => void;
  onInspectEvent: (eventId: string) => void;
  onUnlockRelease?: (releaseId: string, convictionIndex: number, title?: string) => void;
  slateRefreshNonce?: number;
}

export function LivePredictions({
  bankroll,
  onAskAboutEvent,
  onAskPrompt,
  onInspectEvent,
  onUnlockRelease,
  slateRefreshNonce = 0,
}: LivePredictionsProps) {
  const [tab, setTab] = useState<MarketBoardTab>('edges');
  const [sport, setSport] = useState('nfl');
  const [slateDate, setSlateDate] = useState('');

  // Arbs & Middles state
  const [arbData, setArbData] = useState<ArbBoardResponse | null>(null);
  const [arbLoading, setArbLoading] = useState(false);
  const [arbError, setArbError] = useState<string | null>(null);
  const [selectedMatrix, setSelectedMatrix] = useState<CrossBookEventAnalysis | null>(null);

  // Live In-Play state
  const [liveGames, setLiveGames] = useState<LiveGameState[]>([]);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveDetail, setLiveDetail] = useState<LiveEventAnalysisResponse | null>(null);
  const [liveDetailLoading, setLiveDetailLoading] = useState(false);

  // Player Props & SGP Calculator state
  const [propsData, setPropsData] = useState<PropsBoardResponse | null>(null);
  const [propsLoading, setPropsLoading] = useState(false);
  const [propsError, setPropsError] = useState<string | null>(null);
  const [propSearch, setPropSearch] = useState('');
  const [sgpLegs, setSgpLegs] = useState<SgpLegInput[]>([
    { label: 'QB Over 254.5 Passing Yards', odds: -115, marketType: 'passing_yards', side: 'over', team: 'Home', injuryStatus: 'ACTIVE' },
    { label: 'WR1 Over 74.5 Receiving Yards', odds: -110, marketType: 'receiving_yards', side: 'over', team: 'Home', injuryStatus: 'ACTIVE' },
  ]);
  const [quotedSgpDec, setQuotedSgpDec] = useState('3.15');
  const [windKph, setWindKph] = useState('12');
  const [sgpResult, setSgpResult] = useState<SgpEvaluation | null>(null);
  const [sgpLoading, setSgpLoading] = useState(false);
  const [sgpError, setSgpError] = useState<string | null>(null);

  // Futures Divergence state
  const [futuresData, setFuturesData] = useState<FuturesDivergenceResponse | null>(null);
  const [futuresLoading, setFuturesLoading] = useState(false);
  const [futuresError, setFuturesError] = useState<string | null>(null);
  const [futuresQuery, setFuturesQuery] = useState('');

  const loadArbs = useCallback(async () => {
    setArbLoading(true);
    setArbError(null);
    try {
      const res = await fetchArbBoard({
        domain: sport,
        date: slateDate.trim() || null,
        includeMiddles: true,
      });
      setArbData(res);
    } catch (err) {
      setArbError(err instanceof Error ? err.message : 'Unable to fetch arbitrage board.');
    } finally {
      setArbLoading(false);
    }
  }, [sport, slateDate]);

  const loadLive = useCallback(async () => {
    setLiveLoading(true);
    setLiveError(null);
    try {
      const res = await fetchLiveBoard(sport);
      setLiveGames(res.games);
    } catch (err) {
      setLiveError(err instanceof Error ? err.message : 'Unable to fetch live in-play board.');
    } finally {
      setLiveLoading(false);
    }
  }, [sport]);

  const loadProps = useCallback(async () => {
    setPropsLoading(true);
    setPropsError(null);
    try {
      const res = await fetchPropsBoard({
        domain: sport === 'all' ? 'nfl' : sport,
        player: propSearch.trim() || undefined,
      });
      setPropsData(res);
    } catch (err) {
      setPropsError(err instanceof Error ? err.message : 'Unable to fetch player props.');
    } finally {
      setPropsLoading(false);
    }
  }, [sport, propSearch]);

  const loadFutures = useCallback(async () => {
    setFuturesLoading(true);
    setFuturesError(null);
    try {
      const res = await fetchFuturesDivergence(futuresQuery.trim() || undefined);
      setFuturesData(res);
    } catch (err) {
      setFuturesError(err instanceof Error ? err.message : 'Unable to fetch cross-venue futures.');
    } finally {
      setFuturesLoading(false);
    }
  }, [futuresQuery]);

  useEffect(() => {
    if (tab === 'arbs') void loadArbs();
    else if (tab === 'live') void loadLive();
    else if (tab === 'props') void loadProps();
    else if (tab === 'futures') void loadFutures();
  }, [tab, loadArbs, loadLive, loadProps, loadFutures, slateRefreshNonce]);

  const handleInspectLiveEvent = async (game: LiveGameState) => {
    setLiveDetail(null);
    setLiveDetailLoading(true);
    try {
      const detail = await fetchLiveEventDetail(game.eventId, game.domain);
      setLiveDetail(detail);
    } catch {
      // Keep drawer closed on error
    } finally {
      setLiveDetailLoading(false);
    }
  };

  const handleEvaluateSgp = async () => {
    if (sgpLegs.length < 2) return;
    setSgpLoading(true);
    setSgpError(null);
    try {
      const qDec = Number(quotedSgpDec);
      const windVal = Number(windKph);
      const res = await evaluateSgpLegs({
        legs: sgpLegs,
        quotedSgpDecimal: Number.isFinite(qDec) && qDec > 1.01 ? qDec : null,
        weather: Number.isFinite(windVal) ? { windKph: windVal, precipMm: 0 } : null,
      });
      setSgpResult(res.evaluation);
    } catch (err) {
      setSgpError(err instanceof Error ? err.message : 'Unable to evaluate SGP correlation.');
    } finally {
      setSgpLoading(false);
    }
  };

  return (
    <div className="w-full">
      {/* Workspace Mode Sub-Navigation */}
      <div className="border-b border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#06080D]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label="Live market views"
            className="flex items-center gap-1 p-1 rounded-xl bg-stone-100 dark:bg-[#0E131F] border border-transparent dark:border-white/[0.08] overflow-x-auto no-scrollbar"
          >
            {BOARD_TABS.map((t) => {
              const active = tab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(t.key)}
                  className={`min-h-[36px] px-3 py-1 rounded-lg font-mono text-xs whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-white dark:bg-[#B8FF01] text-stone-950 dark:text-[#06080D] font-bold shadow-xs'
                      : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          {tab !== 'edges' && tab !== 'futures' && (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {SPORT_FILTERS.map((s) => {
                const active = sport === s.key;
                return (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => setSport(s.key)}
                    className={`min-h-[36px] px-2.5 py-1 rounded-lg font-mono text-xs whitespace-nowrap shrink-0 transition-colors ${
                      active
                        ? 'bg-stone-900 dark:bg-[#B8FF01] text-white dark:text-[#06080D] font-bold'
                        : 'bg-stone-100 dark:bg-[#0E131F] border border-transparent dark:border-white/[0.08] text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-white'
                    }`}
                  >
                    {s.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* TAB 1: ALL EDGES (Preserves Spec-Audited Live Slate) */}
      {tab === 'edges' && (
        <AuditedSlateView
          bankroll={bankroll}
          onAskAboutEvent={onAskAboutEvent}
          onInspectEvent={onInspectEvent}
          onUnlockRelease={onUnlockRelease}
          refreshNonce={slateRefreshNonce}
        />
      )}

      {/* TAB 2: ARBS & MIDDLES */}
      {tab === 'arbs' && (
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-6 space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-stone-200 dark:border-white/[0.08]">
            <div>
              <h1 className="font-display text-2xl font-bold text-stone-950 dark:text-zinc-50">
                Cross-Book Arbitrage, Middles &amp; Line Shopping
              </h1>
              <p className="text-xs sm:text-sm text-stone-600 dark:text-zinc-400 mt-1">
                Exact-line pure arbs (impliedSum &lt; 0.996 across distinct books), mismatched-line
                middles, and tightest near-arbs with $100 rounded stake splits.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={slateDate}
                onChange={(e) => setSlateDate(e.target.value)}
                placeholder="Date e.g. MM-DD"
                aria-label="Filter by slate date"
                className="min-h-[36px] w-32 px-3 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-white dark:bg-[#0E131F] text-xs font-mono text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 focus:outline-none focus:border-emerald-600"
              />
              <button
                type="button"
                onClick={() => void loadArbs()}
                disabled={arbLoading}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-200 dark:border-white/15 bg-white dark:bg-[#0E131F] text-xs font-medium text-stone-800 dark:text-zinc-200 hover:bg-stone-50 dark:hover:border-white/30 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${arbLoading ? 'animate-spin' : ''}`} />
                <span>Scan Books</span>
              </button>
            </div>
          </div>

          {/* Book Feed Coverage Strip (zero-pill inline text) */}
          {arbData && (
            <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] px-4 py-3 text-xs space-y-1.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums text-stone-700 dark:text-zinc-300">
                <span className="font-semibold text-stone-900 dark:text-zinc-100">
                  {arbData.totalEventsEvaluated} events evaluated
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-700 dark:text-emerald-400">
                  Responded: {arbData.booksResponded.map((b) => BOOK_LABELS[b]).join(', ') || 'None'}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {arbData.arbs.length} pure arbs · {arbData.middles.length} middles · {arbData.nearArbs.length} near-arbs
                </span>
              </div>
              {arbData.booksUnavailable.length > 0 && (
                <p className="text-stone-500 dark:text-zinc-400">
                  Unavailable / unconfigured books:{' '}
                  {arbData.booksUnavailable
                    .map((u) => `${BOOK_LABELS[u.book]} (${u.reason})`)
                    .join(' · ')}
                </p>
              )}
            </div>
          )}

          {arbError && (
            <div className="rounded-xl border border-rose-200 dark:border-rose-500/35 bg-rose-50/70 dark:bg-rose-500/10 p-4 text-xs text-rose-800 dark:text-rose-200">
              {arbError}
            </div>
          )}

          {arbLoading ? (
            <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-6 text-xs text-stone-500 dark:text-zinc-400">
              Scanning live sportsbooks for exact-line arbs and cross-book middles…
            </div>
          ) : (
            arbData && (
              <div className="space-y-6">
                {/* Pure Arbitrage Table */}
                <section className="space-y-2.5">
                  <div className="flex items-baseline justify-between">
                    <h2 className="font-display text-base font-bold text-stone-950 dark:text-zinc-50">
                      Pure Arbitrage Opportunities (impliedSum &lt; 0.996)
                    </h2>
                    <span className="text-xs font-mono tabular-nums text-stone-500 dark:text-zinc-400">
                      {arbData.arbs.length} open
                    </span>
                  </div>
                  {arbData.arbs.length === 0 ? (
                    <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-5 text-xs text-stone-600 dark:text-zinc-400 flex flex-wrap items-center justify-between gap-3">
                      <span>
                        Zero qualifying pure arbitrage lines are open across responding books for{' '}
                        {sport.toUpperCase()}
                        {slateDate ? ` (${slateDate})` : ''}. Review active cross-book middles and
                        tightest near-arbs below.
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onAskPrompt(
                            `${slateDate ? `${slateDate} ` : "Today's "}${sport.toUpperCase()} arbs: FanDuel vs DraftKings vs Fanatics`,
                            sport
                          )
                        }
                        className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-stone-900 dark:bg-white text-white dark:text-[#06080D] hover:bg-stone-800 dark:hover:bg-zinc-200 font-semibold whitespace-nowrap shrink-0 transition-colors"
                      >
                        Audit in Trading Desk
                      </button>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/80 dark:bg-[#06080D]/80 text-stone-500 dark:text-zinc-400">
                            <th className="py-2.5 px-4 font-medium">Matchup / Market</th>
                            <th className="py-2.5 px-3 font-medium">Leg A (Book &amp; $100 Stake)</th>
                            <th className="py-2.5 px-3 font-medium">Leg B (Book &amp; $100 Stake)</th>
                            <th className="py-2.5 px-3 font-medium text-right">Implied Sum</th>
                            <th className="py-2.5 px-3 font-medium text-right">ROI / Profit</th>
                            <th className="py-2.5 px-4 font-medium">Flags</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                          {arbData.arbs.map((a) => (
                            <tr key={a.id}>
                              <td className="py-3 px-4">
                                <div className="font-medium text-stone-900 dark:text-zinc-100">
                                  {a.eventName}
                                </div>
                                <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                                  {a.league} · {a.market}
                                </div>
                              </td>
                              <td className="py-3 px-3 font-mono tabular-nums">
                                <div className="text-stone-900 dark:text-zinc-100 font-semibold">
                                  {a.sideALabel} ({fmtOdds(a.priceA)})
                                </div>
                                <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                                  {BOOK_LABELS[a.bookA]} · Stake ${a.stakeA100}
                                </div>
                              </td>
                              <td className="py-3 px-3 font-mono tabular-nums">
                                <div className="text-stone-900 dark:text-zinc-100 font-semibold">
                                  {a.sideBLabel} ({fmtOdds(a.priceB)})
                                </div>
                                <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                                  {BOOK_LABELS[a.bookB]} · Stake ${a.stakeB100}
                                </div>
                              </td>
                              <td className="py-3 px-3 text-right font-mono tabular-nums text-stone-800 dark:text-zinc-200">
                                {a.impliedSum.toFixed(4)}
                              </td>
                              <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                                +{a.roiPct.toFixed(2)}% (${a.expectedProfit100.toFixed(2)})
                              </td>
                              <td className="py-3 px-4 text-xs">
                                {a.palpRisk ? (
                                  <span className="text-rose-700 dark:text-rose-400 font-semibold">
                                    Palp-Risk (&gt;8.5%)
                                  </span>
                                ) : a.staleWarning ? (
                                  <span className="text-amber-700 dark:text-amber-400 font-semibold">
                                    Stale (&gt;10m)
                                  </span>
                                ) : (
                                  <span className="text-emerald-700 dark:text-emerald-400">Clean</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {/* Cross-Book Middles & Tightest Near-Arbs */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <section className="space-y-2.5">
                    <h2 className="font-display text-base font-bold text-stone-950 dark:text-zinc-50">
                      Cross-Book Middles (Mismatched Lines)
                    </h2>
                    <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                      {arbData.middles.length === 0 ? (
                        <div className="p-4 text-xs text-stone-500 dark:text-zinc-400">
                          No cross-book spread or total middles open across responding books.
                        </div>
                      ) : (
                        arbData.middles.slice(0, 8).map((m) => (
                          <div key={m.id} className="p-3.5 text-xs space-y-1">
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="font-semibold text-stone-900 dark:text-zinc-100">
                                {m.eventName}
                              </span>
                              <span className="font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                                {m.gapPoints} pt gap · {m.holdCostPct}% hold
                              </span>
                            </div>
                            <div className="font-mono tabular-nums text-stone-600 dark:text-zinc-400">
                              {m.sideALabel} ({BOOK_LABELS[m.bookA]} {fmtOdds(m.priceA)}, ${m.stakeA100}) vs{' '}
                              {m.sideBLabel} ({BOOK_LABELS[m.bookB]} {fmtOdds(m.priceB)}, ${m.stakeB100})
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </section>

                  <section className="space-y-2.5">
                    <h2 className="font-display text-base font-bold text-stone-950 dark:text-zinc-50">
                      Tightest Near-Arbs (Closest to 1.000)
                    </h2>
                    <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                      {arbData.nearArbs.length === 0 ? (
                        <div className="p-4 text-xs text-stone-500 dark:text-zinc-400">
                          Requires at least 2 distinct sportsbooks returning overlapping games to
                          compute cross-book implied sums.
                        </div>
                      ) : (
                        arbData.nearArbs.slice(0, 8).map((n) => (
                          <div key={n.id} className="p-3.5 text-xs space-y-1">
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="font-semibold text-stone-900 dark:text-zinc-100">
                                {n.eventName} ({n.market})
                              </span>
                              <span className="font-mono tabular-nums text-stone-800 dark:text-zinc-200">
                                sum {n.impliedSum.toFixed(4)} ({n.holdPct}% hold)
                              </span>
                            </div>
                            <div className="font-mono tabular-nums text-stone-600 dark:text-zinc-400">
                              {n.sideALabel} ({BOOK_LABELS[n.bookA]} {fmtOdds(n.priceA)}, ${n.stakeA100}) vs{' '}
                              {n.sideBLabel} ({BOOK_LABELS[n.bookB]} {fmtOdds(n.priceB)}, ${n.stakeB100})
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </section>
                </div>

                {/* +EV Value Bets & Sharp Consensus Edges */}
                {arbData.valueBets && arbData.valueBets.length > 0 && (
                  <section className="space-y-2.5">
                    <div className="flex items-baseline justify-between">
                      <h2 className="font-display text-base font-bold text-stone-950 dark:text-zinc-50">
                        +EV Value Bets &amp; Sharp Consensus Edges
                      </h2>
                      <span className="text-xs font-mono tabular-nums text-stone-500 dark:text-zinc-400">
                        {arbData.valueBets.length} flagged
                      </span>
                    </div>
                    <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/80 dark:bg-[#06080D]/80 text-stone-500 dark:text-zinc-400">
                            <th className="py-2.5 px-4 font-medium">Matchup / Market</th>
                            <th className="py-2.5 px-3 font-medium">Selection &amp; Book</th>
                            <th className="py-2.5 px-3 font-medium text-right">Book Odds</th>
                            <th className="py-2.5 px-3 font-medium text-right">Sharp Fair</th>
                            <th className="py-2.5 px-3 font-medium text-right">Edge</th>
                            <th className="py-2.5 px-4 font-medium">Risk Flag</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                          {arbData.valueBets.slice(0, 12).map((vb) => {
                            const conv = vb.convictionIndex ?? 75;
                            const tier =
                              vb.requiredTier ??
                              (conv >= 90 ? 'apex' : conv >= 80 ? 'sharp' : 'clubhouse');
                            const isVbLocked = vb.locked === true;
                            return (
                              <tr key={vb.id}>
                                <td className="py-2.5 px-4">
                                  <div className="font-medium text-stone-900 dark:text-zinc-100">
                                    {vb.eventName}
                                  </div>
                                  <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                                    {vb.league} · {vb.market} · Conviction {conv} ({tier})
                                  </div>
                                </td>
                                <td className="py-2.5 px-3">
                                  {isVbLocked ? (
                                    <div className="font-semibold text-amber-600 dark:text-[#B8FF01] inline-flex items-center gap-1">
                                      <Lock className="w-3 h-3" />
                                      <span>Paywall Protected</span>
                                    </div>
                                  ) : (
                                    <div className="font-medium text-stone-900 dark:text-zinc-100">
                                      {vb.selection}
                                    </div>
                                  )}
                                  <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                                    {vb.bookLabel || BOOK_LABELS[vb.book]} · {vb.sourceProvider}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-stone-900 dark:text-zinc-100">
                                  {isVbLocked ? '—' : fmtOdds(vb.bookOdds)}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-700 dark:text-zinc-300">
                                  {isVbLocked ? '—' : `${fmtOdds(vb.fairOdds)} (${fmtPct(vb.fairProb)})`}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                                  {isVbLocked ? '—' : `+${vb.edgePct.toFixed(1)}%`}
                                </td>
                                <td className="py-2.5 px-4 text-xs">
                                  {isVbLocked && onUnlockRelease ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onUnlockRelease(vb.eventId || vb.id, conv, vb.eventName)
                                      }
                                      className={`min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[#06080D] text-[11px] font-bold whitespace-nowrap transition-colors ${
                                        tier === 'apex'
                                          ? 'bg-[#FFB800] hover:bg-[#FFC633]'
                                          : 'bg-[#B8FF01] hover:bg-[#C8FF33]'
                                      }`}
                                    >
                                      <Lock className="w-3 h-3" />
                                      <span>Unlock &ldquo;The Why&rdquo;</span>
                                    </button>
                                  ) : vb.palpRisk ? (
                                    <span className="text-rose-700 dark:text-rose-400 font-semibold">
                                      Palp-Risk (&gt;8.5%)
                                    </span>
                                  ) : (
                                    <span className="text-emerald-700 dark:text-emerald-400">
                                      Verified
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {/* Game Segments (1Q / 1H / F5 / First Score / OT) */}
                {arbData.segments && arbData.segments.length > 0 && (
                  <section className="space-y-2.5">
                    <div className="flex items-baseline justify-between">
                      <h2 className="font-display text-base font-bold text-stone-950 dark:text-zinc-50">
                        Game Segments (1Q / 1H / F5 / First Score / OT)
                      </h2>
                      <span className="text-xs font-mono tabular-nums text-stone-500 dark:text-zinc-400">
                        {arbData.segments.length} lines
                      </span>
                    </div>
                    <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/80 dark:bg-[#06080D]/80 text-stone-500 dark:text-zinc-400">
                            <th className="py-2.5 px-4 font-medium">Event / Segment</th>
                            <th className="py-2.5 px-3 font-medium">Book</th>
                            <th className="py-2.5 px-3 font-medium text-right">Line</th>
                            <th className="py-2.5 px-4 font-medium text-right">Two-Way Price</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                          {arbData.segments.slice(0, 12).map((seg) => (
                            <tr key={seg.id}>
                              <td className="py-2.5 px-4">
                                <div className="font-medium text-stone-900 dark:text-zinc-100">
                                  {seg.eventName}
                                </div>
                                <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                                  {seg.league} · {seg.segment} · {seg.marketType}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-stone-700 dark:text-zinc-300">
                                {seg.bookLabel || BOOK_LABELS[seg.book]}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-800 dark:text-zinc-200">
                                {seg.line != null ? seg.line : '—'}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums text-stone-900 dark:text-zinc-100">
                                {seg.sideALabel} {fmtOdds(seg.sideAPrice)} / {seg.sideBLabel}{' '}
                                {fmtOdds(seg.sideBPrice)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {/* Event Cross-Book Odds Matrices */}
                {arbData.eventBoards.length > 0 && (
                  <section className="space-y-2.5">
                    <h2 className="font-display text-base font-bold text-stone-950 dark:text-zinc-50">
                      Cross-Book Odds Matrices ({arbData.eventBoards.length} events)
                    </h2>
                    <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/80 dark:bg-[#06080D]/80 text-stone-500 dark:text-zinc-400">
                            <th className="py-2.5 px-4 font-medium">Event</th>
                            <th className="py-2.5 px-3 font-medium">Books Quoted</th>
                            <th className="py-2.5 px-3 font-medium text-right">Benchmark No-Vig (Side A)</th>
                            <th className="py-2.5 px-3 font-medium text-right">Consensus Spread / Total</th>
                            <th className="py-2.5 px-4 font-medium text-right">Matrix</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                          {arbData.eventBoards.slice(0, 20).map((ev) => (
                            <tr key={ev.eventId} className="hover:bg-stone-50/70 dark:hover:bg-white/[0.03] transition-colors">
                              <td className="py-2.5 px-4">
                                <div className="font-medium text-stone-900 dark:text-zinc-100">
                                  {ev.eventName}
                                </div>
                                <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                                  {ev.league}
                                  {ev.neutralSite ? ' · Neutral Site' : ''}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-stone-600 dark:text-zinc-400">
                                {ev.books.map((b) => BOOK_LABELS[b.book]).join(' · ') || 'None'}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-800 dark:text-zinc-200">
                                {ev.sharpBenchmark?.homeNoVigProb != null ? (
                                  <>
                                    {fmtPct(ev.sharpBenchmark.homeNoVigProb)}{' '}
                                    <span className="text-[10px] text-stone-500 dark:text-zinc-400">
                                      (
                                      {ev.sharpBenchmark.verifiedSharp
                                        ? ev.sharpBenchmark.anchorBook === 'pinnacle_mirror'
                                          ? 'Pinnacle sharp'
                                          : 'SGO Fair sharp'
                                        : 'Retail ref — non-sharp'}
                                      )
                                    </span>
                                  </>
                                ) : (
                                  '—'
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-700 dark:text-zinc-300">
                                {ev.sharpBenchmark?.spreadPoint != null
                                  ? ev.sharpBenchmark.spreadPoint > 0
                                    ? `+${ev.sharpBenchmark.spreadPoint}`
                                    : ev.sharpBenchmark.spreadPoint
                                  : '—'}{' '}
                                / {ev.sharpBenchmark?.totalPoint ?? '—'}
                              </td>
                              <td className="py-2.5 px-4 text-right">
                                <button
                                  type="button"
                                  onClick={() => setSelectedMatrix(ev)}
                                  className="min-h-[30px] inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-stone-200 dark:border-white/15 bg-white dark:bg-[#0E131F] text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:border-white/30 transition-colors"
                                >
                                  <span>Inspect</span>
                                  <ArrowUpRight className="w-3 h-3" />
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}
              </div>
            )
          )}
        </div>
      )}

      {/* TAB 3: LIVE IN-PLAY & LATENCY */}
      {tab === 'live' && (
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-6 space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-stone-200 dark:border-white/[0.08]">
            <div>
              <h1 className="font-display text-2xl font-bold text-stone-950 dark:text-zinc-50">
                Live In-Play Game State &amp; Latency Monitor
              </h1>
              <p className="text-xs sm:text-sm text-stone-600 dark:text-zinc-400 mt-1">
                ESPN play-by-play timestamps compared against sportsbook updates (flags lag &gt;5s
                behind play or &gt;20s stale) plus pace-adjusted live total divergence (&gt;3.5 pts).
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadLive()}
              disabled={liveLoading}
              className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-200 dark:border-white/15 bg-white dark:bg-[#0E131F] text-xs font-medium text-stone-800 dark:text-zinc-200 hover:bg-stone-50 dark:hover:border-white/30 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${liveLoading ? 'animate-spin' : ''}`} />
              <span>Refresh 10s Feed</span>
            </button>
          </div>

          {liveError && (
            <div className="rounded-xl border border-rose-200 dark:border-rose-500/35 bg-rose-50/70 dark:bg-rose-500/10 p-4 text-xs text-rose-800 dark:text-rose-200">
              {liveError}
            </div>
          )}

          {liveLoading ? (
            <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-6 text-xs text-stone-500 dark:text-zinc-400">
              Pulling live ESPN scoreboard &amp; play-by-play situations…
            </div>
          ) : liveGames.length === 0 ? (
            <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-8 text-center text-xs text-stone-500 dark:text-zinc-400">
              No active or scheduled games returned for {sport.toUpperCase()} right now.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {liveGames.map((g) => (
                <div
                  key={g.eventId}
                  className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs text-stone-500 dark:text-zinc-400 font-mono tabular-nums">
                        {g.league} ·{' '}
                        <span
                          className={
                            g.state === 'in'
                              ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                              : ''
                          }
                        >
                          {g.state === 'in' ? 'LIVE' : g.state.toUpperCase()}
                        </span>
                        {g.periodLabel ? ` · ${g.periodLabel}` : ''}
                        {g.isRedZone && (
                          <span className="text-rose-700 dark:text-rose-400 font-semibold">
                            {' '}
                            · RED ZONE
                          </span>
                        )}
                      </div>
                      <h3 className="font-display text-base font-bold text-stone-950 dark:text-zinc-50 mt-0.5">
                        {g.awayTeam} {g.awayScore ?? '—'} @ {g.homeTeam} {g.homeScore ?? '—'}
                      </h3>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleInspectLiveEvent(g)}
                      className="min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-stone-200 dark:border-white/15 bg-white dark:bg-[#0E131F] text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:border-white/30 transition-colors whitespace-nowrap shrink-0"
                    >
                      <span>Deep PBP</span>
                      <ArrowUpRight className="w-3 h-3" />
                    </button>
                  </div>

                  {g.downDistanceText && (
                    <p className="text-xs font-mono tabular-nums text-stone-700 dark:text-zinc-300">
                      Situation: {g.downDistanceText}
                      {g.possessionTeamName ? ` · Ball: ${g.possessionTeamName}` : ''}
                    </p>
                  )}

                  {g.lastPlayText && (
                    <p className="text-xs text-stone-600 dark:text-zinc-400 line-clamp-2">
                      Last play: {g.lastPlayText}
                    </p>
                  )}

                  {g.latencyWarning && (
                    <div className="flex items-start gap-2 rounded-lg bg-amber-50/80 dark:bg-amber-500/10 border border-amber-200/80 dark:border-amber-500/40 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{g.latencyWarning}</span>
                    </div>
                  )}

                  <dl className="grid grid-cols-3 gap-2 pt-2.5 border-t border-stone-200/80 dark:border-white/[0.08] text-xs font-mono tabular-nums">
                    <div>
                      <dt className="text-stone-500 dark:text-zinc-400 font-sans">Odds Latency</dt>
                      <dd
                        className={`font-semibold mt-0.5 ${
                          g.staleLiveLine
                            ? 'text-rose-700 dark:text-rose-400'
                            : 'text-stone-900 dark:text-zinc-100'
                        }`}
                      >
                        {g.oddsLatencyMs != null ? `${(g.oddsLatencyMs / 1000).toFixed(1)}s` : 'N/A'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-stone-500 dark:text-zinc-400 font-sans">Live / Pre Total</dt>
                      <dd className="font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                        {g.liveTotal ?? '—'} / {g.pregameTotal ?? '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-stone-500 dark:text-zinc-400 font-sans">Pace Projection</dt>
                      <dd
                        className={`font-semibold mt-0.5 ${
                          g.totalDivergenceFlag
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-stone-900 dark:text-zinc-100'
                        }`}
                      >
                        {g.paceAdjustedTotal != null
                          ? `${g.paceAdjustedTotal} (${
                              g.totalDivergencePts != null
                                ? `${g.totalDivergencePts > 0 ? '+' : ''}${g.totalDivergencePts}`
                                : '0'
                            })`
                          : '—'}
                      </dd>
                    </div>
                  </dl>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: PLAYER PROPS & SGP CORRELATION ENGINE */}
      {tab === 'props' && (
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-6 space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-stone-200 dark:border-white/[0.08]">
            <div>
              <h1 className="font-display text-2xl font-bold text-stone-950 dark:text-zinc-50">
                Player Props, Injury Risk &amp; SGP Correlation Lab
              </h1>
              <p className="text-xs sm:text-sm text-stone-600 dark:text-zinc-400 mt-1">
                Verifies official injury status, weather sensitivity (&gt;24 kph wind), milestone
                ladder monotonicity, and sportsbook SGP correlation tax.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={propSearch}
                  onChange={(e) => setPropSearch(e.target.value)}
                  placeholder="Filter player…"
                  className="min-h-[36px] pl-8 pr-3 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-white dark:bg-[#0E131F] text-xs text-stone-900 dark:text-zinc-100"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadProps()}
                disabled={propsLoading}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-white dark:bg-[#0E131F] text-xs font-medium text-stone-800 dark:text-zinc-200"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${propsLoading ? 'animate-spin' : ''}`} />
                <span>Reload</span>
              </button>
            </div>
          </div>

          {/* Interactive SGP Correlation Tax Calculator */}
          <section className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-5 space-y-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-bold text-stone-950 dark:text-zinc-50">
                  Same Game Parlay (SGP) Correlation &amp; Tax Checker
                </h2>
                <p className="text-xs text-stone-500 dark:text-zinc-400">
                  Compare independent leg multiplication against bookmaker quoted SGP price and
                  injury/weather risks.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  setSgpLegs((prev) => [
                    ...prev,
                    {
                      label: 'RB Over 64.5 Rushing Yards',
                      odds: -110,
                      marketType: 'rushing_yards',
                      side: 'over',
                      team: 'Home',
                      injuryStatus: 'ACTIVE',
                    },
                  ])
                }
                className="min-h-[34px] inline-flex items-center gap-1 px-3 py-1 rounded-lg border border-stone-200 dark:border-white/15 bg-white dark:bg-[#0E131F] text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:border-white/30 transition-colors whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Leg</span>
              </button>
            </div>

            <div className="space-y-2">
              {sgpLegs.map((leg, idx) => (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <input
                    type="text"
                    value={leg.label}
                    onChange={(e) =>
                      setSgpLegs((prev) =>
                        prev.map((l, i) => (i === idx ? { ...l, label: e.target.value } : l))
                      )
                    }
                    aria-label={`Leg ${idx + 1} label`}
                    className="sm:col-span-5 min-h-[36px] px-3 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-stone-50/60 dark:bg-[#06080D] text-xs text-stone-900 dark:text-zinc-100"
                  />
                  <select
                    value={leg.marketType || 'passing_yards'}
                    onChange={(e) =>
                      setSgpLegs((prev) =>
                        prev.map((l, i) => (i === idx ? { ...l, marketType: e.target.value } : l))
                      )
                    }
                    aria-label={`Leg ${idx + 1} market type`}
                    className="sm:col-span-2 min-h-[36px] px-2 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-stone-50/60 dark:bg-[#06080D] text-xs text-stone-800 dark:text-zinc-200"
                  >
                    <option value="passing_yards">Passing Yds</option>
                    <option value="receiving_yards">Receiving Yds</option>
                    <option value="rushing_yards">Rushing Yds</option>
                    <option value="anytime_td">Anytime TD</option>
                    <option value="total">Game Total</option>
                  </select>
                  <input
                    type="number"
                    value={leg.odds ?? ''}
                    placeholder="Unpriced"
                    onChange={(e) => {
                      const raw = e.target.value.trim();
                      const parsed = raw === '' ? null : Number(raw);
                      setSgpLegs((prev) =>
                        prev.map((l, i) =>
                          i === idx
                            ? { ...l, odds: parsed != null && Number.isFinite(parsed) ? parsed : null }
                            : l
                        )
                      );
                    }}
                    aria-label={`Leg ${idx + 1} American odds`}
                    className="sm:col-span-2 min-h-[36px] px-2.5 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-stone-50/60 dark:bg-[#06080D] text-xs font-mono tabular-nums text-stone-900 dark:text-zinc-100"
                  />
                  <select
                    value={leg.injuryStatus || 'ACTIVE'}
                    onChange={(e) =>
                      setSgpLegs((prev) =>
                        prev.map((l, i) =>
                          i === idx
                            ? { ...l, injuryStatus: e.target.value as PlayerInjuryStatus }
                            : l
                        )
                      )
                    }
                    aria-label={`Leg ${idx + 1} injury status`}
                    className="sm:col-span-2 min-h-[36px] px-2 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-stone-50/60 dark:bg-[#06080D] text-xs text-stone-800 dark:text-zinc-200"
                  >
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="PROBABLE">PROBABLE</option>
                    <option value="QUESTIONABLE">QUESTIONABLE</option>
                    <option value="DOUBTFUL">DOUBTFUL</option>
                    <option value="OUT">OUT</option>
                  </select>
                  <div className="sm:col-span-1 flex justify-end">
                    {sgpLegs.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setSgpLegs((prev) => prev.filter((_, i) => i !== idx))}
                        aria-label="Remove leg"
                        className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg text-stone-400 hover:text-rose-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-end gap-3 pt-2 border-t border-stone-200/80 dark:border-white/[0.08]">
              <div>
                <label className="block text-[11px] text-stone-500 dark:text-zinc-400">
                  Book Quoted SGP Decimal (optional)
                </label>
                <input
                  type="text"
                  value={quotedSgpDec}
                  onChange={(e) => setQuotedSgpDec(e.target.value)}
                  className="mt-1 min-h-[34px] w-36 px-2.5 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-stone-50/60 dark:bg-[#06080D] text-xs font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[11px] text-stone-500 dark:text-zinc-400">
                  Venue Wind (kph)
                </label>
                <input
                  type="text"
                  value={windKph}
                  onChange={(e) => setWindKph(e.target.value)}
                  className="mt-1 min-h-[34px] w-28 px-2.5 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-stone-50/60 dark:bg-[#06080D] text-xs font-mono tabular-nums"
                />
              </div>
              <button
                type="button"
                onClick={() => void handleEvaluateSgp()}
                disabled={sgpLoading}
                className="min-h-[38px] px-4 py-1.5 rounded-xl bg-emerald-700 dark:bg-[#B8FF01] text-white dark:text-[#06080D] text-xs font-bold hover:bg-emerald-800 dark:hover:bg-[#C8FF33] dark:shadow-[0_0_24px_rgba(184,255,1,0.22)] transition-colors whitespace-nowrap"
              >
                {sgpLoading ? 'Evaluating…' : 'Calculate Correlation Tax'}
              </button>
            </div>

            {sgpError && <p className="text-xs text-rose-700 dark:text-rose-400">{sgpError}</p>}

            {sgpResult && (
              <div className="rounded-xl bg-stone-50 dark:bg-[#06080D] border border-stone-200 dark:border-white/[0.08] p-4 space-y-3 text-xs">
                <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono tabular-nums">
                  <div>
                    <dt className="font-sans text-stone-500 dark:text-zinc-400">Uncorrelated Product</dt>
                    <dd className="font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                      {sgpResult.uncorrelatedCombinedDecimal != null
                        ? `${sgpResult.uncorrelatedCombinedDecimal}x (${sgpResult.uncorrelatedAmericanOdds ?? '—'})`
                        : 'N/A (unpriced)'}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-sans text-stone-500 dark:text-zinc-400">Quoted / Est. True Joint</dt>
                    <dd className="font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                      {sgpResult.quotedSgpDecimal ? `${sgpResult.quotedSgpDecimal}x` : 'N/A'} /{' '}
                      {sgpResult.estimatedTrueJointDecimal != null
                        ? `${sgpResult.estimatedTrueJointDecimal}x`
                        : 'N/A'}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-sans text-stone-500 dark:text-zinc-400">
                      SGP Correlation Tax (
                      {sgpResult.taxMethod === 'live_book_vig'
                        ? 'Live Book Vig'
                        : sgpResult.taxMethod === 'heuristic_estimate'
                          ? 'Heuristic Est.'
                          : 'Suppressed'}
                      )
                    </dt>
                    <dd
                      className={`font-semibold mt-0.5 ${
                        sgpResult.correlationTaxPct == null
                          ? 'text-amber-700 dark:text-amber-300'
                          : sgpResult.correlationTaxPct > 12
                            ? 'text-rose-700 dark:text-rose-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {sgpResult.correlationTaxPct != null
                        ? `${sgpResult.correlationTaxPct}%`
                        : 'Suppressed (unpriced legs)'}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-sans text-stone-500 dark:text-zinc-400">Net Correlation</dt>
                    <dd className="font-semibold capitalize text-stone-900 dark:text-zinc-100 mt-0.5">
                      {sgpResult.netCorrelation}
                    </dd>
                  </div>
                </dl>
                {sgpResult.voidAndWeatherFlags.length > 0 && (
                  <div className="text-amber-800 dark:text-amber-300 space-y-0.5">
                    {sgpResult.voidAndWeatherFlags.map((f, i) => (
                      <p key={i}>· {f}</p>
                    ))}
                  </div>
                )}
                <ul className="space-y-1 text-stone-600 dark:text-zinc-400">
                  {sgpResult.correlationNotes.map((n, i) => (
                    <li key={i}>· {n}</li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          {/* Player Prop Baselines & Injury Risk Table */}
          {propsData && (
            <div className="space-y-4">
              {propsData.officialInjuries && propsData.officialInjuries.length > 0 && (
                <section className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/80 dark:bg-[#06080D]/80 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-stone-900 dark:text-zinc-100">
                      Official League Injury &amp; Availability Alerts (Realtime Sports API)
                    </span>
                    <span className="font-mono tabular-nums text-stone-500 dark:text-zinc-400">
                      {propsData.officialInjuries.length} active flags
                    </span>
                  </div>
                  <div className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                    {propsData.officialInjuries.slice(0, 8).map((inj, idx) => (
                      <div
                        key={`${inj.playerId}-${idx}`}
                        className="px-4 py-2 flex flex-wrap items-baseline justify-between gap-2 text-xs"
                      >
                        <span className="text-stone-800 dark:text-zinc-200">
                          <strong>{inj.playerName}</strong> ({inj.team} · {inj.position || inj.league}) —{' '}
                          {inj.injury || inj.detail || 'Official injury listing'}
                        </span>
                        <span
                          className={`font-mono font-semibold ${
                            inj.status === 'OUT' || inj.status === 'DOUBTFUL' || inj.status === 'SUSPENDED'
                              ? 'text-rose-700 dark:text-rose-400'
                              : inj.status === 'QUESTIONABLE' || inj.status === 'DAY_TO_DAY'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {inj.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <div className="space-y-2.5">
                <p className="text-xs text-stone-600 dark:text-zinc-400">
                  {propsData.sourceNote}
                  {propsData.booksQueried && propsData.booksQueried.length > 0
                    ? ` · Books queried: ${propsData.booksQueried
                        .map((b) => (BOOK_LABELS as Record<string, string>)[b] || b)
                        .join(', ')}`
                    : ''}
                </p>
                {propsError && <p className="text-xs text-rose-700 dark:text-rose-400">{propsError}</p>}
                <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/80 dark:bg-[#06080D]/80 text-stone-500 dark:text-zinc-400">
                        <th className="py-2.5 px-4 font-medium">Player / Team</th>
                        <th className="py-2.5 px-3 font-medium">Injury Status</th>
                        <th className="py-2.5 px-3 font-medium">Market / Book</th>
                        <th className="py-2.5 px-3 font-medium text-right">Baseline / Line</th>
                        <th className="py-2.5 px-3 font-medium text-right">Over / Under</th>
                        <th className="py-2.5 px-4 font-medium">Risk Flags</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                      {propsData.props.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 px-4 text-center text-stone-500 dark:text-zinc-400">
                            No player prop baselines matched the current filter.
                          </td>
                        </tr>
                      ) : (
                        propsData.props.map((pr, idx) => (
                          <tr key={pr.id || idx}>
                            <td className="py-2.5 px-4">
                              <div className="font-medium text-stone-900 dark:text-zinc-100">
                                {pr.playerName}
                              </div>
                              <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                                {pr.team} · {pr.position}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 font-mono">
                              <span
                                className={
                                  pr.injuryStatus === 'ACTIVE'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : pr.injuryStatus === 'PROBABLE'
                                      ? 'text-sky-700 dark:text-sky-400'
                                      : 'text-rose-700 dark:text-rose-400 font-semibold'
                                }
                              >
                                {pr.injuryStatus}
                              </span>
                              {pr.injuryDetail && (
                                <div className="text-[10px] font-sans text-stone-500 dark:text-zinc-400 truncate max-w-[140px]">
                                  {pr.injuryDetail}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-stone-700 dark:text-zinc-300">
                              <div>
                                {pr.marketType.replace(/_/g, ' ')}
                                {pr.isFallbackMainLine ? ' (Main-Line Fallback)' : ''}
                              </div>
                              <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                                {BOOK_LABELS[pr.book] || pr.book}
                                {pr.ladders && pr.ladders.length > 0
                                  ? ` · ${pr.ladders.length} ladder rungs`
                                  : ''}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-900 dark:text-zinc-100">
                              <div>{pr.line > 0 ? pr.line : '—'}</div>
                              {pr.edgePct != null && Number.isFinite(pr.edgePct) && (
                                <div className="text-[10px] text-emerald-700 dark:text-emerald-400">
                                  Edge {pr.edgePct > 0 ? '+' : ''}
                                  {pr.edgePct.toFixed(1)}%
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-800 dark:text-zinc-200">
                              {pr.overPrice != null || pr.underPrice != null
                                ? `${fmtOdds(pr.overPrice)} / ${fmtOdds(pr.underPrice)}`
                                : 'No book quote'}
                            </td>
                            <td className="py-2.5 px-4 text-stone-600 dark:text-zinc-400 max-w-[260px]">
                              {pr.riskFlags.length > 0 ? pr.riskFlags[0] : 'Nominal'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: FUTURES & CROSS-VENUE DIVERGENCE */}
      {tab === 'futures' && (
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-6 space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-stone-200 dark:border-white/[0.08]">
            <div>
              <h1 className="font-display text-2xl font-bold text-stone-950 dark:text-zinc-50">
                Futures &amp; Cross-Venue Prediction Market Divergence
              </h1>
              <p className="text-xs sm:text-sm text-stone-600 dark:text-zinc-400 mt-1">
                Live Polymarket Gamma &amp; Kalshi public order-book midpoints vs. sportsbook / model
                implied probabilities. Flags divergences ≥ 4.0 pp when liquidity ≥ $10,000.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={futuresQuery}
                  onChange={(e) => setFuturesQuery(e.target.value)}
                  placeholder="Filter e.g. Super Bowl, Fed…"
                  className="min-h-[36px] pl-8 pr-3 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-white dark:bg-[#0E131F] text-xs text-stone-900 dark:text-zinc-100"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadFutures()}
                disabled={futuresLoading}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-white dark:bg-[#0E131F] text-xs font-medium text-stone-800 dark:text-zinc-200"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${futuresLoading ? 'animate-spin' : ''}`} />
                <span>Refresh Venues</span>
              </button>
            </div>
          </div>

          {futuresError && (
            <div className="rounded-xl border border-rose-200 dark:border-rose-500/35 bg-rose-50/70 dark:bg-rose-500/10 p-4 text-xs text-rose-800 dark:text-rose-200">
              {futuresError}
            </div>
          )}

          {futuresLoading ? (
            <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-6 text-xs text-stone-500 dark:text-zinc-400">
              Querying live Polymarket Gamma &amp; Kalshi order books…
            </div>
          ) : (
            futuresData && (
              <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/80 dark:bg-[#06080D]/80 text-stone-500 dark:text-zinc-400">
                      <th className="py-2.5 px-4 font-medium">Contract / Market</th>
                      <th className="py-2.5 px-3 font-medium text-right">Baseline / Book</th>
                      <th className="py-2.5 px-3 font-medium text-right">Polymarket</th>
                      <th className="py-2.5 px-3 font-medium text-right">Kalshi</th>
                      <th className="py-2.5 px-3 font-medium text-right">Divergence</th>
                      <th className="py-2.5 px-3 font-medium text-right">Liquidity (USD)</th>
                      <th className="py-2.5 px-4 font-medium text-right">Venues</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                    {futuresData.markets.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-6 px-4 text-center text-stone-500 dark:text-zinc-400">
                          No matching live prediction-market contracts returned.
                        </td>
                      </tr>
                    ) : (
                      futuresData.markets.map((m) => (
                        <tr key={m.id} className="hover:bg-stone-50/70 dark:hover:bg-white/[0.03] transition-colors">
                          <td className="py-3 px-4 max-w-[340px]">
                            <div className="font-medium text-stone-900 dark:text-zinc-100">
                              {m.eventTitle}
                            </div>
                            <div className="text-[11px] text-stone-500 dark:text-zinc-400 mt-0.5 truncate" title={m.feeStructureNote}>
                              {m.category} · {m.feeStructureNote}
                            </div>
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums text-stone-800 dark:text-zinc-200">
                            {m.sportsbookProb != null ? fmtPct(m.sportsbookProb) : '—'}
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums text-stone-900 dark:text-zinc-100">
                            {m.polymarketProb != null ? fmtPct(m.polymarketProb) : '—'}
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums text-stone-900 dark:text-zinc-100">
                            {m.kalshiProb != null ? fmtPct(m.kalshiProb) : '—'}
                          </td>
                          <td
                            className={`py-3 px-3 text-right font-mono tabular-nums font-semibold ${
                              m.flaggedDivergence
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-stone-600 dark:text-zinc-400'
                            }`}
                          >
                            {m.divergencePts != null
                              ? `${m.divergencePts > 0 ? '+' : ''}${m.divergencePts.toFixed(1)} pp${m.flaggedDivergence ? ' ★' : ''}`
                              : '—'}
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums text-stone-800 dark:text-zinc-200">
                            ${m.liquidityUsd.toLocaleString()}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                            {m.polymarketUrl && (
                              <a
                                href={m.polymarketUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400 hover:underline"
                              >
                                <span>Poly</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                            {m.kalshiUrl && (
                              <a
                                href={m.kalshiUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400 hover:underline"
                              >
                                <span>Kalshi</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )
          )}
        </div>
      )}

      {/* Cross-Book Matrix Slide-Over Drawer */}
      {selectedMatrix && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          onClick={() => setSelectedMatrix(null)}
        >
          <div
            className="w-full max-w-xl bg-white dark:bg-[#06080D] border-l border-stone-200 dark:border-white/[0.08] h-full overflow-y-auto p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-stone-200 dark:border-white/[0.08]">
              <div>
                <p className="font-mono text-[11px] uppercase tracking-wider text-stone-500 dark:text-[#B8FF01]">{selectedMatrix.league}</p>
                <h2 className="font-display text-lg font-bold text-stone-950 dark:text-white">
                  {selectedMatrix.eventName}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedMatrix(null)}
                aria-label="Close odds matrix"
                className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-stone-500 dark:text-zinc-400 hover:bg-stone-100 dark:hover:bg-white/[0.06] hover:text-stone-900 dark:hover:text-white transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-stone-200 dark:border-white/[0.08] bg-stone-50 dark:bg-[#06080D]/80 text-stone-500 dark:text-zinc-400">
                    <th className="py-2 px-3 font-medium">Book</th>
                    <th className="py-2 px-3 font-medium text-right">Moneyline (H/A)</th>
                    <th className="py-2 px-3 font-medium text-right">Spread</th>
                    <th className="py-2 px-3 font-medium text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08] font-mono tabular-nums">
                  {selectedMatrix.books.map((b) => (
                    <tr key={b.book}>
                      <td className="py-2.5 px-3 font-sans font-medium text-stone-900 dark:text-white">
                        {BOOK_LABELS[b.book]}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        {fmtOdds(b.moneyline?.homePrice)} / {fmtOdds(b.moneyline?.awayPrice)}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        {b.spread?.homePoint != null
                          ? `${b.spread.homePoint > 0 ? `+${b.spread.homePoint}` : b.spread.homePoint} (${fmtOdds(b.spread.homePrice)})`
                          : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        {b.total?.point != null
                          ? `${b.total.point} (${fmtOdds(b.total.overPrice)}/${fmtOdds(b.total.underPrice)})`
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {selectedMatrix.books.some((b) => b.segments && (b.segments.q1 || b.segments.h1 || b.segments.f5 || b.segments.overtime)) && (
              <div className="space-y-2">
                <h3 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-stone-500 dark:text-zinc-400">
                  Segment Lines (1Q / 1H / F5 / OT)
                </h3>
                <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] divide-y divide-stone-200/80 dark:divide-white/[0.08] text-xs font-mono tabular-nums">
                  {selectedMatrix.books
                    .filter((b) => b.segments && (b.segments.q1 || b.segments.h1 || b.segments.f5 || b.segments.overtime))
                    .map((b) => (
                      <div key={`${b.book}-seg`} className="px-3.5 py-2.5 space-y-0.5">
                        <div className="font-sans font-medium text-stone-900 dark:text-white">
                          {BOOK_LABELS[b.book]}
                        </div>
                        <div className="text-[11px] text-stone-600 dark:text-zinc-400 flex flex-wrap gap-x-3 gap-y-0.5">
                          {b.segments?.q1 && (
                            <span>
                              1Q: {b.segments.q1.point != null ? `${b.segments.q1.point} ` : ''}
                              {fmtOdds(b.segments.q1.homePrice ?? b.segments.q1.overPrice)} /{' '}
                              {fmtOdds(b.segments.q1.awayPrice ?? b.segments.q1.underPrice)}
                            </span>
                          )}
                          {b.segments?.h1 && (
                            <span>
                              1H: {b.segments.h1.point != null ? `${b.segments.h1.point} ` : ''}
                              {fmtOdds(b.segments.h1.homePrice ?? b.segments.h1.overPrice)} /{' '}
                              {fmtOdds(b.segments.h1.awayPrice ?? b.segments.h1.underPrice)}
                            </span>
                          )}
                          {b.segments?.f5 && (
                            <span>
                              F5: {b.segments.f5.point != null ? `${b.segments.f5.point} ` : ''}
                              {fmtOdds(b.segments.f5.homePrice ?? b.segments.f5.overPrice)} /{' '}
                              {fmtOdds(b.segments.f5.awayPrice ?? b.segments.f5.underPrice)}
                            </span>
                          )}
                          {b.segments?.overtime && (
                            <span>
                              OT: Yes {fmtOdds(b.segments.overtime.yesPrice)} / No{' '}
                              {fmtOdds(b.segments.overtime.noPrice)}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                const evName = selectedMatrix.eventName;
                const dom = selectedMatrix.domain;
                setSelectedMatrix(null);
                onAskPrompt(`Line shop ${evName} across all responding books and flag best price, sharp edge, and any middles.`, dom);
              }}
              className="w-full min-h-[44px] rounded-xl bg-emerald-700 dark:bg-[#B8FF01] text-white dark:text-[#06080D] text-xs font-bold hover:bg-emerald-800 dark:hover:bg-[#C8FF33] dark:shadow-[0_0_24px_rgba(184,255,1,0.22)] transition-colors whitespace-nowrap"
            >
              Audit {selectedMatrix.eventName} in Trading Desk
            </button>
          </div>
        </div>
      )}

      {/* Live Deep Play-by-Play Modal Drawer */}
      {(liveDetail || liveDetailLoading) && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          onClick={() => setLiveDetail(null)}
        >
          <div
            className="w-full max-w-xl bg-white dark:bg-[#06080D] border-l border-stone-200 dark:border-white/[0.08] h-full overflow-y-auto p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-stone-200 dark:border-white/[0.08]">
              <div>
                <p className="font-mono text-[11px] uppercase tracking-wider text-stone-500 dark:text-[#B8FF01]">
                  {liveDetail?.league || 'Live In-Play'}
                </p>
                <h2 className="font-display text-lg font-bold text-stone-950 dark:text-white">
                  {liveDetail?.eventName || 'Loading live play-by-play…'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setLiveDetail(null)}
                aria-label="Close live event inspector"
                className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-stone-500 dark:text-zinc-400 hover:bg-stone-100 dark:hover:bg-white/[0.06] hover:text-stone-900 dark:hover:text-white transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {liveDetailLoading || !liveDetail ? (
              <p className="text-xs font-mono text-stone-500 dark:text-zinc-400">Fetching ESPN /summary play-by-play…</p>
            ) : (
              <div className="space-y-4 text-xs">
                <div className="p-4 rounded-2xl bg-stone-50 dark:bg-[#0E131F] border border-stone-200 dark:border-white/[0.08] space-y-2">
                  <div className="font-mono tabular-nums text-base font-bold text-stone-950 dark:text-white">
                    {liveDetail.liveState.awayTeam} {liveDetail.liveState.awayScore ?? 0} –{' '}
                    {liveDetail.liveState.homeTeam} {liveDetail.liveState.homeScore ?? 0}
                  </div>
                  <p className="text-stone-600 dark:text-zinc-400">
                    {liveDetail.liveState.periodLabel} {liveDetail.liveState.downDistanceText ? `· ${liveDetail.liveState.downDistanceText}` : ''}
                    {liveDetail.liveState.isRedZone ? ' · RED ZONE' : ''}
                  </p>
                  {liveDetail.liveState.lastPlayText && (
                    <p className="text-stone-800 dark:text-zinc-200 pt-1">
                      Latest play: {liveDetail.liveState.lastPlayText}
                    </p>
                  )}
                </div>

                {liveDetail.liveState.latencyWarning && (
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/40 font-mono text-amber-900 dark:text-amber-200">
                    {liveDetail.liveState.latencyWarning}
                  </div>
                )}

                <dl className="grid grid-cols-3 gap-3 font-mono tabular-nums border-y border-stone-200 dark:border-white/[0.08] py-3">
                  <div>
                    <dt className="font-sans text-stone-500 dark:text-zinc-400">Odds Latency</dt>
                    <dd className="font-semibold text-stone-900 dark:text-white mt-0.5">
                      {liveDetail.liveState.oddsLatencyMs != null
                        ? `${(liveDetail.liveState.oddsLatencyMs / 1000).toFixed(1)}s`
                        : 'N/A'}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-sans text-stone-500 dark:text-zinc-400">Pace Proj. Total</dt>
                    <dd className="font-semibold text-stone-900 dark:text-white mt-0.5">
                      {liveDetail.liveState.paceAdjustedTotal ?? '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-sans text-stone-500 dark:text-zinc-400">Divergence</dt>
                    <dd className="font-semibold text-stone-900 dark:text-white mt-0.5">
                      {liveDetail.liveState.totalDivergencePts != null
                        ? `${liveDetail.liveState.totalDivergencePts > 0 ? '+' : ''}${liveDetail.liveState.totalDivergencePts} pts`
                        : '—'}
                    </dd>
                  </div>
                </dl>

                <button
                  type="button"
                  onClick={() => {
                    const evId = liveDetail.eventId;
                    const evName = liveDetail.eventName;
                    const dom = liveDetail.domain;
                    setLiveDetail(null);
                    onAskPrompt(
                      `Live red-zone latency & pace check for ${evName} (eventId:${evId}). Are live odds stale or showing pace divergence?`,
                      dom
                    );
                  }}
                  className="w-full min-h-[44px] rounded-xl bg-emerald-700 dark:bg-[#B8FF01] text-white dark:text-[#06080D] font-bold hover:bg-emerald-800 dark:hover:bg-[#C8FF33] dark:shadow-[0_0_24px_rgba(184,255,1,0.22)] transition-colors whitespace-nowrap"
                >
                  Run Live Latency Audit in Desk
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
