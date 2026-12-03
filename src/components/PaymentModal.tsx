import { EmbeddedCheckout, EmbeddedCheckoutProvider } from '@stripe/react-stripe-js';
import { loadStripe } from '@stripe/stripe-js';
import {
  AlertTriangle,
  CheckCircle2,
  Lock,
  Mail,
  ShieldCheck,
  Sparkles,
  Ticket,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  createEmbeddedCheckoutSession,
  ensurePublicConfigLoaded,
  fetchCheckoutSessionStatus,
  getStripeConfigDiagnostics,
  isSupabaseBrowserConfigured,
  isValidStripePublishableKey,
  redeemLifetimeCoupon,
  signInWithEmailPassword,
  signUpWithEmailPassword,
  unlockReleaseReport,
  validateCouponCode,
  type PlanKey,
  type StripePublishableKeyStatus,
  type StripeSecretKeyStatus,
  type WalletResponse,
} from '../lib/supabaseClient';

export interface TargetReleaseUnlockContext {
  releaseId: string;
  convictionIndex: number;
  title?: string;
}

interface PaymentModalProps {
  open: boolean;
  initialPlan: PlanKey;
  initialCoupon?: string;
  initialAuthMode?: 'signin' | 'signup';
  targetRelease?: TargetReleaseUnlockContext | null;
  wallet: WalletResponse | null;
  onClose: () => void;
  onWalletRefresh: () => Promise<void> | void;
  onReleaseUnlocked?: (releaseId: string) => void;
}

const PLAN_LABELS: Record<
  PlanKey,
  { title: string; price: string; badge: string; accent: string; desc: string }
> = {
  clubhouse_weekly: {
    title: 'Clubhouse Weekly Pass',
    price: '$5 / week',
    badge: 'Conviction 0–79',
    accent: 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10',
    desc: 'Recurring pass unlocking all sub-80 releases plus +1 Welcome Sharp Research Credit on your first paid card settlement.',
  },
  sharp_1: {
    title: 'Sharp Tier — 1 Research Credit',
    price: '$50 one-time',
    badge: 'Conviction 80–89',
    accent: 'text-[#B8FF01] border-[#B8FF01]/40 bg-[#B8FF01]/10',
    desc: 'Grants +1 Sharp Research Credit to unlock any 80–89 Intelligence Report.',
  },
  sharp_3: {
    title: 'Sharp Tier — 3-Pack Research Credits',
    price: '$125 one-time (Save $25)',
    badge: 'Conviction 80–89',
    accent: 'text-[#B8FF01] border-[#B8FF01]/40 bg-[#B8FF01]/10',
    desc: 'Grants +3 Sharp Research Credits ($41.67 per Intelligence Report).',
  },
  apex_1: {
    title: 'Apex Tier — 1 Research Credit',
    price: '$99 one-time',
    badge: 'Conviction 90–100',
    accent: 'text-[#FFB800] border-[#FFB800]/40 bg-[#FFB800]/10',
    desc: 'Grants +1 Apex Research Credit to unlock any 90+ Apex Intelligence Report.',
  },
  apex_3: {
    title: 'Apex Tier — 3-Pack Research Credits',
    price: '$249 one-time (Save $48)',
    badge: 'Conviction 90–100',
    accent: 'text-[#FFB800] border-[#FFB800]/40 bg-[#FFB800]/10',
    desc: 'Grants +3 Apex Research Credits ($83.00 per Intelligence Report).',
  },
};

const HOMIESAZ_CODE = 'HOMIESAZ';
const HOMIESAZ_EXPIRES_AT_MS = Date.parse('2026-12-31T23:59:59.999-08:00');

export function PaymentModal({
  open,
  initialPlan,
  initialCoupon,
  initialAuthMode,
  targetRelease = null,
  wallet,
  onClose,
  onWalletRefresh,
  onReleaseUnlocked,
}: PaymentModalProps) {
  const [activePlan, setActivePlan] = useState<PlanKey>(initialPlan);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [couponCode, setCouponCode] = useState('');
  const [couponValidation, setCouponValidation] = useState<{
    checking: boolean;
    valid: boolean;
    code?: string;
    benefit?: string;
    error?: string;
  } | null>(null);
  const [couponRedeemBusy, setCouponRedeemBusy] = useState(false);
  const [couponRedeemError, setCouponRedeemError] = useState<string | null>(null);
  const [couponActivationInfo, setCouponActivationInfo] = useState<{
    coupon: string;
    unlockedTarget: boolean;
  } | null>(null);

  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  const [completionInfo, setCompletionInfo] = useState<{
    planKey: string | null;
    welcomeBonusGranted: boolean;
    unlockedTarget: boolean;
    sharpCredits: number;
    apexCredits: number;
  } | null>(null);

  const [stripeDiag, setStripeDiag] = useState<{
    publishableKey: string;
    publishableKeyStatus: StripePublishableKeyStatus;
    serverConfigured: boolean;
    secretKeyStatus: StripeSecretKeyStatus;
  }>(() => getStripeConfigDiagnostics());
  const [supabaseConfigured, setSupabaseConfigured] = useState<boolean>(() =>
    isSupabaseBrowserConfigured(),
  );
  const [checkoutNonce, setCheckoutNonce] = useState(0);

  const validStripePubKey = isValidStripePublishableKey(stripeDiag.publishableKey)
    ? stripeDiag.publishableKey
    : '';

  const stripePromise = useMemo(
    () => (validStripePubKey ? loadStripe(validStripePubKey) : null),
    [validStripePubKey],
  );

  const isSupabaseUserReady = Boolean(
    wallet?.authenticated && wallet?.user && !wallet?.operatorBypass,
  );
  const hasLifetimeAllAccess = Boolean(wallet?.user?.lifetimeAllAccess);
  const isPromoWindowOpen = Date.now() <= HOMIESAZ_EXPIRES_AT_MS;

  const runCouponValidation = useCallback(async (rawCode: string): Promise<boolean> => {
    const normalized = rawCode.trim().toUpperCase();
    if (!normalized) {
      setCouponValidation(null);
      return false;
    }
    setCouponValidation({ checking: true, valid: false, code: normalized });
    const res = await validateCouponCode(normalized);
    if (res.valid) {
      setCouponValidation({
        checking: false,
        valid: true,
        code: res.code || normalized,
        benefit: res.benefit,
      });
      return true;
    }
    setCouponValidation({
      checking: false,
      valid: false,
      code: res.code || normalized,
      error: res.error || 'Invalid or expired coupon code.',
    });
    return false;
  }, []);

  const unlockTargetAfterCoupon = useCallback(async (): Promise<boolean> => {
    if (!targetRelease) return false;
    const postUnlockRes = await unlockReleaseReport(
      targetRelease.releaseId,
      targetRelease.convictionIndex,
    );
    if (postUnlockRes.unlocked) {
      await onWalletRefresh();
      onReleaseUnlocked?.(targetRelease.releaseId);
      return true;
    }
    return false;
  }, [onReleaseUnlocked, onWalletRefresh, targetRelease]);

  useEffect(() => {
    if (open) {
      const normalizedInitCoupon = initialCoupon ? initialCoupon.trim().toUpperCase() : '';
      setActivePlan(initialPlan);
      setAuthMode(
        initialAuthMode ||
          (normalizedInitCoupon
            ? 'signup'
            : targetRelease || initialPlan !== 'clubhouse_weekly'
              ? 'signup'
              : 'signin'),
      );
      setCompletionInfo(null);
      setCouponActivationInfo(null);
      setCouponRedeemError(null);
      setCheckoutError(null);
      setAuthError(null);
      setAuthNotice(null);
      setCouponCode(normalizedInitCoupon);
      setCouponValidation(null);
      if (normalizedInitCoupon) {
        void runCouponValidation(normalizedInitCoupon);
      }
      setSupabaseConfigured(isSupabaseBrowserConfigured());
      setStripeDiag(getStripeConfigDiagnostics());
      void ensurePublicConfigLoaded().then(() => {
        setStripeDiag(getStripeConfigDiagnostics());
        setSupabaseConfigured(isSupabaseBrowserConfigured());
      });
    }
  }, [open, initialPlan, initialCoupon, initialAuthMode, targetRelease, runCouponValidation]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (
      !open ||
      !isSupabaseUserReady ||
      hasLifetimeAllAccess ||
      couponActivationInfo ||
      !stripePromise ||
      !stripeDiag.serverConfigured ||
      completionInfo
    ) {
      setClientSecret(null);
      setSessionId(null);
      return;
    }

    let cancelled = false;
    setCheckoutLoading(true);
    setCheckoutError(null);
    setClientSecret(null);
    setSessionId(null);

    void createEmbeddedCheckoutSession(activePlan)
      .then((res) => {
        if (cancelled) return;
        if (!res.ok || !res.clientSecret || !res.sessionId) {
          setCheckoutError(res.error || 'Unable to initialize Stripe Embedded Checkout.');
        } else {
          setClientSecret(res.clientSecret);
          setSessionId(res.sessionId);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setCheckoutError(
          err instanceof Error ? err.message : 'Unable to reach billing checkout endpoint.',
        );
      })
      .finally(() => {
        if (!cancelled) setCheckoutLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    open,
    isSupabaseUserReady,
    hasLifetimeAllAccess,
    couponActivationInfo,
    stripePromise,
    stripeDiag.serverConfigured,
    activePlan,
    completionInfo,
    checkoutNonce,
  ]);

  const handleCheckoutComplete = useCallback(async () => {
    if (!sessionId) return;
    try {
      const statusRes = await fetchCheckoutSessionStatus(sessionId);
      await onWalletRefresh();
      let unlockedTarget = false;
      let postUnlockRes: Awaited<ReturnType<typeof unlockReleaseReport>> | null = null;
      if (targetRelease) {
        postUnlockRes = await unlockReleaseReport(
          targetRelease.releaseId,
          targetRelease.convictionIndex,
        );
        if (postUnlockRes.unlocked) {
          unlockedTarget = true;
          await onWalletRefresh();
          onReleaseUnlocked?.(targetRelease.releaseId);
        }
      }
      setCompletionInfo({
        planKey: statusRes.planKey ?? activePlan,
        welcomeBonusGranted: Boolean(statusRes.welcomeBonusGranted),
        unlockedTarget,
        sharpCredits:
          postUnlockRes?.sharpCredits ??
          statusRes.wallet?.sharpCredits ??
          wallet?.user?.sharpCredits ??
          0,
        apexCredits:
          postUnlockRes?.apexCredits ??
          statusRes.wallet?.apexCredits ??
          wallet?.user?.apexCredits ??
          0,
      });
    } catch (err) {
      setCheckoutError(
        err instanceof Error
          ? err.message
          : 'Payment settled, but status sync failed. Refresh your wallet.',
      );
    }
  }, [
    activePlan,
    onReleaseUnlocked,
    onWalletRefresh,
    sessionId,
    targetRelease,
    wallet?.user?.apexCredits,
    wallet?.user?.sharpCredits,
  ]);

  const handleRedeemCouponNow = async (rawCode?: string) => {
    const code = (rawCode ?? couponCode).trim().toUpperCase();
    if (!code) {
      setCouponRedeemError('Enter a coupon code to apply.');
      return;
    }
    setCouponRedeemBusy(true);
    setCouponRedeemError(null);
    try {
      const redeemRes = await redeemLifetimeCoupon(code);
      if (!redeemRes.redeemed) {
        setCouponRedeemError(redeemRes.error || 'Unable to redeem coupon code.');
        return;
      }
      await onWalletRefresh();
      const unlockedTarget = await unlockTargetAfterCoupon();
      setCouponActivationInfo({
        coupon: redeemRes.coupon || code,
        unlockedTarget,
      });
    } catch (err) {
      setCouponRedeemError(
        err instanceof Error ? err.message : 'Unable to redeem coupon code.',
      );
    } finally {
      setCouponRedeemBusy(false);
    }
  };

  const handleAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      if (authMode === 'signin') {
        const res = await signInWithEmailPassword(email, password);
        if (!res.ok) {
          setAuthError(res.error || 'Sign in failed.');
        } else {
          await onWalletRefresh();
        }
      } else {
        const normalizedCoupon = couponCode.trim().toUpperCase();
        if (normalizedCoupon) {
          const isValid = await runCouponValidation(normalizedCoupon);
          if (!isValid) {
            setAuthBusy(false);
            return;
          }
        }

        const res = await signUpWithEmailPassword(email, password, normalizedCoupon || undefined);
        if (!res.ok) {
          setAuthError(res.error || 'Account creation failed.');
        } else if (res.needsEmailConfirmation) {
          setAuthNotice(
            normalizedCoupon
              ? `Account created with coupon ${normalizedCoupon} attached. Check your inbox to confirm your email address, then sign in above to activate your Lifetime All-Access pass.`
              : 'Account created. Check your inbox to confirm your email address, then sign in above.',
          );
        } else {
          if (normalizedCoupon) {
            const redeemRes = await redeemLifetimeCoupon(normalizedCoupon);
            await onWalletRefresh();
            if (redeemRes.redeemed) {
              const unlockedTarget = await unlockTargetAfterCoupon();
              setCouponActivationInfo({
                coupon: redeemRes.coupon || normalizedCoupon,
                unlockedTarget,
              });
            } else {
              setCouponRedeemError(
                redeemRes.error || 'Account created, but coupon could not be applied.',
              );
            }
          } else {
            await onWalletRefresh();
          }
        }
      }
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Authentication request failed.',
      );
    } finally {
      setAuthBusy(false);
    }
  };

  if (!open) return null;

  const planMeta = PLAN_LABELS[activePlan];
  const isSharpPlan = activePlan === 'sharp_1' || activePlan === 'sharp_3';
  const isApexPlan = activePlan === 'apex_1' || activePlan === 'apex_3';
  const isLifetimeActiveView = Boolean(couponActivationInfo || hasLifetimeAllAccess);
  const signupWithValidCoupon = Boolean(
    authMode === 'signup' && couponValidation?.valid && couponValidation.code,
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dvk-payment-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[92vh] flex flex-col rounded-2xl border border-white/[0.12] bg-[#06080D] text-[#F4F6FA] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-white/[0.08] bg-[#0E131F] flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                DVKbets™ Research Wallet Checkout
              </span>
              <span
                className={`font-mono text-[11px] px-2 py-0.5 rounded border ${
                  isLifetimeActiveView || signupWithValidCoupon
                    ? 'text-[#B8FF01] border-[#B8FF01]/45 bg-[#B8FF01]/10'
                    : planMeta.accent
                }`}
              >
                {isLifetimeActiveView || signupWithValidCoupon
                  ? 'All-Access Lifetime · $0.00'
                  : planMeta.badge}
              </span>
            </div>
            <h2
              id="dvk-payment-modal-title"
              className="font-display text-lg font-bold text-white truncate"
            >
              {isLifetimeActiveView
                ? 'Lifetime All-Access Pass Active'
                : signupWithValidCoupon
                  ? `Lifetime All-Access Pass · Code ${couponValidation?.code}`
                  : (
                    <>
                      {planMeta.title} · <span className="font-mono tabular-nums">{planMeta.price}</span>
                    </>
                  )}
            </h2>
            <p className="text-xs text-zinc-400">
              {isLifetimeActiveView || signupWithValidCoupon
                ? 'Unlocks all Trading Desk features, every 0–100 Conviction Intelligence Report, and Audits & Analysis for life.'
                : planMeta.desc}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close checkout dialog"
            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Plan / 1-Pack -> 3-Pack Upsell Bar */}
        {!completionInfo && !isLifetimeActiveView && (
          <div className="px-5 py-3 border-b border-white/[0.08] bg-[#06080D] flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActivePlan('clubhouse_weekly')}
                className={`min-h-[36px] px-2.5 py-1 rounded-lg font-mono text-[11px] border whitespace-nowrap transition-colors ${
                  activePlan === 'clubhouse_weekly'
                    ? 'border-emerald-400 bg-emerald-500/15 text-emerald-200 font-semibold'
                    : 'border-white/10 text-zinc-400 hover:text-white'
                }`}
              >
                Clubhouse $5/wk
              </button>
              <button
                type="button"
                onClick={() => setActivePlan(isSharpPlan ? activePlan : 'sharp_3')}
                className={`min-h-[36px] px-2.5 py-1 rounded-lg font-mono text-[11px] border whitespace-nowrap transition-colors ${
                  isSharpPlan
                    ? 'border-[#B8FF01] bg-[#B8FF01]/15 text-[#B8FF01] font-semibold'
                    : 'border-white/10 text-zinc-400 hover:text-white'
                }`}
              >
                Sharp (80–89)
              </button>
              <button
                type="button"
                onClick={() => setActivePlan(isApexPlan ? activePlan : 'apex_3')}
                className={`min-h-[36px] px-2.5 py-1 rounded-lg font-mono text-[11px] border whitespace-nowrap transition-colors ${
                  isApexPlan
                    ? 'border-[#FFB800] bg-[#FFB800]/15 text-[#FFB800] font-semibold'
                    : 'border-white/10 text-zinc-400 hover:text-white'
                }`}
              >
                Apex (90+)
              </button>
            </div>

            {isSharpPlan && (
              <div className="inline-flex items-center p-1 rounded-xl bg-[#0E131F] border border-white/[0.08] font-mono text-[11px]">
                <button
                  type="button"
                  onClick={() => setActivePlan('sharp_1')}
                  className={`px-2.5 py-1 rounded-lg whitespace-nowrap transition-colors ${
                    activePlan === 'sharp_1'
                      ? 'bg-[#B8FF01] text-[#06080D] font-bold'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  1 Credit ($50)
                </button>
                <button
                  type="button"
                  onClick={() => setActivePlan('sharp_3')}
                  className={`px-2.5 py-1 rounded-lg whitespace-nowrap transition-colors ${
                    activePlan === 'sharp_3'
                      ? 'bg-[#B8FF01] text-[#06080D] font-bold'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  3-Pack ($125 · Save $25)
                </button>
              </div>
            )}

            {isApexPlan && (
              <div className="inline-flex items-center p-1 rounded-xl bg-[#0E131F] border border-white/[0.08] font-mono text-[11px]">
                <button
                  type="button"
                  onClick={() => setActivePlan('apex_1')}
                  className={`px-2.5 py-1 rounded-lg whitespace-nowrap transition-colors ${
                    activePlan === 'apex_1'
                      ? 'bg-[#FFB800] text-[#06080D] font-bold'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  1 Credit ($99)
                </button>
                <button
                  type="button"
                  onClick={() => setActivePlan('apex_3')}
                  className={`px-2.5 py-1 rounded-lg whitespace-nowrap transition-colors ${
                    activePlan === 'apex_3'
                      ? 'bg-[#FFB800] text-[#06080D] font-bold'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  3-Pack ($249 · Save $48)
                </button>
              </div>
            )}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {targetRelease && !completionInfo && !isLifetimeActiveView && (
            <div className="rounded-xl border border-white/10 bg-[#0E131F] px-3.5 py-2.5 text-xs flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-mono text-[11px] text-zinc-400">
                  Target Intelligence Report · Conviction {targetRelease.convictionIndex}
                </div>
                <div className="font-semibold text-white truncate">
                  {targetRelease.title || targetRelease.releaseId}
                </div>
              </div>
              <span className="font-mono text-[11px] text-[#B8FF01] shrink-0">
                Auto-unlocks on activation
              </span>
            </div>
          )}

          {isLifetimeActiveView ? (
            <div className="rounded-2xl border border-[#B8FF01]/45 bg-[#B8FF01]/[0.08] p-6 space-y-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-6 h-6 text-[#B8FF01] shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-mono text-[11px] uppercase tracking-wider text-[#B8FF01]">
                    Founding Member · Code{' '}
                    {couponActivationInfo?.coupon || wallet?.user?.allAccessCoupon || HOMIESAZ_CODE}
                  </div>
                  <h3 className="font-display text-lg font-bold text-white">
                    Lifetime All-Access Activated
                  </h3>
                  <p className="text-xs text-zinc-200 leading-relaxed">
                    Your account holds permanent All-Access privileges for life: every Trading Desk
                    tool, all 0–100 DVK Conviction Intelligence Reports (Clubhouse, Sharp &amp; Apex),
                    and full Audits &amp; Analysis are unlocked with zero credit deductions.
                  </p>
                </div>
              </div>

              {(couponActivationInfo?.unlockedTarget || targetRelease) && (
                <div className="rounded-xl border border-emerald-500/35 bg-[#06080D]/70 px-3.5 py-2.5 text-xs text-emerald-200 font-mono">
                  Unlocked Target Report: {targetRelease?.title || targetRelease?.releaseId}
                </div>
              )}

              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-[44px] rounded-xl bg-[#B8FF01] hover:bg-[#C8FF33] text-[#06080D] text-xs font-bold transition-colors whitespace-nowrap"
              >
                Enter All-Access DVKbets Desk
              </button>
            </div>
          ) : completionInfo ? (
            <div className="rounded-2xl border border-emerald-500/35 bg-emerald-500/[0.08] p-6 space-y-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h3 className="font-display text-lg font-bold text-white">
                    Research Wallet Updated
                  </h3>
                  <p className="text-xs text-zinc-300">
                    Your Stripe settlement completed and your Research Credit ledger is synchronized.
                  </p>
                </div>
              </div>

              {completionInfo.welcomeBonusGranted && (
                <div className="rounded-xl border border-[#B8FF01]/40 bg-[#B8FF01]/10 px-3.5 py-2.5 text-xs text-[#B8FF01] font-mono flex items-center gap-2">
                  <Sparkles className="w-4 h-4 shrink-0" />
                  <span>Welcome Bonus Credited: +1 Sharp Research Credit added to your wallet.</span>
                </div>
              )}

              {completionInfo.unlockedTarget && targetRelease && (
                <div className="rounded-xl border border-emerald-500/30 bg-[#06080D]/60 px-3.5 py-2.5 text-xs text-emerald-200 font-mono">
                  Unlocked Intelligence Report: {targetRelease.title || targetRelease.releaseId}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 font-mono text-xs tabular-nums">
                <div className="rounded-xl border border-white/10 bg-[#0E131F] p-3">
                  <div className="text-zinc-400">Sharp Credits</div>
                  <div className="text-lg font-bold text-[#B8FF01] mt-0.5">
                    {completionInfo.sharpCredits}
                  </div>
                </div>
                <div className="rounded-xl border border-white/10 bg-[#0E131F] p-3">
                  <div className="text-zinc-400">Apex Credits</div>
                  <div className="text-lg font-bold text-[#FFB800] mt-0.5">
                    {completionInfo.apexCredits}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-[44px] rounded-xl bg-white text-[#06080D] text-xs font-bold hover:bg-zinc-200 transition-colors whitespace-nowrap"
              >
                Return to DVKbets Desk
              </button>
            </div>
          ) : !isSupabaseUserReady ? (
            <form
              onSubmit={(e) => void handleAuthSubmit(e)}
              className="rounded-2xl border border-white/[0.1] bg-[#0E131F] p-5 space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-[#B8FF01]">
                    <Lock className="w-3.5 h-3.5" />
                    <span>Step 1 · Authenticate Wallet</span>
                  </div>
                  <h3 className="font-display text-base font-bold text-white mt-1">
                    {authMode === 'signin'
                      ? 'Sign in to link Research Credits to your wallet'
                      : 'Create your DVKbets account'}
                  </h3>
                </div>
                <div className="inline-flex rounded-xl bg-[#06080D] border border-white/[0.08] p-1 font-mono text-[11px]">
                  <button
                    type="button"
                    onClick={() => setAuthMode('signin')}
                    className={`px-2.5 py-1 rounded-lg whitespace-nowrap transition-colors ${
                      authMode === 'signin' ? 'bg-white text-[#06080D] font-bold' : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuthMode('signup')}
                    className={`px-2.5 py-1 rounded-lg whitespace-nowrap transition-colors ${
                      authMode === 'signup' ? 'bg-white text-[#06080D] font-bold' : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    Create Account
                  </button>
                </div>
              </div>

              {!supabaseConfigured && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200 font-mono">
                  Supabase client credentials (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`)
                  are not configured in this environment.
                </div>
              )}

              {wallet?.operatorBypass && (
                <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs text-emerald-200">
                  Operator bypass is active for desk access. Sign in with a Supabase member account
                  below to initiate a Stripe checkout session.
                </div>
              )}

              <div className="space-y-3">
                <label className="block space-y-1">
                  <span className="font-mono text-[11px] text-zinc-400">Email</span>
                  <div className="relative">
                    <Mail className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@domain.com"
                      className="w-full min-h-[40px] pl-9 pr-3 rounded-xl border border-white/15 bg-[#06080D] text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#B8FF01]"
                    />
                  </div>
                </label>

                <label className="block space-y-1">
                  <span className="font-mono text-[11px] text-zinc-400">Password</span>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 6 characters"
                    className="w-full min-h-[40px] px-3 rounded-xl border border-white/15 bg-[#06080D] text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#B8FF01]"
                  />
                </label>

                {authMode === 'signup' && isPromoWindowOpen && (
                  <div className="rounded-xl border border-[#B8FF01]/35 bg-[#B8FF01]/[0.05] p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-semibold text-[#B8FF01] inline-flex items-center gap-1.5">
                        <Ticket className="w-3.5 h-3.5" />
                        <span>First-Time Sign-Up Coupon Code</span>
                      </span>
                      {couponCode.trim().toUpperCase() !== HOMIESAZ_CODE && (
                        <button
                          type="button"
                          onClick={() => {
                            setCouponCode(HOMIESAZ_CODE);
                            void runCouponValidation(HOMIESAZ_CODE);
                          }}
                          className="font-mono text-[11px] px-2 py-0.5 rounded border border-[#B8FF01]/45 bg-[#B8FF01]/10 text-[#B8FF01] hover:bg-[#B8FF01]/20 whitespace-nowrap transition-colors"
                        >
                          Apply {HOMIESAZ_CODE}
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={couponCode}
                        onChange={(e) => {
                          setCouponCode(e.target.value.toUpperCase());
                          if (couponValidation) setCouponValidation(null);
                        }}
                        placeholder="Optional coupon (e.g. HOMIESAZ)"
                        aria-label="First-time sign-up coupon code"
                        className="flex-1 min-h-[38px] px-3 rounded-lg border border-white/15 bg-[#06080D] font-mono text-xs text-white uppercase placeholder:normal-case placeholder:text-zinc-500 focus:outline-none focus:border-[#B8FF01]"
                      />
                      <button
                        type="button"
                        disabled={!couponCode.trim() || couponValidation?.checking}
                        onClick={() => void runCouponValidation(couponCode)}
                        className="min-h-[38px] px-3 rounded-lg border border-white/20 bg-[#06080D] hover:border-[#B8FF01]/60 disabled:opacity-40 font-mono text-xs font-semibold text-white whitespace-nowrap transition-colors"
                      >
                        {couponValidation?.checking ? 'Checking…' : 'Validate'}
                      </button>
                    </div>

                    {couponValidation?.valid && (
                      <p className="text-[11px] font-mono text-[#B8FF01] leading-relaxed">
                        Code {couponValidation.code} verified: Free Lifetime All-Access pass (no
                        payment card required). Offer expires Dec 31, 2026 11:59 PM PST.
                      </p>
                    )}
                    {couponValidation && !couponValidation.checking && !couponValidation.valid && (
                      <p className="text-[11px] font-mono text-rose-300 leading-relaxed">
                        {couponValidation.error}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {authError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
                  {authError}
                </div>
              )}
              {authNotice && (
                <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-200">
                  {authNotice}
                </div>
              )}

              <button
                type="submit"
                disabled={authBusy || !supabaseConfigured}
                className="w-full min-h-[44px] rounded-xl bg-[#B8FF01] hover:bg-[#C8FF33] disabled:opacity-50 text-[#06080D] text-xs font-bold transition-colors shadow-[0_0_24px_rgba(184,255,1,0.22)] whitespace-nowrap"
              >
                {authBusy
                  ? 'Authenticating…'
                  : authMode === 'signin'
                    ? 'Sign In & Continue to Checkout'
                    : signupWithValidCoupon
                      ? 'Create Account & Activate Lifetime All-Access'
                      : 'Create Account & Continue'}
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              {isPromoWindowOpen && (
                <div className="rounded-xl border border-[#B8FF01]/35 bg-[#0E131F] p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-semibold text-[#B8FF01] inline-flex items-center gap-1.5">
                      <Ticket className="w-3.5 h-3.5" />
                      <span>First-time sign-up? Apply coupon code for Free Lifetime All-Access</span>
                    </span>
                    {couponCode.trim().toUpperCase() !== HOMIESAZ_CODE && (
                      <button
                        type="button"
                        onClick={() => setCouponCode(HOMIESAZ_CODE)}
                        className="font-mono text-[11px] px-2 py-0.5 rounded border border-[#B8FF01]/45 bg-[#B8FF01]/10 text-[#B8FF01] hover:bg-[#B8FF01]/20 whitespace-nowrap transition-colors"
                      >
                        Fill {HOMIESAZ_CODE}
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={couponCode}
                      onChange={(e) => {
                        setCouponCode(e.target.value.toUpperCase());
                        if (couponRedeemError) setCouponRedeemError(null);
                      }}
                      placeholder="Enter coupon code (e.g. HOMIESAZ)"
                      aria-label="Apply first-time coupon code"
                      className="flex-1 min-h-[38px] px-3 rounded-lg border border-white/15 bg-[#06080D] font-mono text-xs text-white uppercase placeholder:normal-case placeholder:text-zinc-500 focus:outline-none focus:border-[#B8FF01]"
                    />
                    <button
                      type="button"
                      disabled={couponRedeemBusy || !couponCode.trim()}
                      onClick={() => void handleRedeemCouponNow()}
                      className="min-h-[38px] px-3.5 rounded-lg bg-[#B8FF01] hover:bg-[#C8FF33] disabled:opacity-50 text-[#06080D] font-mono text-xs font-bold whitespace-nowrap transition-colors"
                    >
                      {couponRedeemBusy ? 'Applying…' : 'Apply Code'}
                    </button>
                  </div>
                  {couponRedeemError && (
                    <p className="text-[11px] font-mono text-rose-300 leading-relaxed">
                      {couponRedeemError}
                    </p>
                  )}
                </div>
              )}

              {!stripePromise ? (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-200 flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="space-y-1.5">
                    <div className="font-semibold">
                      {stripeDiag.publishableKeyStatus === 'invalid_supabase_key'
                        ? 'Invalid Stripe Publishable Key (Supabase Key Detected)'
                        : stripeDiag.publishableKeyStatus === 'invalid_secret_key'
                          ? 'Invalid Stripe Publishable Key (Secret Key Detected)'
                          : stripeDiag.publishableKeyStatus === 'invalid_format'
                            ? 'Invalid Stripe Publishable Key Format'
                            : 'Stripe Publishable Key Missing'}
                    </div>
                    <p>
                      {stripeDiag.publishableKeyStatus === 'invalid_supabase_key' ? (
                        <>
                          <code className="font-mono">VITE_STRIPE_PUBLISHABLE_KEY</code> is currently set
                          to a Supabase key (<code className="font-mono">sb_publishable_...</code>).
                          Replace it in Settings → Secrets with your Stripe publishable key starting
                          with <code className="font-mono">pk_test_...</code> or{' '}
                          <code className="font-mono">pk_live_...</code>.
                        </>
                      ) : stripeDiag.publishableKeyStatus === 'invalid_secret_key' ? (
                        <>
                          <code className="font-mono">VITE_STRIPE_PUBLISHABLE_KEY</code> contains a
                          Stripe secret key. Replace it with your Stripe publishable key starting with{' '}
                          <code className="font-mono">pk_test_...</code> or{' '}
                          <code className="font-mono">pk_live_...</code>.
                        </>
                      ) : (
                        <>
                          Configure <code className="font-mono">VITE_STRIPE_PUBLISHABLE_KEY</code> (
                          <code className="font-mono">pk_test_...</code> /{' '}
                          <code className="font-mono">pk_live_...</code>) and{' '}
                          <code className="font-mono">STRIPE_SECRET_KEY</code> to mount Stripe Embedded
                          Checkout.
                        </>
                      )}
                    </p>
                  </div>
                </div>
              ) : !stripeDiag.serverConfigured ? (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-200 flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="font-semibold">
                      {stripeDiag.secretKeyStatus === 'invalid_format'
                        ? 'Invalid Server Stripe Secret Key'
                        : 'Server Stripe Secret Key Missing'}
                    </div>
                    <p>
                      Configure <code className="font-mono">STRIPE_SECRET_KEY</code> in Settings →
                      Secrets with a valid Stripe secret key (
                      <code className="font-mono">sk_test_...</code> or{' '}
                      <code className="font-mono">sk_live_...</code>) to create checkout sessions.
                    </p>
                  </div>
                </div>
              ) : checkoutError ? (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-200 space-y-3">
                  <div className="space-y-1">
                    <div className="font-semibold">Checkout Unavailable</div>
                    <p>{checkoutError}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCheckoutNonce((n) => n + 1)}
                    className="min-h-[32px] px-3 py-1 rounded-lg border border-rose-400/40 bg-rose-500/15 hover:bg-rose-500/25 text-xs font-semibold text-rose-100 transition-colors"
                  >
                    Retry Checkout
                  </button>
                </div>
              ) : checkoutLoading || !clientSecret ? (
                <div className="rounded-xl border border-white/10 bg-[#0E131F] p-8 text-center font-mono text-xs text-zinc-400">
                  Initializing encrypted Stripe Embedded Checkout…
                </div>
              ) : (
                <div className="rounded-xl overflow-hidden bg-white p-1">
                  <EmbeddedCheckoutProvider
                    key={`${activePlan}-${sessionId}`}
                    stripe={stripePromise}
                    options={{
                      clientSecret,
                      onComplete: () => {
                        void handleCheckoutComplete();
                      },
                    }}
                  >
                    <EmbeddedCheckout />
                  </EmbeddedCheckoutProvider>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-white/[0.08] bg-[#0E131F] flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400 shrink-0">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            <span>Informational analytics only (not a sportsbook or financial advice).</span>
          </span>
          <span className="font-mono tabular-nums">18+ · Secure Stripe Checkout</span>
        </div>
      </div>
    </div>
  );
}
