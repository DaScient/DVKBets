import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import {
  getUserWallet,
  redeemLifetimeCoupon,
  type CreditTransactionRecord,
  type ReleaseTier,
  type SubscriptionStatus,
} from './billingStore.ts';
import { FIRST_TIME_COUPON_CODE } from './coupons.ts';
import { verifySupabaseJwt } from './supabaseAdmin.ts';

const SESSION_COOKIE_NAME = 'dvk_members_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_MAX_ATTEMPTS = 8;

const PASSWORD_SALT = 'dvkbets-members-scrypt-v1';
const DEV_FALLBACK_PASSWORD = 'dvkbets-quant-dev';
const GLOBAL_FAILED_LIMIT = 40;
const MAX_CONCURRENT_SCRYPT = 16;

let devSecretWarningLogged = false;
let ephemeralDevSecret: string | null = null;
let cachedPasswordString: string | null = null;
let cachedPasswordHash: Buffer | null = null;
let activeScryptCount = 0;

interface SessionConfig {
  configured: boolean;
  isProduction: boolean;
  sessionSecret: string | null;
  configuredPassword: string | null;
  usingDevFallback: boolean;
}

export interface MembersSessionClaims {
  sub: 'member';
  iat: number;
  exp: number;
  jti: string;
}

export interface AuthenticatedMembersRequest extends Request {
  membersSession?: MembersSessionClaims;
  membersToken?: string;
}

const attemptBuckets = new Map<string, number[]>();
const globalFailedTimestamps: number[] = [];
const revokedJtis = new Map<string, number>();
const revocationListeners = new Map<string, Set<() => void>>();

interface RevokedStorePayload {
  version: number;
  entries: Array<{ jti: string; exp: number }>;
}

function resolveRevokedTokensPath(): string {
  const dir = path.resolve(process.env.DVK_RL_DATA_DIR?.trim() || path.join(process.cwd(), '.data'));
  return path.join(dir, 'rl-revoked-tokens.json');
}

function pruneExpiredRevocations(now = Date.now()): void {
  for (const [id, exp] of revokedJtis.entries()) {
    if (exp <= now) revokedJtis.delete(id);
  }
}

export function reloadRevokedTokensFromDisk(now = Date.now()): void {
  revokedJtis.clear();
  const filePath = resolveRevokedTokensPath();
  if (!fs.existsSync(filePath)) return;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<RevokedStorePayload>;
    if (Array.isArray(parsed.entries)) {
      for (const entry of parsed.entries) {
        if (
          entry &&
          typeof entry.jti === 'string' &&
          entry.jti.length > 0 &&
          typeof entry.exp === 'number' &&
          Number.isFinite(entry.exp) &&
          entry.exp > now
        ) {
          revokedJtis.set(entry.jti, entry.exp);
        }
      }
    }
  } catch (err) {
    console.warn(
      '[membersAuth] Failed to reload revoked tokens from disk:',
      err instanceof Error ? err.message : err,
    );
  }
}

function persistRevokedTokensToDisk(now = Date.now()): void {
  pruneExpiredRevocations(now);
  const filePath = resolveRevokedTokensPath();
  const dir = path.dirname(filePath);
  const payload: RevokedStorePayload = {
    version: 1,
    entries: Array.from(revokedJtis.entries()).map(([jti, exp]) => ({ jti, exp })),
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${filePath}.tmp-${process.pid}-${now}`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    console.warn(
      '[membersAuth] Failed to persist revoked tokens to disk:',
      err instanceof Error ? err.message : err,
    );
  }
}

reloadRevokedTokensFromDisk();

export function onTokenRevoked(jti: string, listener: () => void): () => void {
  let set = revocationListeners.get(jti);
  if (!set) {
    set = new Set();
    revocationListeners.set(jti, set);
  }
  set.add(listener);
  return () => {
    const current = revocationListeners.get(jti);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) revocationListeners.delete(jti);
  };
}

function revokeJti(jti: string, expMs: number): void {
  const now = Date.now();
  revokedJtis.set(jti, expMs);
  if (revokedJtis.size > 1000) {
    pruneExpiredRevocations(now);
  }
  persistRevokedTokensToDisk(now);

  const listeners = revocationListeners.get(jti);
  if (listeners) {
    revocationListeners.delete(jti);
    for (const cb of listeners) {
      try {
        cb();
      } catch {
        // Ignore listener teardown errors
      }
    }
  }
}

function getClientIp(req: Request): string {
  if (process.env.GAE_APPLICATION) {
    const gaeIp = req.headers['x-appengine-user-ip'];
    if (typeof gaeIp === 'string' && gaeIp.trim()) return gaeIp.trim();
  }

  if (process.env.DVK_TRUST_PROXY === '1' || Boolean(process.env.GAE_APPLICATION)) {
    const xff = req.headers['x-forwarded-for'];
    const first = Array.isArray(xff) ? xff[0] : xff;
    if (typeof first === 'string' && first.trim()) {
      const hops = first.split(',').map((part) => part.trim()).filter(Boolean);
      if (hops.length > 0) {
        const hopOffset = process.env.GAE_APPLICATION ? 2 : 1;
        return hops[Math.max(0, hops.length - hopOffset)];
      }
    }
    if (typeof req.ip === 'string' && req.ip.trim()) {
      return req.ip.trim();
    }
  }
  return req.socket?.remoteAddress || 'unknown';
}

function isGlobalFailedLimited(nowMs = Date.now()): { limited: boolean; retryAfterSec: number } {
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  while (globalFailedTimestamps.length > 0 && globalFailedTimestamps[0] <= cutoff) {
    globalFailedTimestamps.shift();
  }
  if (globalFailedTimestamps.length >= GLOBAL_FAILED_LIMIT) {
    const oldest = globalFailedTimestamps[0] ?? nowMs;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - nowMs) / 1000));
    return { limited: true, retryAfterSec };
  }
  return { limited: false, retryAfterSec: 0 };
}

function recordGlobalFailedAttempt(nowMs = Date.now()): void {
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  while (globalFailedTimestamps.length > 0 && globalFailedTimestamps[0] <= cutoff) {
    globalFailedTimestamps.shift();
  }
  globalFailedTimestamps.push(nowMs);
}

function checkAndRecordRateLimit(ip: string, nowMs = Date.now()): { allowed: boolean; retryAfterSec: number } {
  const globalCheck = isGlobalFailedLimited(nowMs);
  if (globalCheck.limited) {
    return { allowed: false, retryAfterSec: globalCheck.retryAfterSec };
  }

  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  const existing = (attemptBuckets.get(ip) ?? []).filter((ts) => ts > cutoff);
  if (existing.length >= RATE_LIMIT_MAX_ATTEMPTS) {
    attemptBuckets.set(ip, existing);
    const oldest = existing[0] ?? nowMs;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - nowMs) / 1000));
    return { allowed: false, retryAfterSec };
  }
  existing.push(nowMs);
  attemptBuckets.set(ip, existing);
  if (attemptBuckets.size > 2000) {
    for (const [key, list] of attemptBuckets.entries()) {
      const fresh = list.filter((ts) => ts > cutoff);
      if (fresh.length === 0) attemptBuckets.delete(key);
      else attemptBuckets.set(key, fresh);
    }
  }
  return { allowed: true, retryAfterSec: 0 };
}

function clearRateLimit(ip: string): void {
  attemptBuckets.delete(ip);
}

function deriveConfiguredPasswordHashSync(password: string): Buffer {
  if (cachedPasswordString === password && cachedPasswordHash) {
    return cachedPasswordHash;
  }
  const hash = crypto.scryptSync(password, PASSWORD_SALT, 64);
  cachedPasswordString = password;
  cachedPasswordHash = hash;
  return hash;
}

function derivePasswordHashAsync(password: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, PASSWORD_SALT, 64, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

function resolveSessionConfig(): SessionConfig {
  const isProduction = process.env.NODE_ENV === 'production';
  const envPassword = process.env.DVK_MEMBERS_PASSWORD?.trim() || '';
  const envSecret = process.env.DVK_MEMBERS_SESSION_SECRET?.trim() || '';

  if (isProduction) {
    if (!envPassword || !envSecret) {
      return {
        configured: false,
        isProduction: true,
        sessionSecret: null,
        configuredPassword: null,
        usingDevFallback: false,
      };
    }
    return {
      configured: true,
      isProduction: true,
      sessionSecret: envSecret,
      configuredPassword: envPassword,
      usingDevFallback: false,
    };
  }

  const usingDevFallback = !envPassword || !envSecret;
  if (usingDevFallback && !devSecretWarningLogged) {
    devSecretWarningLogged = true;
    console.warn(
      '[membersAuth] WARNING: DVK_MEMBERS_PASSWORD or DVK_MEMBERS_SESSION_SECRET is unset. Using dev-only fallback credentials; production requires explicit environment variables.',
    );
  }
  if (!envSecret && !ephemeralDevSecret) {
    ephemeralDevSecret = crypto.randomBytes(32).toString('hex');
  }

  return {
    configured: true,
    isProduction: false,
    sessionSecret: envSecret || ephemeralDevSecret!,
    configuredPassword: envPassword || DEV_FALLBACK_PASSWORD,
    usingDevFallback,
  };
}

export function validateMembersStartupEnv(): void {
  const cfg = resolveSessionConfig();
  if (cfg.isProduction && !cfg.configured) {
    console.error(
      '[membersAuth] CRITICAL: NODE_ENV=production requires DVK_MEMBERS_PASSWORD and DVK_MEMBERS_SESSION_SECRET. Members RL endpoints will fail closed.',
    );
  } else if (cfg.configured && cfg.configuredPassword) {
    // Warm up memoized configured password hash once at boot
    deriveConfiguredPasswordHashSync(cfg.configuredPassword);
  }
}

export function verifyMembersPassword(candidate: string): boolean {
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > 256) {
    return false;
  }
  const cfg = resolveSessionConfig();
  if (!cfg.configured || !cfg.configuredPassword) {
    return false;
  }
  const expectedHash = deriveConfiguredPasswordHashSync(cfg.configuredPassword);
  const candidateHash = crypto.scryptSync(candidate, PASSWORD_SALT, 64);
  if (candidateHash.length !== expectedHash.length) {
    return false;
  }
  return crypto.timingSafeEqual(candidateHash, expectedHash);
}

export async function verifyMembersPasswordAsync(candidate: string): Promise<boolean> {
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > 256) {
    return false;
  }
  const cfg = resolveSessionConfig();
  if (!cfg.configured || !cfg.configuredPassword) {
    return false;
  }
  const expectedHash = deriveConfiguredPasswordHashSync(cfg.configuredPassword);
  const candidateHash = await derivePasswordHashAsync(candidate);
  if (candidateHash.length !== expectedHash.length) {
    return false;
  }
  return crypto.timingSafeEqual(candidateHash, expectedHash);
}

function signPayload(payloadB64: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

export function issueMembersToken(nowMs = Date.now()): { token: string; claims: MembersSessionClaims } | null {
  const cfg = resolveSessionConfig();
  if (!cfg.configured || !cfg.sessionSecret) {
    return null;
  }
  const claims: MembersSessionClaims = {
    sub: 'member',
    iat: nowMs,
    exp: nowMs + SESSION_TTL_MS,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sig = signPayload(payloadB64, cfg.sessionSecret);
  return {
    token: `${payloadB64}.${sig}`,
    claims,
  };
}

export function verifyMembersToken(token: string | null | undefined, nowMs = Date.now()): MembersSessionClaims | null {
  if (typeof token !== 'string' || token.length < 16 || token.length > 2048) {
    return null;
  }
  const cfg = resolveSessionConfig();
  if (!cfg.configured || !cfg.sessionSecret) {
    return null;
  }
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) return null;
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64 || sigB64.includes('.')) return null;

  const expectedSig = signPayload(payloadB64, cfg.sessionSecret);
  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Partial<MembersSessionClaims>;
    if (
      parsed.sub !== 'member' ||
      typeof parsed.iat !== 'number' ||
      typeof parsed.exp !== 'number' ||
      typeof parsed.jti !== 'string'
    ) {
      return null;
    }
    if (parsed.exp <= nowMs) return null;
    if (revokedJtis.has(parsed.jti)) return null;
    return parsed as MembersSessionClaims;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const out: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key && val) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

export function extractMembersToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    return cookies[SESSION_COOKIE_NAME];
  }
  return null;
}

function setSessionCookie(res: Response, token: string, req: Request): void {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const isHttps = req.secure || forwardedProto === 'https';
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res: Response, req: Request): void {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const isHttps = req.secure || forwardedProto === 'https';
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function requireMembersAuth(req: AuthenticatedMembersRequest, res: Response, next: NextFunction): void {
  const cfg = resolveSessionConfig();
  if (cfg.isProduction && !cfg.configured) {
    res.status(503).json({
      ok: false,
      error: 'Members authentication is unconfigured in production.',
    });
    return;
  }
  const token = extractMembersToken(req);
  const claims = verifyMembersToken(token);
  if (!claims) {
    res.status(401).json({
      ok: false,
      error: 'Unauthorized: valid members session required.',
    });
    return;
  }
  req.membersSession = claims;
  if (token) req.membersToken = token;
  next();
}

export async function handleMembersLogin(req: Request, res: Response): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = resolveSessionConfig();
  if (cfg.isProduction && !cfg.configured) {
    res.status(503).json({
      ok: false,
      error: 'Members authentication is disabled until DVK_MEMBERS_PASSWORD and DVK_MEMBERS_SESSION_SECRET are configured.',
    });
    return;
  }

  const ip = getClientIp(req);
  const rate = checkAndRecordRateLimit(ip);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    res.status(429).json({
      ok: false,
      error: `Too many authentication attempts. Retry in ${rate.retryAfterSec}s.`,
    });
    return;
  }

  if (activeScryptCount >= MAX_CONCURRENT_SCRYPT) {
    res.setHeader('Retry-After', '2');
    res.status(429).json({
      ok: false,
      error: 'Authentication verifier busy. Retry shortly.',
    });
    return;
  }

  const body = req.body as Record<string, unknown> | undefined;
  const password = typeof body?.password === 'string' ? body.password : '';

  activeScryptCount += 1;
  let valid = false;
  try {
    valid = await verifyMembersPasswordAsync(password);
  } finally {
    activeScryptCount = Math.max(0, activeScryptCount - 1);
  }

  if (!valid) {
    recordGlobalFailedAttempt();
    res.status(401).json({
      ok: false,
      error: 'Invalid credentials.',
    });
    return;
  }

  clearRateLimit(ip);
  const issued = issueMembersToken();
  if (!issued) {
    res.status(500).json({ ok: false, error: 'Failed to issue session token.' });
    return;
  }

  setSessionCookie(res, issued.token, req);
  res.json({
    ok: true,
    authenticated: true,
    expiresAt: issued.claims.exp,
    token: issued.token,
  });
}

export function handleMembersLogout(req: Request, res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  const token = extractMembersToken(req);
  const claims = verifyMembersToken(token);
  if (claims) {
    revokeJti(claims.jti, claims.exp);
  }
  clearSessionCookie(res, req);
  res.json({ ok: true, authenticated: false });
}

export interface AuthenticatedUserSummary {
  id: string;
  email: string;
  subscriptionStatus: SubscriptionStatus;
  sharpCredits: number;
  apexCredits: number;
  hasClaimedWelcomePick: boolean;
  lifetimeAllAccess?: boolean;
  allAccessCoupon?: string | null;
  allAccessGrantedAt?: string | null;
  createdAt?: string | null;
  currentPeriodEnd?: string | null;
  stripeCustomerId?: string | null;
}

export interface RequestAuthContext {
  authenticated: boolean;
  operatorBypass: boolean;
  user: AuthenticatedUserSummary | null;
  unlockedReleaseIds: Set<string>;
  unlockedReleaseTiers: Map<string, ReleaseTier>;
  recentTransactions: CreditTransactionRecord[];
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  return null;
}

export async function resolveRequestAuthContext(req: Request): Promise<RequestAuthContext> {
  const cookieTokens = parseCookies(req.headers.cookie);
  const bearer = extractBearerToken(req);
  const legacyCookie = cookieTokens[SESSION_COOKIE_NAME] || null;

  // 1. Check DVK_MEMBERS_PASSWORD operator bypass (Bearer or HttpOnly cookie)
  const legacyClaims = verifyMembersToken(bearer) || verifyMembersToken(legacyCookie);
  if (legacyClaims) {
    return {
      authenticated: true,
      operatorBypass: true,
      user: {
        id: 'operator',
        email: 'operator@dvkbets.local',
        subscriptionStatus: 'active',
        sharpCredits: 999,
        apexCredits: 999,
        hasClaimedWelcomePick: false,
      },
      unlockedReleaseIds: new Set<string>(),
      unlockedReleaseTiers: new Map<string, ReleaseTier>(),
      recentTransactions: [],
    };
  }

  // 2. Verify Supabase JWT from Authorization: Bearer <token> or HttpOnly synced cookie
  const supaJwt = bearer || cookieTokens['dvk_supabase_jwt'] || null;
  if (supaJwt) {
    const supaUser = await verifySupabaseJwt(supaJwt);
    if (supaUser) {
      let wallet = await getUserWallet(supaUser.id, supaUser.email);
      let lifetimeAllAccess = Boolean(
        wallet?.profile?.lifetime_all_access || supaUser.appMetadataLifetimeAllAccess,
      );
      let allAccessCoupon =
        wallet?.profile?.all_access_coupon ?? supaUser.allAccessCoupon ?? null;
      let allAccessGrantedAt =
        wallet?.profile?.all_access_granted_at ?? supaUser.allAccessGrantedAt ?? null;

      // Finalize signup_coupon_code automatically on first verified session (e.g. after email confirmation)
      if (!lifetimeAllAccess && supaUser.signupCouponCode === FIRST_TIME_COUPON_CODE) {
        const autoRedeem = await redeemLifetimeCoupon({
          userId: supaUser.id,
          email: supaUser.email,
          couponCode: FIRST_TIME_COUPON_CODE,
          userCreatedAt: supaUser.createdAt,
        });
        if (autoRedeem.redeemed) {
          lifetimeAllAccess = true;
          allAccessCoupon = autoRedeem.coupon || FIRST_TIME_COUPON_CODE;
          allAccessGrantedAt = autoRedeem.grantedAt ?? null;
          wallet = await getUserWallet(supaUser.id, supaUser.email);
        }
      }

      if (wallet) {
        const outTiers = new Map<string, ReleaseTier>();
        for (const [rid, tier] of Object.entries(wallet.unlockedReleaseTiers || {})) {
          outTiers.set(rid, tier);
        }
        return {
          authenticated: true,
          operatorBypass: false,
          user: {
            id: wallet.profile.id,
            email: wallet.profile.email,
            subscriptionStatus: lifetimeAllAccess
              ? 'active'
              : wallet.profile.subscription_status,
            sharpCredits: wallet.profile.sharp_credits,
            apexCredits: wallet.profile.apex_credits,
            hasClaimedWelcomePick: wallet.profile.has_claimed_welcome_pick,
            lifetimeAllAccess,
            allAccessCoupon,
            allAccessGrantedAt,
            createdAt: supaUser.createdAt ?? wallet.profile.created_at,
            currentPeriodEnd: wallet.profile.current_period_end,
            stripeCustomerId: wallet.profile.stripe_customer_id,
          },
          unlockedReleaseIds: new Set(wallet.unlockedReleaseIds),
          unlockedReleaseTiers: outTiers,
          recentTransactions: wallet.recentTransactions,
        };
      }
      return {
        authenticated: true,
        operatorBypass: false,
        user: {
          id: supaUser.id,
          email: supaUser.email,
          subscriptionStatus: lifetimeAllAccess ? 'active' : 'none',
          sharpCredits: 0,
          apexCredits: 0,
          hasClaimedWelcomePick: false,
          lifetimeAllAccess,
          allAccessCoupon,
          allAccessGrantedAt,
          createdAt: supaUser.createdAt ?? null,
        },
        unlockedReleaseIds: new Set<string>(),
        unlockedReleaseTiers: new Map<string, ReleaseTier>(),
        recentTransactions: [],
      };
    }
  }

  return {
    authenticated: false,
    operatorBypass: false,
    user: null,
    unlockedReleaseIds: new Set<string>(),
    unlockedReleaseTiers: new Map<string, ReleaseTier>(),
    recentTransactions: [],
  };
}

export async function handleMembersSession(req: Request, res: Response): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  const cfg = resolveSessionConfig();
  const token = extractMembersToken(req);
  const claims = verifyMembersToken(token);

  if (claims) {
    res.json({
      ok: true,
      authenticated: true,
      operatorBypass: true,
      expiresAt: claims.exp,
      usingDevFallback: cfg.usingDevFallback,
      user: {
        id: 'operator',
        email: 'operator@dvkbets.local',
        subscriptionStatus: 'active',
        sharpCredits: 999,
        apexCredits: 999,
        hasClaimedWelcomePick: false,
      },
    });
    return;
  }

  const bearer = extractBearerToken(req);
  if (bearer) {
    const ctx = await resolveRequestAuthContext(req);
    if (ctx.authenticated && ctx.user) {
      res.json({
        ok: true,
        authenticated: true,
        operatorBypass: ctx.operatorBypass,
        usingDevFallback: cfg.usingDevFallback,
        user: {
          id: ctx.user.id,
          email: ctx.user.email,
          subscriptionStatus: ctx.user.subscriptionStatus,
          sharpCredits: ctx.user.sharpCredits,
          apexCredits: ctx.user.apexCredits,
          hasClaimedWelcomePick: ctx.user.hasClaimedWelcomePick,
          lifetimeAllAccess: Boolean(ctx.user.lifetimeAllAccess),
          allAccessCoupon: ctx.user.allAccessCoupon ?? null,
          allAccessGrantedAt: ctx.user.allAccessGrantedAt ?? null,
        },
      });
      return;
    }
  }

  if (cfg.isProduction && !cfg.configured) {
    res.status(503).json({
      ok: false,
      authenticated: false,
      user: null,
      error: 'Members authentication is unconfigured in production.',
    });
    return;
  }

  res.json({
    ok: true,
    authenticated: false,
    usingDevFallback: cfg.usingDevFallback,
    user: null,
  });
}
