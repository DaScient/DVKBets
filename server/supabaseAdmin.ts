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
    return {
      id: data.user.id,
      email: data.user.email || `${data.user.id}@dvkbets.local`,
    };
  } catch {
    return null;
  }
}
