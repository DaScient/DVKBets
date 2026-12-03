/**
 * Verification suite for the Members-Only DVKBets RL & GBDT Command Center.
 *
 * Tests:
 *  1. Zero temporal lookahead leakage & strict sport market isolation.
 *  2. Deterministic chronological walk-forward replay, Top-20% GBDT distillation,
 *     Class-1/Class-0 confusion matrix asymmetry, KDE non-normality, and Wilcoxon U-test.
 *  3. Data provenance transparency (worker replay / live settled logs vs bootstrap corpus).
 *  4. Durable checkpoint persistence across `RlArenaEngine` re-instantiation & durable token revocation.
 *  5. Production fail-closed guard when DVK_MEMBERS_PASSWORD / DVK_MEMBERS_SESSION_SECRET are missing.
 *  6. Mounted Express `/api/members/auth/*` + `/api/members/rl/*` security boundaries (401/429),
 *     SSE telemetry streaming, simulation, grid tuning, live evaluation, and provenance-stamped deploy.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  issueMembersToken,
  reloadRevokedTokensFromDisk,
  verifyMembersToken,
} from '../server/membersAuth.ts';
import { RlArenaEngine } from '../server/rl/arenaEngine.ts';
import {
  buildClaimFromGradedScores,
  buildDeterministicSportClaims,
  recordSettledClaim,
  resolveSportClaimsWithProvenance,
} from '../server/rl/claimsSource.ts';
import {
  incrementalGbdtStep,
  trainGbdtEnsemble,
} from '../src/lib/rl/gbdt.ts';
import {
  createInitialAgentState,
  updatePolicyFromSettlement,
} from '../src/lib/rl/personas.ts';
import {
  assertZeroLookaheadSplit,
  extractStateAtOpen,
  purgeOverlappingSettlements,
  SportIsolatedReplayBuffer,
} from '../src/lib/rl/replayBuffer.ts';
import { computePostCloseClvPct } from '../src/lib/rl/rewards.ts';
import {
  computeConfusionMetrics,
  computeDoublyRobustUplift,
  computeHolmBonferroniWilcoxon,
  computePnlKde,
  stampPolicyProvenance,
  wilcoxonMannWhitneyOneSided,
} from '../src/lib/rl/statsGate.ts';
import {
  isEmergencyKillSwitchActive,
  planCandidateSearch,
  runAnomalyAudit,
  setEmergencyKillSwitch,
} from '../server/rl/governanceAgent.ts';

let failures = 0;

function check(name: string, condition: boolean, detail?: unknown) {
  if (condition) {
    console.log(`PASS ${name}`);
    return;
  }
  failures += 1;
  console.log(
    `FAIL ${name}${detail === undefined ? '' : `: ${JSON.stringify(detail).slice(0, 260)}`}`,
  );
}

async function runUnitInvariants(tempDataDir: string) {
  // 1. Zero lookahead invariant (state extraction + concurrent-slate settledTs split check)
  const nbaClaims = buildDeterministicSportClaims('NBA', 'BALANCED_ECOLOGY', 90);
  const sample = nbaClaims[12];
  const mutatedFuture = {
    ...sample,
    closingDecimalOdds: sample.closingDecimalOdds + 0.85,
    settledOutcome: sample.settledOutcome === 1 ? (0 as const) : (1 as const),
    settledTs: sample.settledTs + 99_999,
  };
  const s1 = extractStateAtOpen(sample, 0.02);
  const s2 = extractStateAtOpen(mutatedFuture, 0.02);
  check(
    'extractStateAtOpen ignores closing odds and settled outcome (zero lookahead)',
    JSON.stringify(s1.values) === JSON.stringify(s2.values),
  );

  const isoBuffer = new SportIsolatedReplayBuffer();
  isoBuffer.ingest(nbaClaims.slice(0, 20));
  const isoTrans = isoBuffer.getSportTransitions('NBA');
  const lookaheadRejected = !assertZeroLookaheadSplit(isoTrans.slice(0, 10), isoTrans.slice(5, 15));
  check('assertZeroLookaheadSplit rejects overlapping temporal windows', lookaheadRejected);

  // Concurrent slate test: train.openTs < val.openTs, yet train.settledTs > val.openTs
  const baseTs = Date.UTC(2026, 9, 1, 18, 0, 0);
  const concurrentTrain = [{
    ...isoTrans[0],
    claim: { ...isoTrans[0].claim, openTs: baseTs, settledTs: baseTs + 4 * 3600_000 },
  }];
  const concurrentVal = [{
    ...isoTrans[1],
    claim: { ...isoTrans[1].claim, openTs: baseTs + 1 * 3600_000, settledTs: baseTs + 5 * 3600_000 },
  }];
  const purged = purgeOverlappingSettlements(concurrentTrain, concurrentVal);
  check(
    'assertZeroLookaheadSplit rejects train.settledTs > val.openTs and purgeOverlappingSettlements resolves it',
    !assertZeroLookaheadSplit(concurrentTrain, concurrentVal) &&
      purged.purgedCount === 1 &&
      assertZeroLookaheadSplit(purged.purgedPrior, concurrentVal),
  );

  // 2. Market isolation invariant
  const nflClaims = buildDeterministicSportClaims('NFL', 'BALANCED_ECOLOGY', 40);
  const buffer = new SportIsolatedReplayBuffer();
  buffer.ingest([...nbaClaims, ...nflClaims]);
  const nbaTrans = buffer.getSportTransitions('NBA');
  const nflTrans = buffer.getSportTransitions('NFL');
  const mlbTrans = buffer.getSportTransitions('MLB');
  check(
    'replay buffer enforces strict sport isolation across NBA/NFL/MLB',
    nbaTrans.length === 90 &&
      nflTrans.length === 40 &&
      mlbTrans.length === 0 &&
      nbaTrans.every((t) => t.claim.sport === 'NBA') &&
      nflTrans.every((t) => t.claim.sport === 'NFL'),
  );

  // 2b. 3-way 1x2 Lay-Home pricing, independent pregame modelProb, and 3-way CLV
  const uclClaim = buildClaimFromGradedScores({
    claimId: 'unit_ucl_1x2',
    sport: 'SOCCER',
    marketType: '1x2',
    eventId: 'ucl_ev_1',
    eventName: 'Napoli @ Man City',
    scenario: 'BALANCED_ECOLOGY',
    openTs: baseTs,
    settledTs: baseTs + 7200_000,
    backAmericanOdds: -360, // ~1.278
    oppAmericanOdds: 850, // ~9.500
    homeRecord: '4-0-0',
    awayRecord: '1-0-3',
    result: 'won',
  });
  const clv3Way = uclClaim
    ? computePostCloseClvPct(
        { ...uclClaim, closingDecimalOdds: 1.24 },
        { side: 'BACK', mode: '1x2', stakeTier: 0.5, stakeFraction: 0.015, backProb: uclClaim.modelProb, valueEstimate: 0 },
      )
    : 0;
  check(
    '3-way 1x2 builds fair Lay-Home odds (< away odds), non-collapsed modelProb, and valid 3-way CLV',
    Boolean(
      uclClaim &&
        uclClaim.drawDecimalOdds != null &&
        uclClaim.layDecimalOdds < uclClaim.opposingDecimalOdds &&
        Math.abs(uclClaim.modelProb - 1 / uclClaim.backDecimalOdds) > 0.005 &&
        Number.isFinite(clv3Way),
    ),
    {
      draw: uclClaim?.drawDecimalOdds,
      lay: uclClaim?.layDecimalOdds,
      opp: uclClaim?.opposingDecimalOdds,
      modelProb: uclClaim?.modelProb,
      clv3Way,
    },
  );

  // 2c. 3-action softmax ABSTAIN step updates policy parameters
  const apexInit = createInitialAgentState('APEX-KELLY', 'NBA');
  const abstainUpdate = updatePolicyFromSettlement({
    policy: apexInit,
    transition: isoTrans[0],
    action: {
      side: 'ABSTAIN',
      mode: 'moneyline',
      stakeTier: 0,
      stakeFraction: 0,
      backProb: 0.52,
      valueEstimate: 0,
    },
    rewardObjective: 'LOG_WEALTH_KELLY',
    bankroll: 10_000,
    activeExposureFraction: 0.02,
    nextState: isoTrans[1].state,
  });
  check(
    '3-action softmax ABSTAIN step produces non-zero gradient update with TD nextState bootstrap',
    abstainUpdate.paramDeltaL2 > 0 &&
      JSON.stringify(abstainUpdate.updatedPolicy.abstainWeights) !== JSON.stringify(apexInit.abstainWeights),
    { deltaL2: abstainUpdate.paramDeltaL2, tdError: abstainUpdate.tdError },
  );

  // 2d. GBDT bestRound === 0 => empty trees, and incrementalGbdtStep keeps splitCounts synced
  const adversarialTrain = isoTrans.slice(0, 12).map((t, i) => ({
    ...t,
    oracleBackLabel: (i % 2 === 0 ? 1 : 0) as 0 | 1,
    state: {
      ...t.state,
      values: new Array(t.state.values.length).fill(0),
    },
  }));
  const adversarialVal = isoTrans.slice(12, 20).map((t, i) => ({
    ...t,
    oracleBackLabel: (i % 2 === 0 ? 1 : 0) as 0 | 1,
    state: {
      ...t.state,
      values: new Array(t.state.values.length).fill(i % 2 === 0 ? -1 : 1),
    },
  }));
  const zeroRoundEns = trainGbdtEnsemble(adversarialTrain, adversarialVal);
  let incEns = trainGbdtEnsemble(nbaTrans.slice(0, 40), nbaTrans.slice(40, 60));
  for (let s = 0; s < 62; s += 1) {
    incEns = incrementalGbdtStep(incEns, nbaTrans.slice(0, 10));
  }
  const treeSplitsSum = incEns.trees.length > 0
    ? Object.values(incEns.fScores.reduce<Record<string, number>>((acc, f) => { acc[f.feature] = f.fScore; return acc; }, {}))
        .reduce((a, b) => a + b, 0)
    : 0;
  check(
    'GBDT retains 0 trees when early stopping picks round 0 and keeps incremental splitCounts bounded',
    zeroRoundEns.earlyStoppedRound === 0 &&
      zeroRoundEns.trees.length === 0 &&
      incEns.trees.length <= 56 &&
      treeSplitsSum >= 0,
    { zeroRoundTrees: zeroRoundEns.trees.length, incTrees: incEns.trees.length, treeSplitsSum },
  );

  // 3. Deterministic walk-forward replay, GBDT invariants, cache agent switching, & data provenance
  const engine1 = new RlArenaEngine();
  const runA = await engine1.runArenaSimulation({
    sport: 'NBA',
    scenario: 'BALANCED_ECOLOGY',
    rewardObjective: 'LOG_WEALTH_KELLY',
    selectedAgentId: 'XGB-DISTILL',
    runSweep: true,
    emitTelemetry: false,
  });
  const runB = await engine1.runArenaSimulation({
    sport: 'NBA',
    scenario: 'BALANCED_ECOLOGY',
    rewardObjective: 'LOG_WEALTH_KELLY',
    selectedAgentId: 'XGB-DISTILL',
    runSweep: true,
    emitTelemetry: false,
  });

  const cachedApex = await engine1.getOrRunSummary({
    sport: 'NBA',
    scenario: 'BALANCED_ECOLOGY',
    rewardObjective: 'LOG_WEALTH_KELLY',
    selectedAgentId: 'APEX-KELLY',
  });
  const cachedXgb = await engine1.getOrRunSummary({
    sport: 'NBA',
    scenario: 'BALANCED_ECOLOGY',
    rewardObjective: 'LOG_WEALTH_KELLY',
    selectedAgentId: 'XGB-DISTILL',
  });

  const xgbA = runA.agents.find((a) => a.agentId === 'XGB-DISTILL');
  const xgbB = runB.agents.find((a) => a.agentId === 'XGB-DISTILL');
  check(
    'walk-forward replay is deterministic across identical runs',
    Boolean(xgbA && xgbB) &&
      xgbA?.finalBankroll === xgbB?.finalBankroll &&
      xgbA?.worstBaselinePValue === xgbB?.worstBaselinePValue &&
      JSON.stringify(xgbA?.fScores) === JSON.stringify(xgbB?.fScores) &&
      JSON.stringify(xgbA?.confusion) === JSON.stringify(xgbB?.confusion),
  );

  check(
    'getOrRunSummary returns agent-specific auditRows when switching selectedAgentId',
    cachedApex.selectedAgentId === 'APEX-KELLY' &&
      cachedXgb.selectedAgentId === 'XGB-DISTILL' &&
      cachedApex.auditRows.length > 0 &&
      JSON.stringify(cachedApex.auditRows[0]?.agentAction) !== JSON.stringify(cachedXgb.auditRows[0]?.agentAction),
  );

  check(
    'simulation exposes explicit data provenance summary with worker replay fixtures',
    (runA.provenance.sourceBadge === 'BOOTSTRAP CORPUS' || runA.provenance.sourceBadge === 'LIVE SETTLED LOGS') &&
      runA.provenance.workerReplayCount >= 1 &&
      runA.provenance.totalClaims ===
        runA.provenance.liveSettledCount +
          runA.provenance.workerReplayCount +
          runA.provenance.bootstrapCount &&
      runA.provenance.totalClaims >= runA.claimCount,
    runA.provenance,
  );

  // Verify LIVE SETTLED LOGS takes primary precedence once >= 60 real settled claims exist
  const nhlSeedClaims = buildDeterministicSportClaims('NHL', 'BALANCED_ECOLOGY', 65).map((c, idx) => ({
    ...c,
    claimId: `live_ticket_nhl_${idx}`,
  }));
  for (const c of nhlSeedClaims) recordSettledClaim(c);
  const nhlResolved = resolveSportClaimsWithProvenance('NHL', 'BALANCED_ECOLOGY', 800);
  check(
    'real settled ledger claims promote provenance to LIVE SETTLED LOGS with zero bootstrap padding',
    nhlResolved.provenance.sourceBadge === 'LIVE SETTLED LOGS' &&
      nhlResolved.provenance.liveSettledCount >= 65 &&
      nhlResolved.provenance.bootstrapCount === 0,
    nhlResolved.provenance,
  );

  check(
    'XGB-DISTILL exposes Top-20% distillation F-scores and early stopping metadata',
    Boolean(
      xgbA &&
        xgbA.fScores &&
        xgbA.fScores.length >= 6 &&
        typeof xgbA.earlyStoppedRound === 'number' &&
        xgbA.earlyStoppedRound >= 1 &&
        typeof xgbA.validationLogLoss === 'number' &&
        xgbA.validationLogLoss > 0,
    ),
    {
      fScoresLen: xgbA?.fScores?.length,
      earlyStoppedRound: xgbA?.earlyStoppedRound,
      validationLogLoss: xgbA?.validationLogLoss,
    },
  );

  // 4. Durable checkpoint reload + tree-sensitive provenance hash
  const eligible = runA.agents.find((a) => !a.isBaseline && a.passesStatGate);
  const targetAgent = eligible ? (eligible.agentId as 'XGB-DISTILL' | 'APEX-KELLY' | 'SENTINEL-CLV' | 'BAYES-LIVE' | 'CITADEL-MM') : 'XGB-DISTILL';
  const deployRes = await engine1.deployPolicy({
    sport: 'NBA',
    scenario: 'BALANCED_ECOLOGY',
    rewardObjective: 'LOG_WEALTH_KELLY',
    agentId: targetAgent,
    forceOverride: !eligible,
  });
  const checkpointFile = path.join(tempDataDir, 'rl-checkpoints.json');
  const engine2 = new RlArenaEngine();
  const reloadedDeploy = engine2.getDeployedPolicy('NBA');
  const reloadedXgb = engine2.getLearnedPolicyCheckpoint('NBA', 'XGB-DISTILL');
  check(
    'promoted policy & learned RL/GBDT checkpoints reload durably across RlArenaEngine restart',
    deployRes.ok &&
      fs.existsSync(checkpointFile) &&
      reloadedDeploy !== null &&
      reloadedDeploy.provenanceHash === deployRes.record?.provenanceHash &&
      reloadedDeploy.wilcoxonPValue === deployRes.record?.wilcoxonPValue &&
      reloadedDeploy.agentId === deployRes.record?.agentId &&
      Boolean(reloadedXgb && reloadedXgb.actorWeights.length > 0 && reloadedXgb.gbdtEnsemble?.fScores.length),
    {
      checkpointExists: fs.existsSync(checkpointFile),
      reloadedAgent: reloadedDeploy?.agentId,
      hashMatch: reloadedDeploy?.provenanceHash === deployRes.record?.provenanceHash,
    },
  );

  // Verify provenance hash changes when tree splits/leaves differ even with identical fScores
  const prov1 = stampPolicyProvenance({
    sport: 'NBA',
    isolationKey: 'NBA::all',
    agentId: 'XGB-DISTILL',
    rewardObjective: 'LOG_WEALTH_KELLY',
    wilcoxonPValue: 0.01,
    calibrationEce: 0.04,
    class1Precision: 0.6,
    class1Recall: 0.6,
    earlyStoppedRound: 1,
    netProfitPct: 12,
    parameterFingerprint: JSON.stringify({ fScores: [{ feature: 'devigged_edge', fScore: 1 }], gbdtTrees: [{ threshold: 0.01 }] }),
  });
  const prov2 = stampPolicyProvenance({
    sport: 'NBA',
    isolationKey: 'NBA::all',
    agentId: 'XGB-DISTILL',
    rewardObjective: 'LOG_WEALTH_KELLY',
    wilcoxonPValue: 0.01,
    calibrationEce: 0.04,
    class1Precision: 0.6,
    class1Recall: 0.6,
    earlyStoppedRound: 1,
    netProfitPct: 12,
    parameterFingerprint: JSON.stringify({ fScores: [{ feature: 'devigged_edge', fScore: 1 }], gbdtTrees: [{ threshold: 0.09 }] }),
  });
  check(
    'SHA-256 provenanceHash changes when GBDT trees change even with identical fScores',
    prov1.provenanceHash !== prov2.provenanceHash,
  );

  // 5. Class-1 vs Class-0 vs Class-0 Lay-Only confusion matrix & Wilcoxon / KDE invariants
  const cm = computeConfusionMetrics(
    ['BACK', 'BACK', 'LAY_FADE', 'ABSTAIN', 'BACK'],
    [1, 0, 0, 0, 1],
  );
  check(
    'confusion matrix separates Class-1 BACK, Class-0 LAY/NO-BET, and active LAY-only precision/recall',
    cm.tp === 2 &&
      cm.fp === 1 &&
      cm.tn === 2 &&
      cm.fn === 0 &&
      cm.activeTotal === 4 &&
      cm.abstainCount === 1 &&
      cm.class1Back.recall === 1 &&
      cm.class1Back.precision === 0.6667 &&
      cm.class0LayNoBet.recall === 0.6667 &&
      cm.class0LayNoBet.precision === 1 &&
      cm.class0LayOnly.precision === 1 &&
      cm.class0LayOnly.recall === 0.3333,
    cm,
  );

  const superior = Array.from({ length: 40 }, (_, i) => 0.08 + (i % 5) * 0.015);
  const inferior = Array.from({ length: 40 }, (_, i) => -0.05 + (i % 5) * 0.01);
  const wBetter = wilcoxonMannWhitneyOneSided(superior, inferior, 'BTF-FAV');
  const wEqual = wilcoxonMannWhitneyOneSided(inferior, inferior, 'BTF-FAV');
  check(
    'Wilcoxon-Mann-Whitney one-sided U-test detects stochastic dominance vs equality',
    wBetter.pValueOneSided < 0.001 && wEqual.pValueOneSided >= 0.45,
    { pBetter: wBetter.pValueOneSided, pEqual: wEqual.pValueOneSided },
  );

  const skewed = [
    ...Array.from({ length: 30 }, () => -0.02),
    ...Array.from({ length: 10 }, (_, i) => 0.15 + i * 0.04),
  ];
  const kde = computePnlKde(skewed);
  check(
    'KDE + Jarque-Bera identifies skewed heavy-tailed PnL distributions as non-Normal',
    kde.isNonNormal === true && kde.points.length === 24 && kde.skewness > 0.35,
    { isNonNormal: kde.isNonNormal, skewness: kde.skewness, jbP: kde.jarqueBeraPValue },
  );

  // 5b. Memoized token verification latency (< 20ms for 50 calls -> zero scryptSync per request)
  const prevSec = process.env.DVK_MEMBERS_SESSION_SECRET;
  process.env.DVK_MEMBERS_SESSION_SECRET = 'rl-portal-latency-check-secret';
  const issued = issueMembersToken();
  const t0 = performance.now();
  let okCount = 0;
  for (let i = 0; i < 50; i += 1) {
    if (verifyMembersToken(issued?.token)) okCount += 1;
  }
  const elapsedMs = performance.now() - t0;
  if (prevSec === undefined) delete process.env.DVK_MEMBERS_SESSION_SECRET;
  else process.env.DVK_MEMBERS_SESSION_SECRET = prevSec;
  check(
    'verifyMembersToken executes 50 checks in <20ms (zero scryptSync per request)',
    okCount === 50 && elapsedMs < 20,
    { elapsedMs: Number(elapsedMs.toFixed(3)), okCount },
  );

  const eligibleCandidates = runA.agents.filter((a) => !a.isBaseline && a.passesStatGate);
  console.log(
    `INFO NBA BALANCED_ECOLOGY gate-eligible adaptive agents: ${eligibleCandidates.map((a) => `${a.agentId}(net=${a.netProfitPct.toFixed(2)}%,p=${a.worstBaselinePValue.toFixed(4)})`).join(', ') || 'NONE'}`,
  );
  for (const ag of runA.agents) {
    console.log(
      `INFO   ${ag.agentId.padEnd(14)} net=${ag.netProfitPct.toFixed(2)}% sharpe=${ag.sharpeRatio.toFixed(2)} ece=${ag.ece.toFixed(4)} worstP=${ag.worstBaselinePValue.toFixed(4)} gate=${ag.passesStatGate}`,
    );
  }

  // 6. Holm-Bonferroni Wilcoxon multiplicity correction (FWER <= 0.05)
  const candidateSuperior = [1.5, 1.2, 0.9, 1.1, 0.8, 1.4, 1.0, 1.3, 0.7, 1.2, 1.1, 0.9, 1.4, 1.0, 0.8];
  const baselines = [
    { baselineId: 'BTF-FAV', pnls: [-0.5, -0.3, -0.2, 0.1, -0.4, -0.2, -0.5, 0.0, -0.1, -0.3, -0.4, -0.2, -0.1, 0.1, -0.3] },
    { baselineId: 'LINEX-MOMENTUM', pnls: [-0.4, -0.2, -0.1, 0.0, -0.3, -0.1, -0.4, -0.1, 0.0, -0.2, -0.3, -0.1, 0.0, 0.2, -0.2] },
    { baselineId: 'REP-PUBLIC', pnls: [-0.2, -0.1, 0.0, 0.2, -0.1, 0.0, -0.2, 0.1, 0.0, -0.1, -0.2, 0.0, 0.1, 0.2, -0.1] },
    { baselineId: 'MC-PRIVILEGED', pnls: [-0.6, -0.4, -0.3, -0.2, -0.5, -0.3, -0.6, -0.2, -0.1, -0.4, -0.5, -0.3, -0.2, 0.0, -0.4] },
  ];
  const holm = computeHolmBonferroniWilcoxon(candidateSuperior, baselines, 0.05);
  check(
    'Holm-Bonferroni Wilcoxon controls FWER with monotonic adjusted p-values',
    holm.comparisonsCount === 4 &&
      holm.allSignificant === true &&
      holm.rejectedHypothesesCount === 4 &&
      holm.worstAdjustedPValue < 0.05 &&
      holm.adjustedComparisons[0].adjustedPValue <= holm.adjustedComparisons[3].adjustedPValue,
    holm,
  );

  // 7. Champion-vs-Challenger Doubly Robust (DR) off-policy uplift
  const drSamples = Array.from({ length: 30 }, (_, i) => {
    const isWin = i % 3 !== 0;
    return {
      openDecimalOdds: 2.0,
      layDecimalOdds: 2.0,
      modelProb: 0.62,
      settledOutcome: (isWin ? 1 : 0) as 0 | 1,
      realizedUnitReturn: isWin ? 1.0 : -1.0,
      observedAction: 'BACK' as const,
      loggingProbs: { back: 0.5, lay: 0.25, abstain: 0.25 },
      championProbs: { back: 0.45, lay: 0.25, abstain: 0.30 },
      challengerProbs: { back: 0.70, lay: 0.15, abstain: 0.15 },
    };
  });
  const drUplift = computeDoublyRobustUplift(drSamples);
  check(
    'Doubly Robust estimator calculates positive uplift, SE, and bounded propensity weights',
    drUplift.sampleCount === 30 &&
      drUplift.uplift > 0 &&
      drUplift.standardError > 0 &&
      drUplift.maxPropensityWeight <= 25 &&
      drUplift.effectiveSampleSize > 0,
    drUplift,
  );

  // 8. Gemini Search Planner & DeepSeek Anomaly Auditor
  const searchPlan = await planCandidateSearch({ sport: 'NBA', driftStatus: null });
  check(
    'Gemini search planner generates structured hyperparameter and feature exploration trajectory',
    searchPlan.targetSport === 'NBA' &&
      typeof searchPlan.recommendedParams.eta === 'number' &&
      searchPlan.prioritizedFeatures.length > 0 &&
      typeof searchPlan.explorationRationale === 'string',
    searchPlan,
  );

  const anomalyAudit = await runAnomalyAudit({
    sport: 'NBA',
    candidateAgentId: 'XGB-DISTILL',
    candidateMetrics: {
      sampleCount: 30,
      class1BackPrecision: 0.58,
      class0LayPrecision: 0.62,
      abstainRate: 0.25,
      netProfitPct: 134.68,
      ece: 0.043,
      sharpeRatio: 2.56,
    },
    drUplift,
    holmWilcoxon: holm,
  });
  check(
    'DeepSeek anomaly auditor validates zero lookahead, class balance, and bounded ECE',
    anomalyAudit.verdict === 'APPROVED' &&
      anomalyAudit.riskScore < 20 &&
      anomalyAudit.checks.every((c) => c.status === 'PASS'),
    anomalyAudit,
  );

  // 9. Emergency manual kill-switch state & disarm
  setEmergencyKillSwitch({ sport: 'NBA', active: true, reason: 'Test safety verification' });
  const isKilled = isEmergencyKillSwitchActive('NBA');
  setEmergencyKillSwitch({ sport: 'NBA', active: false });
  const isRestored = !isEmergencyKillSwitchActive('NBA');
  check(
    'Emergency manual kill-switch engages and disarms with durable persistence',
    isKilled && isRestored,
    { isKilled, isRestored },
  );
}

async function waitForServerReady(child: ReturnType<typeof spawn>, port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const deadline = setTimeout(() => resolve(false), 25_000);
    child.stdout?.on('data', (chunk: Buffer) => {
      const s = chunk.toString();
      if (s.includes('listening') || s.includes(String(port))) {
        clearTimeout(deadline);
        resolve(true);
      }
    });
    child.on('exit', () => {
      clearTimeout(deadline);
      resolve(false);
    });
  });
}

async function testProdFailClosed(tempDataDir: string) {
  const port = 5197;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    NODE_ENV: 'production',
    DVK_RL_DATA_DIR: tempDataDir,
    DVK_MEMBERS_PASSWORD: '',
    DVK_MEMBERS_SESSION_SECRET: '',
  };

  const child = spawn('node_modules/.bin/tsx', ['server.ts'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const ready = await waitForServerReady(child, port);
    check('production server starts with fail-closed members auth guard', ready);
    if (!ready) return;

    const base = `http://127.0.0.1:${port}`;
    const loginRes = await fetch(`${base}/api/members/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'dvkbets-quant-dev' }),
    });
    const stateRes = await fetch(`${base}/api/members/rl/state`);
    check(
      'production rejects login (503) and RL state (401/503) when secrets are unset',
      loginRes.status === 503 && (stateRes.status === 401 || stateRes.status === 503),
      { loginStatus: loginRes.status, stateStatus: stateRes.status },
    );
  } finally {
    child.kill('SIGTERM');
  }
}

async function testMountedMembersPortal(tempDataDir: string) {
  const port = 5199;
  const testPassword = 'rl-portal-verify-secret-password';
  const testSecret = 'rl-portal-hmac-signing-key-2026-verify';

  const child = spawn('node_modules/.bin/tsx', ['server.ts'], {
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'development',
      DVK_MEMBERS_PASSWORD: testPassword,
      DVK_MEMBERS_SESSION_SECRET: testSecret,
      DVK_RL_DATA_DIR: tempDataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const ready = await waitForServerReady(child, port);
    check('mounted dev server boots for RL portal checks', ready);
    if (!ready) return;

    const base = `http://127.0.0.1:${port}`;

    // 1. All protected endpoints reject unauthenticated requests with 401
    const unauthGets = await Promise.all([
      fetch(`${base}/api/members/rl/state`),
      fetch(`${base}/api/members/rl/stream`),
    ]);
    const unauthPosts = await Promise.all([
      fetch(`${base}/api/members/rl/simulate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
      fetch(`${base}/api/members/rl/tune`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
      fetch(`${base}/api/members/rl/evaluate-live`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
      fetch(`${base}/api/members/rl/deploy`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
    ]);
    check(
      'unauthenticated requests to all /api/members/rl/* REST + SSE routes return 401',
      [...unauthGets, ...unauthPosts].every((r) => r.status === 401),
      [...unauthGets, ...unauthPosts].map((r) => r.status),
    );

    // 2. Valid login FIRST (before rate-limiting 127.0.0.1) issues HttpOnly SameSite=Strict cookie + Bearer token
    const loginRes = await fetch(`${base}/api/members/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: testPassword }),
    });
    const loginJson = (await loginRes.json()) as { ok?: boolean; token?: string };
    const setCookie = loginRes.headers.get('set-cookie') ?? '';
    check(
      'valid password issues HttpOnly SameSite=Strict session cookie and bearer token',
      loginRes.status === 200 &&
        loginJson.ok === true &&
        typeof loginJson.token === 'string' &&
        loginJson.token.length > 20 &&
        setCookie.includes('HttpOnly') &&
        setCookie.includes('SameSite=Strict'),
    );

    const cookiePair = setCookie.split(';')[0] ?? '';
    const authHeaders = {
      'content-type': 'application/json',
      cookie: cookiePair,
      authorization: `Bearer ${loginJson.token ?? ''}`,
    };

    const sessRes = await fetch(`${base}/api/members/auth/session`, {
      headers: { cookie: cookiePair },
    });
    const sessJson = (await sessRes.json()) as { authenticated?: boolean };
    check('cookie authenticates GET /api/members/auth/session', sessRes.status === 200 && sessJson.authenticated === true);

    // 3. Authenticated SSE stream receives history + live simulation telemetry AND closes on logout revocation
    const sseController = new AbortController();
    const sseRes = await fetch(`${base}/api/members/rl/stream`, {
      headers: { authorization: `Bearer ${loginJson.token ?? ''}` },
      signal: sseController.signal,
    });
    check('authenticated SSE /api/members/rl/stream opens with text/event-stream', sseRes.status === 200 && (sseRes.headers.get('content-type') ?? '').includes('text/event-stream'));

    const reader = sseRes.body?.getReader();
    let sseText = '';
    let sseClosed = false;
    const pumpPromise = (async () => {
      if (!reader) return;
      const decoder = new TextDecoder();
      try {
        while (!sseClosed) {
          const { done, value } = await reader.read();
          if (done) {
            sseClosed = true;
            break;
          }
          sseText += decoder.decode(value, { stream: true });
        }
      } catch {
        sseClosed = true;
      }
    })();

    // 4. Trigger walk-forward simulation + sweep
    const simRes = await fetch(`${base}/api/members/rl/simulate`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        sport: 'NBA',
        scenario: 'BALANCED_ECOLOGY',
        rewardObjective: 'LOG_WEALTH_KELLY',
        agentId: 'XGB-DISTILL',
        runSweep: true,
      }),
    });
    const simJson = (await simRes.json()) as {
      ok?: boolean;
      provenance?: { sourceBadge?: string; totalClaims?: number };
      summary?: {
        provenance?: { sourceBadge?: string; totalClaims?: number };
        agents: Array<{ agentId: string; isBaseline: boolean; passesStatGate: boolean }>;
        sweepResults?: unknown[];
      };
    };
    check(
      'authenticated POST /api/members/rl/simulate returns agents + sweep grid + provenance',
      simRes.status === 200 &&
        simJson.ok === true &&
        (simJson.summary?.agents.length ?? 0) === 9 &&
        (simJson.summary?.sweepResults?.length ?? 0) >= 5 &&
        Boolean(simJson.provenance?.sourceBadge && simJson.summary?.provenance?.sourceBadge),
    );

    // Wait briefly so telemetry event flushes to open SSE reader
    await new Promise((r) => setTimeout(r, 400));
    check(
      'SSE stream delivers structured history and live telemetry frames',
      sseText.includes('event: history') && sseText.includes('event: telemetry'),
      sseText.slice(0, 220),
    );

    // 5. Live slate evaluation endpoint
    const liveRes = await fetch(`${base}/api/members/rl/evaluate-live`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        sport: 'NBA',
        agentId: 'XGB-DISTILL',
        rewardObjective: 'LOG_WEALTH_KELLY',
      }),
    });
    const liveJson = (await liveRes.json()) as { ok?: boolean; recentLogs?: unknown[] };
    check(
      'authenticated POST /api/members/rl/evaluate-live executes live slate telemetry',
      liveRes.status === 200 && liveJson.ok === true && Array.isArray(liveJson.recentLogs),
    );

    // 6. Policy promotion gate + SHA-256 provenance stamping
    const passingAgent = simJson.summary?.agents.find((a) => !a.isBaseline && a.passesStatGate);
    if (passingAgent) {
      const deployRes = await fetch(`${base}/api/members/rl/deploy`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          sport: 'NBA',
          scenario: 'BALANCED_ECOLOGY',
          rewardObjective: 'LOG_WEALTH_KELLY',
          agentId: passingAgent.agentId,
        }),
      });
      const deployJson = (await deployRes.json()) as {
        ok?: boolean;
        deployedPolicy?: { provenanceHash?: string; provenanceRuleRefs?: string[] };
      };
      check(
        'stat-gate passing policy deploys with 64-char SHA-256 provenance hash',
        deployRes.status === 200 &&
          deployJson.ok === true &&
          /^[a-f0-9]{64}$/.test(deployJson.deployedPolicy?.provenanceHash ?? '') &&
          (deployJson.deployedPolicy?.provenanceRuleRefs?.length ?? 0) > 0,
        deployJson.deployedPolicy,
      );

      // Verify read-only MCP/Desk registry facade reflects deployed NBA policy immediately across disk checkpoint
      const { getReadOnlyPolicyRegistry } = await import('../server/rl/livePolicySignals.ts');
      const { buildLiveClaimFromAuditedRow } = await import('../src/lib/rl/liveClaimAdapter.ts');
      const regAfterDeploy = getReadOnlyPolicyRegistry('ALL');
      const nbaPolicy = regAfterDeploy.policies.find((p) => p.sport === 'NBA');
      const nflPolicy = regAfterDeploy.policies.find((p) => p.sport === 'NFL');
      check(
        'read-only RL policy registry surfaces deployed NBA hash without leaking weights and leaves NFL UNDEPLOYED',
        nbaPolicy?.status === 'DEPLOYED' &&
          nbaPolicy.provenanceHash === deployJson.deployedPolicy?.provenanceHash &&
          nflPolicy?.status === 'UNDEPLOYED' &&
          nflPolicy?.provenanceHash === null,
        regAfterDeploy,
      );

      const soccerLiveClaim = buildLiveClaimFromAuditedRow(
        {
          item: {
            id: 'soccer_1x2_live_test',
            domain: 'soccer',
            domainLabel: 'Soccer',
            sport: 'soccer',
            league: 'EPL',
            leagueName: 'English Premier League',
            region: 'UK',
            name: 'Arsenal @ Liverpool',
            start: new Date().toISOString(),
            status: { state: 'in', completed: false, detail: '2nd Half', period: 2, clock: '62:00' },
            home: { name: 'Liverpool', abbr: 'LIV', score: 2 },
            away: { name: 'Arsenal', abbr: 'ARS', score: 1 },
            odds: { provider: 'FanDuel', homeMl: 130, drawMl: 245, awayMl: 210 },
            context: { news: [], injuries: [] },
            prediction: {
              market: '1x2',
              pick: 'LIV',
              pickName: 'Liverpool',
              line: null,
              price: 2.3,
              american: '+130',
              prob: 0.46,
              modelHomeProb: 0.46,
              impliedProb: 0.41,
              edge: 0.05,
              ev: 0.058,
              confidence: 70,
              band: 'strong',
              bandNote: 'Strong confidence band',
              verdict: 'bet',
              stakeUnits: 0.8,
              signals: [],
              reasoning: [],
              conflicts: 0,
              dataQuality: 0.88,
              updated: Date.now(),
            },
            sources: [],
            updated: new Date().toISOString(),
          },
          audit: {
            eventId: 'soccer_1x2_live_test',
            eventName: 'Arsenal @ Liverpool',
            domain: 'soccer',
            leagueName: 'EPL',
            start: new Date().toISOString(),
            startTs: Date.now() - 3600_000,
            pickLabel: 'Liverpool 1X2',
            market: '1x2',
            americanOdds: '+130',
            decimalOdds: 2.3,
            marketSource: 'fanduel',
            marketProviderLabel: 'FanDuel',
            rawProb: 0.46,
            deviggedImpliedProb: 0.41,
            modelOutputSpace: '3way_1x2',
            marketVig: 0.055,
            shrinkageLambda: 0.55,
            calibratedProb: 0.445,
            rawEdge: 0.05,
            calibratedEdge: 0.035,
            edgeThreshold: 0.025,
            rawEv: 0.058,
            calibratedEv: 0.024,
            riskAdjustedEv: 0.02,
            confidence: 70,
            band: 'strong',
            dataQuality: 0.88,
            workerVerdict: 'bet',
            workerStakeUnits: 0.8,
            calibratedStakeUnits: 0.5,
            calibratedStakeDollars: 50,
            agreement: { aligned: 2, conflicts: 0, totalNonMarket: 2, netAgreementRatio: 1, demotedToLean: false, suppressed: false },
            auditedStatus: 'qualifies',
            refusalGates: ['LIVE_OR_EXPIRED'],
            refusalReasons: ['Live match'],
            isExpiredOrLive: true,
            topRisks: [],
            quoteTimestamp: new Date().toISOString(),
          },
        },
        'SOCCER',
      );
      const soccerMlAs1x2Claim = buildLiveClaimFromAuditedRow(
        {
          item: {
            id: 'soccer_ml_draw_live_test',
            domain: 'soccer',
            domainLabel: 'Soccer',
            sport: 'soccer',
            league: 'EPL',
            leagueName: 'English Premier League',
            region: 'UK',
            name: 'Arsenal @ Liverpool',
            start: new Date().toISOString(),
            status: { state: 'pre', completed: false, detail: 'Scheduled' },
            home: { name: 'Liverpool', abbr: 'LIV' },
            away: { name: 'Arsenal', abbr: 'ARS' },
            odds: { provider: 'FanDuel', homeMl: 130, drawMl: 245, awayMl: 210 },
            context: { news: [], injuries: [] },
            prediction: {
              market: 'moneyline',
              pick: 'LIV',
              pickName: 'Liverpool',
              line: null,
              price: 2.3,
              american: '+130',
              prob: 0.46,
              modelHomeProb: 0.46,
              impliedProb: 0.41,
              edge: 0.05,
              ev: 0.058,
              confidence: 70,
              band: 'strong',
              bandNote: 'Strong confidence band',
              verdict: 'bet',
              stakeUnits: 0.8,
              signals: [],
              reasoning: [],
              conflicts: 0,
              dataQuality: 0.88,
              updated: Date.now(),
            },
            sources: [],
            updated: new Date().toISOString(),
          },
          audit: {
            eventId: 'soccer_ml_draw_live_test',
            eventName: 'Arsenal @ Liverpool',
            domain: 'soccer',
            leagueName: 'EPL',
            start: new Date().toISOString(),
            startTs: Date.now() + 3600_000,
            pickLabel: 'Liverpool',
            market: 'moneyline',
            americanOdds: '+130',
            decimalOdds: 2.3,
            marketSource: 'fanduel',
            marketProviderLabel: 'FanDuel',
            rawProb: 0.46,
            deviggedImpliedProb: 0.41,
            modelOutputSpace: '3way_1x2',
            marketVig: 0.055,
            shrinkageLambda: 0.55,
            calibratedProb: 0.445,
            rawEdge: 0.05,
            calibratedEdge: 0.035,
            edgeThreshold: 0.025,
            rawEv: 0.058,
            calibratedEv: 0.024,
            riskAdjustedEv: 0.02,
            confidence: 70,
            band: 'strong',
            dataQuality: 0.88,
            workerVerdict: 'bet',
            workerStakeUnits: 0.8,
            calibratedStakeUnits: 0.5,
            calibratedStakeDollars: 50,
            agreement: { aligned: 2, conflicts: 0, totalNonMarket: 2, netAgreementRatio: 1, demotedToLean: false, suppressed: false },
            auditedStatus: 'qualifies',
            refusalGates: [],
            refusalReasons: [],
            isExpiredOrLive: false,
            topRisks: [],
            quoteTimestamp: new Date().toISOString(),
          },
        },
        'SOCCER',
      );
      check(
        'buildLiveClaimFromAuditedRow preserves 3-way 1x2 drawDecimalOdds, fair Lay-Home odds, SOCCER::1x2 isolationKey, and live score margin',
        soccerLiveClaim.marketType === '1x2' &&
          soccerLiveClaim.isolationKey === 'SOCCER::1x2' &&
          soccerMlAs1x2Claim.marketType === '1x2' &&
          soccerMlAs1x2Claim.isolationKey === 'SOCCER::1x2' &&
          typeof soccerLiveClaim.drawDecimalOdds === 'number' &&
          soccerLiveClaim.drawDecimalOdds > 2 &&
          soccerLiveClaim.layDecimalOdds !== soccerLiveClaim.opposingDecimalOdds &&
          soccerLiveClaim.scoreMargin === 1 &&
          soccerLiveClaim.elapsedPct > 0.5,
        { soccerLiveClaim, soccerMlAs1x2Claim },
      );

      // 6b. Autopilot and Kill-switch endpoint verification
      const unauthAutopilot = await fetch(`${base}/api/members/rl/autopilot`);
      const unauthKill = await fetch(`${base}/api/members/rl/kill-switch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      check(
        'unauthenticated requests to /api/members/rl/autopilot and kill-switch return 401',
        unauthAutopilot.status === 401 && unauthKill.status === 401,
        { unauthAutopilot: unauthAutopilot.status, unauthKill: unauthKill.status },
      );

      const authAutopilot = await fetch(`${base}/api/members/rl/autopilot`, { headers: { cookie: cookiePair } });
      const authAutoJson = (await authAutopilot.json()) as any;
      check(
        'authenticated GET /api/members/rl/autopilot returns active champion, canary, and CUSUM drift gauges',
        authAutopilot.status === 200 &&
          authAutoJson.ok === true &&
          authAutoJson.status?.autopilotArmed !== undefined &&
          authAutoJson.status?.sports?.NBA?.cusumDrift !== undefined,
        authAutoJson,
      );

      const engageKill = await fetch(`${base}/api/members/rl/kill-switch`, {
        method: 'POST',
        headers: { cookie: cookiePair, 'content-type': 'application/json' },
        body: JSON.stringify({ sport: 'NBA', active: true, reason: 'Verification run' }),
      });
      const engageKillJson = (await engageKill.json()) as any;
      check(
        'authenticated POST /api/members/rl/kill-switch engages emergency halt',
        engageKill.status === 200 && engageKillJson.status?.sports?.NBA?.killSwitchActive === true,
        engageKillJson,
      );

      // Disarm kill-switch
      await fetch(`${base}/api/members/rl/kill-switch`, {
        method: 'POST',
        headers: { cookie: cookiePair, 'content-type': 'application/json' },
        body: JSON.stringify({ sport: 'NBA', active: false }),
      });
    } else {
      check('at least one adaptive agent passes the Wilcoxon stat gate on NBA BALANCED_ECOLOGY', false, simJson.summary?.agents);
    }

    // 7. Logout revokes token, tears down active SSE stream with event:unauthorized, and persists revocation
    const logoutRes = await fetch(`${base}/api/members/auth/logout`, {
      method: 'POST',
      headers: { cookie: cookiePair },
    });
    await Promise.race([pumpPromise, new Promise((r) => setTimeout(r, 1_500))]);
    sseController.abort();

    const logoutSetCookie = logoutRes.headers.get('set-cookie') ?? '';
    const postLogout = await fetch(`${base}/api/members/auth/session`, { headers: { cookie: cookiePair } });
    const postLogoutJson = (await postLogout.json()) as { authenticated?: boolean };
    const postLogoutRl = await fetch(`${base}/api/members/rl/state`, { headers: { cookie: cookiePair } });

    const revokedFile = path.join(tempDataDir, 'rl-revoked-tokens.json');
    const prevSecret = process.env.DVK_MEMBERS_SESSION_SECRET;
    process.env.DVK_MEMBERS_SESSION_SECRET = testSecret;
    reloadRevokedTokensFromDisk();
    const verifiedAfterReload = verifyMembersToken(loginJson.token);
    if (prevSecret === undefined) delete process.env.DVK_MEMBERS_SESSION_SECRET;
    else process.env.DVK_MEMBERS_SESSION_SECRET = prevSecret;

    check(
      'logout emits event:unauthorized on active SSE, clears cookie, and persists revoked JTI across disk reload',
      logoutRes.status === 200 &&
        logoutSetCookie.includes('Max-Age=0') &&
        sseText.includes('event: unauthorized') &&
        sseClosed &&
        postLogoutJson.authenticated === false &&
        postLogoutRl.status === 401 &&
        fs.existsSync(revokedFile) &&
        verifiedAfterReload === null,
      { sseClosed, hasUnauthorizedEvent: sseText.includes('event: unauthorized') },
    );

    // 8. Wrong password (401) and X-Forwarded-For spoof resistance on IP rate limit (429)
    const badRes = await fetch(`${base}/api/members/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.1' },
      body: JSON.stringify({ password: 'wrong-password' }),
    });
    check('wrong members password returns 401', badRes.status === 401, badRes.status);

    let rateLimitedStatus = 0;
    for (let i = 0; i < 9; i += 1) {
      const r = await fetch(`${base}/api/members/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${10 + i}` },
        body: JSON.stringify({ password: 'wrong-password' }),
      });
      rateLimitedStatus = r.status;
    }
    check(
      'repeated failed login attempts trigger IP rate limit (429) even with spoofed rotating X-Forwarded-For',
      rateLimitedStatus === 429,
      rateLimitedStatus,
    );
  } finally {
    child.kill('SIGTERM');
  }
}

async function main() {
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dvk-rl-check-'));
  const prevDir = process.env.DVK_RL_DATA_DIR;
  process.env.DVK_RL_DATA_DIR = tempDataDir;

  try {
    await runUnitInvariants(tempDataDir);
    await testProdFailClosed(tempDataDir);
    await testMountedMembersPortal(tempDataDir);
    if (failures > 0) {
      console.log(`\nRL Portal check finished with ${failures} failure(s).`);
      process.exit(1);
    }
    console.log('\nAll RL Portal invariants and security checks passed.');
  } finally {
    if (prevDir === undefined) delete process.env.DVK_RL_DATA_DIR;
    else process.env.DVK_RL_DATA_DIR = prevDir;
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
