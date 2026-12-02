import { Pause, Play, RefreshCw, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { MoversStreamState } from '../hooks/useMoversStream';
import { isPregameCutoffExpired } from '../lib/marketIsolation';
import { formatPercent } from '../services/api';
import type { StreamMover } from '../types/prediction';

interface LiveMoversPanelProps {
  stream: MoversStreamState;
  onSelectMover: (mover: StreamMover) => void;
  selectedId?: string | null;
  compact?: boolean;
}

function statusMeta(status: MoversStreamState['status']): {
  label: string;
  dotClass: string;
  textClass: string;
} {
  switch (status) {
    case 'live':
      return {
        label: 'Live stream connected',
        dotClass: 'bg-emerald-600 dark:bg-emerald-400 animate-pulse',
        textClass: 'text-emerald-700 dark:text-emerald-400',
      };
    case 'connecting':
      return {
        label: 'Connecting to stream',
        dotClass: 'bg-amber-500',
        textClass: 'text-amber-700 dark:text-amber-400',
      };
    case 'reconnecting':
      return {
        label: 'Reconnecting',
        dotClass: 'bg-amber-500',
        textClass: 'text-amber-700 dark:text-amber-400',
      };
    case 'paused':
      return {
        label: 'Stream paused',
        dotClass: 'bg-stone-400 dark:bg-zinc-500',
        textClass: 'text-stone-600 dark:text-zinc-400',
      };
    default:
      return {
        label: 'Stream offline',
        dotClass: 'bg-rose-600 dark:bg-rose-400',
        textClass: 'text-rose-700 dark:text-rose-400',
      };
  }
}

export function LiveMoversPanel({
  stream,
  onSelectMover,
  selectedId,
  compact = false,
}: LiveMoversPanelProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const meta = statusMeta(stream.status);
  const lastTime = stream.lastTickTs
    ? new Date(stream.lastTickTs).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : null;

  return (
    <section aria-label="Live market movers stream" className="w-full">
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-stone-200 dark:border-white/[0.08]">
        <div className="min-w-0">
          <h2 className="font-display text-base font-bold text-stone-950 dark:text-white">
            Live Movers
          </h2>
          {/* Real SSE stream connection state paired with explicit text */}
          <div className="flex items-center gap-2 mt-0.5 text-xs">
            <span
              aria-hidden="true"
              className={`w-2 h-2 rounded-full shrink-0 ${meta.dotClass}`}
            />
            <span className={`font-medium ${meta.textClass}`}>{meta.label}</span>
            {lastTime && (
              <>
                <span className="text-stone-400 dark:text-zinc-600" aria-hidden="true">
                  ·
                </span>
                <span className="font-mono tabular-nums text-stone-500 dark:text-zinc-400">
                  {lastTime}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={stream.togglePause}
            aria-label={stream.paused ? 'Resume live stream' : 'Pause live stream'}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-stone-600 dark:text-zinc-300 hover:bg-stone-200/70 dark:hover:bg-white/[0.06] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:focus-visible:ring-[#B8FF01]"
          >
            {stream.paused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={stream.reconnect}
            aria-label="Reconnect live stream"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-stone-600 dark:text-zinc-300 hover:bg-stone-200/70 dark:hover:bg-white/[0.06] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:focus-visible:ring-[#B8FF01]"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {stream.errorMessage && (
        <p className="mt-3 text-xs text-rose-700 dark:text-rose-400">
          {stream.errorMessage}
        </p>
      )}

      {stream.movers.length === 0 ? (
        <div className="py-10 text-center">
          <p className="text-sm text-stone-600 dark:text-zinc-400">
            {stream.paused
              ? 'Live stream is paused. Resume to receive 20-second mover updates.'
              : 'Waiting for the next post-gate movers tick from the live wire…'}
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-stone-200 dark:divide-white/[0.08]">
          {stream.movers.map((mover) => {
            const isActive = selectedId === mover.id;
            const delta = mover.confidenceDelta ?? 0;
            const isExpired =
              Boolean(mover.isExpiredOrLive) ||
              Boolean(mover.refusalGates?.includes('LIVE_OR_EXPIRED')) ||
              isPregameCutoffExpired({ startTs: mover.startTs, nowMs });
            const hasRefusalGate = Boolean(mover.refusalGates && mover.refusalGates.length > 0);
            const qualifiesForBet =
              mover.verdict === 'bet' &&
              !isExpired &&
              !hasRefusalGate &&
              (!mover.auditedStatus || mover.auditedStatus === 'qualifies');
            const verdictLabel = isExpired
              ? 'LIVE / EXPIRED'
              : qualifiesForBet
                ? 'BET'
                : mover.verdict === 'lean' || mover.auditedStatus === 'lean'
                  ? 'LEAN'
                  : 'PASS';
            const verdictClass = isExpired
              ? 'font-mono font-semibold text-stone-500 dark:text-zinc-400'
              : qualifiesForBet
                ? 'font-mono font-semibold text-emerald-700 dark:text-emerald-400'
                : verdictLabel === 'LEAN'
                  ? 'font-mono font-medium text-amber-700 dark:text-amber-400'
                  : 'font-mono font-medium text-stone-500 dark:text-zinc-400';

            return (
              <li key={mover.id}>
                <button
                  type="button"
                  onClick={() => onSelectMover(mover)}
                  className={`w-full text-left flex items-center gap-3 py-3.5 px-2.5 -mx-2 rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:focus-visible:ring-[#B8FF01] ${
                    isActive
                      ? 'bg-stone-200/70 dark:bg-[#06080D] dark:border dark:border-[#B8FF01]/35'
                      : 'hover:bg-stone-100 dark:hover:bg-[#06080D]/60'
                  }`}
                >
                  <div className="w-11 shrink-0 text-left">
                    <div className="font-mono tabular-nums text-base font-semibold text-stone-900 dark:text-zinc-100 leading-none">
                      {mover.confidence}
                    </div>
                    <div className="font-mono tabular-nums text-[11px] mt-1 text-stone-500 dark:text-zinc-400">
                      {delta !== 0 ? (
                        <span
                          className={
                            delta > 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-rose-700 dark:text-rose-400'
                          }
                        >
                          {delta > 0 ? `+${delta}` : delta}
                        </span>
                      ) : (
                        'conf'
                      )}
                    </div>
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-stone-500 dark:text-zinc-400">
                      <span className={verdictClass}>{verdictLabel}</span>
                      <span aria-hidden="true">·</span>
                      <span className="uppercase tracking-wide font-mono text-[11px]">
                        {mover.league}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {formatPercent(mover.prob, 0)}
                      </span>
                      {mover.ev != null && !isExpired && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span
                            className={`font-mono tabular-nums ${
                              mover.ev > 0 && !hasRefusalGate
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-stone-500 dark:text-zinc-400'
                            }`}
                          >
                            EV {mover.ev > 0 ? '+' : ''}
                            {(mover.ev * 100).toFixed(1)}%
                          </span>
                        </>
                      )}
                    </div>
                    <p
                      className={`font-medium text-stone-900 dark:text-zinc-100 truncate mt-0.5 ${
                        compact ? 'text-sm' : 'text-[15px]'
                      }`}
                    >
                      {mover.name}
                    </p>
                    <p className="text-xs text-stone-600 dark:text-zinc-400 truncate mt-0.5">
                      Pick: {mover.pick}
                      {mover.american ? ` (${mover.american})` : ''}
                    </p>
                  </div>

                  <ChevronRight
                    className="w-4 h-4 text-stone-400 dark:text-zinc-600 shrink-0"
                    aria-hidden="true"
                  />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <p className="mt-3 pt-3 border-t border-stone-200 dark:border-white/[0.08] text-xs text-stone-500 dark:text-zinc-400">
        Updates every 20 seconds via post-gate Server-Sent Events (calibrated probabilities &amp; refusal gates enforced).
      </p>
    </section>
  );
}
