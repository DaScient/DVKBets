import {
  evaluateCouponCatalog,
  FIRST_TIME_COUPON_CODE,
  isUserEligibleForFirstTimeCoupon,
} from './coupons.ts';
import { getSupabaseAdmin, grantAppMetadataLifetimeAccess } from './supabaseAdmin.ts';

export type SubscriptionStatus = 'none' | 'active' | 'past_due' | 'canceled';
export type CreditTier = 'sharp' | 'apex';
export type ReleaseTier = 'clubhouse' | 'sharp' | 'apex';

export interface UserProfileRecord {
  id: string;
  email: string;
  stripe_customer_id: string | null;
  subscription_status: SubscriptionStatus;
  clubhouse_subscription_id: string | null;
  current_period_end: string | null;
  sharp_credits: number;
  apex_credits: number;
  has_claimed_welcome_pick: boolean;
  card_fingerprint: string | null;
  lifetime_all_access?: boolean;
  all_access_coupon?: string | null;
  all_access_granted_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreditTransactionRecord {
  id: string;
  user_id: string;
  tier: CreditTier;
  delta: number;
  reason: 'welcome_promo' | 'stripe_purchase' | 'unlock_report';
  stripe_event_id: string | null;
  release_id: string | null;
  created_at: string;
}

export interface UserWalletSnapshot {
  profile: UserProfileRecord;
  unlockedReleaseIds: string[];
  unlockedReleaseTiers: Record<string, ReleaseTier>;
  recentTransactions: CreditTransactionRecord[];
}

export interface GrantWelcomeResult {
  granted: boolean;
  reason?: string;
  sharpCredits?: number;
  transientError?: boolean;
}

export interface ApplyPurchaseResult {
  applied: boolean;
  duplicate?: boolean;
  reason?: string;
  sharpCredits?: number;
  apexCredits?: number;
  transientError?: boolean;
}

export interface UnlockAtomicResult {
  unlocked: boolean;
  alreadyUnlocked?: boolean;
  tierUsed?: ReleaseTier;
  requiredTier?: ReleaseTier;
  reason?: string;
  sharpCredits?: number;
  apexCredits?: number;
}

export async function ensureUserProfile(userId: string, emailHint?: string): Promise<UserProfileRecord | null> {
  const admin = getSupabaseAdmin();
  if (!admin) return null;

  const { data: existing, error } = await admin
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle();

  if (existing) {
    return existing as UserProfileRecord;
  }
  if (error && error.code !== 'PGRST116') {
    console.warn('[billingStore] Profile select warning:', error.message);
  }

  if (!emailHint) return null;

  const { data: created, error: insertErr } = await admin
    .from('profiles')
    .upsert(
      {
        id: userId,
        email: emailHint,
      },
      { onConflict: 'id' },
    )
    .select('*')
    .single();

  if (insertErr) {
    console.warn('[billingStore] Profile upsert warning:', insertErr.message);
    return null;
  }
  return created as UserProfileRecord;
}

export async function getUserWallet(userId: string, emailHint?: string): Promise<UserWalletSnapshot | null> {
  const admin = getSupabaseAdmin();
  if (!admin) return null;

  const profile = await ensureUserProfile(userId, emailHint);
  if (!profile) return null;

  const [unlocksRes, txRes] = await Promise.all([
    admin.from('unlocked_releases').select('release_id, tier_used').eq('user_id', userId),
    admin
      .from('credit_transactions')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(20),
  ]);

  const unlockedReleaseIds = Array.isArray(unlocksRes.data)
    ? unlocksRes.data.map((row) => String((row as { release_id: string }).release_id))
    : [];
  const unlockedReleaseTiers: Record<string, ReleaseTier> = {};
  if (Array.isArray(unlocksRes.data)) {
    for (const row of unlocksRes.data) {
      const r = row as { release_id: string, tier_used: ReleaseTier };
      unlockedReleaseTiers[String(r.release_id)] = r.tier_used;
    }
  }
  const recentTransactions = Array.isArray(txRes.data)
    ? (txRes.data as CreditTransactionRecord[])
    : [];

  return {
    profile,
    unlockedReleaseIds,
    unlockedReleaseTiers,
    recentTransactions,
  };
}

export async function setProfileStripeCustomerId(userId: string, stripeCustomerId: string): Promise<void> {
  const admin = getSupabaseAdmin();
  if (!admin) return;
  const { error } = await admin
    .from('profiles')
    .update({
      stripe_customer_id: stripeCustomerId,
      updated_at: new Date().toISOString(),
    })
    .eq('id', userId);
  if (error) {
    console.warn('[billingStore] Failed to set stripe_customer_id:', error.message);
  }
}

export async function findUserIdByStripeCustomerId(stripeCustomerId: string): Promise<string | null> {
  const admin = getSupabaseAdmin();
  if (!admin || !stripeCustomerId) return null;
  const { data } = await admin
    .from('profiles')
    .select('id')
    .eq('stripe_customer_id', stripeCustomerId)
    .maybeSingle();
  return data ? String((data as { id: string }).id) : null;
}

export async function updateClubhouseSubscription(params: {
  userId: string;
  stripeCustomerId?: string | null;
  subscriptionId?: string | null;
  status: SubscriptionStatus;
  currentPeriodEnd?: string | null;
}): Promise<void> {
  const admin = getSupabaseAdmin();
  if (!admin) {
    throw new Error('Supabase admin client is not configured.');
  }

  const { data: profile } = await admin
    .from('profiles')
    .select('*')
    .eq('id', params.userId)
    .maybeSingle();
  const profileRecord = (profile as UserProfileRecord | null) ?? null;

  // If canceling or updating, do not overwrite if the user already has a DIFFERENT active subscription
  if (
    params.subscriptionId &&
    profileRecord?.clubhouse_subscription_id &&
    profileRecord.clubhouse_subscription_id !== params.subscriptionId
  ) {
    if (profileRecord.subscription_status === 'active' && params.status !== 'active') {
      console.warn(`[billingStore] Skipping ${params.status} for ${params.subscriptionId} because ${profileRecord.clubhouse_subscription_id} is active`);
      return;
    }
  }

  const effectiveStatus: SubscriptionStatus =
    profileRecord?.lifetime_all_access && params.status !== 'active'
      ? 'active'
      : params.status;

  const patch: Record<string, unknown> = {
    subscription_status: effectiveStatus,
    updated_at: new Date().toISOString(),
  };
  if (params.stripeCustomerId) patch.stripe_customer_id = params.stripeCustomerId;
  if (params.subscriptionId !== undefined) patch.clubhouse_subscription_id = params.subscriptionId;
  if (params.currentPeriodEnd !== undefined) patch.current_period_end = params.currentPeriodEnd;

  const { error } = await admin.from('profiles').update(patch).eq('id', params.userId);
  if (error) {
    throw new Error(`Failed to update subscription status: ${error.message}`);
  }
}

export async function claimStripeWebhookEvent(eventId: string): Promise<'claimed' | 'duplicate' | 'error'> {
  const admin = getSupabaseAdmin();
  if (!admin) return 'error';
  const { error } = await admin.from('stripe_webhook_events').insert({ id: eventId });
  if (!error) return 'claimed';
  if (error.code === '23505') return 'duplicate';
  console.warn('[billingStore] Webhook event idempotency insert error:', error.message);
  return 'error';
}

export async function releaseStripeWebhookEvent(eventId: string): Promise<void> {
  const admin = getSupabaseAdmin();
  if (!admin || !eventId) return;
  const { error } = await admin.from('stripe_webhook_events').delete().eq('id', eventId);
  if (error) {
    console.warn('[billingStore] Failed to release webhook event claim:', error.message);
  }
}

export async function grantWelcomeSharpCredit(
  userId: string,
  cardFingerprint: string,
  stripeEventId: string,
): Promise<GrantWelcomeResult> {
  const admin = getSupabaseAdmin();
  if (!admin) return { granted: false, reason: 'supabase_unconfigured', transientError: true };

  const { data, error } = await admin.rpc('grant_welcome_sharp_credit', {
    p_user_id: userId,
    p_card_fingerprint: cardFingerprint,
    p_stripe_event_id: stripeEventId,
  });

  if (error) {
    console.warn('[billingStore] grant_welcome_sharp_credit RPC error:', error.message);
    return { granted: false, reason: error.message, transientError: true };
  }
  return (data ?? { granted: false, reason: 'empty_response' }) as GrantWelcomeResult;
}

export async function applyStripeCreditPurchase(
  userId: string,
  tier: CreditTier,
  delta: number,
  stripeEventId: string,
): Promise<ApplyPurchaseResult> {
  const admin = getSupabaseAdmin();
  if (!admin) return { applied: false, reason: 'supabase_unconfigured', transientError: true };

  const { data, error } = await admin.rpc('apply_stripe_credit_purchase', {
    p_user_id: userId,
    p_tier: tier,
    p_delta: delta,
    p_stripe_event_id: stripeEventId,
  });

  if (error) {
    console.warn('[billingStore] apply_stripe_credit_purchase RPC error:', error.message);
    return { applied: false, reason: error.message, transientError: true };
  }
  return (data ?? { applied: false, reason: 'empty_response' }) as ApplyPurchaseResult;
}

export async function unlockReleaseAtomic(
  userId: string,
  releaseId: string,
  convictionIndex: number,
): Promise<UnlockAtomicResult> {
  const admin = getSupabaseAdmin();
  if (!admin) return { unlocked: false, reason: 'supabase_unconfigured' };

  const { data, error } = await admin.rpc('unlock_release_atomic', {
    p_user_id: userId,
    p_release_id: releaseId,
    p_conviction_index: Math.max(0, Math.min(100, Math.round(convictionIndex))),
  });

  if (error) {
    console.warn('[billingStore] unlock_release_atomic RPC error:', error.message);
    return { unlocked: false, reason: error.message };
  }
  return (data ?? { unlocked: false, reason: 'empty_response' }) as UnlockAtomicResult;
}

export interface RedeemCouponResult {
  redeemed: boolean;
  alreadyActive?: boolean;
  lifetimeAllAccess?: boolean;
  coupon?: string;
  grantedAt?: string | null;
  reason?: string;
  errorMessage?: string;
}

export async function redeemLifetimeCoupon(params: {
  userId: string;
  email?: string;
  couponCode: string;
  userCreatedAt?: string | null;
  nowMs?: number;
}): Promise<RedeemCouponResult> {
  const nowMs = params.nowMs ?? Date.now();
  const evalRes = evaluateCouponCatalog(params.couponCode, nowMs);
  if (!evalRes.valid) {
    return {
      redeemed: false,
      reason: evalRes.reason || 'invalid_coupon_code',
      errorMessage: evalRes.errorMessage || 'Invalid coupon code.',
    };
  }

  const admin = getSupabaseAdmin();
  if (!admin) {
    return {
      redeemed: false,
      reason: 'supabase_unconfigured',
      errorMessage: 'Supabase is not configured.',
    };
  }

  const wallet = await getUserWallet(params.userId, params.email);
  if (!wallet) {
    return {
      redeemed: false,
      reason: 'profile_not_found',
      errorMessage: 'Member profile could not be initialized.',
    };
  }

  const { profile } = wallet;
  if (profile.lifetime_all_access) {
    return {
      redeemed: true,
      alreadyActive: true,
      lifetimeAllAccess: true,
      coupon: profile.all_access_coupon || FIRST_TIME_COUPON_CODE,
      grantedAt: profile.all_access_granted_at ?? null,
    };
  }

  const eligibility = isUserEligibleForFirstTimeCoupon({
    createdAtIso: params.userCreatedAt || profile.created_at,
    stripeCustomerId: profile.stripe_customer_id,
    subscriptionStatus: profile.subscription_status,
    hasClaimedWelcomePick: profile.has_claimed_welcome_pick,
    lifetimeAllAccess: Boolean(profile.lifetime_all_access),
    transactionCount: wallet.recentTransactions.length,
    unlockedCount: wallet.unlockedReleaseIds.length,
    nowMs,
  });

  if (!eligibility.eligible) {
    return {
      redeemed: false,
      reason: eligibility.reason || 'first_time_signup_only',
      errorMessage:
        eligibility.errorMessage || 'This coupon is valid for first-time sign-ups only.',
    };
  }

  const { data, error } = await admin.rpc('redeem_lifetime_coupon', {
    p_user_id: params.userId,
    p_coupon_code: evalRes.code,
  });

  if (!error && data) {
    const rpcRes = data as RedeemCouponResult;
    if (rpcRes.redeemed) {
      const grantedAtIso = rpcRes.grantedAt || new Date(nowMs).toISOString();
      await grantAppMetadataLifetimeAccess(params.userId, evalRes.code, grantedAtIso);
    }
    return rpcRes;
  }

  // Graceful fallback if migration 003 SQL RPC is not yet pushed to the remote Supabase project:
  // still persist server-only app_metadata + active subscription_status via service_role.
  const isMissingRpc =
    error &&
    (error.code === 'PGRST202' ||
      error.code === '42883' ||
      error.message.includes('redeem_lifetime_coupon'));

  if (!isMissingRpc && error) {
    console.warn('[billingStore] redeem_lifetime_coupon RPC error:', error.message);
    return {
      redeemed: false,
      reason: error.message,
      errorMessage: error.message,
    };
  }

  const grantedAtIso = new Date(nowMs).toISOString();
  const appMetaSaved = await grantAppMetadataLifetimeAccess(
    params.userId,
    evalRes.code,
    grantedAtIso,
  );
  if (!appMetaSaved) {
    return {
      redeemed: false,
      reason: 'metadata_update_failed',
      errorMessage: 'Unable to persist Lifetime All-Access entitlement.',
    };
  }

  await admin
    .from('profiles')
    .update({
      subscription_status: 'active',
      updated_at: grantedAtIso,
    })
    .eq('id', params.userId);

  return {
    redeemed: true,
    alreadyActive: false,
    lifetimeAllAccess: true,
    coupon: evalRes.code,
    grantedAt: grantedAtIso,
  };
}
