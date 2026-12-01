-- ============================================================================
-- DVKBets Obsidian Monetization & Atomic Credit Ledger
-- Migration: 001_billing_credit_ledger.sql
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. User Billing & Credit Wallet Profiles
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text UNIQUE NOT NULL,
  stripe_customer_id text UNIQUE,
  subscription_status text NOT NULL DEFAULT 'none'
    CHECK (subscription_status IN ('none', 'active', 'past_due', 'canceled')),
  clubhouse_subscription_id text,
  current_period_end timestamptz,
  sharp_credits integer NOT NULL DEFAULT 0 CHECK (sharp_credits >= 0),
  apex_credits integer NOT NULL DEFAULT 0 CHECK (apex_credits >= 0),
  has_claimed_welcome_pick boolean NOT NULL DEFAULT false,
  card_fingerprint text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP INDEX IF EXISTS public.idx_profiles_card_fingerprint_claimed;
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_card_fingerprint_claimed
  ON public.profiles (card_fingerprint)
  WHERE card_fingerprint IS NOT NULL AND has_claimed_welcome_pick = true;

-- 2. Immutable Credit Ledger Transactions
CREATE TABLE IF NOT EXISTS public.credit_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  tier text NOT NULL CHECK (tier IN ('sharp', 'apex')),
  delta integer NOT NULL,
  reason text NOT NULL CHECK (reason IN ('welcome_promo', 'stripe_purchase', 'unlock_report')),
  stripe_event_id text UNIQUE,
  release_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_credit_transactions_user_created
  ON public.credit_transactions (user_id, created_at DESC);

-- 3. Per-User Unlocked Intelligence Releases
CREATE TABLE IF NOT EXISTS public.unlocked_releases (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  release_id text NOT NULL,
  tier_used text NOT NULL CHECK (tier_used IN ('clubhouse', 'sharp', 'apex')),
  unlocked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, release_id)
);

-- 4. Stripe Webhook Idempotency Log
CREATE TABLE IF NOT EXISTS public.stripe_webhook_events (
  id text PRIMARY KEY,
  processed_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Auto-Profile Trigger on auth.users INSERT
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(btrim(NEW.email), ''), NEW.id::text || '@dvkbets.local')
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_auth_user();

-- 6. Two-Layer Access Control: RLS + Explicit REVOKE from anon/authenticated
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.unlocked_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stripe_webhook_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "profiles_select_own" ON public.profiles;
CREATE POLICY "profiles_select_own"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

DROP POLICY IF EXISTS "credit_transactions_select_own" ON public.credit_transactions;
CREATE POLICY "credit_transactions_select_own"
  ON public.credit_transactions
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "unlocked_releases_select_own" ON public.unlocked_releases;
CREATE POLICY "unlocked_releases_select_own"
  ON public.unlocked_releases
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

REVOKE INSERT, UPDATE, DELETE ON public.profiles FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.credit_transactions FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.unlocked_releases FROM anon, authenticated;
REVOKE ALL ON public.stripe_webhook_events FROM anon, authenticated;

-- 7. Atomic SECURITY DEFINER RPC: Anti-Burner Welcome Sharp Credit
CREATE OR REPLACE FUNCTION public.grant_welcome_sharp_credit(
  p_user_id uuid,
  p_card_fingerprint text,
  p_stripe_event_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fingerprint text := NULLIF(btrim(COALESCE(p_card_fingerprint, '')), '');
  v_event_id text := NULLIF(btrim(COALESCE(p_stripe_event_id, '')), '');
  v_profile public.profiles%ROWTYPE;
  v_new_sharp integer;
BEGIN
  IF v_fingerprint IS NULL THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'missing_card_fingerprint');
  END IF;

  -- Serialize concurrent first-charge promo checks for the same card fingerprint
  PERFORM pg_advisory_xact_lock(hashtext(v_fingerprint));

  IF v_event_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.credit_transactions WHERE stripe_event_id = v_event_id
  ) THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'duplicate_event');
  END IF;

  SELECT *
  INTO v_profile
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'profile_not_found');
  END IF;

  IF v_profile.has_claimed_welcome_pick THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'already_claimed_by_user');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE card_fingerprint = v_fingerprint
      AND has_claimed_welcome_pick = true
  ) THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'card_fingerprint_already_claimed');
  END IF;

  UPDATE public.profiles
  SET sharp_credits = sharp_credits + 1,
      has_claimed_welcome_pick = true,
      card_fingerprint = v_fingerprint,
      updated_at = now()
  WHERE id = p_user_id
  RETURNING sharp_credits INTO v_new_sharp;

  INSERT INTO public.credit_transactions (
    user_id,
    tier,
    delta,
    reason,
    stripe_event_id
  )
  VALUES (
    p_user_id,
    'sharp',
    1,
    'welcome_promo',
    v_event_id
  );

  RETURN jsonb_build_object(
    'granted', true,
    'sharpCredits', v_new_sharp
  );
END;
$$;

-- 8. Atomic SECURITY DEFINER RPC: Idempotent Stripe Credit Pack Grant
CREATE OR REPLACE FUNCTION public.apply_stripe_credit_purchase(
  p_user_id uuid,
  p_tier text,
  p_delta integer,
  p_stripe_event_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_event_id text := NULLIF(btrim(COALESCE(p_stripe_event_id, '')), '');
  v_profile public.profiles%ROWTYPE;
  v_new_sharp integer;
  v_new_apex integer;
BEGIN
  IF p_tier NOT IN ('sharp', 'apex') THEN
    RAISE EXCEPTION 'Invalid credit tier: %', p_tier;
  END IF;

  IF p_delta IS NULL OR p_delta <= 0 THEN
    RAISE EXCEPTION 'Credit delta must be positive';
  END IF;

  IF v_event_id IS NULL THEN
    RAISE EXCEPTION 'stripe_event_id is required';
  END IF;

  SELECT *
  INTO v_profile
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('applied', false, 'reason', 'profile_not_found');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.credit_transactions WHERE stripe_event_id = v_event_id
  ) THEN
    RETURN jsonb_build_object(
      'applied', true,
      'duplicate', true,
      'sharpCredits', v_profile.sharp_credits,
      'apexCredits', v_profile.apex_credits
    );
  END IF;

  IF p_tier = 'sharp' THEN
    UPDATE public.profiles
    SET sharp_credits = sharp_credits + p_delta,
        updated_at = now()
    WHERE id = p_user_id
    RETURNING sharp_credits, apex_credits INTO v_new_sharp, v_new_apex;
  ELSE
    UPDATE public.profiles
    SET apex_credits = apex_credits + p_delta,
        updated_at = now()
    WHERE id = p_user_id
    RETURNING sharp_credits, apex_credits INTO v_new_sharp, v_new_apex;
  END IF;

  INSERT INTO public.credit_transactions (
    user_id,
    tier,
    delta,
    reason,
    stripe_event_id
  )
  VALUES (
    p_user_id,
    p_tier,
    p_delta,
    'stripe_purchase',
    v_event_id
  );

  RETURN jsonb_build_object(
    'applied', true,
    'duplicate', false,
    'sharpCredits', v_new_sharp,
    'apexCredits', v_new_apex
  );
END;
$$;

-- 9. Atomic SECURITY DEFINER RPC: Tiered Release Unlock (Zero Dead Zone)
CREATE OR REPLACE FUNCTION public.unlock_release_atomic(
  p_user_id uuid,
  p_release_id text,
  p_conviction_index integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_release_id text := NULLIF(btrim(COALESCE(p_release_id, '')), '');
  v_existing_tier text;
  v_profile public.profiles%ROWTYPE;
  v_new_sharp integer;
  v_new_apex integer;
BEGIN
  IF v_release_id IS NULL THEN
    RETURN jsonb_build_object('unlocked', false, 'reason', 'invalid_release_id');
  END IF;

  IF p_conviction_index IS NULL OR p_conviction_index < 0 OR p_conviction_index > 100 THEN
    RETURN jsonb_build_object('unlocked', false, 'reason', 'invalid_conviction_index');
  END IF;

  SELECT tier_used
  INTO v_existing_tier
  FROM public.unlocked_releases
  WHERE user_id = p_user_id AND release_id = v_release_id;

  IF FOUND THEN
    IF v_existing_tier = 'apex' OR (v_existing_tier = 'sharp' AND p_conviction_index < 90) OR (v_existing_tier = 'clubhouse' AND p_conviction_index < 80) THEN
      SELECT sharp_credits, apex_credits, subscription_status
      INTO v_new_sharp, v_new_apex, v_existing_tier
      FROM public.profiles
      WHERE id = p_user_id;

      -- If clubhouse was used, they still need an active subscription, but we check that via JS or we could check here.
      -- The app says "only treat existing unlocked_releases row as sufficient if tierRank >= requiredTier AND (if tier_used='clubhouse') subscription_status = 'active'".
      IF v_existing_tier = 'clubhouse' AND p_conviction_index < 80 THEN
        SELECT subscription_status INTO v_existing_tier FROM public.profiles WHERE id = p_user_id;
        IF v_existing_tier <> 'active' THEN
          -- fall through to re-unlock with new pass if they just bought one or something, or it will fail below
        ELSE
          RETURN jsonb_build_object(
            'unlocked', true,
            'alreadyUnlocked', true,
            'sharpCredits', COALESCE(v_new_sharp, 0),
            'apexCredits', COALESCE(v_new_apex, 0)
          );
        END IF;
      ELSE
        RETURN jsonb_build_object(
          'unlocked', true,
          'alreadyUnlocked', true,
          'sharpCredits', COALESCE(v_new_sharp, 0),
          'apexCredits', COALESCE(v_new_apex, 0)
        );
      END IF;
    END IF;
  END IF;

  SELECT *
  INTO v_profile
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('unlocked', false, 'reason', 'profile_not_found');
  END IF;

  -- Tier 1: Clubhouse (0 - 79 inclusive)
  IF p_conviction_index < 80 THEN
    IF v_profile.subscription_status <> 'active' THEN
      RETURN jsonb_build_object(
        'unlocked', false,
        'reason', 'clubhouse_subscription_required',
        'requiredTier', 'clubhouse',
        'sharpCredits', v_profile.sharp_credits,
        'apexCredits', v_profile.apex_credits
      );
    END IF;

    INSERT INTO public.unlocked_releases (user_id, release_id, tier_used)
    VALUES (p_user_id, v_release_id, 'clubhouse')
    ON CONFLICT (user_id, release_id) DO UPDATE SET tier_used = EXCLUDED.tier_used, unlocked_at = now();

    RETURN jsonb_build_object(
      'unlocked', true,
      'alreadyUnlocked', false,
      'tierUsed', 'clubhouse',
      'sharpCredits', v_profile.sharp_credits,
      'apexCredits', v_profile.apex_credits
    );
  END IF;

  -- Tier 2: Sharp (80 - 89 inclusive)
  IF p_conviction_index < 90 THEN
    IF v_profile.sharp_credits < 1 THEN
      RETURN jsonb_build_object(
        'unlocked', false,
        'reason', 'insufficient_sharp_credits',
        'requiredTier', 'sharp',
        'sharpCredits', v_profile.sharp_credits,
        'apexCredits', v_profile.apex_credits
      );
    END IF;

    UPDATE public.profiles
    SET sharp_credits = sharp_credits - 1,
        updated_at = now()
    WHERE id = p_user_id
    RETURNING sharp_credits INTO v_new_sharp;

    INSERT INTO public.unlocked_releases (user_id, release_id, tier_used)
    VALUES (p_user_id, v_release_id, 'sharp')
    ON CONFLICT (user_id, release_id) DO UPDATE SET tier_used = EXCLUDED.tier_used, unlocked_at = now();

    INSERT INTO public.credit_transactions (user_id, tier, delta, reason, release_id)
    VALUES (p_user_id, 'sharp', -1, 'unlock_report', v_release_id);

    RETURN jsonb_build_object(
      'unlocked', true,
      'alreadyUnlocked', false,
      'tierUsed', 'sharp',
      'sharpCredits', v_new_sharp,
      'apexCredits', v_profile.apex_credits
    );
  END IF;

  -- Tier 3: Apex (90 - 100 inclusive)
  IF v_profile.apex_credits < 1 THEN
    RETURN jsonb_build_object(
      'unlocked', false,
      'reason', 'insufficient_apex_credits',
      'requiredTier', 'apex',
      'sharpCredits', v_profile.sharp_credits,
      'apexCredits', v_profile.apex_credits
    );
  END IF;

  UPDATE public.profiles
  SET apex_credits = apex_credits - 1,
      updated_at = now()
  WHERE id = p_user_id
  RETURNING apex_credits INTO v_new_apex;

  INSERT INTO public.unlocked_releases (user_id, release_id, tier_used)
  VALUES (p_user_id, v_release_id, 'apex')
  ON CONFLICT (user_id, release_id) DO UPDATE SET tier_used = EXCLUDED.tier_used, unlocked_at = now();

  INSERT INTO public.credit_transactions (user_id, tier, delta, reason, release_id)
  VALUES (p_user_id, 'apex', -1, 'unlock_report', v_release_id);

  RETURN jsonb_build_object(
    'unlocked', true,
    'alreadyUnlocked', false,
    'tierUsed', 'apex',
    'sharpCredits', v_profile.sharp_credits,
    'apexCredits', v_new_apex
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.grant_welcome_sharp_credit(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.apply_stripe_credit_purchase(uuid, text, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.unlock_release_atomic(uuid, text, integer) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.grant_welcome_sharp_credit(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_stripe_credit_purchase(uuid, text, integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.unlock_release_atomic(uuid, text, integer) TO service_role;
