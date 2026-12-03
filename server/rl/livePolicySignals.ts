import {
  buildLiveClaimFromAuditedRow,
  HARD_SAFETY_REFUSAL_GATES,
  mapDomainToRlSport,
  partitionRlRefusalGates,
} from '../../src/lib/rl/liveClaimAdapter.ts';

export { HARD_SAFETY_REFUSAL_GATES };
import {
  createInitialAgentState,
  selectPolicyAction,
  trainInitialGbdtForAgent,
  type AgentPolicyState,
} from '../../src/lib/rl/personas.ts';
import {
  buildIsolationPartitionKey,
  extractStateAtOpen,
  SportIsolatedReplayBuffer,
} from '../../src/lib/rl/replayBuffer.ts';
import {
  RL_SPORT_KEYS,
  type AdaptiveAgentId,
  type DeskAgreementStatus,
  type LivePolicySignalsResponse,
  type LivePolicySlateSignal,
  type PolicyDeploymentRecord,
  type ReadOnlyPolicyRegistryEntry,
  type ReadOnlyPolicyRegistryResponse,
  type RlPolicySignalSummary,
  type RlSportKey,
} from '../../src/lib/rl/types.ts';
import type { AuditedEventRow } from '../../src/types/dvk.ts';
import { rlArenaEngine } from './arenaEngine.ts';
import { logDecision, getFleetAutopilotState } from './rlDb.ts';
import { resolveSportClaimsWithProvenance, getSettledClaimsCurrentMtimeMs } from './claimsSource.ts';

const DEFAULT_EVAL_BANKROLL = 10_000;
const shadowPolicyCache = new Map<string, AgentPolicyState>();
let lastShadowClaimsMtimeMs = 0;

export function invalidateShadowCacheIfClaimsStale(currentMtimeMs: number): void {
  if (currentMtimeMs > lastShadowClaimsMtimeMs) {
    shadowPolicyCache.clear();
    lastShadowClaimsMtimeMs = currentMtimeMs;
  }
}

function buildReadOnlyShadowPolicy(sport: RlSportKey, agentId: AdaptiveAgentId = 'XGB-DISTILL'): AgentPolicyState {
  const currentMtime = getSettledClaimsCurrentMtimeMs();
  invalidateShadowCacheIfClaimsStale(currentMtime);

  const cached = shadowPolicyCache.get(`${sport}::${agentId}`);
  if (cached) return cached;

  const { claims } = resolveSportClaimsWithProvenance(sport, 'BALANCED_ECOLOGY', 120);
  const buffer = new SportIsolatedReplayBuffer();
  buffer.ingest(claims);
  const transitions = buffer.getSportTransitions(sport);
  const splitIdx = Math.floor(transitions.length * 0.65);
  let state = createInitialAgentState(agentId, sport);
  if (agentId === 'XGB-DISTILL' && transitions.length >= 20) {
    const topQ = buffer.extractTopQuintileTrajectories(transitions.slice(0, splitIdx), 0.2);
    state = {
      ...state,
      gbdtEnsemble: trainInitialGbdtForAgent(topQ, transitions.slice(splitIdx)),
    };
  }
  shadowPolicyCache.set(`${sport}::${agentId}`, state);
  return state;
}

function resolveReadOnlyCheckpoint(
  sport: RlSportKey,
  deployed: PolicyDeploymentRecord | null,
  includeShadowWhenUndeployed: boolean,
): { policy: AgentPolicyState | null; deploymentStatus: 'DEPLOYED' | 'UNDEPLOYED' | 'SHADOW_UNVERIFIED' } {
  if (deployed) {
    const existing = rlArenaEngine.getLearnedPolicyCheckpoint(sport, deployed.agentId);
    return {
      policy: existing ?? buildReadOnlyShadowPolicy(sport, deployed.agentId),
      deploymentStatus: 'DEPLOYED',
    };
  }
  if (includeShadowWhenUndeployed) {
    return {
      policy: buildReadOnlyShadowPolicy(sport, 'XGB-DISTILL'),
      deploymentStatus: 'SHADOW_UNVERIFIED',
    };
  }
  return { policy: null, deploymentStatus: 'UNDEPLOYED' };
}

/**
 * Returns strictly read-only summary metadata & SHA-256 provenance for deployed RL/GBDT policies.
 * Never exposes mutable weight vectors, GBDT tree structures, or session credentials.
 */
export function getReadOnlyPolicyRegistry(sportFilter?: RlSportKey | 'ALL'): ReadOnlyPolicyRegistryResponse {
  rlArenaEngine.syncCheckpointsIfNewerOnDisk();

  const normalizedFilter: RlSportKey | 'ALL' =
    sportFilter && sportFilter !== 'ALL' && RL_SPORT_KEYS.includes(sportFilter)
      ? sportFilter
      : 'ALL';

  const sportsToInspect =
    normalizedFilter === 'ALL' ? [...RL_SPORT_KEYS] : [normalizedFilter];

  const policies: ReadOnlyPolicyRegistryEntry[] = sportsToInspect.map((sport) => {
    const deployed = rlArenaEngine.getDeployedPolicy(sport);
    if (!deployed) {
      return {
        sport,
        status: 'UNDEPLOYED',
        isolationKey: buildIsolationPartitionKey(sport, 'all'),
        agentId: null,
        rewardObjective: null,
        deployedAt: null,
        provenanceHash: null,
        provenanceRuleRefs: [],
        wilcoxonPValue: null,
        calibrationEce: null,
        class1Precision: null,
        class1Recall: null,
        earlyStoppedRound: null,
        netProfitPct: null,
        topFeatureSplits: [],
      };
    }

    return {
      sport,
      status: 'DEPLOYED',
      isolationKey:
        deployed.isolationKey === `${sport}::moneyline`
          ? buildIsolationPartitionKey(sport, 'all')
          : deployed.isolationKey,
      agentId: deployed.agentId,
      rewardObjective: deployed.rewardObjective,
      deployedAt: deployed.deployedAt,
      provenanceHash: deployed.provenanceHash,
      provenanceRuleRefs: [...deployed.provenanceRuleRefs],
      wilcoxonPValue: deployed.wilcoxonPValue,
      calibrationEce: deployed.calibrationEce,
      class1Precision: deployed.class1Precision,
      class1Recall: deployed.class1Recall,
      earlyStoppedRound: deployed.earlyStoppedRound,
      netProfitPct: deployed.netProfitPct,
      topFeatureSplits: rlArenaEngine.getTopFeatureSplits(sport, deployed.agentId, 5),
    };
  });

  const deployedCount = policies.filter((p) => p.status === 'DEPLOYED').length;

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    sportFilter: normalizedFilter,
    deployedCount,
    policies,
    note:
      deployedCount > 0
        ? 'Read-only policy registry backed by verified Wilcoxon-gated checkpoints and SHA-256 provenance.'
        : 'No RL/GBDT policies are currently promoted to live markets. Promote a passing candidate inside /members.',
  };
}

/**
 * Evaluates a single already-audited slate row against the sport's deployed RL/GBDT policy
 * (read-only). Strictly enforces hard refusal-gate supremacy over RL policy actions.
 */
export function evaluateAuditedRowWithRlPolicy(
  row: AuditedEventRow,
  options: {
    bankroll?: number | null;
    activeExposureFraction?: number;
    includeShadowWhenUndeployed?: boolean;
    nowMs?: number;
  } = {},
): LivePolicySlateSignal | null {
  rlArenaEngine.syncCheckpointsIfNewerOnDisk();

  const sport = mapDomainToRlSport(row.audit.domain || row.item.domain, row.audit.leagueName || row.item.league);
  if (!sport) return null;

  const nowMs = options.nowMs ?? Date.now();
  const bankroll = options.bankroll && options.bankroll > 0 ? options.bankroll : DEFAULT_EVAL_BANKROLL;
  const activeExposureFraction = Math.max(0, options.activeExposureFraction ?? 0);
  const includeShadow = Boolean(options.includeShadowWhenUndeployed);

  const deployed = rlArenaEngine.getDeployedPolicy(sport);
  const { policy, deploymentStatus } = resolveReadOnlyCheckpoint(sport, deployed, includeShadow);

  const liveClaim = buildLiveClaimFromAuditedRow(row, sport, nowMs);
  const isolationKey = buildIsolationPartitionKey(sport, liveClaim.marketType);

  // Honest undeployed reporting when no policy is promoted and shadow mode is off
  if (!policy || deploymentStatus === 'UNDEPLOYED') {
    const undeployedGateCheck = partitionRlRefusalGates(row.audit, null);
    const isVetoed = undeployedGateCheck.hardSafetyGates.length > 0;
    const verdictStatus = isVetoed ? 'VETOED_BY_GUARDRAIL' : 'UNDEPLOYED';
    const deskAgreement: DeskAgreementStatus = isVetoed ? 'GUARDRAIL_VETO' : 'UNDEPLOYED';
    return {
      eventId: row.audit.eventId,
      eventName: row.audit.eventName,
      league: row.audit.leagueName,
      sport,
      marketType: liveClaim.marketType,
      isolationKey,
      pickLabel: row.audit.pickLabel,
      americanOdds: row.audit.americanOdds,
      decimalOdds: row.audit.decimalOdds,
      deskStatus: row.audit.auditedStatus,
      calibratedProb: row.audit.calibratedProb,
      deviggedImpliedProb: row.audit.deviggedImpliedProb,
      deploymentStatus: 'UNDEPLOYED',
      agentId: null,
      rewardObjective: null,
      provenanceHash: null,
      provenanceRuleRefs: [],
      wilcoxonPValue: null,
      action: isVetoed ? 'ABSTAIN' : null,
      stakeTier: isVetoed ? 0 : null,
      stakeFraction: 0,
      recommendedUnits: 0,
      recommendedDollars: options.bankroll && options.bankroll > 0 ? 0 : null,
      backProb: null,
      layProb: null,
      abstainProb: null,
      expectedEdge: null,
      deskAgreement,
      verdictStatus,
      guardrailVeto: isVetoed ? undeployedGateCheck.allGates : [],
      stateHighlights: null,
      rationale: isVetoed
        ? `Refusal gates [${undeployedGateCheck.allGates.join(', ')}] vetoed sizing; no RL policy is deployed for ${sport}.`
        : `No RL/GBDT policy is currently promoted for ${sport} (UNDEPLOYED).`,
    };
  }

  const state = extractStateAtOpen(liveClaim, activeExposureFraction);
  const rawAction = selectPolicyAction({
    policy,
    claim: liveClaim,
    state,
    bankroll,
    activeExposureFraction,
  });

  const devigEdgePp = Number((state.named.devigged_edge * 100).toFixed(2));
  const epistemicUncertaintyPct = Number((state.named.epistemic_uncertainty * 100).toFixed(2));
  const marketVigPct = Number(((row.audit.marketVig ?? 0.045) * 100).toFixed(2));
  const stateHighlights = {
    deviggedEdgePp: devigEdgePp,
    epistemicUncertaintyPct,
    marketVigPct,
    elapsedPct: Number(state.named.game_progress.toFixed(4)),
    scoreMargin: liveClaim.scoreMargin,
    lineSteamPts: liveClaim.lineSteamPts,
  };

  const resolvedAgentId: AdaptiveAgentId =
    deploymentStatus === 'DEPLOYED' && deployed ? deployed.agentId : 'XGB-DISTILL';
  const provenHash = deploymentStatus === 'DEPLOYED' && deployed ? deployed.provenanceHash : null;
  const ruleRefs = deploymentStatus === 'DEPLOYED' && deployed ? [...deployed.provenanceRuleRefs] : [];
  const wilcoxonP = deploymentStatus === 'DEPLOYED' && deployed ? deployed.wilcoxonPValue : null;
  const rewardObj = deploymentStatus === 'DEPLOYED' && deployed ? deployed.rewardObjective : 'LOG_WEALTH_KELLY';

  const logDecisionToLedger = (finalAction: string, forcedOverride = false) => {
    if (!resolvedAgentId) return;
    try {
      logDecision({
        eventId: row.audit.eventId,
        sport,
        marketType: row.audit.market || liveClaim.marketType,
        stateVector: Array.from(state.values),
        actionTaken: finalAction,
        actionProbs: forcedOverride
          ? { back: 0, lay: 0, abstain: 1 }
          : {
              back: rawAction.backProb,
              lay: rawAction.layProb ?? 0,
              abstain: rawAction.abstainProb ?? Number(Math.max(0, 1 - rawAction.backProb - (rawAction.layProb ?? 0)).toFixed(4)),
            },
        openDecimalOdds: row.audit.decimalOdds || 2.0,
        sharpAnchorProb: row.audit.deviggedImpliedProb || row.audit.calibratedProb || 0.5,
        checkpointSha256: provenHash || 'SHADOW_UNVERIFIED',
        slateId: 'slate_' + nowMs,
      });
    } catch {
      // Non-blocking fire-and-forget logging
    }
  };

  const fleetState = getFleetAutopilotState();
  const killSwitchActive = fleetState.killSwitch.active || Boolean(fleetState.sportsKillSwitch?.[sport]?.active);
  if (killSwitchActive) {
    logDecisionToLedger('ABSTAIN', true);
    return {
      eventId: row.audit.eventId,
      eventName: row.audit.eventName,
      league: row.audit.leagueName,
      sport,
      marketType: liveClaim.marketType,
      isolationKey,
      pickLabel: row.audit.pickLabel,
      americanOdds: row.audit.americanOdds,
      decimalOdds: row.audit.decimalOdds,
      deskStatus: row.audit.auditedStatus,
      calibratedProb: row.audit.calibratedProb,
      deviggedImpliedProb: row.audit.deviggedImpliedProb,
      deploymentStatus,
      agentId: resolvedAgentId,
      rewardObjective: rewardObj,
      provenanceHash: provenHash,
      provenanceRuleRefs: ruleRefs,
      wilcoxonPValue: wilcoxonP,
      action: 'ABSTAIN',
      stakeTier: 0,
      stakeFraction: 0,
      recommendedUnits: 0,
      recommendedDollars: options.bankroll && options.bankroll > 0 ? 0 : null,
      backProb: rawAction.backProb,
      layProb: rawAction.layProb ?? null,
      abstainProb: rawAction.abstainProb ?? null,
      expectedEdge: Number(state.named.devigged_edge.toFixed(4)),
      deskAgreement: 'GUARDRAIL_VETO',
      verdictStatus: 'VETOED_BY_GUARDRAIL',
      guardrailVeto: ['EMERGENCY_KILL_SWITCH_ACTIVE'],
      stateHighlights,
      rationale: `Emergency manual kill-switch active for ${sport}: autonomous signal clamped to ABSTAIN (0.00u).`,
    };
  }

  // Hard safety gates ALWAYS veto every RL action (BACK & LAY_FADE);
  // Directional BACK-only pass gates (BELOW_EDGE_THRESHOLD, NEGATIVE_CALIBRATED_EV) veto BACK but allow LAY_FADE.
  const gateCheck = partitionRlRefusalGates(row.audit, rawAction.side);
  if (gateCheck.isVetoed) {
    logDecisionToLedger('ABSTAIN');
    return {
      eventId: row.audit.eventId,
      eventName: row.audit.eventName,
      league: row.audit.leagueName,
      sport,
      marketType: liveClaim.marketType,
      isolationKey,
      pickLabel: row.audit.pickLabel,
      americanOdds: row.audit.americanOdds,
      decimalOdds: row.audit.decimalOdds,
      deskStatus: row.audit.auditedStatus,
      calibratedProb: row.audit.calibratedProb,
      deviggedImpliedProb: row.audit.deviggedImpliedProb,
      deploymentStatus,
      agentId: resolvedAgentId,
      rewardObjective: rewardObj,
      provenanceHash: provenHash,
      provenanceRuleRefs: ruleRefs,
      wilcoxonPValue: wilcoxonP,
      action: 'ABSTAIN',
      stakeTier: 0,
      stakeFraction: 0,
      recommendedUnits: 0,
      recommendedDollars: options.bankroll && options.bankroll > 0 ? 0 : null,
      backProb: rawAction.backProb,
      layProb: rawAction.layProb ?? null,
      abstainProb: rawAction.abstainProb ?? null,
      expectedEdge: Number(state.named.devigged_edge.toFixed(4)),
      deskAgreement: 'GUARDRAIL_VETO',
      verdictStatus: 'VETOED_BY_GUARDRAIL',
      guardrailVeto: gateCheck.effectiveVetoGates,
      stateHighlights,
      rationale: `Post-gate refusal [${gateCheck.effectiveVetoGates.join(', ')}] overrode ${resolvedAgentId} (${rawAction.side}) -> clamped to ABSTAIN (0.00u).`,
    };
  }

  const stakeFraction = rawAction.side === 'ABSTAIN' ? 0 : rawAction.stakeFraction;
  const stakeTier = rawAction.side === 'ABSTAIN' ? 0 : rawAction.stakeTier;
  const recommendedUnits =
    stakeFraction <= 0 ? 0 : Number(Math.min(3, stakeFraction * 100).toFixed(2));
  const recommendedDollars =
    options.bankroll && options.bankroll > 0
      ? Number(Math.min(options.bankroll * 0.02, options.bankroll * stakeFraction).toFixed(2))
      : null;

  let deskAgreement: DeskAgreementStatus;
  let verdictStatus: LivePolicySlateSignal['verdictStatus'];
  let rationale: string;

  if (rawAction.side === 'BACK') {
    deskAgreement = 'AGREE_BACK';
    verdictStatus = 'ACTIVE_SIGNAL';
    rationale = `${resolvedAgentId} confirms BACK (${stakeTier}x Kelly · ${(stakeFraction * 100).toFixed(2)}% bankroll) with ${devigEdgePp > 0 ? '+' : ''}${devigEdgePp.toFixed(2)} pp de-vigged edge vs ${epistemicUncertaintyPct.toFixed(2)}% epistemic unc.`;
  } else if (rawAction.side === 'LAY_FADE') {
    deskAgreement = 'DIVERGE_LAY_FADE';
    verdictStatus = 'ACTIVE_SIGNAL';
    const backPassNote =
      gateCheck.directionalBackPassGates.length > 0
        ? ` (BACK-side gates [${gateCheck.directionalBackPassGates.join(', ')}] bypassed for LAY_FADE)`
        : '';
    rationale = `${resolvedAgentId} diverges with LAY_FADE (${stakeTier}x Kelly · ${(stakeFraction * 100).toFixed(2)}% bankroll) fading crowded side (${(liveClaim.crowdBackShare * 100).toFixed(0)}% crowd share)${backPassNote}.`;
  } else {
    deskAgreement = 'RL_ABSTAIN_FILTER';
    verdictStatus = 'ABSTAIN';
    rationale = `${resolvedAgentId} filters to ABSTAIN (0.00u): uncertainty (${epistemicUncertaintyPct.toFixed(2)}%) or adverse steam masks the ${devigEdgePp.toFixed(2)} pp edge.`;
  }

  const signal: LivePolicySlateSignal = {
    eventId: row.audit.eventId,
    eventName: row.audit.eventName,
    league: row.audit.leagueName,
    sport,
    marketType: liveClaim.marketType,
    isolationKey,
    pickLabel: row.audit.pickLabel,
    americanOdds: row.audit.americanOdds,
    decimalOdds: row.audit.decimalOdds,
    deskStatus: row.audit.auditedStatus,
    calibratedProb: row.audit.calibratedProb,
    deviggedImpliedProb: row.audit.deviggedImpliedProb,
    deploymentStatus,
    agentId: resolvedAgentId,
    rewardObjective: rewardObj,
    provenanceHash: provenHash,
    provenanceRuleRefs: ruleRefs,
    wilcoxonPValue: wilcoxonP,
    action: rawAction.side,
    stakeTier,
    stakeFraction,
    recommendedUnits,
    recommendedDollars,
    backProb: rawAction.backProb,
    layProb: rawAction.layProb ?? null,
    abstainProb: rawAction.abstainProb ?? null,
    expectedEdge: Number(state.named.devigged_edge.toFixed(4)),
    deskAgreement,
    verdictStatus,
    guardrailVeto: [],
    stateHighlights,
    rationale,
  };

  // Log full action propensities on live slate audit
  logDecisionToLedger(rawAction.side);

  return signal;
}

export function toCompactRlSignalSummary(signal: LivePolicySlateSignal): RlPolicySignalSummary {
  return {
    sport: signal.sport,
    deploymentStatus: signal.deploymentStatus,
    agentId: signal.agentId,
    rewardObjective: signal.rewardObjective,
    action: signal.action,
    stakeTier: signal.stakeTier,
    stakeFraction: signal.stakeFraction,
    deskAgreement: signal.deskAgreement,
    verdictStatus: signal.verdictStatus,
    guardrailVeto: signal.guardrailVeto,
    backProb: signal.backProb,
    layProb: signal.layProb,
    abstainProb: signal.abstainProb,
    expectedEdge: signal.expectedEdge,
    wilcoxonPValue: signal.wilcoxonPValue,
    provenanceHash: signal.provenanceHash,
  };
}

/**
 * Fetches the live audited slate for `sport` (or all RL sports) and evaluates each fixture
 * strictly read-only against the deployed policy registry.
 */
export async function getLivePolicySlateSignals(options: {
  sport?: RlSportKey | 'ALL';
  eventId?: string | null;
  bankroll?: number | null;
  includeShadowWhenUndeployed?: boolean;
  limit?: number;
} = {}): Promise<LivePolicySignalsResponse> {
  rlArenaEngine.syncCheckpointsIfNewerOnDisk();

  const requestedSport: RlSportKey | 'ALL' =
    options.sport && options.sport !== 'ALL' && RL_SPORT_KEYS.includes(options.sport)
      ? options.sport
      : 'ALL';

  const { getAuditedSlate } = await import('../dvkEngine.ts');
  const domain = requestedSport === 'ALL' ? 'all' : requestedSport.toLowerCase();
  const slate = await getAuditedSlate({
    domain,
    bankroll: options.bankroll && options.bankroll > 0 ? options.bankroll : undefined,
  });

  const filterEventId = options.eventId?.trim();
  const matchedRows = filterEventId
    ? slate.rows.filter((r) => r.audit.eventId === filterEventId || r.item.id === filterEventId)
    : slate.rows;

  const signals: LivePolicySlateSignal[] = [];
  const runningExposureBySport = new Map<RlSportKey, number>();
  const maxRows = Math.max(1, Math.min(25, options.limit ?? 12));
  const nowMs = Date.now();

  for (const row of matchedRows) {
    const rowSport = mapDomainToRlSport(row.audit.domain || row.item.domain, row.audit.leagueName || row.item.league);
    if (!rowSport) continue;
    if (requestedSport !== 'ALL' && rowSport !== requestedSport) continue;

    const activeExposureFraction = runningExposureBySport.get(rowSport) ?? 0;
    const sig = evaluateAuditedRowWithRlPolicy(row, {
      bankroll: options.bankroll,
      activeExposureFraction,
      includeShadowWhenUndeployed: options.includeShadowWhenUndeployed,
      nowMs,
    });
    if (!sig) continue;
    if (
      sig.verdictStatus !== 'VETOED_BY_GUARDRAIL' &&
      (sig.action === 'BACK' || sig.action === 'LAY_FADE') &&
      sig.stakeFraction > 0
    ) {
      runningExposureBySport.set(sig.sport, activeExposureFraction + sig.stakeFraction);
    }
    signals.push(sig);
    if (signals.length >= maxRows) break;
  }

  const deployedCount = new Set(
    signals.filter((s) => s.deploymentStatus === 'DEPLOYED').map((s) => s.sport),
  ).size;
  const vetoedCount = signals.filter((s) => s.verdictStatus === 'VETOED_BY_GUARDRAIL').length;

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    quoteTimestamp: slate.quoteTimestamp || null,
    sport: requestedSport,
    totalEvaluated: signals.length,
    deployedCount,
    vetoedCount,
    signals,
    note:
      signals.length === 0
        ? `No active RL-supported fixtures matched ${requestedSport} on the current audited slate.`
        : deployedCount > 0
          ? 'Live RL/GBDT policy signals evaluated post-refusal-gate. Guardrail vetoes clamp stake to 0.00u.'
          : options.includeShadowWhenUndeployed
            ? 'Returning read-only unverified shadow signals (no deployed policy on matched sports; provenanceHash is null).'
            : 'Matched sports currently have UNDEPLOYED policy status; promote a Wilcoxon-verified policy inside /members.',
  };
}
