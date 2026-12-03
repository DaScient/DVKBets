import {
  Activity,
  ArrowRight,
  Check,
  Copy,
  Cpu,
  CreditCard,
  Layers,
  LogIn,
  LogOut,
  Radio,
  ShieldCheck,
  Sparkles,
  Ticket,
  Zap,
} from 'lucide-react';
import { useState } from 'react';
import {
  createBillingPortalSession,
  signOutSupabase,
  type PlanKey,
  type WalletResponse,
} from '../lib/supabaseClient';
import type { LegalDocSection } from './LegalComplianceModal';

const HOMIESAZ_COUPON = 'HOMIESAZ';
const HOMIESAZ_EXPIRES_AT_MS = Date.parse('2026-12-31T23:59:59.999-08:00');

interface SplashPricingViewProps {
  wallet: WalletResponse | null;
  onEnterDesk: (tab?: 'chat' | 'slate' | 'feed' | 'spec') => void;
  onSelectPlan: (planKey: PlanKey) => void;
  onOpenAuthModal: () => void;
  onRedeemCoupon?: (couponCode?: string) => void;
  onWalletRefresh: () => Promise<void> | void;
  onOpenLegal: (section: LegalDocSection) => void;
}

export function SplashPricingView({
  wallet,
  onEnterDesk,
  onSelectPlan,
  onOpenAuthModal,
  onRedeemCoupon,
  onWalletRefresh,
  onOpenLegal,
}: SplashPricingViewProps) {
  const [sharpPack, setSharpPack] = useState<'sharp_1' | 'sharp_3'>('sharp_3');
  const [apexPack, setApexPack] = useState<'apex_1' | 'apex_3'>('apex_3');
  const [portalBusy, setPortalBusy] = useState(false);
  const [portalError, setPortalError] = useState<string | null>(null);
  const [copiedCoupon, setCopiedCoupon] = useState(false);

  const isAuthenticated = Boolean(wallet?.authenticated && wallet?.user);
  const isOperatorBypass = Boolean(wallet?.operatorBypass);
  const user = wallet?.user ?? null;
  const hasLifetimeAllAccess = Boolean(user?.lifetimeAllAccess);
  const isPromoWindowOpen = Date.now() <= HOMIESAZ_EXPIRES_AT_MS;

  const handleCopyCoupon = async () => {
    try {
      await navigator.clipboard.writeText(HOMIESAZ_COUPON);
      setCopiedCoupon(true);
      window.setTimeout(() => setCopiedCoupon(false), 2000);
    } catch {
      setCopiedCoupon(false);
    }
  };

  const handleOpenPortal = async () => {
    setPortalBusy(true);
    setPortalError(null);
    try {
      const res = await createBillingPortalSession(window.location.href);
      if (!res.ok || !res.url) {
        setPortalError(res.error || 'Billing portal is only available after your first paid checkout.');
      } else {
        window.location.assign(res.url);
      }
    } catch (err) {
      setPortalError(err instanceof Error ? err.message : 'Unable to open Stripe Billing Portal.');
    } finally {
      setPortalBusy(false);
    }
  };

  const handleSignOut = async () => {
    await signOutSupabase();
    await onWalletRefresh();
  };

  return (
    <div className="min-h-screen bg-[#06080D] text-[#F4F6FA] flex flex-col selection:bg-[#B8FF01] selection:text-[#06080D]">
      {/* Sticky Obsidian Command Bar */}
      <header className="sticky top-0 z-30 h-14 bg-[#06080D]/90 backdrop-blur-md border-b border-white/[0.08]">
        <div className="max-w-[1440px] mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <span className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap">
              DVKbets<sup className="text-[10px] text-[#B8FF01] ml-0.5">™</sup>
            </span>
            <div className="hidden sm:inline-flex items-center gap-2 px-2.5 py-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 font-mono text-[11px] text-emerald-300 tabular-nums whitespace-nowrap">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>RL ENGINE: ACTIVE</span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {isOperatorBypass ? (
              <div className="hidden md:flex items-center px-2.5 py-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 font-mono text-[11px] font-semibold text-emerald-300 whitespace-nowrap">
                OPERATOR BYPASS: ALL TIERS
              </div>
            ) : isAuthenticated && user ? (
              hasLifetimeAllAccess ? (
                <div className="hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[#B8FF01]/45 bg-[#B8FF01]/10 font-mono text-[11px] font-semibold text-[#B8FF01] whitespace-nowrap">
                  <span>ALL-ACCESS LIFETIME</span>
                  {user.allAccessCoupon ? <span>· {user.allAccessCoupon}</span> : null}
                </div>
              ) : (
                <div className="hidden md:flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
                  <span
                    className={`px-2 py-1 rounded-md border whitespace-nowrap ${
                      user.subscriptionStatus === 'active'
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                        : 'border-white/10 bg-[#0E131F] text-zinc-400'
                    }`}
                  >
                    CLUBHOUSE: {user.subscriptionStatus === 'active' ? 'ACTIVE' : 'OFF'}
                  </span>
                  <span className="px-2 py-1 rounded-md border border-[#B8FF01]/40 bg-[#B8FF01]/10 text-[#B8FF01] whitespace-nowrap">
                    SHARP: {user.sharpCredits}
                  </span>
                  <span className="px-2 py-1 rounded-md border border-[#FFB800]/40 bg-[#FFB800]/10 text-[#FFB800] whitespace-nowrap">
                    APEX: {user.apexCredits}
                  </span>
                </div>
              )
            ) : null}

            {!hasLifetimeAllAccess && (
              <button
                type="button"
                onClick={() => onSelectPlan('sharp_3')}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#B8FF01]/50 bg-[#B8FF01]/10 hover:bg-[#B8FF01]/20 text-[#B8FF01] font-mono text-xs font-semibold whitespace-nowrap transition-colors"
              >
                <span>+ Top Up</span>
              </button>
            )}

            {isAuthenticated && !isOperatorBypass ? (
              <>
                {user?.subscriptionStatus === 'active' && !hasLifetimeAllAccess && (
                  <button
                    type="button"
                    disabled={portalBusy}
                    onClick={() => void handleOpenPortal()}
                    className="hidden sm:inline-flex min-h-[36px] items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-[#0E131F] hover:border-white/30 text-xs font-mono text-zinc-200 whitespace-nowrap transition-colors"
                  >
                    <CreditCard className="w-3.5 h-3.5" />
                    <span>{portalBusy ? 'Opening…' : 'Billing'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  aria-label="Sign out"
                  className="min-h-[36px] inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/10 bg-[#0E131F] hover:border-white/25 text-xs font-mono text-zinc-400 hover:text-white whitespace-nowrap transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Sign Out</span>
                </button>
              </>
            ) : !isOperatorBypass ? (
              <button
                type="button"
                onClick={onOpenAuthModal}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-[#0E131F] hover:border-white/30 text-xs font-mono text-zinc-200 whitespace-nowrap transition-colors"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Sign In</span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => onEnterDesk('slate')}
              className="min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-white text-[#06080D] hover:bg-zinc-200 text-xs font-semibold whitespace-nowrap transition-colors"
            >
              <span>Enter Desk</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </header>

      {portalError && (
        <div className="max-w-[1440px] w-full mx-auto px-4 sm:px-6 pt-3">
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200 font-mono">
            {portalError}
          </div>
        </div>
      )}

      {/* Hero Section */}
      <main className="flex-1">
        <section className="relative overflow-hidden border-b border-white/[0.08]">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,rgba(184,255,1,0.11),transparent_50%),radial-gradient(ellipse_at_top_right,rgba(255,184,0,0.09),transparent_48%)]"
          />
          <div className="relative max-w-[1440px] mx-auto px-4 sm:px-6 py-14 sm:py-20 space-y-8">
            <div className="max-w-5xl space-y-5">
              <div className="inline-flex items-center gap-2 font-mono text-xs tracking-wider uppercase text-[#B8FF01]">
                <Radio className="w-3.5 h-3.5" />
                <span>DVK Quantitative Telemetry &amp; Intelligence Desk</span>
              </div>

              <h1 className="font-display text-3xl sm:text-5xl lg:text-6xl font-bold tracking-tight leading-[1.04] text-white">
                IT&apos;S LIKE HAVING JOHN MADDEN IN YOUR POCKET—WIRED INTO A SUPERCOMPUTER.
              </h1>

              <p className="max-w-3xl text-sm sm:text-base text-zinc-300 leading-relaxed">
                Real-time Shin/Power de-vigged probabilities, Pinnacle sharp consensus mirrors,
                GBDT + RL policy scoring, and Dual-LLM telestrator synthesis across 17 markets—scored
                continuously on the 0–100 DVK Conviction Index.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3.5">
              {hasLifetimeAllAccess ? (
                <button
                  type="button"
                  onClick={() => onEnterDesk('chat')}
                  className="min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#B8FF01] hover:bg-[#C8FF33] text-[#06080D] text-sm font-bold tracking-tight transition-colors shadow-[0_0_24px_rgba(184,255,1,0.22)] whitespace-nowrap"
                >
                  <Sparkles className="w-4 h-4 shrink-0" />
                  <span>Open All-Access Trading Desk</span>
                </button>
              ) : isPromoWindowOpen ? (
                <button
                  type="button"
                  onClick={() =>
                    onRedeemCoupon ? onRedeemCoupon(HOMIESAZ_COUPON) : onSelectPlan('clubhouse_weekly')
                  }
                  className="min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#B8FF01] hover:bg-[#C8FF33] text-[#06080D] text-sm font-bold tracking-tight transition-colors shadow-[0_0_24px_rgba(184,255,1,0.22)] whitespace-nowrap"
                >
                  <Ticket className="w-4 h-4 shrink-0" />
                  <span>Claim Free Lifetime All-Access · Code {HOMIESAZ_COUPON}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onSelectPlan('clubhouse_weekly')}
                  className="min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#B8FF01] hover:bg-[#C8FF33] text-[#06080D] text-sm font-bold tracking-tight transition-colors shadow-[0_0_24px_rgba(184,255,1,0.22)] whitespace-nowrap"
                >
                  <Zap className="w-4 h-4 shrink-0" />
                  <span>Join Clubhouse ($5/wk) &amp; Claim 1 FREE Sharp Release ($50 Value)</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => onEnterDesk('slate')}
                className="min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl border border-white/15 bg-[#0E131F] hover:border-white/30 text-white text-sm font-semibold transition-colors whitespace-nowrap"
              >
                <span>Explore Live Desk</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>

            {hasLifetimeAllAccess ? (
              <div className="rounded-2xl border border-[#B8FF01]/45 bg-[#0E131F]/90 p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 shadow-[0_0_32px_rgba(184,255,1,0.1)]">
                <div className="space-y-1.5">
                  <div className="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-wider text-[#B8FF01]">
                    <ShieldCheck className="w-4 h-4" />
                    <span>
                      Lifetime All-Access Pass Active · Code {user?.allAccessCoupon || HOMIESAZ_COUPON}
                    </span>
                  </div>
                  <p className="text-sm text-zinc-200 leading-relaxed max-w-3xl">
                    Your founding membership is kept for life: full access to every Trading Desk
                    tool, all 0–100 DVK Conviction Intelligence Reports (Clubhouse, Sharp &amp; Apex),
                    and complete quantitative Audits &amp; Analysis at zero credit cost.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onEnterDesk('slate')}
                  className="min-h-[44px] px-5 py-2.5 rounded-xl bg-white hover:bg-zinc-200 text-[#06080D] text-xs font-bold whitespace-nowrap transition-colors shrink-0"
                >
                  View Unlocked Slate
                </button>
              </div>
            ) : !isOperatorBypass && isPromoWindowOpen ? (
              <div className="rounded-2xl border border-[#B8FF01]/45 bg-[#0E131F]/95 p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5 shadow-[0_0_36px_rgba(184,255,1,0.12)]">
                <div className="space-y-2 max-w-3xl">
                  <div className="flex flex-wrap items-center gap-2.5 font-mono text-[11px] uppercase tracking-wider">
                    <span className="px-2 py-0.5 rounded border border-[#B8FF01]/50 bg-[#B8FF01]/15 text-[#B8FF01] font-bold">
                      First-Time Sign-Up Pass
                    </span>
                    <span className="text-amber-300 tabular-nums">
                      Expires Dec 31, 2026 · 11:59 PM PST
                    </span>
                  </div>
                  <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
                    Free Lifetime All-Access Pass for New Accounts
                  </h2>
                  <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
                    New users who sign up with coupon code{' '}
                    <span className="font-mono font-bold text-[#B8FF01]">{HOMIESAZ_COUPON}</span>{' '}
                    before December 31, 2026 at 11:59 PM PST keep their All-Access membership for
                    life—including all Trading Desk features, every Intelligence Report across 0–100
                    Conviction (Clubhouse, Sharp &amp; Apex), and full quantitative Audits &amp;
                    Analysis.
                  </p>
                </div>

                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleCopyCoupon()}
                    className="min-h-[44px] inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-white/20 bg-[#06080D] hover:border-[#B8FF01]/60 font-mono text-xs font-bold text-white whitespace-nowrap transition-colors"
                  >
                    <span>{HOMIESAZ_COUPON}</span>
                    {copiedCoupon ? (
                      <Check className="w-3.5 h-3.5 text-[#B8FF01]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-zinc-400" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onRedeemCoupon ? onRedeemCoupon(HOMIESAZ_COUPON) : onOpenAuthModal()
                    }
                    className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-[#B8FF01] hover:bg-[#C8FF33] text-[#06080D] text-xs font-bold tracking-wide whitespace-nowrap transition-colors shadow-[0_0_24px_rgba(184,255,1,0.22)]"
                  >
                    <span>Sign Up with {HOMIESAZ_COUPON}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ) : null}

            <p className="font-mono text-[11px] text-zinc-400">
              First-time sign-ups using {HOMIESAZ_COUPON} prior to Dec 31, 2026 11:59 PM PST retain
              All-Access privileges permanently. Otherwise, Welcome Sharp Research Credit applies on
              your first paid $5/wk Clubhouse card settlement. Informational analytics only (not a
              sportsbook or financial advice).
            </p>
          </div>
        </section>

        {/* 3-Card Bento Architecture Strip */}
        <section className="max-w-[1440px] mx-auto px-4 sm:px-6 py-10">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-2xl border border-white/[0.08] bg-[#0E131F] p-5 space-y-2.5">
              <div className="flex items-center justify-between">
                <Cpu className="w-5 h-5 text-[#B8FF01]" />
                <span className="font-mono text-[11px] text-zinc-400 tabular-nums">STAGE 01</span>
              </div>
              <h2 className="font-display text-lg font-bold text-white">Live GBDT + RL Arena</h2>
              <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                Chronological zero-lookahead walk-forward distillation with Wilcoxon rank-sum
                statistical gating and KDE tail auditing before any policy signal publishes.
              </p>
            </div>

            <div className="rounded-2xl border border-white/[0.08] bg-[#0E131F] p-5 space-y-2.5">
              <div className="flex items-center justify-between">
                <Activity className="w-5 h-5 text-emerald-400" />
                <span className="font-mono text-[11px] text-zinc-400 tabular-nums">STAGE 02</span>
              </div>
              <h2 className="font-display text-lg font-bold text-white">
                Pinnacle Sharp Mirror + 6 Live Odds APIs
              </h2>
              <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                Continuous multi-book consensus de-vigging, 60-second pre-event cutoff enforcement,
                and strict ML/spread sign-sanity quarantine across retail and sharp feeds.
              </p>
            </div>

            <div className="rounded-2xl border border-white/[0.08] bg-[#0E131F] p-5 space-y-2.5">
              <div className="flex items-center justify-between">
                <Layers className="w-5 h-5 text-[#FFB800]" />
                <span className="font-mono text-[11px] text-zinc-400 tabular-nums">STAGE 03</span>
              </div>
              <h2 className="font-display text-lg font-bold text-white">
                Dual-LLM Telestrator Synthesis
              </h2>
              <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                Official roster availability, venue meteorology, and quantitative edge breakdowns
                distilled into concise Intelligence Reports (&ldquo;The Why&rdquo;).
              </p>
            </div>
          </div>
        </section>

        {/* Interactive 3-Tier Conviction Matrix */}
        <section
          aria-labelledby="dvk-conviction-matrix"
          className="max-w-[1440px] mx-auto px-4 sm:px-6 pb-16 pt-2 space-y-6"
        >
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="font-mono text-xs uppercase tracking-wider text-zinc-400">
                0–100 DVK Conviction Index · Zero Dead Zone
              </p>
              <h2
                id="dvk-conviction-matrix"
                className="font-display text-2xl sm:text-3xl font-bold text-white mt-1"
              >
                Tiered Access &amp; Research Credit Matrix
              </h2>
            </div>
            <p className="font-mono text-[11px] text-zinc-400">
              Informational analytics only (not a sportsbook or financial advice)
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* Tier 1: Clubhouse (0–79) */}
            <article className="rounded-2xl border border-white/[0.1] bg-[#0E131F] p-6 flex flex-col justify-between gap-6">
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-300">
                    Clubhouse Pass
                  </span>
                  <span className="font-mono text-[11px] tabular-nums px-2 py-0.5 rounded-md border border-white/15 bg-white/[0.04] text-zinc-200 whitespace-nowrap">
                    Conviction 0–79
                  </span>
                </div>

                <div>
                  <div className="flex items-baseline gap-1.5">
                    <span className="font-display text-4xl font-bold text-white font-mono tabular-nums">
                      $5
                    </span>
                    <span className="font-mono text-xs text-zinc-400">/ week recurring</span>
                  </div>
                  <p className="text-xs text-zinc-400 mt-2 leading-relaxed">
                    Full access to all sub-80 DVK Conviction Index releases, live telemetry boards,
                    and quantitative desk screening tools.
                  </p>
                </div>

                <div className="rounded-xl border border-[#B8FF01]/30 bg-[#B8FF01]/[0.07] p-3 text-xs text-zinc-200 space-y-1">
                  <div className="font-mono font-semibold text-[#B8FF01] flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>First-Payment Bonus: +1 Sharp Research Credit</span>
                  </div>
                  <p className="text-[11px] text-zinc-300 leading-relaxed">
                    Awarded once upon your first settled $5/wk card charge (valid for 80–89 Sharp
                    Intelligence Reports; excludes 90+ Apex).
                  </p>
                </div>

                <ul className="space-y-2 text-xs text-zinc-300">
                  <li className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Unlocks all 0–79 Conviction Intelligence Reports</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Live multi-book slate, Calibration Accuracy &amp; Kelly caps</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Cancel anytime inside Stripe Billing Portal</span>
                  </li>
                </ul>
              </div>

              <button
                type="button"
                onClick={() => onSelectPlan('clubhouse_weekly')}
                className="w-full min-h-[44px] rounded-xl bg-white hover:bg-zinc-200 text-[#06080D] text-xs font-bold tracking-wide transition-colors whitespace-nowrap"
              >
                Start Clubhouse ($5/wk)
              </button>
            </article>

            {/* Tier 2: Sharp (80–89) */}
            <article className="rounded-2xl border border-[#B8FF01]/45 bg-[#0E131F] p-6 flex flex-col justify-between gap-6 shadow-[0_0_32px_rgba(184,255,1,0.08)]">
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[#B8FF01] font-semibold">
                    Sharp Research Tier
                  </span>
                  <span className="font-mono text-[11px] tabular-nums px-2 py-0.5 rounded-md border border-[#B8FF01]/40 bg-[#B8FF01]/10 text-[#B8FF01] whitespace-nowrap">
                    Conviction 80–89
                  </span>
                </div>

                {/* 1-Pack vs 3-Pack Segmented Toggle */}
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#06080D] border border-white/[0.08]">
                  <button
                    type="button"
                    onClick={() => setSharpPack('sharp_1')}
                    className={`min-h-[34px] rounded-lg font-mono text-xs transition-colors ${
                      sharpPack === 'sharp_1'
                        ? 'bg-[#B8FF01] text-[#06080D] font-bold'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    1 Credit · $50
                  </button>
                  <button
                    type="button"
                    onClick={() => setSharpPack('sharp_3')}
                    className={`min-h-[34px] rounded-lg font-mono text-xs transition-colors ${
                      sharpPack === 'sharp_3'
                        ? 'bg-[#B8FF01] text-[#06080D] font-bold'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    3-Pack · $125 (Save $25)
                  </button>
                </div>

                <div>
                  <div className="flex items-baseline gap-2">
                    <span className="font-display text-4xl font-bold text-white font-mono tabular-nums">
                      {sharpPack === 'sharp_3' ? '$125' : '$50'}
                    </span>
                    <span className="font-mono text-xs text-zinc-400">
                      {sharpPack === 'sharp_3'
                        ? 'for 3 Sharp Research Credits ($41.67/ea)'
                        : 'for 1 Sharp Research Credit'}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-400 mt-2 leading-relaxed">
                    On-demand Research Credits for high-conviction 80–89 Intelligence Reports with
                    full &ldquo;The Why&rdquo; catalyst breakdown and execution guardrails.
                  </p>
                </div>

                <ul className="space-y-2 text-xs text-zinc-300">
                  <li className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#B8FF01] shrink-0" />
                    <span>Deducts 1 Sharp Research Credit per 80–89 release unlocked</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#B8FF01] shrink-0" />
                    <span>Credits never expire and persist atomically in your wallet</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#B8FF01] shrink-0" />
                    <span>Includes full de-vigged consensus &amp; RL provenance chain</span>
                  </li>
                </ul>
              </div>

              <button
                type="button"
                onClick={() => onSelectPlan(sharpPack)}
                className="w-full min-h-[44px] rounded-xl bg-[#B8FF01] hover:bg-[#C8FF33] text-[#06080D] text-xs font-bold tracking-wide transition-colors shadow-[0_0_24px_rgba(184,255,1,0.22)] whitespace-nowrap"
              >
                {sharpPack === 'sharp_3'
                  ? 'Acquire 3 Sharp Credits ($125)'
                  : 'Acquire 1 Sharp Credit ($50)'}
              </button>
            </article>

            {/* Tier 3: Apex (90–100) */}
            <article className="rounded-2xl border border-[#FFB800]/45 bg-[#0E131F] p-6 flex flex-col justify-between gap-6 shadow-[0_0_32px_rgba(255,184,0,0.08)]">
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[#FFB800] font-semibold">
                    Apex Research Tier
                  </span>
                  <span className="font-mono text-[11px] tabular-nums px-2 py-0.5 rounded-md border border-[#FFB800]/40 bg-[#FFB800]/10 text-[#FFB800] whitespace-nowrap">
                    Conviction 90–100
                  </span>
                </div>

                {/* 1-Pack vs 3-Pack Segmented Toggle */}
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#06080D] border border-white/[0.08]">
                  <button
                    type="button"
                    onClick={() => setApexPack('apex_1')}
                    className={`min-h-[34px] rounded-lg font-mono text-xs transition-colors ${
                      apexPack === 'apex_1'
                        ? 'bg-[#FFB800] text-[#06080D] font-bold'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    1 Credit · $99
                  </button>
                  <button
                    type="button"
                    onClick={() => setApexPack('apex_3')}
                    className={`min-h-[34px] rounded-lg font-mono text-xs transition-colors ${
                      apexPack === 'apex_3'
                        ? 'bg-[#FFB800] text-[#06080D] font-bold'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    3-Pack · $249 (Save $48)
                  </button>
                </div>

                <div>
                  <div className="flex items-baseline gap-2">
                    <span className="font-display text-4xl font-bold text-white font-mono tabular-nums">
                      {apexPack === 'apex_3' ? '$249' : '$99'}
                    </span>
                    <span className="font-mono text-xs text-zinc-400">
                      {apexPack === 'apex_3'
                        ? 'for 3 Apex Research Credits ($83/ea)'
                        : 'for 1 Apex Research Credit'}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-400 mt-2 leading-relaxed">
                    Highest-conviction 90–100 Intelligence Reports where multi-feed sharp pricing,
                    RL policy alignment, and catalyst signals converge.
                  </p>
                </div>

                <ul className="space-y-2 text-xs text-zinc-300">
                  <li className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#FFB800] shrink-0" />
                    <span>Deducts 1 Apex Research Credit per 90–100 release unlocked</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#FFB800] shrink-0" />
                    <span>Full Dual-LLM synthesis, signal alignment &amp; Kelly bounds</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#FFB800] shrink-0" />
                    <span>Requires dedicated Apex Credits (Clubhouse promo ineligible)</span>
                  </li>
                </ul>
              </div>

              <button
                type="button"
                onClick={() => onSelectPlan(apexPack)}
                className="w-full min-h-[44px] rounded-xl bg-[#FFB800] hover:bg-[#FFC633] text-[#06080D] text-xs font-bold tracking-wide transition-colors shadow-[0_0_24px_rgba(255,184,0,0.22)] whitespace-nowrap"
              >
                {apexPack === 'apex_3'
                  ? 'Acquire 3 Apex Credits ($249)'
                  : 'Acquire 1 Apex Credit ($99)'}
              </button>
            </article>
          </div>
        </section>
      </main>

      {/* Compliance Footer */}
      <footer className="border-t border-white/[0.08] bg-[#06080D]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-[11px] text-zinc-400">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold text-white">DVKbets™</span>
            <span aria-hidden="true">·</span>
            <span>Informational analytics only (not a sportsbook or financial advice).</span>
            <span aria-hidden="true">·</span>
            <span>18+ (21+ where required)</span>
            <span aria-hidden="true">·</span>
            <a href="tel:18005224700" className="font-mono tabular-nums hover:text-white">
              Help: 1-800-522-4700
            </a>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <button
              type="button"
              onClick={() => onOpenLegal('terms')}
              className="hover:text-white underline-offset-2 hover:underline"
            >
              Terms
            </button>
            <button
              type="button"
              onClick={() => onOpenLegal('privacy')}
              className="hover:text-white underline-offset-2 hover:underline"
            >
              Privacy
            </button>
            <button
              type="button"
              onClick={() => onOpenLegal('responsible')}
              className="hover:text-white underline-offset-2 hover:underline"
            >
              Responsible Gaming
            </button>
            <button
              type="button"
              onClick={() => onOpenLegal('contact')}
              className="hover:text-white underline-offset-2 hover:underline"
            >
              Contact Us
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
