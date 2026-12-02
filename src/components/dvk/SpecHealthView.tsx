import { Check, Copy, ExternalLink, Moon, Play, RefreshCw, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import { callMcpTool, fetchMcpTools, fetchSpecConformance, fetchWorkerReplay, getAbsoluteWorkerUrl } from '../../services/api';
import type { McpToolMeta } from '../../services/api';
import type { SpecConformanceResponse, WorkerHealthSummary } from '../../types/dvk';
import type { EngineStatusResponse } from '../../types/insights';
import type { WorkerReplayResponse } from '../../types/prediction';

interface SpecHealthViewProps {
  health: WorkerHealthSummary | null;
  engines: EngineStatusResponse | null;
  loadingHealth: boolean;
  theme: 'light' | 'dark';
  onRefreshHealth: () => void;
  onToggleTheme: () => void;
}

const PARITY_CHIPS: Array<{ key: 'ported' | 'reused' | 'bug-fixed' | 'divergence'; label: string; tone: string }> = [
  { key: 'ported', label: 'Ported', tone: 'text-emerald-700 dark:text-emerald-400' },
  { key: 'reused', label: 'Reused', tone: 'text-stone-700 dark:text-zinc-300' },
  { key: 'bug-fixed', label: 'Bug-fixed', tone: 'text-amber-700 dark:text-amber-400' },
  { key: 'divergence', label: 'Divergence', tone: 'text-stone-600 dark:text-zinc-400' },
];

const DEFAULT_TOOL_ARGS = JSON.stringify({ prices: [1.91, 1.91] }, null, 2);

const SPEC_RULES = [
  {
    section: '§4 De-Vigging',
    parameter: 'n-way Shin/Power & devig < BE guard',
    rule: 'Full 3-way Shin de-vig for soccer 1x2 (Home/Draw/Away) & skewed books; hard sanity assertion rejects feed if devig_prob ≥ break-even or overround < 99%. Edge floor: FD/Poly ≥ +2.5 pp · ESPN ≥ +3.5 pp.',
  },
  {
    section: '§5.1 Calibration',
    parameter: 'Log-odds base + OOS shrinkage',
    rule: 'Base model pools signals in log-odds space anchored to market prior (0.62 weight) with market-anchored spreads (eliminating margin compression toward zero on heavy underdogs), then applies T = 1.08 + post-hoc shrinkage (1x2 0.50/0.40/0.28 · ML 0.55/0.45/0.30 · Spread 0.45/0.35/0.25 · Total 0.30/0.25/0.20).',
  },
  {
    section: '§5.2 Confidence',
    parameter: 'Strength-of-signal bands',
    rule: 'high ≥ 78 · strong ≥ 62 · notable ≥ 45 · lean < 45 (never treated as win probability; totals capped ≤ 55 without PF/PA feed)',
  },
  {
    section: '§5.3 Conflicts',
    parameter: 'Market-scoped agreement',
    rule: 'Side vs total voters isolated · O/U totals normalized to market_type="total" · (aligned − conflicts) / non_market < 0.50 → lean · negative or 0 total voters → NO_TOTAL_SIGNALS',
  },
  {
    section: '§6.2 Kelly Sizing',
    parameter: 'Single bet caps',
    rule: '0.25× push-aware Kelly on calibrated prob · EV = (p_cal × d) − 1 · min(worker stake, agent Kelly, 3.0u) & ≤ 2% bankroll',
  },
  {
    section: '§7 Player Props',
    parameter: 'FanDuel props & SGP',
    rule: 'Native FanDuel ATTD/TD/Alt-Yards captured with ESPN boxscore settlement & bounded /api/sgp correlation lift (≤25%)',
  },
  {
    section: '§8 Parlays',
    parameter: 'Correlation & sizing',
    rule: 'Cross-game 3.5% joint-prob haircut · no naive SGP multiplication · 0.15× Kelly ≤ 2.0u',
  },
  {
    section: '§10 Refusal Gates',
    parameter: 'Hard blocks',
    rule: 'SIGN_MISMATCH (ML/spread contradiction), LIVE_OR_EXPIRED (now ≥ start − 60s), CONTEXT_FEED_DEGRADED (tsdb/intel/gozaddy circuit open without event context), devig ≥ BE, model space mismatch, model-only, DQ < 80%, EV_cal ≤ 0, NO_TOTAL_SIGNALS, palp/outlier (>8.5 pp edge or >12% EV)',
  },
];

const WORKER_ENDPOINTS = [
  { label: 'RSS 2.0 Master Feed', path: '/rss', description: 'All 17 domains in standard RSS 2.0 XML' },
  { label: 'OPML Subscriptions', path: '/opml', description: 'One-click import for Feedly, NetNewsWire, Reeder' },
  { label: 'Predictions JSON', path: '/api/predictions?limit=50', description: 'Live odds, second-book divergence, Kalshi venue, and native FanDuel props' },
  { label: 'Offline Replay & Calibration', path: '/api/replay?fixture=demo-mixed', description: 'Deterministic offline backtest with Brier score, calibration accuracy, and optional ESPN grading (&grade=1)' },
  { label: 'Native FanDuel SGP Pricer', path: '/api/sgp', description: 'Correlated SGP pricer checking sgmMarket eligibility and trueOdds fair decimal' },
  { label: 'Cross-Book +EV Value Bets', path: '/api/value-bets?domain=nfl', description: 'Sharp fair-value edges and palp-risk flags across books' },
  { label: 'Game Segments Board', path: '/api/segments?domain=nfl', description: 'Live 1Q, 1H, F5, First Score, and Overtime lines' },
  { label: 'Quant Desk Chat API', path: '/api/chat', description: 'POST calibrated desk with spec §4–§10 engine', isPost: true },
  { label: 'Standalone Chat UI', path: '/chat', description: 'Built-in standalone web chat interface' },
  { label: 'Sources & Circuits', path: '/sources', description: 'Live upstream source registry and status page' },
  { label: 'Health Diagnostics', path: '/api/health', description: 'Circuit breaker counters, subrequest budget (N3), and key presence (N9)' },
  { label: 'ASCII Board', path: '/ascii', description: 'Plain-text terminal odds & picks board' },
];

export function SpecHealthView({
  health,
  engines,
  loadingHealth,
  theme,
  onRefreshHealth,
  onToggleTheme,
}: SpecHealthViewProps) {
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [replayLoading, setReplayLoading] = useState(false);
  const [replayError, setReplayError] = useState<string | null>(null);
  const [replayData, setReplayData] = useState<WorkerReplayResponse | null>(null);
  const [spec, setSpec] = useState<SpecConformanceResponse | null>(null);
  const [specLoading, setSpecLoading] = useState(false);
  const [specError, setSpecError] = useState<string | null>(null);
  const [tools, setTools] = useState<McpToolMeta[]>([]);
  const [activeTool, setActiveTool] = useState<string>('dvk_devig');
  const [toolArgs, setToolArgs] = useState(DEFAULT_TOOL_ARGS);
  const [toolResult, setToolResult] = useState<string | null>(null);
  const [toolBusy, setToolBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetchMcpTools(controller.signal)
      .then(setTools)
      .catch(() => setTools([]));
    return () => controller.abort();
  }, []);

  async function runTool() {
    setToolBusy(true);
    setToolResult(null);
    try {
      const args = toolArgs.trim() ? (JSON.parse(toolArgs) as Record<string, unknown>) : {};
      const payload = await callMcpTool(activeTool, args);
      setToolResult(JSON.stringify(payload.result, null, 2));
    } catch (err) {
      setToolResult(err instanceof Error ? err.message : 'Tool call failed.');
    } finally {
      setToolBusy(false);
    }
  }

  const active = tools.find((tool) => tool.name === activeTool);

  async function runSpec(fresh = false) {
    setSpecLoading(true);
    setSpecError(null);
    try {
      setSpec(await fetchSpecConformance({ fresh }));
    } catch (err) {
      setSpecError(err instanceof Error ? err.message : 'Conformance run failed.');
    } finally {
      setSpecLoading(false);
    }
  }

  const runReplay = async (grade: boolean) => {
    if (replayLoading) return;
    setReplayLoading(true);
    setReplayError(null);
    try {
      const data = await fetchWorkerReplay({ fixture: 'demo-mixed', grade });
      setReplayData(data);
      if (!data.ok && data.error) {
        setReplayError(data.error);
      }
    } catch (err) {
      setReplayError(err instanceof Error ? err.message : 'Replay request failed');
    } finally {
      setReplayLoading(false);
    }
  };

  const handleCopy = (path: string) => {
    const url = getAbsoluteWorkerUrl(path);
    void navigator.clipboard?.writeText(url);
    setCopiedPath(path);
    window.setTimeout(() => {
      setCopiedPath((prev) => (prev === path ? null : prev));
    }, 1800);
  };

  return (
    <div className="max-w-5xl w-full mx-auto px-4 sm:px-6 py-6 space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-stone-200 dark:border-white/[0.08]">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-stone-950 dark:text-white">
            Protocol Spec &amp; System Health
          </h1>
          <p className="text-sm text-stone-600 dark:text-zinc-400 mt-1">
            Live circuit breaker diagnostics from{' '}
            <span className="font-mono text-xs text-stone-800 dark:text-zinc-200">
              {health?.engine || 'DVK Quant Engine'}
            </span>{' '}
            ({health?.runtime === 'embedded' ? 'embedded in-process' : 'remote'}) and active
            calibration rules.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleTheme}
            className="min-h-[38px] inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-stone-200 dark:border-white/15 bg-white dark:bg-[#0E131F] text-xs font-medium text-stone-800 dark:text-zinc-200 hover:bg-stone-50 dark:hover:border-white/30 transition-colors whitespace-nowrap"
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{theme === 'dark' ? 'Light theme' : 'Dark theme'}</span>
          </button>
          <button
            type="button"
            onClick={onRefreshHealth}
            disabled={loadingHealth}
            className="min-h-[38px] inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-stone-900 dark:bg-white text-white dark:text-[#06080D] text-xs font-semibold hover:bg-stone-800 dark:hover:bg-zinc-200 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingHealth ? 'animate-spin' : ''}`} />
            <span>Check health</span>
          </button>
        </div>
      </div>

      {/* Pipeline & Embedded Worker Configuration */}
      <section className="space-y-3">
        <h2 className="font-display text-lg font-bold text-stone-950 dark:text-zinc-50">
          Agent &amp; Worker Runtime Configuration
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-sm text-stone-900 dark:text-zinc-100">
                Quant Engine Core
              </span>
              <span className="font-mono text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                {health?.runtime === 'embedded' ? 'In-process' : 'Active'}
              </span>
            </div>
            <p className="text-xs text-stone-600 dark:text-zinc-400 leading-relaxed">
              In-process quantitative modeling engine mounted directly on Express with phased subrequest accounting (N3),{' '}
              <span className="font-mono tabular-nums">{health?.domains ?? 17}</span> domains,{' '}
              <span className="font-mono tabular-nums">{health?.leagues ?? 35}</span> leagues,
              Kalshi cross-venue matching, live sportsbook props, and{' '}
              <span className="font-mono">/api/replay</span>.
            </p>
            <div className="space-y-1 pt-1 border-t border-stone-200/80 dark:border-white/[0.08] text-[11px] font-mono tabular-nums text-stone-500 dark:text-zinc-400">
              {health?.warmCacheKeys != null && (
                <div>Warm cache keys: {health.warmCacheKeys}</div>
              )}
              {health?.subrequests && (
                <div>
                  Subrequests: {health.subrequests.used}/{health.subrequests.ceiling} · peak{' '}
                  {health.subrequests.peak} · reqs {health.subrequests.requests}
                  {health.subrequests.exhausted ? ' · budget exhausted' : ''}
                </div>
              )}
              {health?.keys && (
                <div>
                  Env keys active:{' '}
                  {Object.entries(health.keys)
                    .filter(([, present]) => present)
                    .map(([k]) => k)
                    .join(', ') || 'none (free-tier only)'}
                </div>
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-sm text-stone-900 dark:text-zinc-100">
                Gemini Grounding Agent
              </span>
              <span
                className={`font-mono text-xs font-semibold ${
                  engines?.gemini.configured
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-700 dark:text-amber-400'
                }`}
              >
                {engines?.gemini.configured ? 'Configured' : 'Key missing'}
              </span>
            </div>
            <p className="text-xs text-stone-600 dark:text-zinc-400 leading-relaxed">
              Model{' '}
              <span className="font-mono text-stone-800 dark:text-zinc-200">
                {engines?.gemini.model || 'gemini-4-hydrogen'}
              </span>{' '}
              with live Google Search grounding. Verifies breaking injuries, lineup scratches,
              weather shifts, sharp market moves, and live player prop context.
            </p>
          </div>

          <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-sm text-stone-900 dark:text-zinc-100">
                DeepSeek Quantitative Strategist
              </span>
              <span
                className={`font-mono text-xs font-semibold ${
                  engines?.deepseek.configured
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-700 dark:text-amber-400'
                }`}
              >
                {engines?.deepseek.configured ? 'Configured' : 'Key missing'}
              </span>
            </div>
            <p className="text-xs text-stone-600 dark:text-zinc-400 leading-relaxed">
              Model{' '}
              <span className="font-mono text-stone-800 dark:text-zinc-200">
                {engines?.deepseek.model || 'deepseek-reasoner'}
              </span>{' '}
              (fallback{' '}
              <span className="font-mono text-stone-800 dark:text-zinc-200">
                {engines?.deepseek.fallbackModel || 'deepseek-chat'}
              </span>
              ). Audits calibrated EV, correlation bounds, runner-up trade-offs, and Kelly caps.
            </p>
          </div>
        </div>

        {engines?.dataTiers && (
          <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto">
            <div className="px-4 py-2.5 border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/80 dark:bg-[#06080D]/80 text-xs font-semibold text-stone-900 dark:text-zinc-100">
              Multi-Tier Sportsbook, Prop &amp; Telemetry Data Feeds
            </div>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-stone-200 dark:border-white/[0.08] text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-zinc-400">
                  <th className="py-2 px-4 font-medium">Provider</th>
                  <th className="py-2 px-3 font-medium">Capabilities</th>
                  <th className="py-2 px-4 font-medium text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                {[
                  engines.dataTiers.propLine,
                  engines.dataTiers.oddsApi,
                  engines.dataTiers.sportsGameOdds,
                  engines.dataTiers.getOdds,
                  engines.dataTiers.realtimeSports,
                ].map((tier) => (
                  <tr key={tier.label}>
                    <td className="py-2.5 px-4 font-medium text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                      {tier.label}
                    </td>
                    <td className="py-2.5 px-3 text-stone-600 dark:text-zinc-400">{tier.role}</td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono font-semibold whitespace-nowrap ${
                        tier.configured
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {tier.configured ? 'Configured' : 'Key unset'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Live Worker Circuit Table */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-display text-lg font-bold text-stone-950 dark:text-zinc-50">
            Upstream Circuit Health (/api/health)
          </h2>
          {health && (
            <span className="text-xs font-mono tabular-nums text-stone-500 dark:text-zinc-400">
              Status: {health.status} · {health.domains} domains · {health.leagues} leagues · Checked{' '}
              {new Date(health.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
        </div>

        {health?.contextCircuitOpen && (
          <div
            role="alert"
            className="rounded-xl border border-amber-300/80 dark:border-amber-500/40 bg-amber-50/80 dark:bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200"
          >
            <span className="font-semibold">Context Feed Circuit Open: </span>
            {health.contextCircuitWarning ||
              `Degraded feeds (${(health.degradedContextFeeds || []).join(', ')}). Games lacking roster/injury context are automatically refused.`}
          </div>
        )}

        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/80 dark:bg-[#06080D]/80 text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-zinc-400">
                <th className="py-2.5 px-4 font-medium">Source</th>
                <th className="py-2.5 px-3 font-medium">Role</th>
                <th className="py-2.5 px-3 font-medium">State</th>
                <th className="py-2.5 px-3 font-medium text-right">Calls / Fails</th>
                <th className="py-2.5 px-4 font-medium text-right">Last Latency</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
              {health && health.sources.length > 0 ? (
                health.sources.map((src) => {
                  const stLower = src.state.toLowerCase();
                  const stateColor =
                    stLower === 'open' || stLower === 'failing' || stLower === 'down'
                      ? 'text-rose-700 dark:text-rose-400 font-semibold'
                      : stLower === 'healthy'
                        ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                        : 'text-stone-600 dark:text-zinc-400';

                  return (
                    <tr key={src.key}>
                      <td className="py-2.5 px-4 font-medium text-stone-900 dark:text-zinc-100">
                        {src.name}
                      </td>
                      <td className="py-2.5 px-3 text-stone-600 dark:text-zinc-400">{src.role}</td>
                      <td className={`py-2.5 px-3 font-mono ${stateColor}`}>{src.state}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-700 dark:text-zinc-300">
                        {src.calls} / {src.fails}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-stone-700 dark:text-zinc-300">
                        {src.lastLatencyMs != null ? `${src.lastLatencyMs} ms` : '—'}
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={5} className="py-6 px-4 text-center text-stone-500 dark:text-zinc-400">
                    {loadingHealth ? 'Checking worker health…' : 'No upstream health records returned.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {health?.fallbacks && Object.keys(health.fallbacks).length > 0 && (
          <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-4 space-y-2">
            <h3 className="text-[11px] font-mono font-semibold uppercase tracking-wider text-stone-500 dark:text-zinc-400">
              Active Fallback Chains
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              {Object.entries(health.fallbacks).map(([category, chain]) => (
                <div key={category} className="space-y-1">
                  <div className="font-medium capitalize text-stone-900 dark:text-zinc-100">
                    {category}
                  </div>
                  <div className="font-mono text-[11px] text-stone-600 dark:text-zinc-400">
                    {chain.join(' → ')}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Offline Replay & Calibration Harness (/api/replay) */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold text-stone-950 dark:text-zinc-50">
              Offline Replay &amp; Calibration Harness (/api/replay)
            </h2>
            <p className="text-xs text-stone-600 dark:text-zinc-400 mt-0.5">
              Run <span className="font-mono">baseEventPrediction</span> deterministically on bundled
              fixtures to audit Brier score, calibration accuracy, band calibration, and home bias.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={replayLoading}
              onClick={() => void runReplay(false)}
              className="min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-stone-900 dark:bg-[#B8FF01] text-white dark:text-[#06080D] text-xs font-bold hover:bg-stone-800 dark:hover:bg-[#C8FF33] disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{replayLoading ? 'Running…' : 'Run Offline Replay'}</span>
            </button>
            <button
              type="button"
              disabled={replayLoading}
              onClick={() => void runReplay(true)}
              className="min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-stone-200 dark:border-white/15 bg-white dark:bg-[#0E131F] text-xs font-medium text-stone-800 dark:text-zinc-200 hover:bg-stone-50 dark:hover:border-white/30 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <span>Run + Live ESPN Grade</span>
            </button>
          </div>
        </div>

        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-stone-50/70 dark:bg-[#0E131F] p-4 text-xs text-stone-700 dark:text-zinc-300 space-y-1.5">
          <div className="font-semibold text-stone-900 dark:text-zinc-100">
            Base Model Calibration Audit — Margin Compression Toward Zero Fix
          </div>
          <p className="leading-relaxed">
            Audit note: the prior base model averaged linear signal probabilities and computed raw
            point margins purely from unanchored rating gaps, exhibiting systematic{' '}
            <span className="font-medium text-stone-900 dark:text-zinc-100">
              margin compression toward zero
            </span>{' '}
            that caused heavy underdogs to flag as massive phantom +EV plays and left raw win
            probabilities 10–25+ pp off de-vigged consensus. Base weights are now pooled in
            log-odds space anchored to the market prior (0.62 weight) with spread projections
            anchored to market-implied strength plus bounded non-market residuals (±0.45σ), so
            post-hoc shrinkage (λ) refines a calibrated base model rather than masking systematic
            overconfidence.
          </p>
        </div>

        {replayError && (
          <p className="text-xs text-rose-700 dark:text-rose-400">{replayError}</p>
        )}

        {replayData?.ok && replayData.metrics && (
          <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-hidden space-y-3 p-4">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
              <div>
                <div className="text-stone-500 dark:text-zinc-400">Events / Graded</div>
                <div className="font-mono tabular-nums text-sm font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                  {replayData.metrics.n} / {replayData.metrics.graded}
                </div>
              </div>
              <div>
                <div className="text-stone-500 dark:text-zinc-400">Calibration Accuracy</div>
                <div className="font-mono tabular-nums text-sm font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
                  {replayData.metrics.hitRate != null
                    ? `${(replayData.metrics.hitRate * 100).toFixed(1)}%`
                    : '—'}
                </div>
              </div>
              <div>
                <div className="text-stone-500 dark:text-zinc-400">Brier Score</div>
                <div className="font-mono tabular-nums text-sm font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                  {replayData.metrics.brier != null ? replayData.metrics.brier.toFixed(4) : '—'}
                </div>
              </div>
              <div>
                <div className="text-stone-500 dark:text-zinc-400">Home Pred / Actual</div>
                <div className="font-mono tabular-nums text-sm font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                  {replayData.metrics.meanProbHome != null
                    ? `${(replayData.metrics.meanProbHome * 100).toFixed(1)}%`
                    : '—'}{' '}
                  /{' '}
                  {replayData.metrics.homeRate != null
                    ? `${(replayData.metrics.homeRate * 100).toFixed(1)}%`
                    : '—'}
                </div>
              </div>
              <div>
                <div className="text-stone-500 dark:text-zinc-400">Mode</div>
                <div className="font-mono text-sm font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                  {replayData.dryRun ? 'Offline' : 'ESPN Graded'}
                </div>
              </div>
            </div>

            {replayData.rows && replayData.rows.length > 0 && (
              <div className="overflow-x-auto border-t border-stone-200 dark:border-white/[0.08] pt-2">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-stone-200 dark:border-white/[0.08] text-stone-500 dark:text-zinc-400">
                      <th className="py-1.5 pr-3 font-medium">Event</th>
                      <th className="py-1.5 px-2 font-medium">Pick</th>
                      <th className="py-1.5 px-2 font-medium text-right">Prob</th>
                      <th className="py-1.5 px-2 font-medium text-right">Conf</th>
                      <th className="py-1.5 px-2 font-medium text-right">Brier</th>
                      <th className="py-1.5 pl-2 font-medium text-right">Result</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                    {replayData.rows.map((r, idx) => (
                      <tr key={idx}>
                        <td className="py-1.5 pr-3 text-stone-900 dark:text-zinc-100 font-medium">
                          {r.event}
                        </td>
                        <td className="py-1.5 px-2 font-mono text-stone-700 dark:text-zinc-300">
                          {r.pick}
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono tabular-nums text-stone-700 dark:text-zinc-300">
                          {(r.prob * 100).toFixed(1)}%
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono tabular-nums text-stone-700 dark:text-zinc-300">
                          {r.confidence} ({r.band})
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono tabular-nums text-stone-700 dark:text-zinc-300">
                          {r.brier != null ? r.brier.toFixed(4) : '—'}
                        </td>
                        <td className="py-1.5 pl-2 text-right font-mono">
                          {r.hit === true ? (
                            <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                              HIT
                            </span>
                          ) : r.hit === false ? (
                            <span className="text-rose-700 dark:text-rose-400 font-semibold">
                              MISS
                            </span>
                          ) : (
                            <span className="text-stone-400 dark:text-zinc-500">ungraded</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Embedded Worker Endpoints & Feeds */}
      <section className="space-y-3">
        <h2 className="font-display text-lg font-bold text-stone-950 dark:text-zinc-50">
          Embedded Worker Endpoints &amp; Feeds
        </h2>
        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] divide-y divide-stone-200/80 dark:divide-white/[0.08]">
          {WORKER_ENDPOINTS.map((ep) => {
            const fullUrl = getAbsoluteWorkerUrl(ep.path);
            const copied = copiedPath === ep.path;
            return (
              <div
                key={ep.path}
                className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-stone-900 dark:text-zinc-100">
                      {ep.label}
                    </span>
                    <span className="font-mono text-[11px] text-stone-500 dark:text-zinc-400">
                      {ep.isPost ? 'POST' : 'GET'} {ep.path}
                    </span>
                  </div>
                  <p className="text-stone-500 dark:text-zinc-400 mt-0.5">{ep.description}</p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleCopy(ep.path)}
                    className="min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-stone-200 dark:border-white/15 bg-white dark:bg-[#06080D] text-stone-700 dark:text-zinc-300 hover:bg-stone-50 dark:hover:border-white/30 transition-colors"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy URL</span>
                      </>
                    )}
                  </button>
                  {!ep.isPost && (
                    <a
                      href={fullUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-stone-200 dark:border-white/15 bg-white dark:bg-[#06080D] text-stone-700 dark:text-zinc-300 hover:bg-stone-50 dark:hover:border-white/30 transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Open</span>
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Spec Kernel Conformance & Provenance */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-lg font-bold text-stone-950 dark:text-zinc-50">
            Spec Kernel Conformance &amp; Rule Provenance
          </h2>
          <button
            type="button"
            onClick={() => void runSpec(true)}
            disabled={specLoading}
            className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-stone-200 dark:border-white/15 bg-white dark:bg-[#0E131F] text-stone-700 dark:text-zinc-300 hover:bg-stone-50 dark:hover:border-white/30 transition-colors disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{specLoading ? 'Running…' : spec ? 'Re-run' : 'Run conformance'}</span>
          </button>
        </div>
        <p className="text-xs text-stone-600 dark:text-zinc-400">
          Every rule in <code className="font-mono">src/lib/spec</code> carries a source locator and a parity verdict.
          Golden and fixture-derived vectors must all pass; a faithful copy of an upstream bug is caught by a property vector.
        </p>

        {specError && <p className="text-xs text-red-600 dark:text-red-400">{specError}</p>}

        {spec && (
          <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums">
              <span
                className={`font-semibold uppercase ${
                  spec.ok
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-rose-700 dark:text-rose-400'
                }`}
              >
                {spec.ok ? 'Pass' : 'Fail'}
              </span>
              <span aria-hidden="true" className="text-stone-300 dark:text-zinc-700">·</span>
              <span className="text-stone-600 dark:text-zinc-400">
                {spec.core.passed}/{spec.core.vectors} golden · {spec.fixture.passed}/{spec.fixture.vectors} fixture-derived ·{' '}
                {spec.core.divergences} divergence · run {new Date(spec.runAt).toLocaleTimeString()}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono tabular-nums">
              {PARITY_CHIPS.map((chip, idx) => (
                <span key={chip.key} className="inline-flex items-center gap-2">
                  {idx > 0 && <span aria-hidden="true" className="text-stone-300 dark:text-zinc-700">·</span>}
                  <span className={chip.tone}>
                    {chip.label} {spec.provenance.byParity[chip.key] ?? 0}
                  </span>
                </span>
              ))}
              <span aria-hidden="true" className="text-stone-300 dark:text-zinc-700">·</span>
              <span className="text-stone-500 dark:text-zinc-500">
                {spec.provenance.count} rules sourced
              </span>
            </div>

            {spec.provenance.missing.length > 0 && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                Unsourced: {spec.provenance.missing.join(', ')}
              </p>
            )}

            {spec.failures.length > 0 && (
              <ul className="space-y-1">
                {spec.failures.map((failure) => (
                  <li key={failure.id} className="text-xs text-red-600 dark:text-red-400 font-mono">
                    {failure.id} · {failure.rule}
                    {failure.note ? ` — ${failure.note}` : ''}
                  </li>
                ))}
              </ul>
            )}

            {spec.parity.some((entry) => entry.status !== 'pass') && (
              <p className="text-xs text-stone-500 dark:text-zinc-500">
                Parity notes: {spec.parity.filter((entry) => entry.status !== 'pass').map((entry) => `${entry.rule} (${entry.status})`).join(', ')}
              </p>
            )}
          </div>
        )}
      </section>

      {/* Agent Surface (MCP) */}
      {tools.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-stone-950 dark:text-zinc-50">Agent Surface (MCP)</h2>
          <p className="text-xs text-stone-600 dark:text-zinc-400">
            The same kernel, reachable by an assistant over stdio (<code className="font-mono">npx tsx scripts/mcp.ts</code>).
            Tools marked <span className="font-semibold text-amber-700 dark:text-amber-400">spends</span> bill a metered source and
            refuse until the quoting estimate is confirmed.
          </p>
          <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] divide-y divide-stone-200/80 dark:divide-white/[0.08]">
            {tools.map((tool) => (
              <div key={tool.name} className="p-3 flex flex-wrap items-start gap-2">
                <code className="font-mono text-xs text-stone-900 dark:text-zinc-100">{tool.name}</code>
                <span aria-hidden="true" className="text-stone-300 dark:text-zinc-700 text-xs">·</span>
                <span
                  className={`font-mono text-[11px] font-medium ${
                    tool.spends
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-stone-500 dark:text-zinc-400'
                  }`}
                >
                  {tool.spends ? 'metered' : 'free'}
                </span>
                <p className="w-full text-xs text-stone-600 dark:text-zinc-400">{tool.description}</p>
              </div>
            ))}
          </div>
          <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-4 space-y-2.5">
            <div className="flex flex-wrap gap-2">
              <select
                value={activeTool}
                onChange={(event) => setActiveTool(event.target.value)}
                className="text-xs px-2.5 py-1.5 rounded-lg border border-stone-200 dark:border-white/[0.12] bg-white dark:bg-[#06080D] font-mono text-stone-900 dark:text-zinc-100"
              >
                {tools.map((tool) => (
                  <option key={tool.name} value={tool.name}>
                    {tool.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void runTool()}
                disabled={toolBusy}
                className="min-h-[32px] inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border border-stone-200 dark:border-white/15 bg-white dark:bg-[#06080D] text-xs font-medium text-stone-800 dark:text-zinc-200 hover:bg-stone-50 dark:hover:border-white/30 disabled:opacity-50 transition-colors"
              >
                <Play className="w-3 h-3" />
                {toolBusy ? 'Calling…' : 'Call'}
              </button>
              {active?.spends && (
                <span className="text-xs text-amber-700 dark:text-amber-400 self-center">this call can spend</span>
              )}
            </div>
            <textarea
              value={toolArgs}
              onChange={(event) => setToolArgs(event.target.value)}
              spellCheck={false}
              rows={4}
              className="w-full font-mono text-xs p-2.5 rounded-xl border border-stone-200 dark:border-white/[0.12] bg-stone-50/60 dark:bg-[#06080D] text-stone-900 dark:text-[#F4F6FA]"
            />
            {toolResult && (
              <pre className="text-xs font-mono whitespace-pre-wrap break-words rounded-xl border border-stone-200/80 dark:border-white/[0.08] bg-stone-50 dark:bg-[#06080D] p-3 max-h-64 overflow-auto">
                {toolResult}
              </pre>
            )}
          </div>
        </section>
      )}

      {/* Active Spec Guardrails Table */}
      <section className="space-y-3">
        <h2 className="font-display text-lg font-bold text-stone-950 dark:text-zinc-50">
          Active Calibration &amp; Refusal Parameters (predictions_spec.txt)
        </h2>
        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/80 dark:bg-[#06080D]/80 text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-zinc-400">
                <th className="py-2.5 px-4 font-medium whitespace-nowrap">Section</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Parameter</th>
                <th className="py-2.5 px-4 font-medium">Enforced Rule</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
              {SPEC_RULES.map((row) => (
                <tr key={row.section}>
                  <td className="py-2.5 px-4 font-mono text-stone-800 dark:text-zinc-200 whitespace-nowrap">
                    {row.section}
                  </td>
                  <td className="py-2.5 px-3 font-medium text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                    {row.parameter}
                  </td>
                  <td className="py-2.5 px-4 text-stone-600 dark:text-zinc-400">{row.rule}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
