-- ============================================================================
-- DVKBets First-Time Signup Lifetime All-Access Coupon (HOMIESAZ)
-- Migration: 003_lifetime_all_access_coupon.sql
-- Expires: 2026-12-31 23:59:59-08:00 (Dec 31, 2026 11:59 PM PST)
-- ============================================================================

-- 1. Lifetime All-Access columns on public.profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS lifetime_all_access boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS all_access_coupon text,
  ADD COLUMN IF NOT EXISTS all_access_granted_at timestamptz;

-- 2. Auto-Profile Trigger on auth.users INSERT:
-- Grants lifetime All-Access automatically when a first-time user signs up
-- with signup_coupon_code = 'HOMIESAZ' on or before Dec 31, 2026 11:59 PM PST.
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_coupon text := upper(btrim(COALESCE(NEW.raw_user_meta_data->>'signup_coupon_code', '')));
  v_deadline timestamptz := '2026-12-31 23:59:59-08:00'::timestamptz;
  v_signup_ts timestamptz := COALESCE(NEW.created_at, now());
  v_grant_lifetime boolean := (v_coupon = 'HOMIESAZ' AND v_signup_ts <= v_deadline);
BEGIN
  INSERT INTO public.profiles (
    id,
    email,
    subscription_status,
    lifetime_all_access,
    all_access_coupon,
    all_access_granted_at
  )
  VALUES (
    NEW.id,
    COALESCE(NULLIF(btrim(NEW.email), ''), NEW.id::text || '@dvkbets.local'),
    CASE WHEN v_grant_lifetime THEN 'active' ELSE 'none' END,
    v_grant_lifetime,
    CASE WHEN v_grant_lifetime THEN 'HOMIESAZ' ELSE NULL END,
    CASE WHEN v_grant_lifetime THEN now() ELSE NULL END
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

-- 3. Atomic SECURITY DEFINER RPC: First-Time Signup Coupon Redemption
CREATE OR REPLACE FUNCTION public.redeem_lifetime_coupon(
  p_user_id uuid,
  p_coupon_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code text := upper(btrim(COALESCE(p_coupon_code, '')));
  v_deadline timestamptz := '2026-12-31 23:59:59-08:00'::timestamptz;
  v_launch timestamptz := '2026-12-01 00:00:00-08:00'::timestamptz;
  v_profile public.profiles%ROWTYPE;
  v_granted_at timestamptz := now();
BEGIN
  IF v_code <> 'HOMIESAZ' THEN
    RETURN jsonb_build_object('redeemed', false, 'reason', 'invalid_coupon_code');
  END IF;

  SELECT *
  INTO v_profile
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('redeemed', false, 'reason', 'profile_not_found');
  END IF;

  IF v_profile.lifetime_all_access THEN
    RETURN jsonb_build_object(
      'redeemed', true,
      'alreadyActive', true,
      'lifetimeAllAccess', true,
      'coupon', COALESCE(v_profile.all_access_coupon, 'HOMIESAZ'),
      'grantedAt', v_profile.all_access_granted_at
    );
  END IF;

  IF now() > v_deadline THEN
    RETURN jsonb_build_object('redeemed', false, 'reason', 'coupon_expired');
  END IF;

  -- Strict first-time sign-up verification
  IF v_profile.stripe_customer_id IS NOT NULL
     OR v_profile.has_claimed_welcome_pick = true
     OR v_profile.subscription_status <> 'none'
     OR v_profile.created_at < v_launch
     OR v_profile.created_at < (now() - interval '48 hours')
     OR EXISTS (SELECT 1 FROM public.credit_transactions WHERE user_id = p_user_id)
     OR EXISTS (SELECT 1 FROM public.unlocked_releases WHERE user_id = p_user_id)
  THEN
    RETURN jsonb_build_object('redeemed', false, 'reason', 'first_time_signup_only');
  END IF;

  UPDATE public.profiles
  SET lifetime_all_access = true,
      all_access_coupon = 'HOMIESAZ',
      all_access_granted_at = v_granted_at,
      subscription_status = 'active',
      updated_at = v_granted_at
  WHERE id = p_user_id;

  RETURN jsonb_build_object(
    'redeemed', true,
    'alreadyActive', false,
    'lifetimeAllAccess', true,
    'coupon', 'HOMIESAZ',
    'grantedAt', v_granted_at
  );
END;
$$;

-- 4. Update unlock_release_atomic so Lifetime All-Access members unlock every tier without deducting credits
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
  v_required_tier text;
BEGIN
  IF v_release_id IS NULL THEN
    RETURN jsonb_build_object('unlocked', false, 'reason', 'invalid_release_id');
  END IF;

  IF p_conviction_index IS NULL OR p_conviction_index < 0 OR p_conviction_index > 100 THEN
    RETURN jsonb_build_object('unlocked', false, 'reason', 'invalid_conviction_index');
  END IF;

  v_required_tier := CASE
    WHEN p_conviction_index < 80 THEN 'clubhouse'
    WHEN p_conviction_index < 90 THEN 'sharp'
    ELSE 'apex'
  END;

  SELECT *
  INTO v_profile
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('unlocked', false, 'reason', 'profile_not_found');
  END IF;

  -- Lifetime All-Access members unlock all Conviction tiers (0-100) without credit deduction
  IF v_profile.lifetime_all_access THEN
    INSERT INTO public.unlocked_releases (user_id, release_id, tier_used)
    VALUES (p_user_id, v_release_id, v_required_tier)
    ON CONFLICT (user_id, release_id) DO UPDATE
      SET tier_used = CASE
            WHEN public.unlocked_releases.tier_used = 'apex' THEN 'apex'
            WHEN EXCLUDED.tier_used = 'apex' THEN 'apex'
            WHEN public.unlocked_releases.tier_used = 'sharp' OR EXCLUDED.tier_used = 'sharp' THEN 'sharp'
            ELSE 'clubhouse'
          END,
          unlocked_at = now();

    RETURN jsonb_build_object(
      'unlocked', true,
      'alreadyUnlocked', false,
      'tierUsed', v_required_tier,
      'lifetimeAllAccess', true,
      'sharpCredits', v_profile.sharp_credits,
      'apexCredits', v_profile.apex_credits
    );
  END IF;

  SELECT tier_used
  INTO v_existing_tier
  FROM public.unlocked_releases
  WHERE user_id = p_user_id AND release_id = v_release_id;

  IF FOUND THEN
    IF v_existing_tier = 'apex'
       OR (v_existing_tier = 'sharp' AND p_conviction_index < 90)
       OR (v_existing_tier = 'clubhouse' AND p_conviction_index < 80 AND v_profile.subscription_status = 'active')
    THEN
      RETURN jsonb_build_object(
        'unlocked', true,
        'alreadyUnlocked', true,
        'sharpCredits', v_profile.sharp_credits,
        'apexCredits', v_profile.apex_credits
      );
    END IF;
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

REVOKE EXECUTE ON FUNCTION public.redeem_lifetime_coupon(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_lifetime_coupon(uuid, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.unlock_release_atomic(uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unlock_release_atomic(uuid, text, integer) TO service_role;
