import type { SubscriptionStatus } from './billingStore.ts';

export const FIRST_TIME_COUPON_CODE = 'HOMIESAZ';
// Expires December 31, 2026 at 11:59:59 PM PST (UTC-8)
export const FIRST_TIME_COUPON_EXPIRES_AT_ISO = '2026-12-31T23:59:59-08:00';
export const FIRST_TIME_COUPON_EXPIRES_AT_MS = Date.parse('2026-12-31T23:59:59.999-08:00');
export const FIRST_TIME_COUPON_LAUNCH_ISO = '2026-12-01T00:00:00-08:00';
export const FIRST_TIME_COUPON_LAUNCH_MS = Date.parse(FIRST_TIME_COUPON_LAUNCH_ISO);
export const FIRST_TIME_ACCOUNT_WINDOW_MS = 48 * 60 * 60 * 1000;

export function normalizeCouponCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
}

export interface CouponEvaluation {
  valid: boolean;
  code: string;
  expired: boolean;
  expiresAtIso: string;
  benefitSummary: string;
  reason?: 'empty_code' | 'invalid_coupon_code' | 'coupon_expired';
  errorMessage?: string;
}

export function evaluateCouponCatalog(
  rawCode: unknown,
  nowMs: number = Date.now(),
): CouponEvaluation {
  const code = normalizeCouponCode(rawCode);
  if (!code) {
    return {
      valid: false,
      code: '',
      expired: nowMs > FIRST_TIME_COUPON_EXPIRES_AT_MS,
      expiresAtIso: FIRST_TIME_COUPON_EXPIRES_AT_ISO,
      benefitSummary: '',
      reason: 'empty_code',
      errorMessage: 'Enter a coupon code to validate.',
    };
  }

  if (code !== FIRST_TIME_COUPON_CODE) {
    return {
      valid: false,
      code,
      expired: nowMs > FIRST_TIME_COUPON_EXPIRES_AT_MS,
      expiresAtIso: FIRST_TIME_COUPON_EXPIRES_AT_ISO,
      benefitSummary: '',
      reason: 'invalid_coupon_code',
      errorMessage: `Coupon code "${code}" is not recognized.`,
    };
  }

  if (nowMs > FIRST_TIME_COUPON_EXPIRES_AT_MS) {
    return {
      valid: false,
      code,
      expired: true,
      expiresAtIso: FIRST_TIME_COUPON_EXPIRES_AT_ISO,
      benefitSummary: '',
      reason: 'coupon_expired',
      errorMessage:
        'Coupon HOMIESAZ expired on December 31, 2026 at 11:59 PM PST.',
    };
  }

  return {
    valid: true,
    code: FIRST_TIME_COUPON_CODE,
    expired: false,
    expiresAtIso: FIRST_TIME_COUPON_EXPIRES_AT_ISO,
    benefitSummary:
      'Free Lifetime All-Access Pass for first-time sign-ups: unlocks all Trading Desk tools, Intelligence Reports (Clubhouse, Sharp & Apex), and Audits for life.',
  };
}

export interface FirstTimeEligibilityInput {
  createdAtIso?: string | null;
  stripeCustomerId?: string | null;
  subscriptionStatus: SubscriptionStatus;
  hasClaimedWelcomePick: boolean;
  lifetimeAllAccess: boolean;
  transactionCount: number;
  unlockedCount: number;
  nowMs?: number;
}

export interface FirstTimeEligibilityResult {
  eligible: boolean;
  alreadyActive?: boolean;
  reason?: string;
  errorMessage?: string;
}

export function isUserEligibleForFirstTimeCoupon(
  input: FirstTimeEligibilityInput,
): FirstTimeEligibilityResult {
  const nowMs = input.nowMs ?? Date.now();

  if (input.lifetimeAllAccess) {
    return {
      eligible: true,
      alreadyActive: true,
    };
  }

  if (nowMs > FIRST_TIME_COUPON_EXPIRES_AT_MS) {
    return {
      eligible: false,
      reason: 'coupon_expired',
      errorMessage:
        'Coupon HOMIESAZ expired on December 31, 2026 at 11:59 PM PST.',
    };
  }

  if (
    input.stripeCustomerId ||
    input.hasClaimedWelcomePick ||
    input.subscriptionStatus !== 'none' ||
    input.transactionCount > 0 ||
    input.unlockedCount > 0
  ) {
    return {
      eligible: false,
      reason: 'first_time_signup_only',
      errorMessage:
        'Coupon HOMIESAZ is exclusively for first-time sign-ups with no prior billing or unlock history.',
    };
  }

  if (input.createdAtIso) {
    const createdMs = Date.parse(input.createdAtIso);
    if (!Number.isFinite(createdMs)) {
      return {
        eligible: false,
        reason: 'invalid_account_timestamp',
        errorMessage: 'Unable to verify account creation date for first-time coupon.',
      };
    }
    if (createdMs > FIRST_TIME_COUPON_EXPIRES_AT_MS) {
      return {
        eligible: false,
        reason: 'coupon_expired',
        errorMessage:
          'Account was created after the December 31, 2026 11:59 PM PST deadline.',
      };
    }
    if (
      createdMs < FIRST_TIME_COUPON_LAUNCH_MS ||
      nowMs - createdMs > FIRST_TIME_ACCOUNT_WINDOW_MS
    ) {
      return {
        eligible: false,
        reason: 'first_time_signup_only',
        errorMessage:
          'Coupon HOMIESAZ is valid for first-time sign-ups only.',
      };
    }
  }

  return { eligible: true };
}
