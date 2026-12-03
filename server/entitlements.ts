import type { CalibratedAudit } from '../src/types/dvk.ts';
import type { EventInsightResponse } from '../src/types/insights.ts';
import type { PredictionItem } from '../src/types/prediction.ts';
import type { ValueBetsResponse } from '../src/types/sports.ts';
import { getAuditedSlate } from './dvkEngine.ts';
import { auditPredictionItem } from './dvkMath.ts';
import { fetchWorkerEventById, fetchWorkerPredictions } from './dvkWorkerClient.ts';
import type { RequestAuthContext } from './membersAuth.ts';
import { fetchProviderValueBets } from './multiTierFeeds.ts';

export type ConvictionTier = 'clubhouse' | 'sharp' | 'apex';

export interface WhyIntelligenceReport {
  headline: string;
  convictionIndex: number;
  tier: ConvictionTier;
  matchupSynthesis: string[];
  rlPolicyTrigger: string;
  provenanceChain: string[];
  catalystTags: string[];
}

export function normalizeConvictionIndex(
  rawScore?: number | null,
  fallbackAudit?: Partial<CalibratedAudit> | null,
): number {
  const candidate =
    typeof rawScore === 'number' && Number.isFinite(rawScore)
      ? rawScore
      : typeof fallbackAudit?.confidence === 'number' && Number.isFinite(fallbackAudit.confidence)
        ? fallbackAudit.confidence
        : 68;
  return Math.max(0, Math.min(100, Math.round(candidate)));
}

export function getRequiredTier(convictionIndex: number): ConvictionTier {
  const clamped = normalizeConvictionIndex(convictionIndex);
  if (clamped < 80) return 'clubhouse';
  if (clamped < 90) return 'sharp';
  return 'apex';
}

export function computeValueBetConvictionIndex(bet: {
  expectedValueIndex?: number | null;
}): number {
  const rawConviction = Math.round(68 + (bet.expectedValueIndex || 0) * 1.4);
  return normalizeConvictionIndex(rawConviction);
}

export interface ServerReleaseResolution {
  found: boolean;
  convictionIndex: number | null;
  transientError?: boolean;
}

/**
 * Resolves a release's authoritative DVK Conviction Index strictly from server-side
 * worker events, indexed caches, audited slate, and value-bets feeds.
 * Fails closed when the release cannot be verified server-side.
 */
export async function resolveServerReleaseConviction(
  releaseId: string,
): Promise<ServerReleaseResolution> {
  const cleanId = releaseId.trim();
  if (!cleanId) {
    return { found: false, convictionIndex: null, transientError: false };
  }

  let hadTransientError = false;
  const quoteTimestamp = new Date().toISOString();

  // 1. Direct event lookup (checks embedded worker /api/event/:id, eventIndex, and local fallback)
  try {
    const rawItem = await fetchWorkerEventById(cleanId);
    if (rawItem) {
      const audit = auditPredictionItem(rawItem, { quoteTimestamp });
      return {
        found: true,
        convictionIndex: normalizeConvictionIndex(rawItem.prediction?.confidence, audit),
      };
    }
  } catch {
    hadTransientError = true;
  }

  // 2. Audited slate (includes sharp benchmark enrichment) + full worker predictions feed
  try {
    const slate = await getAuditedSlate({ domain: 'all' });
    const matchedRow = slate.rows.find((row) => row.item.id === cleanId);
    if (matchedRow) {
      return {
        found: true,
        convictionIndex: normalizeConvictionIndex(
          matchedRow.item.prediction?.confidence,
          matchedRow.audit,
        ),
      };
    }
  } catch {
    hadTransientError = true;
  }

  try {
    const preds = await fetchWorkerPredictions({ domain: 'all', limit: 240 });
    const matchedItem = (preds.items || []).find((item) => item.id === cleanId);
    if (matchedItem) {
      const audit = auditPredictionItem(matchedItem, { quoteTimestamp });
      return {
        found: true,
        convictionIndex: normalizeConvictionIndex(matchedItem.prediction?.confidence, audit),
      };
    }
  } catch {
    hadTransientError = true;
  }

  // 3. Provider +EV Value Bets board (keyed by bet.eventId || bet.id)
  try {
    const valueBoard = await fetchProviderValueBets('all', { includeLive: true });
    const matchedBet = (valueBoard.valueBets || []).find(
      (bet) => bet.eventId === cleanId || bet.id === cleanId,
    );
    if (matchedBet) {
      return {
        found: true,
        convictionIndex: computeValueBetConvictionIndex(matchedBet),
      };
    }
  } catch {
    hadTransientError = true;
  }

  return {
    found: false,
    convictionIndex: null,
    transientError: hadTransientError,
  };
}

export function tierRank(tier: ConvictionTier): number {
  if (tier === 'apex') return 3;
  if (tier === 'sharp') return 2;
  return 1;
}

export function canUserAccessRelease(
  ctx: RequestAuthContext,
  releaseId: string,
  convictionIndex: number,
): boolean {
  if (ctx.operatorBypass) return true;
  if (ctx.user?.lifetimeAllAccess) return true;

  const requiredTier = getRequiredTier(convictionIndex);
  
  // 1. Check if the user has an existing unlock that is sufficient for this tier
  const existingTierUsed = ctx.unlockedReleaseTiers?.get(releaseId);
  if (existingTierUsed) {
    if (tierRank(existingTierUsed) >= tierRank(requiredTier)) {
      // If they unlocked it with a clubhouse pass, that pass MUST still be active
      if (existingTierUsed === 'clubhouse') {
        if (ctx.user?.subscriptionStatus === 'active') return true;
      } else {
        // Sharp/Apex unlocks are permanent
        return true;
      }
    }
  }

  // 2. Even if not previously unlocked in the DB, if it's a clubhouse pick and they have an active pass, allow it
  if (requiredTier === 'clubhouse' && ctx.user?.subscriptionStatus === 'active') {
    return true;
  }
  
  return false;
}

export function extractCatalystTags(
  item: PredictionItem,
  audit?: CalibratedAudit | null,
): string[] {
  const tags = new Set<string>();
  if (audit?.marketProviderLabel) tags.add(audit.marketProviderLabel);
  if (item.sharpBenchmark?.verifiedSharp) tags.add('Pinnacle Sharp Anchor');
  if (item.context?.injuries && item.context.injuries.length > 0) tags.add('Official Injury Delta');
  if (item.context?.weather && (item.context.weather.windKph || item.context.weather.precipMm)) {
    tags.add('Venue Weather');
  }
  if (item.context?.news && item.context.news.length > 0) tags.add('News Catalyst');
  if (Array.isArray(item.prediction?.signals)) {
    for (const s of item.prediction.signals.slice(0, 3)) {
      if (s?.label) tags.add(s.label);
    }
  }
  if (tags.size === 0) tags.add('Quantitative Consensus');
  return Array.from(tags).slice(0, 5);
}

export function buildTeaserHook(
  item: PredictionItem,
  convictionIndex: number,
  tier: ConvictionTier,
  tags: string[],
): string {
  const tierName = tier === 'apex' ? 'Apex' : tier === 'sharp' ? 'Sharp' : 'Clubhouse';
  const topTag = tags[0] || 'Multi-Feed Consensus';
  return `${convictionIndex} DVK Conviction Index (${tierName} Tier) · ${topTag} flagged on ${item.leagueName || item.domain.toUpperCase()} matchup.`;
}

export function buildWhyReport(
  item: PredictionItem,
  audit?: CalibratedAudit | null,
): WhyIntelligenceReport {
  const convictionIndex = normalizeConvictionIndex(item.prediction?.confidence, audit);
  const tier = getRequiredTier(convictionIndex);
  const catalystTags = extractCatalystTags(item, audit);

  const synthesis: string[] = [];
  if (Array.isArray(audit?.evidenceDrivers) && audit.evidenceDrivers.length > 0) {
    synthesis.push(...audit.evidenceDrivers.slice(0, 4));
  }
  if (Array.isArray(item.prediction?.reasoning) && item.prediction.reasoning.length > 0) {
    for (const line of item.prediction.reasoning.slice(0, 4)) {
      if (line && !synthesis.includes(line)) synthesis.push(line);
    }
  }
  if (item.context?.injuries && item.context.injuries.length > 0) {
    const firstInj = item.context.injuries[0];
    if (firstInj?.player) {
      synthesis.push(
        `Availability impact: ${firstInj.player} (${firstInj.status || 'Flagged'}${firstInj.team ? ` · ${firstInj.team}` : ''}).`,
      );
    }
  }
  if (synthesis.length === 0) {
    synthesis.push(
      `Model consensus places ${item.prediction?.pickName || 'selected side'} at ${(
        (audit?.calibratedProb ?? item.prediction?.prob ?? 0.5) * 100
      ).toFixed(1)}% calibrated probability.`,
    );
  }

  const edgePts =
    typeof audit?.calibratedEdge === 'number'
      ? (audit.calibratedEdge * 100).toFixed(1)
      : typeof item.prediction?.edge === 'number'
        ? (item.prediction.edge * 100).toFixed(1)
        : null;
  const rlPolicyTrigger = edgePts
    ? `Calibration gate ${audit?.auditedStatus || item.prediction?.verdict || 'evaluated'} with ${edgePts}pp de-vigged edge (${audit?.devigMethod || 'power'} protocol).`
    : `Calibration gate ${audit?.auditedStatus || item.prediction?.verdict || 'evaluated'} across ${catalystTags.length} verified feeds.`;

  const provenanceChain: string[] = [];
  if (audit?.marketProviderLabel) provenanceChain.push(`Market: ${audit.marketProviderLabel}`);
  if (audit?.devigMethod) provenanceChain.push(`De-vig: ${audit.devigMethod.toUpperCase()}`);
  for (const src of item.sources || []) {
    if (src?.name) provenanceChain.push(`${src.name}${src.type ? ` (${src.type})` : ''}`);
  }
  if (provenanceChain.length === 0) provenanceChain.push('DVK Quantitative Engine');

  return {
    headline: `${item.name} · ${(audit?.market || item.prediction?.market || 'market').toUpperCase()} Intelligence Report`,
    convictionIndex,
    tier,
    matchupSynthesis: synthesis.slice(0, 6),
    rlPolicyTrigger,
    provenanceChain: provenanceChain.slice(0, 6),
    catalystTags,
  };
}

function redactItemForLockedPaywall(
  item: PredictionItem,
  convictionIndex: number,
  tier: ConvictionTier,
  teaserHook: string,
  catalystTags: string[],
): PredictionItem {
  return {
    ...item,
    selected_pick: item.selected_pick
      ? {
          ...item.selected_pick,
          selection: 'LOCKED — Unlock Report',
          line_value: null,
          selection_side: undefined,
        }
      : undefined,
    markets: undefined,
    prediction: {
      ...item.prediction,
      pick: 'locked',
      pickName: 'Locked Intelligence Report',
      line: null,
      price: null,
      american: null,
      prob: 0.5,
      modelHomeProb: 0.5,
      impliedProb: null,
      edge: null,
      edgePts: null,
      projectedValue: null,
      ev: null,
      confidence: convictionIndex,
      stakeUnits: 0,
      modelMargin: undefined,
      alternatives: [],
      reasoning: [],
      signals: (item.prediction?.signals || []).map((s) => ({
        key: s.key,
        label: s.label,
        weight: s.weight,
        quality: s.quality,
        prob: null,
        agree: null,
        scope: s.scope,
        market_type: s.market_type,
        detail: 'Unlock Intelligence Report to view underlying signal direction.',
        samples: [],
      })),
    },
    audit: item.audit
      ? {
          ...item.audit,
          calibratedProb: 0.5,
          rawProb: 0.5,
          calibratedEdge: null,
          calibratedEv: null,
          calibratedStakeUnits: 0,
        }
      : null,
    convictionIndex,
    requiredTier: tier,
    locked: true,
    teaserHook,
    sourceCatalystTags: catalystTags,
    whyReport: null,
  };
}

function redactAuditForLockedPaywall(
  audit: CalibratedAudit,
  convictionIndex: number,
  tier: ConvictionTier,
): CalibratedAudit {
  return {
    ...audit,
    pickLabel: 'LOCKED — Unlock Report',
    americanOdds: null,
    decimalOdds: null,
    rawProb: 0.5,
    temperatureCalibratedProb: null,
    deviggedImpliedProb: null,
    calibratedProb: 0.5,
    rawEdge: null,
    calibratedEdge: null,
    rawEv: null,
    calibratedEv: null,
    riskAdjustedEv: null,
    confidence: convictionIndex,
    workerStakeUnits: 0,
    calibratedStakeUnits: 0,
    calibratedStakeDollars: null,
    evidenceDrivers: [],
    requiredTier: tier,
    locked: true,
  };
}

export function applyEntitlementToRow(
  row: { item: PredictionItem; audit: CalibratedAudit },
  ctx: RequestAuthContext,
): { item: PredictionItem; audit: CalibratedAudit } {
  const convictionIndex = normalizeConvictionIndex(
    row.item.prediction?.confidence,
    row.audit,
  );
  const tier = getRequiredTier(convictionIndex);
  const catalystTags = extractCatalystTags(row.item, row.audit);
  const teaserHook = buildTeaserHook(row.item, convictionIndex, tier, catalystTags);
  const unlocked = canUserAccessRelease(ctx, row.item.id, convictionIndex);

  if (unlocked) {
    const whyReport = buildWhyReport(row.item, row.audit);
    return {
      item: {
        ...row.item,
        convictionIndex,
        requiredTier: tier,
        locked: false,
        teaserHook,
        sourceCatalystTags: catalystTags,
        whyReport,
      },
      audit: {
        ...row.audit,
        confidence: convictionIndex,
        requiredTier: tier,
        locked: false,
      },
    };
  }

  return {
    item: redactItemForLockedPaywall(
      row.item,
      convictionIndex,
      tier,
      teaserHook,
      catalystTags,
    ),
    audit: redactAuditForLockedPaywall(row.audit, convictionIndex, tier),
  };
}

export function redactAuditedSlateResponse<
  T extends { rows: Array<{ item: PredictionItem; audit: CalibratedAudit }> },
>(slate: T, ctx: RequestAuthContext): T {
  return {
    ...slate,
    rows: slate.rows.map((row) => applyEntitlementToRow(row, ctx)),
  };
}

export function redactSingleEventResponse(
  payload: {
    ok: boolean;
    item: PredictionItem;
    audit: CalibratedAudit;
    ladder?: Record<string, unknown>;
  },
  ctx: RequestAuthContext,
): Record<string, unknown> {
  const entitled = applyEntitlementToRow(
    { item: payload.item, audit: payload.audit },
    ctx,
  );
  const isLocked = entitled.item.locked === true;
  if (!isLocked) {
    return {
      ...payload,
      item: entitled.item,
      audit: entitled.audit,
      locked: false,
      convictionIndex: entitled.item.convictionIndex,
      requiredTier: entitled.item.requiredTier,
    };
  }

  return {
    ok: payload.ok,
    item: entitled.item,
    audit: entitled.audit,
    locked: true,
    convictionIndex: entitled.item.convictionIndex,
    requiredTier: entitled.item.requiredTier,
    ...(payload.ladder
      ? {
          ladder: {
            ...payload.ladder,
            price: null,
            usable: false,
            reason: 'Locked Intelligence Report — unlock to view live executable price.',
          },
        }
      : {}),
  };
}

export function redactQuoteLadderResponse(
  quoteBody: Record<string, unknown>,
  item: PredictionItem,
  ctx: RequestAuthContext,
): Record<string, unknown> {
  const audit = auditPredictionItem(item, { quoteTimestamp: new Date().toISOString() });
  const convictionIndex = normalizeConvictionIndex(item.prediction?.confidence, audit);
  const tier = getRequiredTier(convictionIndex);
  const unlocked = canUserAccessRelease(ctx, item.id, convictionIndex);

  if (unlocked) {
    return {
      ...quoteBody,
      locked: false,
      convictionIndex,
      requiredTier: tier,
    };
  }

  return {
    ...quoteBody,
    price: null,
    usable: false,
    locked: true,
    convictionIndex,
    requiredTier: tier,
    reason: 'Locked Intelligence Report — unlock to inspect executable price.',
  };
}

export function redactValueBetsResponse(
  data: ValueBetsResponse,
  ctx: RequestAuthContext,
): ValueBetsResponse {
  const valueBets = (data.valueBets || []).map((bet) => {
    const releaseId = bet.eventId || bet.id;
    const convictionIndex = computeValueBetConvictionIndex(bet);
    const tier = getRequiredTier(convictionIndex);
    const unlocked = canUserAccessRelease(ctx, releaseId, convictionIndex);

    if (unlocked) {
      return {
        ...bet,
        convictionIndex,
        requiredTier: tier,
        locked: false,
      };
    }

    return {
      ...bet,
      selection: 'LOCKED — Unlock Report',
      bookOdds: 0,
      fairOdds: null,
      bookImpliedProb: 0,
      fairProb: 0,
      edgePct: 0,
      expectedValueIndex: 0,
      convictionIndex,
      requiredTier: tier,
      locked: true,
    };
  });

  return {
    ...data,
    valueBets,
  };
}

export function redactEventInsightResponse(
  result: EventInsightResponse,
  item: PredictionItem,
  ctx: RequestAuthContext,
): EventInsightResponse {
  const audit = auditPredictionItem(item, { quoteTimestamp: new Date().toISOString() });
  const convictionIndex = normalizeConvictionIndex(item.prediction?.confidence, audit);
  const tier = getRequiredTier(convictionIndex);
  const unlocked = canUserAccessRelease(ctx, item.id, convictionIndex);

  if (unlocked) {
    return {
      ...result,
      locked: false,
      convictionIndex,
      requiredTier: tier,
    };
  }

  const tags = extractCatalystTags(item, audit);
  const teaserHook = buildTeaserHook(item, convictionIndex, tier, tags);
  const defaultProviderStatus = {
    used: false,
    configured: false,
    model: 'paywall-redacted',
    error: null,
  };

  return {
    ok: result?.ok ?? true,
    generatedAt: result?.generatedAt || new Date().toISOString(),
    mode: result?.mode || 'dual',
    eventId: item.id,
    action: 'Wait for Better Line',
    headlineVerdict: 'Paywall Protected Intelligence Report',
    calibratedProb: null,
    entryGuardrail: 'LOCKED — Unlock Report',
    recommendedStake: '0.0u (Protected)',
    sentimentShift: 'Neutral',
    liveBrief: teaserHook,
    catalysts: [],
    edgeAudit: null,
    bullCase: null,
    bearCase: null,
    invalidationTrigger: null,
    groundingSources: [],
    deepseekReasoning: null,
    providers: result?.providers ?? {
      gemini: { ...defaultProviderStatus },
      deepseek: { ...defaultProviderStatus },
    },
    ...(result?.error ? { error: result.error } : {}),
    locked: true,
    convictionIndex,
    requiredTier: tier,
    teaserHook,
  };
}
