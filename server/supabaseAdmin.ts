import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let cachedAdmin: SupabaseClient | null = null;
let cachedKeySignature = '';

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

function resolveSupabaseServerConfig(): { url: string; secretKey: string } {
  const url = normalizeSupabaseUrl(
    process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '',
  );
  const secretKey = (
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ''
  ).trim();
  return { url, secretKey };
}

export function isSupabaseAdminConfigured(): boolean {
  const { url, secretKey } = resolveSupabaseServerConfig();
  return url.length > 0 && secretKey.length > 0;
}

export function getSupabaseAdmin(): SupabaseClient | null {
  const { url, secretKey } = resolveSupabaseServerConfig();
  if (!url || !secretKey) {
    return null;
  }
  const sig = `${url}::${secretKey.slice(0, 12)}`;
  if (!cachedAdmin || cachedKeySignature !== sig) {
    cachedAdmin = createClient(url, secretKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    cachedKeySignature = sig;
  }
  return cachedAdmin;
}

export interface VerifiedSupabaseUser {
  id: string;
  email: string;
  createdAt?: string | null;
  signupCouponCode?: string | null;
  appMetadataLifetimeAllAccess?: boolean;
  allAccessCoupon?: string | null;
  allAccessGrantedAt?: string | null;
}

export async function verifySupabaseJwt(token: string | null | undefined): Promise<VerifiedSupabaseUser | null> {
  if (typeof token !== 'string' || token.trim().length < 20) {
    return null;
  }
  const admin = getSupabaseAdmin();
  if (!admin) return null;

  try {
    const { data, error } = await admin.auth.getUser(token.trim());
    if (error || !data?.user?.id) {
      return null;
    }
    const appMeta = (data.user.app_metadata ?? {}) as Record<string, unknown>;
    const userMeta = (data.user.user_metadata ?? {}) as Record<string, unknown>;
    return {
      id: data.user.id,
      email: data.user.email || `${data.user.id}@dvkbets.local`,
      createdAt: data.user.created_at ?? null,
      signupCouponCode:
        typeof userMeta.signup_coupon_code === 'string'
          ? userMeta.signup_coupon_code.trim().toUpperCase()
          : null,
      appMetadataLifetimeAllAccess: appMeta.lifetime_all_access === true,
      allAccessCoupon:
        typeof appMeta.all_access_coupon === 'string' ? appMeta.all_access_coupon : null,
      allAccessGrantedAt:
        typeof appMeta.all_access_granted_at === 'string' ? appMeta.all_access_granted_at : null,
    };
  } catch {
    return null;
  }
}

export async function grantAppMetadataLifetimeAccess(
  userId: string,
  couponCode: string,
  grantedAtIso: string,
): Promise<boolean> {
  const admin = getSupabaseAdmin();
  if (!admin || !userId) return false;
  try {
    const { data: existing } = await admin.auth.admin.getUserById(userId);
    const prevMeta = (existing?.user?.app_metadata ?? {}) as Record<string, unknown>;
    const { error } = await admin.auth.admin.updateUserById(userId, {
      app_metadata: {
        ...prevMeta,
        lifetime_all_access: true,
        all_access_coupon: couponCode,
        all_access_granted_at: grantedAtIso,
      },
    });
    if (error) {
      console.warn('[supabaseAdmin] Failed to update app_metadata lifetime access:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(
      '[supabaseAdmin] Error updating app_metadata lifetime access:',
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}
