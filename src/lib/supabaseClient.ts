import {
  createClient,
  type AuthChangeEvent,
  type Session,
  type SupabaseClient,
} from '@supabase/supabase-js';

export type PlanKey = 'clubhouse_weekly' | 'sharp_1' | 'sharp_3' | 'apex_1' | 'apex_3';

export interface WalletUserSummary {
  id: string;
  email: string;
  subscriptionStatus: 'none' | 'active' | 'past_due' | 'canceled';
  sharpCredits: number;
  apexCredits: number;
  hasClaimedWelcomePick: boolean;
  lifetimeAllAccess?: boolean;
  allAccessCoupon?: string | null;
  allAccessGrantedAt?: string | null;
  currentPeriodEnd?: string | null;
}

export interface BillingTransactionSummary {
  id: string;
  tier: 'sharp' | 'apex';
  delta: number;
  reason: 'welcome_promo' | 'stripe_purchase' | 'unlock_report';
  release_id: string | null;
  created_at: string;
}

export type StripePublishableKeyStatus =
  | 'ok'
  | 'missing'
  | 'invalid_supabase_key'
  | 'invalid_secret_key'
  | 'invalid_format';

export type StripeSecretKeyStatus = 'ok' | 'missing' | 'invalid_format';

export interface PublicBillingConfig {
  supabaseUrl: string;
  supabasePublishableKey: string;
  stripePublishableKey: string;
  stripePublishableKeyStatus?: StripePublishableKeyStatus;
  stripeServerConfigured?: boolean;
  stripeSecretKeyStatus?: StripeSecretKeyStatus;
}

export interface WalletResponse {
  ok: boolean;
  authenticated: boolean;
  operatorBypass?: boolean;
  publicConfig?: PublicBillingConfig;
  user: WalletUserSummary | null;
  unlockedReleaseIds?: string[];
  recentTransactions?: BillingTransactionSummary[];
  error?: string;
}

export function normalizeSupabaseUrl(raw: string | undefined | null): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    const cleanPath = parsed.pathname
      .replace(/\/(?:rest|auth|storage|functions|realtime|graphql)\/v\d+(?:\/.*)?$/i, '')
      .replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
}

export function isValidStripePublishableKey(value: string | undefined | null): boolean {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return /^pk_(?:test|live)_[A-Za-z0-9]+/.test(trimmed);
}

function classifyStripePublishableKey(value: string): StripePublishableKeyStatus {
  const trimmed = value.trim();
  if (!trimmed) return 'missing';
  if (isValidStripePublishableKey(trimmed)) return 'ok';
  if (trimmed.startsWith('sb_')) return 'invalid_supabase_key';
  if (trimmed.startsWith('sk_') || trimmed.startsWith('rk_')) return 'invalid_secret_key';
  return 'invalid_format';
}

const buildTimeSupabaseUrl = normalizeSupabaseUrl(import.meta.env.VITE_SUPABASE_URL || '');
const buildTimeSupabasePublishableKey = (
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || ''
).trim();
const buildTimeStripePublishableKey = (
  import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY || ''
).trim();

let runtimeSupabaseUrl = buildTimeSupabaseUrl;
let runtimeSupabasePublishableKey = buildTimeSupabasePublishableKey;
let runtimeStripePublishableKey = isValidStripePublishableKey(buildTimeStripePublishableKey)
  ? buildTimeStripePublishableKey
  : '';
let runtimeStripePublishableKeyStatus: StripePublishableKeyStatus =
  classifyStripePublishableKey(buildTimeStripePublishableKey);
let runtimeStripeServerConfigured = true;
let runtimeStripeSecretKeyStatus: StripeSecretKeyStatus = 'ok';
let publicConfigLoaded = false;

let browserClient: SupabaseClient | null = null;
let browserClientSig = '';
let publicConfigPromise: Promise<PublicBillingConfig> | null = null;

export function applyPublicBillingConfig(cfg?: Partial<PublicBillingConfig> | null): void {
  if (!cfg) return;
  const normalizedIncomingUrl = normalizeSupabaseUrl(cfg.supabaseUrl);
  if (!runtimeSupabaseUrl && normalizedIncomingUrl) {
    runtimeSupabaseUrl = normalizedIncomingUrl;
  }
  if (
    !runtimeSupabasePublishableKey &&
    typeof cfg.supabasePublishableKey === 'string' &&
    cfg.supabasePublishableKey.trim()
  ) {
    runtimeSupabasePublishableKey = cfg.supabasePublishableKey.trim();
  }
  if (
    !runtimeStripePublishableKey &&
    typeof cfg.stripePublishableKey === 'string' &&
    isValidStripePublishableKey(cfg.stripePublishableKey)
  ) {
    runtimeStripePublishableKey = cfg.stripePublishableKey.trim();
  }
  if (cfg.stripePublishableKeyStatus) {
    runtimeStripePublishableKeyStatus = runtimeStripePublishableKey
      ? 'ok'
      : cfg.stripePublishableKeyStatus;
  }
  if (typeof cfg.stripeServerConfigured === 'boolean') {
    runtimeStripeServerConfigured = cfg.stripeServerConfigured;
  }
  if (cfg.stripeSecretKeyStatus) {
    runtimeStripeSecretKeyStatus = cfg.stripeSecretKeyStatus;
  }
  publicConfigLoaded = true;
}

export function getStripePublishableKey(): string {
  return runtimeStripePublishableKey;
}

export function getStripeConfigDiagnostics(): {
  publishableKey: string;
  publishableKeyStatus: StripePublishableKeyStatus;
  serverConfigured: boolean;
  secretKeyStatus: StripeSecretKeyStatus;
} {
  return {
    publishableKey: runtimeStripePublishableKey,
    publishableKeyStatus: runtimeStripePublishableKey
      ? 'ok'
      : runtimeStripePublishableKeyStatus,
    serverConfigured: runtimeStripeServerConfigured,
    secretKeyStatus: runtimeStripeSecretKeyStatus,
  };
}

export function isSupabaseBrowserConfigured(): boolean {
  return runtimeSupabaseUrl.length > 0 && runtimeSupabasePublishableKey.length > 0;
}

export async function ensurePublicConfigLoaded(): Promise<PublicBillingConfig> {
  if (
    publicConfigLoaded &&
    runtimeSupabaseUrl &&
    runtimeSupabasePublishableKey &&
    isValidStripePublishableKey(runtimeStripePublishableKey)
  ) {
    return {
      supabaseUrl: runtimeSupabaseUrl,
      supabasePublishableKey: runtimeSupabasePublishableKey,
      stripePublishableKey: runtimeStripePublishableKey,
      stripePublishableKeyStatus: runtimeStripePublishableKeyStatus,
      stripeServerConfigured: runtimeStripeServerConfigured,
      stripeSecretKeyStatus: runtimeStripeSecretKeyStatus,
    };
  }
  if (!publicConfigPromise) {
    publicConfigPromise = fetch('/api/billing/public-config', {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as Partial<PublicBillingConfig>;
        applyPublicBillingConfig(data);
        return {
          supabaseUrl: runtimeSupabaseUrl,
          supabasePublishableKey: runtimeSupabasePublishableKey,
          stripePublishableKey: runtimeStripePublishableKey,
          stripePublishableKeyStatus: runtimeStripePublishableKeyStatus,
          stripeServerConfigured: runtimeStripeServerConfigured,
          stripeSecretKeyStatus: runtimeStripeSecretKeyStatus,
        };
      })
      .catch(() => ({
        supabaseUrl: runtimeSupabaseUrl,
        supabasePublishableKey: runtimeSupabasePublishableKey,
        stripePublishableKey: runtimeStripePublishableKey,
        stripePublishableKeyStatus: runtimeStripePublishableKeyStatus,
        stripeServerConfigured: runtimeStripeServerConfigured,
        stripeSecretKeyStatus: runtimeStripeSecretKeyStatus,
      }))
      .finally(() => {
        publicConfigPromise = null;
      });
  }
  return publicConfigPromise;
}

export function getSupabaseBrowserClient(): SupabaseClient | null {
  if (!isSupabaseBrowserConfigured()) return null;
  const sig = `${runtimeSupabaseUrl}::${runtimeSupabasePublishableKey.slice(0, 12)}`;
  if (!browserClient || browserClientSig !== sig) {
    browserClient = createClient(runtimeSupabaseUrl, runtimeSupabasePublishableKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
    browserClientSig = sig;
  }
  return browserClient;
}

export async function getSupabaseAccessToken(): Promise<string | null> {
  const client = getSupabaseBrowserClient();
  if (!client) return null;
  try {
    const { data } = await client.auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

export async function buildAuthHeaders(extra?: HeadersInit): Promise<Headers> {
  const headers = new Headers(extra);
  const token = await getSupabaseAccessToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return headers;
}

export async function syncSupabaseAuthCookie(accessToken?: string | null): Promise<void> {
  const token = accessToken || (await getSupabaseAccessToken());
  if (!token) return;
  try {
    await fetch('/api/billing/auth-sync', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
  } catch {
    // Non-fatal; Bearer headers still authenticate billing calls
  }
}

export async function clearSupabaseAuthCookie(): Promise<void> {
  try {
    await fetch('/api/billing/auth-sync', {
      method: 'DELETE',
      credentials: 'same-origin',
    });
  } catch {
    // Ignore cookie clear errors
  }
}

export async function signInWithEmailPassword(email: string, password: string): Promise<{
  ok: boolean;
  session: Session | null;
  error?: string;
}> {
  if (!isSupabaseBrowserConfigured()) {
    await ensurePublicConfigLoaded();
  }
  const client = getSupabaseBrowserClient();
  if (!client) {
    return {
      ok: false,
      session: null,
      error: 'Supabase authentication is not configured yet (missing VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY).',
    };
  }
  try {
    const { data, error } = await client.auth.signInWithPassword({ email: email.trim(), password });
    if (error) {
      return { ok: false, session: null, error: error.message };
    }
    if (data.session?.access_token) {
      await syncSupabaseAuthCookie(data.session.access_token);
    }
    return { ok: true, session: data.session };
  } catch (err) {
    return {
      ok: false,
      session: null,
      error: err instanceof Error ? err.message : 'Unable to reach Supabase authentication.',
    };
  }
}

export async function signUpWithEmailPassword(
  email: string,
  password: string,
  couponCode?: string,
): Promise<{
  ok: boolean;
  session: Session | null;
  needsEmailConfirmation?: boolean;
  error?: string;
}> {
  if (!isSupabaseBrowserConfigured()) {
    await ensurePublicConfigLoaded();
  }
  const client = getSupabaseBrowserClient();
  if (!client) {
    return {
      ok: false,
      session: null,
      error: 'Supabase authentication is not configured yet (missing VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY).',
    };
  }
  const normalizedCoupon = typeof couponCode === 'string' ? couponCode.trim().toUpperCase() : '';
  try {
    const { data, error } = await client.auth.signUp({
      email: email.trim(),
      password,
      ...(normalizedCoupon
        ? {
            options: {
              data: {
                signup_coupon_code: normalizedCoupon,
              },
            },
          }
        : {}),
    });
    if (error) {
      return { ok: false, session: null, error: error.message };
    }
    if (data.session?.access_token) {
      await syncSupabaseAuthCookie(data.session.access_token);
    }
    return {
      ok: true,
      session: data.session,
      needsEmailConfirmation: !data.session && Boolean(data.user),
    };
  } catch (err) {
    return {
      ok: false,
      session: null,
      error: err instanceof Error ? err.message : 'Unable to create Supabase account.',
    };
  }
}

export async function signOutSupabase(): Promise<void> {
  const client = getSupabaseBrowserClient();
  await clearSupabaseAuthCookie();
  if (!client) return;
  await client.auth.signOut();
}

export function subscribeSupabaseAuth(
  onChange: (session: Session | null, event: AuthChangeEvent) => void,
): () => void {
  const client = getSupabaseBrowserClient();
  if (!client) return () => {};
  const { data } = client.auth.onAuthStateChange((event, session) => {
    onChange(session, event);
  });
  return () => {
    data.subscription.unsubscribe();
  };
}

async function safeReadJson<T extends { ok: boolean; error?: string }>(
  res: Response,
  fallbackError: string,
): Promise<T> {
  const text = await res.text();
  if (!text) {
    return { ok: false, error: `${fallbackError} (HTTP ${res.status})` } as T;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    return { ok: false, error: `${fallbackError} (HTTP ${res.status})` } as T;
  }
}

export async function fetchBillingWallet(signal?: AbortSignal): Promise<WalletResponse> {
  const headers = await buildAuthHeaders({ Accept: 'application/json' });
  const res = await fetch('/api/billing/wallet', {
    signal,
    cache: 'no-store',
    credentials: 'same-origin',
    headers,
  });
  const data = await safeReadJson<WalletResponse>(res, 'Unable to load wallet');
  if (data.publicConfig) {
    applyPublicBillingConfig(data.publicConfig);
  }
  return data;
}

export async function createEmbeddedCheckoutSession(planKey: PlanKey): Promise<{
  ok: boolean;
  clientSecret?: string;
  sessionId?: string;
  error?: string;
}> {
  const headers = await buildAuthHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
  const res = await fetch('/api/billing/create-checkout-session', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({ planKey }),
  });
  return safeReadJson<{
    ok: boolean;
    clientSecret?: string;
    sessionId?: string;
    error?: string;
  }>(res, 'Unable to initialize Stripe Embedded Checkout.');
}

export async function fetchCheckoutSessionStatus(sessionId: string): Promise<{
  ok: boolean;
  status?: string;
  paymentStatus?: string;
  planKey?: string;
  welcomeBonusGranted?: boolean;
  wallet?: WalletUserSummary | null;
  error?: string;
}> {
  const headers = await buildAuthHeaders({ Accept: 'application/json' });
  const res = await fetch(
    `/api/billing/session-status?session_id=${encodeURIComponent(sessionId)}`,
    {
      cache: 'no-store',
      credentials: 'same-origin',
      headers,
    },
  );
  return safeReadJson<{
    ok: boolean;
    status?: string;
    paymentStatus?: string;
    planKey?: string;
    welcomeBonusGranted?: boolean;
    wallet?: WalletUserSummary | null;
    error?: string;
  }>(res, 'Unable to verify checkout session status.');
}

export async function createBillingPortalSession(returnUrl?: string): Promise<{
  ok: boolean;
  url?: string;
  error?: string;
}> {
  const headers = await buildAuthHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
  const res = await fetch('/api/billing/create-portal-session', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({ returnUrl: returnUrl || window.location.href }),
  });
  return safeReadJson<{ ok: boolean; url?: string; error?: string }>(
    res,
    'Unable to create Stripe Billing Portal session.',
  );
}

export async function unlockReleaseReport(
  releaseId: string,
  convictionIndex?: number,
): Promise<{
  ok: boolean;
  unlocked: boolean;
  alreadyUnlocked?: boolean;
  tierUsed?: 'clubhouse' | 'sharp' | 'apex';
  requiredTier?: 'clubhouse' | 'sharp' | 'apex';
  lifetimeAllAccess?: boolean;
  reason?: string;
  sharpCredits?: number;
  apexCredits?: number;
  error?: string;
}> {
  const headers = await buildAuthHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
  const res = await fetch(`/api/releases/${encodeURIComponent(releaseId)}/unlock`, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(
      typeof convictionIndex === 'number' ? { convictionIndex } : {},
    ),
  });
  const parsed = await safeReadJson<{
    ok: boolean;
    unlocked?: boolean;
    alreadyUnlocked?: boolean;
    tierUsed?: 'clubhouse' | 'sharp' | 'apex';
    requiredTier?: 'clubhouse' | 'sharp' | 'apex';
    lifetimeAllAccess?: boolean;
    reason?: string;
    sharpCredits?: number;
    apexCredits?: number;
    error?: string;
  }>(res, 'Unable to unlock Intelligence Report.');
  return {
    ...parsed,
    unlocked: Boolean(parsed.unlocked),
  };
}

export async function validateCouponCode(code: string): Promise<{
  ok: boolean;
  valid: boolean;
  code?: string;
  expired?: boolean;
  expiresAt?: string;
  benefit?: string;
  reason?: string;
  error?: string;
}> {
  const res = await fetch('/api/billing/validate-coupon', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ code: code.trim() }),
  });
  const parsed = await safeReadJson<{
    ok: boolean;
    valid?: boolean;
    code?: string;
    expired?: boolean;
    expiresAt?: string;
    benefit?: string;
    reason?: string;
    error?: string;
  }>(res, 'Unable to validate coupon code.');
  return {
    ...parsed,
    valid: Boolean(parsed.valid),
  };
}

export async function redeemLifetimeCoupon(code: string): Promise<{
  ok: boolean;
  redeemed: boolean;
  alreadyActive?: boolean;
  lifetimeAllAccess?: boolean;
  coupon?: string;
  grantedAt?: string | null;
  reason?: string;
  user?: WalletUserSummary | null;
  error?: string;
}> {
  const headers = await buildAuthHeaders({
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
  const res = await fetch('/api/billing/redeem-coupon', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({ code: code.trim() }),
  });
  const parsed = await safeReadJson<{
    ok: boolean;
    redeemed?: boolean;
    alreadyActive?: boolean;
    lifetimeAllAccess?: boolean;
    coupon?: string;
    grantedAt?: string | null;
    reason?: string;
    user?: WalletUserSummary | null;
    error?: string;
  }>(res, 'Unable to redeem coupon code.');
  return {
    ...parsed,
    redeemed: Boolean(parsed.redeemed),
  };
}
