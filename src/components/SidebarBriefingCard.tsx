import { ChevronRight, RefreshCw } from 'lucide-react';
import type { SlateBriefingState } from '../hooks/useSlateBriefing';

interface SidebarBriefingCardProps {
  state: SlateBriefingState;
  eventsCount: number;
  onOpenBriefingTab: () => void;
  onOpenEventById: (eventId: string) => void;
}

export function SidebarBriefingCard({
  state,
  eventsCount,
  onOpenBriefingTab,
  onOpenEventById,
}: SidebarBriefingCardProps) {
  const { briefing, loading, error } = state;

  return (
    <section
      aria-label="Predictive intelligence desk"
      className="pb-5 border-b border-stone-200 dark:border-zinc-800 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-display text-base font-bold text-stone-950 dark:text-zinc-50">
            Predictive Desk
          </h2>
          <p className="text-xs text-stone-500 dark:text-zinc-400 mt-0.5">
            Gemini Live · DeepSeek Quant
          </p>
        </div>

        <button
          type="button"
          onClick={() => void state.generate()}
          disabled={loading || eventsCount === 0}
          className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-stone-900 dark:bg-zinc-100 text-white dark:text-zinc-950 text-xs font-semibold hover:bg-stone-800 dark:hover:bg-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{loading ? 'Running…' : briefing ? 'Update' : 'Run Brief'}</span>
        </button>
      </div>

      {error && (
        <p className="text-xs text-rose-700 dark:text-rose-400 leading-relaxed">{error}</p>
      )}

      {loading && !briefing && (
        <div className="space-y-2 animate-pulse">
          <div className="h-3.5 w-full rounded bg-stone-200 dark:bg-zinc-800" />
          <div className="h-3.5 w-5/6 rounded bg-stone-200 dark:bg-zinc-800" />
          <div className="h-12 w-full rounded-lg bg-stone-100 dark:bg-zinc-900" />
        </div>
      )}

      {!loading && !briefing && !error && (
        <p className="text-xs leading-relaxed text-stone-600 dark:text-zinc-400">
          Synthesize live feed edges and SSE movers into ranked plays with real-time web catalysts and entry guardrails.
        </p>
      )}

      {briefing && (
        <div className="space-y-3">
          <p className="text-xs leading-relaxed text-stone-700 dark:text-zinc-300 line-clamp-3">
            {briefing.executiveSummary}
          </p>

          {briefing.recommendations.length > 0 && (
            <ul className="divide-y divide-stone-200 dark:divide-zinc-800/90 border-t border-stone-200 dark:border-zinc-800">
              {briefing.recommendations.slice(0, 3).map((rec, idx) => (
                <li key={`${rec.eventId}-${idx}`}>
                  <button
                    type="button"
                    onClick={() => onOpenEventById(rec.eventId)}
                    className="w-full text-left py-2.5 flex items-center justify-between gap-2 hover:bg-stone-100 dark:hover:bg-zinc-900 px-1.5 -mx-1.5 rounded-lg transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-mono text-emerald-700 dark:text-emerald-400 font-semibold">
                        {rec.action.toUpperCase()} · {rec.suggestedUnits.toFixed(1)}u · {rec.calibratedConfidence}
                      </p>
                      <p className="text-xs font-medium text-stone-900 dark:text-zinc-100 truncate mt-0.5">
                        {rec.eventName}
                      </p>
                      <p className="text-[11px] text-stone-500 dark:text-zinc-400 truncate">
                        {rec.pick} ({rec.maxEntryPrice})
                      </p>
                    </div>
                    <ChevronRight className="w-3.5 h-3.5 text-stone-400 shrink-0" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <button
            type="button"
            onClick={onOpenBriefingTab}
            className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
          >
            <span>Open full briefing &amp; desk Q&amp;A</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </section>
  );
}
