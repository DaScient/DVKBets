import { ArrowUpRight, MessageSquare, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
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

function statusMeta(status: CalibratedAudit['auditedStatus']): { label: string; className: string } {
  switch (status) {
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
}

export function AuditedSlateView({
  bankroll,
  onAskAboutEvent,
  onInspectEvent,
}: AuditedSlateViewProps) {
  const [domain, setDomain] = useState('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<AuditedSlateResponse | null>(null);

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
  }, [loadSlate]);

  const filteredRows = useMemo(() => {
    const rows = data?.rows || [];
    const q = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (statusFilter === 'qualifies' && row.audit.auditedStatus !== 'qualifies') return false;
      if (statusFilter === 'lean' && row.audit.auditedStatus !== 'lean') return false;
      if (
        statusFilter === 'pass' &&
        row.audit.auditedStatus !== 'pass' &&
        row.audit.auditedStatus !== 'model_only' &&
        row.audit.auditedStatus !== 'suppressed'
      ) {
        return false;
      }
      if (q) {
        const hay = `${row.audit.eventName} ${row.audit.leagueName} ${row.audit.pickLabel} ${row.audit.marketProviderLabel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, statusFilter, search]);

  return (
    <div className="max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-6 space-y-5">
      {/* Header & Summary */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-stone-200 dark:border-zinc-800">
        <div>
          <h1 className="font-display text-2xl font-bold text-stone-950 dark:text-zinc-50">
            Spec-Audited Live Slate
          </h1>
          <p className="text-xs sm:text-sm text-stone-600 dark:text-zinc-400 mt-1">
            Every live{' '}
            <span className="font-mono text-xs text-stone-800 dark:text-zinc-200">
              BetsWorker
            </span>{' '}
            quote screened through n-way Shin/Power de-vigging, push-aware EV &amp; Kelly,
            shrinkage calibration, signal agreement, and refusal gates.
          </p>
        </div>

        <div className="flex items-center gap-3 text-xs font-mono tabular-nums text-stone-500 dark:text-zinc-400">
          {data && (
            <>
              <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                {data.qualifyingCount} qualifying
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
              aria-label="Filter audited slate"
              className="min-h-[36px] pl-8 pr-3 rounded-lg bg-white dark:bg-zinc-900 border border-stone-200 dark:border-zinc-800 text-xs text-stone-900 dark:text-zinc-100 placeholder:text-stone-400 focus:outline-none focus:border-emerald-600"
            />
          </div>
        </div>
      </div>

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
                const st = statusMeta(a.auditedStatus);
                return (
                  <tr
                    key={a.eventId}
                    className="hover:bg-stone-50/70 dark:hover:bg-zinc-900/40 transition-colors"
                  >
                    <td className="py-3 px-4 max-w-[260px]">
                      <div className="font-medium text-stone-900 dark:text-zinc-100 truncate">
                        {a.eventName}
                      </div>
                      <div className="text-[11px] text-stone-500 dark:text-zinc-400 mt-0.5 truncate">
                        {a.leagueName} · {a.marketProviderLabel}
                      </div>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <div className="font-semibold text-stone-900 dark:text-zinc-100">
                        {a.pickLabel}
                      </div>
                      <div className="font-mono tabular-nums text-[11px] text-stone-500 dark:text-zinc-400">
                        {a.americanOdds || 'No line'} · {a.market}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap text-stone-800 dark:text-zinc-200">
                      {fmtPct(a.rawProb)} → {fmtPct(a.calibratedProb)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap text-stone-700 dark:text-zinc-300">
                      {fmtPct(a.deviggedImpliedProb)}
                    </td>
                    <td
                      className={`py-3 px-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                        (a.calibratedEv ?? 0) > 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-700 dark:text-rose-400'
                      }`}
                    >
                      {fmtSignedPct(a.calibratedEv)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap text-stone-700 dark:text-zinc-300">
                      {a.confidence} ({a.band}) · {Math.round(a.dataQuality * 100)}%
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap text-stone-900 dark:text-zinc-100">
                      {a.calibratedStakeUnits.toFixed(2)}u
                      {a.calibratedStakeDollars != null ? ` ($${a.calibratedStakeDollars.toFixed(0)})` : ''}
                    </td>
                    <td className="py-3 px-3 max-w-[200px]">
                      <div className={st.className}>{st.label}</div>
                      {a.refusalReasons[0] && (
                        <div
                          className="text-[11px] text-stone-500 dark:text-zinc-400 truncate mt-0.5"
                          title={a.refusalReasons.join(' ')}
                        >
                          {a.refusalReasons[0]}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onAskAboutEvent(row)}
                          className="min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-700 dark:bg-emerald-600 text-white text-[11px] font-semibold hover:bg-emerald-800 dark:hover:bg-emerald-500 transition-colors"
                        >
                          <MessageSquare className="w-3 h-3" />
                          <span>Ask DVK</span>
                        </button>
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
