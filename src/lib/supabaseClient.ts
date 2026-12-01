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

export interface PublicBillingConfig {
  supabaseUrl: string;
  supabasePublishableKey: string;
  stripePublishableKey: string;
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

const buildTimeSupabaseUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const buildTimeSupabasePublishableKey = (
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || ''
).trim();
const buildTimeStripePublishableKey = (
  import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY || ''
).trim();

let runtimeSupabaseUrl = buildTimeSupabaseUrl;
let runtimeSupabasePublishableKey = buildTimeSupabasePublishableKey;
let runtimeStripePublishableKey = buildTimeStripePublishableKey;

let browserClient: SupabaseClient | null = null;
let browserClientSig = '';
let publicConfigPromise: Promise<PublicBillingConfig> | null = null;

export function applyPublicBillingConfig(cfg?: Partial<PublicBillingConfig> | null): void {
  if (!cfg) return;
  if (!runtimeSupabaseUrl && typeof cfg.supabaseUrl === 'string' && cfg.supabaseUrl.trim()) {
    runtimeSupabaseUrl = cfg.supabaseUrl.trim();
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
    cfg.stripePublishableKey.trim()
  ) {
    runtimeStripePublishableKey = cfg.stripePublishableKey.trim();
  }
}

export function getStripePublishableKey(): string {
  return runtimeStripePublishableKey;
}

export function isSupabaseBrowserConfigured(): boolean {
  return runtimeSupabaseUrl.length > 0 && runtimeSupabasePublishableKey.length > 0;
}

export async function ensurePublicConfigLoaded(): Promise<PublicBillingConfig> {
  if (
    runtimeSupabaseUrl &&
    runtimeSupabasePublishableKey &&
    runtimeStripePublishableKey
  ) {
    return {
      supabaseUrl: runtimeSupabaseUrl,
      supabasePublishableKey: runtimeSupabasePublishableKey,
      stripePublishableKey: runtimeStripePublishableKey,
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
        };
      })
      .catch(() => ({
        supabaseUrl: runtimeSupabaseUrl,
        supabasePublishableKey: runtimeSupabasePublishableKey,
        stripePublishableKey: runtimeStripePublishableKey,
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
  const client = getSupabaseBrowserClient();
  if (!client) {
    return {
      ok: false,
      session: null,
      error: 'Supabase authentication is not configured yet (missing VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY).',
    };
  }
  const { data, error } = await client.auth.signInWithPassword({ email: email.trim(), password });
  if (error) {
    return { ok: false, session: null, error: error.message };
  }
  if (data.session?.access_token) {
    await syncSupabaseAuthCookie(data.session.access_token);
  }
  return { ok: true, session: data.session };
}

export async function signUpWithEmailPassword(email: string, password: string): Promise<{
  ok: boolean;
  session: Session | null;
  needsEmailConfirmation?: boolean;
  error?: string;
}> {
  const client = getSupabaseBrowserClient();
  if (!client) {
    return {
      ok: false,
      session: null,
      error: 'Supabase authentication is not configured yet (missing VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY).',
    };
  }
  const { data, error } = await client.auth.signUp({ email: email.trim(), password });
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

export async function fetchBillingWallet(signal?: AbortSignal): Promise<WalletResponse> {
  const headers = await buildAuthHeaders({ Accept: 'application/json' });
  const res = await fetch('/api/billing/wallet', {
    signal,
    cache: 'no-store',
    credentials: 'same-origin',
    headers,
  });
  const data = (await res.json()) as WalletResponse;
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
  return (await res.json()) as {
    ok: boolean;
    clientSecret?: string;
    sessionId?: string;
    error?: string;
  };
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
  return (await res.json()) as {
    ok: boolean;
    status?: string;
    paymentStatus?: string;
    planKey?: string;
    welcomeBonusGranted?: boolean;
    wallet?: WalletUserSummary | null;
    error?: string;
  };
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
  return (await res.json()) as { ok: boolean; url?: string; error?: string };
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
  return (await res.json()) as {
    ok: boolean;
    unlocked: boolean;
    alreadyUnlocked?: boolean;
    tierUsed?: 'clubhouse' | 'sharp' | 'apex';
    requiredTier?: 'clubhouse' | 'sharp' | 'apex';
    reason?: string;
    sharpCredits?: number;
    apexCredits?: number;
    error?: string;
  };
}
