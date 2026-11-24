import { X } from 'lucide-react';
import { useEffect } from 'react';
import type { FeedFilters, MarketFilter, SortOption, VerdictFilter } from '../types/prediction';

interface FilterSheetProps {
  open: boolean;
  filters: FeedFilters;
  onChange: (patch: Partial<FeedFilters>) => void;
  onReset: () => void;
  onClose: () => void;
}

const VERDICTS: { value: VerdictFilter; label: string }[] = [
  { value: '', label: 'Any' },
  { value: 'bet', label: 'Bet' },
  { value: 'lean', label: 'Lean' },
  { value: 'pass', label: 'Pass' },
];

const MARKETS: { value: MarketFilter; label: string }[] = [
  { value: '', label: 'Any market' },
  { value: 'moneyline', label: 'Moneyline' },
  { value: 'spread', label: 'Spread' },
  { value: 'total', label: 'Total' },
  { value: 'market', label: 'Event market' },
  { value: 'forecast', label: 'Forecast' },
];

const SORTS: { value: SortOption; label: string }[] = [
  { value: 'time', label: 'Soonest' },
  { value: 'confidence', label: 'Confidence' },
  { value: 'edge', label: 'Model edge' },
  { value: 'ev', label: 'Expected value' },
];

export function FilterSheet({
  open,
  filters,
  onChange,
  onReset,
  onClose,
}: FilterSheetProps) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Filter predictions"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md bg-white dark:bg-zinc-900 rounded-t-3xl sm:rounded-2xl border-t sm:border border-stone-200 dark:border-zinc-800 max-h-[85vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile grab handle */}
        <div className="sm:hidden pt-3 pb-1 flex justify-center">
          <div className="w-10 h-1.5 rounded-full bg-stone-300 dark:bg-zinc-700" />
        </div>

        <div className="flex items-center justify-between px-5 py-3.5 border-b border-stone-200 dark:border-zinc-800">
          <h2 className="font-display text-lg font-bold text-stone-950 dark:text-zinc-50">
            Filter &amp; Sort Feed
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close filters"
            className="min-h-[44px] min-w-[44px] -mr-2 inline-flex items-center justify-center rounded-lg text-stone-500 hover:text-stone-900 dark:text-zinc-400 dark:hover:text-zinc-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="overflow-y-auto px-5 py-5 space-y-6">
          {/* Verdict segmented buttons */}
          <div>
            <p className="text-xs font-medium text-stone-500 dark:text-zinc-400 mb-2">
              Verdict
            </p>
            <div className="grid grid-cols-4 gap-1.5 p-1 bg-stone-100 dark:bg-zinc-950 rounded-xl">
              {VERDICTS.map((opt) => {
                const active = filters.verdict === opt.value;
                return (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => onChange({ verdict: opt.value })}
                    className={`min-h-[40px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-white dark:bg-zinc-800 text-stone-950 dark:text-zinc-50 shadow-xs'
                        : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Sort order */}
          <div>
            <p className="text-xs font-medium text-stone-500 dark:text-zinc-400 mb-2">
              Sort order
            </p>
            <div className="grid grid-cols-2 gap-2">
              {SORTS.map((opt) => {
                const active = filters.sort === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChange({ sort: opt.value })}
                    className={`min-h-[44px] px-3 rounded-xl border text-sm font-medium text-left transition-colors ${
                      active
                        ? 'border-emerald-600 bg-emerald-50/70 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200'
                        : 'border-stone-200 dark:border-zinc-800 text-stone-700 dark:text-zinc-300 hover:bg-stone-50 dark:hover:bg-zinc-800/60'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Market type */}
          <div>
            <label
              htmlFor="sheet-market"
              className="block text-xs font-medium text-stone-500 dark:text-zinc-400 mb-2"
            >
              Market type
            </label>
            <select
              id="sheet-market"
              value={filters.market}
              onChange={(e) => onChange({ market: e.target.value as MarketFilter })}
              className="w-full min-h-[44px] px-3 rounded-xl border border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-950 text-sm text-stone-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-600"
            >
              {MARKETS.map((m) => (
                <option key={m.label} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          {/* Min Confidence */}
          <div>
            <div className="flex items-center justify-between text-xs mb-2">
              <label
                htmlFor="sheet-min-conf"
                className="font-medium text-stone-500 dark:text-zinc-400"
              >
                Minimum confidence
              </label>
              <span className="font-mono tabular-nums font-semibold text-stone-900 dark:text-zinc-100">
                {filters.minConfidence}/100
              </span>
            </div>
            <input
              id="sheet-min-conf"
              type="range"
              min={0}
              max={90}
              step={5}
              value={filters.minConfidence}
              onChange={(e) => onChange({ minConfidence: Number(e.target.value) })}
              className="w-full accent-emerald-600 h-2 cursor-pointer"
            />
          </div>

          {/* Unread only toggle */}
          <label className="flex items-center justify-between gap-3 py-1 cursor-pointer min-h-[44px]">
            <span className="text-sm font-medium text-stone-800 dark:text-zinc-200">
              Show unread items only
            </span>
            <input
              type="checkbox"
              checked={filters.unreadOnly}
              onChange={(e) => onChange({ unreadOnly: e.target.checked })}
              className="w-5 h-5 rounded accent-emerald-600"
            />
          </label>
        </div>

        <div className="flex items-center gap-3 px-5 py-4 border-t border-stone-200 dark:border-zinc-800 pb-safe">
          <button
            type="button"
            onClick={onReset}
            className="min-h-[44px] px-4 py-2 rounded-xl border border-stone-300 dark:border-zinc-700 text-sm font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors"
          >
            Reset
          </button>
          <button
            type="button"
            onClick={onClose}
            className="flex-1 min-h-[44px] px-4 py-2 rounded-xl bg-stone-900 dark:bg-zinc-100 text-white dark:text-zinc-950 text-sm font-semibold hover:bg-stone-800 dark:hover:bg-white transition-colors"
          >
            Apply Filters
          </button>
        </div>
      </div>
    </div>
  );
}
