import { AlertTriangle, ExternalLink, Moon, RefreshCw, Sun } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  fetchNewsCatalysts,
  fetchTelemetryCompliance,
} from '../services/sportsService';
import type { WorkerHealthSummary } from '../types/dvk';
import type { EngineStatusResponse } from '../types/insights';
import type {
  NewsCatalystAttribution,
  TelemetryComplianceResponse,
} from '../types/sports';
import { ScoreboardView } from './dvk/ScoreboardView';
import { SpecHealthView } from './dvk/SpecHealthView';
import type { LegalDocSection } from './LegalComplianceModal';

type IntelSubTab = 'telemetry' | 'news' | 'compliance' | 'spec' | 'scoreboard';

function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function fmtAge(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  return `${min}m ${sec % 60}s`;
}

function fmtTimestamp(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return '—';
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

interface IntelCenterProps {
  health: WorkerHealthSummary | null;
  engines: EngineStatusResponse | null;
  loadingHealth: boolean;
  theme: 'light' | 'dark';
  userState: string;
  onUserStateChange: (stateCode: string) => void;
  onRefreshHealth: () => void;
  onToggleTheme: () => void;
  onAskPrompt: (prompt: string, domain?: string) => void;
  onOpenLegal?: (section: LegalDocSection) => void;
}

export function IntelCenter({
  health,
  engines,
  loadingHealth,
  theme,
  userState,
  onUserStateChange,
  onRefreshHealth,
  onToggleTheme,
  onAskPrompt,
  onOpenLegal,
}: IntelCenterProps) {
  const [subTab, setSubTab] = useState<IntelSubTab>('telemetry');
  const [report, setReport] = useState<TelemetryComplianceResponse | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  const [newsList, setNewsList] = useState<NewsCatalystAttribution[]>([]);
  const [newsDomain, setNewsDomain] = useState('all');
  const [newsQuery, setNewsQuery] = useState('');
  const [loadingNews, setLoadingNews] = useState(false);

  const loadTelemetry = useCallback(async () => {
    setLoadingReport(true);
    setReportError(null);
    try {
      const data = await fetchTelemetryCompliance(userState);
      setReport(data);
      if (data.catalysts && data.catalysts.length > 0 && newsList.length === 0) {
        setNewsList(data.catalysts);
      }
    } catch (err) {
      setReportError(
        err instanceof Error ? err.message : 'Unable to fetch telemetry and compliance report.'
      );
    } finally {
      setLoadingReport(false);
    }
  }, [userState, newsList.length]);

  const loadNews = useCallback(async () => {
    setLoadingNews(true);
    try {
      const data = await fetchNewsCatalysts({
        domain: newsDomain,
        q: newsQuery.trim() || undefined,
      });
      setNewsList(data.catalysts);
    } catch {
      // Non-fatal
    } finally {
      setLoadingNews(false);
    }
  }, [newsDomain, newsQuery]);

  useEffect(() => {
    void loadTelemetry();
  }, [loadTelemetry]);

  useEffect(() => {
    if (subTab === 'news') {
      void loadNews();
    }
  }, [subTab, loadNews]);

  const handleRefreshAll = () => {
    onRefreshHealth();
    void loadTelemetry();
    if (subTab === 'news') {
      void loadNews();
    }
  };

  const healthyCount = report?.telemetry.filter((t) => t.status === 'healthy').length ?? 0;
  const openCount = report?.telemetry.filter((t) => t.status === 'open').length ?? 0;
  const configuredCount = report?.telemetry.filter((t) => t.configured).length ?? 0;

  return (
    <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-stone-200 dark:border-white/[0.08]">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-stone-950 dark:text-white">
            Intel Center, Telemetry &amp; State Compliance
          </h1>
          <p className="text-sm text-stone-600 dark:text-zinc-400 mt-1">
            Multi-tier stream diagnostics, news-to-line-move attribution, US regulatory rules (
            <span className="font-mono text-xs text-stone-900 dark:text-zinc-100">{userState}</span>
            ), and DVK calibration spec.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleTheme}
            className="min-h-[38px] inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-stone-200 dark:border-white/15 bg-white dark:bg-[#0E131F] text-xs font-medium text-stone-800 dark:text-zinc-200 hover:bg-stone-50 dark:hover:border-white/30 transition-colors whitespace-nowrap shrink-0"
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{theme === 'dark' ? 'Light theme' : 'Dark theme'}</span>
          </button>
          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={loadingReport || loadingHealth}
            className="min-h-[38px] inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-stone-900 dark:bg-white text-white dark:text-[#06080D] text-xs font-semibold hover:bg-stone-800 dark:hover:bg-zinc-200 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loadingReport || loadingHealth ? 'animate-spin' : ''}`}
            />
            <span>Refresh telemetry</span>
          </button>
        </div>
      </div>

      {(health?.groundingDegraded ||
        engines?.grounding?.degradedMode ||
        health?.contextCircuitOpen ||
        Boolean(health?.marketCircuitWarning)) && (
        <div
          role="alert"
          className="rounded-xl border border-amber-300/80 dark:border-amber-500/40 bg-amber-50/80 dark:bg-amber-500/10 p-3.5 text-xs text-amber-900 dark:text-amber-200 space-y-1"
        >
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Degraded Context / Grounding Mode Active</span>
          </div>
          {(health?.groundingDegraded || engines?.grounding?.degradedMode) && (
            <p>
              {health?.groundingAlert ||
                engines?.grounding?.alert ||
                'Live web grounding degraded due to HTTP 402 billing/credit depletion. Falling back to free ESPN/RSS context feeds.'}
            </p>
          )}
          {health?.contextCircuitOpen && (
            <p>
              {health.contextCircuitWarning ||
                `Context feeds degraded (${(health.degradedContextFeeds || []).join(', ') || 'tsdb/intel/gozaddy'}).`}
            </p>
          )}
          {health?.marketCircuitWarning && <p>{health.marketCircuitWarning}</p>}
        </div>
      )}

      {/* Sub-navigation tabs */}
      <div className="flex items-center gap-6 border-b border-stone-200 dark:border-white/[0.08] overflow-x-auto no-scrollbar">
        {(
          [
            { key: 'telemetry', label: 'Stream Telemetry' },
            { key: 'news', label: 'News & Injury Catalysts' },
            { key: 'compliance', label: 'State Compliance Matrix' },
            { key: 'spec', label: 'Worker & Spec Guardrails' },
            { key: 'scoreboard', label: 'Scoreboard' },
          ] as Array<{ key: IntelSubTab; label: string }>
        ).map((t) => {
          const active = subTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setSubTab(t.key)}
              className={`pb-3 text-sm font-medium whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                active
                  ? 'border-emerald-600 dark:border-[#B8FF01] text-stone-950 dark:text-white'
                  : 'border-transparent text-stone-500 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-100'
              }`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {reportError && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-500/35 bg-rose-50/70 dark:bg-rose-500/10 p-3.5 text-xs text-rose-800 dark:text-rose-200">
          {reportError}
        </div>
      )}

      {/* SUBTAB 1: STREAM TELEMETRY */}
      {subTab === 'telemetry' && (
        <div className="space-y-5">
          {(() => {
            const degradedContextRows = (report?.telemetry || []).filter(
              (row) =>
                (row.key === 'worker_tsdb' ||
                  row.key === 'worker_intel' ||
                  row.key === 'worker_gozaddy') &&
                (row.status === 'open' || row.status === 'degraded')
            );
            const showContextAlert =
              Boolean(health?.contextCircuitOpen) || degradedContextRows.length > 0;
            if (!showContextAlert) return null;
            const feedNames =
              health?.degradedContextFeeds && health.degradedContextFeeds.length > 0
                ? health.degradedContextFeeds.join(', ')
                : degradedContextRows.map((r) => r.source).join(', ');
            return (
              <div
                role="alert"
                className="rounded-xl border border-amber-300/80 dark:border-amber-500/40 bg-amber-50/80 dark:bg-amber-500/10 p-3.5 text-xs text-amber-900 dark:text-amber-200 space-y-1"
              >
                <div className="font-semibold">
                  Context Feed Circuit Alert ({feedNames})
                </div>
                <p>
                  {health?.contextCircuitWarning ||
                    'One or more upstream injury/roster context feeds are failing or tripped. The refusal gate automatically blocks uncorroborated lines from qualifying so the engine does not grade blind to late scratches.'}
                </p>
              </div>
            );
          })()}

          {/* Unboxed metric summary strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-4">
              <div className="text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-zinc-400">Configured Streams</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-stone-950 dark:text-white">
                {configuredCount} / {report?.telemetry.length ?? 0}
              </div>
            </div>
            <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-4">
              <div className="text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-zinc-400">Healthy Feeds</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                {healthyCount}
              </div>
            </div>
            <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-4">
              <div className="text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-zinc-400">Tripped Circuits</div>
              <div
                className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
                  openCount > 0
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-stone-900 dark:text-white'
                }`}
              >
                {openCount}
              </div>
            </div>
            <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-4">
              <div className="text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-zinc-400">Active Jurisdiction</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-stone-950 dark:text-white">
                {report?.compliance.stateCode || userState}
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/80 dark:bg-[#06080D]/80 text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-zinc-400">
                  <th className="py-2.5 px-4 font-medium">Feed Source</th>
                  <th className="py-2.5 px-3 font-medium">Tier</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium text-right">Latency</th>
                  <th className="py-2.5 px-3 font-medium text-right">Cache Age / TTL</th>
                  <th className="py-2.5 px-4 font-medium">Telemetry Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                {report && report.telemetry.length > 0 ? (
                  report.telemetry.map((row, idx) => (
                    <tr key={row.key || `${row.source}-${idx}`}>
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-stone-900 dark:text-zinc-100">
                          {row.source}
                        </div>
                        {row.role && (
                          <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                            {row.role}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-stone-600 dark:text-zinc-400">
                        Tier {row.tier}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-mono font-semibold ${
                          row.status === 'healthy'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : row.status === 'open'
                              ? 'text-rose-700 dark:text-rose-400'
                              : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {row.status}
                        {row.isStale ? ' (stale)' : ''}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-800 dark:text-zinc-200">
                        {row.latencyMs != null ? `${row.latencyMs} ms` : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-600 dark:text-zinc-400">
                        {fmtAge(row.ageMs)} / {row.ttlMs ? fmtAge(row.ttlMs) : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-stone-600 dark:text-zinc-400">
                        {row.note || (row.configured ? 'Configured & ready' : 'Optional server key unset')}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={6} className="py-6 px-4 text-center text-stone-500 dark:text-zinc-400">
                      {loadingReport ? 'Loading multi-tier stream telemetry…' : 'No stream telemetry recorded yet.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUBTAB 2: NEWS & INJURY CATALYSTS */}
      {subTab === 'news' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter catalysts by sport"
                value={newsDomain}
                onChange={(e) => setNewsDomain(e.target.value)}
                className="min-h-[36px] px-2.5 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-white dark:bg-[#0E131F] text-xs font-medium text-stone-800 dark:text-zinc-200"
              >
                <option value="all">All sports</option>
                <option value="nfl">NFL</option>
                <option value="nba">NBA</option>
                <option value="nhl">NHL</option>
                <option value="mlb">MLB</option>
                <option value="soccer">Soccer</option>
              </select>
              <input
                type="search"
                value={newsQuery}
                onChange={(e) => setNewsQuery(e.target.value)}
                placeholder="Filter team, player, or injury…"
                className="min-h-[36px] px-3 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-white dark:bg-[#0E131F] text-xs text-stone-900 dark:text-zinc-100 placeholder:text-stone-400"
              />
              <button
                type="button"
                onClick={() => void loadNews()}
                disabled={loadingNews}
                className="min-h-[36px] px-3 rounded-lg border border-stone-200 dark:border-white/15 bg-stone-50 dark:bg-[#0E131F] text-xs font-medium text-stone-800 dark:text-zinc-200 hover:bg-stone-100 dark:hover:border-white/30 transition-colors"
              >
                {loadingNews ? 'Updating…' : 'Apply'}
              </button>
            </div>
            <button
              type="button"
              onClick={() =>
                onAskPrompt(
                  'Attribute the latest breaking injury reports and news headlines to sportsbook line moves, separating official league/ESPN updates from unconfirmed media alerts.',
                  newsDomain
                )
              }
              className="min-h-[36px] px-3.5 rounded-xl bg-emerald-700 dark:bg-[#B8FF01] text-white dark:text-[#06080D] text-xs font-bold hover:bg-emerald-800 dark:hover:bg-[#C8FF33] dark:shadow-[0_0_24px_rgba(184,255,1,0.22)] transition-colors whitespace-nowrap shrink-0"
            >
              Ask Desk to Attribute
            </button>
          </div>

          <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] divide-y divide-stone-200/80 dark:divide-white/[0.08]">
            {newsList.length > 0 ? (
              newsList.map((item) => (
                <div key={item.id} className="p-4 space-y-1.5 text-xs">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="font-semibold text-sm text-stone-950 dark:text-zinc-50">
                      {isSafeHttpUrl(item.url) ? (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:underline inline-flex items-center gap-1.5"
                        >
                          <span>{item.headline}</span>
                          <ExternalLink className="w-3.5 h-3.5 shrink-0 text-stone-400" />
                        </a>
                      ) : (
                        item.headline
                      )}
                    </div>
                    <span
                      className={`font-mono text-[11px] font-semibold shrink-0 ${
                        item.confirmed
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {item.confirmed ? 'OFFICIAL / ESPN' : 'UNCONFIRMED MEDIA'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono tabular-nums text-[11px] text-stone-500 dark:text-zinc-400">
                    <span>{item.source}</span>
                    <span>·</span>
                    <span className="capitalize">{item.catalystCategory.replace('_', ' ')}</span>
                    <span>·</span>
                    <span>Published {fmtTimestamp(item.publishedAt)}</span>
                    {item.matchedEventName && (
                      <>
                        <span>·</span>
                        <span className="text-stone-800 dark:text-zinc-200">
                          Matched: {item.matchedEventName}
                        </span>
                      </>
                    )}
                    {item.reactionSeconds != null && (
                      <>
                        <span>·</span>
                        <span className="text-emerald-700 dark:text-emerald-400">
                          Line reaction: {item.reactionSeconds}s
                        </span>
                      </>
                    )}
                  </div>
                  {item.summary && (
                    <p className="text-stone-600 dark:text-zinc-400 leading-relaxed">
                      {item.summary}
                    </p>
                  )}
                </div>
              ))
            ) : (
              <div className="p-6 text-center text-xs text-stone-500 dark:text-zinc-400">
                {loadingNews
                  ? 'Fetching live RSS & ESPN news catalysts…'
                  : 'No news catalysts matched the current filter.'}
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUBTAB 3: US STATE COMPLIANCE MATRIX */}
      {subTab === 'compliance' && (
        <div className="space-y-5">
          {report?.compliance && (
            <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-zinc-400">
                    Active Desk Jurisdiction
                  </div>
                  <h2 className="font-display text-lg font-bold text-stone-950 dark:text-white">
                    {report.compliance.stateName} ({report.compliance.stateCode})
                  </h2>
                </div>
                <span
                  className={`font-mono text-xs font-semibold ${
                    report.compliance.sportsbookLegal
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {report.compliance.sportsbookLegal
                    ? 'Regulated Online Sportsbooks'
                    : 'Unregulated Sportsbook State'}
                </span>
              </div>
              <p className="text-xs text-stone-600 dark:text-zinc-400 leading-relaxed">
                {report.compliance.notes} {report.compliance.predictionMarketsNote}
              </p>
            </div>
          )}

          <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/80 dark:bg-[#06080D]/80 text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-zinc-400">
                  <th className="py-2.5 px-4 font-medium">State</th>
                  <th className="py-2.5 px-3 font-medium">Online Sportsbooks</th>
                  <th className="py-2.5 px-3 font-medium">College Player Props</th>
                  <th className="py-2.5 px-3 font-medium">Live Micro-Bets</th>
                  <th className="py-2.5 px-4 font-medium">Regulatory Notes</th>
                  <th className="py-2.5 px-4 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                {(report?.allStates ?? []).map((st) => {
                  const selected = st.stateCode === userState;
                  return (
                    <tr
                      key={st.stateCode}
                      className={selected ? 'bg-emerald-50/40 dark:bg-[#B8FF01]/[0.06]' : undefined}
                    >
                      <td className="py-2.5 px-4 font-medium text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                        <span className="font-mono font-semibold">{st.stateCode}</span> ·{' '}
                        {st.stateName}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-mono font-semibold whitespace-nowrap ${
                          st.sportsbookLegal
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {st.sportsbookLegal ? 'Regulated' : 'Not Legal'}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-mono whitespace-nowrap ${
                          st.collegePropsAllowed
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {st.collegePropsAllowed ? 'Allowed' : 'Banned / Restricted'}
                      </td>
                      <td className="py-2.5 px-3 font-mono whitespace-nowrap text-stone-700 dark:text-zinc-300">
                        {st.liveMicroBetsAllowed ? 'Allowed' : 'Restricted'}
                      </td>
                      <td className="py-2.5 px-4 text-stone-600 dark:text-zinc-400 max-w-md">
                        {st.notes}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onUserStateChange(st.stateCode)}
                          className={`min-h-[30px] px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                            selected
                              ? 'border-emerald-600 text-emerald-700 bg-emerald-50 dark:border-[#B8FF01]/50 dark:text-[#B8FF01] dark:bg-[#B8FF01]/10'
                              : 'border-stone-200 dark:border-white/15 bg-white dark:bg-[#0E131F] text-stone-700 dark:text-zinc-300 hover:bg-stone-50 dark:hover:border-white/30'
                          }`}
                        >
                          {selected ? 'Active' : 'Set active'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Subtle Platform Legal Policies & Company Directory */}
          <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-4 sm:p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h3 className="font-display text-sm font-semibold text-stone-950 dark:text-zinc-50">
                  DVKbets™ Platform Policies &amp; Official Contacts
                </h3>
                <p className="text-stone-500 dark:text-zinc-400 mt-0.5">
                  Informational &amp; statistical analytics only (18+/21+). Not a sportsbook or
                  gambling operator.
                </p>
              </div>
              <span className="font-mono text-[11px] text-stone-500 dark:text-zinc-400">
                Updated Nov 22, 2026
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-stone-200/80 dark:border-white/[0.08]">
              <div className="space-y-1.5">
                <div className="font-medium text-stone-800 dark:text-zinc-200">
                  Compliance Documents
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-emerald-700 dark:text-emerald-400">
                  <button
                    type="button"
                    onClick={() => onOpenLegal?.('terms')}
                    className="hover:underline underline-offset-2 font-medium"
                  >
                    Terms of Service
                  </button>
                  <span aria-hidden="true" className="text-stone-300 dark:text-zinc-700">
                    ·
                  </span>
                  <button
                    type="button"
                    onClick={() => onOpenLegal?.('privacy')}
                    className="hover:underline underline-offset-2 font-medium"
                  >
                    Privacy Policy
                  </button>
                  <span aria-hidden="true" className="text-stone-300 dark:text-zinc-700">
                    ·
                  </span>
                  <button
                    type="button"
                    onClick={() => onOpenLegal?.('responsible')}
                    className="hover:underline underline-offset-2 font-medium"
                  >
                    Responsible Gaming &amp; Affiliate Disclaimer
                  </button>
                </div>
                <p className="text-stone-500 dark:text-zinc-400 pt-1">
                  24/7 confidential problem gambling support (US):{' '}
                  <a
                    href="tel:18005224700"
                    className="font-mono tabular-nums text-stone-800 dark:text-zinc-200 hover:underline"
                  >
                    1-800-522-4700
                  </a>{' '}
                  ·{' '}
                  <a
                    href="https://www.ncpgambling.org"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:underline text-stone-700 dark:text-zinc-300"
                  >
                    ncpgambling.org
                  </a>
                </p>
              </div>

              <div className="space-y-1.5">
                <div className="font-medium text-stone-800 dark:text-zinc-200">
                  Company Email Aliases
                </div>
                <div className="space-y-1 text-stone-600 dark:text-zinc-400">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span>Support &amp; Technical</span>
                    <a
                      href="mailto:support@dvkbets.com"
                      className="font-mono text-stone-900 dark:text-zinc-100 hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline"
                    >
                      support@dvkbets.com
                    </a>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span>Legal, GDPR/CCPA &amp; DMCA</span>
                    <a
                      href="mailto:legal@dvkbets.com"
                      className="font-mono text-stone-900 dark:text-zinc-100 hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline"
                    >
                      legal@dvkbets.com
                    </a>
                  </div>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span>Affiliates &amp; Business Partners</span>
                    <a
                      href="mailto:affiliates@dvkbets.com"
                      className="font-mono text-stone-900 dark:text-zinc-100 hover:text-emerald-700 dark:hover:text-emerald-400 hover:underline"
                    >
                      affiliates@dvkbets.com
                    </a>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUBTAB 5: SCOREBOARD — MOVEMENT, CALIBRATION, BACKTEST, CLV */}
      {subTab === 'scoreboard' && (
        <div className="-mx-4 sm:-mx-6 -mt-4">
          <ScoreboardView />
        </div>
      )}

      {/* SUBTAB 4: EXISTING WORKER & SPEC GUARDRAILS */}
      {subTab === 'spec' && (
        <div className="-mx-4 sm:-mx-6 -mt-4">
          <SpecHealthView
            health={health}
            engines={engines}
            loadingHealth={loadingHealth}
            theme={theme}
            onRefreshHealth={onRefreshHealth}
            onToggleTheme={onToggleTheme}
          />
        </div>
      )}
    </div>
  );
}
