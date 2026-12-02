import {
  AlertTriangle,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  History,
  Lock,
  MessageSquare,
  Plus,
  RotateCcw,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { fetchAuditedSlate } from '../services/dvkApi';
import { DESK_DOMAIN_LABELS, type DeskStructuredCards } from '../types/chatbot';
import type {
  AuditedEventRow,
  DvkChatMessage,
  DvkChatMode,
  DvkConversation,
  WorkerHealthSummary,
} from '../types/dvk';
import type { EngineStatusResponse } from '../types/insights';
import { BOOK_LABELS } from '../types/sports';
import { probToAmericanOdds } from '../lib/spec/oddsMath';
import { normalizeAssistantMessage } from '../utils/dvkPayloadParser';
import { US_STATE_OPTIONS } from '../utils/userState';
import { DvkPickCards } from './dvk/DvkPickCards';
import { MarkdownProse } from './dvk/MarkdownProse';
import type { LegalDocSection } from './LegalComplianceModal';

const DESK_STARTER_PROMPTS: Array<{
  domainLabel: string;
  label: string;
  subtitle: string;
  prompt: string;
  sportDomain?: string;
}> = [
  {
    domainLabel: 'Calibrated +EV Edges',
    label: "Today's highest-conviction value plays",
    subtitle: 'Ranked by push-adjusted EV, de-vigged edge, and quarter-Kelly stake.',
    prompt:
      "Rank today's highest-EV qualifying plays across all active sports, showing calibrated win probability vs push-adjusted break-even, non-market signal evidence, and quarter-Kelly stake sizing.",
  },
  {
    domainLabel: 'Cross-Book Arbs & Middles',
    label: 'Line shopping across major US books',
    subtitle: 'Pure exact-line arbs (<0.996), spread/total middles, and tightest near-arbs.',
    prompt:
      "Scan today's slate for pure arbitrage lines, cross-book spread/total middles, and the tightest near-arbs across FanDuel, DraftKings, BetMGM, Caesars, and Fanatics with $100 stake splits.",
  },
  {
    domainLabel: 'Player Props & SGPs',
    label: 'Injury-screened props & correlation tax',
    subtitle: 'Checks official availability, weather risk, and same-game parlay pricing.',
    prompt:
      "Evaluate today's active player props with injury status and weather void checks, and break down SGP correlation tax on paired offensive volume legs.",
  },
  {
    domainLabel: 'Live In-Play & Pace',
    label: 'Real-time score state & total divergence',
    subtitle: 'Flags stale live odds lagging play-by-play and pace-adjusted total gaps.',
    prompt:
      'Audit active live in-play games right now, verify odds freshness against ESPN play-by-play, and flag any pace-adjusted total divergence > 3.5 pts.',
  },
  {
    domainLabel: 'Breaking Catalysts',
    label: 'Official injury & line-move attribution',
    subtitle: 'Separates confirmed league reports from unconfirmed media rumors.',
    prompt:
      'Review breaking injury reports and news headlines, distinguish confirmed official/ESPN reports from unconfirmed media rumors, and explain which live lines reacted.',
  },
  {
    domainLabel: 'Futures & Exchanges',
    label: 'Sportsbooks vs Polymarket & Kalshi',
    subtitle: 'Surfaces >= 4.0 pp probability divergences with liquidity and fee context.',
    prompt:
      'Compare championship futures across sportsbooks vs Polymarket and Kalshi, highlighting divergences >= 4.0 pp, order-book liquidity, and fee/settlement differences.',
  },
  {
    domainLabel: 'RL Policy Audit',
    label: "Audit tonight's slate against deployed RL policies",
    subtitle: 'Checks promoted Wilcoxon-gated RL/GBDT agents, refusal vetoes, and SHA-256 provenance.',
    prompt: "Audit tonight's slate against deployed RL policies",
  },
  {
    domainLabel: 'RL Fade Divergence',
    label: 'Where do RL policies fade public bias today?',
    subtitle: 'Highlights LAY_FADE divergences, uncertainty abstentions, and post-gate clamps.',
    prompt: 'Where do RL policies fade public bias today?',
  },
];

const FOCUS_DOMAINS = [
  { key: 'all', label: 'All sports' },
  { key: 'nfl', label: 'NFL' },
  { key: 'nba', label: 'NBA' },
  { key: 'nhl', label: 'NHL' },
  { key: 'mlb', label: 'MLB' },
  { key: 'ncaaf', label: 'NCAAF' },
  { key: 'ncaab', label: 'NCAAB' },
  { key: 'soccer', label: 'Soccer' },
  { key: 'mma', label: 'MMA / UFC' },
  { key: 'tennis', label: 'Tennis' },
  { key: 'markets', label: 'Markets' },
];

function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function fmtOdds(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return v > 0 ? `+${v}` : `${v}`;
}

function fmtPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${(v * 100).toFixed(1)}%`;
}

function fmtUsd(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `$${(v / 1_000).toFixed(1)}K`;
  return `$${Math.round(v)}`;
}

function formatShortTime(iso?: string | null): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function providerSummaryLabel(msg: DvkChatMessage): string {
  const g = msg.providers?.gemini?.used;
  const d = msg.providers?.deepseek?.used;
  const w = msg.providers?.workerDesk?.used;
  if (w) return msg.providers?.workerDesk?.model || 'Quantitative Desk';
  if (g && d) return 'Dual Agent (Gemini + DeepSeek)';
  if (d) return `DeepSeek (${msg.providers?.deepseek?.model || 'quant'})`;
  if (g) return `Gemini (${msg.providers?.gemini?.model || '8-Domain Desk'})`;
  if (msg.mode === 'worker') return 'Quant Desk';
  if (msg.mode === 'dual') return 'Dual Agent';
  if (msg.mode === 'deepseek') return 'DeepSeek';
  return 'Gemini';
}

interface DeskStructuredCardsViewProps {
  cards: DeskStructuredCards;
}

function CopyHashButton({ hash }: { hash: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        if (!navigator?.clipboard?.writeText) return;
        navigator.clipboard
          .writeText(hash)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
          .catch(() => {});
      }}
      title={`Copy full SHA-256: ${hash}`}
      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-stone-200 dark:border-white/15 bg-white dark:bg-[#06080D] text-[10px] font-mono text-stone-600 dark:text-zinc-300 hover:bg-stone-100 dark:hover:border-white/30 transition-colors"
    >
      {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
      <span>{copied ? 'Copied' : `#${hash.slice(0, 8)}`}</span>
    </button>
  );
}

function DeskStructuredCardsView({ cards }: DeskStructuredCardsViewProps) {
  const hasArbSection =
    (cards.arbs && cards.arbs.length > 0) ||
    (cards.middles && cards.middles.length > 0) ||
    (cards.nearArbs && cards.nearArbs.length > 0) ||
    (cards.booksResponded && cards.booksResponded.length > 0) ||
    (cards.booksUnavailable && cards.booksUnavailable.length > 0);
  const hasValueBets = Boolean(cards.valueBets && cards.valueBets.length > 0);
  const hasSegments = Boolean(cards.segments && cards.segments.length > 0);
  const hasOfficialInjuries = Boolean(cards.officialInjuries && cards.officialInjuries.length > 0);
  const hasLive = Boolean(
    cards.liveSnapshots &&
      cards.liveSnapshots.length > 0 &&
      (cards.matchedDomains.includes('live_inplay') ||
        cards.liveSnapshots.some((g) => g.state === 'in'))
  );
  const hasProps = Boolean(cards.props && cards.props.length > 0);
  const hasSgp = Boolean(cards.sgpEvaluation);
  const hasCrossVenue = Boolean(cards.crossVenue && cards.crossVenue.length > 0);
  const hasCatalysts = Boolean(cards.catalysts && cards.catalysts.length > 0);
  const hasTelemetry = Boolean(cards.telemetry && cards.telemetry.length > 0);
  const hasCompliance = Boolean(cards.compliance);
  const hasRlPolicies = Boolean(cards.rlPolicies && cards.rlPolicies.length > 0);
  const hasRlSignals = Boolean(cards.rlSignals && cards.rlSignals.length > 0);

  if (
    !hasArbSection &&
    !hasValueBets &&
    !hasSegments &&
    !hasOfficialInjuries &&
    !hasLive &&
    !hasProps &&
    !hasSgp &&
    !hasCrossVenue &&
    !hasCatalysts &&
    !hasTelemetry &&
    !hasCompliance &&
    !hasRlPolicies &&
    !hasRlSignals
  ) {
    return null;
  }

  return (
    <div className="mt-4 space-y-3">
      {/* Matched domain metadata line (zero pills) */}
      {cards.matchedDomains.length > 0 && (
        <div className="text-[11px] font-mono text-stone-500 dark:text-zinc-400">
          Desk context:{' '}
          <span className="text-stone-800 dark:text-zinc-200">
            {cards.matchedDomains.map((d) => DESK_DOMAIN_LABELS[d] || d).join(' · ')}
          </span>
        </div>
      )}

      {/* Domain 8: State Compliance Card */}
      {cards.compliance && (
        <div className="rounded-xl border border-stone-200 dark:border-white/[0.08] bg-stone-50/70 dark:bg-[#06080D]/70 p-3.5 text-xs space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-stone-900 dark:text-zinc-100">
              Jurisdiction Compliance · {cards.compliance.stateName} ({cards.compliance.stateCode})
            </span>
            <span
              className={`font-mono font-semibold ${
                cards.compliance.sportsbookLegal
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-amber-700 dark:text-amber-400'
              }`}
            >
              {cards.compliance.sportsbookLegal ? 'Regulated Sportsbooks' : 'Unregulated / Informational Only'}
            </span>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono tabular-nums text-[11px] text-stone-600 dark:text-zinc-400">
            <span>
              College Props:{' '}
              <strong className="text-stone-900 dark:text-zinc-200">
                {cards.compliance.collegePropsAllowed ? 'Allowed' : 'Restricted'}
              </strong>
            </span>
            <span>
              Live Micro-Bets:{' '}
              <strong className="text-stone-900 dark:text-zinc-200">
                {cards.compliance.liveMicroBetsAllowed ? 'Allowed' : 'Restricted'}
              </strong>
            </span>
            <span>
              SGPs:{' '}
              <strong className="text-stone-900 dark:text-zinc-200">
                {cards.compliance.sgpAllowed ? 'Allowed' : 'Restricted'}
              </strong>
            </span>
          </div>
          <p className="text-stone-600 dark:text-zinc-400 leading-relaxed">
            {cards.compliance.notes} {cards.compliance.predictionMarketsNote}
          </p>
        </div>
      )}

      {/* Domain 1: Cross-Book Arbs, Middles & Near-Arbs */}
      {hasArbSection && (
        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-hidden text-xs">
          <div className="px-3.5 py-2.5 border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/70 dark:bg-[#06080D]/70 flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-stone-900 dark:text-zinc-100">
              Cross-Book Efficiency Audit
            </span>
            <span className="font-mono tabular-nums text-[11px] text-stone-500 dark:text-zinc-400">
              Responded:{' '}
              {cards.booksResponded && cards.booksResponded.length > 0
                ? cards.booksResponded.map((b) => BOOK_LABELS[b] || b).join(', ')
                : 'None'}
            </span>
          </div>

          {cards.booksUnavailable && cards.booksUnavailable.length > 0 && (
            <div className="px-3.5 py-2 border-b border-stone-200/80 dark:border-white/[0.08] text-[11px] text-amber-800 dark:text-amber-200 bg-amber-50/50 dark:bg-amber-500/10">
              Unavailable books:{' '}
              {cards.booksUnavailable
                .map((b) => `${BOOK_LABELS[b.book] || b.book} (${b.reason})`)
                .join(' · ')}
            </div>
          )}

          {cards.arbs && cards.arbs.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-stone-200 dark:border-white/[0.08] text-[11px] text-stone-500 dark:text-zinc-400">
                    <th className="py-2 px-3 font-medium">Event / Market</th>
                    <th className="py-2 px-2.5 font-medium">Leg A</th>
                    <th className="py-2 px-2.5 font-medium">Leg B</th>
                    <th className="py-2 px-2.5 font-medium text-right">Implied Sum</th>
                    <th className="py-2 px-2.5 font-medium text-right">ROI</th>
                    <th className="py-2 px-3 font-medium text-right">$100 Split</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
                  {cards.arbs.slice(0, 6).map((a) => (
                    <tr key={a.id}>
                      <td className="py-2 px-3">
                        <div className="font-medium text-stone-900 dark:text-zinc-100">
                          {a.eventName}
                        </div>
                        <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                          {a.isLive ? (
                            <span className="font-mono font-semibold text-rose-700 dark:text-rose-400">
                              LIVE ·{' '}
                            </span>
                          ) : null}
                          {a.league} · {a.market}
                          {a.line != null ? ` (${a.line})` : ''}
                          {a.startLocal ? ` · ${a.startLocal}` : ''}
                          {a.palpRisk ? (
                            <span className="text-rose-700 dark:text-rose-400 font-semibold">
                              {' '}
                              · PALP-RISK (&gt;8.5%)
                            </span>
                          ) : null}
                          {a.staleWarning ? (
                            <span className="text-amber-700 dark:text-amber-400 font-semibold">
                              {' '}
                              · STALE (&gt;10m)
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="py-2 px-2.5 font-mono tabular-nums text-stone-800 dark:text-zinc-200">
                        {a.sideALabel} {fmtOdds(a.priceA)}
                        <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                          {BOOK_LABELS[a.bookA] || a.bookA}
                        </div>
                      </td>
                      <td className="py-2 px-2.5 font-mono tabular-nums text-stone-800 dark:text-zinc-200">
                        {a.sideBLabel} {fmtOdds(a.priceB)}
                        <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                          {BOOK_LABELS[a.bookB] || a.bookB}
                        </div>
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono whitespace-nowrap tabular-nums">
                        {a.impliedSum.toFixed(4)}
                      </td>
                      <td className="py-2 px-2.5 text-right font-mono whitespace-nowrap tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                        +{a.roiPct.toFixed(2)}%
                      </td>
                      <td className="py-2 px-3 text-right font-mono whitespace-nowrap tabular-nums text-stone-900 dark:text-zinc-100">
                        ${a.stakeA100} / ${a.stakeB100}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="px-3.5 py-2.5 text-stone-600 dark:text-zinc-400 border-b border-stone-200/80 dark:border-white/[0.08]">
              Zero qualifying pure arbs (impliedSum &lt; 0.996 across distinct books on exact lines)
              are open right now.
            </div>
          )}

          {cards.middles && cards.middles.length > 0 && (
            <div className="px-3.5 py-2.5 border-t border-stone-200/80 dark:border-white/[0.08] space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-stone-500 dark:text-zinc-400">
                Active Cross-Book Middles (Not Pure Arbs)
              </div>
              {cards.middles.slice(0, 4).map((m) => (
                <div
                  key={m.id}
                  className="flex flex-wrap items-baseline justify-between gap-2 text-xs"
                >
                  <span className="text-stone-800 dark:text-zinc-200">
                    <strong>{m.eventName}</strong> · {m.sideALabel} ({BOOK_LABELS[m.bookA]}{' '}
                    {fmtOdds(m.priceA)}) vs {m.sideBLabel} ({BOOK_LABELS[m.bookB]}{' '}
                    {fmtOdds(m.priceB)})
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-stone-600 dark:text-zinc-400">
                    {m.windowType === 'win_push'
                      ? '0.5pt Win/Push · '
                      : m.windowType === 'double_win'
                        ? 'Double-Win · '
                        : ''}
                    Gap {m.gapPoints} pts · Hold {m.holdCostPct.toFixed(2)}%
                    {m.breakevenWindowProbPct != null
                      ? ` · BE ${m.breakevenWindowProbPct.toFixed(1)}%`
                      : ''}{' '}
                    · ${m.stakeA100}/${m.stakeB100}
                  </span>
                </div>
              ))}
            </div>
          )}

          {cards.nearArbs && cards.nearArbs.length > 0 && (
            <div className="px-3.5 py-2.5 border-t border-stone-200/80 dark:border-white/[0.08] space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-stone-500 dark:text-zinc-400">
                Tightest Near-Arbs (Lowest Implied Sum)
              </div>
              {cards.nearArbs.slice(0, 4).map((n) => (
                <div
                  key={n.id}
                  className="flex flex-wrap items-baseline justify-between gap-2 text-xs"
                >
                  <span className="text-stone-800 dark:text-zinc-200">
                    <strong>{n.eventName}</strong> ({n.market}) · {n.sideALabel}{' '}
                    {fmtOdds(n.priceA)} ({BOOK_LABELS[n.bookA]}) / {n.sideBLabel}{' '}
                    {fmtOdds(n.priceB)} ({BOOK_LABELS[n.bookB]})
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-stone-600 dark:text-zinc-400">
                    Sum {n.impliedSum.toFixed(4)} · Hold {n.holdPct.toFixed(2)}% · ${n.stakeA100}/$
                    {n.stakeB100}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Multi-Provider +EV Value Bets */}
      {hasValueBets && (
        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto text-xs">
          <div className="px-3.5 py-2 border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/70 dark:bg-[#06080D]/70 flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-stone-900 dark:text-zinc-100">
              +EV Sharp Value Bets (Multi-Book Consensus)
            </span>
            <span className="font-mono tabular-nums text-[11px] text-stone-500 dark:text-zinc-400">
              {cards.valueBets!.length} flagged
            </span>
          </div>
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-stone-200 dark:border-white/[0.08] text-[11px] text-stone-500 dark:text-zinc-400">
                <th className="py-2 px-3 font-medium">Event · Market</th>
                <th className="py-2 px-2.5 font-medium">Selection &amp; Book</th>
                <th className="py-2 px-2.5 font-medium text-right">Book / Fair</th>
                <th className="py-2 px-3 font-medium text-right">Edge</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
              {cards.valueBets!.slice(0, 6).map((vb) => {
                const resolvedFairOdds =
                  vb.fairOdds != null
                    ? vb.fairOdds
                    : vb.fairProb != null
                      ? probToAmericanOdds(vb.fairProb)
                      : null;
                const displayLeague =
                  vb.league && vb.league.toUpperCase() !== 'ALL'
                    ? vb.league
                    : vb.domain && vb.domain.toUpperCase() !== 'ALL'
                      ? vb.domain.toUpperCase()
                      : 'Sports';
                return (
                  <tr key={vb.id}>
                    <td className="py-2 px-3">
                      <div className="font-medium text-stone-900 dark:text-zinc-100">
                        {vb.isLive ? (
                          <span className="font-mono text-[11px] font-semibold text-rose-700 dark:text-rose-400">
                            LIVE ·{' '}
                          </span>
                        ) : null}
                        {vb.eventName}
                      </div>
                      <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                        {displayLeague} · {vb.market}
                        {vb.startLocal ? ` · ${vb.startLocal}` : ''}
                        {vb.palpRisk ? (
                          <span className="text-rose-700 dark:text-rose-400 font-semibold">
                            {' '}
                            · PALP-RISK (&gt;8.5%)
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="py-2 px-2.5">
                      <div className="font-medium text-stone-800 dark:text-zinc-200">
                        {vb.selection}
                      </div>
                      <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                        {vb.bookLabel || BOOK_LABELS[vb.book] || vb.book} · {vb.sourceProvider}
                      </div>
                    </td>
                    <td className="py-2 px-2.5 text-right font-mono whitespace-nowrap tabular-nums">
                      {fmtOdds(vb.bookOdds)} / {fmtOdds(resolvedFairOdds)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono whitespace-nowrap tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                      +{vb.edgePct.toFixed(1)}%
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Domain 4: Game Segments (1Q / 1H / F5 / First Score / OT) */}
      {hasSegments && (
        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto text-xs">
          <div className="px-3.5 py-2 border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/70 dark:bg-[#06080D]/70 flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-stone-900 dark:text-zinc-100">
              Game Segments (1Q / 1H / F5 / First Score / OT)
            </span>
            <span className="font-mono tabular-nums text-[11px] text-stone-500 dark:text-zinc-400">
              {cards.segments!.length} lines
            </span>
          </div>
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-stone-200 dark:border-white/[0.08] text-[11px] text-stone-500 dark:text-zinc-400">
                <th className="py-2 px-3 font-medium">Event · Segment</th>
                <th className="py-2 px-2.5 font-medium">Book</th>
                <th className="py-2 px-2.5 font-medium text-right">Line</th>
                <th className="py-2 px-3 font-medium text-right">Prices</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
              {cards.segments!.slice(0, 8).map((seg) => (
                <tr key={seg.id}>
                  <td className="py-2 px-3">
                    <div className="font-medium text-stone-900 dark:text-zinc-100">
                      {seg.eventName}
                    </div>
                    <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                      {seg.league} · {seg.segment} · {seg.marketType}
                    </div>
                  </td>
                  <td className="py-2 px-2.5 text-stone-700 dark:text-zinc-300">
                    {seg.bookLabel || BOOK_LABELS[seg.book] || seg.book}
                  </td>
                  <td className="py-2 px-2.5 text-right font-mono tabular-nums">
                    {seg.line != null ? seg.line : '—'}
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">
                    {seg.sideALabel} {fmtOdds(seg.sideAPrice)} / {seg.sideBLabel}{' '}
                    {fmtOdds(seg.sideBPrice)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Domain 2: Live In-Play Latency & Pace */}
      {hasLive && (
        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] divide-y divide-stone-200/80 dark:divide-white/[0.08] text-xs">
          <div className="px-3.5 py-2 bg-stone-50/70 dark:bg-[#06080D]/70 font-semibold text-stone-900 dark:text-zinc-100">
            Live In-Play Feed &amp; Latency Status
          </div>
          {cards.liveSnapshots!.slice(0, 5).map((g) => (
            <div key={g.eventId} className="px-3.5 py-2.5 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-stone-900 dark:text-zinc-100">
                  {g.eventName || `${g.awayTeam || 'Away'} @ ${g.homeTeam || 'Home'}`}
                </span>
                <span className="font-mono tabular-nums text-stone-800 dark:text-zinc-200">
                  {g.awayScore ?? 0}–{g.homeScore ?? 0} · {g.periodLabel || `P${g.period ?? 0}`}{' '}
                  {g.clock || ''}
                  {g.isRedZone ? ' · RED ZONE' : ''}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono tabular-nums text-[11px] text-stone-500 dark:text-zinc-400">
                <span>
                  Odds lag:{' '}
                  <strong
                    className={
                      g.staleLiveLine || g.verified === false
                        ? 'text-rose-700 dark:text-rose-400'
                        : 'text-emerald-700 dark:text-emerald-400'
                    }
                  >
                    {g.oddsLatencyMs != null ? `${(g.oddsLatencyMs / 1000).toFixed(1)}s` : 'N/A'}
                  </strong>
                  {(g.staleLiveLine || g.verified === false) && (
                    <span className="ml-1.5 text-[10px] font-semibold uppercase tracking-wide text-rose-700 dark:text-rose-400">
                      STALE / UNVERIFIED
                    </span>
                  )}
                </span>
                {g.paceAdjustedTotal != null && (
                  <span>
                    Pace Proj: {g.paceAdjustedTotal.toFixed(1)}
                    {g.liveTotal != null ? ` vs Live ${g.liveTotal}` : ''}
                    {g.totalDivergencePts != null
                      ? ` (${g.totalDivergencePts > 0 ? '+' : ''}${g.totalDivergencePts.toFixed(1)} pts)`
                      : ''}
                  </span>
                )}
              </div>
              {g.latencyWarning && (
                <div className="text-[11px] text-amber-800 dark:text-amber-300">
                  {g.latencyWarning}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Domain 3: SGP Evaluation & Player Props */}
      {hasSgp && cards.sgpEvaluation && (
        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] p-3.5 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-stone-900 dark:text-zinc-100">
              SGP Correlation &amp; Tax Audit
            </span>
            <span className="font-mono tabular-nums text-[11px] text-stone-700 dark:text-zinc-300">
              {cards.sgpEvaluation.unpriced ||
              cards.sgpEvaluation.taxMethod === 'suppressed_unpriced' ||
              cards.sgpEvaluation.correlationTaxPct == null ? (
                <strong className="text-amber-700 dark:text-amber-300">
                  Tax suppressed (unpriced legs)
                </strong>
              ) : (
                <>
                  Uncorrelated:{' '}
                  {cards.sgpEvaluation.uncorrelatedCombinedDecimal != null
                    ? `${cards.sgpEvaluation.uncorrelatedCombinedDecimal.toFixed(2)}x`
                    : '—'}{' '}
                  ({cards.sgpEvaluation.uncorrelatedAmericanOdds ?? '—'}) · Correlation Tax (
                  {cards.sgpEvaluation.taxMethod === 'live_book_vig' ? 'Live book vig' : 'Heuristic est.'}
                  ): <strong>{cards.sgpEvaluation.correlationTaxPct.toFixed(1)}%</strong>
                </>
              )}
            </span>
          </div>
          {cards.sgpEvaluation.correlationNotes.length > 0 && (
            <ul className="space-y-1 text-stone-600 dark:text-zinc-400 list-disc pl-4">
              {cards.sgpEvaluation.correlationNotes.map((note, idx) => (
                <li key={idx}>{note}</li>
              ))}
            </ul>
          )}
          {cards.sgpEvaluation.voidAndWeatherFlags.length > 0 && (
            <div className="text-amber-800 dark:text-amber-300">
              Risk flags: {cards.sgpEvaluation.voidAndWeatherFlags.join(' · ')}
            </div>
          )}
        </div>
      )}

      {hasProps && (
        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto text-xs">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/70 dark:bg-[#06080D]/70 text-[11px] text-stone-500 dark:text-zinc-400">
                <th className="py-2 px-3 font-medium">Player · Team</th>
                <th className="py-2 px-2.5 font-medium">Market / Line</th>
                <th className="py-2 px-2.5 font-medium">Status</th>
                <th className="py-2 px-2.5 font-medium text-right">Proj vs Line</th>
                <th className="py-2 px-3 font-medium text-right">O/U Price</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
              {cards.props!.slice(0, 6).map((p, idx) => (
                <tr key={p.id || `${p.playerId}-${idx}`}>
                  <td className="py-2 px-3">
                    <span className="font-medium text-stone-900 dark:text-zinc-100">
                      {p.playerName}
                    </span>{' '}
                    <span className="text-stone-500 dark:text-zinc-400">
                      {p.position} · {p.team}
                    </span>
                  </td>
                  <td className="py-2 px-2.5 font-mono tabular-nums">
                    <div>
                      {p.marketType.replace(/_/g, ' ')} {p.line}
                    </div>
                    <div className="text-[10px] text-stone-500 dark:text-zinc-400">
                      {BOOK_LABELS[p.book] || p.book}
                      {p.ladders && p.ladders.length > 0 ? ` · ${p.ladders.length} ladders` : ''}
                    </div>
                  </td>
                  <td
                    className={`py-2 px-2.5 font-mono ${
                      p.voidUsageRisk
                        ? 'text-rose-700 dark:text-rose-400 font-semibold'
                        : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    {p.injuryStatus}
                  </td>
                  <td className="py-2 px-2.5 text-right font-mono tabular-nums">
                    {p.blendedProjection != null ? p.blendedProjection.toFixed(1) : '—'}
                    {p.lineDelta != null
                      ? ` (${p.lineDelta > 0 ? '+' : ''}${p.lineDelta.toFixed(1)})`
                      : ''}
                    {p.edgePct != null && Number.isFinite(p.edgePct) ? (
                      <div className="text-[10px] text-emerald-700 dark:text-emerald-400">
                        Edge {p.edgePct > 0 ? '+' : ''}
                        {p.edgePct.toFixed(1)}%
                      </div>
                    ) : null}
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">
                    {fmtOdds(p.overPrice)} / {fmtOdds(p.underPrice)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Official League Injury & Availability Alerts (Realtime Sports API) */}
      {hasOfficialInjuries && (
        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] divide-y divide-stone-200/80 dark:divide-white/[0.08] text-xs">
          <div className="px-3.5 py-2 bg-stone-50/70 dark:bg-[#06080D]/70 flex items-center justify-between gap-2">
            <span className="font-semibold text-stone-900 dark:text-zinc-100">
              Official League Injury &amp; Availability Feed
            </span>
            <span className="font-mono text-[11px] text-stone-500 dark:text-zinc-400">
              {cards.officialInjuries!.length} reports
            </span>
          </div>
          {cards.officialInjuries!.slice(0, 6).map((inj, idx) => (
            <div
              key={`${inj.playerId}-${idx}`}
              className="px-3.5 py-2 flex flex-wrap items-baseline justify-between gap-2"
            >
              <span className="text-stone-800 dark:text-zinc-200">
                <strong>{inj.playerName}</strong> ({inj.team} · {inj.position || inj.league}) —{' '}
                {inj.injury || inj.detail || 'Availability update'}
              </span>
              <span
                className={`font-mono text-[11px] font-semibold ${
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
      )}

      {/* Domain 6: Cross-Venue Futures & Prediction Markets */}
      {hasCrossVenue && (
        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto text-xs">
          <div className="px-3.5 py-2 border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/70 dark:bg-[#06080D]/70 font-semibold text-stone-900 dark:text-zinc-100">
            Cross-Venue Futures &amp; Prediction Markets
          </div>
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-stone-200 dark:border-white/[0.08] text-[11px] text-stone-500 dark:text-zinc-400">
                <th className="py-2 px-3 font-medium">Market</th>
                <th className="py-2 px-2.5 font-medium text-right">Book</th>
                <th className="py-2 px-2.5 font-medium text-right">Poly / Kalshi</th>
                <th className="py-2 px-2.5 font-medium text-right">Delta</th>
                <th className="py-2 px-3 font-medium text-right">Liquidity</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
              {cards.crossVenue!.slice(0, 6).map((m) => (
                <tr key={m.id}>
                  <td className="py-2 px-3">
                    <div className="font-medium text-stone-900 dark:text-zinc-100">
                      {m.eventTitle}
                    </div>
                    <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                      {m.feeStructureNote}
                    </div>
                  </td>
                  <td className="py-2 px-2.5 text-right font-mono tabular-nums">
                    {m.sportsbookProb != null ? fmtPct(m.sportsbookProb) : '—'}
                    <div className="text-[10px] text-stone-500 dark:text-zinc-400">
                      {m.sportsbookBook
                        ? BOOK_LABELS[m.sportsbookBook] || m.sportsbookBook
                        : 'No book outright'}
                    </div>
                  </td>
                  <td className="py-2 px-2.5 text-right font-mono tabular-nums">
                    {m.polymarketProb != null ? `P ${fmtPct(m.polymarketProb)}` : '—'}
                    {m.kalshiProb != null ? ` · K ${fmtPct(m.kalshiProb)}` : ''}
                  </td>
                  <td
                    className={`py-2 px-2.5 text-right font-mono tabular-nums font-semibold ${
                      m.flaggedDivergence
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-stone-700 dark:text-zinc-300'
                    }`}
                  >
                    {m.divergencePts != null
                      ? `${m.divergencePts > 0 ? '+' : ''}${m.divergencePts.toFixed(1)} pp`
                      : '—'}
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">
                    {fmtUsd(m.liquidityUsd)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Domain 5: Breaking News & Injury Attribution */}
      {hasCatalysts && (
        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] divide-y divide-stone-200/80 dark:divide-white/[0.08] text-xs">
          <div className="px-3.5 py-2 bg-stone-50/70 dark:bg-[#06080D]/70 font-semibold text-stone-900 dark:text-zinc-100">
            News &amp; Injury Catalysts
          </div>
          {cards.catalysts!.slice(0, 5).map((c) => (
            <div key={c.id} className="px-3.5 py-2 space-y-0.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium text-stone-900 dark:text-zinc-100">
                  {isSafeHttpUrl(c.url) ? (
                    <a
                      href={c.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:underline inline-flex items-center gap-1"
                    >
                      <span>{c.headline}</span>
                      <ExternalLink className="w-3 h-3 shrink-0 text-stone-400" />
                    </a>
                  ) : (
                    c.headline
                  )}
                </span>
                <span
                  className={`font-mono text-[11px] shrink-0 ${
                    c.confirmed
                      ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {c.confirmed ? 'OFFICIAL / ESPN' : 'UNCONFIRMED MEDIA'}
                </span>
              </div>
              <div className="text-[11px] font-mono text-stone-500 dark:text-zinc-400">
                {c.source} · {c.catalystCategory}
                {c.matchedEventName ? ` · Matched: ${c.matchedEventName}` : ''}
                {c.reactionSeconds != null ? ` · Line lag: ${c.reactionSeconds}s` : ''}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Domain 7: Stream Telemetry */}
      {hasTelemetry && (
        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto text-xs">
          <div className="px-3.5 py-2 border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/70 dark:bg-[#06080D]/70 font-semibold text-stone-900 dark:text-zinc-100">
            Multi-Tier Stream Telemetry
          </div>
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-stone-200 dark:border-white/[0.08] text-[11px] text-stone-500 dark:text-zinc-400">
                <th className="py-1.5 px-3 font-medium">Feed</th>
                <th className="py-1.5 px-2 font-medium">Tier</th>
                <th className="py-1.5 px-2 font-medium">Status</th>
                <th className="py-1.5 px-2 font-medium text-right">Latency</th>
                <th className="py-1.5 px-3 font-medium">Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
              {cards.telemetry!.slice(0, 8).map((t, idx) => (
                <tr key={t.key || `${t.source}-${idx}`}>
                  <td className="py-1.5 px-3 font-medium text-stone-900 dark:text-zinc-100">
                    {t.source}
                  </td>
                  <td className="py-1.5 px-2 font-mono tabular-nums text-stone-500 dark:text-zinc-400">
                    T{t.tier}
                  </td>
                  <td
                    className={`py-1.5 px-2 font-mono font-semibold ${
                      t.status === 'healthy'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : t.status === 'open'
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {t.status}
                  </td>
                  <td className="py-1.5 px-2 text-right font-mono tabular-nums">
                    {t.latencyMs != null ? `${t.latencyMs}ms` : '—'}
                  </td>
                  <td className="py-1.5 px-3 text-[11px] text-stone-500 dark:text-zinc-400">
                    {t.note || (t.configured ? 'Active' : 'Optional key unset')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Read-Only RL & GBDT Policy Registry */}
      {hasRlPolicies && (
        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto text-xs">
          <div className="px-3.5 py-2 border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/70 dark:bg-[#06080D]/70 flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-stone-900 dark:text-zinc-100">
              RL &amp; GBDT Policy Registry (Read-Only)
            </span>
            <span className="font-mono tabular-nums text-[11px] text-stone-500 dark:text-zinc-400">
              {cards.rlPolicies!.filter((p) => p.status === 'DEPLOYED').length} / {cards.rlPolicies!.length} deployed
            </span>
          </div>
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-stone-200 dark:border-white/[0.08] text-[11px] text-stone-500 dark:text-zinc-400">
                <th className="py-1.5 px-3 font-medium">Sport</th>
                <th className="py-1.5 px-2 font-medium">Status</th>
                <th className="py-1.5 px-2 font-medium">Agent · Objective</th>
                <th className="py-1.5 px-2 font-medium text-right">Wilcoxon p</th>
                <th className="py-1.5 px-3 font-medium text-right">Provenance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
              {cards.rlPolicies!.map((p) => (
                <tr key={p.sport}>
                  <td className="py-1.5 px-3 font-mono font-semibold text-stone-900 dark:text-zinc-100">
                    {p.sport}
                  </td>
                  <td
                    className={`py-1.5 px-2 font-mono font-semibold ${
                      p.status === 'DEPLOYED'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-stone-500 dark:text-zinc-400'
                    }`}
                  >
                    {p.status}
                  </td>
                  <td className="py-1.5 px-2 font-mono text-[11px] text-stone-700 dark:text-zinc-300">
                    {p.agentId ? `${p.agentId} · ${p.rewardObjective}` : '—'}
                  </td>
                  <td className="py-1.5 px-2 text-right font-mono tabular-nums text-stone-800 dark:text-zinc-200">
                    {p.wilcoxonPValue != null ? p.wilcoxonPValue.toFixed(4) : '—'}
                  </td>
                  <td className="py-1.5 px-3 text-right">
                    {p.provenanceHash ? <CopyHashButton hash={p.provenanceHash} /> : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Read-Only RL Post-Gate Slate Signals */}
      {hasRlSignals && (
        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] overflow-x-auto text-xs">
          <div className="px-3.5 py-2 border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/70 dark:bg-[#06080D]/70 flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-stone-900 dark:text-zinc-100">
              RL Policy Consensus &amp; Post-Gate Audit
            </span>
            <span className="font-mono tabular-nums text-[11px] text-stone-500 dark:text-zinc-400">
              {cards.rlSignals!.length} evaluated
            </span>
          </div>
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-stone-200 dark:border-white/[0.08] text-[11px] text-stone-500 dark:text-zinc-400">
                <th className="py-1.5 px-3 font-medium">Event · Market</th>
                <th className="py-1.5 px-2 font-medium">RL Action</th>
                <th className="py-1.5 px-2 font-medium">Consensus</th>
                <th className="py-1.5 px-2 font-medium text-right">Units</th>
                <th className="py-1.5 px-3 font-medium text-right">Provenance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200/80 dark:divide-white/[0.08]">
              {cards.rlSignals!.slice(0, 8).map((s) => {
                const isVetoOrFade =
                  s.verdictStatus === 'VETOED_BY_GUARDRAIL' || s.deskAgreement === 'DIVERGE_LAY_FADE';
                const isAbstain = s.deskAgreement === 'RL_ABSTAIN_FILTER';
                const statusColor =
                  s.deploymentStatus === 'UNDEPLOYED'
                    ? 'text-stone-500 dark:text-zinc-400'
                    : isVetoOrFade
                      ? 'text-rose-700 dark:text-rose-400'
                      : isAbstain
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-emerald-700 dark:text-emerald-400';

                return (
                  <tr key={`${s.eventId}-${s.marketType}`}>
                    <td className="py-1.5 px-3">
                      <div className="font-medium text-stone-900 dark:text-zinc-100">
                        {s.eventName}
                      </div>
                      <div className="text-[11px] font-mono text-stone-500 dark:text-zinc-400">
                        {s.sport} · {s.marketType} · {s.pickLabel}
                      </div>
                    </td>
                    <td className={`py-1.5 px-2 font-mono font-semibold ${statusColor}`}>
                      {s.deploymentStatus === 'UNDEPLOYED'
                        ? 'UNDEPLOYED'
                        : `${s.action ?? 'ABSTAIN'} ${s.stakeTier ?? 0}x`}
                    </td>
                    <td className={`py-1.5 px-2 font-mono text-[11px] ${statusColor}`}>
                      {s.deskAgreement}
                      {s.guardrailVeto.length > 0 ? ` (${s.guardrailVeto.join(',')})` : ''}
                    </td>
                    <td className="py-1.5 px-2 text-right font-mono tabular-nums">
                      {s.recommendedUnits.toFixed(2)}u
                    </td>
                    <td className="py-1.5 px-3 text-right font-mono">
                      {s.provenanceHash ? (
                        <CopyHashButton hash={s.provenanceHash} />
                      ) : (
                        <span className="text-stone-400">—</span>
                      )}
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

interface AssistantAuditDrawerProps {
  message: DvkChatMessage;
}

function AssistantAuditDrawer({ message }: AssistantAuditDrawerProps) {
  const [open, setOpen] = useState(false);
  const [showReasoning, setShowReasoning] = useState(false);

  const stepCount = message.protocolSteps?.length ?? 0;
  const toolCount = message.toolCalls?.length ?? 0;
  const sourceCount = message.groundingSources?.length ?? 0;
  const hasReasoning = Boolean(message.deepseekReasoning);

  if (stepCount === 0 && toolCount === 0 && sourceCount === 0 && !hasReasoning) return null;

  return (
    <div className="mt-3 pt-2.5 border-t border-stone-200/70 dark:border-white/[0.08]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 text-xs font-mono text-stone-500 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-white transition-colors py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8FF01] rounded"
      >
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        <span>
          Audit trail
          {toolCount > 0 ? ` · ${toolCount} live tools` : ''}
          {stepCount > 0 ? ` · ${stepCount} steps` : ''}
          {sourceCount > 0 ? ` · ${sourceCount} web sources` : ''}
          {hasReasoning ? ' · DeepSeek reasoning' : ''}
        </span>
      </button>

      {open && (
        <div className="mt-2.5 space-y-3 text-xs">
          {toolCount > 0 && (
            <div className="space-y-1.5">
              <div className="font-medium text-stone-700 dark:text-zinc-300">
                Agentic tool invocations
              </div>
              <ol className="space-y-1 text-stone-600 dark:text-zinc-400">
                {message.toolCalls!.map((tc, idx) => {
                  const isErr = tc.summary.toLowerCase().startsWith('tool error');
                  return (
                    <li key={`${tc.tool}-${idx}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span
                        className={`font-mono text-[11px] shrink-0 ${
                          isErr
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {isErr ? 'ERR' : 'TOOL'}
                      </span>
                      <span className="font-mono text-[11px] font-medium text-stone-800 dark:text-zinc-200">
                        {tc.tool}
                      </span>
                      <span className="font-mono tabular-nums text-[10px] text-stone-400 dark:text-zinc-500">
                        ({tc.latencyMs}ms)
                      </span>
                      <span className="text-stone-600 dark:text-zinc-400">{tc.summary}</span>
                    </li>
                  );
                })}
              </ol>
            </div>
          )}

          {stepCount > 0 && (
            <div className="space-y-1.5">
              <div className="font-medium text-stone-700 dark:text-zinc-300">Protocol execution</div>
              <ol className="space-y-1 text-stone-600 dark:text-zinc-400">
                {message.protocolSteps!.map((s, idx) => (
                  <li key={idx} className="flex items-baseline gap-2">
                    <span
                      className={`font-mono text-[11px] shrink-0 ${
                        s.status === 'warn'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {s.status === 'warn' ? 'WARN' : 'OK'}
                    </span>
                    <span className="font-medium text-stone-800 dark:text-zinc-200">{s.step}:</span>
                    <span className="text-stone-600 dark:text-zinc-400">{s.detail}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {sourceCount > 0 && (
            <div className="space-y-1.5">
              <div className="font-medium text-stone-700 dark:text-zinc-300">
                Live web grounding sources
              </div>
              <ul className="space-y-1">
                {message.groundingSources!.map((src, idx) =>
                  isSafeHttpUrl(src.uri) ? (
                    <li key={idx}>
                      <a
                        href={src.uri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-emerald-700 dark:text-[#B8FF01] hover:underline break-all"
                      >
                        <span>{src.title}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    </li>
                  ) : null
                )}
              </ul>
            </div>
          )}

          {hasReasoning && (
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => setShowReasoning((v) => !v)}
                className="font-medium text-stone-700 dark:text-zinc-300 hover:text-stone-950 dark:hover:text-white underline underline-offset-2"
              >
                {showReasoning ? 'Hide DeepSeek reasoning trace' : 'Show DeepSeek reasoning trace'}
              </button>
              {showReasoning && (
                <pre className="p-3 rounded-xl bg-stone-100 dark:bg-[#0E131F] border border-stone-200 dark:border-white/[0.08] text-[11px] leading-relaxed font-mono text-stone-700 dark:text-zinc-300 whitespace-pre-wrap overflow-x-auto max-h-64">
                  {message.deepseekReasoning}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface MadMoneyChatbotProps {
  conversations: DvkConversation[];
  activeConversation: DvkConversation;
  sending: boolean;
  mode: DvkChatMode;
  domainFocus: string;
  userState: string;
  bankroll: number | null;
  health: WorkerHealthSummary | null;
  engines: EngineStatusResponse | null;
  draftInput: string;
  onDraftChange: (value: string) => void;
  onModeChange: (mode: DvkChatMode) => void;
  onDomainFocusChange: (domain: string) => void;
  onUserStateChange: (stateCode: string) => void;
  onBankrollChange: (bankroll: number | null) => void;
  onSelectConversation: (id: string) => void;
  onNewConversation: () => void;
  onDeleteConversation: (id: string) => void;
  onSendMessage: (overrideText?: string, overrideDomain?: string) => void;
  onRetryMessage?: (messageId: string) => void;
  onStopRequest: () => void;
  onInspectEvent: (eventId: string) => void;
  onUnlockRelease?: (releaseId: string, convictionIndex: number, title?: string) => void;
  slateRefreshNonce?: number;
  onOpenLegal?: (section: LegalDocSection) => void;
  onOpenDonation?: () => void;
}

export function MadMoneyChatbot({
  conversations,
  activeConversation,
  sending,
  mode,
  domainFocus,
  userState,
  bankroll,
  health,
  engines,
  draftInput,
  onDraftChange,
  onModeChange,
  onDomainFocusChange,
  onUserStateChange,
  onBankrollChange,
  onSelectConversation,
  onNewConversation,
  onDeleteConversation,
  onSendMessage,
  onRetryMessage,
  onStopRequest,
  onInspectEvent,
  onUnlockRelease,
  slateRefreshNonce = 0,
  onOpenLegal,
  onOpenDonation,
}: MadMoneyChatbotProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [bankrollDraft, setBankrollDraft] = useState(bankroll ? String(bankroll) : '');
  const [topEdges, setTopEdges] = useState<AuditedEventRow[]>([]);
  const [loadingEdges, setLoadingEdges] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Void unused prop warning cleanly while preserving public component contract
  void engines;

  useEffect(() => {
    setBankrollDraft(bankroll ? String(bankroll) : '');
  }, [bankroll]);

  // Fetch live qualifying edges for the Trading Desk landing overview
  useEffect(() => {
    if (activeConversation.messages.length > 0) return;
    let cancelled = false;
    setLoadingEdges(true);
    fetchAuditedSlate({ domain: domainFocus, bankroll })
      .then((res) => {
        if (cancelled || !res.ok) return;
        const qualifying = res.rows
          .filter((r) => r.audit.auditedStatus === 'qualifies' && (r.audit.calibratedEv ?? 0) > 0)
          .slice(0, 3);
        const fallbackLeans =
          qualifying.length > 0
            ? qualifying
            : res.rows
                .filter((r) => r.audit.auditedStatus === 'lean' && (r.audit.calibratedEv ?? 0) > 0)
                .slice(0, 3);
        setTopEdges(fallbackLeans);
      })
      .catch(() => {
        if (!cancelled) setTopEdges([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingEdges(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeConversation.messages.length, domainFocus, bankroll, slateRefreshNonce]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeConversation.messages.length, sending]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(180, Math.max(48, el.scrollHeight))}px`;
  }, [draftInput]);

  const handleBankrollBlur = () => {
    const cleaned = bankrollDraft.replace(/[^0-9.]/g, '');
    if (!cleaned) {
      onBankrollChange(null);
      return;
    }
    const n = Number(cleaned);
    if (Number.isFinite(n) && n >= 10 && n <= 10_000_000) {
      onBankrollChange(Math.round(n));
    } else {
      setBankrollDraft(bankroll ? String(bankroll) : '');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!sending && draftInput.trim().length >= 2) {
        onSendMessage();
      }
    }
  };

  const sidebarContent = (
    <div className="flex flex-col h-full">
      <div className="p-4 border-b border-stone-200 dark:border-white/[0.08] flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            onNewConversation();
            setSidebarOpen(false);
          }}
          className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-2 px-3 py-2 rounded-xl border border-stone-200 dark:border-white/15 bg-white dark:bg-[#0E131F] text-xs font-mono font-semibold text-stone-900 dark:text-white hover:bg-stone-100 dark:hover:border-white/30 transition-colors whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New conversation</span>
        </button>
        <button
          type="button"
          onClick={() => setSidebarOpen(false)}
          aria-label="Close sidebar"
          className="lg:hidden min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-stone-500 hover:text-stone-900 dark:hover:text-white"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Conversation list */}
      <div className="flex-1 min-h-[120px] overflow-y-auto p-3 space-y-1">
        <div className="px-2 py-1 font-mono text-[11px] uppercase tracking-wider text-stone-500 dark:text-zinc-400">
          Desk Sessions
        </div>
        {conversations.map((conv) => {
          const active = conv.id === activeConversation.id;
          const isRunning = conv.messages.some(
            (m) => m.role === 'assistant' && m.status === 'pending'
          );
          return (
            <div
              key={conv.id}
              className={`group flex items-center gap-1 rounded-xl border transition-colors ${
                active
                  ? 'bg-stone-200/80 dark:bg-[#0E131F] border-stone-300/70 dark:border-white/[0.12] text-stone-950 dark:text-white'
                  : 'border-transparent text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-[#0E131F]/60'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  onSelectConversation(conv.id);
                  setSidebarOpen(false);
                }}
                className="flex-1 min-w-0 min-h-[40px] px-2.5 py-2 text-left flex items-center gap-2 text-xs font-medium"
              >
                <MessageSquare
                  className={`w-3.5 h-3.5 shrink-0 ${
                    isRunning
                      ? 'text-emerald-600 dark:text-emerald-400 animate-pulse'
                      : active
                        ? 'text-stone-700 dark:text-[#B8FF01]'
                        : 'text-stone-400 dark:text-zinc-500'
                  }`}
                />
                <span className="truncate flex-1">{conv.title}</span>
                {isRunning && (
                  <span className="text-[10px] font-mono text-emerald-700 dark:text-emerald-400 shrink-0">
                    Running
                  </span>
                )}
              </button>
              {conversations.length > 1 && (
                <button
                  type="button"
                  onClick={() => onDeleteConversation(conv.id)}
                  aria-label={`Delete ${conv.title}`}
                  className="min-h-[36px] min-w-[32px] inline-flex items-center justify-center text-stone-400 hover:text-rose-600 dark:hover:text-rose-400 opacity-70 group-hover:opacity-100 transition-opacity"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Jurisdiction, Bankroll & Live Worker Readiness */}
      <div className="p-4 border-t border-stone-200 dark:border-white/[0.08] space-y-4 overflow-y-auto max-h-[68%]">
        <div>
          <label
            htmlFor="dvk-user-state"
            className="block font-mono text-[11px] uppercase tracking-wider text-stone-700 dark:text-zinc-400"
          >
            Jurisdiction (compliance context)
          </label>
          <select
            id="dvk-user-state"
            value={userState}
            onChange={(e) => onUserStateChange(e.target.value)}
            className="mt-1.5 w-full min-h-[38px] px-2.5 rounded-xl bg-white dark:bg-[#0E131F] border border-stone-200 dark:border-white/[0.12] text-xs font-medium text-stone-900 dark:text-[#F4F6FA] focus:outline-none focus:border-[#B8FF01]"
          >
            {US_STATE_OPTIONS.map((st) => (
              <option key={st.code} value={st.code}>
                {st.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="dvk-bankroll"
            className="block font-mono text-[11px] uppercase tracking-wider text-stone-700 dark:text-zinc-400"
          >
            Bankroll cap (optional, 2% max)
          </label>
          <div className="mt-1.5 relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono text-stone-400 dark:text-zinc-500">
              $
            </span>
            <input
              id="dvk-bankroll"
              type="text"
              inputMode="numeric"
              value={bankrollDraft}
              onChange={(e) => setBankrollDraft(e.target.value)}
              onBlur={handleBankrollBlur}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleBankrollBlur();
              }}
              placeholder="Unit sizing only"
              className="w-full min-h-[38px] pl-6 pr-3 rounded-xl bg-white dark:bg-[#0E131F] border border-stone-200 dark:border-white/[0.12] text-xs font-mono tabular-nums text-stone-900 dark:text-[#F4F6FA] placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none focus:border-[#B8FF01]"
            />
          </div>
          {bankroll && (
            <p className="mt-1 text-[11px] font-mono tabular-nums text-stone-500 dark:text-zinc-400">
              Single max: ${(bankroll * 0.02).toFixed(0)} · Parlay max: ${(bankroll * 0.015).toFixed(0)}
            </p>
          )}
        </div>

        {/* Subtle DVKbets Legal & Contact Micro-Footer */}
        <div className="pt-3 border-t border-stone-200/80 dark:border-white/[0.08] space-y-1 text-[11px] text-stone-500 dark:text-zinc-400">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <button
              type="button"
              onClick={() => {
                setSidebarOpen(false);
                onOpenLegal?.('terms');
              }}
              className="hover:text-stone-900 dark:hover:text-zinc-200 hover:underline underline-offset-2 transition-colors"
            >
              Terms
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => {
                setSidebarOpen(false);
                onOpenLegal?.('privacy');
              }}
              className="hover:text-stone-900 dark:hover:text-zinc-200 hover:underline underline-offset-2 transition-colors"
            >
              Privacy
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => {
                setSidebarOpen(false);
                onOpenLegal?.('responsible');
              }}
              className="hover:text-stone-900 dark:hover:text-zinc-200 hover:underline underline-offset-2 transition-colors"
            >
              Responsible Gaming
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <a
              href="mailto:support@dvkbets.com"
              className="hover:text-stone-900 dark:hover:text-zinc-200 hover:underline underline-offset-2 transition-colors"
            >
              Support
            </a>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => {
                setSidebarOpen(false);
                onOpenLegal?.('contact');
              }}
              className="hover:text-stone-900 dark:hover:text-zinc-200 hover:underline underline-offset-2 transition-colors"
            >
              Affiliates &amp; Legal
            </button>
            <span aria-hidden="true">·</span>
            {onOpenDonation && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setSidebarOpen(false);
                    onOpenDonation();
                  }}
                  className="hover:text-stone-900 dark:hover:text-zinc-200 hover:underline underline-offset-2 transition-colors"
                >
                  Donate
                </button>
                <span aria-hidden="true">·</span>
              </>
            )}
            <span>DVKbets™ 18+</span>
          </div>
        </div>
      </div>
    </div>
  );

  const hasMessages = activeConversation.messages.length > 0;

  return (
    <div className="flex-1 flex min-h-0 max-w-[1440px] w-full mx-auto">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-[272px] shrink-0 border-r border-stone-200 dark:border-white/[0.08] bg-stone-50/70 dark:bg-[#06080D]">
        {sidebarContent}
      </aside>

      {/* Mobile Slide-Over Thread Drawer */}
      {sidebarOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-xs"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[284px] max-w-[85vw] bg-stone-50 dark:bg-[#06080D] border-r border-stone-200 dark:border-white/[0.08] h-full">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Conversational Canvas */}
      <section className="relative flex-1 flex flex-col min-w-0 bg-white dark:bg-[#06080D]">
        {/* Mobile compact bar */}
        <div className="lg:hidden flex items-center justify-between px-4 py-2 border-b border-stone-200 dark:border-white/[0.08] bg-stone-50/60 dark:bg-[#06080D]">
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            className="min-h-[38px] inline-flex items-center gap-1.5 text-xs font-medium text-stone-700 dark:text-zinc-300"
          >
            <History className="w-4 h-4" />
            <span className="truncate max-w-[180px]">{activeConversation.title}</span>
          </button>
          <span className="text-[11px] font-mono text-stone-500 dark:text-zinc-400">
            State: {userState}
          </span>
        </div>

        {/* Circuit breaker banner if upstream market is tripped */}
        {health?.marketCircuitWarning && (
          <div className="px-4 sm:px-6 py-2.5 bg-amber-50 dark:bg-amber-500/10 border-b border-amber-200/80 dark:border-amber-500/40 text-xs font-mono text-amber-900 dark:text-amber-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{health.marketCircuitWarning}</span>
          </div>
        )}

        {/* Message Scroll Area */}
        <div className="relative flex-1 overflow-y-auto px-4 sm:px-8 py-6">
          {!hasMessages && (
            <div
              aria-hidden="true"
              className="pointer-events-none hidden dark:block absolute inset-x-0 top-0 h-72 bg-[radial-gradient(ellipse_at_top_left,rgba(184,255,1,0.11),transparent_50%),radial-gradient(ellipse_at_top_right,rgba(255,184,0,0.09),transparent_48%)]"
            />
          )}
          <div className="relative max-w-3xl mx-auto">
            {!hasMessages ? (
              <div className="py-5 sm:py-8 space-y-7">
                <div className="space-y-2.5">
                  <h1 className="font-display text-3xl sm:text-5xl font-bold tracking-tight leading-[1.04] text-stone-950 dark:text-white">
                    Evidence-backed sports market intelligence
                  </h1>
                  <p className="text-sm sm:text-[15px] text-stone-600 dark:text-zinc-300 max-w-2xl leading-relaxed">
                    Audit any matchup, player prop, or cross-book line with Shin/Power de-vigging,
                    push-adjusted break-even thresholds, fractional Kelly sizing, and{' '}
                    <span className="font-mono text-[13px] text-stone-900 dark:text-[#B8FF01]">
                      {userState}
                    </span>{' '}
                    jurisdiction rules.
                  </p>
                </div>

                {/* Live Qualifying Edges Strip — immediate evidence-backed predictions */}
                {(loadingEdges || topEdges.length > 0) && (
                  <div className="space-y-2.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <h2 className="font-mono text-[11px] uppercase tracking-wider text-stone-500 dark:text-zinc-400">
                        Live calibrated edges · {domainFocus === 'all' ? 'All sports' : domainFocus.toUpperCase()}
                      </h2>
                      <span className="text-[11px] font-mono tabular-nums text-stone-400 dark:text-zinc-400">
                        Click any edge to audit
                      </span>
                    </div>

                    {loadingEdges ? (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 animate-pulse">
                        {[0, 1, 2].map((i) => (
                          <div
                            key={i}
                            className="h-32 rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-stone-50 dark:bg-[#0E131F]"
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                        {topEdges.map((row) => {
                          const a = row.audit;
                          const conv = row.item.convictionIndex ?? a.confidence ?? 70;
                          const tier =
                            row.item.requiredTier ??
                            a.requiredTier ??
                            (conv >= 90 ? 'apex' : conv >= 80 ? 'sharp' : 'clubhouse');
                          const isRowLocked = a.locked === true || row.item.locked === true;
                          const tierCardStyle =
                            tier === 'apex'
                              ? 'border-stone-200 dark:border-[#FFB800]/45 dark:shadow-[0_0_32px_rgba(255,184,0,0.08)]'
                              : tier === 'sharp'
                                ? 'border-stone-200 dark:border-[#B8FF01]/45 dark:shadow-[0_0_32px_rgba(184,255,1,0.08)]'
                                : 'border-stone-200 dark:border-white/[0.08] dark:hover:border-white/[0.15]';
                          return (
                            <div
                              key={a.eventId}
                              className={`rounded-2xl border bg-stone-50/60 dark:bg-[#0E131F] p-4 flex flex-col justify-between gap-2.5 transition-colors ${tierCardStyle}`}
                            >
                              <div className="space-y-1">
                                <div className="flex items-center justify-between gap-2 text-[11px] text-stone-500 dark:text-zinc-400">
                                  <span className="truncate font-mono">
                                    {a.leagueName}
                                    {row.item.neutralSite ? ' · Neutral' : ''}
                                  </span>
                                  {isRowLocked ? (
                                    <span
                                      className={`font-mono tabular-nums text-[10px] font-semibold uppercase shrink-0 ${
                                        tier === 'apex'
                                          ? 'text-amber-700 dark:text-[#FFB800]'
                                          : 'text-amber-600 dark:text-[#B8FF01]'
                                      }`}
                                    >
                                      Conviction {conv} · {tier}
                                    </span>
                                  ) : (
                                    <span className="font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400 shrink-0">
                                      EV +{((a.calibratedEv ?? 0) * 100).toFixed(1)}%
                                    </span>
                                  )}
                                </div>
                                <div className="font-display text-sm font-bold text-stone-950 dark:text-white leading-snug">
                                  {isRowLocked ? (
                                    <span
                                      className={`inline-flex items-center gap-1.5 ${
                                        tier === 'apex'
                                          ? 'text-amber-700 dark:text-[#FFB800]'
                                          : 'text-amber-700 dark:text-[#B8FF01]'
                                      }`}
                                    >
                                      <Lock className="w-3.5 h-3.5 shrink-0" />
                                      <span>Paywall Protected Report</span>
                                    </span>
                                  ) : (
                                    <>
                                      {a.pickLabel}{' '}
                                      <span className="font-mono text-xs font-semibold text-stone-600 dark:text-zinc-300">
                                        ({a.americanOdds || '—'})
                                      </span>
                                    </>
                                  )}
                                </div>
                                <div className="flex items-center justify-between gap-2 text-[11px] text-stone-600 dark:text-zinc-400">
                                  <span className="truncate">{a.eventName}</span>
                                  <span className="shrink-0 font-mono text-[10px] font-medium px-1.5 py-0.5 rounded-md border border-stone-200 dark:border-white/15 bg-white dark:bg-white/[0.04] text-stone-700 dark:text-zinc-300">
                                    {a.marketProviderLabel || 'Unverified Book'}
                                  </span>
                                </div>
                              </div>

                              <div className="space-y-2 pt-2 border-t border-stone-200/80 dark:border-white/[0.08]">
                                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-stone-600 dark:text-zinc-400">
                                  {isRowLocked ? (
                                    <>
                                      <span className="truncate">
                                        {row.item.sourceCatalystTags?.slice(0, 2).join(' · ') || 'Target line & sizing protected'}
                                      </span>
                                      <span className="font-semibold text-stone-500 dark:text-zinc-400">—</span>
                                    </>
                                  ) : (
                                    <>
                                      <span>
                                        {(a.calibratedProb * 100).toFixed(1)}% vs{' '}
                                        {a.breakEvenProb != null ? `${(a.breakEvenProb * 100).toFixed(1)}% BE` : 'mkt'}
                                      </span>
                                      <span className="font-semibold text-stone-900 dark:text-white">
                                        {a.calibratedStakeUnits.toFixed(2)}u
                                      </span>
                                    </>
                                  )}
                                </div>
                                <div className="flex items-center gap-1.5">
                                  {isRowLocked && onUnlockRelease ? (
                                    <button
                                      type="button"
                                      onClick={() => onUnlockRelease(a.eventId, conv, a.eventName)}
                                      className={`flex-1 min-h-[36px] inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded-xl text-[#06080D] text-[11px] font-bold transition-colors whitespace-nowrap ${
                                        tier === 'apex'
                                          ? 'bg-[#FFB800] hover:bg-[#FFC633] shadow-[0_0_24px_rgba(255,184,0,0.22)]'
                                          : 'bg-[#B8FF01] hover:bg-[#C8FF33] shadow-[0_0_24px_rgba(184,255,1,0.22)]'
                                      }`}
                                    >
                                      <Lock className="w-3 h-3" />
                                      <span>Unlock &ldquo;The Why&rdquo;</span>
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={sending}
                                      onClick={() =>
                                        onSendMessage(
                                          `Audit ${a.eventName} (${a.leagueName}, eventId:${a.eventId}). Should I bet ${a.pickLabel} (${a.americanOdds || 'no line'}) or pass? Break down raw vs calibrated prob, push-adjusted break-even, non-market evidence, live injury/news catalysts, and Kelly sizing.`,
                                          a.domain
                                        )
                                      }
                                      className="flex-1 min-h-[36px] px-2.5 py-1 rounded-xl bg-stone-900 dark:bg-white text-white dark:text-[#06080D] text-[11px] font-bold hover:bg-stone-800 dark:hover:bg-zinc-200 transition-colors whitespace-nowrap"
                                    >
                                      Audit Play
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => onInspectEvent(a.eventId)}
                                    aria-label={`Inspect ${a.eventName}`}
                                    className="min-h-[36px] px-2.5 py-1 rounded-xl border border-stone-200 dark:border-white/15 bg-white dark:bg-[#06080D] text-stone-600 dark:text-zinc-300 hover:bg-stone-50 dark:hover:border-white/30 transition-colors"
                                  >
                                    <ArrowUpRight className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Curated Research Prompt Grid */}
                <div className="space-y-2.5">
                  <div className="font-mono text-[11px] uppercase tracking-wider text-stone-500 dark:text-zinc-400">
                    Start a research session
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    {DESK_STARTER_PROMPTS.map((item) => (
                      <button
                        key={item.domainLabel}
                        type="button"
                        disabled={sending}
                        onClick={() => onSendMessage(item.prompt, item.sportDomain)}
                        className="text-left p-4 rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-white dark:bg-[#0E131F] hover:border-stone-300 dark:hover:border-[#B8FF01]/40 hover:bg-stone-50/70 dark:hover:bg-[#0E131F] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8FF01]"
                      >
                        <div className="text-[11px] font-mono uppercase tracking-wider font-semibold text-emerald-700 dark:text-[#B8FF01]">
                          {item.domainLabel}
                        </div>
                        <div className="mt-1 font-display text-sm font-bold text-stone-900 dark:text-white">
                          {item.label}
                        </div>
                        <p className="mt-1 text-xs text-stone-500 dark:text-zinc-400 line-clamp-1 leading-relaxed">
                          {item.subtitle}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Quantitative Standards Strip */}
                <div className="pt-4 border-t border-stone-200/80 dark:border-white/[0.08] grid grid-cols-1 sm:grid-cols-3 gap-5 text-xs text-stone-600 dark:text-zinc-400">
                  <div>
                    <div className="font-semibold text-stone-900 dark:text-white">
                      Unbiased Pricing &amp; Shrinkage
                    </div>
                    <p className="mt-0.5 leading-relaxed">
                      Shin/Power de-vigging on skewed and 3-way markets with conservative shrinkage
                      toward sharp consensus before sizing.
                    </p>
                  </div>
                  <div>
                    <div className="font-semibold text-stone-900 dark:text-white">
                      Push-Aware EV &amp; Kelly Caps
                    </div>
                    <p className="mt-0.5 leading-relaxed">
                      Requires calibrated probability to clear break-even after push mass; halts
                      sizing on stale quotes, injuries, or palp outliers.
                    </p>
                  </div>
                  <div>
                    <div className="font-semibold text-stone-900 dark:text-white">
                      Strict Market Isolation
                    </div>
                    <p className="mt-0.5 leading-relaxed">
                      Moneyline, spread, total, period, and prop signals stay strictly partitioned
                      with {userState} compliance context applied.
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-8 pb-4">
                {activeConversation.messages.map((msg) => {
                  if (msg.role === 'user') {
                    return (
                      <div key={msg.id} className="flex justify-end">
                        <div className="max-w-[85%] sm:max-w-[75%] rounded-2xl bg-stone-900 dark:bg-white text-white dark:text-[#06080D] font-medium px-4 py-3 text-sm sm:text-[15px] leading-relaxed">
                          {msg.content}
                        </div>
                      </div>
                    );
                  }

                  if (msg.status === 'pending') {
                    const stageLabel = msg.pendingStage || 'Thinking…';
                    const isDeepStage =
                      stageLabel !== 'Thinking…' && stageLabel !== 'Retrying…';
                    return (
                      <article key={msg.id} className="space-y-2 py-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-stone-500 dark:text-zinc-400">
                          <span className="font-semibold text-stone-900 dark:text-white">
                            Don&apos;s Vegas Killer
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="text-stone-700 dark:text-[#B8FF01] font-mono text-[11px]">
                            {stageLabel}
                          </span>
                        </div>
                        <div className="space-y-2 animate-pulse max-w-xl">
                          <div className="h-3.5 w-full rounded bg-stone-200 dark:bg-[#0E131F]" />
                          <div className="h-3.5 w-5/6 rounded bg-stone-200 dark:bg-[#0E131F]" />
                          {isDeepStage && (
                            <div className="h-3.5 w-2/3 rounded bg-stone-100 dark:bg-[#0E131F]/60" />
                          )}
                        </div>
                        {isDeepStage && (
                          <p className="text-[11px] font-mono text-stone-500 dark:text-zinc-400">
                            Running on server — safe to switch tabs or leave the app; response resumes automatically when you return.
                          </p>
                        )}
                      </article>
                    );
                  }

                  const normalizedMsg = normalizeAssistantMessage(msg);

                  return (
                    <article key={normalizedMsg.id} className="space-y-2">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-stone-500 dark:text-zinc-400">
                        <span className="font-semibold text-stone-900 dark:text-white">
                          Don&apos;s Vegas Killer
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{providerSummaryLabel(normalizedMsg)}</span>
                        {normalizedMsg.quoteTimestamp && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">
                              Quote {formatShortTime(normalizedMsg.quoteTimestamp)}
                            </span>
                          </>
                        )}
                      </div>

                      {normalizedMsg.error ? (
                        <div className="rounded-2xl border border-rose-200 dark:border-rose-500/40 bg-rose-50/70 dark:bg-rose-500/10 p-4 text-sm text-rose-900 dark:text-rose-200 flex flex-wrap items-center justify-between gap-3">
                          <span>{normalizedMsg.error}</span>
                          {onRetryMessage && !sending && (
                            <button
                              type="button"
                              onClick={() => onRetryMessage(normalizedMsg.id)}
                              className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-300 dark:border-rose-400/40 bg-white dark:bg-[#0E131F] text-xs font-semibold text-rose-800 dark:text-rose-200 hover:bg-rose-50 dark:hover:bg-rose-500/20 transition-colors whitespace-nowrap shrink-0"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>Retry</span>
                            </button>
                          )}
                        </div>
                      ) : (
                        <>
                          {normalizedMsg.warnings && normalizedMsg.warnings.length > 0 && (
                            <div className="rounded-xl border border-amber-200/80 dark:border-amber-500/40 bg-amber-50/70 dark:bg-amber-500/10 px-3.5 py-2.5 space-y-1 text-xs font-mono text-amber-900 dark:text-amber-200">
                              {normalizedMsg.warnings.map((w, idx) => (
                                <div key={idx} className="flex items-start gap-2">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                  <span>{w}</span>
                                </div>
                              ))}
                            </div>
                          )}

                          <MarkdownProse content={normalizedMsg.content} />

                          {normalizedMsg.deskCards && (
                            <DeskStructuredCardsView cards={normalizedMsg.deskCards} />
                          )}

                          <DvkPickCards
                            picks={normalizedMsg.picks || []}
                            parlay={normalizedMsg.parlay}
                            onInspectEvent={onInspectEvent}
                            onUnlockRelease={onUnlockRelease}
                          />

                          <AssistantAuditDrawer message={normalizedMsg} />
                        </>
                      )}
                    </article>
                  );
                })}

                <div ref={bottomRef} />
              </div>
            )}
          </div>
        </div>

        {/* Bottom Composer Dock */}
        <div className="border-t border-stone-200 dark:border-white/[0.08] bg-stone-50/80 dark:bg-[#06080D]/90 backdrop-blur-md px-4 sm:px-8 py-3.5">
          <div className="max-w-3xl mx-auto space-y-2.5">
            <div className="rounded-2xl border border-stone-200 dark:border-white/[0.12] bg-white dark:bg-[#0E131F] focus-within:border-stone-400 dark:focus-within:border-[#B8FF01]/50 transition-colors p-2">
              <textarea
                ref={textareaRef}
                rows={1}
                value={draftInput}
                onChange={(e) => onDraftChange(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Chat naturally, ask about betting math, check a game or player, or run a deep multi-book audit…"
                aria-label="Message Don's Vegas Killer trading desk"
                className="w-full resize-none bg-transparent px-2.5 py-1.5 text-sm sm:text-[15px] text-stone-900 dark:text-[#F4F6FA] placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:outline-none leading-relaxed"
              />

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 px-1 border-t border-stone-100 dark:border-white/[0.08]">
                <div className="flex flex-wrap items-center gap-2">
                  {/* Agent Engine Segmented Control */}
                  <div
                    role="group"
                    aria-label="Agent engine"
                    className="inline-flex items-center p-1 rounded-xl bg-stone-100 dark:bg-[#06080D] border border-stone-200/80 dark:border-white/[0.08]"
                  >
                    {(
                      [
                        { key: 'dual', label: 'Dual Agent' },
                        { key: 'gemini', label: 'Gemini' },
                        { key: 'deepseek', label: 'DeepSeek' },
                        { key: 'worker', label: 'Quant Desk' },
                      ] as Array<{ key: DvkChatMode; label: string }>
                    ).map((opt) => {
                      const active = mode === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => onModeChange(opt.key)}
                          className={`min-h-[30px] px-2.5 py-1 rounded-lg font-mono text-xs whitespace-nowrap shrink-0 transition-colors ${
                            active
                              ? 'bg-white dark:bg-[#B8FF01] text-stone-950 dark:text-[#06080D] font-bold shadow-xs'
                              : 'text-stone-600 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-white'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Sport Domain Select */}
                  <select
                    aria-label="Sport focus"
                    value={domainFocus}
                    onChange={(e) => onDomainFocusChange(e.target.value)}
                    className="min-h-[36px] px-2.5 py-1 rounded-xl bg-stone-100 dark:bg-[#06080D] border border-stone-200/80 dark:border-white/[0.08] font-mono text-xs font-medium text-stone-700 dark:text-zinc-200 focus:outline-none focus:border-[#B8FF01]"
                  >
                    {FOCUS_DOMAINS.map((d) => (
                      <option key={d.key} value={d.key}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>

                {sending ? (
                  <button
                    type="button"
                    onClick={onStopRequest}
                    className="min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-rose-700 text-white text-xs font-bold hover:bg-rose-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onSendMessage()}
                    disabled={draftInput.trim().length < 2}
                    className="min-h-[36px] inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-emerald-700 dark:bg-[#B8FF01] text-white dark:text-[#06080D] text-xs font-bold hover:bg-emerald-800 dark:hover:bg-[#C8FF33] dark:shadow-[0_0_24px_rgba(184,255,1,0.22)] disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
                  >
                    <span>Send</span>
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-[11px] text-stone-500 dark:text-zinc-400 text-center">
              <span>
                Informational analytics only (not a sportsbook or financial advice) · 18+/21+
              </span>
              {onOpenLegal && (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => onOpenLegal('terms')}
                    className="hover:text-stone-900 dark:hover:text-white underline-offset-2 hover:underline transition-colors"
                  >
                    Terms
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => onOpenLegal('privacy')}
                    className="hover:text-stone-900 dark:hover:text-white underline-offset-2 hover:underline transition-colors"
                  >
                    Privacy
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => onOpenLegal('responsible')}
                    className="hover:text-stone-900 dark:hover:text-white underline-offset-2 hover:underline transition-colors"
                  >
                    Responsible Gaming
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => onOpenLegal('contact')}
                    className="hover:text-stone-900 dark:hover:text-white underline-offset-2 hover:underline transition-colors"
                  >
                    Contact
                  </button>
                </>
              )}
              {onOpenDonation && (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={onOpenDonation}
                    className="hover:text-stone-900 dark:hover:text-white underline-offset-2 hover:underline transition-colors"
                  >
                    Donate
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
