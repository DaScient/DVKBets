import { Bookmark, ChevronRight } from 'lucide-react';
import {
  formatMarketEdge,
  formatSignedPctNumber,
  getSelectedMarket,
  isLineDifferentialMarket,
  isPregameCutoffExpired,
  validatePickCard,
} from '../lib/marketIsolation';
import {
  formatHeadline,
  formatPercent,
  formatRelativeStart,
  isMatchupItem,
} from '../services/api';
import type { PredictionItem } from '../types/prediction';
import { TeamAvatar } from './TeamAvatar';

interface FeedItemRowProps {
  item: PredictionItem;
  isRead: boolean;
  isSaved: boolean;
  isSelected: boolean;
  isLiveMover?: boolean;
  nowMs?: number;
  onSelect: (item: PredictionItem) => void;
  onToggleSave: (item: PredictionItem) => void;
}

function verdictStyle(verdict: string): { label: string; className: string } {
  if (verdict === 'bet') {
    return {
      label: 'BET',
      className: 'text-emerald-700 dark:text-emerald-400 font-semibold',
    };
  }
  if (verdict === 'lean') {
    return {
      label: 'LEAN',
      className: 'text-amber-700 dark:text-amber-400 font-semibold',
    };
  }
  return {
    label: 'PASS',
    className: 'text-stone-500 dark:text-zinc-400 font-medium',
  };
}

function confidenceTone(score: number): string {
  if (score >= 78) return 'text-emerald-700 dark:text-emerald-400';
  if (score >= 62) return 'text-emerald-600 dark:text-emerald-300';
  if (score >= 45) return 'text-amber-700 dark:text-amber-400';
  return 'text-stone-600 dark:text-zinc-400';
}

export function FeedItemRow({
  item,
  isRead,
  isSaved,
  isSelected,
  isLiveMover,
  nowMs,
  onSelect,
  onToggleSave,
}: FeedItemRowProps) {
  const { selectedPick, market: activeMarket } = getSelectedMarket(item);
  const guard = activeMarket
    ? validatePickCard({
        cardMarketType: activeMarket.market_type,
        barMarketType: activeMarket.market_type,
        rationaleMarketType: activeMarket.market_type,
        market: activeMarket,
        expectedMarketType: selectedPick.market_type,
        eventState: item.status?.state,
      })
    : null;
  const isExpiredOrLive =
    Boolean(item.audit?.isExpiredOrLive) ||
    Boolean(item.audit?.refusalGates?.includes('LIVE_OR_EXPIRED')) ||
    isPregameCutoffExpired({
      startTs: item.startTs,
      start: item.start,
      statusState: item.status?.state,
      domain: item.domain,
      nowMs,
    });
  const isSignMismatch =
    Boolean(item.audit?.refusalGates?.includes('SIGN_MISMATCH')) ||
    Boolean(item.odds?.signMismatch);
  const auditBlocksBet = Boolean(
    item.audit && (item.audit.auditedStatus !== 'qualifies' || (item.audit.refusalGates?.length ?? 0) > 0)
  );
  const isMarketGated = Boolean(activeMarket?.locked || item.meta?.gatedMarkets);
  const isFlagged = Boolean(!isMarketGated && (!activeMarket || guard?.flagged_for_review));
  const rawVerdict = activeMarket?.verdict || item.prediction?.verdict || 'pass';
  const gatedVerdict =
    rawVerdict === 'bet' && (auditBlocksBet || isExpiredOrLive || isSignMismatch)
      ? item.audit?.auditedStatus === 'lean' && !isExpiredOrLive && !isSignMismatch
        ? 'lean'
        : 'pass'
      : rawVerdict;
  const v = isExpiredOrLive
    ? { label: 'LIVE / EXPIRED', className: 'text-stone-500 dark:text-zinc-400 font-semibold' }
    : isSignMismatch
      ? { label: 'SIGN MISMATCH', className: 'text-rose-700 dark:text-rose-400 font-semibold' }
      : isFlagged
        ? { label: 'REVIEW', className: 'text-amber-700 dark:text-amber-400 font-semibold' }
        : verdictStyle(gatedVerdict);
  const pickLine = activeMarket?.selection || selectedPick.selection;
  const when = formatRelativeStart(item.start, item.startTs);
  const leadSummary = activeMarket?.rationale?.[0] || item.headline || '';
  const matchup = isMatchupItem(item);
  const edgeVal = activeMarket && !isMarketGated
    ? isLineDifferentialMarket(activeMarket.market_type)
      ? activeMarket.edge_pts
      : activeMarket.edge_pct
    : null;
  const confidenceVal = activeMarket?.confidence ?? item.prediction?.confidence ?? 0;
  const bandLabel = isExpiredOrLive
    ? 'Live / Expired'
    : isSignMismatch
      ? 'Quarantined'
      : isFlagged
        ? 'Flagged for review'
        : activeMarket?.band || item.prediction?.band || 'lean';
  const suppressPositiveTone = isFlagged || isExpiredOrLive || isSignMismatch || auditBlocksBet;

  return (
    <article
      className={`group relative border-b border-stone-200 dark:border-white/[0.08] transition-colors duration-150 ${
        isSelected
          ? 'bg-stone-100/90 dark:bg-[#0E131F]'
          : 'hover:bg-stone-100/60 dark:hover:bg-[#0E131F]/60'
      }`}
    >
      <div className="flex items-start gap-2 px-4 sm:px-5 py-4">
        <button
          type="button"
          onClick={() => onSelect(item)}
          className="flex-1 min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:focus-visible:ring-[#B8FF01] rounded-md"
        >
          {/* Quiet unboxed RSS metadata line — zero pills */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-stone-500 dark:text-zinc-400 mb-1.5">
            {!isRead && (
              <span className="font-semibold text-emerald-700 dark:text-[#B8FF01]">
                Unread
              </span>
            )}
            {!isRead && <span aria-hidden="true">·</span>}
            <span className="font-medium text-stone-700 dark:text-zinc-300">
              {item.domainLabel}
            </span>
            {item.leagueName && item.leagueName !== item.domainLabel && (
              <>
                <span aria-hidden="true">·</span>
                <span>{item.leagueName}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <time className="font-mono tabular-nums">{when}</time>
            {item.status?.detail && (
              <>
                <span aria-hidden="true">·</span>
                <span>{item.status.detail}</span>
              </>
            )}
            {isLiveMover && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-amber-700 dark:text-amber-400">
                  Active mover
                </span>
              </>
            )}
          </div>

          {/* Primary RSS entry headline */}
          <h3
            className={`font-display text-[17px] sm:text-lg leading-snug tracking-tight mb-2 ${
              isRead
                ? 'font-semibold text-stone-600 dark:text-zinc-400'
                : 'font-bold text-stone-950 dark:text-zinc-50'
            }`}
          >
            {formatHeadline(item)}
          </h3>

          {/* Compact teams strip for sports matchups */}
          {matchup && (item.away.record || item.home.record || item.away.logo || item.home.logo) && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600 dark:text-zinc-400 mb-2.5">
              <span className="inline-flex items-center gap-1.5">
                <TeamAvatar name={item.away.name} logo={item.away.logo} abbr={item.away.abbr} size="sm" />
                <span className="truncate max-w-[160px] sm:max-w-[220px]">{item.away.name}</span>
                {item.away.record && (
                  <span className="font-mono tabular-nums text-stone-400 dark:text-zinc-500">
                    {item.away.record}
                  </span>
                )}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <TeamAvatar name={item.home.name} logo={item.home.logo} abbr={item.home.abbr} size="sm" />
                <span className="truncate max-w-[160px] sm:max-w-[220px]">{item.home.name}</span>
                {item.home.record && (
                  <span className="font-mono tabular-nums text-stone-400 dark:text-zinc-500">
                    {item.home.record}
                  </span>
                )}
              </span>
            </div>
          )}

          {/* Clean single-level pick summary strip with tabular numerals — strictly market-scoped */}
          <div
            data-market-type={selectedPick.market_type}
            className="flex flex-wrap items-baseline gap-x-3 gap-y-1.5 py-2 px-3 rounded-xl bg-stone-100/90 dark:bg-[#06080D]/80 dark:border dark:border-white/[0.08] text-sm mb-2"
          >
            <span className={`font-mono text-xs tracking-wide ${v.className}`}>{v.label}</span>
            <span className="font-semibold text-stone-900 dark:text-zinc-100">
              {pickLine}
            </span>
            <span className="font-mono tabular-nums text-xs text-stone-600 dark:text-zinc-300">
              {activeMarket?.american || 'No line'}
            </span>
            <span className="hidden sm:inline text-stone-300 dark:text-zinc-700" aria-hidden="true">
              /
            </span>
            <span className="font-mono tabular-nums text-xs text-stone-600 dark:text-zinc-300">
              Model {formatPercent(activeMarket?.model_prob, 0)}
            </span>
            {edgeVal != null && (
              <span
                className={`font-mono tabular-nums text-xs font-medium ${
                  edgeVal > 0 && !suppressPositiveTone
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : edgeVal < 0
                      ? 'text-rose-700 dark:text-rose-400'
                      : 'text-stone-500 dark:text-zinc-400'
                }`}
              >
                Edge {formatMarketEdge(activeMarket, 1, item.sport || item.league || item.domain)}
              </span>
            )}
            {activeMarket?.ev_pct != null && (
              <span
                className={`font-mono tabular-nums text-xs ${
                  activeMarket.ev_pct > 0 && !suppressPositiveTone
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-stone-500 dark:text-zinc-400'
                }`}
              >
                EV {formatSignedPctNumber(activeMarket.ev_pct, 1)}
              </span>
            )}
            <span className="ml-auto font-mono tabular-nums text-xs">
              <span
                className={`font-semibold ${
                  isSignMismatch
                    ? 'text-rose-700 dark:text-rose-400'
                    : isExpiredOrLive
                      ? 'text-stone-500 dark:text-zinc-400'
                      : isFlagged
                        ? 'text-amber-700 dark:text-amber-400'
                        : confidenceTone(confidenceVal)
                }`}
              >
                {confidenceVal}/100
              </span>{' '}
              <span
                className={
                  isSignMismatch
                    ? 'text-rose-700 dark:text-rose-400 font-medium'
                    : isFlagged
                      ? 'text-amber-700 dark:text-amber-400 font-medium'
                      : 'text-stone-500 dark:text-zinc-400 capitalize'
                }
              >
                {bandLabel}
              </span>
            </span>
          </div>

          {/* RSS excerpt line */}
          {leadSummary && (
            <p className="text-sm leading-relaxed text-stone-600 dark:text-zinc-400 line-clamp-2">
              {leadSummary}
            </p>
          )}
        </button>

        {/* Right column touch actions (44px hitbox) */}
        <div className="flex flex-col items-center shrink-0 -mr-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleSave(item);
            }}
            aria-label={isSaved ? 'Remove from saved' : 'Save prediction'}
            aria-pressed={isSaved}
            className={`min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:focus-visible:ring-[#B8FF01] ${
              isSaved
                ? 'text-emerald-700 dark:text-[#B8FF01]'
                : 'text-stone-400 hover:text-stone-700 dark:text-zinc-500 dark:hover:text-zinc-200'
            }`}
          >
            <Bookmark className="w-[18px] h-[18px]" fill={isSaved ? 'currentColor' : 'none'} />
          </button>
          <span
            aria-hidden="true"
            className="hidden sm:inline-flex items-center justify-center w-8 h-8 text-stone-300 dark:text-zinc-700 group-hover:text-stone-500 dark:group-hover:text-zinc-400 transition-colors"
          >
            <ChevronRight className="w-4 h-4" />
          </span>
        </div>
      </div>
    </article>
  );
}
