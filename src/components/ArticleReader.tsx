import {
  AlertTriangle,
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Lock,
  MailOpen,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import {
  formatMarketEdge,
  formatSignedPctNumber,
  getMarketByType,
  isHighOrStrongConvictionBand,
  isLineDifferentialMarket,
  isPregameCutoffExpired,
  resolveMarketScopedPayload,
  validatePickCard,
} from '../lib/marketIsolation';
import { scoringUnitForSport } from '../lib/spec/sportModels';
import {
  fetchWorkerSgp,
  formatAbsoluteTime,
  formatHeadline,
  formatPercent,
  formatRelativeStart,
  formatSample,
  formatSignedPoints,
  getEventJsonUrl,
  isMatchupItem,
  WX_LABELS,
} from '../services/api';
import { askLiveDesk, fetchEventInsight } from '../services/insightsApi';
import type {
  AskInsightResponse,
  EventInsightResponse,
  InsightEngineMode,
} from '../types/insights';
import type {
  MarketType,
  PredictionItem,
  StreamMover,
  WorkerPropBucketKey,
  WorkerPropRow,
  WorkerSgpResponse,
} from '../types/prediction';
import type { LegalDocSection } from './LegalComplianceModal';
import { TeamAvatar } from './TeamAvatar';

const WORKER_PROP_BUCKETS: Array<{ key: WorkerPropBucketKey; label: string }> = [
  { key: 'attd', label: 'Anytime TD' },
  { key: 'firstTd', label: 'First TD' },
  { key: 'lastTd', label: 'Last TD' },
  { key: 'multiTd', label: '2+ TDs' },
  { key: 'passYdsAlt', label: 'Alt Pass Yds' },
  { key: 'recYdsAlt', label: 'Alt Rec Yds' },
];

function formatAmericanOdds(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return v > 0 ? `+${Math.round(v)}` : `${Math.round(v)}`;
}

interface ArticleReaderProps {
  item: PredictionItem | null;
  liveMover?: StreamMover | null;
  loadingItem?: boolean;
  isSaved: boolean;
  isRead: boolean;
  disclaimer: string;
  onClose: () => void;
  onToggleSave: (item: PredictionItem) => void;
  onToggleRead: (id: string) => void;
  onUnlockRelease?: (releaseId: string, convictionIndex: number, title?: string) => void;
  onOpenLegal?: (section: LegalDocSection) => void;
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function eventActionTone(action: EventInsightResponse['action']): string {
  switch (action) {
    case 'Strong Play':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'Selective Play':
      return 'text-emerald-600 dark:text-emerald-300';
    case 'Wait for Better Line':
      return 'text-amber-700 dark:text-amber-400';
    default:
      return 'text-rose-700 dark:text-rose-400';
  }
}

function sentimentTone(shift: EventInsightResponse['sentimentShift']): string {
  switch (shift) {
    case 'Supports Pick':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'Contradicts Pick':
      return 'text-rose-700 dark:text-rose-400';
    case 'Cautionary':
      return 'text-amber-700 dark:text-amber-400';
    default:
      return 'text-stone-600 dark:text-zinc-400';
  }
}

export function ArticleReader({
  item,
  liveMover = null,
  loadingItem = false,
  isSaved,
  isRead,
  disclaimer,
  onClose,
  onToggleSave,
  onToggleRead,
  onUnlockRelease,
  onOpenLegal,
}: ArticleReaderProps) {
  const [engineMode, setEngineMode] = useState<InsightEngineMode>('dual');
  const [insight, setInsight] = useState<EventInsightResponse | null>(null);
  const [insightLoading, setInsightLoading] = useState(false);
  const [insightError, setInsightError] = useState<string | null>(null);
  const [showReasoning, setShowReasoning] = useState(false);

  const [followUp, setFollowUp] = useState('');
  const [followUpLoading, setFollowUpLoading] = useState(false);
  const [followUpError, setFollowUpError] = useState<string | null>(null);
  const [followUpAnswer, setFollowUpAnswer] = useState<AskInsightResponse | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const [selectedMarketTab, setSelectedMarketTab] = useState<MarketType | null>(null);
  const [selectedSgpLegs, setSelectedSgpLegs] = useState<string[]>([]);
  const [sgpResult, setSgpResult] = useState<WorkerSgpResponse | null>(null);
  const [sgpLoading, setSgpLoading] = useState(false);
  const [sgpError, setSgpError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedMarketTab(null);
    setInsight(null);
    setInsightLoading(false);
    setInsightError(null);
    setShowReasoning(false);
    setFollowUp('');
    setFollowUpLoading(false);
    setFollowUpError(null);
    setFollowUpAnswer(null);
    setCopiedLink(false);
    setSelectedSgpLegs([]);
    setSgpResult(null);
    setSgpLoading(false);
    setSgpError(null);
  }, [item?.id]);

  useEffect(() => {
    if (!item && !loadingItem) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [item, loadingItem, onClose]);

  if (!item && !loadingItem) return null;

  const marketPayload = item ? resolveMarketScopedPayload(item) : null;
  const selectedPickType: MarketType = marketPayload?.selected_pick.market_type ?? 'moneyline';
  const activeMarketType: MarketType =
    selectedMarketTab && marketPayload?.markets[selectedMarketTab]
      ? selectedMarketTab
      : selectedPickType;
  const activeMarket = marketPayload ? getMarketByType(marketPayload, activeMarketType) : null;

  const availableMarketTypes: MarketType[] = marketPayload
    ? (
        [
          'total',
          'team_total',
          'spread',
          'asian_handicap',
          'puck_line',
          'run_line',
          'moneyline',
          '1x2',
          'draw_no_bet',
          'player_props',
          'market',
          'forecast',
        ] as MarketType[]
      ).filter((m) => Boolean(marketPayload.markets[m]))
    : [];

  const switchMarketTab = (mType: MarketType) => {
    setSelectedMarketTab(mType);
    setInsight(null);
    setInsightError(null);
    setFollowUpAnswer(null);
    setFollowUpError(null);
  };

  const requestIntelligence = async (modeOverride?: InsightEngineMode) => {
    if (!item || insightLoading) return;
    const activeMode = modeOverride ?? engineMode;
    setInsightLoading(true);
    setInsightError(null);
    try {
      const res = await fetchEventInsight({
        item,
        mover: liveMover,
        mode: activeMode,
        marketType: activeMarketType,
      });
      if (res.ok) {
        setInsight(res);
      } else {
        setInsightError(res.error || 'No live analysis returned.');
      }
    } catch (err) {
      setInsightError(err instanceof Error ? err.message : 'Unable to reach intelligence desk.');
    } finally {
      setInsightLoading(false);
    }
  };

  const submitFollowUp = async (e: FormEvent) => {
    e.preventDefault();
    if (!item || !followUp.trim() || followUpLoading) return;
    setFollowUpLoading(true);
    setFollowUpError(null);
    try {
      const res = await askLiveDesk({
        question: followUp.trim(),
        mode: engineMode,
        scope: 'event',
        event: item,
        marketType: activeMarketType,
        movers: liveMover ? [liveMover] : [],
      });
      if (res.ok) {
        setFollowUpAnswer(res);
      } else {
        setFollowUpError(res.error || 'Unable to answer follow-up question.');
      }
    } catch (err) {
      setFollowUpError(err instanceof Error ? err.message : 'Unable to reach intelligence desk.');
    } finally {
      setFollowUpLoading(false);
    }
  };

  const copyJsonLink = async () => {
    if (!item) return;
    try {
      await navigator.clipboard.writeText(getEventJsonUrl(item.id));
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const toggleSgpLeg = (spec: string) => {
    setSelectedSgpLegs((prev) =>
      prev.includes(spec) ? prev.filter((s) => s !== spec) : [...prev, spec].slice(0, 6)
    );
    setSgpResult(null);
    setSgpError(null);
  };

  const priceWorkerSgp = async () => {
    if (!item || selectedSgpLegs.length < 2 || sgpLoading) return;
    setSgpLoading(true);
    setSgpError(null);
    try {
      const res = await fetchWorkerSgp({
        eventId: item.id,
        legs: selectedSgpLegs,
        domain: item.domain,
      });
      setSgpResult(res);
      if (!res.ok && res.error) {
        setSgpError(res.error);
      }
    } catch (err) {
      setSgpError(err instanceof Error ? err.message : 'Unable to price SGP');
    } finally {
      setSgpLoading(false);
    }
  };

  const flattenedWorkerProps: Array<{
    bucket: WorkerPropBucketKey;
    bucketLabel: string;
    spec: string;
    row: WorkerPropRow;
  }> = [];
  if (item?.props) {
    for (const b of WORKER_PROP_BUCKETS) {
      const rows = Array.isArray(item.props[b.key]) ? item.props[b.key] : [];
      for (const row of rows) {
        flattenedWorkerProps.push({
          bucket: b.key,
          bucketLabel: b.label,
          spec: `${b.key}:${row.player}`,
          row,
        });
      }
    }
  }

  const p = item?.prediction;
  const wx = item?.context.weather;
  const marketMeta = item?.context.marketMeta;
  const matchup = item ? isMatchupItem(item) : false;

  // Pre-Render Assertion Guard: verify strict market_type alignment across card, bar, and rationale
  // plus EV vs odds break-even sign consistency before rendering any pick card.
  const cardMarketType = activeMarket?.market_type ?? activeMarketType;
  const barMarketType = activeMarket?.market_type ?? activeMarketType;
  const rationaleMarketType = activeMarket?.market_type ?? activeMarketType;
  const preRenderGuard =
    activeMarket && !activeMarket.locked
      ? validatePickCard({
          cardMarketType,
          barMarketType,
          rationaleMarketType,
          market: activeMarket,
          expectedMarketType: activeMarketType,
          eventState: item?.status?.state,
        })
      : null;
  const sportUnit =
    activeMarket?.scoring_unit || scoringUnitForSport(item?.sport || item?.league || item?.domain);
  const isExpiredOrLive = Boolean(
    item &&
      (item.audit?.isExpiredOrLive ||
        item.audit?.refusalGates?.includes('LIVE_OR_EXPIRED') ||
        isPregameCutoffExpired({
          startTs: item.startTs,
          start: item.start,
          statusState: item.status?.state,
          domain: item.domain,
        }))
  );
  const isSignMismatch = Boolean(
    item && (item.audit?.refusalGates?.includes('SIGN_MISMATCH') || item.odds?.signMismatch)
  );
  const auditBlocksBet = Boolean(
    item?.audit &&
      (item.audit.auditedStatus !== 'qualifies' || (item.audit.refusalGates?.length ?? 0) > 0)
  );
  const isMarketGated = Boolean(
    activeMarket?.locked || (item?.meta?.gatedMarkets && activeMarket?.model_prob == null)
  );
  const isFlaggedForReview = Boolean(
    !isMarketGated &&
      (!activeMarket || preRenderGuard?.flagged_for_review || activeMarket.validation?.flagged_for_review)
  );
  const haltSizing = isFlaggedForReview || isExpiredOrLive || isSignMismatch || auditBlocksBet;
  const displayVerdictLabel = isExpiredOrLive
    ? 'LIVE / EXPIRED'
    : isSignMismatch
      ? 'SIGN MISMATCH'
      : isFlaggedForReview
        ? 'REVIEW'
        : (activeMarket?.verdict || p?.verdict) === 'bet' && auditBlocksBet
          ? item?.audit?.auditedStatus === 'lean'
            ? 'LEAN'
            : 'PASS'
          : (activeMarket?.verdict || p?.verdict || 'pass').toUpperCase();
  const displayConvictionLabel = isExpiredOrLive
    ? 'Live / Expired — pre-game cutoff passed'
    : isSignMismatch
      ? 'Quarantined — spread/ML sign mismatch'
      : isFlaggedForReview
        ? 'Flagged for review'
        : activeMarket && isHighOrStrongConvictionBand(activeMarket.band) && preRenderGuard?.block_strong_conviction
          ? 'Flagged for review'
          : `${activeMarket?.band ?? p?.band ?? 'lean'} conviction`;
  const activeEdgeValue = activeMarket
    ? isLineDifferentialMarket(activeMarket.market_type)
      ? activeMarket.edge_pts
      : activeMarket.edge_pct
    : null;
  const isSpreadLike = Boolean(
    activeMarket &&
      (activeMarket.market_type === 'spread' ||
        activeMarket.market_type === 'asian_handicap' ||
        activeMarket.market_type === 'puck_line' ||
        activeMarket.market_type === 'run_line')
  );
  const fmtSignedVal = (v: number): string => (v > 0 ? `+${v.toFixed(1)}` : v.toFixed(1));

  return (
    <div
      className="fixed inset-0 z-50 flex items-end lg:items-stretch lg:justify-end bg-black/50 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={item ? formatHeadline(item) : 'Loading prediction'}
      onClick={onClose}
    >
      <div
        className="w-full lg:max-w-2xl bg-white dark:bg-[#06080D] rounded-t-3xl lg:rounded-none lg:border-l border-t lg:border-t-0 border-stone-200 dark:border-white/[0.08] max-h-[92vh] lg:max-h-full lg:h-full flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile grab handle */}
        <div className="lg:hidden pt-3 pb-1 flex justify-center shrink-0">
          <div className="w-10 h-1.5 rounded-full bg-stone-300 dark:bg-zinc-700" />
        </div>

        {/* Sticky reader top bar */}
        <div className="flex items-center justify-between gap-2 px-4 sm:px-6 py-3 border-b border-stone-200 dark:border-white/[0.08] shrink-0">
          <div className="min-w-0 text-xs text-stone-500 dark:text-zinc-400 truncate">
            {item ? (
              <>
                <span className="font-medium text-stone-800 dark:text-zinc-200">
                  {item.domainLabel}
                </span>
                <span className="mx-1.5" aria-hidden="true">
                  ·
                </span>
                <span>{item.leagueName}</span>
                {item.region && (
                  <>
                    <span className="mx-1.5" aria-hidden="true">
                      ·
                    </span>
                    <span>{item.region}</span>
                  </>
                )}
              </>
            ) : (
              'Loading signal breakdown…'
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {item && (
              <>
                <button
                  type="button"
                  onClick={() => onToggleRead(item.id)}
                  aria-label={isRead ? 'Mark as unread' : 'Mark as read'}
                  title={isRead ? 'Mark as unread' : 'Mark as read'}
                  className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-stone-500 hover:text-stone-900 dark:text-zinc-400 dark:hover:text-white hover:bg-stone-100 dark:hover:bg-white/[0.06] transition-colors"
                >
                  <MailOpen className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onToggleSave(item)}
                  aria-label={isSaved ? 'Remove from saved' : 'Save item'}
                  aria-pressed={isSaved}
                  className={`min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg transition-colors hover:bg-stone-100 dark:hover:bg-white/[0.06] ${
                    isSaved
                      ? 'text-emerald-700 dark:text-[#B8FF01]'
                      : 'text-stone-500 hover:text-stone-900 dark:text-zinc-400 dark:hover:text-white'
                  }`}
                >
                  <Bookmark className="w-4 h-4" fill={isSaved ? 'currentColor' : 'none'} />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close reader"
              className="min-h-[44px] min-w-[44px] -mr-1.5 inline-flex items-center justify-center rounded-lg text-stone-500 hover:text-stone-900 dark:text-zinc-400 dark:hover:text-white hover:bg-stone-100 dark:hover:bg-white/[0.06] transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Scrollable article body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-6 pb-safe">
          {loadingItem || !item || !p ? (
            <div className="space-y-4 py-6">
              <div className="h-7 w-3/4 rounded bg-stone-200 dark:bg-[#0E131F] animate-pulse" />
              <div className="h-24 rounded-2xl bg-stone-100 dark:bg-[#0E131F] animate-pulse" />
              <div className="h-40 rounded-2xl bg-stone-100 dark:bg-[#0E131F] animate-pulse" />
            </div>
          ) : (
            <>
              {/* Headline & Timing */}
              <div>
                <h2 className="font-display text-2xl sm:text-[26px] font-bold leading-tight text-stone-950 dark:text-white">
                  {formatHeadline(item)}
                </h2>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-2 text-xs text-stone-500 dark:text-zinc-400">
                  <time className="font-mono tabular-nums">
                    {formatAbsoluteTime(item.start, item.startTs)} ({formatRelativeStart(item.start, item.startTs)})
                  </time>
                  <span aria-hidden="true">·</span>
                  <span>{item.status.detail}</span>
                  {item.venue?.name && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        {item.venue.name}
                        {item.venue.city ? `, ${item.venue.city}` : ''}
                      </span>
                    </>
                  )}
                </div>

                {/* Matchup teams row */}
                {matchup && (
                  <div className="grid grid-cols-2 gap-3 mt-4 pt-4 border-t border-stone-200 dark:border-white/[0.08]">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <TeamAvatar
                        name={item.away.name}
                        logo={item.away.logo}
                        abbr={item.away.abbr}
                        size="md"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-stone-900 dark:text-zinc-100 truncate">
                          {item.away.name}
                        </p>
                        <p className="text-xs font-mono tabular-nums text-stone-500 dark:text-zinc-400">
                          Away{item.away.record ? ` · ${item.away.record}` : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 min-w-0">
                      <TeamAvatar
                        name={item.home.name}
                        logo={item.home.logo}
                        abbr={item.home.abbr}
                        size="md"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-stone-900 dark:text-zinc-100 truncate">
                          {item.home.name}
                        </p>
                        <p className="text-xs font-mono tabular-nums text-stone-500 dark:text-zinc-400">
                          Home{item.home.record ? ` · ${item.home.record}` : ''}
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Primary Forecast Callout Surface — strictly bound to markets[activeMarketType] or paywall gate */}
              {(() => {
                const convictionVal =
                  item.convictionIndex ??
                  activeMarket?.confidence ??
                  p.confidence ??
                  70;
                const derivedTier =
                  item.requiredTier ??
                  (convictionVal >= 90 ? 'apex' : convictionVal >= 80 ? 'sharp' : 'clubhouse');
                const isItemLocked = item.locked === true;

                if (isItemLocked) {
                  return (
                    <section
                      aria-label="Paywall protected intelligence report"
                      className="p-4 sm:p-5 rounded-2xl bg-[#0E131F] text-[#F4F6FA] border border-white/[0.08] space-y-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-[#B8FF01]">
                          <Lock className="w-3.5 h-3.5" />
                          <span>Paywall Protected Intelligence Report</span>
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-md border font-mono text-[11px] font-semibold uppercase ${
                            derivedTier === 'apex'
                              ? 'border-[#FFB800]/50 bg-[#FFB800]/10 text-[#FFB800]'
                              : derivedTier === 'sharp'
                                ? 'border-[#B8FF01]/50 bg-[#B8FF01]/10 text-[#B8FF01]'
                                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                          }`}
                        >
                          Conviction {convictionVal} · {derivedTier}
                        </span>
                      </div>

                      <p className="text-sm text-zinc-200 leading-relaxed">
                        {item.teaserHook ||
                          'Target side, executable line, calibrated probability, Kelly stake sizing, and full Why Intelligence Report are server-redacted until unlocked.'}
                      </p>

                      {item.sourceCatalystTags && item.sourceCatalystTags.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {item.sourceCatalystTags.map((tag) => (
                            <span
                              key={tag}
                              className="px-2 py-0.5 rounded-md border border-white/[0.08] bg-[#06080D] font-mono text-[11px] text-zinc-300"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}

                      {onUnlockRelease && (
                        <div className="pt-1 flex flex-wrap items-center gap-3">
                          <button
                            type="button"
                            onClick={() =>
                              onUnlockRelease(item.id, convictionVal, formatHeadline(item))
                            }
                            className="min-h-[40px] inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#B8FF01] hover:bg-[#C8FF33] text-[#06080D] shadow-[0_0_24px_rgba(184,255,1,0.22)] text-xs font-bold transition-colors whitespace-nowrap"
                          >
                            <Lock className="w-3.5 h-3.5" />
                            <span>Unlock &ldquo;The Why&rdquo; Intelligence Report</span>
                          </button>
                          <span className="text-[11px] font-mono text-zinc-400">
                            Informational analytics only (not a sportsbook or financial advice).
                          </span>
                        </div>
                      )}
                    </section>
                  );
                }

                return (
                  <section
                    aria-label="Forecast summary"
                    data-market-type={cardMarketType}
                    className="p-4 sm:p-5 rounded-2xl bg-stone-100/80 dark:bg-[#0E131F] border border-stone-200 dark:border-white/[0.08] space-y-4"
                  >
                {/* Market-scoped selector (defaults strictly to selected_pick.market_type, never mixes markets) */}
                {availableMarketTypes.length > 1 && (
                  <div
                    role="tablist"
                    aria-label="Isolated market views"
                    className="flex flex-wrap items-center gap-1.5 pb-3 border-b border-stone-200 dark:border-white/[0.08]"
                  >
                    {availableMarketTypes.map((mType) => {
                      const isActive = mType === activeMarketType;
                      const isPrimary = mType === selectedPickType;
                      return (
                        <button
                          key={mType}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          onClick={() => switchMarketTab(mType)}
                          className={`min-h-[32px] px-2.5 py-1 rounded-md text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                            isActive
                              ? 'bg-stone-900 dark:bg-[#B8FF01] text-white dark:text-[#06080D] dark:font-semibold'
                              : 'bg-white/80 dark:bg-[#06080D] text-stone-600 dark:text-zinc-400 border border-stone-200 dark:border-white/[0.08] hover:text-stone-900 dark:hover:text-zinc-100'
                          }`}
                        >
                          {mType}
                          {isPrimary ? ' · Pick' : ''}
                        </button>
                      );
                    })}
                  </div>
                )}

                {!activeMarket ? (
                  <div className="rounded-lg border border-amber-300/80 dark:border-amber-500/40 bg-amber-50/80 dark:bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-semibold">Flagged for review — missing {activeMarketType} market payload</p>
                      <p className="mt-0.5">
                        Market isolation blocked fallback to moneyline metrics.
                      </p>
                    </div>
                  </div>
                ) : isMarketGated ? (
                  <div className="space-y-3.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div>
                        <p className="text-xs text-stone-500 dark:text-zinc-400 capitalize">
                          {activeMarket.market_type} forecast · {displayVerdictLabel}
                        </p>
                        <p className="font-display text-xl font-bold text-stone-950 dark:text-zinc-50 mt-0.5">
                          {activeMarket.selection || item.selected_pick?.selection || p?.pickName || 'Selected Pick'}{' '}
                          <span className="font-mono text-base font-medium text-stone-600 dark:text-zinc-300">
                            {activeMarket.american || p?.american || 'No live line'}
                          </span>
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-mono tabular-nums text-2xl font-bold leading-none text-emerald-700 dark:text-emerald-400">
                          {activeMarket.confidence ?? p?.confidence ?? 50}
                          <span className="text-sm font-normal text-stone-500 dark:text-zinc-400">
                            /100
                          </span>
                        </p>
                        <p className="text-xs capitalize mt-0.5 text-stone-600 dark:text-zinc-400">
                          {displayConvictionLabel}
                        </p>
                      </div>
                    </div>

                    {p?.impliedProb != null && (
                      <div className="flex items-center justify-between text-xs font-mono tabular-nums text-stone-600 dark:text-zinc-400 pt-2 border-t border-stone-200 dark:border-white/[0.08]">
                        <span>Baseline De-vigged Market</span>
                        <span>{formatPercent(p.impliedProb, 1)}</span>
                      </div>
                    )}

                    <div className="p-3.5 rounded-xl bg-[#06080D] text-zinc-200 border border-white/[0.08] space-y-2.5 text-xs">
                      <div className="inline-flex items-center gap-1.5 font-mono font-semibold uppercase tracking-wider text-[#B8FF01]">
                        <Lock className="w-3.5 h-3.5" />
                        <span>Pro Markets Locked ({activeMarket.market_type})</span>
                      </div>
                      <p className="text-zinc-300 leading-relaxed">
                        Calibrated edge %, expected value, Kelly stake sizing, secondary +EV alternatives, and full signal breakdown require Pro access.
                      </p>
                      {onUnlockRelease && (
                        <button
                          type="button"
                          onClick={() =>
                            onUnlockRelease(item.id, convictionVal, formatHeadline(item))
                          }
                          className="min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#B8FF01] hover:bg-[#C8FF33] text-[#06080D] font-bold transition-colors whitespace-nowrap"
                        >
                          <Lock className="w-3.5 h-3.5" />
                          <span>Unlock Pro Market Analysis</span>
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div>
                        <p className="text-xs text-stone-500 dark:text-zinc-400 capitalize">
                          {activeMarket.market_type} forecast · {displayVerdictLabel}
                        </p>
                        <p className="font-display text-xl font-bold text-stone-950 dark:text-zinc-50 mt-0.5">
                          {activeMarket.selection || item.selected_pick?.selection || p?.pickName}{' '}
                          <span className="font-mono text-base font-medium text-stone-600 dark:text-zinc-300">
                            {activeMarket.american || 'No live line'}
                          </span>
                        </p>
                        {isLineDifferentialMarket(activeMarket.market_type) &&
                          activeMarket.projected_value != null &&
                          activeMarket.posted_line != null && (
                            <p className="text-xs font-mono tabular-nums text-stone-500 dark:text-zinc-400 mt-1">
                              {isSpreadLike
                                ? `Selected projected margin ${fmtSignedVal(activeMarket.projected_value)} ${sportUnit} (${activeMarket.projected_value < 0 ? 'projected loss' : 'projected win'}) vs Posted ${fmtSignedVal(activeMarket.posted_line)} ${sportUnit}`
                                : `Projected ${activeMarket.projected_value.toFixed(1)} ${sportUnit} vs Posted ${activeMarket.posted_line.toFixed(1)} ${sportUnit}`}
                              {activeMarket.push_prob != null && activeMarket.push_prob > 0.001
                                ? ` · Push ${(activeMarket.push_prob * 100).toFixed(1)}%`
                                : ''}
                            </p>
                          )}
                      </div>

                      <div className="text-right">
                        <p
                          className={`font-mono tabular-nums text-2xl font-bold leading-none ${
                            haltSizing
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {activeMarket.confidence ?? p?.confidence ?? 0}
                          <span className="text-sm font-normal text-stone-500 dark:text-zinc-400">
                            /100
                          </span>
                        </p>
                        <p
                          className={`text-xs capitalize mt-0.5 ${
                            haltSizing
                              ? 'font-semibold text-amber-700 dark:text-amber-400'
                              : 'text-stone-600 dark:text-zinc-400'
                          }`}
                        >
                          {displayConvictionLabel}
                        </p>
                      </div>
                    </div>

                    {/* Pre-Render Assertion Guard & Post-Gate Refusal Alert */}
                    {(isFlaggedForReview || isExpiredOrLive || isSignMismatch || ((item.audit?.refusalGates?.length ?? 0) > 0)) && (
                      <div
                        role="alert"
                        className="rounded-lg border border-amber-300/80 dark:border-amber-500/40 bg-amber-50/80 dark:bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200 space-y-1"
                      >
                        <div className="flex items-center gap-1.5 font-semibold">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {isExpiredOrLive
                              ? 'Event started or within 60s cutoff — pre-game line expired (0.0u)'
                              : isSignMismatch
                                ? 'Quarantined (SIGN_MISMATCH) — spread sign contradicts moneyline favorite'
                                : isFlaggedForReview
                                  ? 'Pre-render assertion failed — conviction downgraded & flagged for review'
                                  : `Post-gate refusal active (${(item.audit?.refusalGates || []).join(', ')}) — BET suppressed`}
                          </span>
                        </div>
                        <ul className="space-y-0.5 pl-5 list-disc">
                          {(preRenderGuard?.reasons || []).map((reason, idx) => (
                            <li key={`pre-${idx}`}>{reason}</li>
                          ))}
                          {(item.audit?.refusalReasons || []).map((reason, idx) => (
                            <li key={`aud-${idx}`}>{reason}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {/* Model vs Market bar — strictly bound to activeMarket */}
                    <div className="space-y-1.5" data-market-type={barMarketType}>
                      <div className="flex items-center justify-between text-xs font-mono tabular-nums text-stone-600 dark:text-zinc-400">
                        <span>
                          Model ({activeMarket.market_type}) {formatPercent(activeMarket.model_prob, 1)}
                        </span>
                        <span>
                          {activeMarket.market_devigged_prob != null
                            ? `De-vigged Market ${formatPercent(activeMarket.market_devigged_prob, 1)}`
                            : 'Model-only estimate'}
                        </span>
                      </div>
                      <div className="relative h-2 rounded-full bg-stone-200 dark:bg-[#06080D] overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            isFlaggedForReview
                              ? 'bg-amber-600 dark:bg-amber-400'
                              : 'bg-emerald-600 dark:bg-[#B8FF01]'
                          }`}
                          style={{
                            width: `${Math.round(Math.min(100, Math.max(2, (activeMarket.model_prob ?? 0.5) * 100)))}%`,
                          }}
                        />
                        {activeMarket.market_devigged_prob != null && (
                          <div
                            title={`Market de-vigged ${formatPercent(activeMarket.market_devigged_prob, 1)}`}
                            className="absolute top-0 bottom-0 w-0.5 bg-stone-900 dark:bg-white"
                            style={{ left: `${Math.round(activeMarket.market_devigged_prob * 100)}%` }}
                          />
                        )}
                      </div>
                    </div>

                    {/* Key quantitative stats — conditional units (pts for spread/total, % for prob/EV) */}
                    <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-stone-200 dark:border-white/[0.08]">
                      <div>
                        <dt className="text-xs text-stone-500 dark:text-zinc-400">
                          {isLineDifferentialMarket(activeMarket.market_type) ? 'Line edge' : 'Prob edge'}
                        </dt>
                        <dd
                          className={`font-mono tabular-nums text-sm font-semibold mt-0.5 ${
                            activeEdgeValue != null && activeEdgeValue > 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : activeEdgeValue != null && activeEdgeValue < 0
                                ? 'text-rose-700 dark:text-rose-400'
                                : 'text-stone-900 dark:text-zinc-100'
                          }`}
                        >
                          {formatMarketEdge(activeMarket, 1, item.sport || item.league || item.domain)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-stone-500 dark:text-zinc-400">Expected value</dt>
                        <dd
                          className={`font-mono tabular-nums text-sm font-semibold mt-0.5 ${
                            activeMarket.ev_pct != null && activeMarket.ev_pct > 0 && !haltSizing
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : activeMarket.ev_pct != null && activeMarket.ev_pct < 0
                                ? 'text-rose-700 dark:text-rose-400'
                                : 'text-stone-900 dark:text-zinc-100'
                          }`}
                        >
                          {formatSignedPctNumber(activeMarket.ev_pct, 1)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-stone-500 dark:text-zinc-400">Kelly stake</dt>
                        <dd className="font-mono tabular-nums text-sm font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                          {haltSizing
                            ? '0.0u'
                            : activeMarket.stake_units
                              ? `${activeMarket.stake_units.toFixed(1)}u`
                              : '0.0u'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-stone-500 dark:text-zinc-400">Data quality</dt>
                        <dd className="font-mono tabular-nums text-sm font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                          {formatPercent(activeMarket.data_quality ?? p?.dataQuality, 0)}
                        </dd>
                      </div>
                    </dl>
                  </>
                )}
                  </section>
                );
              })()}

              {/* Unlocked "The Why" Intelligence Report */}
              {!item.locked && item.whyReport && (
                <section
                  aria-label="The Why Intelligence Report"
                  className="rounded-2xl border border-emerald-500/30 bg-emerald-500/[0.06] dark:bg-emerald-500/10 p-4 space-y-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>The Why · Intelligence Report</span>
                    </div>
                    <span className="font-mono text-[11px] text-stone-500 dark:text-zinc-400 uppercase">
                      Conviction {item.whyReport.convictionIndex} · {item.whyReport.tier}
                    </span>
                  </div>
                  <p className="text-sm font-semibold text-stone-900 dark:text-zinc-100">
                    {item.whyReport.headline}
                  </p>
                  <ul className="space-y-1.5 text-stone-700 dark:text-zinc-200 leading-relaxed">
                    {item.whyReport.matchupSynthesis.map((line, idx) => (
                      <li key={idx} className="flex gap-2">
                        <span className="font-mono text-emerald-600 dark:text-emerald-400 shrink-0">•</span>
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="pt-2 border-t border-emerald-500/20 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-stone-600 dark:text-zinc-400">
                    <span className="inline-flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      <span>{item.whyReport.rlPolicyTrigger}</span>
                    </span>
                    {item.whyReport.provenanceChain.length > 0 && (
                      <span>{item.whyReport.provenanceChain.join(' · ')}</span>
                    )}
                  </div>
                </section>
              )}

              {/* Live Predictive Intelligence (Gemini Live Grounding + DeepSeek Quant Audit) */}
              <section
                aria-label="Live predictive intelligence"
                className="space-y-3.5 pt-1"
              >
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div>
                    <h3 className="font-display text-base font-semibold text-stone-900 dark:text-zinc-100">
                      Live Predictive Intelligence
                    </h3>
                    <p className="text-xs text-stone-500 dark:text-zinc-400">
                      Gemini live web grounding · DeepSeek quantitative edge audit
                      {liveMover ? ' · Active SSE mover included' : ''}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => void requestIntelligence()}
                    disabled={insightLoading}
                    className="min-h-[40px] inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-stone-900 dark:bg-[#B8FF01] text-white dark:text-[#06080D] text-xs font-bold hover:bg-stone-800 dark:hover:bg-[#C8FF33] dark:shadow-[0_0_24px_rgba(184,255,1,0.22)] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${insightLoading ? 'animate-spin' : ''}`} />
                    <span>
                      {insightLoading
                        ? 'Analyzing…'
                        : insight
                          ? 'Refresh Analysis'
                          : 'Analyze Event'}
                    </span>
                  </button>
                </div>

                {/* Engine Mode Segmented Control */}
                <div
                  role="radiogroup"
                  aria-label="Event analysis engine"
                  className="inline-flex items-center gap-1 p-1 rounded-xl bg-stone-100 dark:bg-[#0E131F] dark:border dark:border-white/[0.08]"
                >
                  {(
                    [
                      { key: 'dual', label: 'Dual Engine' },
                      { key: 'gemini', label: 'Gemini Live' },
                      { key: 'deepseek', label: 'DeepSeek Quant' },
                    ] as const
                  ).map((opt) => {
                    const active = engineMode === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => setEngineMode(opt.key)}
                        className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                          active
                            ? 'bg-white dark:bg-[#B8FF01] text-stone-950 dark:text-[#06080D] dark:font-semibold shadow-xs'
                            : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                {insightLoading && (
                  <div className="p-4 rounded-2xl bg-stone-50 dark:bg-[#0E131F] border border-stone-200 dark:border-white/[0.08] space-y-2.5 animate-pulse">
                    <div className="h-3 w-2/3 rounded bg-stone-200 dark:bg-white/10" />
                    <div className="h-4 w-full rounded bg-stone-200 dark:bg-white/10" />
                    <div className="h-14 w-full rounded bg-stone-200/70 dark:bg-white/[0.06]" />
                  </div>
                )}

                {insightError && (
                  <p className="text-xs text-rose-700 dark:text-rose-400 leading-relaxed">
                    {insightError}
                  </p>
                )}

                {insight && !insightLoading && insight.locked && (
                  <div className="p-4 rounded-2xl bg-[#0E131F] text-[#F4F6FA] border border-white/[0.08] space-y-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-[#B8FF01]">
                        <Lock className="w-3.5 h-3.5" />
                        <span>{insight.headlineVerdict}</span>
                      </span>
                      {insight.convictionIndex != null && (
                        <span className="font-mono text-zinc-400 uppercase">
                          Conviction {insight.convictionIndex} · {insight.requiredTier || 'sharp'}
                        </span>
                      )}
                    </div>
                    <p className="text-zinc-300 leading-relaxed">
                      {insight.teaserHook || insight.liveBrief}
                    </p>
                    {onUnlockRelease && (
                      <button
                        type="button"
                        onClick={() =>
                          onUnlockRelease(
                            item.id,
                            insight.convictionIndex ?? item.convictionIndex ?? 70,
                            formatHeadline(item),
                          )
                        }
                        className="min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#B8FF01] hover:bg-[#C8FF33] text-[#06080D] font-bold transition-colors whitespace-nowrap"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        <span>Unlock &ldquo;The Why&rdquo;</span>
                      </button>
                    )}
                  </div>
                )}

                {insight && !insightLoading && !insight.locked && (
                  <div className="p-4 rounded-2xl bg-stone-50 dark:bg-[#0E131F] border border-stone-200 dark:border-white/[0.08] space-y-4">
                    {/* Partial provider notes if one provider had an error */}
                    {(insight.providers.gemini.error || insight.providers.deepseek.error) && (
                      <div className="text-xs text-amber-800 dark:text-amber-300 space-y-0.5 pb-2 border-b border-stone-200 dark:border-white/[0.08]">
                        {insight.providers.gemini.error && (
                          <p>Gemini note: {insight.providers.gemini.error}</p>
                        )}
                        {insight.providers.deepseek.error && (
                          <p>DeepSeek note: {insight.providers.deepseek.error}</p>
                        )}
                      </div>
                    )}

                    {/* Unified Verdict Row */}
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className={`font-mono font-semibold uppercase tracking-wide ${eventActionTone(insight.action)}`}>
                          {insight.action}
                        </span>
                        <span className="font-mono tabular-nums text-stone-500 dark:text-zinc-400">
                          {[
                            insight.providers.gemini.used ? 'Gemini' : null,
                            insight.providers.deepseek.used
                              ? `DeepSeek ${insight.providers.deepseek.model === 'deepseek-reasoner' ? 'R1' : 'Chat'}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' + ')}
                        </span>
                      </div>
                      <p className="text-sm font-semibold text-stone-950 dark:text-zinc-50 leading-snug">
                        {insight.headlineVerdict}
                      </p>
                    </div>

                    {/* Calibrated Action Parameters */}
                    <dl className="grid grid-cols-3 gap-3 py-3 border-y border-stone-200 dark:border-white/[0.08] text-xs">
                      <div>
                        <dt className="text-stone-500 dark:text-zinc-400">Calibrated prob</dt>
                        <dd className="font-mono tabular-nums font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                          {insight.calibratedProb != null
                            ? formatPercent(insight.calibratedProb, 1)
                            : formatPercent(activeMarket?.model_prob ?? p.prob, 1)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-stone-500 dark:text-zinc-400">Entry guardrail</dt>
                        <dd className="font-mono tabular-nums font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                          {insight.entryGuardrail}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-stone-500 dark:text-zinc-400">Suggested stake</dt>
                        <dd className="font-mono tabular-nums font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                          {insight.recommendedStake}
                        </dd>
                      </div>
                    </dl>

                    {/* Gemini Real-Time Web Catalyst Check */}
                    {(insight.liveBrief || insight.catalysts.length > 0) && (
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-stone-800 dark:text-zinc-200">
                            Live Web Catalyst Check (Gemini)
                          </span>
                          <span className={`font-mono font-medium ${sentimentTone(insight.sentimentShift)}`}>
                            {insight.sentimentShift}
                          </span>
                        </div>
                        {insight.liveBrief && (
                          <p className="text-sm leading-relaxed text-stone-700 dark:text-zinc-300">
                            {insight.liveBrief}
                          </p>
                        )}
                        {insight.catalysts.length > 0 && (
                          <ul className="space-y-1.5 text-xs text-stone-600 dark:text-zinc-400">
                            {insight.catalysts.map((c, idx) => (
                              <li key={idx}>
                                <span className="font-medium text-stone-800 dark:text-zinc-200">
                                  {c.headline}
                                </span>{' '}
                                <span className="font-mono text-[11px] text-stone-500 dark:text-zinc-500">
                                  ({c.impact})
                                </span>
                                {c.detail ? ` — ${c.detail}` : ''}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}

                    {/* DeepSeek Quantitative Edge Audit & Risk Matrix */}
                    {(insight.edgeAudit || insight.bullCase || insight.bearCase) && (
                      <div className="space-y-2.5 pt-3 border-t border-stone-200 dark:border-white/[0.08]">
                        <p className="text-xs font-semibold text-stone-800 dark:text-zinc-200">
                          Quantitative Audit &amp; Stress Test (DeepSeek)
                        </p>
                        {insight.edgeAudit && (
                          <p className="text-sm leading-relaxed text-stone-700 dark:text-zinc-300">
                            {insight.edgeAudit}
                          </p>
                        )}
                        {(insight.bullCase || insight.bearCase) && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 text-xs leading-relaxed">
                            {insight.bullCase && (
                              <div>
                                <p className="font-semibold text-emerald-700 dark:text-emerald-400 mb-0.5">
                                  Primary Edge Driver
                                </p>
                                <p className="text-stone-600 dark:text-zinc-400">{insight.bullCase}</p>
                              </div>
                            )}
                            {insight.bearCase && (
                              <div>
                                <p className="font-semibold text-rose-700 dark:text-rose-400 mb-0.5">
                                  Contrarian Risk
                                </p>
                                <p className="text-stone-600 dark:text-zinc-400">{insight.bearCase}</p>
                              </div>
                            )}
                          </div>
                        )}
                        {insight.invalidationTrigger && (
                          <p className="text-xs text-stone-600 dark:text-zinc-400 pt-1">
                            <span className="font-medium text-stone-800 dark:text-zinc-200">
                              Invalidation trigger:{' '}
                            </span>
                            {insight.invalidationTrigger}
                          </p>
                        )}
                      </div>
                    )}

                    {/* Optional DeepSeek Chain-of-Thought Disclosure */}
                    {insight.deepseekReasoning && (
                      <div className="pt-2 border-t border-stone-200 dark:border-white/[0.08]">
                        <button
                          type="button"
                          onClick={() => setShowReasoning((v) => !v)}
                          className="text-xs font-medium text-stone-600 dark:text-zinc-400 hover:text-stone-950 dark:hover:text-zinc-100 inline-flex items-center gap-1"
                        >
                          {showReasoning ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {showReasoning ? 'Hide DeepSeek reasoning' : 'Show DeepSeek reasoning'}
                          </span>
                        </button>
                        {showReasoning && (
                          <pre className="mt-2 p-3 rounded-xl bg-white dark:bg-[#06080D] border border-stone-200 dark:border-white/[0.08] text-xs font-mono leading-relaxed text-stone-600 dark:text-zinc-300 whitespace-pre-wrap max-h-60 overflow-y-auto">
                            {insight.deepseekReasoning}
                          </pre>
                        )}
                      </div>
                    )}

                    {/* Verified Web Sources from Gemini Search */}
                    {insight.groundingSources.length > 0 && (
                      <div className="pt-2 border-t border-stone-200 dark:border-white/[0.08] space-y-1">
                        <p className="text-[11px] font-medium text-stone-500 dark:text-zinc-400">
                          Grounded web sources
                        </p>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-600 dark:text-zinc-400">
                          {insight.groundingSources
                            .filter((src) => isSafeHttpUrl(src.uri))
                            .map((src) => (
                              <a
                                key={src.uri}
                                href={src.uri}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 underline decoration-stone-300 dark:decoration-zinc-700 underline-offset-2 hover:text-emerald-700 dark:hover:text-[#B8FF01]"
                              >
                                <span className="truncate max-w-[210px]">{src.title}</span>
                                <ExternalLink className="w-3 h-3 shrink-0" />
                              </a>
                            ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Event-Scoped Follow-Up Question */}
                <form onSubmit={(e) => void submitFollowUp(e)} className="flex items-center gap-2 pt-1">
                  <input
                    type="text"
                    value={followUp}
                    onChange={(e) => setFollowUp(e.target.value)}
                    maxLength={500}
                    placeholder="Ask a follow-up on this event (e.g., break-even odds or injury impact)…"
                    aria-label="Ask a follow-up question about this event"
                    className="flex-1 min-w-0 min-h-[42px] px-3 rounded-xl bg-stone-100 dark:bg-[#0E131F] border border-transparent dark:border-white/[0.1] focus:border-stone-300 dark:focus:border-[#B8FF01]/50 text-xs text-stone-900 dark:text-[#F4F6FA] placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={followUpLoading || !followUp.trim()}
                    className="min-h-[42px] inline-flex items-center gap-1.5 px-3.5 rounded-xl border border-stone-300 dark:border-white/15 bg-white dark:bg-[#0E131F] text-xs font-medium text-stone-800 dark:text-zinc-200 hover:bg-stone-100 dark:hover:border-white/30 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{followUpLoading ? 'Asking…' : 'Ask'}</span>
                  </button>
                </form>

                {followUpError && (
                  <p className="text-xs text-rose-700 dark:text-rose-400">{followUpError}</p>
                )}

                {followUpAnswer && (
                  <div className="p-3.5 rounded-2xl bg-stone-50 dark:bg-[#0E131F] border border-stone-200 dark:border-white/[0.08] text-xs leading-relaxed text-stone-800 dark:text-zinc-200 space-y-2">
                    <div className="whitespace-pre-wrap">{followUpAnswer.answer}</div>
                    {followUpAnswer.keyTakeaways.length > 0 && (
                      <ul className="space-y-1 pt-2 border-t border-stone-200 dark:border-white/[0.08] text-stone-600 dark:text-zinc-400">
                        {followUpAnswer.keyTakeaways.map((t, i) => (
                          <li key={i}>· {t}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </section>

              {/* Model Reasoning — strictly scoped to activeMarket.rationale */}
              {activeMarket && !isMarketGated && (activeMarket.rationale?.length ?? 0) > 0 && (
                <section
                  aria-label="Model reasoning"
                  data-market-type={rationaleMarketType}
                  className="space-y-2"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="font-display text-base font-semibold text-stone-900 dark:text-zinc-100">
                      Why This Pick
                    </h3>
                    <span className="text-[11px] font-mono uppercase tracking-wide text-stone-500 dark:text-zinc-400">
                      {activeMarket.market_type} only
                    </span>
                  </div>
                  <ul className="space-y-2 text-sm leading-relaxed text-stone-700 dark:text-zinc-300">
                    {(activeMarket.rationale || []).map((line, idx) => (
                      <li key={idx} className="flex gap-2.5">
                        <span
                          aria-hidden="true"
                          className="font-mono text-xs text-stone-400 dark:text-zinc-500 pt-1 shrink-0"
                        >
                          {String(idx + 1).padStart(2, '0')}.
                        </span>
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {/* Signal Breakdown Table — strictly filtered to activeMarket.signals */}
              {activeMarket && !isMarketGated && (activeMarket.signals?.length ?? 0) > 0 && (
                <section
                  aria-label="Signal breakdown"
                  data-market-type={activeMarket.market_type}
                  className="space-y-2"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="font-display text-base font-semibold text-stone-900 dark:text-zinc-100">
                      Signal Breakdown
                    </h3>
                    <span className="text-[11px] font-mono uppercase tracking-wide text-stone-500 dark:text-zinc-400">
                      {activeMarket.market_type} features
                    </span>
                  </div>
                  <div className="overflow-x-auto border-t border-stone-200 dark:border-white/[0.08]">
                    <table className="w-full text-left border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-stone-200 dark:border-white/[0.08] text-xs text-stone-500 dark:text-zinc-400">
                          <th className="py-2 pr-3 font-medium">Signal</th>
                          <th className="py-2 px-2 font-medium text-right">Direction</th>
                          <th className="py-2 pl-3 font-medium">Notes</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                        {(activeMarket.signals || []).map((sig) => (
                          <tr key={sig.key} className="align-top">
                            <td className="py-2.5 pr-3 font-medium text-stone-900 dark:text-zinc-100 whitespace-nowrap">
                              {sig.label}
                            </td>
                            <td className="py-2.5 px-2 font-mono tabular-nums text-right text-stone-700 dark:text-zinc-300 whitespace-nowrap uppercase text-xs">
                              {sig.prob != null ? formatPercent(sig.prob, 0) : sig.agree || '—'}
                            </td>
                            <td className="py-2.5 pl-3 text-xs leading-relaxed text-stone-600 dark:text-zinc-400">
                              <p>{sig.detail}</p>
                              {sig.samples && sig.samples.length > 0 && (
                                <p className="mt-1 text-stone-500 dark:text-zinc-500">
                                  {sig.samples.slice(0, 2).map(formatSample).join(' · ')}
                                </p>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {/* Polymarket / Event Market Metadata */}
              {marketMeta && (
                <section aria-label="Market liquidity" className="space-y-2">
                  <h3 className="font-display text-base font-semibold text-stone-900 dark:text-zinc-100">
                    Market Depth
                  </h3>
                  <dl className="grid grid-cols-3 gap-3 text-xs border-y border-stone-200 dark:border-white/[0.08] py-3">
                    <div>
                      <dt className="text-stone-500 dark:text-zinc-400">24h volume</dt>
                      <dd className="font-mono tabular-nums text-sm font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                        ${Math.round(marketMeta.volume24h || 0).toLocaleString()}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-stone-500 dark:text-zinc-400">Liquidity</dt>
                      <dd className="font-mono tabular-nums text-sm font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                        ${Math.round(marketMeta.liquidity || 0).toLocaleString()}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-stone-500 dark:text-zinc-400">24h move</dt>
                      <dd className="font-mono tabular-nums text-sm font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                        {formatSignedPoints(marketMeta.move24h ?? 0, 1)}
                      </dd>
                    </div>
                  </dl>
                  {marketMeta.description && (
                    <p className="text-sm text-stone-600 dark:text-zinc-400 leading-relaxed">
                      {marketMeta.description}
                    </p>
                  )}
                </section>
              )}

              {/* Weather & Availability */}
              {(wx || item.context.injuries.length > 0) && (
                <section aria-label="Conditions and injuries" className="space-y-4">
                  {wx && (
                    <div>
                      <h3 className="font-display text-base font-semibold text-stone-900 dark:text-zinc-100 mb-1">
                        Venue Weather
                      </h3>
                      <p className="text-sm text-stone-600 dark:text-zinc-400 font-mono tabular-nums">
                        {[
                          wx.code != null ? WX_LABELS[wx.code] || `Code ${wx.code}` : null,
                          wx.tempC != null ? `${Math.round(wx.tempC)}°C` : null,
                          wx.windKph != null ? `${Math.round(wx.windKph)} kph wind` : null,
                          wx.precipMm != null ? `${wx.precipMm} mm precip` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                  )}

                  {item.context.injuries.length > 0 && (
                    <div>
                      <h3 className="font-display text-base font-semibold text-stone-900 dark:text-zinc-100 mb-1.5">
                        Availability &amp; Injuries
                      </h3>
                      <ul className="space-y-1 text-sm text-stone-600 dark:text-zinc-400">
                        {item.context.injuries.slice(0, 6).map((inj, idx) => (
                          <li key={idx}>
                            <span className="font-medium text-stone-800 dark:text-zinc-200">
                              {inj.player || 'Player'}
                            </span>
                            {inj.team ? ` (${inj.team})` : ''} — {inj.status || 'Listed'}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </section>
              )}

              {/* Second-Book Divergence & Kalshi Cross-Venue Anchor (moneyline-scoped only) */}
              {activeMarketType === 'moneyline' && (item.odds?.prior || item.context.venue) && (
                <section aria-label="Cross-book and cross-venue comparison" className="space-y-2.5">
                  <h3 className="font-display text-base font-semibold text-stone-900 dark:text-zinc-100">
                    Cross-Book &amp; Cross-Venue Moneyline Anchor
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs border-y border-stone-200 dark:border-white/[0.08] py-3">
                    {item.odds?.prior && (
                      <div className="space-y-1">
                        <div className="text-stone-500 dark:text-zinc-400">
                          Second Book ({item.odds.prior.provider || 'Prior Book'})
                        </div>
                        <div className="font-mono tabular-nums text-sm font-semibold text-stone-900 dark:text-zinc-100">
                          {item.home.abbr || 'HOME'} {formatAmericanOdds(item.odds.prior.homeMl)} /{' '}
                          {item.away.abbr || 'AWAY'} {formatAmericanOdds(item.odds.prior.awayMl)}
                        </div>
                        {p.divergencePts != null && (
                          <div className="font-mono tabular-nums text-stone-600 dark:text-zinc-400">
                            Book divergence: {p.divergencePts.toFixed(1)} pp
                          </div>
                        )}
                      </div>
                    )}
                    {item.context.venue && (
                      <div className="space-y-1">
                        <div className="text-stone-500 dark:text-zinc-400">
                          {item.context.venue.venue.toUpperCase()} ({item.context.venue.ticker})
                        </div>
                        <div className="font-mono tabular-nums text-sm font-semibold text-stone-900 dark:text-zinc-100">
                          Home {formatPercent(item.context.venue.home, 1)} / Away{' '}
                          {formatPercent(item.context.venue.away, 1)}
                        </div>
                        <div className="font-mono tabular-nums text-stone-600 dark:text-zinc-400">
                          Spread {formatPercent(item.context.venue.spread, 1)}
                          {p.crossVenuePts != null
                            ? ` · Delta ${p.crossVenuePts.toFixed(1)} pp`
                            : ''}
                        </div>
                      </div>
                    )}
                  </div>
                </section>
              )}

              {/* Data Disputes (Invariant N7) */}
              {item.context.disputes && item.context.disputes.length > 0 && (
                <section aria-label="Data disputes" className="space-y-2">
                  <h3 className="font-display text-base font-semibold text-stone-900 dark:text-zinc-100">
                    Data &amp; Settlement Disputes
                  </h3>
                  <div className="rounded-2xl border border-amber-300/80 dark:border-amber-500/40 bg-amber-50/70 dark:bg-amber-500/10 p-3.5 space-y-2 text-xs">
                    {item.context.disputes.map((d, idx) => (
                      <div
                        key={idx}
                        className="flex flex-wrap items-baseline justify-between gap-2 text-stone-800 dark:text-zinc-200"
                      >
                        <div>
                          <span className="font-mono font-semibold text-amber-800 dark:text-amber-300">
                            {d.source_a} vs {d.source_b}
                          </span>
                          <span className="text-stone-500 dark:text-zinc-400">
                            {' '}
                            · {d.rule_applied}
                          </span>
                          {(d.detail || d.player) && (
                            <p className="text-stone-700 dark:text-zinc-300 mt-0.5">
                              {d.player ? `${d.player}: ` : ''}
                              {d.detail || 'Flagged for manual verification'}
                            </p>
                          )}
                        </div>
                        <span className="font-mono text-[11px] uppercase tracking-wider text-amber-800 dark:text-amber-300 shrink-0">
                          {d.resolved ? 'resolved' : 'unresolved'}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Native FanDuel Player Props & SGP Builder (/api/sgp) */}
              {item.props && flattenedWorkerProps.length > 0 && (
                <section aria-label="FanDuel player props and SGP builder" className="space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="font-display text-base font-semibold text-stone-900 dark:text-zinc-100">
                      FanDuel Player Props &amp; SGP Builder
                    </h3>
                    <span className="text-[11px] font-mono tabular-nums text-stone-500 dark:text-zinc-400">
                      Settlement: {item.props.settlement.state} ({item.props.settlement.authority})
                      {item.props.settlement.reconcile
                        ? ` · Boxscore TD ${item.props.settlement.reconcile.boxscoreTd} / PBP ${item.props.settlement.reconcile.scoringPlayTd}`
                        : ''}
                    </span>
                  </div>

                  <div className="overflow-x-auto border-t border-stone-200 dark:border-white/[0.08]">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-stone-200 dark:border-white/[0.08] text-stone-500 dark:text-zinc-400">
                          <th className="py-2 pr-2 font-medium">SGP</th>
                          <th className="py-2 pr-3 font-medium">Market</th>
                          <th className="py-2 pr-3 font-medium">Player</th>
                          <th className="py-2 px-2 font-medium text-right">Odds</th>
                          <th className="py-2 px-2 font-medium text-right">Implied</th>
                          <th className="py-2 pl-2 font-medium text-right">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                        {flattenedWorkerProps.slice(0, 18).map(({ bucketLabel, spec, row }) => {
                          const checked = selectedSgpLegs.includes(spec);
                          return (
                            <tr key={`${spec}-${row.line ?? 'n'}`} className="align-middle">
                              <td className="py-2 pr-2">
                                {row.sgm ? (
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleSgpLeg(spec)}
                                    aria-label={`Select ${row.player} ${bucketLabel} for SGP`}
                                    className="rounded border-stone-300 dark:border-zinc-700 text-emerald-600 focus:ring-emerald-500"
                                  />
                                ) : (
                                  <span className="text-stone-400 dark:text-zinc-600">—</span>
                                )}
                              </td>
                              <td className="py-2 pr-3 text-stone-600 dark:text-zinc-400 whitespace-nowrap">
                                {bucketLabel}
                                {row.line != null ? ` ${row.line}+` : ''}
                              </td>
                              <td className="py-2 pr-3 font-medium text-stone-900 dark:text-zinc-100">
                                {row.player}
                              </td>
                              <td className="py-2 px-2 text-right font-mono tabular-nums text-stone-800 dark:text-zinc-200 whitespace-nowrap">
                                {formatAmericanOdds(row.american)}
                              </td>
                              <td className="py-2 px-2 text-right font-mono tabular-nums text-stone-600 dark:text-zinc-400 whitespace-nowrap">
                                {formatPercent(row.implied, 1)}
                              </td>
                              <td className="py-2 pl-2 text-right font-mono whitespace-nowrap">
                                {row.result ? (
                                  <span
                                    className={
                                      row.result === 'hit'
                                        ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                                        : row.result === 'miss'
                                          ? 'text-rose-700 dark:text-rose-400'
                                          : 'text-amber-700 dark:text-amber-400'
                                    }
                                  >
                                    {row.result}
                                  </span>
                                ) : (
                                  <span className="text-stone-500 dark:text-zinc-500">
                                    {row.settlement}
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] text-stone-500 dark:text-zinc-400">
                      {selectedSgpLegs.length > 0
                        ? `${selectedSgpLegs.length} SGP leg${selectedSgpLegs.length > 1 ? 's' : ''} selected`
                        : 'Select 2+ SGP-eligible legs to price via /api/sgp'}
                    </span>
                    <button
                      type="button"
                      disabled={selectedSgpLegs.length < 2 || sgpLoading}
                      onClick={() => void priceWorkerSgp()}
                      className="min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-stone-900 dark:bg-white text-white dark:text-[#06080D] text-xs font-semibold hover:bg-stone-800 dark:hover:bg-zinc-200 disabled:opacity-40 transition-colors whitespace-nowrap"
                    >
                      {sgpLoading ? 'Pricing SGP…' : 'Price SGP'}
                    </button>
                  </div>

                  {sgpError && (
                    <p className="text-xs text-rose-700 dark:text-rose-400">{sgpError}</p>
                  )}

                  {sgpResult && (
                    <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-stone-50 dark:bg-[#0E131F] p-3.5 text-xs space-y-2">
                      {sgpResult.ok && sgpResult.independent && sgpResult.correlated ? (
                        <>
                          <div className="grid grid-cols-3 gap-3">
                            <div>
                              <div className="text-stone-500 dark:text-zinc-400">Independent</div>
                              <div className="font-mono tabular-nums font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                                {formatAmericanOdds(sgpResult.independent.american)} (
                                {formatPercent(sgpResult.independent.prob, 1)})
                              </div>
                            </div>
                            <div>
                              <div className="text-stone-500 dark:text-zinc-400">Correlated</div>
                              <div className="font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
                                {formatAmericanOdds(sgpResult.correlated.american)} (
                                {formatPercent(sgpResult.correlated.prob, 1)})
                              </div>
                            </div>
                            <div>
                              <div className="text-stone-500 dark:text-zinc-400">Lift / Basis</div>
                              <div className="font-mono tabular-nums font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                                {sgpResult.lift != null
                                  ? `${sgpResult.lift > 0 ? '+' : ''}${(sgpResult.lift * 100).toFixed(1)}%`
                                  : '0%'}{' '}
                                · {sgpResult.basis || 'displayed-price'}
                              </div>
                            </div>
                          </div>
                          {sgpResult.notes && sgpResult.notes.length > 0 && (
                            <ul className="space-y-0.5 text-stone-600 dark:text-zinc-400 pt-1.5 border-t border-stone-200 dark:border-white/[0.08]">
                              {sgpResult.notes.map((note, idx) => (
                                <li key={idx}>· {note}</li>
                              ))}
                            </ul>
                          )}
                        </>
                      ) : (
                        sgpResult.problems &&
                        sgpResult.problems.length > 0 && (
                          <ul className="space-y-1 text-rose-700 dark:text-rose-400">
                            {sgpResult.problems.map((prob, idx) => (
                              <li key={idx}>
                                {prob.leg ? `${prob.leg}: ` : ''}
                                {prob.reason}
                              </li>
                            ))}
                          </ul>
                        )
                      )}
                    </div>
                  )}
                </section>
              )}

              {/* Corroborating Headlines */}
              {item.context.news.length > 0 && (
                <section aria-label="Corroborating headlines" className="space-y-2">
                  <h3 className="font-display text-base font-semibold text-stone-900 dark:text-zinc-100">
                    Corroborating Headlines
                  </h3>
                  <ul className="divide-y divide-stone-200 dark:divide-white/[0.08] border-t border-stone-200 dark:border-white/[0.08]">
                    {item.context.news.slice(0, 5).map((n, idx) => (
                      <li key={idx} className="py-2.5">
                        {n.url ? (
                          <a
                            href={n.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-sm font-medium text-stone-900 dark:text-zinc-100 hover:text-emerald-700 dark:hover:text-[#B8FF01] transition-colors"
                          >
                            {n.headline}
                          </a>
                        ) : (
                          <p className="text-sm font-medium text-stone-900 dark:text-zinc-100">
                            {n.headline}
                          </p>
                        )}
                        {(n.source || n.tier) && (
                          <p className="text-xs text-stone-500 dark:text-zinc-400 mt-0.5">
                            {[n.source, n.tier === 'aggregate' ? 'Aggregate RSS' : null]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {/* Sources & Provenance */}
              <section aria-label="Sources and actions" className="space-y-3 pt-2 border-t border-stone-200 dark:border-white/[0.08]">
                <h3 className="font-display text-base font-semibold text-stone-900 dark:text-zinc-100">
                  Provenance
                </h3>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-stone-600 dark:text-zinc-400">
                  {item.sources.map((src, idx) =>
                    src.url ? (
                      <a
                        key={idx}
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 underline decoration-stone-300 dark:decoration-zinc-700 underline-offset-2 hover:text-stone-950 dark:hover:text-zinc-100"
                      >
                        <span>
                          {src.name} ({src.type})
                        </span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : (
                      <span key={idx}>
                        {src.name} ({src.type})
                      </span>
                    )
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => void copyJsonLink()}
                    className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-stone-300 dark:border-white/15 bg-white dark:bg-[#0E131F] text-xs font-medium text-stone-800 dark:text-zinc-200 hover:bg-stone-100 dark:hover:border-white/30 transition-colors whitespace-nowrap"
                  >
                    {copiedLink ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        Link Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Copy Event URL
                      </>
                    )}
                  </button>
                  <a
                    href={`/api/event/${encodeURIComponent(item.id)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 transition-colors"
                  >
                    Raw JSON
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>

                <p className="text-xs leading-relaxed text-stone-500 dark:text-zinc-400 pt-2">
                  {activeMarket?.band_note || p?.bandNote || ''} {disclaimer}
                </p>
                {onOpenLegal && (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-stone-500 dark:text-zinc-500 pt-1">
                    <span>DVKbets™ · 18+/21+</span>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => onOpenLegal('terms')}
                      className="hover:text-stone-900 dark:hover:text-zinc-200 hover:underline underline-offset-2 transition-colors"
                    >
                      Terms
                    </button>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => onOpenLegal('privacy')}
                      className="hover:text-stone-900 dark:hover:text-zinc-200 hover:underline underline-offset-2 transition-colors"
                    >
                      Privacy
                    </button>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => onOpenLegal('responsible')}
                      className="hover:text-stone-900 dark:hover:text-zinc-200 hover:underline underline-offset-2 transition-colors"
                    >
                      Responsible Gaming
                    </button>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
