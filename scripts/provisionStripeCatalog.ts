/**
 * Idempotent Stripe Catalog & Portal Provisioner for DVKBets
 *
 * Usage:
 *   STRIPE_SECRET_KEY=sk_test_... npx tsx scripts/provisionStripeCatalog.ts
 *   STRIPE_SECRET_KEY=sk_test_... npx tsx scripts/provisionStripeCatalog.ts --write-env
 *   STRIPE_SECRET_KEY=sk_live_... npx tsx scripts/provisionStripeCatalog.ts
 */

import fs from 'node:fs';
import path from 'node:path';
import Stripe from 'stripe';

interface CatalogItemSpec {
  planKey: 'clubhouse_weekly' | 'sharp_1' | 'sharp_3' | 'apex_1' | 'apex_3';
  envVar:
    | 'STRIPE_PRICE_CLUBHOUSE_WEEKLY'
    | 'STRIPE_PRICE_SHARP_1'
    | 'STRIPE_PRICE_SHARP_3'
    | 'STRIPE_PRICE_APEX_1'
    | 'STRIPE_PRICE_APEX_3';
  lookupKey: string;
  productName: string;
  productDescription: string;
  unitAmountCents: number;
  tier: 'clubhouse' | 'sharp' | 'apex';
  creditDelta: number;
  recurringInterval?: 'week';
}

const COMPLIANCE_NOTE =
  'Informational analytics only (not a sportsbook or financial advice).';

const CATALOG_SPECS: readonly CatalogItemSpec[] = [
  {
    planKey: 'clubhouse_weekly',
    envVar: 'STRIPE_PRICE_CLUBHOUSE_WEEKLY',
    lookupKey: 'dvkbets_clubhouse_weekly_v1',
    productName: 'DVKbets Clubhouse Weekly Pass',
    productDescription: `Recurring weekly access to sub-80 DVK Conviction Index market intelligence releases. ${COMPLIANCE_NOTE}`,
    unitAmountCents: 500,
    tier: 'clubhouse',
    creditDelta: 0,
    recurringInterval: 'week',
  },
  {
    planKey: 'sharp_1',
    envVar: 'STRIPE_PRICE_SHARP_1',
    lookupKey: 'dvkbets_sharp_1_credit_v1',
    productName: 'DVKbets Sharp Research Credit (1-Pack)',
    productDescription: `1 Sharp Research Credit unlocking a full source-verified Intelligence Report (80–89 DVK Conviction Index). ${COMPLIANCE_NOTE}`,
    unitAmountCents: 5000,
    tier: 'sharp',
    creditDelta: 1,
  },
  {
    planKey: 'sharp_3',
    envVar: 'STRIPE_PRICE_SHARP_3',
    lookupKey: 'dvkbets_sharp_3_credits_v1',
    productName: 'DVKbets Sharp Research Credits (3-Pack)',
    productDescription: `3 Sharp Research Credits unlocking full source-verified Intelligence Reports (80–89 DVK Conviction Index). ${COMPLIANCE_NOTE}`,
    unitAmountCents: 12500,
    tier: 'sharp',
    creditDelta: 3,
  },
  {
    planKey: 'apex_1',
    envVar: 'STRIPE_PRICE_APEX_1',
    lookupKey: 'dvkbets_apex_1_credit_v1',
    productName: 'DVKbets Apex Research Credit (1-Pack)',
    productDescription: `1 Apex Research Credit unlocking a top-tier source-verified Intelligence Report (90–100 DVK Conviction Index). ${COMPLIANCE_NOTE}`,
    unitAmountCents: 9900,
    tier: 'apex',
    creditDelta: 1,
  },
  {
    planKey: 'apex_3',
    envVar: 'STRIPE_PRICE_APEX_3',
    lookupKey: 'dvkbets_apex_3_credits_v1',
    productName: 'DVKbets Apex Research Credits (3-Pack)',
    productDescription: `3 Apex Research Credits unlocking top-tier source-verified Intelligence Reports (90–100 DVK Conviction Index). ${COMPLIANCE_NOTE}`,
    unitAmountCents: 24900,
    tier: 'apex',
    creditDelta: 3,
  },
];

function loadDotEnvFallback(): void {
  if ((process.env.STRIPE_SECRET_KEY || '').trim()) return;
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;

  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line
      .slice(eqIdx + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
    if (!(process.env[key] || '').trim()) {
      process.env[key] = val;
    }
  }
}

function priceMatchesSpec(price: Stripe.Price, spec: CatalogItemSpec): boolean {
  if (!price.active || price.currency !== 'usd') return false;
  if (price.unit_amount !== spec.unitAmountCents) return false;

  if (spec.recurringInterval) {
    return (
      price.type === 'recurring' &&
      price.recurring?.interval === spec.recurringInterval &&
      price.recurring?.interval_count === 1
    );
  }
  return price.type === 'one_time';
}

async function ensureProduct(
  stripe: Stripe,
  existingProducts: Stripe.Product[],
  spec: CatalogItemSpec,
): Promise<Stripe.Product> {
  const matched = existingProducts.find(
    (p) => p.active && p.metadata?.dvk_plan_key === spec.planKey,
  );
  if (matched) return matched;

  const created = await stripe.products.create({
    name: spec.productName,
    description: spec.productDescription,
    metadata: {
      dvk_plan_key: spec.planKey,
      credit_tier: spec.tier,
      credit_delta: String(spec.creditDelta),
    },
  });
  existingProducts.push(created);
  return created;
}

async function ensurePrice(
  stripe: Stripe,
  existingProducts: Stripe.Product[],
  spec: CatalogItemSpec,
): Promise<{ priceId: string; status: 'reused' | 'created' }> {
  const byLookup = await stripe.prices.list({
    lookup_keys: [spec.lookupKey],
    active: true,
    expand: ['data.product'],
    limit: 1,
  });

  const candidate = byLookup.data[0];
  const candidateProductActive =
    candidate &&
    typeof candidate.product === 'object' &&
    candidate.product !== null &&
    !('deleted' in candidate.product && candidate.product.deleted) &&
    candidate.product.active;

  if (candidate && candidateProductActive && priceMatchesSpec(candidate, spec)) {
    return { priceId: candidate.id, status: 'reused' };
  }

  const product = await ensureProduct(stripe, existingProducts, spec);

  const createParams: Stripe.PriceCreateParams = {
    product: product.id,
    currency: 'usd',
    unit_amount: spec.unitAmountCents,
    lookup_key: spec.lookupKey,
    transfer_lookup_key: true,
    nickname: spec.productName,
    metadata: {
      dvk_plan_key: spec.planKey,
      credit_tier: spec.tier,
      credit_delta: String(spec.creditDelta),
    },
  };

  if (spec.recurringInterval) {
    createParams.recurring = {
      interval: spec.recurringInterval,
      interval_count: 1,
    };
  }

  const created = await stripe.prices.create(createParams);
  return { priceId: created.id, status: 'created' };
}

async function ensureCustomerPortalActive(stripe: Stripe): Promise<void> {
  try {
    const existing = await stripe.billingPortal.configurations.list({
      active: true,
      limit: 1,
    });
    if (existing.data.length > 0) {
      console.log('✓ Customer Portal configuration already active');
      return;
    }

    await stripe.billingPortal.configurations.create({
      business_profile: {
        headline: 'DVKbets — Manage Clubhouse Subscription & Billing',
      },
      features: {
        payment_method_update: { enabled: true },
        invoice_history: { enabled: true },
        subscription_cancel: {
          enabled: true,
          mode: 'at_period_end',
        },
      },
    });
    console.log('✓ Activated default Stripe Customer Portal configuration');
  } catch (err) {
    console.warn(
      '! Skipped automatic Customer Portal setup (activate manually under Settings -> Billing -> Customer portal):',
      err instanceof Error ? err.message : err,
    );
  }
}

function upsertEnvFile(envMap: Record<string, string>): void {
  const envPath = path.resolve(process.cwd(), '.env');
  let content = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';

  for (const [key, value] of Object.entries(envMap)) {
    const regex = new RegExp(`^${key}=.*$`, 'm');
    if (regex.test(content)) {
      content = content.replace(regex, `${key}=${value}`);
    } else {
      content = `${content.replace(/\s*$/, '')}\n${key}=${value}\n`;
    }
  }

  const normalized = `${content.trimStart().replace(/\s*$/, '')}\n`;
  fs.writeFileSync(envPath, normalized, 'utf8');
  console.log(`\n✓ Updated ${envPath} with provisioned Stripe Price IDs.`);
}

async function main(): Promise<void> {
  loadDotEnvFallback();

  const secretKey = (process.env.STRIPE_SECRET_KEY || '').trim();
  if (
    (!secretKey.startsWith('sk_') && !secretKey.startsWith('rk_')) ||
    secretKey.includes('...')
  ) {
    console.error(
      'Error: Missing or invalid STRIPE_SECRET_KEY. Pass a real Stripe secret key (e.g. STRIPE_SECRET_KEY=sk_test_... or set it in .env).',
    );
    process.exit(1);
  }

  const isLive = secretKey.includes('_live_');
  const writeEnv = process.argv.includes('--write-env');
  const stripe = new Stripe(secretKey);

  console.log(
    `\n=== DVKBets Stripe Catalog Provisioner [${isLive ? 'LIVE MODE' : 'TEST MODE'}] ===\n`,
  );

  const existingProducts: Stripe.Product[] = [];
  for await (const product of stripe.products.list({ active: true, limit: 100 })) {
    existingProducts.push(product);
  }
  const resolvedEnv: Record<string, string> = {};

  for (const spec of CATALOG_SPECS) {
    const { priceId, status } = await ensurePrice(stripe, existingProducts, spec);
    resolvedEnv[spec.envVar] = priceId;
    const dollars = (spec.unitAmountCents / 100).toFixed(2);
    const cadence = spec.recurringInterval ? `/${spec.recurringInterval}` : ' one-time';
    console.log(
      `✓ [${status.toUpperCase().padEnd(7)}] ${spec.envVar}=${priceId} ($${dollars}${cadence})`,
    );
  }

  await ensureCustomerPortalActive(stripe);

  console.log('\n--- Copy-Paste .env Block ---');
  for (const spec of CATALOG_SPECS) {
    console.log(`${spec.envVar}=${resolvedEnv[spec.envVar]}`);
  }
  console.log('-----------------------------\n');

  if (writeEnv) {
    upsertEnvFile(resolvedEnv);
  }
}

main().catch((err) => {
  console.error(
    'Stripe catalog provisioning failed:',
    err instanceof Error ? err.message : err,
  );
  process.exit(1);
});