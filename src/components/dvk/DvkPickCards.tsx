import { useState } from 'react';
import { ArrowUpRight, AlertTriangle, Check, Copy, Lock, ShieldCheck, Sparkles } from 'lucide-react';
import { validateOddsEvConsistency } from '../../lib/marketIsolation';
import type { RlPolicySignalSummary } from '../../lib/rl/types';
import type { DvkParlaySummary, DvkPickCard } from '../../types/dvk';

function statusText(status: DvkPickCard['status']): { label: string; className: string } {
  switch (status) {
    case 'actionable':
      return {
        label: 'Qualifies',
        className: 'text-emerald-700 dark:text-emerald-400 font-semibold',
      };
    case 'lean':
      return {
        label: 'Lean',
        className: 'text-amber-700 dark:text-amber-400 font-semibold',
      };
    case 'agent_estimate':
      return {
        label: 'Agent-Side Prop Estimate',
        className: 'text-amber-700 dark:text-amber-400 font-semibold',
      };
    case 'model_only':
      return {
        label: 'Model-Only (Do Not Size)',
        className: 'text-stone-500 dark:text-zinc-400 font-medium',
      };
    default:
      return {
        label: 'Pass',
        className: 'text-rose-700 dark:text-rose-400 font-semibold',
      };
  }
}

function fmtPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v.toFixed(1)}%`;
}

function fmtSigned(v: number | null | undefined, suffix: string): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : ''}${v.toFixed(1)}${suffix}`;
}

interface RlProvenanceStripProps {
  signal: RlPolicySignalSummary;
}

function RlProvenanceStrip({ signal }: RlProvenanceStripProps) {
  const [copied, setCopied] = useState(false);

  if (signal.deploymentStatus === 'UNDEPLOYED') return null;

  const isVeto = signal.verdictStatus === 'VETOED_BY_GUARDRAIL' || signal.deskAgreement === 'GUARDRAIL_VETO';
  const isShadow = signal.deploymentStatus === 'SHADOW_UNVERIFIED';
  const isFade = signal.deskAgreement === 'DIVERGE_LAY_FADE';
  const isAbstain = signal.deskAgreement === 'RL_ABSTAIN_FILTER';

  const toneClasses = isVeto
    ? 'border-rose-500/30 bg-rose-50/70 dark:bg-rose-500/10 text-rose-800 dark:text-rose-300'
    : isShadow
      ? 'border-amber-500/35 bg-amber-50/70 dark:bg-amber-500/10 text-amber-800 dark:text-amber-200'
      : isFade
        ? 'border-rose-500/30 bg-rose-50/70 dark:bg-rose-500/10 text-rose-800 dark:text-rose-300'
        : isAbstain
          ? 'border-amber-500/35 bg-amber-50/70 dark:bg-amber-500/10 text-amber-800 dark:text-amber-200'
          : 'border-emerald-500/30 bg-emerald-50/70 dark:bg-emerald-500/10 text-emerald-800 dark:text-emerald-300';

  const shortHash = signal.provenanceHash ? `#${signal.provenanceHash.slice(0, 8)}` : null;

  const actionLabel = isVeto
    ? `VETOED_BY_GUARDRAIL · 0.00u${signal.guardrailVeto.length > 0 ? ` (${signal.guardrailVeto.join(', ')})` : ''}`
    : `${signal.action ?? 'ABSTAIN'} ${signal.stakeTier ?? 0}x`;

  const handleCopy = () => {
    if (!signal.provenanceHash || !navigator?.clipboard?.writeText) return;
    navigator.clipboard
      .writeText(signal.provenanceHash)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {});
  };

  return (
    <div
      className={`mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] tabular-nums ${toneClasses}`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="font-semibold">{isShadow ? 'RL SHADOW (UNVERIFIED)' : 'RL'}</span>
        <span aria-hidden="true">·</span>
        <span>{signal.agentId || 'POLICY'}</span>
        <span aria-hidden="true">·</span>
        <span className="font-semibold">{actionLabel}</span>
        {signal.wilcoxonPValue != null && (
          <>
            <span aria-hidden="true">·</span>
            <span>p={signal.wilcoxonPValue.toFixed(4)}</span>
          </>
        )}
        {shortHash && (
          <>
            <span aria-hidden="true">·</span>
            <span title={signal.provenanceHash || undefined}>{shortHash}</span>
          </>
        )}
      </div>

      {signal.provenanceHash && (
        <button
          type="button"
          onClick={handleCopy}
          title={`Copy full SHA-256: ${signal.provenanceHash}`}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-current/25 hover:bg-black/5 dark:hover:bg-white/5 transition-colors text-[10px]"
        >
          {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? 'Copied' : 'SHA-256'}</span>
        </button>
      )}
    </div>
  );
}

interface DvkPickCardsProps {
  picks: DvkPickCard[];
  parlay?: DvkParlaySummary | null;
  onInspectEvent?: (eventId: string) => void;
  onUnlockRelease?: (releaseId: string, convictionIndex: number, title?: string) => void;
}

function tierBadgeClass(tier: 'clubhouse' | 'sharp' | 'apex'): string {
  if (tier === 'apex') {
    return 'border-[#FFB800]/50 bg-[#FFB800]/15 text-[#FFB800]';
  }
  if (tier === 'sharp') {
    return 'border-[#B8FF01]/50 bg-[#B8FF01]/15 text-[#B8FF01]';
  }
  return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
}

export function DvkPickCards({
  picks,
  parlay,
  onInspectEvent,
  onUnlockRelease,
}: DvkPickCardsProps) {
  if ((!picks || picks.length === 0) && !parlay) return null;

  return (
    <div className="mt-4 space-y-3">
      {/* Parlay Summary Sheet */}
      {parlay && (
        <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-stone-50/70 dark:bg-[#0E131F] p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-stone-200 dark:border-white/[0.08]">
            <div>
              <p className="text-xs text-stone-500 dark:text-zinc-400">
                {parlay.legCount}-Leg Parlay Audit
                <span aria-hidden="true"> · </span>
                <span
                  className={
                    parlay.qualified
                      ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                      : 'text-rose-700 dark:text-rose-400 font-semibold'
                  }
                >
                  {parlay.qualified ? 'Qualifies (0.15x Kelly)' : 'Pass (No Qualifying Parlay)'}
                </span>
              </p>
              <p className="text-sm font-medium text-stone-900 dark:text-zinc-100 mt-0.5">
                {parlay.correlationTreatment}
              </p>
            </div>
            <div className="font-mono tabular-nums text-right">
              <div className="text-base font-semibold text-stone-950 dark:text-zinc-50">
                {parlay.parlayAmericanOdds || '—'}
                {parlay.parlayDecimalOdds != null && (
                  <span className="text-xs font-normal text-stone-500 dark:text-zinc-400 ml-1.5">
                    ({parlay.parlayDecimalOdds.toFixed(2)}x)
                  </span>
                )}
              </div>
              <div className="text-xs text-stone-500 dark:text-zinc-400">
                Stake: {parlay.recommendedUnits.toFixed(2)}u
                {parlay.recommendedDollars != null ? ` ($${parlay.recommendedDollars.toFixed(0)})` : ''}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 py-3 text-xs">
            <div>
              <div className="text-stone-500 dark:text-zinc-400">Adjusted Joint Prob</div>
              <div className="font-mono tabular-nums text-sm font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                {fmtPct(parlay.jointProbPct)}
              </div>
            </div>
            <div>
              <div className="text-stone-500 dark:text-zinc-400">Parlay EV (Offered)</div>
              <div
                className={`font-mono tabular-nums text-sm font-semibold mt-0.5 ${
                  (parlay.parlayEvPct ?? 0) > 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-rose-700 dark:text-rose-400'
                }`}
              >
                {fmtSigned(parlay.parlayEvPct, '%')}
              </div>
            </div>
            <div className="col-span-2 sm:col-span-1">
              <div className="text-stone-500 dark:text-zinc-400">Parlay Kelly Cap</div>
              <div className="font-mono tabular-nums text-sm font-semibold text-stone-900 dark:text-zinc-100 mt-0.5">
                {parlay.recommendedUnits.toFixed(2)}u / 2.0u max
              </div>
            </div>
          </div>

          {(parlay.jointProbNote || parlay.disclosure) && (
            <div className="pt-2.5 border-t border-stone-200/80 dark:border-white/[0.08] space-y-1 text-xs text-stone-600 dark:text-zinc-400">
              {parlay.jointProbNote && <p>{parlay.jointProbNote}</p>}
              {parlay.disclosure && <p className="text-stone-700 dark:text-zinc-300">{parlay.disclosure}</p>}
            </div>
          )}
        </div>
      )}

      {/* Individual Audited Pick Cards */}
      {picks.map((card, idx) => {
        const isSyntheticOrModelOnly =
          card.status === 'model_only' || card.origin === 'agent_side_prop';
        const consistency = validateOddsEvConsistency({
          odds: card.price,
          modelProb: card.calibratedProbPct ?? card.rawProbPct,
          evPct: card.calibratedEvPct,
          marketType: card.market,
          pushProb: card.pushProbPct != null ? card.pushProbPct / 100 : 0,
          provenanceTier: card.status === 'model_only' ? 'model_only' : undefined,
        });
        const flagged = consistency.flagged_for_review;
        const sizingHalted = flagged || isSyntheticOrModelOnly;
        const st = flagged
          ? {
              label: 'Flagged for Review — Sizing Halted',
              className: 'text-amber-700 dark:text-amber-400 font-semibold',
            }
          : statusText(card.status);
        const convictionVal =
          card.convictionIndex ??
          (card.confidenceScore != null ? Math.max(0, Math.min(100, Math.round(card.confidenceScore))) : 72);
        const derivedTier =
          card.requiredTier ??
          (convictionVal >= 90 ? 'apex' : convictionVal >= 80 ? 'sharp' : 'clubhouse');
        const isLocked = card.locked === true;
        const cardBorderGlow =
          derivedTier === 'apex'
            ? 'border-stone-200 dark:border-[#FFB800]/45 dark:shadow-[0_0_32px_rgba(255,184,0,0.08)]'
            : derivedTier === 'sharp'
              ? 'border-stone-200 dark:border-[#B8FF01]/45 dark:shadow-[0_0_32px_rgba(184,255,1,0.08)]'
              : 'border-stone-200 dark:border-white/[0.08]';
        return (
          <div
            key={`${card.eventId || card.eventName}-${idx}`}
            data-market-type={card.market}
            className={`rounded-2xl border bg-white dark:bg-[#0E131F] p-5 ${cardBorderGlow}`}
          >
            {/* Header row: quiet metadata + primary pick + inspect action */}
            <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-stone-200/80 dark:border-white/[0.08]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-stone-500 dark:text-zinc-400">
                  <span>{card.league}</span>
                  <span aria-hidden="true">·</span>
                  <span>{card.marketSource}</span>
                  <span aria-hidden="true">·</span>
                  <span className={st.className}>{st.label}</span>
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded-md border font-mono text-[11px] tabular-nums font-semibold uppercase ${tierBadgeClass(derivedTier)}`}
                  >
                    DVK Conviction {convictionVal} · {derivedTier}
                  </span>
                </div>
                <h4 className="font-display text-base sm:text-lg font-bold text-stone-950 dark:text-white mt-1">
                  {isLocked ? 'Paywall Protected Intelligence Report' : card.pick}{' '}
                  {!isLocked && (
                    <span className="font-mono tabular-nums font-semibold text-stone-700 dark:text-zinc-300">
                      ({card.price})
                    </span>
                  )}
                </h4>
                <p className="text-xs text-stone-600 dark:text-zinc-400 mt-0.5">
                  {card.eventName}
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {isLocked && card.eventId && onUnlockRelease && (
                  <button
                    type="button"
                    onClick={() => onUnlockRelease(card.eventId!, convictionVal, card.eventName)}
                    className={`min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-[#06080D] text-xs font-bold whitespace-nowrap transition-colors ${
                      derivedTier === 'apex'
                        ? 'bg-[#FFB800] hover:bg-[#FFC633] shadow-[0_0_24px_rgba(255,184,0,0.22)]'
                        : 'bg-[#B8FF01] hover:bg-[#C8FF33] shadow-[0_0_24px_rgba(184,255,1,0.22)]'
                    }`}
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>Unlock &ldquo;The Why&rdquo;</span>
                  </button>
                )}
                {card.eventId && onInspectEvent && (
                  <button
                    type="button"
                    onClick={() => onInspectEvent(card.eventId!)}
                    className="min-h-[36px] inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-stone-200 dark:border-white/15 bg-white dark:bg-[#06080D] text-xs font-mono text-stone-700 dark:text-zinc-200 hover:bg-stone-50 dark:hover:border-white/30 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8FF01]"
                  >
                    <span>Inspect Event</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {flagged && consistency.reason && (
              <div
                role="alert"
                className="mt-3 flex items-start gap-2 rounded-lg bg-amber-50/80 dark:bg-amber-500/10 border border-amber-200/80 dark:border-amber-500/40 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>Flagged for review (Sizing halted — 0.00u): {consistency.reason}</span>
              </div>
            )}

            {card.origin === 'agent_side_prop' && (
              <div className="mt-3 flex items-start gap-2 rounded-lg bg-amber-50/80 dark:bg-amber-500/10 border border-amber-200/80 dark:border-amber-500/40 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>
                  Agent-side player prop estimate — not priced by the primary model. Sizing is halted until verified against live bookmaker lines.
                </span>
              </div>
            )}

            {/* Tabular Calibration Metrics Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 py-3 text-xs">
              <div>
                <div className="text-stone-500 dark:text-zinc-400">Model / Calib.</div>
                <div className="font-mono tabular-nums text-stone-900 dark:text-zinc-100 font-semibold mt-0.5">
                  {fmtPct(card.rawProbPct)} → {fmtPct(card.calibratedProbPct)}
                </div>
              </div>
              <div>
                <div className="text-stone-500 dark:text-zinc-400">
                  {card.breakEvenProbPct != null ? 'De-Vig / Break-Even' : 'De-Vig Implied'}
                </div>
                <div className="font-mono tabular-nums text-stone-900 dark:text-zinc-100 font-semibold mt-0.5">
                  {fmtPct(card.impliedProbPct)}
                  {card.breakEvenProbPct != null ? (
                    <span className="font-normal text-stone-500 dark:text-zinc-400">
                      {' '}
                      / {fmtPct(card.breakEvenProbPct)}
                    </span>
                  ) : null}
                </div>
              </div>
              <div>
                <div className="text-stone-500 dark:text-zinc-400">Prob Edge / EV</div>
                <div
                  className={`font-mono tabular-nums font-semibold mt-0.5 ${
                    (card.calibratedEvPct ?? 0) > 0 && !flagged
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-rose-700 dark:text-rose-400'
                  }`}
                >
                  {fmtSigned(card.calibratedEdgePts, ' pp')} / {fmtSigned(card.calibratedEvPct, '%')}
                </div>
              </div>
              <div>
                <div className="text-stone-500 dark:text-zinc-400">Signal Score</div>
                <div className="font-mono tabular-nums text-stone-900 dark:text-zinc-100 font-semibold mt-0.5">
                  {card.confidenceScore != null ? `${card.confidenceScore}` : '—'}
                  {flagged ? ' (review)' : card.confidenceBand ? ` (${card.confidenceBand})` : ''}
                </div>
              </div>
              <div>
                <div className="text-stone-500 dark:text-zinc-400">Calib. Kelly</div>
                <div className="font-mono tabular-nums text-stone-900 dark:text-zinc-100 font-semibold mt-0.5">
                  {sizingHalted ? '0.00u' : `${card.stakeUnits.toFixed(2)}u`}
                  {!sizingHalted && card.stakeDollars != null ? ` · $${card.stakeDollars.toFixed(0)}` : ''}
                </div>
              </div>
            </div>

            {card.rlPolicySignal && card.rlPolicySignal.deploymentStatus !== 'UNDEPLOYED' && (
              <RlProvenanceStrip signal={card.rlPolicySignal} />
            )}

            {card.whyReport && !isLocked && (
              <div className="mt-3 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] p-3 space-y-1.5 text-xs">
                <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>THE WHY · INTELLIGENCE REPORT</span>
                </div>
                <p className="text-stone-700 dark:text-zinc-200 leading-relaxed">
                  {card.whyReport.matchupSynthesis.join(' ')}
                </p>
                <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-stone-500 dark:text-zinc-400">
                  <ShieldCheck className="w-3 h-3 text-emerald-500" />
                  <span>{card.whyReport.rlPolicyTrigger}</span>
                </div>
              </div>
            )}

            {/* Footer details: market-scoped evidence drivers + agreement + risks */}
            {!isLocked && (card.agreementSummary || (card.evidenceDrivers && card.evidenceDrivers.length > 0) || card.risks.length > 0) && (
              <div className="pt-2.5 border-t border-stone-200/80 dark:border-white/[0.08] space-y-1.5 text-xs text-stone-600 dark:text-zinc-400">
                {card.evidenceDrivers && card.evidenceDrivers.length > 0 && (
                  <p className="leading-relaxed">
                    <span className="font-medium text-emerald-700 dark:text-emerald-400">Evidence: </span>
                    {card.evidenceDrivers.join(' · ')}
                  </p>
                )}
                {card.agreementSummary && (
                  <p className="font-mono tabular-nums text-[11px] text-stone-500 dark:text-zinc-400">
                    Signal consensus: {card.agreementSummary}
                    {card.pushProbPct != null ? ` · Push ${card.pushProbPct.toFixed(1)}%` : ''}
                  </p>
                )}
                {card.risks.length > 0 && (
                  <p className="leading-relaxed">
                    <span className="font-medium text-stone-800 dark:text-zinc-300">Key risks: </span>
                    {card.risks.join(' · ')}
                  </p>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
