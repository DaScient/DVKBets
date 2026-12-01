import type { Express, Request, Response } from 'express';
import Stripe from 'stripe';
import { z } from 'zod';
import { deriveSafeOrigin } from './betsWorkerBridge.ts';
import {
  applyStripeCreditPurchase,
  claimStripeWebhookEvent,
  findUserIdByStripeCustomerId,
  getUserWallet,
  grantWelcomeSharpCredit,
  releaseStripeWebhookEvent,
  setProfileStripeCustomerId,
  unlockReleaseAtomic,
  updateClubhouseSubscription,
  type SubscriptionStatus,
} from './billingStore.ts';
import {
  getRequiredTier,
  resolveServerReleaseConviction,
} from './entitlements.ts';
import {
  extractBearerToken,
  resolveRequestAuthContext,
} from './membersAuth.ts';
import { verifySupabaseJwt } from './supabaseAdmin.ts';

let cachedStripe: Stripe | null = null;
let cachedStripeKey = '';

function getStripeClient(): Stripe | null {
  const secretKey = (process.env.STRIPE_SECRET_KEY || '').trim();
  if (!secretKey) return null;
  if (!cachedStripe || cachedStripeKey !== secretKey) {
    cachedStripe = new Stripe(secretKey);
    cachedStripeKey = secretKey;
  }
  return cachedStripe;
}

export type PlanKey =
  | 'clubhouse_weekly'
  | 'sharp_1'
  | 'sharp_3'
  | 'apex_1'
  | 'apex_3';

interface PlanDefinition {
  key: PlanKey;
  mode: 'subscription' | 'payment';
  priceEnvVar: string;
  tier: 'clubhouse' | 'sharp' | 'apex';
  creditDelta: number;
  label: string;
}

const PLAN_CATALOG: Record<PlanKey, PlanDefinition> = {
  clubhouse_weekly: {
    key: 'clubhouse_weekly',
    mode: 'subscription',
    priceEnvVar: 'STRIPE_PRICE_CLUBHOUSE_WEEKLY',
    tier: 'clubhouse',
    creditDelta: 0,
    label: 'Clubhouse Weekly Pass ($5/wk)',
  },
  sharp_1: {
    key: 'sharp_1',
    mode: 'payment',
    priceEnvVar: 'STRIPE_PRICE_SHARP_1',
    tier: 'sharp',
    creditDelta: 1,
    label: 'Sharp Tier — 1 Research Credit ($50)',
  },
  sharp_3: {
    key: 'sharp_3',
    mode: 'payment',
    priceEnvVar: 'STRIPE_PRICE_SHARP_3',
    tier: 'sharp',
    creditDelta: 3,
    label: 'Sharp Tier — 3 Research Credits ($125)',
  },
  apex_1: {
    key: 'apex_1',
    mode: 'payment',
    priceEnvVar: 'STRIPE_PRICE_APEX_1',
    tier: 'apex',
    creditDelta: 1,
    label: 'Apex Tier — 1 Research Credit ($99)',
  },
  apex_3: {
    key: 'apex_3',
    mode: 'payment',
    priceEnvVar: 'STRIPE_PRICE_APEX_3',
    tier: 'apex',
    creditDelta: 3,
    label: 'Apex Tier — 3 Research Credits ($249)',
  },
};

const CreateCheckoutSchema = z.object({
  planKey: z.enum([
    'clubhouse_weekly',
    'sharp_1',
    'sharp_3',
    'apex_1',
    'apex_3',
  ]),
});

const UnlockReleaseSchema = z.object({
  convictionIndex: z.number().int().min(0).max(100).optional(),
});

function mapStripeSubscriptionStatus(
  status: Stripe.Subscription.Status | string | undefined,
): SubscriptionStatus {
  if (status === 'active' || status === 'trialing') return 'active';
  if (status === 'past_due' || status === 'unpaid') return 'past_due';
  if (status === 'canceled' || status === 'incomplete_expired') return 'canceled';
  return 'none';
}

function extractSubscriptionPeriodEndIso(sub: Stripe.Subscription): string | null {
  const rawEnd =
    (sub as unknown as { current_period_end?: number }).current_period_end ??
    sub.items?.data?.[0]?.current_period_end;
  return typeof rawEnd === 'number' && Number.isFinite(rawEnd)
    ? new Date(rawEnd * 1000).toISOString()
    : null;
}

function resolveLockedPortalReturnUrl(req: Request, requestedUrl: unknown): string {
  const configuredAppUrl = (process.env.APP_URL || '').trim();
  let fallbackUrl = deriveSafeOrigin(req);
  if (configuredAppUrl) {
    try {
      const parsedConfigured = new URL(configuredAppUrl);
      if (parsedConfigured.protocol === 'http:' || parsedConfigured.protocol === 'https:') {
        fallbackUrl = parsedConfigured.toString();
      }
    } catch {
      // Ignore malformed APP_URL and fall back to verified request origin
    }
  }

  let allowedOrigin: string;
  try {
    allowedOrigin = new URL(fallbackUrl).origin;
  } catch {
    return 'http://localhost:3000';
  }

  if (typeof requestedUrl === 'string' && requestedUrl.trim()) {
    try {
      const candidate = new URL(requestedUrl.trim());
      if (
        (candidate.protocol === 'http:' || candidate.protocol === 'https:') &&
        candidate.origin === allowedOrigin
      ) {
        return candidate.toString();
      }
    } catch {
      // Ignore malformed returnUrl
    }
  }

  return fallbackUrl;
}

function extractCardFingerprintFromPaymentMethod(
  pm: string | Stripe.PaymentMethod | null | undefined,
): string | null {
  if (!pm || typeof pm === 'string') return null;
  if (pm.type === 'card' && pm.card?.fingerprint) {
    return pm.card.fingerprint;
  }
  return null;
}

async function resolveCardFingerprintFromCheckoutSession(
  stripe: Stripe,
  session: Stripe.Checkout.Session,
): Promise<string | null> {
  try {
    if (session.payment_intent) {
      const piId =
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : session.payment_intent.id;
      const pi = await stripe.paymentIntents.retrieve(piId, {
        expand: ['payment_method', 'latest_charge'],
      });
      const fromPm = extractCardFingerprintFromPaymentMethod(pi.payment_method);
      if (fromPm) return fromPm;
      const charge =
        pi.latest_charge && typeof pi.latest_charge !== 'string'
          ? pi.latest_charge
          : null;
      const chargeFp = charge?.payment_method_details?.card?.fingerprint;
      if (chargeFp) return chargeFp;
    }

    if (session.subscription) {
      const subId =
        typeof session.subscription === 'string'
          ? session.subscription
          : session.subscription.id;
      const sub = await stripe.subscriptions.retrieve(subId, {
        expand: ['default_payment_method', 'latest_invoice.payment_intent.payment_method'],
      });
      const subPmFp = extractCardFingerprintFromPaymentMethod(
        sub.default_payment_method,
      );
      if (subPmFp) return subPmFp;

      const latestInv =
        sub.latest_invoice && typeof sub.latest_invoice !== 'string'
          ? (sub.latest_invoice as unknown as {
              payment_intent?: string | Stripe.PaymentIntent | null;
            })
          : null;
      if (latestInv?.payment_intent) {
        const invPi =
          typeof latestInv.payment_intent === 'string'
            ? await stripe.paymentIntents.retrieve(latestInv.payment_intent, {
                expand: ['payment_method'],
              })
            : latestInv.payment_intent;
        const invFp = extractCardFingerprintFromPaymentMethod(invPi.payment_method);
        if (invFp) return invFp;
      }
    }

    const customerId =
      typeof session.customer === 'string'
        ? session.customer
        : session.customer?.id;
    if (customerId) {
      const pms = await stripe.paymentMethods.list({
        customer: customerId,
        type: 'card',
        limit: 3,
      });
      const firstFp = pms.data.find((m) => m.card?.fingerprint)?.card?.fingerprint;
      if (firstFp) return firstFp;
    }
  } catch (err) {
    console.warn(
      '[billingRoutes] Unable to inspect Stripe card.fingerprint:',
      err instanceof Error ? err.message : err,
    );
  }
  return null;
}

async function resolveCardFingerprintFromInvoice(
  stripe: Stripe,
  invoice: Stripe.Invoice,
): Promise<string | null> {
  try {
    const invAny = invoice as unknown as {
      payment_intent?: string | Stripe.PaymentIntent | null;
      charge?: string | Stripe.Charge | null;
      customer?: string | { id: string } | null;
    };

    if (invAny.payment_intent) {
      const piId =
        typeof invAny.payment_intent === 'string'
          ? invAny.payment_intent
          : invAny.payment_intent.id;
      const pi = await stripe.paymentIntents.retrieve(piId, {
        expand: ['payment_method', 'latest_charge'],
      });
      const fp = extractCardFingerprintFromPaymentMethod(pi.payment_method);
      if (fp) return fp;
      const charge =
        pi.latest_charge && typeof pi.latest_charge !== 'string'
          ? pi.latest_charge
          : null;
      if (charge?.payment_method_details?.card?.fingerprint) {
        return charge.payment_method_details.card.fingerprint;
      }
    }

    if (invAny.charge) {
      const chargeId =
        typeof invAny.charge === 'string' ? invAny.charge : invAny.charge.id;
      const charge = await stripe.charges.retrieve(chargeId);
      if (charge.payment_method_details?.card?.fingerprint) {
        return charge.payment_method_details.card.fingerprint;
      }
    }

    const customerId =
      typeof invAny.customer === 'string'
        ? invAny.customer
        : invAny.customer?.id;
    if (customerId) {
      const pms = await stripe.paymentMethods.list({
        customer: customerId,
        type: 'card',
        limit: 3,
      });
      const firstFp = pms.data.find((m) => m.card?.fingerprint)?.card?.fingerprint;
      if (firstFp) return firstFp;
    }
  } catch (err) {
    console.warn(
      '[billingRoutes] Failed invoice card.fingerprint lookup:',
      err instanceof Error ? err.message : err,
    );
  }
  return null;
}

async function fulfillCheckoutSession(
  stripe: Stripe,
  session: Stripe.Checkout.Session,
  eventId: string,
): Promise<{ welcomeBonusGranted: boolean }> {
  let welcomeBonusGranted = false;
  const metaUserId = session.metadata?.supabase_user_id?.trim() || null;
  const customerId =
    typeof session.customer === 'string'
      ? session.customer
      : session.customer?.id || null;
  const userId =
    metaUserId ||
    (customerId ? await findUserIdByStripeCustomerId(customerId) : null);

  if (!userId) {
    console.warn('[billingRoutes] Checkout session missing userId:', session.id);
    return { welcomeBonusGranted: false };
  }

  const planKeyRaw = session.metadata?.plan_key as PlanKey | undefined;
  const plan = planKeyRaw && PLAN_CATALOG[planKeyRaw] ? PLAN_CATALOG[planKeyRaw] : null;

  if (session.mode === 'subscription' || plan?.key === 'clubhouse_weekly') {
    const subId =
      typeof session.subscription === 'string'
        ? session.subscription
        : session.subscription?.id || null;
    let periodEndIso: string | null = null;
    if (subId) {
      try {
        const sub = await stripe.subscriptions.retrieve(subId);
        periodEndIso = extractSubscriptionPeriodEndIso(sub);
      } catch {
        // Ignore period end lookup errors
      }
    }

    await updateClubhouseSubscription({
      userId,
      stripeCustomerId: customerId,
      subscriptionId: subId,
      status: 'active',
      currentPeriodEnd: periodEndIso,
    });

    if (session.payment_status === 'paid') {
      const fingerprint = await resolveCardFingerprintFromCheckoutSession(
        stripe,
        session,
      );
      if (fingerprint) {
        const res = await grantWelcomeSharpCredit(userId, fingerprint, eventId);
        if (res.transientError) {
          throw new Error(res.reason || 'Failed to execute grant_welcome_sharp_credit.');
        }
        welcomeBonusGranted = res.granted === true;
      }
    }
  } else if (plan && (plan.tier === 'sharp' || plan.tier === 'apex')) {
    if (session.payment_status === 'paid') {
      const purchaseRes = await applyStripeCreditPurchase(
        userId,
        plan.tier,
        plan.creditDelta,
        eventId,
      );
      if (!purchaseRes.applied || purchaseRes.transientError) {
        throw new Error(
          purchaseRes.reason || 'Failed to apply Stripe credit pack purchase.',
        );
      }
    }
  }

  return { welcomeBonusGranted };
}

export async function handleStripeWebhook(req: Request, res: Response): Promise<void> {
  const stripe = getStripeClient();
  const webhookSecret = (process.env.STRIPE_WEBHOOK_SECRET || '').trim();
  if (!stripe || !webhookSecret) {
    res.status(503).json({
      ok: false,
      error: 'Stripe webhook secret or API key is not configured.',
    });
    return;
  }

  const signature = req.headers['stripe-signature'];
  if (typeof signature !== 'string' || !signature) {
    res.status(400).json({ ok: false, error: 'Missing Stripe-Signature header.' });
    return;
  }

  let event: Stripe.Event;
  try {
    const rawBody = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
    event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: `Webhook signature verification failed: ${err instanceof Error ? err.message : 'invalid signature'}`,
    });
    return;
  }

  const claim = await claimStripeWebhookEvent(event.id);
  if (claim === 'duplicate') {
    res.json({ received: true, duplicate: true });
    return;
  }
  if (claim === 'error') {
    res.status(500).json({
      ok: false,
      error: 'Unable to record webhook idempotency claim; retry requested.',
    });
    return;
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        await fulfillCheckoutSession(stripe, session, `checkout_session:${session.id}`);
        break;
      }
      case 'invoice.paid': {
        const invoice = event.data.object as Stripe.Invoice;
        const customerId =
          typeof invoice.customer === 'string'
            ? invoice.customer
            : invoice.customer?.id || null;
        const invAny = invoice as unknown as {
          subscription?: string | { id: string } | null;
          subscription_details?: { metadata?: Record<string, string> } | null;
          amount_paid?: number;
        };
        const subId =
          typeof invAny.subscription === 'string'
            ? invAny.subscription
            : invAny.subscription?.id || null;
        const metaUserId =
          invAny.subscription_details?.metadata?.supabase_user_id?.trim() || null;
        const userId =
          metaUserId ||
          (customerId ? await findUserIdByStripeCustomerId(customerId) : null);

        if (userId && subId) {
          let periodEndIso: string | null = null;
          try {
            const sub = await stripe.subscriptions.retrieve(subId);
            periodEndIso = extractSubscriptionPeriodEndIso(sub);
          } catch {
            // Ignore period end lookup errors
          }

          await updateClubhouseSubscription({
            userId,
            stripeCustomerId: customerId,
            subscriptionId: subId,
            status: 'active',
            currentPeriodEnd: periodEndIso,
          });

          // Grant +1 sharp_credit ONLY on paid $5 Clubhouse charge with verified card.fingerprint
          if ((invAny.amount_paid ?? 0) > 0) {
            const fp = await resolveCardFingerprintFromInvoice(stripe, invoice);
            if (fp) {
              const promoRes = await grantWelcomeSharpCredit(userId, fp, event.id);
              if (promoRes.transientError) {
                throw new Error(promoRes.reason || 'Failed to apply welcome promo credit.');
              }
            }
          }
        }
        break;
      }
      case 'invoice.payment_failed': {
        const invoice = event.data.object as Stripe.Invoice;
        const customerId =
          typeof invoice.customer === 'string'
            ? invoice.customer
            : invoice.customer?.id || null;
        const invAny = invoice as unknown as {
          subscription?: string | { id: string } | null;
          subscription_details?: { metadata?: Record<string, string> } | null;
        };
        const subId =
          typeof invAny.subscription === 'string'
            ? invAny.subscription
            : invAny.subscription?.id || null;
        const metaUserId =
          invAny.subscription_details?.metadata?.supabase_user_id?.trim() || null;
        const userId =
          metaUserId ||
          (customerId ? await findUserIdByStripeCustomerId(customerId) : null);

        if (userId && subId) {
          await updateClubhouseSubscription({
            userId,
            stripeCustomerId: customerId,
            subscriptionId: subId,
            status: 'past_due',
          });
        }
        break;
      }
      case 'customer.subscription.updated': {
        const sub = event.data.object as Stripe.Subscription;
        const customerId =
          typeof sub.customer === 'string' ? sub.customer : sub.customer?.id || null;
        const userId =
          sub.metadata?.supabase_user_id?.trim() ||
          (customerId ? await findUserIdByStripeCustomerId(customerId) : null);
        if (userId) {
          await updateClubhouseSubscription({
            userId,
            stripeCustomerId: customerId,
            subscriptionId: sub.id,
            status: mapStripeSubscriptionStatus(sub.status),
            currentPeriodEnd: extractSubscriptionPeriodEndIso(sub),
          });
        }
        break;
      }
      case 'customer.subscription.deleted': {
        const sub = event.data.object as Stripe.Subscription;
        const customerId =
          typeof sub.customer === 'string' ? sub.customer : sub.customer?.id || null;
        const userId =
          sub.metadata?.supabase_user_id?.trim() ||
          (customerId ? await findUserIdByStripeCustomerId(customerId) : null);
        if (userId) {
          await updateClubhouseSubscription({
            userId,
            stripeCustomerId: customerId,
            subscriptionId: sub.id,
            status: 'canceled',
          });
        }
        break;
      }
      default:
        break;
    }

    res.json({ received: true });
  } catch (err) {
    await releaseStripeWebhookEvent(event.id);
    console.error('[billingRoutes] Webhook processing error:', err);
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Webhook handler failed.',
    });
  }
}

export interface PublicBillingConfig {
  supabaseUrl: string;
  supabasePublishableKey: string;
  stripePublishableKey: string;
}

export function resolvePublicBillingConfig(): PublicBillingConfig {
  return {
    supabaseUrl: (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim(),
    supabasePublishableKey: (
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      process.env.VITE_SUPABASE_ANON_KEY ||
      process.env.SUPABASE_ANON_KEY ||
      ''
    ).trim(),
    stripePublishableKey: (
      process.env.VITE_STRIPE_PUBLISHABLE_KEY ||
      process.env.STRIPE_PUBLISHABLE_KEY ||
      ''
    ).trim(),
  };
}

export function registerBillingRoutes(app: Express): void {
  app.get('/api/billing/public-config', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      ...resolvePublicBillingConfig(),
    });
  });

  // Sync verified Supabase JWT into HttpOnly SameSite=Strict cookie so desk GET routes stay statelessly authenticated
  app.post('/api/billing/auth-sync', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const token = extractBearerToken(req);
      if (!token) {
        res.status(401).json({ ok: false, error: 'Missing Bearer token.' });
        return;
      }
      const user = await verifySupabaseJwt(token);
      if (!user) {
        res.status(401).json({ ok: false, error: 'Invalid Supabase session token.' });
        return;
      }
      const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
      const isHttps = req.secure || forwardedProto === 'https';
      const parts = [
        `dvk_supabase_jwt=${encodeURIComponent(token)}`,
        'Path=/',
        'HttpOnly',
        'SameSite=Lax',
        'Max-Age=3600',
      ];
      if (isHttps) parts.push('Secure');
      res.setHeader('Set-Cookie', parts.join('; '));
      res.json({ ok: true, userId: user.id });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Auth sync failed.',
      });
    }
  });

  app.delete('/api/billing/auth-sync', (req, res) => {
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
    const isHttps = req.secure || forwardedProto === 'https';
    const parts = [
      'dvk_supabase_jwt=',
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=0',
    ];
    if (isHttps) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
    res.json({ ok: true });
  });

  app.get('/api/billing/wallet', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const ctx = await resolveRequestAuthContext(req);
      res.json({
        ok: true,
        authenticated: ctx.authenticated,
        operatorBypass: ctx.operatorBypass,
        publicConfig: resolvePublicBillingConfig(),
        user: ctx.user
          ? {
              id: ctx.user.id,
              email: ctx.user.email,
              subscriptionStatus: ctx.user.subscriptionStatus,
              sharpCredits: ctx.user.sharpCredits,
              apexCredits: ctx.user.apexCredits,
              hasClaimedWelcomePick: ctx.user.hasClaimedWelcomePick,
              currentPeriodEnd: ctx.user.currentPeriodEnd ?? null,
            }
          : null,
        unlockedReleaseIds: Array.from(ctx.unlockedReleaseIds),
        recentTransactions: ctx.recentTransactions,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        authenticated: false,
        publicConfig: resolvePublicBillingConfig(),
        user: null,
        error: err instanceof Error ? err.message : 'Failed to load billing wallet.',
      });
    }
  });

  app.post('/api/billing/create-checkout-session', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const ctx = await resolveRequestAuthContext(req);
      if (!ctx.authenticated || !ctx.user || ctx.operatorBypass) {
        res.status(401).json({
          ok: false,
          error: 'Sign in with a Supabase user account to start checkout.',
        });
        return;
      }

      const parsed = CreateCheckoutSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ ok: false, error: 'Invalid plan selection.' });
        return;
      }

      const stripe = getStripeClient();
      if (!stripe) {
        res.status(503).json({
          ok: false,
          error: 'Stripe checkout is not configured yet (missing STRIPE_SECRET_KEY).',
        });
        return;
      }

      const plan = PLAN_CATALOG[parsed.data.planKey];
      const priceId = (process.env[plan.priceEnvVar] || '').trim();
      if (!priceId) {
        res.status(503).json({
          ok: false,
          error: `Stripe price is not configured (${plan.priceEnvVar}).`,
        });
        return;
      }

      let customerId = ctx.user.stripeCustomerId || null;
      if (!customerId) {
        const customer = await stripe.customers.create({
          email: ctx.user.email,
          metadata: { supabase_user_id: ctx.user.id },
        });
        customerId = customer.id;
        await setProfileStripeCustomerId(ctx.user.id, customerId);
      }

      const sessionParams: Stripe.Checkout.SessionCreateParams = {
        ui_mode: 'embedded_page',
        redirect_on_completion: 'never',
        customer: customerId,
        mode: plan.mode,
        line_items: [{ price: priceId, quantity: 1 }],
        metadata: {
          supabase_user_id: ctx.user.id,
          plan_key: plan.key,
          credit_tier: plan.tier,
          credit_delta: String(plan.creditDelta),
        },
      };

      if (plan.mode === 'subscription') {
        // Restrict Clubhouse to card payments so card.fingerprint is reliably populated for anti-burner welcome bonus
        sessionParams.allowed_payment_method_types = ['card'];
        sessionParams.subscription_data = {
          metadata: {
            supabase_user_id: ctx.user.id,
            plan_key: plan.key,
          },
        };
      }

      let session: Stripe.Checkout.Session;
      try {
        session = await stripe.checkout.sessions.create(sessionParams);
      } catch (err: any) {
        if (err.code === 'resource_missing' && err.param === 'customer') {
          console.warn(`[billingRoutes] Customer ${customerId} missing in Stripe. Creating fresh customer for ${ctx.user.id}.`);
          const newCustomer = await stripe.customers.create({
            email: ctx.user.email,
            metadata: { supabase_user_id: ctx.user.id },
          });
          customerId = newCustomer.id;
          await setProfileStripeCustomerId(ctx.user.id, customerId);
          sessionParams.customer = customerId;
          session = await stripe.checkout.sessions.create(sessionParams);
        } else {
          throw err;
        }
      }
      if (!session.client_secret) {
        res.status(500).json({
          ok: false,
          error: 'Stripe failed to return an embedded checkout client_secret.',
        });
        return;
      }

      res.json({
        ok: true,
        clientSecret: session.client_secret,
        sessionId: session.id,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to create checkout session.',
      });
    }
  });

  app.get('/api/billing/session-status', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const sessionId =
        typeof req.query.session_id === 'string' ? req.query.session_id.trim() : '';
      if (!sessionId) {
        res.status(400).json({ ok: false, error: 'Missing session_id query parameter.' });
        return;
      }

      const ctx = await resolveRequestAuthContext(req);
      if (!ctx.authenticated || !ctx.user || ctx.operatorBypass) {
        res.status(401).json({ ok: false, error: 'Authentication required.' });
        return;
      }

      const stripe = getStripeClient();
      if (!stripe) {
        res.status(503).json({ ok: false, error: 'Stripe is not configured.' });
        return;
      }

      const session = await stripe.checkout.sessions.retrieve(sessionId);
      const sessionCustomer =
        typeof session.customer === 'string'
          ? session.customer
          : session.customer?.id || null;
      const ownerMatch =
        session.metadata?.supabase_user_id === ctx.user.id ||
        (ctx.user.stripeCustomerId && sessionCustomer === ctx.user.stripeCustomerId);

      if (!ownerMatch) {
        res.status(403).json({ ok: false, error: 'Checkout session belongs to another user.' });
        return;
      }

      let welcomeBonusGranted = false;
      if (session.status === 'complete' && session.payment_status === 'paid') {
        const fulfilled = await fulfillCheckoutSession(
          stripe,
          session,
          `checkout_session:${session.id}`,
        );
        welcomeBonusGranted = fulfilled.welcomeBonusGranted;
      }

      const wallet = await getUserWallet(ctx.user.id, ctx.user.email);
      res.json({
        ok: true,
        status: session.status,
        paymentStatus: session.payment_status,
        planKey: session.metadata?.plan_key || null,
        welcomeBonusGranted,
        wallet: wallet
          ? {
              id: wallet.profile.id,
              email: wallet.profile.email,
              subscriptionStatus: wallet.profile.subscription_status,
              sharpCredits: wallet.profile.sharp_credits,
              apexCredits: wallet.profile.apex_credits,
              hasClaimedWelcomePick: wallet.profile.has_claimed_welcome_pick,
              currentPeriodEnd: wallet.profile.current_period_end,
            }
          : ctx.user,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to check session status.',
      });
    }
  });

  app.post('/api/billing/create-portal-session', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const ctx = await resolveRequestAuthContext(req);
      if (!ctx.authenticated || !ctx.user || ctx.operatorBypass) {
        res.status(401).json({ ok: false, error: 'Authentication required.' });
        return;
      }

      if (!ctx.user.stripeCustomerId) {
        res.status(400).json({
          ok: false,
          error: 'No Stripe billing profile exists for this account yet.',
        });
        return;
      }

      const stripe = getStripeClient();
      if (!stripe) {
        res.status(503).json({ ok: false, error: 'Stripe is not configured.' });
        return;
      }

      const body = req.body as Record<string, unknown> | undefined;
      const returnUrl = resolveLockedPortalReturnUrl(req, body?.returnUrl);

      const portalSession = await stripe.billingPortal.sessions.create({
        customer: ctx.user.stripeCustomerId,
        return_url: returnUrl,
      });

      res.json({ ok: true, url: portalSession.url });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to create billing portal session.',
      });
    }
  });

  app.post('/api/releases/:id/unlock', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const releaseId = (req.params.id || '').trim().slice(0, 160);
      if (!releaseId) {
        res.status(400).json({ ok: false, unlocked: false, error: 'Invalid release ID.' });
        return;
      }

      const parsedBody = UnlockReleaseSchema.safeParse(req.body ?? {});
      if (!parsedBody.success) {
        res.status(400).json({
          ok: false,
          unlocked: false,
          error: 'Invalid request payload.',
        });
        return;
      }

      const ctx = await resolveRequestAuthContext(req);
      if (!ctx.authenticated || !ctx.user) {
        res.status(401).json({
          ok: false,
          unlocked: false,
          error: 'Sign in to unlock Intelligence Reports.',
        });
        return;
      }

      // Idempotent fast-path for releases this account already unlocked
      if (ctx.unlockedReleaseIds.has(releaseId)) {
        res.json({
          ok: true,
          unlocked: true,
          alreadyUnlocked: true,
          sharpCredits: ctx.user.sharpCredits,
          apexCredits: ctx.user.apexCredits,
        });
        return;
      }

      // Resolve authoritative conviction index strictly server-side; fail closed if unknown
      const resolved = await resolveServerReleaseConviction(releaseId);
      if (!resolved.found || resolved.convictionIndex === null) {
        const statusCode = resolved.transientError ? 503 : 404;
        res.status(statusCode).json({
          ok: false,
          unlocked: false,
          error: resolved.transientError
            ? 'Unable to verify release conviction tier from live feeds; please retry.'
            : 'Release not found in active intelligence feeds.',
        });
        return;
      }

      const convictionIndex = resolved.convictionIndex;
      const requiredTier = getRequiredTier(convictionIndex);

      if (ctx.operatorBypass) {
        res.json({
          ok: true,
          unlocked: true,
          alreadyUnlocked: true,
          tierUsed: requiredTier,
          sharpCredits: ctx.user.sharpCredits,
          apexCredits: ctx.user.apexCredits,
        });
        return;
      }

      const result = await unlockReleaseAtomic(
        ctx.user.id,
        releaseId,
        convictionIndex,
      );

      if (!result.unlocked) {
        const statusCode =
          result.reason === 'supabase_unconfigured' ? 503 : 402;
        res.status(statusCode).json({
          ok: false,
          unlocked: false,
          reason: result.reason,
          requiredTier: result.requiredTier || requiredTier,
          sharpCredits: result.sharpCredits ?? ctx.user.sharpCredits,
          apexCredits: result.apexCredits ?? ctx.user.apexCredits,
          error:
            result.reason === 'clubhouse_subscription_required'
              ? 'Active Clubhouse Weekly Pass required to unlock sub-80 releases.'
              : result.reason === 'insufficient_apex_credits'
                ? 'Insufficient Apex Research Credits for 90+ conviction release.'
                : result.reason === 'insufficient_sharp_credits'
                  ? 'Insufficient Sharp Research Credits for 80–89 conviction release.'
                  : 'Unable to unlock release.',
        });
        return;
      }

      res.json({
        ok: true,
        unlocked: true,
        alreadyUnlocked: Boolean(result.alreadyUnlocked),
        tierUsed: result.tierUsed || requiredTier,
        sharpCredits: result.sharpCredits ?? ctx.user.sharpCredits,
        apexCredits: result.apexCredits ?? ctx.user.apexCredits,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        unlocked: false,
        error: err instanceof Error ? err.message : 'Release unlock failed.',
      });
    }
  });
}
