import { AlertTriangle, ArrowUpRight, Lock, MessageSquare, RefreshCw, Search, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { isPregameCutoffExpired } from '../../lib/marketIsolation';
import { fetchAuditedSlate } from '../../services/dvkApi';
import type { AuditedEventRow, AuditedSlateResponse, CalibratedAudit } from '../../types/dvk';

const SLATE_DOMAINS = [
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
  { key: 'markets', label: 'Markets' },
];

type StatusFilter = 'all' | 'qualifies' | 'lean' | 'pass';

function fmtPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${(v * 100).toFixed(1)}%`;
}

function fmtSignedPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const n = v * 100;
  return `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;
}

function statusMeta(
  audit: CalibratedAudit,
  isExpiredNow = false
): { label: string; className: string } {
  if (isExpiredNow || audit.isExpiredOrLive || audit.refusalGates.includes('LIVE_OR_EXPIRED')) {
    return { label: 'Live / Expired', className: 'text-stone-500 dark:text-zinc-400 font-semibold' };
  }
  if (audit.refusalGates.includes('SIGN_MISMATCH')) {
    return { label: 'Sign Mismatch', className: 'text-rose-700 dark:text-rose-400 font-semibold' };
  }
  if (audit.refusalGates.includes('DEVIG_INVARIANT_VIOLATION')) {
    return { label: 'Feed Rejected', className: 'text-rose-700 dark:text-rose-400 font-semibold' };
  }
  if (audit.refusalGates.includes('MODEL_SPACE_MISMATCH')) {
    return { label: 'Space Mismatch', className: 'text-rose-700 dark:text-rose-400 font-semibold' };
  }
  switch (audit.auditedStatus) {
    case 'qualifies':
      return { label: 'Qualifies', className: 'text-emerald-700 dark:text-emerald-400 font-semibold' };
    case 'lean':
      return { label: 'Lean', className: 'text-amber-700 dark:text-amber-400 font-semibold' };
    case 'model_only':
      return { label: 'Model-only', className: 'text-stone-500 dark:text-zinc-400' };
    case 'suppressed':
      return { label: 'Conflict', className: 'text-rose-700 dark:text-rose-400 font-semibold' };
    default:
      return { label: 'Pass', className: 'text-rose-700 dark:text-rose-400' };
  }
}

interface AuditedSlateViewProps {
  bankroll: number | null;
  onAskAboutEvent: (row: AuditedEventRow) => void;
  onInspectEvent: (eventId: string) => void;
  onUnlockRelease?: (releaseId: string, convictionIndex: number, title?: string) => void;
  refreshNonce?: number;
}

function getTierBadgeStyle(tier: 'clubhouse' | 'sharp' | 'apex'): string {
  if (tier === 'apex') return 'border-[#FFB800]/50 bg-[#FFB800]/15 text-[#FFB800]';
  if (tier === 'sharp') return 'border-[#B8FF01]/50 bg-[#B8FF01]/15 text-[#B8FF01]';
  return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
}

export function AuditedSlateView({
  bankroll,
  onAskAboutEvent,
  onInspectEvent,
  onUnlockRelease,
  refreshNonce = 0,
}: AuditedSlateViewProps) {
  const [domain, setDomain] = useState('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<AuditedSlateResponse | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const isRowExpired = useCallback(
    (row: AuditedEventRow): boolean =>
      Boolean(
        row.audit.isExpiredOrLive ||
          row.audit.refusalGates.includes('LIVE_OR_EXPIRED') ||
          isPregameCutoffExpired({
            startTs: row.item.startTs,
            start: row.item.start,
            statusState: row.item.status?.state,
            domain: row.item.domain,
            nowMs,
          })
      ),
    [nowMs]
  );

  const loadSlate = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAuditedSlate({ domain, bankroll });
      if (!res.ok) {
        setError(res.error || 'Failed to load audited slate.');
      } else {
        setData(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach audited slate endpoint.');
    } finally {
      setLoading(false);
    }
  }, [domain, bankroll]);

  useEffect(() => {
    void loadSlate();
  }, [loadSlate, refreshNonce]);

  const liveQualifyingCount = useMemo(() => {
    const rows = data?.rows || [];
    return rows.filter(
      (row) =>
        row.audit.auditedStatus === 'qualifies' &&
        row.audit.refusalGates.length === 0 &&
        !isRowExpired(row)
    ).length;
  }, [data, isRowExpired]);

  const filteredRows = useMemo(() => {
    const rows = data?.rows || [];
    const q = search.trim().toLowerCase();
    return rows.filter((row) => {
      const expired = isRowExpired(row);
      const effectiveStatus = expired ? 'pass' : row.audit.auditedStatus;
      if (statusFilter === 'qualifies' && (effectiveStatus !== 'qualifies' || row.audit.refusalGates.length > 0)) {
        return false;
      }
      if (statusFilter === 'lean' && effectiveStatus !== 'lean') return false;
      if (
        statusFilter === 'pass' &&
        effectiveStatus !== 'pass' &&
        effectiveStatus !== 'model_only' &&
        effectiveStatus !== 'suppressed'
      ) {
        return false;
      }
      if (q) {
        const hay = `${row.audit.eventName} ${row.audit.leagueName} ${row.audit.pickLabel} ${row.audit.marketProviderLabel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, statusFilter, search, isRowExpired]);

  return (
    <div className="max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-6 space-y-5">
      {/* Header & Summary */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-stone-200 dark:border-zinc-800">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-stone-950 dark:text-zinc-50">
            Calibrated Live Edges
          </h1>
          <p className="text-xs sm:text-sm text-stone-600 dark:text-zinc-400 mt-1">
            Live odds screened through Shin/Power de-vigging, push-adjusted break-even &amp; EV,
            market shrinkage, non-market signal agreement, 60s start-time cutoff, and fractional Kelly caps.
          </p>
        </div>

        <div className="flex items-center gap-3 text-xs font-mono tabular-nums text-stone-500 dark:text-zinc-400">
          {data && (
            <>
              <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                {liveQualifyingCount} qualifying
              </span>
              <span aria-hidden="true">·</span>
              <span>{data.totalFetched} evaluated</span>
              <span aria-hidden="true">·</span>
              <span>
                Quote{' '}
                {new Date(data.quoteTimestamp).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            </>
          )}
          <button
            type="button"
            onClick={() => void loadSlate()}
            disabled={loading}
            className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-stone-800 dark:text-zinc-200 font-sans font-medium hover:bg-stone-50 dark:hover:bg-zinc-800 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Reload</span>
          </button>
        </div>
      </div>

      {/* Upstream Context, Grounding 402 & Market Circuit Alerts */}
      {(data?.health?.contextCircuitOpen ||
        data?.health?.groundingDegraded ||
        data?.health?.fanduelCircuitOpen ||
        data?.health?.espnCircuitOpen ||
        Boolean(data?.health?.marketCircuitWarning)) && (
        <div
          role="alert"
          className="rounded-xl border border-amber-300/80 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 p-3.5 text-xs text-amber-900 dark:text-amber-200 space-y-1"
        >
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Upstream Feed Circuit Active — Degraded-Mode Protection Engaged</span>
          </div>
          {data?.health?.groundingDegraded && (
            <p>
              {data.health.groundingAlert ||
                'Live web grounding degraded (HTTP 402 billing/credit depletion). Operating on free ESPN/RSS context feeds until credits are restored.'}
            </p>
          )}
          {data?.health?.contextCircuitOpen && (
            <p>
              {data.health.contextCircuitWarning ||
                `Context feeds degraded (${(data.health.degradedContextFeeds || []).join(', ') || 'tsdb/intel/gozaddy'}). Events without corroborated roster/injury context are blocked from qualifying.`}
            </p>
          )}
          {data?.health?.marketCircuitWarning && <p>{data.health.marketCircuitWarning}</p>}
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Slate domains"
          className="flex items-center gap-1 overflow-x-auto no-scrollbar"
        >
          {SLATE_DOMAINS.map((d) => {
            const active = domain === d.key;
            return (
              <button
                key={d.key}
                role="tab"
                aria-selected={active}
                type="button"
                onClick={() => setDomain(d.key)}
                className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-stone-900 dark:bg-zinc-100 text-white dark:text-zinc-950'
                    : 'bg-stone-100 dark:bg-zinc-900 text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-100'
                }`}
              >
                {d.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center p-0.5 rounded-lg bg-stone-100 dark:bg-zinc-900 border border-stone-200 dark:border-zinc-800">
            {(
              [
                { key: 'all', label: 'All' },
                { key: 'qualifies', label: 'Qualifies' },
                { key: 'lean', label: 'Lean' },
                { key: 'pass', label: 'Pass / Refused' },
              ] as Array<{ key: StatusFilter; label: string }>
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setStatusFilter(opt.key)}
                className={`min-h-[32px] px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  statusFilter === opt.key
                    ? 'bg-white dark:bg-zinc-800 text-stone-950 dark:text-zinc-50 shadow-xs'
                    : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter matchup or pick…"
              aria-label="Filter calibrated slate"
              className="min-h-[36px] pl-8 pr-3 rounded-lg bg-white dark:bg-zinc-900 border border-stone-200 dark:border-zinc-800 text-xs text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 focus:outline-none focus:border-emerald-600"
            />
          </div>
        </div>
      </div>

      {/* Top Qualifying Edges Spotlight */}
      {!loading && !error && statusFilter !== 'pass' && (() => {
        const topActionable = filteredRows
          .filter(
            (r) =>
              !isRowExpired(r) &&
              r.audit.auditedStatus === 'qualifies' &&
              r.audit.refusalGates.length === 0 &&
              (r.audit.calibratedEv ?? 0) > 0
          )
          .slice(0, 3);
        if (topActionable.length === 0) return null;
        return (
          <section aria-label="Top qualifying edges" className="space-y-2.5">
            <div className="flex items-baseline justify-between">
              <h2 className="font-display text-sm font-bold text-stone-900 dark:text-zinc-100">
                Top Qualifying Edges
              </h2>
              <span className="text-xs font-mono tabular-nums text-stone-500 dark:text-zinc-400">
                Ranked by risk-adjusted EV
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
              {topActionable.map((row) => {
                const a = row.audit;
                const conv = row.item.convictionIndex ?? a.confidence ?? 70;
                const tier =
                  row.item.requiredTier ??
                  a.requiredTier ??
                  (conv >= 90 ? 'apex' : conv >= 80 ? 'sharp' : 'clubhouse');
                const isLocked = a.locked === true || row.item.locked === true;
                return (
                  <div
                    key={`top-${a.eventId}`}
                    className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-4 flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs text-stone-500 dark:text-zinc-400">
                        <span className="truncate">
                          {a.leagueName} · {a.marketProviderLabel}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded border font-mono text-[10px] tabular-nums font-semibold uppercase shrink-0 ${getTierBadgeStyle(tier)}`}
                        >
                          Conviction {conv} · {tier}
                        </span>
                      </div>
                      <div className="font-display text-base font-bold text-stone-950 dark:text-zinc-50 leading-snug">
                        {isLocked ? 'Paywall Protected Intelligence Report' : a.pickLabel}{' '}
                        {!isLocked && (
                          <span className="font-mono text-sm font-semibold text-stone-600 dark:text-zinc-300">
                            ({a.americanOdds || '—'})
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-stone-600 dark:text-zinc-400 truncate">
                        {a.eventName}
                      </div>
                      {isLocked && row.item.teaserHook && (
                        <p className="text-[11px] text-zinc-400 leading-relaxed">
                          {row.item.teaserHook}
                        </p>
                      )}
                    </div>

                    <div className="space-y-2 pt-2.5 border-t border-stone-200/80 dark:border-zinc-800/80">
                      <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                        <span className="text-stone-600 dark:text-zinc-400">
                          {isLocked
                            ? 'Target line & sizing protected'
                            : `Calib ${fmtPct(a.calibratedProb)}${a.breakEvenProb != null ? ` vs BE ${fmtPct(a.breakEvenProb)}` : ''}`}
                        </span>
                        <span className="font-semibold text-stone-900 dark:text-zinc-100">
                          {isLocked
                            ? '—'
                            : `${a.calibratedStakeUnits.toFixed(2)}u${a.calibratedStakeDollars != null ? ` ($${a.calibratedStakeDollars.toFixed(0)})` : ''}`}
                        </span>
                      </div>
                      {!isLocked && row.item.whyReport?.matchupSynthesis?.[0] ? (
                        <p className="text-[11px] text-emerald-700 dark:text-emerald-300 line-clamp-2 leading-relaxed">
                          <Sparkles className="w-3 h-3 inline mr-1" />
                          {row.item.whyReport.matchupSynthesis[0]}
                        </p>
                      ) : !isLocked && a.evidenceDrivers && a.evidenceDrivers[0] ? (
                        <p className="text-[11px] text-stone-600 dark:text-zinc-400 line-clamp-2 leading-relaxed">
                          {a.evidenceDrivers[0]}
                        </p>
                      ) : null}
                      <div className="flex items-center gap-2 pt-1">
                        {isLocked && onUnlockRelease ? (
                          <button
                            type="button"
                            onClick={() => onUnlockRelease(a.eventId, conv, a.eventName)}
                            className="flex-1 min-h-[34px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#B8FF01] hover:bg-[#c8ff33] text-[#06080D] text-xs font-bold transition-colors"
                          >
                            <Lock className="w-3.5 h-3.5" />
                            <span>Unlock &ldquo;The Why&rdquo;</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onAskAboutEvent(row)}
                            className="flex-1 min-h-[34px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 dark:bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-800 dark:hover:bg-emerald-500 transition-colors"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            <span>Full Desk Audit</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onInspectEvent(a.eventId)}
                          aria-label={`Inspect ${a.eventName}`}
                          className="min-h-[34px] px-2.5 py-1.5 rounded-lg border border-stone-200 dark:border-zinc-800 text-xs font-medium text-stone-700 dark:text-zinc-300 hover:bg-stone-50 dark:hover:bg-zinc-900 transition-colors"
                        >
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })()}

      {/* Table States */}
      {loading ? (
        <div className="rounded-xl border border-stone-200 dark:border-zinc-800 divide-y divide-stone-200 dark:divide-zinc-800 bg-white dark:bg-zinc-950">
          {Array.from({ length: 8 }).map((_, idx) => (
            <div key={idx} className="px-4 py-3.5 flex items-center justify-between gap-4 animate-pulse">
              <div className="h-4 w-56 rounded bg-stone-200 dark:bg-zinc-800" />
              <div className="h-4 w-28 rounded bg-stone-100 dark:bg-zinc-900" />
              <div className="h-4 w-24 rounded bg-stone-100 dark:bg-zinc-900" />
              <div className="h-4 w-20 rounded bg-stone-200 dark:bg-zinc-800" />
            </div>
          ))}
        </div>
      ) : error ? (
        <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/30 p-8 text-center space-y-3">
          <p className="text-sm text-rose-900 dark:text-rose-200">{error}</p>
          <button
            type="button"
            onClick={() => void loadSlate()}
            className="min-h-[38px] px-4 py-2 rounded-lg bg-stone-900 dark:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-semibold"
          >
            Try again
          </button>
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-10 text-center space-y-2">
          <p className="font-display text-base font-semibold text-stone-900 dark:text-zinc-100">
            No matching events in this filter
          </p>
          <p className="text-xs text-stone-500 dark:text-zinc-400">
            Try switching to &ldquo;All&rdquo; statuses or another sport domain.
          </p>
        </div>
      ) : (
        <div className="rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-stone-200 dark:border-zinc-800 bg-stone-50/80 dark:bg-zinc-900/60 text-stone-500 dark:text-zinc-400">
                <th className="py-2.5 px-4 font-medium whitespace-nowrap">Event / Book</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Pick &amp; Price</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Model → Calib.</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">De-Vig Implied</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Calib. EV</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Signal / DQ</th>
                <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Kelly Cap</th>
                <th className="py-2.5 px-3 font-medium whitespace-nowrap">Audit Gate</th>
                <th className="py-2.5 px-4 font-medium text-right whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200/80 dark:divide-zinc-800/80">
              {filteredRows.slice(0, 80).map((row) => {
                const a = row.audit;
                const expiredNow = isRowExpired(row);
                const st = statusMeta(a, expiredNow);
                const devigRejected =
                  a.refusalGates.includes('DEVIG_INVARIANT_VIOLATION') ||
                  a.refusalGates.includes('MODEL_SPACE_MISMATCH') ||
                  a.refusalGates.includes('SIGN_MISMATCH');
                const lowDq = a.dataQuality < 0.8;
                const dqTooltip = a.dataQualityDiagnostics?.missingFeatures?.length
                  ? `Missing for ≥80% DQ: ${a.dataQualityDiagnostics.missingFeatures.join(', ')}`
                  : 'Meets ≥80% actionable data quality floor';
                const rowConviction = row.item.convictionIndex ?? a.confidence ?? 70;
                const rowTier =
                  row.item.requiredTier ??
                  a.requiredTier ??
                  (rowConviction >= 90 ? 'apex' : rowConviction >= 80 ? 'sharp' : 'clubhouse');
                const isRowLocked = a.locked === true || row.item.locked === true;
                return (
                  <tr
                    key={a.eventId}
                    className="hover:bg-stone-50/70 dark:hover:bg-zinc-900/40 transition-colors"
                  >
                    <td className="py-3 px-4 max-w-[260px]">
                      <div className="font-medium text-stone-900 dark:text-zinc-100 truncate">
                        {a.eventName}
                      </div>
                      <div className="text-[11px] text-stone-500 dark:text-zinc-400 mt-0.5 truncate flex items-center gap-1.5">
                        <span>{a.leagueName} · {a.marketProviderLabel}</span>
                        <span
                          className={`px-1.5 py-0.2 rounded border font-mono text-[10px] tabular-nums uppercase ${getTierBadgeStyle(rowTier)}`}
                        >
                          {rowConviction} {rowTier}
                        </span>
                      </div>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      {isRowLocked ? (
                        <>
                          <div className="font-semibold text-amber-600 dark:text-[#B8FF01] inline-flex items-center gap-1">
                            <Lock className="w-3 h-3" />
                            <span>Paywall Protected</span>
                          </div>
                          <div className="font-mono tabular-nums text-[11px] text-stone-500 dark:text-zinc-400">
                            {row.item.sourceCatalystTags?.slice(0, 2).join(' · ') || 'Intelligence Report'}
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="font-semibold text-stone-900 dark:text-zinc-100">
                            {a.pickLabel}
                          </div>
                          <div className="font-mono tabular-nums text-[11px] text-stone-500 dark:text-zinc-400">
                            {a.americanOdds || 'No line'} · {a.market}
                          </div>
                        </>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap text-stone-800 dark:text-zinc-200">
                      {isRowLocked ? (
                        <span className="text-zinc-500">—</span>
                      ) : (
                        <>
                          <div>
                            {fmtPct(a.rawProb)} → {fmtPct(a.calibratedProb)}
                          </div>
                          {a.temperatureCalibratedProb != null && (
                            <div className="text-[10px] text-stone-400 dark:text-zinc-500">
                              T-cal {fmtPct(a.temperatureCalibratedProb)}
                            </div>
                          )}
                        </>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap text-stone-700 dark:text-zinc-300">
                      {isRowLocked ? (
                        <span className="text-zinc-500">—</span>
                      ) : devigRejected ? (
                        <div className="text-rose-700 dark:text-rose-400 font-semibold">Rejected</div>
                      ) : (
                        <div>{fmtPct(a.deviggedImpliedProb)}</div>
                      )}
                      {!isRowLocked && a.breakEvenProb != null && (
                        <div className="text-[10px] text-stone-400 dark:text-zinc-500">
                          BE {fmtPct(a.breakEvenProb)}
                          {a.devigMethod ? ` · ${a.devigMethod}` : ''}
                        </div>
                      )}
                    </td>
                    <td
                      className={`py-3 px-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                        isRowLocked || devigRejected || a.calibratedEv == null
                          ? 'text-stone-400 dark:text-zinc-500'
                          : a.calibratedEv > 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                      }`}
                    >
                      {isRowLocked || devigRejected ? '—' : fmtSignedPct(a.calibratedEv)}
                    </td>
                    <td
                      className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap text-stone-700 dark:text-zinc-300"
                      title={dqTooltip}
                    >
                      <span>
                        {rowConviction} ({a.band}) ·{' '}
                      </span>
                      <span className={lowDq ? 'text-amber-700 dark:text-amber-400 font-semibold' : ''}>
                        {Math.round(a.dataQuality * 100)}%
                      </span>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap text-stone-900 dark:text-zinc-100">
                      {isRowLocked
                        ? '—'
                        : `${expiredNow ? '0.00u' : `${a.calibratedStakeUnits.toFixed(2)}u`}${
                            !expiredNow && a.calibratedStakeDollars != null
                              ? ` ($${a.calibratedStakeDollars.toFixed(0)})`
                              : ''
                          }`}
                    </td>
                    <td className="py-3 px-3 max-w-[230px]">
                      <div className={st.className}>{st.label}</div>
                      {isRowLocked ? (
                        <div className="text-[11px] text-zinc-400 truncate mt-0.5" title={row.item.teaserHook || undefined}>
                          {row.item.teaserHook || 'Unlock to view target side, sizing, and Why synthesis.'}
                        </div>
                      ) : expiredNow ? (
                        <div className="text-[11px] text-stone-500 dark:text-zinc-400 truncate mt-0.5">
                          Pre-game cutoff passed (now ≥ start − 60s)
                        </div>
                      ) : row.item.whyReport?.matchupSynthesis?.[0] ? (
                        <div
                          className="text-[11px] text-emerald-700 dark:text-emerald-300 truncate mt-0.5"
                          title={row.item.whyReport.matchupSynthesis.join(' ')}
                        >
                          The Why: {row.item.whyReport.matchupSynthesis[0]}
                        </div>
                      ) : a.auditedStatus === 'qualifies' && a.evidenceDrivers?.[0] ? (
                        <div
                          className="text-[11px] text-stone-600 dark:text-zinc-400 truncate mt-0.5"
                          title={a.evidenceDrivers.join(' · ')}
                        >
                          {a.evidenceDrivers[0]}
                        </div>
                      ) : a.refusalReasons[0] ? (
                        <div
                          className="text-[11px] text-stone-500 dark:text-zinc-400 truncate mt-0.5"
                          title={a.refusalReasons.join(' ')}
                        >
                          {a.refusalReasons[0]}
                        </div>
                      ) : null}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        {isRowLocked && onUnlockRelease ? (
                          <button
                            type="button"
                            onClick={() => onUnlockRelease(a.eventId, rowConviction, a.eventName)}
                            className="min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#B8FF01] hover:bg-[#c8ff33] text-[#06080D] text-[11px] font-bold transition-colors"
                          >
                            <Lock className="w-3 h-3" />
                            <span>Unlock &ldquo;The Why&rdquo;</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onAskAboutEvent(row)}
                            className="min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-700 dark:bg-emerald-600 text-white text-[11px] font-semibold hover:bg-emerald-800 dark:hover:bg-emerald-500 transition-colors"
                          >
                            <MessageSquare className="w-3 h-3" />
                            <span>Ask DVK</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onInspectEvent(a.eventId)}
                          aria-label={`Inspect ${a.eventName}`}
                          className="min-h-[32px] inline-flex items-center justify-center px-2 py-1 rounded-md border border-stone-200 dark:border-zinc-800 text-stone-600 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors"
                        >
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
