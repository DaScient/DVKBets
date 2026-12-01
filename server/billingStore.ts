import { getSupabaseAdmin } from './supabaseAdmin.ts';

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

  // If canceling or updating, do not overwrite if the user already has a DIFFERENT active subscription
  if (params.subscriptionId) {
    const { data: profile } = await admin.from('profiles').select('clubhouse_subscription_id, subscription_status').eq('id', params.userId).single();
    if (profile && profile.clubhouse_subscription_id && profile.clubhouse_subscription_id !== params.subscriptionId) {
      if (profile.subscription_status === 'active' && params.status !== 'active') {
        console.warn(`[billingStore] Skipping ${params.status} for ${params.subscriptionId} because ${profile.clubhouse_subscription_id} is active`);
        return;
      }
    }
  }

  const patch: Record<string, unknown> = {
    subscription_status: params.status,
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
